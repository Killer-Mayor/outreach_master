import datetime as dt
import logging
import os

from fastapi import APIRouter, Header, HTTPException, status

from db.client import supabase
from gmail_client import (
    build_message,
    check_for_reply,
    get_gmail_service,
    personalize,
    send_email,
)
from routers.send import rewrite_links

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/followups", tags=["followups"])


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _base_url() -> str:
    return os.getenv("BASE_URL", "http://localhost:8000").rstrip("/")


def _authorize_internal(secret: str | None) -> None:
    expected = os.getenv("SECRET_KEY")
    if expected and secret != expected:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid scheduler secret",
        )


@router.post("/process")
async def process_followups(x_internal_secret: str | None = Header(default=None)):
    """Process due follow-ups. APScheduler calls this every 30 minutes."""
    _authorize_internal(x_internal_secret)
    now = _now()
    due = (
        supabase.table("followup_sends")
        .select("*, followup_rules(*), recipients(*, campaigns(*))")
        .eq("status", "scheduled")
        .lte("scheduled_for", now.isoformat())
        .execute()
        .data
        or []
    )

    sent_count = 0
    for job in due:
        try:
            recipient = job["recipients"]
            rule = job["followup_rules"]
            campaign = recipient["campaigns"]

            should_send = False

            if rule["trigger"] == "no_reply":
                if not recipient.get("replied_at"):
                    service = get_gmail_service(campaign["user_id"])
                    has_reply = check_for_reply(
                        service,
                        recipient["thread_id"],
                        recipient["message_id"],
                    )
                    if has_reply:
                        supabase.table("recipients").update(
                            {
                                "replied_at": now.isoformat(),
                                "status": "replied",
                            }
                        ).eq("id", recipient["id"]).execute()
                    else:
                        should_send = True
            elif rule["trigger"] == "no_open":
                should_send = (recipient.get("open_count") or 0) == 0

            if should_send:
                service = get_gmail_service(campaign["user_id"])
                variables = recipient.get("variables") or {}
                subject = personalize(rule["subject_template"], variables)
                body = personalize(rule["body_template"], variables)
                body_tracked = rewrite_links(body, recipient["id"], "campaign")
                pixel_url = f"{_base_url()}/track/open?id={recipient['id']}&uid=campaign"
                raw = build_message(
                    to=recipient["email"],
                    subject=subject if subject.lower().startswith("re:") else f"Re: {subject}",
                    html_body=body_tracked,
                    tracking_pixel_url=pixel_url,
                    reply_to_message_id=recipient["message_id"],
                )
                send_email(service, raw, thread_id=recipient["thread_id"])
                supabase.table("followup_sends").update(
                    {
                        "status": "sent",
                        "sent_at": now.isoformat(),
                    }
                ).eq("id", job["id"]).execute()
                sent_count += 1
            else:
                supabase.table("followup_sends").update({"status": "cancelled"}).eq(
                    "id", job["id"]
                ).execute()
        except Exception:
            logger.exception("Failed to process follow-up send id=%s", job.get("id"))
            supabase.table("followup_sends").update({"status": "failed"}).eq(
                "id", job["id"]
            ).execute()

    return {"processed": len(due), "sent": sent_count}
