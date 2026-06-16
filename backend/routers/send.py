import asyncio
import datetime as dt
import logging
import os
import re
import urllib.parse
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from auth import CurrentUser, get_current_user
from db.client import supabase
from gmail_client import (
    GmailConnectionError,
    build_message,
    get_gmail_service,
    personalize,
    send_email,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/send", tags=["sending"])


class SingleSendRequest(BaseModel):
    trackId: str
    subject: str
    body: str
    to: str


class Recipient(BaseModel):
    email: str
    variables: dict[str, Any] = Field(default_factory=dict)


class FollowupRule(BaseModel):
    delay_days: int = Field(ge=1)
    trigger: str
    subject_template: str
    body_template: str


class CampaignCreateRequest(BaseModel):
    name: str
    subject_template: str
    body_template: str
    recipients: list[Recipient]
    followup_rules: list[FollowupRule] = Field(default_factory=list)


class CampaignSendRequest(BaseModel):
    campaign_id: str


def _now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def _base_url() -> str:
    return os.getenv("BASE_URL", "http://localhost:8000").rstrip("/")


def rewrite_links(html: str, tracking_id: str, uid: str) -> str:
    """Replace href URLs with tracked redirect URLs."""
    base_url = _base_url()

    def replacer(match: re.Match[str]) -> str:
        quote = match.group(1)
        original_url = match.group(2)
        lowered = original_url.lower()
        if (
            lowered.startswith(("mailto:", "tel:", "javascript:", "data:", "#"))
            or f"{base_url}/track/click" in original_url
        ):
            return match.group(0)

        parsed = urllib.parse.urlparse(original_url)
        if parsed.scheme not in {"http", "https"}:
            return match.group(0)

        encoded = urllib.parse.quote(original_url, safe="")
        tracked = f"{base_url}/track/click?id={tracking_id}&uid={uid}&url={encoded}"
        return f"href={quote}{tracked}{quote}"

    return re.sub(r"href=(['\"])(.*?)\1", replacer, html or "", flags=re.IGNORECASE)


@router.post("/single")
async def send_single(
    req: SingleSendRequest,
    user: CurrentUser = Depends(get_current_user),
):
    try:
        track_id = str(uuid.UUID(req.trackId))
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="trackId must be a UUID",
        ) from exc

    if not req.to.strip():
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Recipient email is required",
        )

    supabase.table("tracked_emails").insert(
        {
            "id": track_id,
            "user_id": user.id,
            "recipient_email": req.to,
            "subject": req.subject,
        }
    ).execute()

    pixel_url = f"{_base_url()}/track/open?id={track_id}&uid=single"
    body_with_tracking = rewrite_links(req.body, track_id, "single")

    try:
        service = get_gmail_service(user.id, require_refresh=True)
        raw = build_message(req.to, req.subject, body_with_tracking, pixel_url)
        result = send_email(service, raw)
    except GmailConnectionError as exc:
        supabase.table("tracked_emails").delete().eq("id", track_id).execute()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Connect Gmail before sending.",
        ) from exc
    except Exception as exc:
        logger.exception("Failed to send tracked single email")
        supabase.table("tracked_emails").delete().eq("id", track_id).execute()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Gmail API send failed",
        ) from exc

    supabase.table("tracked_emails").update(
        {
            "message_id": result.get("id"),
            "thread_id": result.get("threadId"),
        }
    ).eq("id", track_id).execute()

    return {"status": "sent", "message_id": result.get("id"), "thread_id": result.get("threadId")}


@router.post("/campaign")
async def create_campaign(
    req: CampaignCreateRequest,
    user: CurrentUser = Depends(get_current_user),
):
    if not req.recipients:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="At least one recipient is required",
        )

    for rule in req.followup_rules:
        if rule.trigger not in {"no_open", "no_reply"}:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Follow-up trigger must be no_open or no_reply",
            )

    campaign_id = str(uuid.uuid4())
    supabase.table("campaigns").insert(
        {
            "id": campaign_id,
            "user_id": user.id,
            "name": req.name,
            "subject_template": req.subject_template,
            "body_template": req.body_template,
            "status": "draft",
        }
    ).execute()

    recipient_rows = [
        {
            "campaign_id": campaign_id,
            "email": recipient.email,
            "variables": recipient.variables,
            "status": "pending",
        }
        for recipient in req.recipients
    ]
    supabase.table("recipients").insert(recipient_rows).execute()

    if req.followup_rules:
        rule_rows = [
            {
                "campaign_id": campaign_id,
                "step": index + 1,
                "delay_days": rule.delay_days,
                "trigger": rule.trigger,
                "subject_template": rule.subject_template,
                "body_template": rule.body_template,
            }
            for index, rule in enumerate(req.followup_rules)
        ]
        supabase.table("followup_rules").insert(rule_rows).execute()

    return {
        "campaign_id": campaign_id,
        "status": "draft",
        "recipients": len(recipient_rows),
        "followup_rules": len(req.followup_rules),
    }


@router.post("/campaign/send")
async def send_campaign(
    req: CampaignSendRequest,
    user: CurrentUser = Depends(get_current_user),
):
    campaigns = (
        supabase.table("campaigns")
        .select("*")
        .eq("id", req.campaign_id)
        .eq("user_id", user.id)
        .limit(1)
        .execute()
        .data
        or []
    )
    if not campaigns:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Campaign not found")

    campaign = campaigns[0]
    recipients = (
        supabase.table("recipients")
        .select("*")
        .eq("campaign_id", req.campaign_id)
        .eq("status", "pending")
        .execute()
        .data
        or []
    )

    try:
        service = get_gmail_service(user.id, require_refresh=True)
    except GmailConnectionError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Connect Gmail before sending campaigns.",
        ) from exc
    supabase.table("campaigns").update({"status": "sending"}).eq("id", req.campaign_id).execute()

    delay_seconds = float(os.getenv("SEND_DELAY_SECONDS", "1.5"))
    results: list[dict[str, Any]] = []

    for recipient in recipients:
        variables = recipient.get("variables") or {}
        subject = personalize(campaign["subject_template"], variables)
        body = personalize(campaign["body_template"], variables)
        pixel_url = f"{_base_url()}/track/open?id={recipient['id']}&uid=campaign"
        body_tracked = rewrite_links(body, recipient["id"], "campaign")
        raw = build_message(recipient["email"], subject, body_tracked, pixel_url)

        try:
            result = send_email(service, raw)
            supabase.table("recipients").update(
                {
                    "status": "sent",
                    "sent_at": _now(),
                    "message_id": result.get("id"),
                    "thread_id": result.get("threadId"),
                }
            ).eq("id", recipient["id"]).execute()
            results.append({"email": recipient["email"], "status": "sent"})
        except Exception as exc:
            logger.exception("Failed to send campaign email to %s", recipient["email"])
            supabase.table("recipients").update({"status": "bounced"}).eq(
                "id", recipient["id"]
            ).execute()
            results.append(
                {"email": recipient["email"], "status": "error", "error": str(exc)}
            )

        await asyncio.sleep(delay_seconds)

    supabase.table("campaigns").update({"status": "sent"}).eq("id", req.campaign_id).execute()
    schedule_followups(req.campaign_id)

    return {
        "sent": len([row for row in results if row["status"] == "sent"]),
        "results": results,
    }


def schedule_followups(campaign_id: str) -> None:
    """Create scheduled follow-up send records for sent recipients."""
    rules = (
        supabase.table("followup_rules")
        .select("*")
        .eq("campaign_id", campaign_id)
        .order("step")
        .execute()
        .data
        or []
    )
    recipients = (
        supabase.table("recipients")
        .select("id, sent_at")
        .eq("campaign_id", campaign_id)
        .eq("status", "sent")
        .execute()
        .data
        or []
    )

    send_rows = []
    for rule in rules:
        for recipient in recipients:
            if not recipient.get("sent_at"):
                continue
            sent_at = dt.datetime.fromisoformat(recipient["sent_at"].replace("Z", "+00:00"))
            scheduled_for = sent_at + dt.timedelta(days=rule["delay_days"])
            send_rows.append(
                {
                    "recipient_id": recipient["id"],
                    "rule_id": rule["id"],
                    "scheduled_for": scheduled_for.isoformat(),
                    "status": "scheduled",
                }
            )

    if send_rows:
        supabase.table("followup_sends").insert(send_rows).execute()
