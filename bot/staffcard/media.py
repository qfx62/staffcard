"""Profile pictures in Discord messages: a picture that no longer loads (changed or deleted on Discord)
is replaced with StaffCard's default picture, so cards never show an empty circle."""
from __future__ import annotations

import asyncio
import io
import time
from pathlib import Path
from typing import Any

import aiohttp
import discord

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


DECORATIONS = Path(__file__).resolve().parent.parent / "assets" / "frames"
_decorated: dict[tuple[str, str], bytes] = {}  # (avatar url, decoration) -> PNG


def _compose(avatar: bytes, frame_path: Path) -> bytes:
    """Avatar cut into a circle, with the decoration on top (the frame's see-through middle is ~68% of it)."""
    from PIL import Image, ImageDraw  # imported here so the bot still starts if Pillow is missing

    size = 512
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    hole = int(size * 0.69)
    av = Image.open(io.BytesIO(avatar)).convert("RGBA").resize((hole, hole), Image.LANCZOS)
    mask = Image.new("L", (hole, hole), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, hole - 1, hole - 1), fill=255)
    out.paste(av, ((size - hole) // 2, (size - hole) // 2), mask)
    out.alpha_composite(Image.open(frame_path).convert("RGBA").resize((size, size), Image.LANCZOS))
    buf = io.BytesIO()
    out.save(buf, "PNG", optimize=True)
    return buf.getvalue()


async def decorated_avatar(card: dict[str, Any]) -> discord.File | None:
    """If the card has an avatar decoration, returns the combined picture as an attachment and points
    card["avatarUrl"] at it. Otherwise (or if anything fails) returns None and the plain avatar is used."""
    deco = str(card.get("decoration") or "")
    frame = DECORATIONS / f"{deco}.png"
    url = card.get("avatarUrl") or ""
    if not deco or "/" in deco or not frame.is_file() or not url.startswith("http"):
        return None
    key = (url, deco)
    data = _decorated.get(key)
    if data is None:
        global _session
        if _session is None or _session.closed:
            _session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=4))
        try:
            async with _session.get(url) as res:
                if res.status >= 400:
                    return None
                raw = await res.read()
            data = await asyncio.to_thread(_compose, raw, frame)
        except Exception:  # noqa: BLE001 - a picture problem must never break /card
            return None
        if len(_decorated) > 300:
            _decorated.clear()
        _decorated[key] = data
    card["avatarUrl"] = "attachment://avatar.png"
    return discord.File(io.BytesIO(data), filename="avatar.png")


async def session() -> aiohttp.ClientSession:
    """The shared download session (also used for the /card picture)."""
    global _session
    if _session is None or _session.closed:
        _session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=4))
    return _session


async def close() -> None:
    if _session and not _session.closed:
        await _session.close()
