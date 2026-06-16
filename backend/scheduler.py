import logging
import os

import httpx
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.interval import IntervalTrigger

logger = logging.getLogger(__name__)
_scheduler = AsyncIOScheduler()


def start_scheduler() -> None:
    if _scheduler.running:
        return

    _scheduler.add_job(
        run_followup_job,
        trigger=IntervalTrigger(minutes=30),
        id="followup_processor",
        replace_existing=True,
    )
    _scheduler.start()


def shutdown_scheduler() -> None:
    if _scheduler.running:
        _scheduler.shutdown(wait=False)


async def run_followup_job() -> None:
    base_url = os.getenv("BASE_URL", "http://localhost:8000").rstrip("/")
    headers = {}
    if os.getenv("SECRET_KEY"):
        headers["X-Internal-Secret"] = os.getenv("SECRET_KEY", "")

    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.post(f"{base_url}/followups/process", headers=headers)
            response.raise_for_status()
    except Exception:
        logger.exception("Scheduled follow-up processing failed")
