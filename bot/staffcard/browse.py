"""'All vouches' and 'All servers': a private, paged view of everything on someone's card.
Opened from the buttons under /card; Previous / Next edit the same private message."""
from __future__ import annotations

import math
import re
from typing import Any

import discord

from .api import api
from .errors import report
from .media import fix_avatars
from .render import experience, role_line, server_logo, voucher_avatar, vouch_block
from .ui import Card, hex_color, link_button, safe, stars

PER_PAGE = {"v": 5, "r": 6}


def _bar(n: int, top: int, width: int = 10) -> str:
    filled = round(n / top * width) if top else 0
    return "▰" * filled + "▱" * (width - filled)


def browse_view(card: dict[str, Any], kind: str, page: int) -> Card:
    did = int(card["discordId"])
    items = (card["vouches"].get("all") or card["vouches"].get("recent") or []) if kind == "v" else card["roles"]
    pages = max(1, math.ceil(len(items) / PER_PAGE[kind]))
    page = max(0, min(page, pages - 1))
    chunk = items[page * PER_PAGE[kind]:(page + 1) * PER_PAGE[kind]]
    name = safe(card["displayName"], 40)
    view = Card(color=hex_color(card["theme"]["via"]), timeout=None)

    if kind == "v":
        v = card["vouches"]
        view.section(f"-# {name}\n## All vouches", thumbnail=card["avatarUrl"])
        if page == 0:
            counts = {k: sum(1 for x in items if round(x["rating"]) == k) for k in range(5, 0, -1)}
            top = max(counts.values()) if counts else 0
            score = f"## {v['rating']:.1f}  {stars(v['rating'])}\n" if v.get("rating") else ""
            imported = f" · {v['imported']} imported" if v.get("imported") else ""
            bars = "\n".join(f"`{k}★` {_bar(n, top)} **{n}**" for k, n in counts.items())
            view.text(f"{score}-# {v['count']} approved{imported}\n{bars}")
        view.divider()
        for x in chunk:
            view.section(vouch_block(x, limit=400), thumbnail=voucher_avatar(x))
        if not chunk:
            view.text("-# No vouches yet.")
    else:
        roles = card["roles"]
        verified = sum(1 for r in roles if r["state"] == "verified")
        current = sum(1 for r in roles if r["start"] and not r["end"])
        exp = experience(card)
        view.section(f"-# {name}\n## Staff history", thumbnail=card["avatarUrl"])
        view.text(f"**{len(roles)}** {'server' if len(roles) == 1 else 'servers'}   ·   **{verified}** verified   ·   "
                  f"**{current}** current" + (f"   ·   **{exp}** experience" if exp else ""))
        view.divider()
        for r in chunk:  # each server next to its logo (or the StaffCard logo)
            view.section(role_line(r, with_summary=True), thumbnail=server_logo(r))
        if not chunk:
            view.text("-# No roles added yet.")

    view.divider()
    view.text(f"-# Page {page + 1} of {pages}")
    view.row(PageButton(kind, did, page - 1, "prev", disabled=page == 0),
             PageButton(kind, did, page + 1, "next", disabled=page >= pages - 1),
             link_button("Open card", card["url"], "🪪"))
    return view


async def _load(interaction: discord.Interaction, discord_id: int) -> dict[str, Any] | None:
    card = await api.card(discord_id=discord_id)
    if card.get("found") and card.get("published"):
        return await fix_avatars(card)
    return None


class BrowseButton(discord.ui.DynamicItem[discord.ui.Button], template=r"sc:all:(?P<kind>[vr]):(?P<id>\d{5,25})"):
    """'All vouches (9)' / 'All servers (5)' under a card. Opens a private paged list. Survives restarts."""

    def __init__(self, kind: str, discord_id: int, count: int | None = None) -> None:
        what = "vouches" if kind == "v" else "servers"
        label = f"All {what}" + (f" ({count})" if count else "")
        super().__init__(discord.ui.Button(label=label, emoji="💬" if kind == "v" else "💼", style=discord.ButtonStyle.secondary,
                                           custom_id=f"sc:all:{kind}:{discord_id}"))
        self.kind, self.discord_id = kind, discord_id

    @classmethod
    async def from_custom_id(cls, interaction: discord.Interaction, item: discord.ui.Button, match: re.Match[str]) -> "BrowseButton":
        return cls(match["kind"], int(match["id"]))

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await interaction.response.defer(ephemeral=True, thinking=True)
            card = await _load(interaction, self.discord_id)
            if card is None:
                from .ui import notice
                await interaction.followup.send(view=notice("warning", "Card not available", "This card isn't published anymore."), ephemeral=True)
                return
            await interaction.followup.send(view=browse_view(card, self.kind, 0), ephemeral=True, allowed_mentions=discord.AllowedMentions.none())
        except Exception as exc:  # noqa: BLE001
            await report(interaction, exc, "BrowseButton")


class PageButton(discord.ui.DynamicItem[discord.ui.Button], template=r"sc:pg:(?P<kind>[vr]):(?P<id>\d{5,25}):(?P<page>-?\d+):(?P<dir>prev|next)"):
    def __init__(self, kind: str, discord_id: int, page: int, direction: str, *, disabled: bool = False) -> None:
        button = discord.ui.Button(label="Previous" if direction == "prev" else "Next", emoji="◀️" if direction == "prev" else "▶️",
                                   style=discord.ButtonStyle.secondary, disabled=disabled,
                                   custom_id=f"sc:pg:{kind}:{discord_id}:{page}:{direction}")
        super().__init__(button)
        self.kind, self.discord_id, self.page = kind, discord_id, page

    @classmethod
    async def from_custom_id(cls, interaction: discord.Interaction, item: discord.ui.Button, match: re.Match[str]) -> "PageButton":
        return cls(match["kind"], int(match["id"]), int(match["page"]), match["dir"])

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await interaction.response.defer()
            card = await _load(interaction, self.discord_id)
            if card is not None:
                await interaction.edit_original_response(view=browse_view(card, self.kind, self.page), allowed_mentions=discord.AllowedMentions.none())
        except Exception as exc:  # noqa: BLE001
            await report(interaction, exc, "PageButton")
