"""Server-side subscription pricing rules."""
from app.config import PRICES
from app.models import Payment

MONTHLY_PREPAID_DISCOUNT = 0.05


def plan_price(size: str, quantity: int, billable_days: int, plan_days: int,
               payment_method: str) -> tuple[float, float]:
    subtotal = PRICES.get(size, 0.0) * quantity * billable_days
    discount = (round(subtotal * MONTHLY_PREPAID_DISCOUNT, 2)
                if payment_method == Payment.UPI.value and plan_days == 30 else 0.0)
    return round(subtotal - discount, 2), discount
