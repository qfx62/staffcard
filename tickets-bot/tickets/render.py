"""Every message the ticket bot sends, as Components v2 views."""
from __future__ import annotations

import time
from typing import Any, Iterable

import discord

from .types import HINTS, TicketType, all_types
from .ui import DANGER, MUTED, SUCCESS, VIOLET, WARNING, Card, clip, link_button, quote, safe, stars, ts

PRIORITIES: dict[str, tuple[str, str, int]] = {
    "low": ("🟢", "Low", SUCCESS), "normal": ("🟡", "Normal", VIOLET), "high": ("🟠", "High", WARNING), "urgent": ("🔴", "Urgent", DANGER),
}
ANSWER_BUDGET = 2400  # characters for all answers together (a message holds 4000 in total)


def number(t: dict[str, Any]) -> str:
    return f"#{int(t.get('number') or 0):04d}"


def channel_name(tt: TicketType, n: int, priority: str = "normal") -> str:
    prefix = PRIORITIES[priority][0] if priority in ("high", "urgent") else ""
    return f"{prefix}{tt.emoji}・{tt.key}-{n:04d}"


def closed_name(n: int) -> str:
    return f"🔒・closed-{n:04d}"


def duration(seconds: float | None) -> str:
    if seconds is None or seconds < 0:
        return "–"
    s = int(seconds)
    if s < 60:
        return f"{s}s"
    if s < 3600:
        return f"{s // 60}m"
    if s < 86400:
        return f"{s // 3600}h {s % 3600 // 60}m"
    return f"{s // 86400}d {s % 86400 // 3600}h"


# ── panel ────────────────────────────────────────────────────────────────
def panel_view(guild_id: int, types: list[TicketType], *, title: str | None = None, text: str | None = None) -> Card:
    from .components import OpenSelect
    view = Card(color=VIOLET, timeout=None)
    view.text(f"## {title or '🎫 Need help?'}\n" + (text or "Pick what it's about below and a private ticket opens just for you. "
              "Answer a few quick questions and our team takes it from there."))
    view.divider(visible=False)
    view.text("\n".join(f"{t.emoji} **{t.label}**" + (f" · {safe(t.description, 90)}" if t.description else "") for t in types))
    view.divider()
    view.row(OpenSelect(guild_id, types))
    return view


# ── questions ────────────────────────────────────────────────────────────
def question_view(t: dict[str, Any], tt: TicketType, index: int, *, first: bool) -> Card:
    from .components import CancelButton, SkipButton
    q = tt.questions[index]
    total = len(tt.questions)
    view = Card(color=tt.color, timeout=None, footer=None)
    head = f"<@{t['user_id']}> welcome! A few quick questions so the right person can help you.\n" if first else ""
    view.text(f"{head}-# {tt.emoji} {tt.label} · Question {index + 1} of {total}\n### {safe(q.text, 300)}\n"
              f"-# {HINTS.get(q.kind, HINTS['text'])}" + (" Or press **Skip**." if q.optional else ""))
    view.row(SkipButton(t["id"]) if q.optional else None, CancelButton(t["id"]))
    return view


# ── summary (what staff work from) ───────────────────────────────────────
def _answer_lines(t: dict[str, Any], tt: TicketType) -> list[str]:
    answers = t.get("answers") or {}
    per = max(160, ANSWER_BUDGET // max(1, len(tt.questions)))
    lines = []
    for q in tt.questions:
        a = answers.get(q.id)
        if not a or a.get("skipped"):
            body = "-# Skipped"
        elif a.get("auto"):
            body = f"> {a.get('text')}\n-# Filled in from their StaffCard"
        else:
            parts = []
            if a.get("text"):
                parts.append(quote(a["text"], per))
            if a.get("user_id"):
                parts.append(f"-# User: <@{a['user_id']}> (`{a['user_id']}`)")
            if a.get("card", {}).get("url"):
                parts.append(f"-# StaffCard: [{safe(a['card'].get('name') or a['card']['handle'], 40)}]({a['card']['url']})")
            elif a.get("handle") and a.get("card", {}).get("found") is False:
                parts.append("-# No StaffCard with that handle")
            files = a.get("files") or []
            if files:
                where = f" · [view]({a['jump']})" if a.get("jump") else ""
                parts.append(f"📎 {len(files)} file{'s' if len(files) != 1 else ''}{where}")
            body = "\n".join(parts) or "> …"
        lines.append(f"**{safe(q.text, 120)}**\n{body}")
    return lines


def staffcard_block(card: dict[str, Any] | None) -> tuple[str, str | None, str | None]:
    """(text, thumbnail, url) for the StaffCard part of a summary."""
    if not card:
        return "", None, None
    if not card.get("found"):
        return "**StaffCard** · no card yet", None, None
    if not card.get("published"):
        return f"**StaffCard** · has a card (`{safe(card.get('handle') or '?', 32)}`), not published yet", None, None
    rating = f" · {stars(card['rating'])} {card['rating']}" if card.get("rating") else ""
    text = (f"**StaffCard** · [{safe(card.get('name'), 60)}]({card['url']}) `@{card.get('handle')}`\n"
            + (f"{safe(card.get('role'), 80)}\n" if card.get("role") else "")
            + f"✅ {card.get('verified', 0)} verified role{'s' if card.get('verified') != 1 else ''} · "
              f"💬 {card.get('vouches', 0)} vouch{'es' if card.get('vouches') != 1 else ''}{rating}")
    return text, card.get("avatar"), card.get("url")


def summary_view(t: dict[str, Any], tt: TicketType, *, ping_role: int | None = None) -> Card:
    from .components import ClaimButton, CloseButton, EditButton, MoveSelect, PrioritySelect
    p_emoji, p_label, p_color = PRIORITIES.get(t.get("priority") or "normal", PRIORITIES["normal"])
    m = t.get("member") or {}
    view = Card(color=p_color if t.get("priority") in ("high", "urgent") else tt.color, timeout=None)
    ping = f"<@&{ping_role}> · " if ping_role else ""
    view.text(f"-# {ping}{tt.emoji} {tt.label.upper()} · TICKET {number(t)} · {p_emoji} {p_label} priority\n"
              f"## {safe(m.get('display') or 'Someone', 60)} opened a ticket")
    prev = int(m.get("previous") or 0)
    history = "First ticket" if prev == 0 else f"{prev} earlier ticket{'s' if prev != 1 else ''}, last {ts(m.get('last'))}"
    who = (f"<@{t['user_id']}> · `{t['user_id']}`\n"
           f"-# Account made {ts(m.get('created'))} · joined {ts(m.get('joined'))}\n"
           f"-# {history}")
    view.section(who, thumbnail=m.get("avatar"))
    view.divider()
    view.text("\n\n".join(_answer_lines(t, tt)))
    sc_text, _, sc_url = staffcard_block(t.get("card"))
    if sc_text:
        view.divider()
        if sc_url:
            view.section(sc_text, button=link_button("Open StaffCard", sc_url, "🪪"))
        else:
            view.text(sc_text)
    view.divider()
    if t.get("status") == "open":
        claim = (f"🙋 Claimed by <@{t['claimed_by']}> {ts(t.get('claimed_at'))}" if t.get("claimed_by")
                 else "-# Nobody has claimed this yet. Press **Claim** to take it.")
        view.text(claim)
        view.row(ClaimButton(t["id"], claimed=bool(t.get("claimed_by"))), EditButton(t["id"]), CloseButton(t["id"]))
        view.row(PrioritySelect(t["id"], t.get("priority") or "normal"))
        others = [x for x in all_types().values() if x.key != tt.key]
        if others:
            view.row(MoveSelect(t["id"], others))
    else:
        view.text(f"-# 🔒 Closed {ts(t.get('closed_at'))}" + (f" by <@{t['closed_by']}>" if t.get("closed_by") else ""))
    return view


# ── closed ───────────────────────────────────────────────────────────────
def closed_view(t: dict[str, Any]) -> Card:
    from .components import DeleteButton, ReopenButton
    by = f"<@{t['closed_by']}>" if t.get("closed_by") else "StaffCard Support"
    view = Card(color=MUTED, timeout=None)
    view.text(f"### 🔒 Ticket {number(t)} closed\nClosed by {by} {ts(t.get('closed_at'))}"
              + (f"\n**Reason:** {safe(t.get('close_reason'), 300)}" if t.get("close_reason") else "")
              + "\n-# The channel is locked and the transcript is saved. Only admins can delete it.")
    view.row(ReopenButton(t["id"]), DeleteButton(t["id"]))
    return view


def dm_closed_view(t: dict[str, Any], tt: TicketType, guild_name: str) -> Card:
    from .components import RateButton
    view = Card(color=VIOLET, timeout=None)
    view.text(f"### Your ticket was closed\n{tt.emoji} **{tt.label}** · ticket {number(t)} in **{safe(guild_name, 60)}**"
              + (f"\n**Reason:** {safe(t.get('close_reason'), 300)}" if t.get("close_reason") else "")
              + "\n-# Your transcript is attached. Need more help? Open a new ticket any time.")
    view.divider()
    view.text("**How did we do?** Rate the help you got:")
    view.row(*(RateButton(t["id"], n) for n in range(1, 6)))
    return view


def rated_view(t: dict[str, Any], tt: TicketType, guild_name: str) -> Card:
    view = Card(color=SUCCESS, timeout=None)
    view.text(f"### Thanks for your feedback!\n{tt.emoji} **{tt.label}** · ticket {number(t)} in **{safe(guild_name, 60)}**\n"
              f"You rated it {stars(t.get('rating'))}" + (f"\n{quote(t['feedback'], 300)}" if t.get("feedback") else ""))
    return view


# ── logs (staff Discord) ─────────────────────────────────────────────────
LOG_STYLE = {
    "opened": ("🎫", "New ticket", VIOLET), "claimed": ("🙋", "Ticket claimed", VIOLET), "unclaimed": ("↩️", "Ticket unclaimed", MUTED),
    "priority": ("🚩", "Priority changed", WARNING), "moved": ("🔀", "Ticket moved", VIOLET), "edited": ("✏️", "Answers edited", MUTED),
    "user_added": ("➕", "User added", VIOLET), "user_removed": ("➖", "User removed", MUTED), "renamed": ("🏷️", "Ticket renamed", MUTED),
    "closed": ("🔒", "Ticket closed", MUTED), "reopened": ("🔓", "Ticket reopened", SUCCESS), "deleted": ("🗑️", "Ticket deleted", DANGER),
    "cancelled": ("✖️", "Ticket cancelled", MUTED), "rated": ("⭐", "Ticket rated", SUCCESS), "reminder": ("⏰", "Reminder sent", MUTED),
    "banned": ("⛔", "Ticket ban", DANGER), "unbanned": ("✅", "Ticket ban lifted", SUCCESS),
}


def log_view(kind: str, *, t: dict[str, Any] | None = None, tt: TicketType | None = None, actor: int | None = None,
             lines: Iterable[str] = (), guild_name: str = "", url: str | None = None) -> Card:
    icon, title, color = LOG_STYLE.get(kind, ("●", kind, VIOLET))
    view = Card(color=color, timeout=None, footer=None)
    head = f"### {icon} {title}"
    if t is not None:
        head += f" · {number(t)}"
    meta = []
    if tt:
        meta.append(f"{tt.emoji} {tt.label}")
    if t is not None:
        meta.append(f"opened by <@{t['user_id']}> (`{t['user_id']}`)")
        meta.append(f"<#{t['channel_id']}>")
    if guild_name:
        meta.append(safe(guild_name, 40))
    body = [head, "-# " + " · ".join(meta) if meta else ""]
    if actor:
        body.append(f"**By** <@{actor}> (`{actor}`) {ts(time.time())}")
    body.extend(x for x in lines if x)
    view.text("\n".join(b for b in body if b))
    if url:
        view.row(link_button("Open", url))
    return view


def opened_log_lines(t: dict[str, Any], tt: TicketType) -> list[str]:
    answers = t.get("answers") or {}
    first = next((answers[q.id]["text"] for q in tt.questions if answers.get(q.id, {}).get("text") and not answers[q.id].get("auto")), "")
    card = t.get("card") or {}
    out = []
    if first:
        out.append(quote(first, 200))
    if card.get("published"):
        out.append(f"🪪 [{safe(card.get('name'), 40)}]({card['url']}) · ✅ {card.get('verified', 0)} verified · 💬 {card.get('vouches', 0)} vouches")
    elif card.get("found"):
        out.append("🪪 Has an unpublished StaffCard")
    elif card:
        out.append("🪪 No StaffCard")
    return out


# ── stats ────────────────────────────────────────────────────────────────
def stats_view(data: dict[str, Any], *, days: int, member: discord.abc.User | None = None) -> Card:
    view = Card(color=VIOLET, timeout=None)
    tot = data["total"]
    rating = f"{stars(tot['rating'])} {tot['rating']:.1f} ({tot['rated']})" if tot.get("rating") else "no ratings yet"
    view.text(f"## 📊 Tickets · last {days} days\n"
              f"**{tot['n'] or 0}** opened · **{tot['closed'] or 0}** closed · **{tot['open_'] or 0}** still open\n"
              f"Average first reply **{duration(tot.get('resp'))}** · {rating}")
    types = all_types()
    if data["by_type"]:
        view.text("\n".join(f"{types[r['type_key']].emoji if r['type_key'] in types else '🎫'} "
                            f"{types[r['type_key']].label if r['type_key'] in types else r['type_key']}: **{r['n']}**" for r in data["by_type"]))
    if data["staff"]:
        view.divider()
        view.text("**Most tickets closed**\n" + "\n".join(
            f"{i + 1}. <@{r['id']}> · **{r['closed']}** closed" + (f" · {stars(r['rating'])} ({r['rated']})" if r.get("rating") else "")
            for i, r in enumerate(data["staff"])))
    me = data.get("me")
    if member and me:
        view.divider()
        view.text(f"**{safe(member.display_name, 40)}**\n"
                  f"🙋 {me['claimed'] or 0} claimed · 🔒 {me['closed'] or 0} closed · 💬 first reply on {me['answered'] or 0} "
                  f"(avg **{duration(me.get('resp'))}**)\n"
                  + (f"{stars(me['rating'])} {me['rating']:.1f} from {me['rated']} rating(s)" if me.get("rating") else "No ratings yet"))
    return view


def settings_view(guild: discord.Guild, s: dict[str, Any], type_settings: dict[str, dict[str, Any]]) -> Card:
    def ch(i: int | None) -> str:
        return f"<#{i}>" if i else "**not set**"

    def role(i: int | None) -> str:
        return f"<@&{i}>" if i else "**not set**"

    view = Card(color=VIOLET, timeout=None)
    view.text(f"## ⚙️ Ticket setup · {safe(guild.name, 50)}\n"
              f"Staff role {role(s['staff_role'])} · Admin role {role(s['admin_role'])}\n"
              f"Closed category {ch(s['closed_category'])} · Log channel {ch(s['log_channel'])}"
              + (f" (`{s['log_channel']}`)" if s["log_channel"] else ""))
    view.text("**Timers**\n"
              f"Unanswered questions close after **{s['question_timeout_min']} min** · "
              f"reminder after **{s['remind_hours']} h** of silence · auto-close after **{s['autoclose_hours'] or 'never'}{' h' if s['autoclose_hours'] else ''}**\n"
              f"Closed tickets deleted after **{s['autodelete_days'] or 'never'}{' days' if s['autodelete_days'] else ''}** · "
              f"cooldown **{s['cooldown_min']} min**")
    lines = []
    for t in all_types().values():
        ts_ = type_settings.get(t.key) or {}
        state = f"{ch(ts_.get('category_id'))}" + (f" · pings {role(ts_.get('ping_role'))}" if ts_.get("ping_role") else "")
        lines.append(f"{t.emoji} **{t.label}** (`{t.key}`) → {state if ts_.get('category_id') else 'hidden (no category)'}")
    view.divider()
    view.text("**Ticket types**\n" + "\n".join(lines))
    return view
