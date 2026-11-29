"""StaffCard cards as Components v2 messages. Same hierarchy as the website:
identity + availability first, then a stats row, staff history, vouches (with the voucher's picture), links."""
from __future__ import annotations

import datetime as dt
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
        day = f"{int(v[8:10])} " if len(v) >= 10 and v[8:10].isdigit() else ""
        return f"{day}{MONTHS[int(v[5:7]) - 1]} {v[:4]}"
    return ""


def fmt_month(value: str | None) -> str:
    """Month + year only (vouch dates)."""
    return fmt_date(str(value or "")[:7])


def role_months(start: str | None, end: str | None, today: dt.date | None = None) -> int:
    s = str(start or "")
    if not fmt_date(s):
        return 0
    e = str(end or "") if fmt_date(end) else (today or dt.date.today()).isoformat()
    return max(0, (int(e[:4]) - int(s[:4])) * 12 + (int(e[5:7]) - int(s[5:7])) + 1)


def fmt_duration(months: int, *, short: bool = False) -> str:
    if not months:
        return ""
    y, m = divmod(months, 12)
    if short and y:
        return f"{y}{'.5' if m >= 6 else ''} yr{'s' if y > 1 or m >= 6 else ''}"
    parts = [f"{y} yr{'s' if y > 1 else ''}" if y else "", f"{m} mo{'s' if m > 1 else ''}" if m else ""]
    return " ".join(p for p in parts if p)


def fmt_members(n: Any) -> str:
    try:
        n = int(n)
    except (TypeError, ValueError):
        return ""
    if n >= 1000:
        return (f"{n / 1000:.0f}" if n >= 10000 else f"{n / 1000:.1f}".rstrip("0").rstrip(".")) + "k"
    return str(n)


def voucher_avatar(v: dict[str, Any]) -> str:
    """The voucher's picture, or StaffCard's default picture (media.fix_avatars also swaps broken ones)."""
    return v.get("avatar") or f"{config.site}/img/default-avatar.png"


def server_logo(r: dict[str, Any]) -> str:
    """The server's uploaded logo, or the StaffCard logo."""
    return r.get("logoUrl") or f"{config.site}/logo.png"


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


def role_line(r: dict[str, Any], *, with_summary: bool = False) -> str:
    icon, label = STATE.get(r["state"], STATE["none"])
    when = " – ".join(x for x in (fmt_date(r["start"]), fmt_date(r["end"]) if r["end"] else ("Present" if r["start"] else "")) if x)
    dur = fmt_duration(role_months(r["start"], r["end"]))
    members = fmt_members(r.get("members"))
    head = f"{icon} **{safe(r['role'], 40)}** · {safe(r['server'], 40)}" + (f" · {members} members" if members else "")
    meta = " · ".join(x for x in (label, when, f"`{dur}`" if dur else "") if x)
    text = f"{head}\n-# {meta}"
    if with_summary and r.get("summary"):
        text += f"\n-# {safe(r['summary'], 160)}"
    return text


def vouch_block(v: dict[str, Any], *, limit: int = 220) -> str:
    who = f"**{safe(v['author'], 40)}**"
    handle = v.get("authorHandle") or v.get("username")
    if v.get("authorHandle"):
        who = f"[{safe(v['author'], 40)}]({config.site}/u/{v['authorHandle']})"
        who = f"**{who}**"
    sub = " · ".join(x for x in (f"@{safe(handle, 32)}" if handle else "", fmt_month(v.get("date")), "Imported" if v.get("imported") else "") if x)
    return f"{who}   {stars(v['rating'])}\n{quote(v.get('text') or '', limit)}" + (f"\n-# {sub}" if sub else "")


def experience(card: dict[str, Any]) -> str:
    months = sum(role_months(r["start"], r["end"]) for r in card["roles"])
    return fmt_duration(months, short=True)


def card_view(card: dict[str, Any], *, vouch_button: bool = True, compact: bool = False, timeout: float | None = None) -> Card:
    """The full card (for /card) or a recruiter summary (compact=True, for /check)."""
    from .browse import BrowseButton  # avoid an import cycle

    view = Card(color=hex_color(card["theme"]["via"]), timeout=timeout)
    view.section(identity(card), thumbnail=card["avatarUrl"])
    view.text(stats_line(card))
    if card["specialties"] and not compact:
        view.text("  ".join(f"`{safe(s, 24)}`" for s in card["specialties"][:8]))
    if card.get("bio") and not compact:
        view.text(quote(card["bio"], 280))
    view.divider()

    roles = card["roles"]
    shown = roles[: (4 if compact else 3)]
    exp = experience(card)
    summary = f"-# {sum(1 for r in roles if r['state'] == 'verified')} of {len(roles)} verified" + (f" · {exp} of experience" if exp else "")
    view.text(f"### 💼  Staff history\n{summary}" if roles else "### 💼  Staff history\n-# No roles added yet.")
    for r in shown:  # each server next to its logo (or the StaffCard logo)
        view.section(role_line(r), thumbnail=server_logo(r))
    if len(roles) > len(shown):
        view.text(f"-# +{len(roles) - len(shown)} more")

    vouches = card["vouches"]
    recent = [v for v in vouches.get("recent", []) if v.get("text")][: (1 if compact else 2)]
    if recent:
        view.divider()
        rating = f"**{vouches['rating']:.1f}** {stars(vouches['rating'])} · " if vouches.get("rating") else ""
        view.text(f"### 💬  Vouches\n-# {rating}{plural(vouches['count'], 'approved vouch', 'approved vouches')}")
        for v in recent:
            view.section(vouch_block(v), thumbnail=voucher_avatar(v))

    view.divider()
    view.row(link_button("Open card", card["url"], "🪪"), VouchButton(int(card["discordId"])) if vouch_button else None)
    total_vouches = vouches["count"] + vouches.get("imported", 0)
    view.row(BrowseButton("v", int(card["discordId"]), total_vouches) if total_vouches else None,
             BrowseButton("r", int(card["discordId"]), len(roles)) if roles else None)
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
