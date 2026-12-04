"""Buttons and menus. All are DynamicItems, so they keep working after the bot restarts."""
from __future__ import annotations

import re
from typing import Any

import discord

from .errors import report
from .types import TicketType, all_types

PRIORITY_OPTIONS = [("low", "🟢", "Low"), ("normal", "🟡", "Normal"), ("high", "🟠", "High"), ("urgent", "🔴", "Urgent")]


def _values(interaction: discord.Interaction) -> list[str]:
    return list((interaction.data or {}).get("values") or [])  # type: ignore[union-attr]


class _Base:
    """Shared callback wrapper: errors become a friendly card."""

    async def run(self, interaction: discord.Interaction) -> None:  # pragma: no cover - overridden
        raise NotImplementedError

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.run(interaction)
        except Exception as exc:  # noqa: BLE001
            await report(interaction, exc, type(self).__name__)


# ── panel ────────────────────────────────────────────────────────────────
class OpenSelect(_Base, discord.ui.DynamicItem[discord.ui.Select], template=r"tk:open:(?P<guild>\d+)"):
    def __init__(self, guild_id: int, types: list[TicketType] | None = None) -> None:
        options = [discord.SelectOption(label=t.label, value=t.key, emoji=t.emoji, description=t.description[:100] or None)
                   for t in (types or [])][:25] or [discord.SelectOption(label="Open a ticket", value="_")]
        super().__init__(discord.ui.Select(custom_id=f"tk:open:{guild_id}", placeholder="What do you need help with?",
                                           options=options, min_values=1, max_values=1))

    @classmethod
    async def from_custom_id(cls, interaction: discord.Interaction, item: discord.ui.Select, match: re.Match[str]) -> "OpenSelect":
        return cls(int(match["guild"]))

    async def run(self, interaction: discord.Interaction) -> None:
        from . import core
        values = _values(interaction)
        try:
            if values and values[0] != "_":
                await core.open_ticket(interaction, values[0])
            elif not interaction.response.is_done():
                await interaction.response.defer()
        finally:
            await reset_panel(interaction)


async def reset_panel(interaction: discord.Interaction) -> None:
    """Redraw the panel so the menu is empty again (otherwise the same option can't be picked twice)."""
    from . import render
    from .db import db
    msg, guild = interaction.message, interaction.guild
    if msg is None or guild is None:
        return
    configured = db.type_settings(guild.id)
    types = [t for t in all_types().values() if (configured.get(t.key) or {}).get("category_id")]
    if not types:
        return
    saved = db.panel(msg.id)
    try:
        await msg.edit(view=render.panel_view(guild.id, types, title=saved["title"], text=saved["body"]))
    except discord.HTTPException:
        pass


# ── questions ────────────────────────────────────────────────────────────
class SkipButton(_Base, discord.ui.DynamicItem[discord.ui.Button], template=r"tk:skip:(?P<id>\d+)"):
    def __init__(self, ticket_id: int) -> None:
        super().__init__(discord.ui.Button(label="Skip", emoji="⏭️", style=discord.ButtonStyle.secondary, custom_id=f"tk:skip:{ticket_id}"))
        self.ticket_id = ticket_id

    @classmethod
    async def from_custom_id(cls, interaction, item, match):  # type: ignore[override]
        return cls(int(match["id"]))

    async def run(self, interaction: discord.Interaction) -> None:
        from . import core
        await core.skip_question(interaction, self.ticket_id)


class CancelButton(_Base, discord.ui.DynamicItem[discord.ui.Button], template=r"tk:cancel:(?P<id>\d+)"):
    def __init__(self, ticket_id: int) -> None:
        super().__init__(discord.ui.Button(label="Cancel ticket", emoji="✖️", style=discord.ButtonStyle.secondary, custom_id=f"tk:cancel:{ticket_id}"))
        self.ticket_id = ticket_id

    @classmethod
    async def from_custom_id(cls, interaction, item, match):  # type: ignore[override]
        return cls(int(match["id"]))

    async def run(self, interaction: discord.Interaction) -> None:
        from . import core
        await core.cancel_ticket(interaction, self.ticket_id)


# ── summary (staff controls) ─────────────────────────────────────────────
class ClaimButton(_Base, discord.ui.DynamicItem[discord.ui.Button], template=r"tk:claim:(?P<id>\d+)"):
    def __init__(self, ticket_id: int, claimed: bool = False) -> None:
        super().__init__(discord.ui.Button(label="Unclaim" if claimed else "Claim", emoji="🙋",
                                           style=discord.ButtonStyle.secondary if claimed else discord.ButtonStyle.success,
                                           custom_id=f"tk:claim:{ticket_id}"))
        self.ticket_id = ticket_id

    @classmethod
    async def from_custom_id(cls, interaction, item, match):  # type: ignore[override]
        return cls(int(match["id"]))

    async def run(self, interaction: discord.Interaction) -> None:
        from . import core
        await core.claim(interaction, self.ticket_id)


class EditButton(_Base, discord.ui.DynamicItem[discord.ui.Button], template=r"tk:edit:(?P<id>\d+)"):
    def __init__(self, ticket_id: int) -> None:
        super().__init__(discord.ui.Button(label="Edit answers", emoji="✏️", style=discord.ButtonStyle.secondary, custom_id=f"tk:edit:{ticket_id}"))
        self.ticket_id = ticket_id

    @classmethod
    async def from_custom_id(cls, interaction, item, match):  # type: ignore[override]
        return cls(int(match["id"]))

    async def run(self, interaction: discord.Interaction) -> None:
        from . import core
        await core.open_edit(interaction, self.ticket_id)


class CloseButton(_Base, discord.ui.DynamicItem[discord.ui.Button], template=r"tk:close:(?P<id>\d+)"):
    def __init__(self, ticket_id: int) -> None:
        super().__init__(discord.ui.Button(label="Close", emoji="🔒", style=discord.ButtonStyle.danger, custom_id=f"tk:close:{ticket_id}"))
        self.ticket_id = ticket_id

    @classmethod
    async def from_custom_id(cls, interaction, item, match):  # type: ignore[override]
        return cls(int(match["id"]))

    async def run(self, interaction: discord.Interaction) -> None:
        from . import core
        await core.ask_close(interaction, self.ticket_id)


class PrioritySelect(_Base, discord.ui.DynamicItem[discord.ui.Select], template=r"tk:prio:(?P<id>\d+)"):
    def __init__(self, ticket_id: int, current: str = "normal") -> None:
        options = [discord.SelectOption(label=f"{label} priority", value=key, emoji=emoji, default=key == current)
                   for key, emoji, label in PRIORITY_OPTIONS]
        super().__init__(discord.ui.Select(custom_id=f"tk:prio:{ticket_id}", options=options, placeholder="Priority"))
        self.ticket_id = ticket_id

    @classmethod
    async def from_custom_id(cls, interaction, item, match):  # type: ignore[override]
        return cls(int(match["id"]))

    async def run(self, interaction: discord.Interaction) -> None:
        from . import core
        values = _values(interaction)
        if values:
            await core.set_priority(interaction, self.ticket_id, values[0])


class MoveSelect(_Base, discord.ui.DynamicItem[discord.ui.Select], template=r"tk:move:(?P<id>\d+)"):
    def __init__(self, ticket_id: int, types: list[TicketType] | None = None) -> None:
        options = [discord.SelectOption(label=f"Move to {t.label}", value=t.key, emoji=t.emoji) for t in (types or [])][:25] \
            or [discord.SelectOption(label="Move", value="_")]
        super().__init__(discord.ui.Select(custom_id=f"tk:move:{ticket_id}", options=options, placeholder="Move to another ticket type…"))
        self.ticket_id = ticket_id

    @classmethod
    async def from_custom_id(cls, interaction, item, match):  # type: ignore[override]
        return cls(int(match["id"]))

    async def run(self, interaction: discord.Interaction) -> None:
        from . import core
        values = _values(interaction)
        if values and values[0] in all_types():
            await core.transfer(interaction, self.ticket_id, values[0])


# ── closed ticket ────────────────────────────────────────────────────────
class ReopenButton(_Base, discord.ui.DynamicItem[discord.ui.Button], template=r"tk:reopen:(?P<id>\d+)"):
    def __init__(self, ticket_id: int) -> None:
        super().__init__(discord.ui.Button(label="Reopen", emoji="🔓", style=discord.ButtonStyle.secondary, custom_id=f"tk:reopen:{ticket_id}"))
        self.ticket_id = ticket_id

    @classmethod
    async def from_custom_id(cls, interaction, item, match):  # type: ignore[override]
        return cls(int(match["id"]))

    async def run(self, interaction: discord.Interaction) -> None:
        from . import core
        await core.reopen(interaction, self.ticket_id)


class DeleteButton(_Base, discord.ui.DynamicItem[discord.ui.Button], template=r"tk:delete:(?P<id>\d+)"):
    def __init__(self, ticket_id: int) -> None:
        super().__init__(discord.ui.Button(label="Delete", emoji="🗑️", style=discord.ButtonStyle.danger, custom_id=f"tk:delete:{ticket_id}"))
        self.ticket_id = ticket_id

    @classmethod
    async def from_custom_id(cls, interaction, item, match):  # type: ignore[override]
        return cls(int(match["id"]))

    async def run(self, interaction: discord.Interaction) -> None:
        from . import core
        await core.delete_button(interaction, self.ticket_id)


# ── rating (in DMs) ──────────────────────────────────────────────────────
class RateButton(_Base, discord.ui.DynamicItem[discord.ui.Button], template=r"tk:rate:(?P<id>\d+):(?P<n>[1-5])"):
    def __init__(self, ticket_id: int, stars_: int) -> None:
        super().__init__(discord.ui.Button(label=str(stars_), emoji="⭐", style=discord.ButtonStyle.secondary, custom_id=f"tk:rate:{ticket_id}:{stars_}"))
        self.ticket_id = ticket_id
        self.stars = stars_

    @classmethod
    async def from_custom_id(cls, interaction, item, match):  # type: ignore[override]
        return cls(int(match["id"]), int(match["n"]))

    async def run(self, interaction: discord.Interaction) -> None:
        from . import core
        await core.rate(interaction, self.ticket_id, self.stars)


ALL_ITEMS: tuple[Any, ...] = (OpenSelect, SkipButton, CancelButton, ClaimButton, EditButton, CloseButton, PrioritySelect, MoveSelect,
                              ReopenButton, DeleteButton, RateButton)
