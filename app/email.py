"""Email delivery for account security messages."""
import httpx

from app.config import BREVO_API_KEY, BREVO_FROM_EMAIL, BREVO_FROM_NAME


def send_password_reset(to_email: str, reset_url: str) -> None:
    if not BREVO_API_KEY or not BREVO_FROM_EMAIL:
        raise RuntimeError("BREVO_API_KEY and BREVO_FROM_EMAIL must be configured")

    response = httpx.post(
        "https://api.brevo.com/v3/smtp/email",
        headers={
            "accept": "application/json",
            "api-key": BREVO_API_KEY,
            "content-type": "application/json",
        },
        json={
            "sender": {"name": BREVO_FROM_NAME, "email": BREVO_FROM_EMAIL},
            "to": [{"email": to_email}],
            "subject": "Reset your Ksheeramruth password",
            "textContent": (
                "We received a request to reset your Ksheeramruth password.\n\n"
                f"Use this one-time link within 30 minutes:\n{reset_url}\n\n"
                "If you did not request this, you can ignore this email."
            ),
        },
        timeout=15,
    )
    if response.is_error:
        raise RuntimeError(f"Brevo email API returned HTTP {response.status_code}")
