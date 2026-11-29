"""The vouch panel: one message where members pick someone and vouch for them, without leaving Discord."""
from __future__ import annotations

import re

import discord
from discord import app_commands
from discord.ext import commands

from ..errors import report
from ..ui import Card, VIOLET, link_button, notice, respond
from ..config import config
from ..vouching import open_vouch_form


class PanelPicker(discord.ui.DynamicItem[discord.ui.UserSelect], template=r"sc:vpanel"):
    """The user picker on the panel. Survives restarts."""

    def __init__(self) -> None:
        super().__init__(discord.ui.UserSelect(placeholder="Pick who you want to vouch for…", min_values=1, max_values=1, custom_id="sc:vpanel"))

    @classmethod
    async def from_custom_id(cls, interaction: discord.Interaction, item: discord.ui.UserSelect, match: re.Match[str]) -> "PanelPicker":
        return cls()

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await open_vouch_form(interaction, self.item.values[0].id)
            # Clear the picker so the next person starts fresh.
            if interaction.message:
                try:
                    await interaction.message.edit(view=panel_view())
                except discord.HTTPException:
                    pass
        except Exception as exc:  # noqa: BLE001
            await report(interaction, exc, "PanelPicker")


def panel_view() -> Card:
    return (Card(color=VIOLET, timeout=None)
            .text("## Leave a vouch\nWorked with someone? Pick them below, choose a rating and write what they did.\n"
                  "-# Every vouch is reviewed by StaffCard's team and then appears on their public card.")
            .divider()
            .row(PanelPicker())
            .row(link_button("How vouching works", f"{config.site}/verification/#vouches", "📘")))


class VouchPanel(commands.Cog):
    def __init__(self, bot: commands.Bot) -> None:
        self.bot = bot

    @app_commands.command(name="vouch-panel", description="Post the vouch panel in a channel.")
    @app_commands.describe(channel="Where to post it (default: here)")
    @app_commands.default_permissions(manage_guild=True)
    @app_commands.checks.has_permissions(manage_guild=True)
    @app_commands.guild_only()
    async def vouch_panel(self, interaction: discord.Interaction, channel: discord.TextChannel | None = None) -> None:
        target = channel or interaction.channel
        await target.send(view=panel_view())  # type: ignore[union-attr]
        await respond(interaction, notice("success", "Vouch panel posted", f"It's live in {target.mention}."), ephemeral=True)  # type: ignore[union-attr]

    @app_commands.command(name="vouch", description="Vouch for someone you've worked with.")
    @app_commands.describe(user="Who you want to vouch for")
    @app_commands.checks.cooldown(1, 10)
    async def vouch(self, interaction: discord.Interaction, user: discord.User) -> None:
        await open_vouch_form(interaction, user.id)


async def setup(bot: commands.Bot) -> None:
    await bot.add_cog(VouchPanel(bot))
