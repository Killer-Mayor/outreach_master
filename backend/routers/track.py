import base64
import datetime as dt
import logging
import urllib.parse

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse

from db.client import supabase

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/track", tags=["tracking"])

PIXEL = base64.b64decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")
NO_CACHE_HEADERS = {
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    "Pragma": "no-cache",
    "Expires": "0",
}


def _now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def _validate_uid(uid: str) -> None:
    if uid not in {"single", "campaign"}:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="uid must be 'single' or 'campaign'",
        )


@router.get("/open")
async def track_open(id: str, uid: str, request: Request) -> Response:
    """Serve a 1x1 pixel and record an open event."""
    _validate_uid(uid)
    now = _now()

    try:
        if uid == "single":
            row = (
                supabase.table("tracked_emails")
                .select("open_count")
                .eq("id", id)
                .limit(1)
                .execute()
                .data
            )
            if row:
                supabase.table("tracked_emails").update(
                    {
                        "open_count": (row[0].get("open_count") or 0) + 1,
                        "last_opened_at": now,
                    }
                ).eq("id", id).execute()
        else:
            row = (
                supabase.table("recipients")
                .select("open_count, opened_at, status")
                .eq("id", id)
                .limit(1)
                .execute()
                .data
            )
            if row:
                update = {"open_count": (row[0].get("open_count") or 0) + 1}
                if not row[0].get("opened_at"):
                    update["opened_at"] = now
                    update["status"] = "opened"
                supabase.table("recipients").update(update).eq("id", id).execute()
    except Exception:
        logger.exception("Failed to record open event id=%s uid=%s", id, uid)

    return Response(content=PIXEL, media_type="image/gif", headers=NO_CACHE_HEADERS)


@router.get("/click")
async def track_click(id: str, uid: str, url: str) -> RedirectResponse:
    """Record a click event and redirect to the original destination."""
    _validate_uid(uid)
    now = _now()
    decoded_url = urllib.parse.unquote(url)
    parsed = urllib.parse.urlparse(decoded_url)
    if parsed.scheme not in {"http", "https"}:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tracked URL must use http or https",
        )

    try:
        if uid == "single":
            row = (
                supabase.table("tracked_emails")
                .select("click_count")
                .eq("id", id)
                .limit(1)
                .execute()
                .data
            )
            if row:
                supabase.table("tracked_emails").update(
                    {"click_count": (row[0].get("click_count") or 0) + 1}
                ).eq("id", id).execute()
        else:
            row = (
                supabase.table("recipients")
                .select("click_count, clicked_at")
                .eq("id", id)
                .limit(1)
                .execute()
                .data
            )
            if row:
                update = {"click_count": (row[0].get("click_count") or 0) + 1}
                if not row[0].get("clicked_at"):
                    update["clicked_at"] = now
                    update["status"] = "clicked"
                supabase.table("recipients").update(update).eq("id", id).execute()
    except Exception:
        logger.exception("Failed to record click event id=%s uid=%s", id, uid)

    return RedirectResponse(url=decoded_url, status_code=status.HTTP_302_FOUND)
