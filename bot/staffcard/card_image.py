"""The /card stats picture, drawn with Pillow from the card data.

The message shows the profile picture (as Discord's thumbnail) and "<name>'s StaffCard" as text; this picture
sits under it: headline and availability, four stat tiles (verified roles, vouches, rating, experience) and the
specialties, on a dark violet sky in the card's accent colour.

render_card_png() is pure (card data in, PNG out) so it can be tested without Discord.
card_image() adds caching: a picture is drawn again only when what it shows changes.
"""
from __future__ import annotations

import asyncio
import datetime as dt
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
# Hosts that take code but no binary uploads (e.g. a web file manager): missing fonts are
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
    """Downloads any missing font (blocking; run it in a thread)."""
    import urllib.request
    wanted = {FONTS / f"Inter-{w}.ttf": url for w, url in FONT_URLS.items()}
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

def _months(start: Any, end: Any, today: dt.date | None = None) -> int:
    s, e = str(start or ""), str(end or "")
    if len(s) < 7 or not s[:4].isdigit() or not s[5:7].isdigit():
        return 0
    if len(e) < 7 or not e[:4].isdigit() or not e[5:7].isdigit():
        e = (today or dt.date.today()).isoformat()
    return max(0, (int(e[:4]) - int(s[:4])) * 12 + int(e[5:7]) - int(s[5:7]) + 1)


def experience(months: int) -> str:
    """7 mo, 1 yr, 1.5 yrs, 3 yrs (to the nearest half year)."""
    if not months:
        return ""
    if months < 12:
        return f"{months} mo"
    years = round(months / 6) / 2
    return "1 yr" if years == 1 else f"{years:g} yrs"


def card_fields(card: dict[str, Any]) -> dict[str, Any]:
    theme = card.get("theme") or {}
    vouches = card.get("vouches") or {}
    availability = card.get("availability") or {}
    rating = vouches.get("rating")
    return {
        "handle": str(card.get("handle") or ""),
        "headline": str(card.get("mainRole") or ""),
        "availability": {"key": availability.get("key") or "open", "label": availability.get("label") or "Open to roles"},
        "specialties": [str(s) for s in (card.get("specialties") or [])][:8],
        "verified": int(card.get("verifiedRoles") or 0),
        "vouches": int(vouches.get("count") or 0),
        "rating": round(float(rating), 1) if rating else None,
        "months": sum(_months(r.get("start"), r.get("end")) for r in (card.get("roles") or [])),
        "roles": len(card.get("roles") or []),
        "accent": theme.get("via") or "#7c4dff",
        "from": theme.get("from") or theme.get("via") or "#a78bfa",
        "to": theme.get("to") or "#2a1673",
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

    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))  # the accent's light rising on the right
    g = ImageDraw.Draw(glow)
    g.ellipse((int(w * 0.45), int(h * 0.55), int(w * 1.25), int(h * 1.45)), fill=(*accent, 140))
    g.ellipse((int(w * 0.72), int(h * -0.2), int(w * 1.15), int(h * 0.45)), fill=(*top, 36))
    glow = glow.filter(ImageFilter.GaussianBlur(h * 0.18))
    bg.paste(glow, (0, 0), glow)

    rnd = random.Random(seed)  # the same handle always gets the same stars
    stars = ImageDraw.Draw(bg)
    for _ in range(40):
        x, y, r = rnd.uniform(0, w), rnd.uniform(0, h * 0.5), rnd.choice((1, 1, 1.5, 2)) * SCALE
        stars.ellipse((x - r, y - r, x + r, y + r), fill=_mix((10, 7, 26), (220, 210, 255), rnd.uniform(0.2, 0.6)))

    hills = Image.new("RGBA", (w, h), (0, 0, 0, 0))  # two soft ranges of hills, low on the right
    hd = ImageDraw.Draw(hills)
    for depth, (lift, colour, alpha) in enumerate(((0.84, _mix(low, accent, 0.30), 140), (0.92, _mix((14, 9, 34), low, 0.30), 230))):
        pts = [(0, h)]
        phase = rnd.uniform(0, 6.28)
        for i in range(0, 41):
            t = i / 40
            y = h * lift - h * 0.08 * t + h * 0.03 * math.sin(t * 6.28 * (1.1 + depth * 0.8) + phase) + h * 0.008 * math.sin(t * 29 + phase)
            pts.append((w * t, y))
        pts.append((w, h))
        hd.polygon(pts, fill=(*colour, alpha))
    hills = hills.filter(ImageFilter.GaussianBlur(3 * SCALE))
    fade = Image.linear_gradient("L").rotate(90, expand=True).resize((w, h)).point(lambda v: min(255, int(30 + v * 1.4)))
    hills.putalpha(ImageChops.multiply(hills.getchannel("A"), fade))
    bg.paste(hills, (0, 0), hills)
    return bg


def _tile(img, box: tuple[int, int, int, int], accent: tuple[int, int, int]) -> None:
    """A frosted tile: a little lighter than the sky, thin accent edge."""
    from PIL import Image, ImageDraw
    x0, y0, x1, y1 = box
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(layer).rounded_rectangle(box, radius=26 * SCALE, fill=(255, 255, 255, 14),
                                            outline=(*_mix(accent, (255, 255, 255), 0.35), 80), width=2 * SCALE)
    img.paste(layer, (0, 0), layer)


def render_card_png(card: dict[str, Any], *_unused: Any) -> bytes:
    """Draws the stats picture for a card (fields from the bot API's /card answer). Raises if it can't."""
    from PIL import Image, ImageDraw

    f = card_fields(card)
    s = SCALE
    accent = _hex(f["accent"])
    light = _mix(accent, (255, 255, 255), 0.45)

    headline = clean_text(f["headline"], "Bold") or "Discord staff"
    avail_label = clean_text(f["availability"]["label"], "SemiBold") or "Open to roles"
    specialties = [t for t in (clean_text(x, "SemiBold") for x in f["specialties"]) if t]

    inner = W - 2 * PAD
    pill_f = _font("SemiBold", 36)
    pill_w = 30 + 26 + 14 + round(pill_f.getlength(avail_label) / s) + 30
    head_t, head_f = fit(headline, "ExtraBold", 60, inner - pill_w - 28, min_size=40)

    tiles = [
        (str(f["verified"]), plural(f["verified"], "Verified role", "Verified roles"), f["verified"] > 0),
        (str(f["vouches"]), plural(f["vouches"], "Vouch", "Vouches"), f["vouches"] > 0),
        (f"{f['rating']:.1f}★" if f["rating"] else "–", "Rating" if f["rating"] else "No rating yet", bool(f["rating"])),
        (experience(f["months"]) or "–", "Experience" if f["months"] else "No roles yet", f["months"] > 0),
    ]

    top = PAD
    tiles_y = top + 84 + 36
    tile_h = 176
    chips_y = tiles_y + tile_h + 34
    chip_f = _font("SemiBold", 34)
    chips: list[str] = []
    if specialties:  # as many whole chips as fit on one line, then "+N"
        x = 0
        for i, t in enumerate(specialties):
            t, _ = fit(t, "SemiBold", 34, 360)
            w_chip = round(chip_f.getlength(t) / s) + 52
            rest = len(specialties) - i - 1
            more_w = round(chip_f.getlength(f"+{rest}") / s) + 52 + 14 if rest else 0
            if x + w_chip + more_w > inner:
                chips.append(f"+{len(specialties) - i}")
                break
            chips.append(t)
            x += w_chip + 14
    H = (chips_y + 64 if chips else tiles_y + tile_h) + PAD

    w, h = W * s, H * s
    canvas = _background(w, h, f, f["handle"] or headline)
    d = ImageDraw.Draw(canvas)

    # headline + availability pill on one line
    d.text((PAD * s, (top + 42) * s), head_t, font=head_f, fill=INK, anchor="lm")
    dot = AVAILABILITY.get(f["availability"]["key"], AVAILABILITY["open"])
    ph = 62
    px0 = W - PAD - pill_w
    py0 = top + 42 - ph // 2
    d.rounded_rectangle((px0 * s, py0 * s, (px0 + pill_w) * s, (py0 + ph) * s), radius=ph * s // 2,
                        fill=_mix((14, 10, 34), dot, 0.16), outline=_mix((14, 10, 34), dot, 0.55), width=2 * s)
    cx, cy = (px0 + 30 + 13) * s, (py0 + ph // 2) * s
    d.ellipse((cx - 13 * s, cy - 13 * s, cx + 13 * s, cy + 13 * s), fill=dot)
    d.text(((px0 + 30 + 26 + 14) * s, cy), avail_label, font=pill_f, fill=INK, anchor="lm")

    # four stat tiles
    gap = 22
    tw = (inner - gap * 3) / 4
    num_f, lab_f = _font("ExtraBold", 68), _font("Medium", 32)
    for i, (value, label, on) in enumerate(tiles):
        x0 = PAD + i * (tw + gap)
        _tile(canvas, (round(x0 * s), tiles_y * s, round((x0 + tw) * s), (tiles_y + tile_h) * s), accent)
        value_t, vf = fit(value, "ExtraBold", 68, tw - 48, min_size=44)
        d.text((round((x0 + 28) * s), (tiles_y + 70) * s), value_t, font=vf, fill=INK if on else FAINT, anchor="lm")
        label_t, lf = fit(label, "Medium", 32, tw - 48, min_size=26)
        d.text((round((x0 + 28) * s), (tiles_y + 134) * s), label_t, font=lf, fill=MUTED, anchor="lm")

    # specialties as chips
    x = PAD
    for t in chips:
        cw = round(chip_f.getlength(t) / s) + 52
        d.rounded_rectangle((x * s, chips_y * s, (x + cw) * s, (chips_y + 60) * s), radius=30 * s,
                            fill=_mix((16, 11, 38), accent, 0.18), outline=_mix((16, 11, 38), light, 0.35), width=2 * s)
        d.text(((x + cw / 2) * s, (chips_y + 30) * s), t, font=chip_f, fill=_mix(INK, light, 0.25), anchor="mm")
        x += cw + 14

    # rounded card with a thin accent border; the corners stay see-through
    radius = 40 * s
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


# ── caching ────────────────────────────────────────────────────────────────

_renders: "OrderedDict[str, bytes]" = OrderedDict()
MAX_RENDERS = 200
_assets_checked = False


async def card_image(card: dict[str, Any]) -> bytes | None:
    """The card's stats PNG, drawn again only when what it shows changed. None if it can't be drawn."""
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
        data = await asyncio.to_thread(render_card_png, card)
    except Exception:  # noqa: BLE001 - /card falls back to the text card
        log.exception("Could not draw the card picture for @%s", fields["handle"])
        return None
    _renders[key] = data
    while len(_renders) > MAX_RENDERS:
        _renders.popitem(last=False)
    return data
