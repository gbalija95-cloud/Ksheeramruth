"""Settings and locked product decisions."""
import os

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./ksheeramruth.db")  # e.g. postgresql+psycopg2://user:pw@host/db
JWT_SECRET = os.getenv("JWT_SECRET", "change-me-in-production-use-32-plus-characters")
JWT_HOURS = int(os.getenv("JWT_HOURS", "24"))
CORS_ORIGINS = os.getenv("CORS_ORIGINS", "http://localhost:3000,http://localhost:5173").split(",")
ADMIN_EMAIL = os.getenv("ADMIN_EMAIL", "admin@ksheeramruth.com")
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "admin123")

# Buffalo milk only. Price per day per unit, enforced server-side.
PRICES = {"HALF_LITRE": 40.0, "FULL_LITRE": 80.0}
PLAN_DAYS = {7, 15, 30}

# "Today" is decided in this timezone, not the server's (Render servers run on UTC).
TIMEZONE = os.getenv("TIMEZONE", "Asia/Kolkata")

# Business UPI account shown to customers. Leave UPI_ID empty to switch online payment off.
UPI_ID = os.getenv("UPI_ID", "8919507322@ibl").strip()
UPI_NAME = os.getenv("UPI_NAME", "Ksheeramruth").strip()

# SMTP is required to deliver password-reset links.
SMTP_HOST = os.getenv("SMTP_HOST", "").strip()
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER", "").strip()
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD", "")
SMTP_FROM = os.getenv("SMTP_FROM", SMTP_USER).strip()
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:3000").rstrip("/")

# Delivery routes.
MAX_ASSIGN = 50  # customers per assignment
# Road travel times come from OSRM. The public demo server is for light use only;
# self-host OSRM or use a paid provider for heavy traffic. Set empty to use straight-line distances.
OSRM_URL = os.getenv("OSRM_URL", "https://router.project-osrm.org").strip()
# Optional: where partners start the day (the dairy). Used for the first stop of a route.
DEPOT_LAT = float(os.getenv("DEPOT_LAT")) if os.getenv("DEPOT_LAT") else None
DEPOT_LNG = float(os.getenv("DEPOT_LNG")) if os.getenv("DEPOT_LNG") else None
