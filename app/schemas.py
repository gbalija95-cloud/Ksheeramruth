"""Request formats and response helpers."""
from datetime import date
from typing import Optional

from pydantic import BaseModel, Field

from app.config import MAX_ASSIGN, PRICES
from app.billing import plan_price
from app.models import Payment, Size, Slot, Subscription, User
from app.utils import iso


class RegisterIn(BaseModel):
    name: str = Field(min_length=2, max_length=100)
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    phone: str = Field(min_length=10, max_length=15)
    password: str = Field(min_length=6, max_length=100)
    address: Optional[str] = None


class LoginIn(BaseModel):
    email: str
    password: str


class PasswordResetRequestIn(BaseModel):
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class PasswordResetConfirmIn(BaseModel):
    token: str = Field(min_length=32, max_length=200)
    password: str = Field(min_length=8, max_length=100)


class PartnerIn(BaseModel):
    name: str = Field(min_length=2)
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    phone: str = Field(min_length=10, max_length=15)
    password: str = Field(min_length=6)


class SubscriptionIn(BaseModel):
    size: Size
    quantity: int = Field(ge=1, le=10)
    plan_days: int = 15
    slot: Slot
    payment_method: Payment
    address: str = Field(min_length=5, max_length=300)
    latitude: float = Field(ge=-90, le=90)      # delivery pin on the map
    longitude: float = Field(ge=-180, le=180)
    start_date: Optional[date] = None  # defaults to tomorrow


class PaymentRefIn(BaseModel):
    # UPI transaction reference (UTR), shown in the customer's UPI app after paying.
    reference: str = Field(pattern=r"^[A-Za-z0-9]{8,35}$")


class AssignIn(BaseModel):
    partner_id: int
    subscription_ids: list[int] = Field(min_length=1, max_length=MAX_ASSIGN)


class FailIn(BaseModel):
    reason: str = Field(min_length=3, max_length=200)


class RejectIn(BaseModel):
    reason: str = Field(min_length=3, max_length=200)


def user_out(u: User) -> dict:
    return {"id": u.id, "name": u.name, "email": u.email, "phone": u.phone, "role": u.role, "address": u.address}


def sub_out(s: Subscription, admin: bool = False) -> dict:
    done = sum(1 for d in s.deliveries if d.status == "DELIVERED")
    failed = sum(1 for d in s.deliveries if d.status == "FAILED")
    unit_price = PRICES.get(s.size, 0)
    delivered_total = round(done * unit_price * s.quantity, 2)
    billable_days = sum(1 for d in s.deliveries if d.status != "SKIPPED")
    expected_total, expected_discount = plan_price(s.size, s.quantity, billable_days, s.plan_days, s.payment_method)
    discount_amount = expected_discount if abs(s.total_price - expected_total) < 0.01 else 0.0
    cash_paid = sum(d.cash_collection.amount for d in s.deliveries if d.cash_collection is not None)
    if s.payment_method == Payment.POSTPAID.value:
        amount_paid = delivered_total if s.payment_status == "PAID" else 0.0
        amount_due = max(0.0, delivered_total - amount_paid)
    elif s.payment_method == Payment.CASH.value:
        amount_paid = cash_paid
        amount_due = max(0.0, delivered_total - amount_paid)
    else:
        amount_paid = s.total_price if s.payment_status == "PAID" else 0.0
        amount_due = max(0.0, s.total_price - amount_paid)
    out = {
        "id": s.id, "customer_id": s.customer_id, "partner_id": s.partner_id,
        "partner_name": s.partner.name if s.partner else None, "milk": "BUFFALO",
        "size": s.size, "quantity": s.quantity, "plan_days": s.plan_days, "slot": s.slot,
        "payment_method": s.payment_method, "address": s.address,
        "latitude": s.latitude, "longitude": s.longitude, "start_date": s.start_date,
        "end_date": s.end_date, "total_price": s.total_price, "status": s.status,
        "discount_amount": discount_amount,
        "delivered_total": delivered_total, "amount_paid": amount_paid,
        "amount_due": amount_due,
        "payment_status": s.payment_status, "payment_reference": s.payment_reference,
        "payment_note": s.payment_note,
        "deliveries_done": done, "deliveries_failed": failed, "deliveries_total": len(s.deliveries),
        "deliveries_skipped": sum(1 for d in s.deliveries if d.status == "SKIPPED"),
        "delivery_schedule": [{"id": d.id, "date": d.delivery_date, "status": d.status, "reason": d.failure_reason} for d in sorted(s.deliveries, key=lambda x: x.delivery_date)],
    }
    if admin:
        out["customer_name"] = s.customer.name
        out["customer_phone"] = s.customer.phone
    return out


def payment_out(s: Subscription) -> dict:
    """What the admin needs to match a payment against the bank statement."""
    delivered_count = sum(1 for d in s.deliveries if d.status == "DELIVERED")
    billable_days = sum(1 for d in s.deliveries if d.status != "SKIPPED")
    expected_total, expected_discount = plan_price(s.size, s.quantity, billable_days, s.plan_days, s.payment_method)
    discount_amount = expected_discount if abs(s.total_price - expected_total) < 0.01 else 0.0
    amount = round(PRICES.get(s.size, 0) * s.quantity * delivered_count, 2) if s.payment_method == Payment.POSTPAID.value else s.total_price
    return {
        "subscription_id": s.id, "customer_name": s.customer.name, "customer_phone": s.customer.phone,
        "amount": amount, "discount_amount": discount_amount,
        "reference": s.payment_reference, "status": s.payment_status,
        "payment_method": s.payment_method, "due_date": s.end_date,
        "submitted_at": iso(s.payment_submitted_at), "verified_at": iso(s.payment_verified_at),
        "note": s.payment_note,
    }
