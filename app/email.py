"""Email delivery for account security messages."""
import smtplib
from email.message import EmailMessage

from app.config import SMTP_FROM, SMTP_HOST, SMTP_PASSWORD, SMTP_PORT, SMTP_USER


def send_password_reset(to_email: str, reset_url: str) -> None:
    if not SMTP_HOST or not SMTP_FROM:
        raise RuntimeError("SMTP_HOST and SMTP_FROM must be configured")

    message = EmailMessage()
    message["Subject"] = "Reset your Ksheeramruth password"
    message["From"] = SMTP_FROM
    message["To"] = to_email
    message.set_content(
        "We received a request to reset your Ksheeramruth password.\n\n"
        f"Use this one-time link within 30 minutes:\n{reset_url}\n\n"
        "If you did not request this, you can ignore this email."
    )

    with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15) as smtp:
        smtp.starttls()
        if SMTP_USER:
            smtp.login(SMTP_USER, SMTP_PASSWORD)
        smtp.send_message(message)
