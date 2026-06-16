import base64
import datetime as dt
import hashlib
import hmac
import html
import json
import os
import secrets
import time
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import HTMLResponse, RedirectResponse
from google_auth_oauthlib.flow import Flow

from auth import CurrentUser, get_current_user, upsert_google_user
from db.client import supabase

router = APIRouter(prefix="/auth", tags=["auth"])

GMAIL_SCOPES = [
    "openid",
    "email",
    "profile",
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.modify",
]


def _base_url() -> str:
    return os.getenv("BASE_URL", "http://localhost:8000").rstrip("/")


def _redirect_uri() -> str:
    return (
        os.getenv("GOOGLE_OAUTH_REDIRECT_URI")
        or os.getenv("GMAIL_REDIRECT_URI")
        or f"{_base_url()}/auth/google/callback"
    )


def _oauth_client_id() -> str:
    client_id = os.getenv("GOOGLE_OAUTH_CLIENT_ID") or os.getenv("GMAIL_CLIENT_ID")
    if not client_id:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GOOGLE_OAUTH_CLIENT_ID is not configured",
        )
    return client_id


def _oauth_client_secret() -> str:
    client_secret = os.getenv("GOOGLE_OAUTH_CLIENT_SECRET") or os.getenv("GMAIL_CLIENT_SECRET")
    if not client_secret:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GOOGLE_OAUTH_CLIENT_SECRET is not configured",
        )
    return client_secret


def _oauth_client_config() -> dict[str, Any]:
    redirect_uri = _redirect_uri()
    if redirect_uri.startswith("http://localhost") or redirect_uri.startswith("http://127.0.0.1"):
        os.environ.setdefault("OAUTHLIB_INSECURE_TRANSPORT", "1")

    return {
        "web": {
            "client_id": _oauth_client_id(),
            "client_secret": _oauth_client_secret(),
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token",
            "redirect_uris": [redirect_uri],
        }
    }


def _flow() -> Flow:
    flow = Flow.from_client_config(_oauth_client_config(), scopes=GMAIL_SCOPES)
    flow.redirect_uri = _redirect_uri()
    return flow


def _state_secret() -> bytes:
    secret = os.getenv("SECRET_KEY")
    if not secret:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="SECRET_KEY is not configured",
        )
    return secret.encode("utf-8")


def _encode_state(payload: dict[str, Any]) -> str:
    body = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":")).encode("utf-8")
    ).decode("ascii")
    signature = hmac.new(_state_secret(), body.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{body}.{signature}"


def _decode_state(state: str) -> dict[str, Any]:
    try:
        body, signature = state.rsplit(".", 1)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid OAuth state") from exc

    expected = hmac.new(_state_secret(), body.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature, expected):
        raise HTTPException(status_code=400, detail="Invalid OAuth state signature")

    try:
        payload = json.loads(base64.urlsafe_b64decode(body.encode("ascii")))
    except (ValueError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail="Invalid OAuth state payload") from exc

    if int(payload.get("exp", 0)) < int(time.time()):
        raise HTTPException(status_code=400, detail="OAuth state expired")

    return payload


async def _userinfo(access_token: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=10.0) as client:
        response = await client.get(
            "https://www.googleapis.com/oauth2/v3/userinfo",
            headers={"Authorization": f"Bearer {access_token}"},
        )
    if response.status_code != 200:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Could not fetch Google user info",
        )
    return response.json()


@router.get("/google/start")
async def start_google_oauth(login_hint: str | None = None):
    payload = {
        "nonce": secrets.token_urlsafe(24),
        "exp": int(time.time()) + 900,
    }
    state = _encode_state(payload)
    authorization_url, _ = _flow().authorization_url(
        access_type="offline",
        include_granted_scopes="true",
        prompt="consent",
        state=state,
        login_hint=login_hint,
    )
    return RedirectResponse(authorization_url)


@router.get("/google/callback")
async def google_oauth_callback(request: Request, code: str | None = None, state: str | None = None):
    if not code or not state:
        raise HTTPException(status_code=400, detail="Missing OAuth code or state")

    _decode_state(state)

    flow = _flow()
    flow.fetch_token(code=code)
    credentials = flow.credentials

    claims = await _userinfo(credentials.token)
    upsert_google_user(
        claims=claims,
        access_token=credentials.token,
        refresh_token=credentials.refresh_token,
        expires_at=credentials.expiry,
    )

    email = html.escape(claims.get("email", "your Gmail account"))
    return HTMLResponse(
        f"""
        <!doctype html>
        <html>
          <head>
            <meta charset="utf-8" />
            <title>Gmail connected</title>
            <style>
              body {{
                margin: 0;
                min-height: 100vh;
                display: grid;
                place-items: center;
                font: 14px/1.45 Arial, sans-serif;
                color: #202124;
                background: #f8fafd;
              }}
              main {{
                max-width: 420px;
                padding: 24px;
                border: 1px solid #dadce0;
                border-radius: 8px;
                background: #fff;
              }}
              h1 {{
                margin: 0 0 8px;
                color: #174ea6;
                font-size: 18px;
              }}
              p {{ margin: 0 0 8px; }}
            </style>
          </head>
          <body>
            <main>
              <h1>Gmail connected</h1>
              <p>{email} is connected to OutreachKit.</p>
              <p>You can close this tab and return to Gmail.</p>
            </main>
          </body>
        </html>
        """
    )


@router.get("/gmail/status")
async def gmail_status(user: CurrentUser = Depends(get_current_user)):
    rows = (
        supabase.table("users")
        .select("email, google_refresh_token")
        .eq("id", user.id)
        .limit(1)
        .execute()
        .data
        or []
    )
    row = rows[0] if rows else {}
    return {
        "connected": bool(row.get("google_refresh_token")),
        "email": row.get("email") or user.email,
    }
