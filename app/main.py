"""Ksheeramruth API entry point: builds the app and plugs in the routers.

Run with:  uvicorn app.main:app --reload
"""
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select

from app.config import ADMIN_EMAIL, ADMIN_PASSWORD, CORS_ORIGINS
from app.database import Base, SessionLocal, engine
from app.models import Role, User
from app.routers import admin, auth, customer, partner
from app.security import hash_password


@asynccontextmanager
async def lifespan(_: FastAPI):
    Base.metadata.create_all(engine)
    with SessionLocal() as db:  # create the first admin if missing
        if not db.scalar(select(User).where(User.email == ADMIN_EMAIL)):
            db.add(User(name="Admin", email=ADMIN_EMAIL, phone="0000000000",
                        password_hash=hash_password(ADMIN_PASSWORD), role=Role.ADMIN.value))
            db.commit()
    yield


app = FastAPI(title="Ksheeramruth API", version="1.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=CORS_ORIGINS, allow_methods=["*"],
                   allow_headers=["*"], allow_credentials=True)

app.include_router(auth.router)
app.include_router(customer.router)
app.include_router(partner.router)
app.include_router(admin.router)


@app.get("/health")
def health():
    return {"status": "ok"}
