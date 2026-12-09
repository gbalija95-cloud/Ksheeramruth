"""Delivery partner portal: today's route on a map, mark delivered / not delivered."""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import routing
from app.config import DEPOT_LAT, DEPOT_LNG, PRICES
from app.database import get_db
from app.models import CashCollection, CashHandover, Delivery, PayStatus, Payment, Role, Slot, Subscription, User
from app.schemas import FailIn
from app.security import require
from app.utils import iso, now_utc, today

router = APIRouter(prefix="/partner", tags=["delivery partner"])
partner_only = require(Role.DELIVERY_PARTNER)


def _rows(db: Session, partner_id: int, slot: Slot):
    return db.execute(
        select(Delivery, Subscription, User)
        .join(Subscription, Delivery.subscription_id == Subscription.id)
        .join(User, Subscription.customer_id == User.id)
        .where(Subscription.partner_id == partner_id, Subscription.status != "CANCELLED",
               Subscription.slot == slot.value, Delivery.delivery_date == today(),
               ((Subscription.payment_method != Payment.UPI.value) |
                (Subscription.payment_status == PayStatus.PAID.value)))
    ).all()


def _start_point(rows, lat: Optional[float], lng: Optional[float]):
    """Where the route starts: the partner's position, else the last stop they finished, else the dairy."""
    if lat is not None and lng is not None:
        return (lat, lng)
    handled = [(d.completed_at, s) for d, s, _ in rows if d.status in ("DELIVERED", "FAILED") and d.completed_at and s.latitude is not None]
    if handled:
        s = max(handled, key=lambda x: x[0])[1]
        return (s.latitude, s.longitude)
    if DEPOT_LAT is not None and DEPOT_LNG is not None:
        return (DEPOT_LAT, DEPOT_LNG)
    return None


def _cash_due_for_delivery(delivery: Delivery) -> float:
    """COD is daily except weekly/15-day plans, which settle at their final delivery."""
    sub = delivery.subscription
    if sub.payment_method != Payment.CASH.value:
        return 0.0
    daily_amount = round(PRICES.get(sub.size, 0) * sub.quantity, 2)
    if sub.plan_days not in (7, 15):
        return daily_amount

    pending_others = any(
        other.id != delivery.id and other.status == "PENDING" for other in sub.deliveries
    )
    if delivery.delivery_date < sub.end_date and pending_others:
        return 0.0

    delivered_count = sum(1 for other in sub.deliveries if other.status == "DELIVERED")
    if delivery.status == "PENDING":
        delivered_count += 1  # This delivery is charged only once the agent delivers it.
    collected = sum(
        other.cash_collection.amount for other in sub.deliveries if other.cash_collection is not None
    )
    return max(0.0, round(daily_amount * delivered_count - collected, 2))


def _ensure_order(db: Session, rows, start, force: bool):
    """Plan the pending stops. The order is saved, so it stays stable as the day goes on."""
    pending = [(d, s) for d, s, _ in rows if d.status == "PENDING" and s.latitude is not None]
    if not pending:
        return None
    if not force and all(d.route_order is not None for d, _ in pending):
        return None
    result = routing.plan([(s.latitude, s.longitude) for _, s in pending], start)
    for rank, idx in enumerate(result["order"], 1):
        pending[idx][0].route_order = rank
    db.commit()
    return result


def _route_payload(rows, start, planning):
    def stop(d, s, c, sequence=None, leg_km=None):
        cash_amount = _cash_due_for_delivery(d) if s.payment_method == Payment.CASH.value else 0
        return {
            "delivery_id": d.id, "status": d.status, "sequence": sequence, "leg_km": leg_km,
            "date": d.delivery_date.isoformat(),
            "customer_name": c.name, "customer_phone": c.phone, "address": s.address,
            "latitude": s.latitude, "longitude": s.longitude, "size": s.size, "quantity": s.quantity,
            "payment_method": s.payment_method, "payment_status": s.payment_status, "plan_days": s.plan_days,
            "cash_amount": cash_amount, "cash_due_today": cash_amount > 0,
            "cash_collected": d.cash_collection is not None,
            "cash_collected_amount": d.cash_collection.amount if d.cash_collection is not None else 0,
            "failure_reason": d.failure_reason, "completed_at": iso(d.completed_at),
        }

    pending = sorted([r for r in rows if r[0].status == "PENDING" and r[1].latitude is not None],
                     key=lambda r: r[0].route_order or 0)
    unmapped = [r for r in rows if r[0].status == "PENDING" and r[1].latitude is None]
    handled = sorted([r for r in rows if r[0].status != "PENDING"], key=lambda r: r[0].completed_at or now_utc())

    stops, prev, total_km = [], start, 0.0
    for rank, (d, s, c) in enumerate(pending, 1):
        here = (s.latitude, s.longitude)
        leg = round(routing.haversine_km(prev, here), 1) if prev else None
        total_km += leg or 0
        stops.append(stop(d, s, c, rank, leg))
        prev = here

    return {
        "summary": {
            "assigned": len(rows),
            "delivered": sum(1 for r in rows if r[0].status == "DELIVERED"),
            "failed": sum(1 for r in rows if r[0].status == "FAILED"),
            "skipped": sum(1 for r in rows if r[0].status == "SKIPPED"),
            "remaining": len(pending) + len(unmapped),
        },
        "start": {"latitude": start[0], "longitude": start[1]} if start else None,
        "stops": stops,                                           # pending, in visiting order
        "unmapped": [stop(d, s, c) for d, s, c in unmapped],      # pending but no map pin
        "completed": [stop(d, s, c) for d, s, c in handled],      # delivered or not delivered
        "approx_km": round(total_km, 1),
        "planning": planning,  # set only when the route was (re)planned in this request
    }


def _add_route_extras(db: Session, user: User, slot: Slot, payload: dict) -> dict:
    skipped = db.execute(
        select(Delivery, Subscription, User).join(Subscription, Delivery.subscription_id == Subscription.id)
        .join(User, Subscription.customer_id == User.id)
        .where(Subscription.partner_id == user.id, Subscription.status == "ACTIVE", Subscription.slot == slot.value,
               Delivery.delivery_date > today(), Delivery.status == "SKIPPED")
        .order_by(Delivery.delivery_date)
    ).all()
    payload["upcoming_skips"] = [
        {"date": d.delivery_date.isoformat(), "customer_name": c.name, "customer_phone": c.phone, "address": s.address,
         "reason": d.failure_reason or "Skipped"} for d, s, c in skipped
    ]
    payload["cash_to_handover"] = round(db.scalar(
        select(func.coalesce(func.sum(CashCollection.amount), 0))
        .join(Delivery, CashCollection.delivery_id == Delivery.id)
        .where(CashCollection.partner_id == user.id, CashCollection.handover_id.is_(None),
               Delivery.delivery_date == today())
    ), 2)
    payload["cash_pending_deliveries"] = db.scalar(
        select(func.count()).select_from(Delivery).join(Subscription, Delivery.subscription_id == Subscription.id)
        .where(Subscription.partner_id == user.id, Subscription.payment_method == Payment.CASH.value,
               Delivery.delivery_date == today(), Delivery.status == "PENDING")
    )
    handover = db.scalar(select(CashHandover).where(
        CashHandover.partner_id == user.id, CashHandover.handover_date == today()
    ))
    payload["cash_handover_status"] = handover.status if handover else None
    return payload


@router.get("/route")
def todays_route(slot: Slot = Slot.MORNING, lat: Optional[float] = Query(None, ge=-90, le=90),
                 lng: Optional[float] = Query(None, ge=-180, le=180),
                 user: User = Depends(partner_only), db: Session = Depends(get_db)):
    rows = _rows(db, user.id, slot)
    start = _start_point(rows, lat, lng)
    planning = _ensure_order(db, rows, start, force=False)
    return _add_route_extras(db, user, slot, _route_payload(rows, start, planning))


@router.post("/route/optimize")
def reoptimize_route(slot: Slot = Slot.MORNING, lat: Optional[float] = Query(None, ge=-90, le=90),
                     lng: Optional[float] = Query(None, ge=-180, le=180),
                     user: User = Depends(partner_only), db: Session = Depends(get_db)):
    """Re-plan the remaining stops, e.g. from where the partner is now."""
    rows = _rows(db, user.id, slot)
    start = _start_point(rows, lat, lng)
    planning = _ensure_order(db, rows, start, force=True)
    return _add_route_extras(db, user, slot, _route_payload(rows, start, planning))


def _own_pending_delivery(db: Session, delivery_id: int, user: User) -> Delivery:
    d = db.get(Delivery, delivery_id)
    if not d or d.subscription.partner_id != user.id:
        raise HTTPException(404, "Delivery not found")
    if d.subscription.payment_method == Payment.UPI.value and d.subscription.payment_status != PayStatus.PAID.value:
        raise HTTPException(409, "This prepaid UPI subscription has not been confirmed by admin yet")
    if d.status != "PENDING":
        raise HTTPException(409, "This delivery is already closed")
    if d.delivery_date != today():
        raise HTTPException(409, "This delivery is not scheduled for today")
    return d


def _close_if_done(d: Delivery) -> None:
    sub = d.subscription
    if not any(x.status == "PENDING" for x in sub.deliveries):
        sub.status = "COMPLETED"


@router.post("/deliveries/{delivery_id}/complete")
def complete_delivery(delivery_id: int, user: User = Depends(partner_only), db: Session = Depends(get_db)):
    d = _own_pending_delivery(db, delivery_id, user)
    sub = d.subscription
    if (sub.payment_method == Payment.CASH.value and sub.plan_days in (7, 15)
            and _cash_due_for_delivery(d) > 0 and d.cash_collection is None):
        raise HTTPException(409, "Collect the cash on this final delivery day before marking it delivered")
    d.status, d.completed_at = "DELIVERED", now_utc()
    cash_due = _cash_due_for_delivery(d)
    if (sub.payment_method == Payment.CASH.value and sub.plan_days not in (7, 15)
            and cash_due > 0 and not db.scalar(
        select(CashCollection).where(CashCollection.delivery_id == d.id)
    )):
        db.add(CashCollection(delivery_id=d.id, partner_id=user.id,
                              amount=cash_due))
    _close_if_done(d)
    db.commit()
    return {"delivery_id": d.id, "status": d.status}


@router.post("/deliveries/{delivery_id}/cash-collection")
def collect_plan_cash(delivery_id: int, user: User = Depends(partner_only), db: Session = Depends(get_db)):
    """Record the weekly/15-day COD balance only on the final active delivery day."""
    d = _own_pending_delivery(db, delivery_id, user)
    sub = d.subscription
    if sub.payment_method != Payment.CASH.value or sub.plan_days not in (7, 15):
        raise HTTPException(409, "Separate final-day cash collection only applies to weekly and 15-day cash plans")
    if d.cash_collection is not None:
        return {"delivery_id": d.id, "amount": d.cash_collection.amount, "status": "COLLECTED"}
    amount = _cash_due_for_delivery(d)
    if amount <= 0:
        raise HTTPException(409, "Cash can only be collected on the plan's final delivery day")
    collection = CashCollection(delivery_id=d.id, partner_id=user.id, amount=amount)
    db.add(collection)
    db.commit()
    return {"delivery_id": d.id, "amount": amount, "status": "COLLECTED"}


@router.post("/deliveries/{delivery_id}/fail")
def fail_delivery(delivery_id: int, body: FailIn, user: User = Depends(partner_only), db: Session = Depends(get_db)):
    d = _own_pending_delivery(db, delivery_id, user)
    d.status, d.failure_reason, d.completed_at = "FAILED", body.reason.strip(), now_utc()
    _close_if_done(d)
    db.commit()
    return {"delivery_id": d.id, "status": d.status, "reason": d.failure_reason}


@router.post("/cash-handover")
def submit_cash_handover(user: User = Depends(partner_only), db: Session = Depends(get_db)):
    existing = db.scalar(select(CashHandover).where(
        CashHandover.partner_id == user.id, CashHandover.handover_date == today()
    ))
    if existing:
        return {"id": existing.id, "amount": existing.amount, "status": existing.status}
    pending_cash = db.scalar(
        select(func.count()).select_from(Delivery).join(Subscription, Delivery.subscription_id == Subscription.id)
        .where(Subscription.partner_id == user.id, Subscription.payment_method == Payment.CASH.value,
               Delivery.delivery_date == today(), Delivery.status == "PENDING")
    )
    if pending_cash:
        raise HTTPException(409, "Complete today's cash deliveries before submitting the office handover")
    collections = db.scalars(
        select(CashCollection).join(Delivery, CashCollection.delivery_id == Delivery.id)
        .where(CashCollection.partner_id == user.id, CashCollection.handover_id.is_(None),
               Delivery.delivery_date == today())
    ).all()
    if not collections:
        raise HTTPException(409, "There is no unhanded cash to submit today")
    handover = CashHandover(partner_id=user.id, handover_date=today(),
                            amount=round(sum(c.amount for c in collections), 2), status="SUBMITTED")
    db.add(handover)
    db.flush()
    for collection in collections:
        collection.handover_id = handover.id
    db.commit()
    return {"id": handover.id, "amount": handover.amount, "status": handover.status}
