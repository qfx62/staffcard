"""Looks up the ticket opener's StaffCard through the website's bot API (/api/bot/card).
Uses the same STAFFCARD_API_KEY as the StaffCard card bot. Without a key, tickets simply skip this part."""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

import aiohttp

from .config import config

log = logging.getLogger("tickets.staffcard")
TTL = 600  # seconds a lookup is reused


class StaffCard:
    def __init__(self) -> None:
        self.session: aiohttp.ClientSession | None = None
        self._cache: dict[str, tuple[float, dict[str, Any] | None]] = {}

    @property
    def enabled(self) -> bool:
        return len(config.api_key) >= 32

    async def start(self) -> None:
        if self.enabled:
            self.session = aiohttp.ClientSession(
                base_url=config.site, timeout=aiohttp.ClientTimeout(total=8),
                headers={"Authorization": f"Bearer {config.api_key}", "User-Agent": "StaffCardTickets/1.0"})

    async def close(self) -> None:
        if self.session:
            await self.session.close()

    async def _card(self, params: dict[str, str]) -> dict[str, Any] | None:
        if not self.session:
            return None
        key = "&".join(f"{k}={v}" for k, v in params.items())
        hit = self._cache.get(key)
        if hit and time.monotonic() - hit[0] < TTL:
            return hit[1]
        try:
            async with self.session.get("/api/bot/card", params=params) as res:
                if res.status == 401:
                    log.warning("StaffCard rejected the bot key (STAFFCARD_API_KEY). Profiles are not shown in tickets.")
                    return None
                data = await res.json(content_type=None) if res.status < 400 else None
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            log.info("StaffCard lookup failed: %s", exc)
            return None  # not cached: try again next time
        snap = snapshot(data)
        self._cache[key] = (time.monotonic(), snap)
        if len(self._cache) > 2000:
            self._cache.clear()
        return snap

    async def by_discord_id(self, discord_id: int) -> dict[str, Any] | None:
        return await self._card({"discord_id": str(discord_id)})

    async def by_handle(self, handle: str) -> dict[str, Any] | None:
        return await self._card({"handle": handle})


def snapshot(data: dict[str, Any] | None) -> dict[str, Any] | None:
    """The small part of a card a ticket needs (stored with the ticket, so old summaries still render)."""
    if not data:
        return None
    if not data.get("found"):
        return {"found": False}
    if not data.get("published"):
        return {"found": True, "published": False, "handle": data.get("handle")}
    v = data.get("vouches") or {}
    return {
        "found": True, "published": True,
        "handle": data.get("handle"), "url": data.get("url"), "name": data.get("displayName"),
        "role": data.get("mainRole") or data.get("headline"), "avatar": data.get("avatarUrl"),
        "verified": data.get("verifiedRoles") or 0, "roles": len(data.get("roles") or []),
        "vouches": v.get("count") or 0, "rating": v.get("rating"),
        "availability": (data.get("availability") or {}).get("label"),
    }


staffcard = StaffCard()
