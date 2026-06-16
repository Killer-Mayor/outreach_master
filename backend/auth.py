import datetime as dt
import logging
import os
from dataclasses import dataclass
from typing import Any

import httpx
from fastapi import Header, HTTPException, status

from db.client import supabase

logger = logging.getLogger(__name__)

TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo"
GMAIL_SCOPES = {
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.modify",
}


@dataclass(frozen=True)
class CurrentUser:
    id: str
    email: str
    google_id: str
    access_token: str


def _extract_bearer(authorization: str | None) -> str:
    if not authorization:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Authorization header",
        )

    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Expected Authorization: Bearer <token>",
        )

    return token.strip()


def _chrome_oauth_client_id() -> str:
    client_id = os.getenv("CHROME_OAUTH_CLIENT_ID")
    if not client_id:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="CHROME_OAUTH_CLIENT_ID is not configured",
        )
    return client_id


def _scope_set(claims: dict[str, Any]) -> set[str]:
    scopes = claims.get("scope") or claims.get("scopes") or ""
    if isinstance(scopes, list):
        return {str(scope) for scope in scopes}
    return {scope for scope in str(scopes).split() if scope}


def _validate_client(claims: dict[str, Any]) -> None:
    expected = _chrome_oauth_client_id()
    token_clients = {
        str(value)
        for value in (
            claims.get("aud"),
            claims.get("audience"),
            claims.get("azp"),
            claims.get("issued_to"),
        )
        if value
    }
    if expected not in token_clients:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google token was not issued to this Chrome extension",
        )


def _validate_gmail_scopes(claims: dict[str, Any]) -> None:
    granted = _scope_set(claims)
    missing = sorted(GMAIL_SCOPES - granted)
    if missing:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Google token is missing required Gmail scopes",
        )


def token_expires_at(claims: dict[str, Any]) -> dt.datetime | None:
    expires_in = claims.get("expires_in")
    if expires_in is not None:
        try:
            return dt.datetime.now(dt.timezone.utc) + dt.timedelta(seconds=int(expires_in))
        except (TypeError, ValueError):
            logger.info("Google tokeninfo returned an invalid expires_in value")

    exp = claims.get("exp")
    if exp is not None:
        try:
            return dt.datetime.fromtimestamp(int(exp), tz=dt.timezone.utc)
        except (TypeError, ValueError, OSError):
            logger.info("Google tokeninfo returned an invalid exp value")

    return None


async def validate_google_access_token(access_token: str) -> dict[str, Any]:
    if not access_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Google access token",
        )

    async with httpx.AsyncClient(timeout=10.0) as client:
        response = await client.get(TOKENINFO_URL, params={"access_token": access_token})

    if response.status_code != 200:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google access token could not be validated",
        )

    claims = response.json()
    _validate_client(claims)
    _validate_gmail_scopes(claims)
    return claims


def upsert_google_user(
    claims: dict[str, Any],
    access_token: str,
    expires_at: dt.datetime | None = None,
) -> CurrentUser:
    google_id = claims.get("sub") or claims.get("user_id")
    email = claims.get("email")
    if not google_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google token is missing a subject claim",
        )
    if not email:
        email = f"{google_id}@google.local"

    try:
        existing = (
            supabase.table("users")
            .select("*")
            .eq("google_id", google_id)
            .limit(1)
            .execute()
            .data
            or []
        )

        payload = {
            "email": email,
            "google_access_token": access_token,
            "google_refresh_token": None,
            "google_token_expires_at": expires_at.isoformat() if expires_at else None,
        }

        if existing:
            row = existing[0]
            supabase.table("users").update(payload).eq("id", row["id"]).execute()
            return CurrentUser(
                id=row["id"],
                email=email,
                google_id=google_id,
                access_token=access_token,
            )

        insert_payload = {
            "google_id": google_id,
            **payload,
        }
        inserted = supabase.table("users").insert(insert_payload).execute().data
        row = inserted[0] if isinstance(inserted, list) else inserted
        return CurrentUser(
            id=row["id"],
            email=email,
            google_id=google_id,
            access_token=access_token,
        )
    except Exception as exc:
        logger.exception("Failed to resolve Supabase user")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Could not resolve authenticated user",
        ) from exc


async def connect_google_access_token(access_token: str) -> CurrentUser:
    claims = await validate_google_access_token(access_token)
    return upsert_google_user(claims, access_token, token_expires_at(claims))


async def get_current_user(authorization: str | None = Header(default=None)) -> CurrentUser:
    token = _extract_bearer(authorization)
    return await connect_google_access_token(token)
