from fastapi import APIRouter, Depends
from pydantic import BaseModel

from auth import CurrentUser, connect_google_access_token, get_current_user

router = APIRouter(prefix="/auth", tags=["auth"])


class ConnectRequest(BaseModel):
    access_token: str


@router.post("/connect")
async def connect_gmail(req: ConnectRequest):
    user = await connect_google_access_token(req.access_token)
    return {
        "connected": True,
        "email": user.email,
    }


@router.get("/gmail/status")
async def gmail_status(user: CurrentUser = Depends(get_current_user)):
    return {
        "connected": True,
        "email": user.email,
    }
