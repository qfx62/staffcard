"""/setup: the partner server kit. One private panel to pick channels and roles, and post the panels."""
from __future__ import annotations

import discord
from discord import app_commands
from discord.ext import commands

from ..config import config
from ..db import db
from ..ui import VIOLET, Card, notice, respond
from .claim import post_claim
from .vouch_panel import panel_view

CHANNELS = [
    ("log_channel", "Activity log", "New cards, verified roles and vouches"),
    ("spotlight_channel", "Weekly spotlight", "Posted every Monday"),
    ("applications_channel", "Applications", "Where 'Apply with StaffCard' sends cards (else the poster's DMs)"),
]
STAFF_ONLY = ("review_channel", "Review queue", "Roles and vouches to verify (StaffCard staff server only)")
ROLES = [
    ("member_role", "Card holder role", "Given to everyone with a published card"),
    ("verified_role", "Verified staff role", "Given to anyone with at least one verified role"),
]
STAFF_PING = ("reviewer_role", "Reviewer ping", "Pinged in the review queue when a new role or vouch needs review (staff server only)")


def mention(kind: str, value: int | None) -> str:
    if not value:
        return "*not set*"
    return f"<#{value}>" if kind == "channel" else f"<@&{value}>"


class SetupPanel(Card):
    def __init__(self, guild: discord.Guild, owner_id: int) -> None:
        super().__init__(color=VIOLET, timeout=900, owner_id=owner_id)
        self.guild = guild
        s = db.settings(guild.id)
        channels = CHANNELS + ([STAFF_ONLY] if guild.id == config.staff_guild_id else [])
        self.header("StaffCard setup", "Pick where things go. Everything is optional; clear a field to turn it off.")
        self.divider()
        for key, label, hint in channels:
            self.text(f"**{label}** · {mention('channel', s.get(key))}\n-# {hint}")
            self.row(self.channel_picker(key, label))
        self.divider()
        roles = ROLES + ([STAFF_PING] if guild.id == config.staff_guild_id else [])
        for key, label, hint in roles:
            self.text(f"**{label}** · {mention('role', s.get(key))}\n-# {hint}")
            self.row(self.role_picker(key, label, assign=key != "reviewer_role"))
        self.divider()
        self.text("**Post a panel in this channel**")
        post_vouch = discord.ui.Button(label="Vouch panel", emoji="✍️", style=discord.ButtonStyle.secondary)
        post_vouch.callback = self.post_vouch  # type: ignore[method-assign]
        post_claim_btn = discord.ui.Button(label="Claim your card", emoji="✨", style=discord.ButtonStyle.secondary)
        post_claim_btn.callback = self.post_claim  # type: ignore[method-assign]
        self.row(post_vouch, post_claim_btn)

    def channel_picker(self, key: str, label: str) -> discord.ui.ChannelSelect:
        select = discord.ui.ChannelSelect(placeholder=f"{label} channel", channel_types=[discord.ChannelType.text, discord.ChannelType.news],
                                          min_values=0, max_values=1)

        async def chosen(interaction: discord.Interaction) -> None:
            await self.save(interaction, key, select.values[0].id if select.values else None)
        select.callback = chosen  # type: ignore[method-assign]
        return select

    def role_picker(self, key: str, label: str, *, assign: bool = True) -> discord.ui.RoleSelect:
        select = discord.ui.RoleSelect(placeholder=label, min_values=0, max_values=1)

        async def chosen(interaction: discord.Interaction) -> None:
            role = select.values[0] if select.values else None
            if role is not None and assign:  # roles the bot gives out must sit below its own role
                me = self.guild.me
                if role.managed or role.is_default() or role >= me.top_role:
                    await interaction.response.send_message(view=notice("error", "I can't give that role",
                        f"Move my role above {role.mention} in Server Settings → Roles, or pick another role."), ephemeral=True)
                    return
            await self.save(interaction, key, role.id if role else None)
        select.callback = chosen  # type: ignore[method-assign]
        return select

    async def save(self, interaction: discord.Interaction, key: str, value: int | None) -> None:
        db.set_setting(self.guild.id, key, value)
        await interaction.response.edit_message(view=SetupPanel(self.guild, self.owner_id or interaction.user.id))

    async def post_vouch(self, interaction: discord.Interaction) -> None:
        await interaction.channel.send(view=panel_view())  # type: ignore[union-attr]
        await interaction.response.send_message(view=notice("success", "Vouch panel posted"), ephemeral=True)

    async def post_claim(self, interaction: discord.Interaction) -> None:
        await post_claim(interaction.channel)  # type: ignore[arg-type]
        await interaction.response.send_message(view=notice("success", "Claim post sent"), ephemeral=True)


class Setup(commands.Cog):
    def __init__(self, bot: commands.Bot) -> None:
        self.bot = bot

    @app_commands.command(name="setup", description="Set up StaffCard in this server: channels, roles and panels.")
    @app_commands.default_permissions(manage_guild=True)
    @app_commands.checks.has_permissions(manage_guild=True)
    @app_commands.guild_only()
    async def setup_cmd(self, interaction: discord.Interaction) -> None:
        await respond(interaction, SetupPanel(interaction.guild, interaction.user.id), ephemeral=True)  # type: ignore[arg-type]


async def setup(bot: commands.Bot) -> None:
    await bot.add_cog(Setup(bot))
