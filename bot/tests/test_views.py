"""Offline checks: every message the bot builds is valid Components v2 and within Discord's limits.
Run:  python -m pytest tests   (or  python tests/test_views.py)"""
from __future__ import annotations

import asyncio
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.setdefault("DATA_DIR", tempfile.mkdtemp())

from staffcard.cogs import feed, hiring, review, spotlight  # noqa: E402
from staffcard.cogs.claim import claim_view  # noqa: E402
from staffcard.cogs.vouch_panel import panel_view  # noqa: E402
from staffcard.browse import browse_view  # noqa: E402
from staffcard.render import card_view, fmt_date, fmt_duration, missing_view, role_months  # noqa: E402

CARD = {
    "found": True, "published": True, "discordId": "123456789012345678", "handle": "nova", "displayName": "Nova @everyone",
    "mainRole": "Head Moderator", "availability": {"key": "open", "label": "Open to work"}, "avatarUrl": "https://example.com/a.png",
    "url": "https://staffcard.pages.dev/u/nova", "theme": {"via": "#7c4dff"}, "verifiedRoles": 2, "bio": "Moderating since 2019.\n\nI like *tidy* servers.",
    "specialties": ["Moderation", "Events", "Bots"], "vouches": {"count": 9, "imported": 3, "rating": 4.8, "recent": [
        {"author": "Kai", "rating": 5, "text": "Great to work with.", "imported": True, "avatar": "https://cdn.discordapp.com/embed/avatars/1.png", "username": "kai"},
        {"author": "Mo", "rating": 4, "text": "Solid.", "authorHandle": "mo", "date": "2026-03-01T00:00:00Z"}],
        "all": [{"author": f"Person {i}", "rating": 1 + i % 5, "text": "x" * 400, "date": "2025-01-02", "avatar": None} for i in range(12)]},
    "roles": [{"role": f"Mod {i}", "server": f"Server {i}", "state": s, "start": "2023-04", "end": "" if i == 0 else "2024-01-15",
               "summary": "Did a lot of things " * 8, "members": 12000, "logoUrl": "https://staffcard.pages.dev/logo.png"}
              for i, s in enumerate(["verified", "in_review", "none", "rejected", "verified", "verified", "none"])],
}
JOB = {"id": "jabc123", "guildId": "1", "ownerId": "2", "serverName": "Test", "title": "Moderator", "description": "Help us.",
       "requirements": "16+", "status": "open", "applicants": 1}
EVENTS = [
    {"type": "role_verified", "ownerId": "1", "handle": "nova", "role": "Mod", "server": "S"},
    {"type": "role_rejected", "ownerId": "1", "role": "Mod", "server": "S", "note": "No proof"},
    {"type": "vouch_approved", "targetId": "1", "targetHandle": "nova", "targetName": "Nova", "authorId": "2", "authorName": "Kai", "rating": 5, "text": "Great"},
    {"type": "vouch_rejected", "authorId": "2", "targetName": "Nova"},
    {"type": "card_published", "first": True, "discordId": "1", "handle": "nova", "displayName": "Nova"},
]


def count(components) -> int:
    total = 0
    for c in components:
        total += 1
        for key in ("components",):
            if key in c:
                total += count(c[key])
        if "accessory" in c:
            total += 1
    return total


def check(view) -> dict:
    payload = view.to_components()
    assert len(payload) == 1 and payload[0]["type"] == 17, "one container per message"
    n = count(payload)
    assert n <= 40, f"too many components: {n}"
    text = str(payload)
    assert "@everyone" not in text.replace("@​everyone", ""), "mentions must be escaped"
    return payload[0]


async def run() -> None:
    check(card_view(CARD))
    check(card_view(CARD, compact=True, vouch_button=False))
    for is_self, draft in ((True, True), (True, False), (False, False)):
        check(missing_view(is_self=is_self, name="Kai", draft=draft))
    check(panel_view())
    check(claim_view())
    check(hiring.job_view(JOB))
    check(hiring.job_view({**JOB, "status": "closed"}))
    for e in EVENTS:
        for _, v in feed.dm_for(e):
            check(v)
        v = feed.log_for(e)
        if v:
            check(v)
    item_role = {"key": "queue/x", "kind": "role", "role": "Mod", "server": "S", "displayName": "Nova", "handle": "nova", "start": "2023-01", "url": CARD["url"]}
    item_vouch = {"key": "queue/y", "kind": "vouch", "authorName": "Kai", "targetName": "Nova", "rating": 4, "text": "Nice", "source": "discord", "url": None}
    for item in (item_role, item_vouch):
        open_view = check(review.item_view(item, ping_role=123456789012345678))
        assert "<@&123456789012345678>" in str(open_view) and "/admin/#queue%2F" in str(open_view), "pings and links to the dashboard"
        assert "sc:rv:" not in str(open_view), "no approve/reject buttons in Discord"
        for outcome in ("approve", "reject", "gone"):
            check(review.item_view(item, outcome=outcome, staff_id=1234567890, note="Proof checked"))
    entry = {"week": 3, "card": CARD}
    check(spotlight.spotlight_view({"mostVouched": [entry] * 3, "newlyVerified": [{"role": "Mod", "server": "S", "card": CARD}] * 3}))
    assert spotlight.spotlight_view({"mostVouched": [], "newlyVerified": []}) is None
    for kind in ("v", "r"):
        for page in (0, 1, 2, 9):
            check(browse_view(CARD, kind, page))
    check(browse_view({**CARD, "vouches": {"count": 0, "rating": None, "recent": [], "all": []}, "roles": []}, "v", 0))
    assert role_months("2023-04", "2024-03") == 12 and fmt_duration(12) == "1 yr" and fmt_duration(18, short=True) == "1.5 yrs"
    assert fmt_date("2023-04") == "Apr 2023" and fmt_date("2024-01-15") == "15 Jan 2024" and fmt_date("x") == ""


def test_views() -> None:
    asyncio.run(run())


if __name__ == "__main__":
    test_views()
    print("all views OK")
