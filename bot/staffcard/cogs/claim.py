"""The "claim your card" post: a banner, what StaffCard is, a sign-up link and a "Find my card" button."""
from __future__ import annotations

import re

import discord
from discord import app_commands
from discord.ext import commands

from ..api import api
from ..media import decorated_avatar, fix_avatars
from ..config import config
from ..errors import report
from ..render import card_view, missing_view
from ..ui import VIOLET, Card, asset, link_button, notice, respond


class FindCardButton(discord.ui.DynamicItem[discord.ui.Button], template=r"sc:find"):
    """Shows the clicker their own card (privately). Survives restarts."""

    def __init__(self) -> None:
        super().__init__(discord.ui.Button(label="Find my card", emoji="🔎", style=discord.ButtonStyle.secondary, custom_id="sc:find"))

    @classmethod
    async def from_custom_id(cls, interaction: discord.Interaction, item: discord.ui.Button, match: re.Match[str]) -> "FindCardButton":
        return cls()

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await interaction.response.defer(ephemeral=True, thinking=True)
            card = await api.card(discord_id=interaction.user.id)
            pic = None
            if card.get("found") and card.get("published"):
                await fix_avatars(card)
                pic = await decorated_avatar(card)
                view = card_view(card, vouch_button=False)
                view.text("-# Your card. Share the link anywhere you apply.")
            else:
                view = missing_view(is_self=True, draft=bool(card.get("found")))
            await respond(interaction, view, ephemeral=True, files=[pic] if pic else [])
        except Exception as exc:  # noqa: BLE001
            await report(interaction, exc, "FindCardButton")


BANNER = "claim.png"


def claim_view() -> Card:
    return (Card(color=VIOLET, timeout=None)
            .banner(BANNER)
            .text("## Claim your StaffCard\n"
                  "Your staff history in one link: the servers you've moderated, managed or built, "
                  "**verified** by StaffCard, plus vouches from the people you worked with.")
            .divider(visible=False)
            .text("**1.** Sign in with Discord\n**2.** Add the roles you've held\n**3.** Publish and share `staffcard/u/you`\n"
                  "-# Members from RYCP already have their vouches waiting.")
            .divider()
            .row(link_button("Claim my card", config.signup_url, "✨"), FindCardButton()))


async def post_claim(channel: discord.abc.Messageable) -> discord.Message:
    return await channel.send(view=claim_view(), files=[asset(BANNER)])


class Claim(commands.Cog):
    def __init__(self, bot: commands.Bot) -> None:
        self.bot = bot

    @app_commands.command(name="claim-post", description="Post the 'Claim your StaffCard' message in a channel.")
    @app_commands.describe(channel="Where to post it (default: here)")
    @app_commands.default_permissions(manage_guild=True)
    @app_commands.checks.has_permissions(manage_guild=True)
    @app_commands.guild_only()
    async def claim_post(self, interaction: discord.Interaction, channel: discord.TextChannel | None = None) -> None:
        target = channel or interaction.channel
        await post_claim(target)  # type: ignore[arg-type]
        await respond(interaction, notice("success", "Claim post sent", f"It's live in {target.mention}."), ephemeral=True)  # type: ignore[union-attr]


async def setup(bot: commands.Bot) -> None:
    await bot.add_cog(Claim(bot))
