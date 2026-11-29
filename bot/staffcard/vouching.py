"""Leaving a vouch from Discord: the button on cards and the form. Same rules as the website (enforced by the API)."""
from __future__ import annotations

import re

import discord

from .api import api
from .errors import report
from .ui import notice, safe

STAR_OPTIONS = [
    discord.SelectOption(label="★★★★★  Excellent", value="5"),
    discord.SelectOption(label="★★★★☆  Great", value="4"),
    discord.SelectOption(label="★★★☆☆  Good", value="3"),
    discord.SelectOption(label="★★☆☆☆  Mixed", value="2"),
    discord.SelectOption(label="★☆☆☆☆  Poor", value="1"),
]


class VouchModal(discord.ui.Modal):
    def __init__(self, target_id: int, target_name: str) -> None:
        super().__init__(title=f"Vouch for {target_name}"[:45], timeout=600)
        self.target_id = target_id
        self.target_name = target_name
        self.rating = discord.ui.Select(placeholder="Pick a rating", options=STAR_OPTIONS, min_values=1, max_values=1)
        self.message = discord.ui.TextInput(style=discord.TextStyle.paragraph, min_length=20, max_length=500,
                                            placeholder="What did they do, and how was it working with them?")
        self.add_item(discord.ui.Label(text="Rating", component=self.rating))
        self.add_item(discord.ui.Label(text="Your vouch", description="Reviewed by StaffCard's team before it appears.", component=self.message))

    async def on_submit(self, interaction: discord.Interaction) -> None:
        await interaction.response.defer(ephemeral=True, thinking=True)
        await api.vouch(target_id=self.target_id, author_id=interaction.user.id, author_name=interaction.user.display_name,
                        author_username=interaction.user.name, author_avatar=interaction.user.display_avatar.with_size(128).url,
                        rating=int(self.rating.values[0]), text=str(self.message.value))
        await interaction.followup.send(view=notice("success", "Vouch sent for review",
            f"Thanks! Your vouch for **{safe(self.target_name, 60)}** appears on their card once StaffCard's team approves it."), ephemeral=True)

    async def on_error(self, interaction: discord.Interaction, error: Exception) -> None:  # type: ignore[override]
        await report(interaction, error, "VouchModal")


async def open_vouch_form(interaction: discord.Interaction, target_id: int) -> None:
    """Checks the target has a published card (and isn't you), then opens the form."""
    if target_id == interaction.user.id:
        await interaction.response.send_message(view=notice("error", "That's you", "You can't vouch for yourself."), ephemeral=True)
        return
    card = await api.card(discord_id=target_id)
    if not card.get("found") or not card.get("published"):
        await interaction.response.send_message(view=notice("warning", "No StaffCard yet",
            "They don't have a published StaffCard, so there's nothing to vouch on yet."), ephemeral=True)
        return
    await interaction.response.send_modal(VouchModal(target_id, card["displayName"]))


class VouchButton(discord.ui.DynamicItem[discord.ui.Button], template=r"sc:vouch:(?P<id>\d{5,25})"):
    """'Leave a vouch' under any card. Survives restarts."""

    def __init__(self, target_id: int) -> None:
        super().__init__(discord.ui.Button(label="Leave a vouch", emoji="✍️", style=discord.ButtonStyle.secondary, custom_id=f"sc:vouch:{target_id}"))
        self.target_id = target_id

    @classmethod
    async def from_custom_id(cls, interaction: discord.Interaction, item: discord.ui.Button, match: re.Match[str]) -> "VouchButton":
        return cls(int(match["id"]))

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await open_vouch_form(interaction, self.target_id)
        except Exception as exc:  # noqa: BLE001
            await report(interaction, exc, "VouchButton")
