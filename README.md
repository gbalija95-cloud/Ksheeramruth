# Ksheeramruth (Python / FastAPI + plain JavaScript)

Buffalo milk delivery subscriptions. Three roles: CUSTOMER, DELIVERY_PARTNER, ADMIN.
Prices are locked server-side: half litre Rs 40, full litre Rs 80 per day per pack. Plans: 7 (weekly), 15 or 30 days.
Needs Python 3.10 or newer.

## Structure
    app/                     backend
      main.py                app setup, CORS, routers, first-admin creation
      config.py              settings, prices
      utils.py               "today" in IST, time helpers
      database.py, models.py, schemas.py, security.py
      routing.py             delivery route planner (OSRM travel times + OR-Tools / built-in solver)
      routers/
        auth.py              register, login
        customer.py          pricing, subscriptions, UPI payment reference
        partner.py           today's route, delivered / not delivered
        admin.py             partners, bulk assign, progress, payment checks, stats
    frontend/                plain HTML/CSS/JS, no build step
      index.html, styles.css, config.js
      core.js  maps.js  customer.js  partner.js  admin.js  boot.js
      vendor/                Leaflet (maps) and a QR code library, included so nothing loads from a CDN

## Run the API
    py -3.12 -m venv venv
    .\venv\Scripts\Activate.ps1
    pip install -r requirements.txt
    uvicorn app.main:app --reload
Docs: http://localhost:8000/docs

Upgrading from an older version? Delete `ksheeramruth.db` first. The tables changed (map pins, payment
status, route order) and old rows have no map location.

Optional, for the best delivery order: `pip install -r requirements-ortools.txt` (Google OR-Tools).
Without it a built-in planner is used. It gives almost the same routes for up to 50 stops.

## Run the frontend
    cd frontend
    python -m http.server 3000
Open http://localhost:3000 (API running on port 8000). Do not double-click index.html.
Edit `frontend/config.js`: set `API`, and set `MAP_CENTER` / `MAP_ZOOM` to your delivery area.

## Settings (environment variables)
| Var | Default |
|---|---|
| DATABASE_URL | sqlite:///./ksheeramruth.db (PostgreSQL: postgresql+psycopg2://user:pw@host/db) |
| JWT_SECRET | change this, 32+ characters |
| CORS_ORIGINS | http://localhost:3000,http://localhost:5173 |
| ADMIN_EMAIL / ADMIN_PASSWORD | admin@ksheeramruth.com / admin123 (change these) |
| UPI_ID | 8919507322@ibl (business UPI ID shown to customers) |
| UPI_NAME | Ksheeramruth (name shown in the customer's UPI app) |
| SMTP_HOST / SMTP_PORT | empty / 587. SMTP server and STARTTLS port for account emails |
| SMTP_USER / SMTP_PASSWORD | empty. SMTP account credentials |
| SMTP_FROM | SMTP_USER. Verified sender email address |
| FRONTEND_URL | http://localhost:3000. Public frontend base URL used in reset links |
| TIMEZONE | Asia/Kolkata (decides what "today" means for deliveries) |
| OSRM_URL | https://router.project-osrm.org (road travel times; empty = straight-line distances) |
| DEPOT_LAT / DEPOT_LNG | empty. Optional start point for routes (your dairy). |

## How it works
**Assign and deliver**
1. Customer subscribes and drops a pin on the map for their doorstep.
2. Admin, Assign deliveries: tick 1 to 50 customers, choose a partner, assign.
3. Partner, Today's route (Morning / Evening): pins numbered in visiting order, route drawn on the roads,
   "Next stop" highlighted, Navigate opens Google Maps. Tap Delivered, or Not delivered and pick a reason.
4. Admin, Today's progress: delivered / pending / not delivered per partner, with reasons.

The order is saved when planned, so it doesn't jump around while the partner works. "Re-plan from my
location" plans the remaining stops again. New assignments plan the route again.

**Payments, skips and cash handover**
1. New UPI subscriptions are prepaid: customers submit the full plan amount before delivery assignment.
   30-day prepaid plans receive a 5% discount. Customers can skip future dates before submitting their UPI reference;
   the amount and discount update to exclude those days.
   Admin verifies the reference in Payments, then assigns the subscription. Legacy postpaid subscriptions remain payable
   after their plan ends.
2. Customers can skip a future delivery date until 10:00 PM the previous day. The skip is shown to the
   partner and admin.
3. Cash-on-delivery customers pay the partner for each delivered day. The partner submits the day's
   cash handover in the portal; admin confirms when the office receives it.

## Deploy (Render)
API: build `pip install -r requirements.txt`, start `uvicorn app.main:app --host 0.0.0.0 --port $PORT`.
Set DATABASE_URL (Render Postgres), JWT_SECRET, CORS_ORIGINS (your frontend URL), ADMIN_*, UPI_ID,
BREVO_API_KEY, BREVO_FROM_EMAIL, BREVO_FROM_NAME, and FRONTEND_URL (your frontend URL).
The Brevo sender email must be verified in Brevo. Store the API key only in the backend service's environment.
Deploy `frontend/` as a Render Static Site with no build command and `.` as its publish directory.

The public OSRM server and OpenStreetMap tile server are free but for light use. For many partners,
self-host OSRM or use a paid map provider.
