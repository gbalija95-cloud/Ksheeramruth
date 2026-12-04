"""Small shared helpers."""
from datetime import date, datetime, timezone
from typing import Optional
from zoneinfo import ZoneInfo

from app.config import TIMEZONE


def now_utc() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)  # stored as naive UTC


def today() -> date:
    """Today's date in the business timezone (IST by default)."""
    return datetime.now(ZoneInfo(TIMEZONE)).date()


def iso(dt: Optional[datetime]) -> Optional[str]:
    """Naive UTC datetime -> ISO string with a Z, so browsers show the right local time."""
    if dt is None:
        return None
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt.isoformat() + "Z"
