"""/help: what the bot does, with live StaffCard totals."""
from __future__ import annotations

import discord
from discord import app_commands
from discord.ext import commands

from ..api import ApiError, api
from ..config import config
from ..ui import VIOLET, Card, link_button, respond

EVERYONE = ("`/card` show a StaffCard · `/check` private recruiter check\n"
            "`/vouch` vouch for someone · `/notifications` DMs on or off\n"
            "-# Right-click a member → Apps → **View StaffCard**")
ADMINS = ("`/setup` channels, roles and panels · `/hiring` post a position\n"
          "`/vouch-panel` · `/claim-post` · `/spotlight` · `/sync-roles`")


class Help(commands.Cog):
    def __init__(self, bot: commands.Bot) -> None:
        self.bot = bot

    @app_commands.command(name="help", description="What the StaffCard bot can do.")
    async def help(self, interaction: discord.Interaction) -> None:
        await interaction.response.defer(ephemeral=True, thinking=True)
        try:
            s = await api.stats()
            totals = f"-# **{s['cards']}** cards · **{s['verifiedRoles']}** verified roles · **{s['vouches']}** vouches"
        except ApiError:
            totals = ""
        view = Card(color=VIOLET)
        view.section("## StaffCard\nYour staff history, proven. Verified roles and real vouches in one link.\n" + totals,
                     thumbnail=self.bot.user.display_avatar.url if self.bot.user else None)
        view.divider()
        view.text("### For everyone\n" + EVERYONE)
        view.text("### For server admins\n" + ADMINS)
        view.divider()
        view.row(link_button("Create your card", config.signup_url, "✨"), link_button("How verification works", f"{config.site}/verification/", "📘"))
        await respond(interaction, view, ephemeral=True)


async def setup(bot: commands.Bot) -> None:
    await bot.add_cog(Help(bot))
