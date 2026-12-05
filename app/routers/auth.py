"""Register and login (shared by all three portals)."""
import hashlib
import logging
import secrets
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import FRONTEND_URL
from app.database import get_db
from app.email import send_admin_password_reset_request, send_password_reset
from app.models import PasswordReset, PasswordResetRequest, Role, User
from app.schemas import LoginIn, PasswordResetConfirmIn, PasswordResetRequestIn, RegisterIn, user_out
from app.security import current_user, hash_password, make_token, verify_password
from app.utils import now_utc

router = APIRouter(prefix="/auth", tags=["auth"])
logger = logging.getLogger(__name__)


@router.post("/register", status_code=201)
def register(body: RegisterIn, db: Session = Depends(get_db)):
    if db.scalar(select(User).where(User.email == body.email.lower())):
        raise HTTPException(409, "Email already registered")
    user = User(name=body.name, email=body.email.lower(), phone=body.phone, address=body.address,
                password_hash=hash_password(body.password), role=Role.CUSTOMER.value)
    db.add(user)
    db.commit()
    return {"token": make_token(user), "user": user_out(user)}


@router.post("/login")
def login(body: LoginIn, db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(User.email == body.email.lower()))
    if not user or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, "Invalid email or password")
    return {"token": make_token(user), "user": user_out(user)}


@router.post("/password-reset/request")
def request_password_reset(body: PasswordResetRequestIn, db: Session = Depends(get_db)):
    """Send a one-use, short-lived reset link without revealing whether an email exists."""
    user = db.scalar(select(User).where(User.email == body.email.lower(), User.role == Role.CUSTOMER.value))
    if user:
        now = now_utc()
        for previous in db.scalars(select(PasswordReset).where(
            PasswordReset.user_id == user.id, PasswordReset.used_at.is_(None)
        )):
            previous.used_at = now
        raw_token = secrets.token_urlsafe(32)
        reset = PasswordReset(
            user_id=user.id,
            token_hash=hashlib.sha256(raw_token.encode()).hexdigest(),
            expires_at=now + timedelta(minutes=30),
        )
        db.add(reset)
        db.commit()
        reset_url = f"{FRONTEND_URL}/?reset_token={raw_token}"
        try:
            send_password_reset(user.email, reset_url)
        except Exception:
            logger.exception("Password reset email delivery failed")
    return {"message": "If a customer account exists for that email, a password reset link has been sent."}


@router.post("/password-reset/admin-request")
def request_admin_password_reset(body: PasswordResetRequestIn, db: Session = Depends(get_db)):
    """Queue a customer reset request for admin verification, with an optional email notification."""
    generic_message = "If a customer account exists for that email, the admin has been notified to help with the reset."
    user = db.scalar(select(User).where(User.email == body.email.lower(), User.role == Role.CUSTOMER.value))
    if not user:
        return {"message": generic_message}

    pending = db.scalar(select(PasswordResetRequest).where(
        PasswordResetRequest.user_id == user.id, PasswordResetRequest.status == "PENDING"
    ))
    if pending:
        return {"message": generic_message}

    request = PasswordResetRequest(user_id=user.id)
    db.add(request)
    db.commit()
    try:
        send_admin_password_reset_request(user.name, user.email, user.phone)
    except Exception:
        # The request remains visible in the authenticated admin portal even if email is unavailable.
        logger.exception("Admin password reset request email delivery failed")
    return {"message": generic_message}


@router.post("/password-reset/confirm")
def confirm_password_reset(body: PasswordResetConfirmIn, db: Session = Depends(get_db)):
    token_hash = hashlib.sha256(body.token.encode()).hexdigest()
    reset = db.scalar(select(PasswordReset).where(PasswordReset.token_hash == token_hash))
    now = now_utc()
    if not reset or reset.used_at is not None or reset.expires_at <= now:
        raise HTTPException(400, "This password reset link is invalid or expired. Request a new one.")

    user = db.get(User, reset.user_id)
    if not user or user.role != Role.CUSTOMER.value:
        raise HTTPException(400, "This password reset link is invalid or expired. Request a new one.")
    user.password_hash = hash_password(body.password)
    reset.used_at = now
    for other in db.scalars(select(PasswordReset).where(
        PasswordReset.user_id == user.id, PasswordReset.id != reset.id, PasswordReset.used_at.is_(None)
    )):
        other.used_at = now
    db.commit()
    return {"message": "Password updated. You can now sign in with your new password."}


@router.get("/me")
def me(user: User = Depends(current_user)):
    return user_out(user)
