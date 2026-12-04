"""Ticket transcripts: one self-contained HTML file (opens in any browser), styled like StaffCard."""
from __future__ import annotations

import html
import re
from datetime import datetime, timezone
from typing import Any, Iterable

import discord

from .types import TicketType

IMAGE_EXT = (".png", ".jpg", ".jpeg", ".gif", ".webp")
LINK_RE = re.compile(r"(https?://[^\s<]+)")


def _text(value: str) -> str:
    """Escaped message text with clickable links and line breaks."""
    out = html.escape(value or "")
    out = LINK_RE.sub(lambda m: f'<a href="{m.group(1)}" target="_blank" rel="noopener">{m.group(1)}</a>', out)
    return out.replace("\n", "<br>")


def component_text(components: Iterable[Any]) -> list[str]:
    """Text inside Components v2 messages (containers, sections, text displays), plus button labels."""
    out: list[str] = []

    def walk(c: Any) -> None:
        content = getattr(c, "content", None)
        if isinstance(content, str) and content:
            out.append(content)
        label = getattr(c, "label", None)
        if isinstance(label, str) and label and getattr(c, "type", None) == discord.ComponentType.button:
            out.append(f"[{label}]")
        for attr in ("children", "components"):
            for child in getattr(c, attr, None) or []:
                walk(child)
        acc = getattr(c, "accessory", None)
        if acc is not None:
            walk(acc)

    for comp in components or []:
        walk(comp)
    return out


def _when(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%d %b %Y, %H:%M UTC")


CSS = """
:root{color-scheme:dark}*{box-sizing:border-box}
body{margin:0;font:15px/1.5 Inter,-apple-system,Segoe UI,system-ui,sans-serif;color:#f5f3ff;background:#05040f}
.wrap{max-width:900px;margin:0 auto;padding:32px 16px 64px}
header{padding:24px;border-radius:20px;background:linear-gradient(160deg,#2a1d52,#140e2c);border:1px solid rgba(175,155,255,.25)}
header small{color:#a7a2c8;letter-spacing:.08em;text-transform:uppercase;font-size:12px}
header h1{margin:6px 0 12px;font-size:26px}
.meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px 18px;color:#c9c4e8;font-size:14px}
.meta b{color:#fff;font-weight:600}
.answers{margin-top:18px;padding:18px 20px;border-radius:16px;background:rgba(22,16,52,.66);border:1px solid rgba(175,155,255,.13)}
.answers h2{margin:0 0 10px;font-size:16px}.answers dt{font-weight:600;margin-top:10px}.answers dd{margin:2px 0 0;color:#d8d3f3}
.msgs{margin-top:22px}
.m{display:flex;gap:12px;padding:10px 6px;border-radius:12px}.m:hover{background:rgba(255,255,255,.03)}
.m img.av{width:40px;height:40px;border-radius:50%;flex:none;background:#1b1230}
.m .who{font-weight:600}.m .who .bot{font-size:10px;padding:1px 5px;border-radius:4px;background:#6d3df5;margin-left:6px;vertical-align:2px}
.m .t{color:#736d99;font-size:12px;margin-left:8px}
.m .c{color:#e6e1fb;overflow-wrap:anywhere}
.m .card{margin-top:6px;padding:10px 12px;border-left:3px solid #7c4dff;border-radius:8px;background:rgba(124,77,255,.08);color:#d8d3f3}
.m .att img{max-width:360px;max-height:260px;border-radius:10px;margin-top:6px;display:block}
.m .att a.file{display:inline-block;margin-top:6px;padding:6px 10px;border-radius:8px;background:rgba(255,255,255,.06)}
a{color:#c9b8ff}footer{margin-top:28px;color:#736d99;font-size:12px;text-align:center}
"""


async def build_transcript(channel: discord.TextChannel, t: dict[str, Any], tt: TicketType | None, *,
                           closed_by: str = "", reason: str = "") -> tuple[str, bytes]:
    """(filename, html bytes) of the whole ticket channel."""
    rows: list[str] = []
    count = 0
    async for msg in channel.history(limit=5000, oldest_first=True):
        count += 1
        name = html.escape(msg.author.display_name)
        bot = '<span class="bot">BOT</span>' if msg.author.bot else ""
        parts: list[str] = []
        if msg.content:
            parts.append(f'<div class="c">{_text(msg.content)}</div>')
        v2 = component_text(msg.components)
        if v2:
            parts.append(f'<div class="card">{_text(chr(10).join(v2))}</div>')
        for e in msg.embeds:
            bits = [e.title or "", e.description or ""] + [f"{f.name}: {f.value}" for f in e.fields]
            body = "\n".join(b for b in bits if b)
            if body:
                parts.append(f'<div class="card">{_text(body)}</div>')
        for a in msg.attachments:
            fname = html.escape(a.filename)
            if a.filename.lower().endswith(IMAGE_EXT):
                parts.append(f'<div class="att"><a href="{html.escape(a.url)}" target="_blank" rel="noopener">'
                             f'<img src="{html.escape(a.url)}" alt="{fname}"></a></div>')
            else:
                parts.append(f'<div class="att"><a class="file" href="{html.escape(a.url)}" target="_blank" rel="noopener">📎 {fname}</a></div>')
        if not parts:
            continue
        rows.append(f'<div class="m"><img class="av" src="{html.escape(msg.author.display_avatar.url)}" alt="">'
                    f'<div><span class="who">{name}</span>{bot}<span class="t">{_when(msg.created_at)}</span>{"".join(parts)}</div></div>')

    label = f"{tt.emoji} {tt.label}" if tt else t.get("type_key", "ticket")
    m = t.get("member") or {}
    answers = t.get("answers") or {}
    qa = ""
    if tt and tt.questions:
        items = []
        for q in tt.questions:
            a = answers.get(q.id) or {}
            val = "Skipped" if not a or a.get("skipped") else (a.get("text") or "")
            files = "".join(f' <a href="{html.escape(u)}" target="_blank" rel="noopener">[file]</a>' for u in a.get("files") or [])
            items.append(f"<dt>{html.escape(q.text)}</dt><dd>{_text(val)}{files}</dd>")
        qa = f'<section class="answers"><h2>Answers</h2><dl>{"".join(items)}</dl></section>'
    card = t.get("card") or {}
    card_line = (f'<a href="{html.escape(card["url"])}" target="_blank" rel="noopener">{html.escape(card.get("name") or card["url"])}</a>'
                 if card.get("url") else ("unpublished card" if card.get("found") else "none"))
    opened = datetime.fromtimestamp(t.get("created_at") or 0, tz=timezone.utc)
    number = f"#{int(t.get('number') or 0):04d}"
    doc = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ticket {number} · StaffCard Support</title><style>{CSS}</style></head><body><div class="wrap">
<header><small>StaffCard Support · transcript</small><h1>Ticket {number} · {html.escape(label)}</h1><div class="meta">
<span>Opened by <b>{html.escape(m.get('name') or str(t.get('user_id')))}</b> ({t.get('user_id')})</span>
<span>Opened <b>{_when(opened)}</b></span>
<span>Closed by <b>{html.escape(closed_by or '–')}</b></span>
<span>Reason <b>{html.escape(reason or '–')}</b></span>
<span>StaffCard <b>{card_line}</b></span>
<span>Messages <b>{count}</b></span>
</div></header>{qa}<section class="msgs">{''.join(rows) or '<p>No messages.</p>'}</section>
<footer>Exported {_when(datetime.now(timezone.utc))} · attachments link to Discord and may stop loading after a while</footer>
</div></body></html>"""
    return f"ticket-{int(t.get('number') or 0):04d}.html", doc.encode("utf-8")
