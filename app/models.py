"""Enums and database tables: User, Subscription, Delivery."""
from datetime import date, datetime
from enum import Enum
from typing import Optional

from sqlalchemy import Date, DateTime, Float, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.utils import now_utc


class Role(str, Enum):
    CUSTOMER = "CUSTOMER"
    DELIVERY_PARTNER = "DELIVERY_PARTNER"
    ADMIN = "ADMIN"


class Size(str, Enum):
    HALF_LITRE = "HALF_LITRE"
    FULL_LITRE = "FULL_LITRE"


class Slot(str, Enum):
    MORNING = "MORNING"
    EVENING = "EVENING"


class Payment(str, Enum):
    CASH = "CASH"
    UPI = "UPI"
    POSTPAID = "POSTPAID"


class PayStatus(str, Enum):
    UNPAID = "UNPAID"        # nothing submitted yet
    SUBMITTED = "SUBMITTED"  # customer entered a UPI reference; waiting for admin to check the bank
    PAID = "PAID"            # admin verified it in the bank account (never set automatically)
    REJECTED = "REJECTED"    # admin could not find the payment


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(100))
    email: Mapped[str] = mapped_column(String(150), unique=True, index=True)
    phone: Mapped[str] = mapped_column(String(20))
    password_hash: Mapped[str] = mapped_column(String(200))
    role: Mapped[str] = mapped_column(String(20))
    address: Mapped[Optional[str]] = mapped_column(String(300), nullable=True)


class PasswordReset(Base):
    __tablename__ = "password_resets"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    used_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)


class PasswordResetRequest(Base):
    __tablename__ = "password_reset_requests"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    requested_at: Mapped[datetime] = mapped_column(DateTime, default=now_utc)
    status: Mapped[str] = mapped_column(String(20), default="PENDING", index=True)
    handled_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    handled_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"), nullable=True)
    customer: Mapped[User] = relationship(foreign_keys=[user_id])


class Subscription(Base):
    __tablename__ = "subscriptions"
    id: Mapped[int] = mapped_column(primary_key=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    partner_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    size: Mapped[str] = mapped_column(String(20))
    quantity: Mapped[int] = mapped_column(Integer)
    plan_days: Mapped[int] = mapped_column(Integer)
    slot: Mapped[str] = mapped_column(String(20))
    payment_method: Mapped[str] = mapped_column(String(10))
    address: Mapped[str] = mapped_column(String(300))
    latitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)   # delivery pin
    longitude: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    start_date: Mapped[date] = mapped_column(Date)
    end_date: Mapped[date] = mapped_column(Date)
    total_price: Mapped[float] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(20), default="ACTIVE")  # ACTIVE / CANCELLED / COMPLETED
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now_utc)

    payment_status: Mapped[str] = mapped_column(String(20), default=PayStatus.UNPAID.value)
    payment_reference: Mapped[Optional[str]] = mapped_column(String(40), unique=True, nullable=True)
    payment_submitted_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    payment_verified_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    payment_verified_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"), nullable=True)
    payment_note: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)  # reason if rejected

    customer: Mapped[User] = relationship(foreign_keys=[customer_id])
    partner: Mapped[Optional[User]] = relationship(foreign_keys=[partner_id])
    deliveries: Mapped[list["Delivery"]] = relationship(back_populates="subscription", cascade="all, delete-orphan")


class Delivery(Base):
    __tablename__ = "deliveries"
    id: Mapped[int] = mapped_column(primary_key=True)
    subscription_id: Mapped[int] = mapped_column(ForeignKey("subscriptions.id"), index=True)
    delivery_date: Mapped[date] = mapped_column(Date, index=True)
    status: Mapped[str] = mapped_column(String(20), default="PENDING")  # PENDING / DELIVERED / FAILED
    completed_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)  # when marked delivered or failed
    failure_reason: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    route_order: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)  # position in the partner's route
    subscription: Mapped[Subscription] = relationship(back_populates="deliveries")
    cash_collection: Mapped[Optional["CashCollection"]] = relationship(back_populates="delivery", uselist=False)


class CashHandover(Base):
    __tablename__ = "cash_handovers"
    __table_args__ = (UniqueConstraint("partner_id", "handover_date", name="uq_cash_handover_partner_day"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    partner_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    handover_date: Mapped[date] = mapped_column(Date, index=True)
    amount: Mapped[float] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(20), default="SUBMITTED")
    submitted_at: Mapped[datetime] = mapped_column(DateTime, default=now_utc)
    received_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    received_by: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id"), nullable=True)


class CashCollection(Base):
    __tablename__ = "cash_collections"
    id: Mapped[int] = mapped_column(primary_key=True)
    delivery_id: Mapped[int] = mapped_column(ForeignKey("deliveries.id"), unique=True, index=True)
    partner_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    amount: Mapped[float] = mapped_column(Float)
    collected_at: Mapped[datetime] = mapped_column(DateTime, default=now_utc)
    handover_id: Mapped[Optional[int]] = mapped_column(ForeignKey("cash_handovers.id"), nullable=True, index=True)
    delivery: Mapped[Delivery] = relationship(back_populates="cash_collection")
