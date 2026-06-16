import os
from threading import Lock
from typing import Any

from dotenv import load_dotenv
from supabase import Client, create_client

load_dotenv()


class SupabaseNotConfigured(RuntimeError):
    pass


class SupabaseProxy:
    """Lazy Supabase client so local imports do not require env vars."""

    def __init__(self) -> None:
        self._client: Client | None = None
        self._lock = Lock()

    def _get_client(self) -> Client:
        if self._client is not None:
            return self._client

        with self._lock:
            if self._client is not None:
                return self._client

            url = os.getenv("SUPABASE_URL")
            key = os.getenv("SUPABASE_KEY") or os.getenv("SUPABASE_SERVICE_ROLE_KEY")
            if not url or not key:
                raise SupabaseNotConfigured(
                    "SUPABASE_URL and SUPABASE_KEY must be set before using the database"
                )

            self._client = create_client(url, key)
            return self._client

    def __getattr__(self, name: str) -> Any:
        return getattr(self._get_client(), name)


supabase = SupabaseProxy()
