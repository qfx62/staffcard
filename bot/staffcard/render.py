"""StaffCard cards as Components v2 messages. Same hierarchy as the website:
identity + availability first, then a stats row, staff history, approved vouches, links."""
from __future__ import annotations

from typing import Any

from .config import config
from .ui import Card, VIOLET, hex_color, link_button, quote, safe, stars
from .vouching import VouchButton

MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
AVAILABILITY_DOT = {"open": "🟢", "paid": "🟣", "busy": "🟡", "unavailable": "⚫"}
STATE = {"verified": ("✅", "Verified"), "in_review": ("🕓", "In review"), "rejected": ("▫️", "Unverified"), "none": ("▫️", "Unverified")}


def fmt_date(value: str | None) -> str:
    v = str(value or "")
    if len(v) >= 7 and v[4] == "-" and v[5:7].isdigit() and 1 <= int(v[5:7]) <= 12:
        day = f"{int(v[8:10])} " if len(v) >= 10 else ""
        return f"{day}{MONTHS[int(v[5:7]) - 1]} {v[:4]}"
    return ""


def plural(n: int, one: str, many: str | None = None) -> str:
    return f"{n} {one if n == 1 else (many or one + 's')}"


def stats_line(card: dict[str, Any]) -> str:
    v = card["vouches"]
    parts = [f"**{card['verifiedRoles']}** verified {'role' if card['verifiedRoles'] == 1 else 'roles'}",
             f"**{v['count']}** {'vouch' if v['count'] == 1 else 'vouches'}"]
    if v.get("rating"):
        parts.append(f"**{v['rating']:.1f}** {stars(v['rating'])}")
    return "   ·   ".join(parts)


def identity(card: dict[str, Any]) -> str:
    tick = " ✓" if card["verifiedRoles"] else ""
    dot = AVAILABILITY_DOT.get(card["availability"]["key"], "🟢")
    return (f"## {safe(card['displayName'], 60)}{tick}\n"
            f"-# @{card['handle']}\n"
            f"**{safe(card['mainRole'], 80)}**\n"
            f"{dot} {card['availability']['label']}")


def card_view(card: dict[str, Any], *, vouch_button: bool = True, compact: bool = False, timeout: float | None = None) -> Card:
    """The full card (for /card) or a recruiter summary (compact=True, for /check)."""
    view = Card(color=hex_color(card["theme"]["via"]), timeout=timeout)
    view.section(identity(card), thumbnail=card["avatarUrl"])
    view.text(stats_line(card))
    if card["specialties"] and not compact:
        view.text("  ".join(f"`{safe(s, 24)}`" for s in card["specialties"][:8]))
    if card.get("bio") and not compact:
        view.text(quote(card["bio"], 280))
    view.divider()

    roles = card["roles"]
    shown = roles[: (6 if compact else 4)]
    lines = []
    for r in shown:
        icon, label = STATE.get(r["state"], STATE["none"])
        when = " – ".join(x for x in (fmt_date(r["start"]), fmt_date(r["end"]) if r["end"] else ("Present" if r["start"] else "")) if x)
        dates = " · " + when if when else ""
        lines.append(f"{icon} **{safe(r['role'], 40)}** · {safe(r['server'], 40)}\n-# {label}{dates}")
    more = f"\n-# +{len(roles) - len(shown)} more on their card" if len(roles) > len(shown) else ""
    view.text("### Staff history\n" + ("\n".join(lines) + more if lines else "-# No roles added yet."))

    if not compact:
        recent = [v for v in card["vouches"]["recent"] if v.get("text")][:2]
        if recent:
            view.divider(visible=False)
            body = "\n".join(f"{quote(v['text'], 220)}\n-# — {safe(v['author'], 40)} · {stars(v['rating'])}" + (" · Imported" if v.get("imported") else "") for v in recent)
            view.text("### Approved vouches\n" + body)

    view.divider()
    view.row(link_button("Open card", card["url"], "🪪"), VouchButton(int(card["discordId"])) if vouch_button else None)
    return view


def missing_view(*, is_self: bool, name: str | None = None, draft: bool = False) -> Card:
    if is_self and draft:
        title, body = "Your card isn't published yet", "Finish it in the editor and press **Publish** to share it."
        button = link_button("Open the editor", f"{config.site}/edit/", "✏️")
    elif is_self:
        title, body = "You don't have a StaffCard yet", "Create one in a few minutes: sign in with Discord, add your roles and share one link."
        button = link_button("Create your card", config.signup_url, "✨")
    else:
        who = safe(name or "They", 40)
        title = f"{who} has no published StaffCard"
        body = "Once they create and publish a card, it shows up here."
        button = link_button("What is StaffCard?", config.site, "🪪")
    return Card(color=VIOLET).text(f"### {title}\n{body}").row(button)
