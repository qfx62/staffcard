"""Client for the StaffCard bot API (/api/bot/<action>)."""
from __future__ import annotations

import logging
from typing import Any

import aiohttp

from .config import config

log = logging.getLogger("staffcard.api")


class ApiError(Exception):
    def __init__(self, message: str, status: int = 0) -> None:
        super().__init__(message)
        self.status = status


class StaffCardApi:
    def __init__(self) -> None:
        self.session: aiohttp.ClientSession | None = None

    async def start(self) -> None:
        self.session = aiohttp.ClientSession(
            base_url=config.site,
            headers={"Authorization": f"Bearer {config.api_key}", "User-Agent": "StaffCardBot/1.0"},
            timeout=aiohttp.ClientTimeout(total=20),
        )

    async def close(self) -> None:
        if self.session:
            await self.session.close()

    async def _call(self, method: str, action: str, *, params: dict | None = None, body: dict | None = None) -> dict[str, Any]:
        assert self.session, "api.start() was not called"
        try:
            async with self.session.request(method, f"/api/bot/{action}", params=params, json=body) as res:
                data = await res.json(content_type=None) if res.content_length != 0 else {}
                if res.status >= 400:
                    raise ApiError((data or {}).get("error") or f"StaffCard answered {res.status}.", res.status)
                return data or {}
        except aiohttp.ClientError as exc:
            log.warning("API %s %s failed: %s", method, action, exc)
            raise ApiError("StaffCard can't be reached right now. Please try again in a moment.") from exc

    # ── cards ──
    async def card(self, *, discord_id: int | None = None, handle: str | None = None) -> dict:
        params = {"discord_id": str(discord_id)} if discord_id else {"handle": handle or ""}
        return await self._call("GET", "card", params=params)

    async def members(self) -> list[dict]:
        return (await self._call("GET", "members"))["members"]

    async def stats(self) -> dict:
        return await self._call("GET", "stats")

    async def spotlight(self) -> dict:
        return await self._call("GET", "spotlight")

    # ── vouches + review ──
    async def vouch(self, *, target_id: int, author_id: int, author_name: str, rating: int, text: str,
                    author_username: str = "", author_avatar: str = "") -> dict:
        return await self._call("POST", "vouch", body={"target_discord_id": str(target_id), "author_discord_id": str(author_id),
                                                       "author_name": author_name, "author_username": author_username,
                                                       "author_avatar": author_avatar, "rating": rating, "text": text})

    async def queue(self) -> list[dict]:
        return (await self._call("GET", "queue"))["items"]

    async def review(self, *, key: str, decision: str, staff_id: int, note: str = "") -> dict:
        return await self._call("POST", "review", body={"key": key, "decision": decision, "staff_discord_id": str(staff_id), "note": note})

    async def events(self, after: str | None) -> dict:
        return await self._call("GET", "events", params={"after": after} if after else None)

    # ── hiring ──
    async def create_job(self, **fields: Any) -> dict:
        return (await self._call("POST", "job", body={k: (str(v) if isinstance(v, int) else v) for k, v in fields.items()}))["job"]

    async def apply(self, *, job_id: str, applicant_id: int) -> dict:
        return await self._call("POST", "apply", body={"job_id": job_id, "applicant_discord_id": str(applicant_id)})

    async def close_job(self, *, job_id: str, by_id: int) -> dict:
        return (await self._call("POST", "close-job", body={"job_id": job_id, "by_discord_id": str(by_id)}))["job"]


api = StaffCardApi()
