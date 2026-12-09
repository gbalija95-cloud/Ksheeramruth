"""Customer portal: pricing, subscriptions and UPI payment."""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import PLAN_DAYS, PRICES, TIMEZONE, UPI_ID, UPI_NAME
from app.billing import MONTHLY_PREPAID_DISCOUNT, plan_price
from app.database import get_db
from app.models import Delivery, PayStatus, Payment, Role, Subscription, User
from app.schemas import PaymentRefIn, SubscriptionIn, sub_out
from app.security import require
from app.utils import now_utc, today

router = APIRouter(tags=["customer"])


def _postpaid_due(sub: Subscription) -> float:
    delivered = sum(1 for d in sub.deliveries if d.status == "DELIVERED")
    return round(PRICES.get(sub.size, 0) * sub.quantity * delivered, 2)


@router.get("/pricing")
def pricing():
    return {"milk": "BUFFALO", "price_per_day": PRICES, "plans_days": sorted(PLAN_DAYS),
            "monthly_prepaid_discount_percent": round(MONTHLY_PREPAID_DISCOUNT * 100)}


@router.get("/payment-info")
def payment_info():
    """Business UPI details for the pay screen. `configured` is false until UPI_ID is set."""
    return {"configured": bool(UPI_ID), "upi_id": UPI_ID, "payee_name": UPI_NAME}


@router.post("/subscriptions", status_code=201)
def create_subscription(body: SubscriptionIn, user: User = Depends(require(Role.CUSTOMER)),
                        db: Session = Depends(get_db)):
    is_one_day_cash = body.plan_days == 1 and body.payment_method == Payment.CASH
    if body.plan_days not in PLAN_DAYS and not is_one_day_cash:
        raise HTTPException(422, f"plan_days must be one of {sorted(PLAN_DAYS)}")
    if body.payment_method == Payment.POSTPAID:
        raise HTTPException(422, "New UPI subscriptions must be prepaid. Choose UPI or cash on delivery.")
    old_postpaid = db.scalars(select(Subscription).where(
        Subscription.customer_id == user.id, Subscription.payment_method == Payment.POSTPAID.value,
        Subscription.status == "COMPLETED", Subscription.end_date <= today(),
        Subscription.payment_status != PayStatus.PAID.value,
    )).all()
    if any(_postpaid_due(s) > 0 for s in old_postpaid):
        raise HTTPException(409, "Please pay the previous subscription's final UPI bill before starting another plan.")
    start = body.start_date or (today() + timedelta(days=1))
    if start < today():
        raise HTTPException(422, "start_date cannot be in the past")
    if body.plan_days == 1 and (body.payment_method != Payment.CASH or start != today() + timedelta(days=1)):
        raise HTTPException(422, "One-time delivery is cash on delivery and can only be booked for tomorrow.")
    total, _ = plan_price(body.size.value, body.quantity, body.plan_days, body.plan_days,
                          body.payment_method.value)
    sub = Subscription(
        customer_id=user.id, size=body.size.value, quantity=body.quantity, plan_days=body.plan_days,
        slot=body.slot.value, payment_method=body.payment_method.value, address=body.address,
        latitude=round(body.latitude, 6), longitude=round(body.longitude, 6),
        start_date=start, end_date=start + timedelta(days=body.plan_days - 1), total_price=total,
        payment_status=PayStatus.UNPAID.value,
    )
    sub.deliveries = [Delivery(delivery_date=start + timedelta(days=i)) for i in range(body.plan_days)]
    db.add(sub)
    db.commit()
    return sub_out(sub)


@router.get("/subscriptions/me")
def my_subscriptions(user: User = Depends(require(Role.CUSTOMER)), db: Session = Depends(get_db)):
    subs = db.scalars(
        select(Subscription).where(Subscription.customer_id == user.id).order_by(Subscription.id.desc())
    ).all()
    return [sub_out(s) for s in subs]


@router.post("/subscriptions/{sub_id}/deliveries/{delivery_id}/skip")
def skip_delivery(sub_id: int, delivery_id: int, user: User = Depends(require(Role.CUSTOMER)),
                  db: Session = Depends(get_db)):
    sub = db.get(Subscription, sub_id)
    if not sub or sub.customer_id != user.id:
        raise HTTPException(404, "Subscription not found")
    if sub.status != "ACTIVE":
        raise HTTPException(409, "This subscription is not active")
    if sub.payment_method == Payment.UPI.value and sub.payment_status not in (PayStatus.UNPAID.value, PayStatus.REJECTED.value):
        raise HTTPException(409, "Delivery dates can only be skipped before UPI payment is submitted.")
    delivery = db.get(Delivery, delivery_id)
    if not delivery or delivery.subscription_id != sub.id or delivery.status != "PENDING":
        raise HTTPException(409, "This delivery cannot be skipped")
    local_now = datetime.now(ZoneInfo(TIMEZONE))
    if delivery.delivery_date <= local_now.date():
        raise HTTPException(409, "Only future delivery dates can be skipped")
    if delivery.delivery_date == local_now.date() + timedelta(days=1) and local_now.hour >= 22:
        raise HTTPException(409, "Tomorrow's delivery can only be skipped before 10:00 PM")
    delivery.status = "SKIPPED"
    delivery.failure_reason = "Skipped by customer"
    delivery.completed_at = now_utc()
    if sub.payment_method == Payment.UPI.value:
        active_days = sum(1 for d in sub.deliveries if d.status != "SKIPPED")
        sub.total_price, _ = plan_price(sub.size, sub.quantity, active_days, sub.plan_days, sub.payment_method)
    if not any(d.status == "PENDING" for d in sub.deliveries):
        sub.status = "COMPLETED"
    db.commit()
    return sub_out(sub)


@router.post("/subscriptions/{sub_id}/payment")
def submit_payment(sub_id: int, body: PaymentRefIn, user: User = Depends(require(Role.CUSTOMER)),
                   db: Session = Depends(get_db)):
    """Customer reports a UPI payment. This does NOT mark it paid: the admin checks the bank first."""
    sub = db.get(Subscription, sub_id)
    if not sub or sub.customer_id != user.id:
        raise HTTPException(404, "Subscription not found")
    if sub.payment_method not in (Payment.UPI.value, Payment.POSTPAID.value):
        raise HTTPException(409, "This subscription does not use UPI")
    if sub.status == "CANCELLED":
        raise HTTPException(409, "Subscription is cancelled")
    if sub.payment_method == Payment.POSTPAID.value and sub.status != "COMPLETED":
        raise HTTPException(409, "The final postpaid bill is available after the subscription ends")
    if sub.payment_method == Payment.POSTPAID.value and sub.end_date > today():
        raise HTTPException(409, "The final postpaid bill is available after the last subscription day")
    if sub.payment_status not in (PayStatus.UNPAID.value, PayStatus.REJECTED.value):
        raise HTTPException(409, "Payment is already submitted or confirmed")
    ref = body.reference.upper()
    clash = db.scalar(select(Subscription).where(Subscription.payment_reference == ref, Subscription.id != sub.id))
    if clash:
        raise HTTPException(409, "This reference was already used for another order")
    sub.payment_reference = ref
    sub.payment_status = PayStatus.SUBMITTED.value
    sub.payment_submitted_at = now_utc()
    sub.payment_note = None
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "This reference was already used for another order")
    return sub_out(sub)


@router.post("/subscriptions/{sub_id}/cancel")
def cancel_subscription(sub_id: int, user: User = Depends(require(Role.CUSTOMER)), db: Session = Depends(get_db)):
    sub = db.get(Subscription, sub_id)
    if not sub or sub.customer_id != user.id:
        raise HTTPException(404, "Subscription not found")
    if sub.status != "ACTIVE":
        raise HTTPException(409, "Subscription is not active")
    sub.status = "CANCELLED"
    for d in sub.deliveries:
        if d.status == "PENDING" and d.delivery_date >= today():
            db.delete(d)
    db.commit()
    return sub_out(sub)
