"""Admin portal: partners, bulk assignment, today's progress, payment checks, stats."""
import hashlib
import secrets
from typing import Optional
from datetime import timedelta

from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import FRONTEND_URL, MAX_ASSIGN, PRICES, TIMEZONE
from app.database import get_db
from app.models import CashCollection, CashHandover, Delivery, PasswordReset, PasswordResetRequest, PayStatus, Payment, Role, Slot, Subscription, User
from app.schemas import AssignIn, PartnerIn, RejectIn, payment_out, sub_out, user_out
from app.security import hash_password, require
from app.utils import iso, now_utc, today

router = APIRouter(prefix="/admin", tags=["admin"])
admin_only = require(Role.ADMIN)


@router.get("/customers")
def list_customers(_: User = Depends(admin_only), db: Session = Depends(get_db)):
    customers = db.scalars(select(User).where(User.role == Role.CUSTOMER.value).order_by(User.name)).all()
    return [{"id": u.id, "name": u.name, "email": u.email, "phone": u.phone} for u in customers]


@router.get("/password-reset-requests")
def list_password_reset_requests(_: User = Depends(admin_only), db: Session = Depends(get_db)):
    requests = db.scalars(
        select(PasswordResetRequest).where(PasswordResetRequest.status == "PENDING")
        .order_by(PasswordResetRequest.requested_at)
    ).all()
    return [{
        "id": item.id, "customer_id": item.customer.id, "customer_name": item.customer.name,
        "customer_email": item.customer.email, "customer_phone": item.customer.phone,
        "requested_at": iso(item.requested_at),
    } for item in requests]


@router.post("/customers/{customer_id}/password-reset")
def create_customer_password_reset(customer_id: int, identity_verified: bool = Body(..., embed=True),
                                   admin: User = Depends(admin_only), db: Session = Depends(get_db)):
    """Create a single-use reset link after the admin confirms identity verification."""
    if not identity_verified:
        raise HTTPException(400, "Verify the customer's identity before generating a reset link.")
    customer = db.get(User, customer_id)
    if not customer or customer.role != Role.CUSTOMER.value:
        raise HTTPException(404, "Customer not found")

    now = now_utc()
    for previous in db.scalars(select(PasswordReset).where(
        PasswordReset.user_id == customer.id, PasswordReset.used_at.is_(None)
    )):
        previous.used_at = now

    raw_token = secrets.token_urlsafe(32)
    reset = PasswordReset(
        user_id=customer.id,
        token_hash=hashlib.sha256(raw_token.encode()).hexdigest(),
        expires_at=now + timedelta(minutes=30),
    )
    db.add(reset)
    for item in db.scalars(select(PasswordResetRequest).where(
        PasswordResetRequest.user_id == customer.id, PasswordResetRequest.status == "PENDING"
    )):
        item.status = "COMPLETED"
        item.handled_at = now
        item.handled_by = admin.id
    db.commit()
    # Do not log the token or URL. Return it only once to the authenticated admin.
    return {"reset_url": f"{FRONTEND_URL}/?reset_token={raw_token}", "expires_in_minutes": 30}


# ---- delivery partners
@router.post("/partners", status_code=201)
def create_partner(body: PartnerIn, _: User = Depends(admin_only), db: Session = Depends(get_db)):
    if db.scalar(select(User).where(User.email == body.email.lower())):
        raise HTTPException(409, "Email already registered")
    p = User(name=body.name, email=body.email.lower(), phone=body.phone,
             password_hash=hash_password(body.password), role=Role.DELIVERY_PARTNER.value)
    db.add(p)
    db.commit()
    return user_out(p)


@router.get("/partners")
def list_partners(_: User = Depends(admin_only), db: Session = Depends(get_db)):
    return [user_out(u) for u in db.scalars(select(User).where(User.role == Role.DELIVERY_PARTNER.value))]


# ---- subscriptions and assignment
@router.get("/subscriptions")
def all_subscriptions(status: Optional[str] = None, slot: Optional[Slot] = None, unassigned: bool = False,
                      _: User = Depends(admin_only), db: Session = Depends(get_db)):
    q = select(Subscription).order_by(Subscription.id.desc())
    if status:
        q = q.where(Subscription.status == status.upper())
    if slot:
        q = q.where(Subscription.slot == slot.value)
    if unassigned:
        q = q.where(Subscription.partner_id.is_(None))
    if status and status.upper() == "ACTIVE":
        q = q.where((Subscription.payment_method != Payment.UPI.value) |
                    (Subscription.payment_status == PayStatus.PAID.value))
    return [sub_out(s, admin=True) for s in db.scalars(q)]


@router.post("/assignments")
def assign_to_partner(body: AssignIn, _: User = Depends(admin_only), db: Session = Depends(get_db)):
    """Give 1 to 50 customers' subscriptions to one delivery partner."""
    partner = db.get(User, body.partner_id)
    if not partner or partner.role != Role.DELIVERY_PARTNER.value:
        raise HTTPException(422, "partner_id is not a delivery partner")
    ids = list(dict.fromkeys(body.subscription_ids))
    subs = db.scalars(select(Subscription).where(Subscription.id.in_(ids))).all()
    missing = sorted(set(ids) - {s.id for s in subs})
    if missing:
        raise HTTPException(404, f"Subscriptions not found: {missing}")
    inactive = [s.id for s in subs if s.status != "ACTIVE"]
    if inactive:
        raise HTTPException(409, f"Subscriptions are not active: {inactive}")
    unpaid_upi = [s.id for s in subs if s.payment_method == Payment.UPI.value and s.payment_status != PayStatus.PAID.value]
    if unpaid_upi:
        raise HTTPException(409, f"UPI subscriptions must be prepaid and confirmed before assignment: {unpaid_upi}")
    no_pin = [s.id for s in subs if s.latitude is None or s.longitude is None]
    if no_pin:
        raise HTTPException(422, f"Subscriptions have no map location: {no_pin}")
    for s in subs:
        if s.partner_id != partner.id:
            s.partner_id = partner.id
            for d in s.deliveries:
                d.route_order = None  # the partner's route is planned again
    db.commit()
    return {"assigned": len(subs), "max_per_assignment": MAX_ASSIGN, "partner": user_out(partner)}


# ---- today's progress
@router.get("/progress")
def progress(slot: Optional[Slot] = None, _: User = Depends(admin_only), db: Session = Depends(get_db)):
    q = (select(Delivery, Subscription)
         .join(Subscription, Delivery.subscription_id == Subscription.id)
         .where(Delivery.delivery_date == today(), Subscription.status != "CANCELLED"))
    if slot:
        q = q.where(Subscription.slot == slot.value)
    rows = db.execute(q).all()

    names = {u.id: u.name for u in db.scalars(select(User).where(User.role == Role.DELIVERY_PARTNER.value))}
    per = {pid: {"partner_id": pid, "partner_name": name, "assigned": 0, "delivered": 0, "failed": 0, "skipped": 0, "pending": 0}
           for pid, name in names.items()}
    unassigned, failures, skips = 0, [], []
    for d, s in rows:
        if s.partner_id is None:
            if d.status == "SKIPPED":
                skips.append({"delivery_id": d.id, "date": d.delivery_date.isoformat(), "customer_name": s.customer.name,
                              "customer_phone": s.customer.phone, "address": s.address, "slot": s.slot,
                              "partner_name": "Unassigned", "reason": d.failure_reason})
            else:
                unassigned += 1
            continue
        p = per.setdefault(s.partner_id, {"partner_id": s.partner_id, "partner_name": "Unknown", "assigned": 0,
                                          "delivered": 0, "failed": 0, "skipped": 0, "pending": 0})
        p["assigned"] += 1
        p[{"DELIVERED": "delivered", "FAILED": "failed", "SKIPPED": "skipped"}.get(d.status, "pending")] += 1
        if d.status == "FAILED":
            failures.append({
                "delivery_id": d.id, "customer_name": s.customer.name, "customer_phone": s.customer.phone,
                "address": s.address, "slot": s.slot, "partner_name": p["partner_name"],
                "reason": d.failure_reason, "completed_at": iso(d.completed_at),
            })
        if d.status == "SKIPPED":
            skips.append({"delivery_id": d.id, "date": d.delivery_date.isoformat(), "customer_name": s.customer.name,
                          "customer_phone": s.customer.phone, "address": s.address, "slot": s.slot,
                          "partner_name": p["partner_name"], "reason": d.failure_reason})
    upcoming_skips = db.execute(
        select(Delivery, Subscription).join(Subscription, Delivery.subscription_id == Subscription.id)
        .where(Delivery.delivery_date > today(), Delivery.status == "SKIPPED", Subscription.status != "CANCELLED")
        .order_by(Delivery.delivery_date)
    ).all()
    for d, s in upcoming_skips:
        skips.append({"delivery_id": d.id, "date": d.delivery_date.isoformat(), "customer_name": s.customer.name,
                      "customer_phone": s.customer.phone, "address": s.address, "slot": s.slot,
                      "partner_name": s.partner.name if s.partner else "Unassigned", "reason": d.failure_reason})
    partners = sorted(per.values(), key=lambda p: p["partner_name"])
    return {
        "partners": partners,
        "unassigned": unassigned,
        "totals": {k: sum(p[k] for p in partners) for k in ("assigned", "delivered", "failed", "skipped", "pending")},
        "failures": failures, "skips": skips,
    }


@router.get("/cash-handovers")
def cash_handovers(_: User = Depends(admin_only), db: Session = Depends(get_db)):
    day = today()
    partners = {u.id: u.name for u in db.scalars(select(User).where(User.role == Role.DELIVERY_PARTNER.value))}
    totals = {pid: {"partner_id": pid, "partner_name": name, "collected": 0.0, "handed_over": 0.0,
                    "awaiting_confirmation": 0.0, "not_submitted": 0.0} for pid, name in partners.items()}
    collections = db.execute(
        select(CashCollection, Delivery).join(Delivery, CashCollection.delivery_id == Delivery.id)
        .where(Delivery.delivery_date == day)
    ).all()
    for collection, _ in collections:
        row = totals.setdefault(collection.partner_id, {"partner_id": collection.partner_id,
            "partner_name": partners.get(collection.partner_id, "Unknown"), "collected": 0.0,
            "handed_over": 0.0, "awaiting_confirmation": 0.0, "not_submitted": 0.0})
        row["collected"] += collection.amount
        if collection.handover_id is None:
            row["not_submitted"] += collection.amount
    handovers = db.execute(
        select(CashHandover, User).join(User, CashHandover.partner_id == User.id)
        .where(CashHandover.handover_date == day).order_by(CashHandover.submitted_at.desc())
    ).all()
    handover_list = []
    for h, partner in handovers:
        row = totals.setdefault(h.partner_id, {"partner_id": h.partner_id, "partner_name": partner.name,
            "collected": 0.0, "handed_over": 0.0, "awaiting_confirmation": 0.0, "not_submitted": 0.0})
        row["handed_over" if h.status == "RECEIVED" else "awaiting_confirmation"] += h.amount
        handover_list.append({"id": h.id, "partner_id": h.partner_id, "partner_name": partner.name,
                              "amount": h.amount, "status": h.status, "submitted_at": iso(h.submitted_at),
                              "received_at": iso(h.received_at)})
    return {"date": day.isoformat(), "partners": sorted(totals.values(), key=lambda p: p["partner_name"]),
            "handovers": handover_list}


@router.post("/cash-handovers/{handover_id}/confirm")
def confirm_cash_handover(handover_id: int, admin: User = Depends(admin_only), db: Session = Depends(get_db)):
    handover = db.get(CashHandover, handover_id)
    if not handover:
        raise HTTPException(404, "Cash handover not found")
    if handover.status != "SUBMITTED":
        raise HTTPException(409, "Cash handover is already confirmed")
    handover.status, handover.received_at, handover.received_by = "RECEIVED", now_utc(), admin.id
    db.commit()
    return {"id": handover.id, "status": handover.status, "amount": handover.amount}


# ---- payments: the admin checks the bank account, then confirms
@router.get("/payments")
def list_payments(status: PayStatus = PayStatus.SUBMITTED, _: User = Depends(admin_only),
                  db: Session = Depends(get_db)):
    q = select(Subscription).where(
        Subscription.payment_method.in_([Payment.UPI.value, Payment.POSTPAID.value]),
        Subscription.payment_status == status.value,
    )
    if status == PayStatus.UNPAID:
        q = q.where((Subscription.payment_method == Payment.UPI.value) |
                    ((Subscription.payment_method == Payment.POSTPAID.value) &
                     (Subscription.status == "COMPLETED") & (Subscription.end_date <= today())))
    subs = db.scalars(q.order_by(Subscription.payment_submitted_at.desc(), Subscription.id.desc())).all()
    return [payment_out(s) for s in subs]


def _submitted_sub(db: Session, sub_id: int) -> Subscription:
    sub = db.get(Subscription, sub_id)
    if not sub or sub.payment_method not in (Payment.UPI.value, Payment.POSTPAID.value):
        raise HTTPException(404, "UPI payment not found")
    if sub.payment_status != PayStatus.SUBMITTED.value:
        raise HTTPException(409, "No payment is waiting to be checked for this subscription")
    return sub


@router.post("/payments/{sub_id}/verify")
def verify_payment(sub_id: int, admin: User = Depends(admin_only), db: Session = Depends(get_db)):
    """Only call this after seeing the money (and its reference) in the bank account."""
    sub = _submitted_sub(db, sub_id)
    sub.payment_status = PayStatus.PAID.value
    sub.payment_verified_at, sub.payment_verified_by, sub.payment_note = now_utc(), admin.id, None
    db.commit()
    return payment_out(sub)


@router.post("/payments/{sub_id}/reject")
def reject_payment(sub_id: int, body: RejectIn, admin: User = Depends(admin_only), db: Session = Depends(get_db)):
    sub = _submitted_sub(db, sub_id)
    sub.payment_status = PayStatus.REJECTED.value
    sub.payment_verified_at, sub.payment_verified_by, sub.payment_note = now_utc(), admin.id, body.reason.strip()
    db.commit()
    return payment_out(sub)


# ---- overview
@router.get("/stats")
def stats(_: User = Depends(admin_only), db: Session = Depends(get_db)):
    day = today()
    tomorrow = day + timedelta(days=1)
    subscriptions = db.scalars(select(Subscription).where(Subscription.status != "CANCELLED")).all()
    litres_per_pack = {"HALF_LITRE": 0.5, "FULL_LITRE": 1.0}
    litres_booked = sum(
        litres_per_pack.get(s.size, 0) * s.quantity
        * sum(1 for d in s.deliveries if d.status in ("PENDING", "DELIVERED"))
        for s in subscriptions
    )
    revenue_booked = sum(
        (s.total_price if s.payment_method == Payment.UPI.value else
         PRICES.get(s.size, 0) * s.quantity * sum(1 for d in s.deliveries if d.status in ("PENDING", "DELIVERED")))
        for s in subscriptions
    )
    revenue_verified = 0.0
    for sub in subscriptions:
        if sub.payment_method == Payment.UPI.value and sub.payment_status == PayStatus.PAID.value:
            revenue_verified += sub.total_price
        elif sub.payment_method == Payment.POSTPAID.value and sub.payment_status == PayStatus.PAID.value:
            revenue_verified += PRICES.get(sub.size, 0) * sub.quantity * sum(
                1 for d in sub.deliveries if d.status == "DELIVERED"
            )
    # Cash collected by a partner is not office revenue until admin confirms
    # the physical handover.
    revenue_verified += db.scalar(
        select(func.coalesce(func.sum(CashHandover.amount), 0))
        .where(CashHandover.status == "RECEIVED")
    )
    tomorrow_by_slot = {"MORNING": 0.0, "EVENING": 0.0}
    tomorrow_customers_by_slot = {"MORNING": set(), "EVENING": set()}
    tomorrow_rows = db.execute(
        select(Subscription).join(Delivery, Delivery.subscription_id == Subscription.id)
        .where(Delivery.delivery_date == tomorrow, Delivery.status == "PENDING", Subscription.status != "CANCELLED")
    ).scalars().all()
    for sub in tomorrow_rows:
        tomorrow_by_slot[sub.slot] += litres_per_pack.get(sub.size, 0) * sub.quantity
        tomorrow_customers_by_slot[sub.slot].add(sub.customer_id)
    postpaid_due_subs = db.scalars(select(Subscription).where(
        Subscription.payment_method == Payment.POSTPAID.value, Subscription.status == "COMPLETED",
        Subscription.end_date <= day, Subscription.payment_status != PayStatus.PAID.value,
    )).all()
    postpaid_due = sum(
        PRICES.get(s.size, 0) * s.quantity
        * sum(1 for d in s.deliveries if d.status == "DELIVERED")
        for s in postpaid_due_subs
    )
    cash_collected_today = db.scalar(
        select(func.coalesce(func.sum(CashCollection.amount), 0))
        .join(Delivery, CashCollection.delivery_id == Delivery.id).where(Delivery.delivery_date == day)
    )
    def count(model, *conds):
        return db.scalar(select(func.count()).select_from(model).where(*conds))

    return {
        "timezone": TIMEZONE,
        "customers": count(User, User.role == Role.CUSTOMER.value),
        "partners": count(User, User.role == Role.DELIVERY_PARTNER.value),
        "active_subscriptions": count(Subscription, Subscription.status == "ACTIVE"),
        "revenue_booked": round(revenue_booked, 2),
        "revenue_verified": round(revenue_verified, 2),
        "litres_booked": litres_booked,
        "litres_tomorrow": sum(tomorrow_by_slot.values()),
        "litres_morning_tomorrow": tomorrow_by_slot["MORNING"],
        "litres_evening_tomorrow": tomorrow_by_slot["EVENING"],
        "customers_tomorrow": len(tomorrow_customers_by_slot["MORNING"] | tomorrow_customers_by_slot["EVENING"]),
        "customers_morning_tomorrow": len(tomorrow_customers_by_slot["MORNING"]),
        "customers_evening_tomorrow": len(tomorrow_customers_by_slot["EVENING"]),
        "postpaid_due": round(postpaid_due, 2),
        "cash_collected_today": round(cash_collected_today, 2),
        "payments_to_check": count(Subscription, Subscription.payment_status == PayStatus.SUBMITTED.value),
        "deliveries_today": count(Delivery, Delivery.delivery_date == day),
        "delivered_today": count(Delivery, Delivery.delivery_date == day, Delivery.status == "DELIVERED"),
        "failed_today": count(Delivery, Delivery.delivery_date == day, Delivery.status == "FAILED"),
    }
