"""
Send-to-Kindle SMTP delivery.

Amazon delivers personal documents via email to <name>@kindle.com. The
sender address must be on the user's Approved Personal Document E-mail
List (one-time setup at amazon.com → Manage Your Content and Devices →
Preferences → Personal Document Settings).

Constraints (Amazon-enforced):
- Attachment ≤ 50 MB
- Allowed formats: PDF, EPUB, MOBI, AZW, AZW3, DOC, DOCX, TXT, RTF, HTM, HTML, PNG, GIF, JPG, BMP
- Subject line "Convert" triggers Amazon-side conversion to Kindle format
  (useful for PDFs — flowable text on Kindle devices).
"""
from __future__ import annotations

import asyncio
import logging
import mimetypes
import smtplib
import ssl
from email.message import EmailMessage
from pathlib import Path

from app.config import get_settings

logger = logging.getLogger("services.kindle")

_MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024  # Amazon hard limit
_ALLOWED_EXTS = {
    ".pdf", ".epub", ".mobi", ".azw", ".azw3",
    ".doc", ".docx", ".txt", ".rtf",
    ".htm", ".html",
    ".png", ".gif", ".jpg", ".jpeg", ".bmp",
}
_DEFAULT_MIME = "application/octet-stream"


class KindleConfigError(RuntimeError):
    """Admin SMTP config missing or incomplete."""


class KindleSendError(RuntimeError):
    """Send failed (file too large, format rejected, SMTP error)."""


def _smtp_config() -> tuple[str, int, str, str, str]:
    s = get_settings()
    host = (s.kindle_smtp_host or "").strip()
    user = (s.kindle_smtp_user or "").strip()
    password = (s.kindle_smtp_pass or "").strip()
    sender = (s.kindle_sender_email or user).strip()
    if not host or not user or not password or not sender:
        raise KindleConfigError("Kindle SMTP not configured")
    return host, int(s.kindle_smtp_port or 587), user, password, sender


def sender_email() -> str:
    """Return the sender address users need to approve at Amazon, or ''
    if SMTP is not configured."""
    s = get_settings()
    return (s.kindle_sender_email or s.kindle_smtp_user or "").strip()


def is_configured() -> bool:
    try:
        _smtp_config()
        return True
    except KindleConfigError:
        return False


def _build_message(kindle_email: str, sender: str, title: str, file_path: Path) -> EmailMessage:
    ext = file_path.suffix.lower()
    msg = EmailMessage()
    msg["From"] = sender
    msg["To"] = kindle_email
    # "Convert" causes Amazon to re-flow PDFs into Kindle format. For native
    # ebook formats we use the title — Amazon ignores subject for those.
    msg["Subject"] = "Convert" if ext == ".pdf" else (title or file_path.stem)
    msg.set_content(f"Sent via Homelab: {title or file_path.name}")

    mime, _ = mimetypes.guess_type(file_path.name)
    if not mime:
        mime = _DEFAULT_MIME
    maintype, subtype = mime.split("/", 1) if "/" in mime else ("application", "octet-stream")
    msg.add_attachment(
        file_path.read_bytes(),
        maintype=maintype,
        subtype=subtype,
        filename=file_path.name,
    )
    return msg


def _send_sync(kindle_email: str, file_path: Path, title: str) -> None:
    ext = file_path.suffix.lower()
    if ext not in _ALLOWED_EXTS:
        raise KindleSendError(f"Unsupported format for Kindle: {ext or '(none)'}")
    size = file_path.stat().st_size
    if size > _MAX_ATTACHMENT_BYTES:
        raise KindleSendError(
            f"File is {size / 1024 / 1024:.1f} MB — Amazon's limit is 50 MB"
        )

    host, port, user, password, sender = _smtp_config()
    msg = _build_message(kindle_email, sender, title, file_path)

    context = ssl.create_default_context()
    try:
        if port == 465:
            with smtplib.SMTP_SSL(host, port, context=context, timeout=30) as smtp:
                smtp.login(user, password)
                smtp.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=30) as smtp:
                smtp.ehlo()
                smtp.starttls(context=context)
                smtp.ehlo()
                smtp.login(user, password)
                smtp.send_message(msg)
    except smtplib.SMTPException as e:
        raise KindleSendError(f"SMTP error: {e}") from e


async def send_book(kindle_email: str, file_path: Path, title: str = "") -> None:
    """Send a single book to the user's Kindle address. Blocking SMTP work
    runs in a thread."""
    if not file_path.exists() or not file_path.is_file():
        raise KindleSendError("File not found on disk")
    await asyncio.to_thread(_send_sync, kindle_email, file_path, title)
    logger.info("Kindle send OK: %s -> %s", file_path.name, kindle_email)
