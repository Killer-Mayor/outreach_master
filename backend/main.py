import logging
import os
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from routers import auth_connect, emails, followups, send, track
from scheduler import shutdown_scheduler, start_scheduler

load_dotenv()
logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))


@asynccontextmanager
async def lifespan(app: FastAPI):
    if os.getenv("SCHEDULER_ENABLED", "true").lower() == "true":
        start_scheduler()
    yield
    shutdown_scheduler()


app = FastAPI(title="OutreachKit API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"chrome-extension://.*|http://localhost(:[0-9]+)?",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(track.router)
app.include_router(send.router)
app.include_router(followups.router)
app.include_router(emails.router)
app.include_router(auth_connect.router)


@app.get("/health")
def health():
    return {"status": "ok"}
