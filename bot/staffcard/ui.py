"""Components v2 design kit, matching the StaffCard website: dark surfaces, violet accents, one container per message."""
from __future__ import annotations

from typing import Any, Iterable, Sequence

import discord

# ── Palette (same tokens as the website) ─────────────────────────────────
VIOLET = 0x7C4DFF   # brand accent (Nebula theme)
SUCCESS = 0x5EE0A6  # "Verified" green
DANGER = 0xFF8A9A
WARNING = 0xFFD27A
MUTED = 0x736D99

FOOTER = "-# StaffCard · Your staff history, proven"
NO_MENTIONS = discord.AllowedMentions.none()

KINDS: dict[str, tuple[str, int]] = {
    "success": ("✓", SUCCESS),
    "error": ("✕", DANGER),
    "warning": ("!", WARNING),
    "info": ("●", VIOLET),
}


class UserFacingError(Exception):
    """An expected problem with a friendly message (shown as an error card)."""

    def __init__(self, message: str, title: str = "Can't do that") -> None:
        super().__init__(message)
        self.title = title


def hex_color(value: str | None, fallback: int = VIOLET) -> int:
    try:
        return int(str(value).lstrip("#"), 16)
    except (TypeError, ValueError):
        return fallback


def stars(value: float | int | None) -> str:
    n = max(0, min(5, round(value or 0)))
    return "★" * n + "☆" * (5 - n)


def clip(text: Any, limit: int) -> str:
    value = str(text or "")
    return value if len(value) <= limit else value[: max(0, limit - 1)].rstrip() + "…"


def safe(text: Any, limit: int = 200) -> str:
    """User text made inert: no mentions, no markdown tricks."""
    return discord.utils.escape_markdown(discord.utils.escape_mentions(clip(text, limit)))


def quote(text: str, limit: int = 300) -> str:
    body = safe(text, limit).strip() or "…"
    return "\n".join(f"> {line}" if line.strip() else ">" for line in body.splitlines())


def link_button(label: str, url: str, emoji: str | None = None) -> discord.ui.Button:
    return discord.ui.Button(label=label, url=url, emoji=emoji, style=discord.ButtonStyle.link)


class Card(discord.ui.LayoutView):
    """One accent-coloured container with a fluent builder: Card(color=...).header(...).text(...).row(...)."""

    def __init__(self, *, color: int = VIOLET, timeout: float | None = 180, owner_id: int | None = None,
                 footer: str | None = FOOTER) -> None:
        super().__init__(timeout=timeout)
        self.owner_id = owner_id
        self._footer = footer
        self._footer_added = False
        self.container = discord.ui.Container(accent_colour=discord.Colour(color))
        self.add_item(self.container)

    def header(self, title: str, subtitle: str | None = None, *, thumbnail: str | None = None) -> "Card":
        text = f"## {title}" + (f"\n{subtitle}" if subtitle else "")
        if thumbnail:
            self.container.add_item(discord.ui.Section(discord.ui.TextDisplay(text), accessory=discord.ui.Thumbnail(thumbnail)))
        else:
            self.container.add_item(discord.ui.TextDisplay(text))
        return self

    def text(self, content: str) -> "Card":
        if content:
            self.container.add_item(discord.ui.TextDisplay(content[:4000]))
        return self

    def section(self, content: str, *, thumbnail: str | None = None, button: discord.ui.Item | None = None) -> "Card":
        accessory = button or (discord.ui.Thumbnail(thumbnail) if thumbnail else None)
        if accessory is None:
            return self.text(content)
        self.container.add_item(discord.ui.Section(discord.ui.TextDisplay(content[:4000]), accessory=accessory))
        return self

    def divider(self, *, visible: bool = True, large: bool = False) -> "Card":
        spacing = discord.SeparatorSpacing.large if large else discord.SeparatorSpacing.small
        self.container.add_item(discord.ui.Separator(visible=visible, spacing=spacing))
        return self

    def banner(self, filename: str) -> "Card":
        """An image attached to the same message (send the matching file from `asset()`)."""
        self.container.add_item(discord.ui.MediaGallery(discord.MediaGalleryItem(f"attachment://{filename}")))
        return self

    def gallery(self, urls: Iterable[str]) -> "Card":
        items = [discord.MediaGalleryItem(u) for u in list(urls)[:10]]
        if items:
            self.container.add_item(discord.ui.MediaGallery(*items))
        return self

    def row(self, *items: discord.ui.Item | None) -> "Card":
        kept = tuple(i for i in items if i is not None)
        if kept:
            self.container.add_item(discord.ui.ActionRow(*kept))
        return self

    def to_components(self):  # type: ignore[override]
        if self._footer and not self._footer_added:
            self._footer_added = True
            self.container.add_item(discord.ui.TextDisplay(self._footer))
        return super().to_components()

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        if self.owner_id is not None and interaction.user.id != self.owner_id:
            await interaction.response.send_message(view=notice("error", "Not your menu", "Only the person who opened this can use it."), ephemeral=True)
            return False
        return True

    async def on_error(self, interaction: discord.Interaction, error: Exception, item: discord.ui.Item) -> None:  # type: ignore[override]
        from .errors import report
        await report(interaction, error, type(self).__name__)


def notice(kind: str, title: str, body: str | None = None, *, timeout: float | None = None) -> Card:
    icon, color = KINDS.get(kind, KINDS["info"])
    return Card(color=color, timeout=timeout).text(f"### {icon}  {title}" + (f"\n{body}" if body else ""))


def asset(name: str) -> discord.File:
    from .config import config
    return discord.File(config.assets / name, filename=name)


async def respond(target: discord.Interaction, view: discord.ui.LayoutView, *, ephemeral: bool = False,
                  files: Sequence[discord.File] = (), mentions: discord.AllowedMentions = NO_MENTIONS) -> discord.Message | None:
    """Reply to an interaction whether or not it was already answered."""
    if target.response.is_done():
        return await target.followup.send(view=view, ephemeral=ephemeral, files=list(files), allowed_mentions=mentions, wait=True)
    await target.response.send_message(view=view, ephemeral=ephemeral, files=list(files), allowed_mentions=mentions)
    return await target.original_response()
