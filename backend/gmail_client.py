import base64
import datetime as dt
import logging
import os
import re
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from typing import Any

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build

from db.client import supabase

logger = logging.getLogger(__name__)


class GmailConnectionError(RuntimeError):
    pass


def _google_oauth_client_id() -> str | None:
    return os.getenv("GOOGLE_OAUTH_CLIENT_ID") or os.getenv("GMAIL_CLIENT_ID")


def _google_oauth_client_secret() -> str | None:
    return os.getenv("GOOGLE_OAUTH_CLIENT_SECRET") or os.getenv("GMAIL_CLIENT_SECRET")


def _parse_expiry(value: str | None) -> dt.datetime | None:
    if not value:
        return None
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))


def get_gmail_service(
    user_id: str,
    access_token: str | None = None,
    require_refresh: bool = False,
):
    """Build an authenticated Gmail service for a user."""
    row = (
        supabase.table("users")
        .select("google_access_token, google_refresh_token, google_token_expires_at")
        .eq("id", user_id)
        .limit(1)
        .execute()
        .data
    )
    data: dict[str, Any] = row[0] if row else {}
    refresh_token = data.get("google_refresh_token")

    if require_refresh and not refresh_token:
        raise GmailConnectionError("Connect Gmail before sending.")

    creds = Credentials(
        token=data.get("google_access_token") or access_token,
        refresh_token=refresh_token,
        token_uri="https://oauth2.googleapis.com/token",
        client_id=_google_oauth_client_id(),
        client_secret=_google_oauth_client_secret(),
        scopes=[
            "https://www.googleapis.com/auth/gmail.send",
            "https://www.googleapis.com/auth/gmail.readonly",
            "https://www.googleapis.com/auth/gmail.modify",
        ],
        expiry=_parse_expiry(data.get("google_token_expires_at")),
    )

    if not creds.valid and creds.refresh_token:
        creds.refresh(Request())
        supabase.table("users").update(
            {
                "google_access_token": creds.token,
                "google_token_expires_at": creds.expiry.isoformat() if creds.expiry else None,
            }
        ).eq("id", user_id).execute()

    return build("gmail", "v1", credentials=creds, cache_discovery=False)


def personalize(template: str, variables: dict[str, Any]) -> str:
    """Replace {{variable}} placeholders with recipient-specific values."""

    def replace(match: re.Match[str]) -> str:
        key = match.group(1).strip()
        return str(variables.get(key, match.group(0)))

    return re.sub(r"{{\s*([A-Za-z0-9_.-]+)\s*}}", replace, template or "")


def build_message(
    to: str,
    subject: str,
    html_body: str,
    tracking_pixel_url: str | None = None,
    reply_to_message_id: str | None = None,
) -> str:
    """Build a base64url-encoded MIME email for the Gmail API."""
    msg = MIMEMultipart("alternative")
    msg["To"] = to
    msg["Subject"] = subject

    body = html_body or ""
    if tracking_pixel_url:
        body += (
            f'<img src="{tracking_pixel_url}" width="1" height="1" alt="" '
            'style="display:none" />'
        )

    msg.attach(MIMEText(body, "html", "utf-8"))

    if reply_to_message_id:
        msg["In-Reply-To"] = reply_to_message_id
        msg["References"] = reply_to_message_id

    return base64.urlsafe_b64encode(msg.as_bytes()).decode("ascii")


def send_email(service, raw_message: str, thread_id: str | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {"raw": raw_message}
    if thread_id:
        body["threadId"] = thread_id
    return service.users().messages().send(userId="me", body=body).execute()


def check_for_reply(service, thread_id: str, sent_message_id: str) -> bool:
    """Return True when the Gmail thread contains any message after our send."""
    thread = service.users().threads().get(userId="me", id=thread_id).execute()
    messages = thread.get("messages", [])
    return any(message.get("id") != sent_message_id for message in messages)
