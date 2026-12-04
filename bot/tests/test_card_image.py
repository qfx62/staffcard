"""Offline checks for the /card picture: edge cases draw cleanly, renders are reused, failures fall back.
Run:  python -m pytest tests   (or  python tests/test_card_image.py)"""
from __future__ import annotations

import asyncio
import io
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.setdefault("DATA_DIR", tempfile.mkdtemp())

from PIL import Image  # noqa: E402

from staffcard import card_image as ci  # noqa: E402
from staffcard.cogs.cards import picture_view  # noqa: E402

CARD = {
    "found": True, "published": True, "discordId": "123456789012345678", "handle": "nova", "displayName": "Nova",
    "mainRole": "Head Moderator", "availability": {"key": "open", "label": "Open to roles"}, "avatarUrl": "https://cdn.discordapp.com/embed/avatars/1.png",
    "url": "https://nova.staffcard.me/", "theme": {"from": "#c9b8ff", "via": "#7c4dff", "to": "#2a1673"},
    "verifiedRoles": 2, "specialties": ["Moderation", "Events"], "vouches": {"count": 9},
}


def _avatar_png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), (200, 80, 80)).save(buf, "PNG")
    return buf.getvalue()


def _check_png(data: bytes) -> Image.Image:
    img = Image.open(io.BytesIO(data))
    assert img.format == "PNG" and img.mode == "RGBA"
    assert img.width == ci.W and 350 < img.height < 700
    assert img.getpixel((0, 0))[3] == 0, "rounded corners stay see-through"
    return img


def test_edge_cases_draw():
    cases = [
        (CARD, _avatar_png()),
        ({**CARD, "displayName": "! _Spo̸o̴ᴋʏᴢ_ ! a really very extremely long display name 🔥🔥🔥", "handle": "a-very-long-handle-name-here-xyz",
          "mainRole": "Head of Moderation & Community Safety at a very large network " * 2, "specialties": ["x" * 80] * 6}, None),
        ({**CARD, "displayName": "🔥🔥", "mainRole": "", "specialties": [], "verifiedRoles": 0, "vouches": {"count": 0},
          "availability": {}, "theme": {}}, None),
        ({**CARD, "theme": {"via": "not-a-colour"}}, b"not an image"),
    ]
    for card, avatar in cases:
        _check_png(ci.render_card_png(card, avatar))


def test_experience_and_possessive():
    from staffcard.cogs.cards import possessive
    assert [ci.experience(m) for m in (0, 5, 12, 18, 40)] == ["", "5 mo", "1 yr", "1.5 yrs", "3.5 yrs"]
    assert possessive("Nova") == "Nova's" and possessive("James") == "James'"


def test_text_cleanup():
    assert ci.clean_text("! _Spo̸o̴ᴋʏᴢ_ !") == "! _Spookyz_ !"
    assert ci.clean_text("🔥 Nova 🔥") == "Nova"
    assert ci.clean_text("Ｎｏｖａ") == "Nova"
    text, font = ci.fit("x" * 300, "Bold", 50, 400, min_size=38)
    assert text.endswith("…") and font.getlength(text) <= 400 * ci.SCALE


def test_renders_are_reused_until_the_card_changes():
    calls = []
    real = ci.render_card_png
    ci.render_card_png = lambda card, *a: calls.append(1) or real(card)
    ci._renders.clear()
    try:
        a = asyncio.run(ci.card_image(CARD))
        b = asyncio.run(ci.card_image(dict(CARD)))
        assert a and a is b and len(calls) == 1
        c = asyncio.run(ci.card_image({**CARD, "vouches": {"count": 10}}))
        assert c and c != a and len(calls) == 2
    finally:
        ci.render_card_png = real


def test_a_failed_render_returns_none():
    real = ci.render_card_png
    ci.render_card_png = lambda card, *a: (_ for _ in ()).throw(OSError("font missing"))
    ci._renders.clear()
    try:
        assert asyncio.run(ci.card_image({**CARD, "handle": "broken"})) is None
    finally:
        ci.render_card_png = real


def test_picture_view_is_valid():
    for vouch in (True, False):
        comps = picture_view(dict(CARD), vouch_button=vouch).to_components()
        inner = comps[0]["components"]
        assert inner[0]["type"] == 9 and inner[0]["accessory"]["media"]["url"] == CARD["avatarUrl"]
        assert inner[0]["components"][0]["content"].startswith("## Nova's StaffCard")
        assert inner[1]["type"] == 12 and inner[1]["items"][0]["media"]["url"] == "attachment://staffcard.png"
        buttons = inner[2]["components"]
        assert buttons[0]["url"] == CARD["url"] and len(buttons) == (2 if vouch else 1)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
