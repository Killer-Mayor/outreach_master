from fastapi import APIRouter, Depends

from auth import CurrentUser, get_current_user
from db.client import supabase

router = APIRouter(prefix="/emails", tags=["emails"])


@router.get("/tracked")
async def list_tracked_emails(user: CurrentUser = Depends(get_current_user)):
    rows = (
        supabase.table("tracked_emails")
        .select("*")
        .eq("user_id", user.id)
        .order("sent_at", desc=True)
        .limit(100)
        .execute()
        .data
        or []
    )
    return {"emails": rows}
