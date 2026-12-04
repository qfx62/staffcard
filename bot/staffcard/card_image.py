"""The /card picture: a compact image of someone's StaffCard, drawn with Pillow from the card data.

Dark violet sky with the card's accent colour, the person's picture, name, @handle, headline, availability,
specialties and the verified role / approved vouch counts, plus the glossy StaffCard logo.

render_card_png() is pure (data + avatar bytes in, PNG out) so it can be tested without Discord.
card_image() adds downloading and caching: a picture is drawn again only when what it shows changes.
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import logging
import math
import random
import unicodedata
from collections import OrderedDict
from functools import lru_cache
from pathlib import Path
from typing import Any

log = logging.getLogger("staffcard.card_image")

ASSETS = Path(__file__).resolve().parent.parent / "assets"
FONTS = ASSETS / "fonts"
# Hosts that take code but no binary uploads (e.g. a web file manager): missing fonts and the logo are
# downloaded once on first use. Inter is under the SIL Open Font License (assets/fonts/OFL.txt).
_GF = "https://fonts.gstatic.com/s/inter/v20/UcCO3FwrK3iLTeHuS_nVMrMxCp50SjIw2boKoduKmMEVu"
FONT_URLS = {"Medium": f"{_GF}I6fMZg.ttf", "SemiBold": f"{_GF}GKYMZg.ttf", "Bold": f"{_GF}FuYMZg.ttf", "ExtraBold": f"{_GF}DyYMZg.ttf"}
SCALE = 2           # drawn at 2x, then shrunk once: smooth edges without per-shape anti-aliasing
W = 1200            # final width in pixels (Discord shows it at ~340-550 px, so text sizes stay large)
PAD = 64

INK = (245, 243, 255)
MUTED = (167, 162, 200)
FAINT = (115, 109, 153)
AVAILABILITY = {  # dot colour per availability, same as the website
    "open": (94, 224, 166),
    "paid": (183, 156, 255),
    "busy": (255, 210, 122),
    "unavailable": (150, 146, 175),
}


# ── helpers ────────────────────────────────────────────────────────────────

def _hex(value: Any, fallback: tuple[int, int, int] = (124, 77, 255)) -> tuple[int, int, int]:
    s = str(value or "").lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    try:
        n = int(s, 16)
        return (n >> 16) & 255, (n >> 8) & 255, n & 255
    except ValueError:
        return fallback


def _mix(a: tuple[int, ...], b: tuple[int, ...], t: float) -> tuple[int, int, int]:
    return tuple(round(x + (y - x) * t) for x, y in zip(a[:3], b[:3]))  # type: ignore[return-value]


def ensure_assets(site: str) -> None:
    """Downloads any missing font or the logo (blocking; run it in a thread)."""
    import urllib.request
    wanted = {FONTS / f"Inter-{w}.ttf": url for w, url in FONT_URLS.items()}
    wanted[ASSETS / "logo.png"] = f"{site.rstrip('/')}/logo.png"
    for path, url in wanted.items():
        if path.is_file() and path.stat().st_size > 1000:
            continue
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            req = urllib.request.Request(url, headers={"User-Agent": "StaffCardBot/1.0"})
            with urllib.request.urlopen(req, timeout=10) as res:
                data = res.read(5_000_000)
            tmp = path.with_suffix(path.suffix + ".part")
            tmp.write_bytes(data)
            tmp.replace(path)
            log.info("Downloaded %s", path.name)
        except Exception as exc:  # noqa: BLE001 - drawing falls back to the text card
            log.warning("Could not download %s: %s", path.name, exc)
    _font.cache_clear()


@lru_cache(maxsize=32)
def _font(weight: str, size: int):
    from PIL import ImageFont
    return ImageFont.truetype(str(FONTS / f"Inter-{weight}.ttf"), size * SCALE)


@lru_cache(maxsize=4096)
def _has_glyph(weight: str, ch: str) -> bool:
    """Inter has no fallback fonts: characters it can't draw (emoji, rare symbols) are left out instead of
    showing as empty boxes. A missing glyph draws exactly like a known-missing character."""
    if ch.isspace():
        return True
    return _glyph(weight, ch) != _glyph(weight, "\U0010fffd")


@lru_cache(maxsize=4096)
def _glyph(weight: str, ch: str) -> bytes:
    from PIL import Image, ImageDraw
    img = Image.new("L", (48, 48), 0)
    ImageDraw.Draw(img).text((4, 4), ch, font=_font(weight, 10), fill=255)
    return img.tobytes()


# "Small caps" letters popular in Discord names (ᴋʏᴢ) have no plain form in Unicode; draw them as small letters.
SMALL_CAPS = str.maketrans("ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀꜱᴛᴜᴠᴡʏᴢ", "abcdefghijklmnopqrstuvwyz")


def clean_text(text: Any, weight: str = "Medium") -> str:
    """User text made drawable: compatibility forms folded (fancy letters → plain), combining marks and
    characters Inter can't draw removed, spaces collapsed."""
    s = unicodedata.normalize("NFKC", str(text or "")).translate(SMALL_CAPS)
    s = "".join(ch for ch in s if not unicodedata.combining(ch) and unicodedata.category(ch)[0] != "C")
    s = "".join(ch for ch in s if _has_glyph(weight, ch))
    return " ".join(s.split())


def _width(text: str, font) -> int:
    return round(font.getlength(text))


def fit(text: str, weight: str, size: int, max_w: int, *, min_size: int | None = None) -> tuple[str, Any]:
    """The biggest font (down to min_size) that fits max_w, then '…' if it still doesn't fit."""
    max_w *= SCALE
    min_size = min_size or size
    for s in range(size, min_size - 1, -2):
        f = _font(weight, s)
        if _width(text, f) <= max_w:
            return text, f
    f = _font(weight, min_size)
    while text and _width(text + "…", f) > max_w:
        text = text[:-1]
    return (text.rstrip() + "…") if text else "…", f


def plural(n: int, one: str, many: str) -> str:
    return one if n == 1 else many


# ── what the picture shows (also the cache key) ────────────────────────────

def card_fields(card: dict[str, Any]) -> dict[str, Any]:
    theme = card.get("theme") or {}
    vouches = card.get("vouches") or {}
    availability = card.get("availability") or {}
    return {
        "name": str(card.get("displayName") or ""),
        "handle": str(card.get("handle") or ""),
        "headline": str(card.get("mainRole") or ""),
        "availability": {"key": availability.get("key") or "open", "label": availability.get("label") or "Open to roles"},
        "specialties": [str(s) for s in (card.get("specialties") or [])][:6],
        "verified": int(card.get("verifiedRoles") or 0),
        "vouches": int(vouches.get("count") or 0),
        "accent": theme.get("via") or "#7c4dff",
        "from": theme.get("from") or theme.get("via") or "#a78bfa",
        "to": theme.get("to") or "#2a1673",
        "avatar": str(card.get("avatarUrl") or ""),
    }


def cache_key(fields: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(fields, sort_keys=True).encode()).hexdigest()[:32]


# ── drawing ────────────────────────────────────────────────────────────────

def _background(w: int, h: int, f: dict[str, Any], seed: str):
    from PIL import Image, ImageChops, ImageDraw, ImageFilter

    accent, top, low = _hex(f["accent"]), _hex(f["from"]), _hex(f["to"])
    base_top, base_bottom = (10, 7, 26), _mix((22, 13, 52), low, 0.25)
    bg = Image.new("RGB", (w, h))
    px = ImageDraw.Draw(bg)
    for y in range(h):  # night sky: near-black at the top, violet towards the horizon
        px.line([(0, y), (w, y)], fill=_mix(base_top, base_bottom, (y / h) ** 1.4))

    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))  # the accent's light rising behind the hills
    g = ImageDraw.Draw(glow)
    g.ellipse((int(w * 0.38), int(h * 0.48), int(w * 1.25), int(h * 1.35)), fill=(*accent, 150))
    g.ellipse((int(w * 0.70), int(h * 0.05), int(w * 1.10), int(h * 0.60)), fill=(*top, 40))
    glow = glow.filter(ImageFilter.GaussianBlur(h * 0.16))
    bg.paste(glow, (0, 0), glow)

    rnd = random.Random(seed)  # the same handle always gets the same stars
    stars = ImageDraw.Draw(bg)
    for _ in range(46):
        x, y, r = rnd.uniform(0, w), rnd.uniform(0, h * 0.55), rnd.choice((1, 1, 1.5, 2)) * SCALE
        stars.ellipse((x - r, y - r, x + r, y + r), fill=_mix((10, 7, 26), (220, 210, 255), rnd.uniform(0.25, 0.7)))

    hills = Image.new("RGBA", (w, h), (0, 0, 0, 0))  # two soft ranges of hills, low on the right
    hd = ImageDraw.Draw(hills)
    ranges = ((0.80, _mix(low, accent, 0.30), 150), (0.89, _mix((14, 9, 34), low, 0.30), 235))
    for depth, (lift, colour, alpha) in enumerate(ranges):
        pts = [(0, h)]
        phase = rnd.uniform(0, 6.28)
        for i in range(0, 41):
            t = i / 40
            y = h * lift - h * 0.07 * t + h * 0.03 * math.sin(t * 6.28 * (1.1 + depth * 0.8) + phase) + h * 0.008 * math.sin(t * 29 + phase)
            pts.append((w * t, y))
        pts.append((w, h))
        hd.polygon(pts, fill=(*colour, alpha))
    hills = hills.filter(ImageFilter.GaussianBlur(3 * SCALE))
    fade = Image.linear_gradient("L").rotate(90, expand=True).resize((w, h))  # see-through on the left
    fade = fade.point(lambda v: min(255, int(40 + v * 1.4)))
    hills.putalpha(ImageChops.multiply(hills.getchannel("A"), fade))
    bg.paste(hills, (0, 0), hills)

    veil = Image.new("RGBA", (w, h), (0, 0, 0, 0))  # darken the left so the text always reads well
    vd = ImageDraw.Draw(veil)
    for x in range(0, w, 4):
        a = int(120 * max(0.0, 1 - x / (w * 0.75)))
        vd.rectangle((x, 0, x + 4, h), fill=(6, 4, 18, a))
    bg.paste(veil, (0, 0), veil)
    return bg


def _avatar(raw: bytes | None, size: int, name: str, accent: tuple[int, int, int]):
    """A circle with the picture, or the first letter of the name on the accent colour."""
    from PIL import Image, ImageDraw, ImageOps

    img = None
    if raw:
        try:
            img = ImageOps.fit(Image.open(io.BytesIO(raw)).convert("RGB"), (size, size), Image.LANCZOS)
        except Exception:  # noqa: BLE001 - a broken picture falls back to the letter
            img = None
    if img is None:
        img = Image.new("RGB", (size, size), _mix(accent, (20, 12, 48), 0.45))
        letter = (clean_text(name, "ExtraBold")[:1] or "S").upper()
        f = _font("ExtraBold", size // (2 * SCALE))
        ImageDraw.Draw(img).text((size / 2, size / 2), letter, font=f, fill=INK, anchor="mm")
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
    return img, mask


def render_card_png(card: dict[str, Any], avatar: bytes | None = None, *, logo_path: Path | None = None) -> bytes:
    """Draws the picture for a card (fields from the bot API's /card answer). Raises if Pillow can't draw it."""
    from PIL import Image, ImageDraw

    f = card_fields(card)
    s = SCALE
    accent = _hex(f["accent"])
    light = _mix(accent, (255, 255, 255), 0.45)

    name = clean_text(f["name"], "ExtraBold") or f["handle"] or "StaffCard"
    handle = clean_text(f["handle"]) or "handle"
    headline = clean_text(f["headline"], "Bold") or "Discord staff"
    specialties = [t for t in (clean_text(x, "SemiBold") for x in f["specialties"]) if t]

    av = 300                       # avatar diameter
    logo = 150                     # logo size
    tx = PAD + av + 52             # text column
    text_w = W - tx - PAD - logo - 36

    # Measure the text block so long names and missing lines still sit nicely next to the picture.
    name_t, name_f = fit(name, "ExtraBold", 92, text_w, min_size=56)
    handle_t, handle_f = fit(f"@{handle}", "Medium", 42, text_w, min_size=34)
    head_t, head_f = fit(headline, "Bold", 50, W - tx - PAD, min_size=38)
    avail_label = clean_text(f["availability"]["label"], "SemiBold") or "Open to roles"
    pill_f = _font("SemiBold", 38)

    top = PAD
    block_h = 104 + 56 + 70 + 76      # name, handle, headline, pill
    text_top = top + max(0, (av - block_h) // 2)
    row_y = top + max(av, block_h) + 44
    spec_line = None
    if specialties:
        spec_line, spec_f = fit("  ·  ".join(specialties), "SemiBold", 40, W - 2 * PAD, min_size=34)
        while "  ·  " in spec_line and spec_line.endswith("…"):  # drop whole tags rather than cut one in half
            specialties = specialties[:-1]
            spec_line, spec_f = fit("  ·  ".join(specialties), "SemiBold", 40, W - 2 * PAD, min_size=34)
    line_y = row_y + (74 if spec_line else 0)
    stats_y = line_y + 40
    H = stats_y + 64 + PAD

    w, h = W * s, H * s
    canvas = _background(w, h, f, f["handle"] or name)
    d = ImageDraw.Draw(canvas)

    # picture + accent ring
    ring = 6 * s
    ax, ay = PAD * s, top * s
    d.ellipse((ax - ring, ay - ring, ax + av * s + ring, ay + av * s + ring), fill=light)
    pic, mask = _avatar(avatar, av * s, name, accent)
    canvas.paste(pic, (ax, ay), mask)

    # logo, top right
    lp = logo_path or ASSETS / "logo.png"
    if lp.is_file():
        mark = Image.open(lp).convert("RGBA").resize((logo * s, logo * s), Image.LANCZOS)
        canvas.paste(mark, ((W - PAD - logo) * s, (top - 8) * s), mark)

    # name, handle, headline, availability
    y = text_top
    d.text((tx * s, y * s), name_t, font=name_f, fill=INK, anchor="lt")
    y += 104
    d.text((tx * s, y * s), handle_t, font=handle_f, fill=MUTED, anchor="lt")
    y += 56
    d.text((tx * s, y * s), head_t, font=head_f, fill=INK, anchor="lt")
    y += 70
    dot = AVAILABILITY.get(f["availability"]["key"], AVAILABILITY["open"])
    pw = 34 + 30 + 16 + round(pill_f.getlength(avail_label) / s) + 34
    ph = 64
    d.rounded_rectangle((tx * s, y * s, (tx + pw) * s, (y + ph) * s), radius=ph * s // 2,
                        fill=_mix((14, 10, 34), dot, 0.16), outline=_mix((14, 10, 34), dot, 0.55), width=2 * s)
    cx, cy = (tx + 34 + 15) * s, (y + ph // 2) * s
    d.ellipse((cx - 15 * s, cy - 15 * s, cx + 15 * s, cy + 15 * s), fill=dot)
    d.text(((tx + 34 + 30 + 16) * s, cy), avail_label, font=pill_f, fill=INK, anchor="lm")

    # specialties
    if spec_line:
        d.text((PAD * s, row_y * s), spec_line, font=spec_f, fill=_mix(MUTED, INK, 0.35), anchor="lt")

    # divider + counts
    d.line((PAD * s, line_y * s, (W - PAD) * s, line_y * s), fill=_mix((40, 30, 80), light, 0.25), width=2 * s)
    num_f, lab_f = _font("ExtraBold", 56), _font("Medium", 44)
    x = PAD * s
    sy = (stats_y + 32) * s
    for i, (n, label) in enumerate(((f["verified"], plural(f["verified"], "verified role", "verified roles")),
                                    (f["vouches"], plural(f["vouches"], "vouch", "vouches")))):
        if i:
            x += 34 * s
            d.line((x, sy - 26 * s, x, sy + 26 * s), fill=_mix((40, 30, 80), light, 0.35), width=2 * s)
            x += 34 * s
        d.text((x, sy), str(n), font=num_f, fill=INK if n else FAINT, anchor="lm")
        x += round(num_f.getlength(str(n))) + 18 * s
        d.text((x, sy), label, font=lab_f, fill=MUTED, anchor="lm")
        x += round(lab_f.getlength(label))

    # rounded card with a thin accent border; the corners stay see-through
    radius = 44 * s
    shape = Image.new("L", (w, h), 0)
    ImageDraw.Draw(shape).rounded_rectangle((0, 0, w - 1, h - 1), radius=radius, fill=255)
    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    out.paste(canvas, (0, 0), shape)
    ImageDraw.Draw(out).rounded_rectangle((s, s, w - 1 - s, h - 1 - s), radius=radius - s,
                                          outline=(*_mix(accent, (255, 255, 255), 0.25), 210), width=3 * s)
    out = out.resize((W, H), Image.LANCZOS)
    buf = io.BytesIO()
    out.save(buf, "PNG", optimize=True)
    return buf.getvalue()


# ── downloading + caching ──────────────────────────────────────────────────

_renders: "OrderedDict[str, bytes]" = OrderedDict()
_avatars: "OrderedDict[str, bytes | None]" = OrderedDict()
MAX_RENDERS = 200
MAX_AVATARS = 300
_assets_checked = False


async def _download(url: str) -> bytes | None:
    if not url.startswith("https://"):
        return None
    if url in _avatars:
        _avatars.move_to_end(url)
        return _avatars[url]
    from .media import session
    data: bytes | None = None
    try:
        async with (await session()).get(url) as res:
            if res.status < 400 and int(res.headers.get("content-length") or 0) <= 8_000_000:
                data = await res.content.read(8_000_001)
                data = data if len(data) <= 8_000_000 else None
    except Exception:  # noqa: BLE001 - no picture: the letter is drawn instead
        data = None
    _avatars[url] = data
    while len(_avatars) > MAX_AVATARS:
        _avatars.popitem(last=False)
    return data


async def card_image(card: dict[str, Any]) -> bytes | None:
    """The card's PNG, drawn again only when what it shows changed. None if it can't be drawn."""
    fields = card_fields(card)
    key = cache_key(fields)
    if key in _renders:
        _renders.move_to_end(key)
        return _renders[key]
    try:
        global _assets_checked
        if not _assets_checked:
            from .config import config
            await asyncio.to_thread(ensure_assets, config.site)
            _assets_checked = True
        avatar = await _download(fields["avatar"])
        data = await asyncio.to_thread(render_card_png, card, avatar)
    except Exception:  # noqa: BLE001 - /card falls back to the text card
        log.exception("Could not draw the card picture for @%s", fields["handle"])
        return None
    _renders[key] = data
    while len(_renders) > MAX_RENDERS:
        _renders.popitem(last=False)
    return data
