"""Profile pictures in Discord messages: a picture that no longer loads (changed or deleted on Discord)
is replaced with StaffCard's default picture, so cards never show an empty circle."""
from __future__ import annotations

import asyncio
import time
from typing import Any

import aiohttp

from .config import config

_cache: dict[str, tuple[bool, float]] = {}  # url -> (loads?, checked at)
_session: aiohttp.ClientSession | None = None
TTL = 6 * 3600


def default_avatar() -> str:
    return f"{config.site}/img/default-avatar.png"


async def _loads(url: str) -> bool:
    global _session
    hit = _cache.get(url)
    if hit and time.monotonic() - hit[1] < TTL:
        return hit[0]
    if _session is None or _session.closed:
        _session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=4))
    try:
        async with _session.head(url, allow_redirects=True) as res:
            ok = res.status < 400
    except (aiohttp.ClientError, asyncio.TimeoutError):
        ok = True  # can't tell right now: keep the picture rather than hide a real one
    _cache[url] = (ok, time.monotonic())
    if len(_cache) > 5000:
        _cache.clear()
    return ok


async def fix_avatars(card: dict[str, Any]) -> dict[str, Any]:
    """Checks the card's picture and every voucher picture in parallel; swaps broken or missing ones."""
    vouches = card.get("vouches") or {}
    people = [*(vouches.get("recent") or []), *(vouches.get("all") or [])]
    roles = card.get("roles") or []
    site_logo = f"{config.site}/logo.png"
    for r in roles:
        r["logoUrl"] = r.get("logoUrl") or site_logo
    urls = {u for u in [card.get("avatarUrl"), *(v.get("avatar") for v in people)] if u and u.startswith("https://cdn.discordapp.com/")}
    urls |= {r["logoUrl"] for r in roles if r.get("hasLogo")}  # uploaded server logos
    ok = dict(zip(urls, await asyncio.gather(*(_loads(u) for u in urls)))) if urls else {}
    fallback = default_avatar()
    if not card.get("avatarUrl") or ok.get(card["avatarUrl"]) is False:
        card["avatarUrl"] = fallback
    for v in people:
        if not v.get("avatar") or ok.get(v["avatar"]) is False:
            v["avatar"] = fallback
    for r in roles:  # a server logo that can't be loaded shows the StaffCard logo
        if ok.get(r["logoUrl"]) is False:
            r["logoUrl"] = site_logo
    return card


async def close() -> None:
    if _session and not _session.closed:
        await _session.close()
