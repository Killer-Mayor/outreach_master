import base64
import datetime as dt
import json
import logging
import os
from dataclasses import dataclass
from typing import Any

import httpx
from fastapi import Header, HTTPException, status
from google.auth.transport.requests import Request as GoogleRequest
from google.oauth2 import id_token

from db.client import supabase

logger = logging.getLogger(__name__)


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


def _decode_jwt_payload(token: str) -> dict[str, Any] | None:
    parts = token.split(".")
    if len(parts) != 3:
        return None

    payload = parts[1]
    payload += "=" * (-len(payload) % 4)
    try:
        return json.loads(base64.urlsafe_b64decode(payload.encode("ascii")))
    except (ValueError, json.JSONDecodeError):
        return None


async def _fetch_google_userinfo(token: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(
            "https://www.googleapis.com/oauth2/v3/userinfo",
            headers={"Authorization": f"Bearer {token}"},
        )
    if resp.status_code != 200:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google token could not be validated",
        )
    return resp.json()


async def _fetch_google_tokeninfo(token: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(
            "https://www.googleapis.com/oauth2/v3/tokeninfo",
            params={"access_token": token},
        )
        if resp.status_code != 200:
            resp = await client.get(
                "https://www.googleapis.com/oauth2/v3/tokeninfo",
                params={"id_token": token},
            )

    if resp.status_code != 200:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google token could not be validated",
        )
    return resp.json()


async def _google_claims_from_token(token: str) -> dict[str, Any]:
    audience = os.getenv("CHROME_OAUTH_CLIENT_ID") or os.getenv("GMAIL_CLIENT_ID")

    if token.count(".") == 2 and audience:
        try:
            return id_token.verify_oauth2_token(token, GoogleRequest(), audience)
        except ValueError:
            logger.info("Bearer token was not a verifiable Google ID token")

    claims = await _fetch_google_tokeninfo(token)

    if audience and claims.get("aud") and claims["aud"] != audience:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token audience does not match this OAuth client",
        )

    if not claims.get("email"):
        claims.update(await _fetch_google_userinfo(token))

    if not claims.get("sub"):
        decoded = _decode_jwt_payload(token)
        if decoded and decoded.get("sub"):
            claims["sub"] = decoded["sub"]

    return claims


def upsert_google_user(
    claims: dict[str, Any],
    access_token: str,
    refresh_token: str | None = None,
    expires_at: dt.datetime | None = None,
) -> CurrentUser:
    google_id = claims.get("sub")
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

        if existing:
            row = existing[0]
            update_payload = {
                "email": email,
                "google_access_token": access_token,
            }
            if refresh_token:
                update_payload["google_refresh_token"] = refresh_token
            if expires_at:
                update_payload["google_token_expires_at"] = expires_at.isoformat()
            supabase.table("users").update(update_payload).eq("id", row["id"]).execute()
            return CurrentUser(
                id=row["id"],
                email=email,
                google_id=google_id,
                access_token=access_token,
            )

        insert_payload = {
            "google_id": google_id,
            "email": email,
            "google_access_token": access_token,
        }
        if refresh_token:
            insert_payload["google_refresh_token"] = refresh_token
        if expires_at:
            insert_payload["google_token_expires_at"] = expires_at.isoformat()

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


async def get_current_user(authorization: str | None = Header(default=None)) -> CurrentUser:
    token = _extract_bearer(authorization)
    claims = await _google_claims_from_token(token)
    return upsert_google_user(claims, token)
