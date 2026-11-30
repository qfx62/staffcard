"""Hiring posts with "Apply with StaffCard": applicants send their card in one click, the poster gets it privately."""
from __future__ import annotations

import logging
import re
from typing import Any

import discord
from discord import app_commands
from discord.ext import commands

from ..api import api
from ..media import decorated_avatar, fix_avatars
from ..config import config
from ..db import db
from ..errors import report
from ..render import card_view
from ..ui import MUTED, SUCCESS, Card, asset, link_button, notice, respond, safe

log = logging.getLogger("staffcard.hiring")
BANNER = "hiring.png"


def job_view(job: dict[str, Any]) -> Card:
    open_ = job.get("status") == "open"
    n = int(job.get("applicants") or 0)
    view = Card(color=SUCCESS if open_ else MUTED, timeout=None)
    if open_:
        view.banner(BANNER)
    status = "NOW HIRING" if open_ else "POSITION CLOSED"
    view.text(f"-# 📋 {status} · {safe(job.get('serverName'), 60)}\n## {safe(job['title'], 80)}")
    if job.get("description"):
        view.text(safe(job["description"], 1500))
    if job.get("requirements"):
        view.text("**What we're looking for**\n" + safe(job["requirements"], 800))
    view.divider()
    applicants = f"{n} {'applicant' if n == 1 else 'applicants'}"
    if open_:
        view.text(f"-# {applicants} · Apply with your StaffCard: the poster sees your verified roles and vouches.")
        view.row(ApplyButton(job["id"]), link_button("Get a StaffCard", config.signup_url, "✨"), CloseJobButton(job["id"]))
    else:
        view.text(f"-# Closed · {applicants}")
    return view


def job_files(job: dict[str, Any]) -> list[discord.File]:
    return [asset(BANNER)] if job.get("status") == "open" else []


async def refresh_post(bot: discord.Client, job: dict[str, Any], message: discord.Message | None = None) -> None:
    """Re-render the hiring post (new applicant count or closed)."""
    try:
        if message is None:
            saved = db.job(job["id"])
            channel = bot.get_channel(saved["channel_id"]) if saved else None
            if not isinstance(channel, discord.TextChannel):
                return
            message = await channel.fetch_message(saved["message_id"])  # type: ignore[index]
        kwargs: dict[str, Any] = {"view": job_view(job), "allowed_mentions": discord.AllowedMentions.none()}
        if job.get("status") != "open":
            kwargs["attachments"] = []
        await message.edit(**kwargs)
    except discord.HTTPException as exc:
        log.info("could not update job post %s: %s", job.get("id"), exc)


class ApplyButton(discord.ui.DynamicItem[discord.ui.Button], template=r"sc:apply:(?P<id>j[a-z0-9]{4,30})"):
    def __init__(self, job_id: str) -> None:
        super().__init__(discord.ui.Button(label="Apply with StaffCard", emoji="🪪", style=discord.ButtonStyle.success, custom_id=f"sc:apply:{job_id}"))
        self.job_id = job_id

    @classmethod
    async def from_custom_id(cls, interaction: discord.Interaction, item: discord.ui.Button, match: re.Match[str]) -> "ApplyButton":
        return cls(match["id"])

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await interaction.response.defer(ephemeral=True, thinking=True)
            res = await api.apply(job_id=self.job_id, applicant_id=interaction.user.id)
            if res.get("needsCard"):
                await respond(interaction, Card(color=MUTED).text(
                    "### You need a published StaffCard to apply\nIt takes a few minutes: sign in with Discord, add your roles and publish. "
                    "Then come back and press **Apply** again.").row(link_button("Create your card", config.signup_url, "✨")), ephemeral=True)
                return
            job, card = res["job"], res["card"]
            await self.deliver(interaction, job, card)
            await refresh_post(interaction.client, job, interaction.message)
            await respond(interaction, notice("success", "Application sent",
                f"Your StaffCard went to **{safe(job.get('serverName'), 60)}** for **{safe(job['title'], 60)}**. They'll contact you on Discord."), ephemeral=True)
        except Exception as exc:  # noqa: BLE001
            await report(interaction, exc, "ApplyButton")

    async def deliver(self, interaction: discord.Interaction, job: dict, card: dict) -> None:
        """Applications channel if set, otherwise a DM to whoever posted the position."""
        await fix_avatars(card)
        pic = await decorated_avatar(card)
        view = card_view(card, vouch_button=False, compact=True, timeout=None)
        view.text(f"-# 📥 Application for **{safe(job['title'], 60)}** from {interaction.user.mention}")
        settings = db.settings(int(job["guildId"]))
        channel = interaction.client.get_channel(settings["applications_channel"]) if settings.get("applications_channel") else None
        try:
            if isinstance(channel, discord.TextChannel):
                await channel.send(view=view, files=[pic] if pic else [], allowed_mentions=discord.AllowedMentions.none())
                return
            owner = interaction.client.get_user(int(job["ownerId"])) or await interaction.client.fetch_user(int(job["ownerId"]))
            await owner.send(view=view, files=[pic] if pic else [])
        except discord.HTTPException as exc:
            log.info("application for %s could not be delivered: %s", job["id"], exc)


class CloseJobButton(discord.ui.DynamicItem[discord.ui.Button], template=r"sc:close:(?P<id>j[a-z0-9]{4,30})"):
    def __init__(self, job_id: str) -> None:
        super().__init__(discord.ui.Button(label="Close", style=discord.ButtonStyle.secondary, custom_id=f"sc:close:{job_id}"))
        self.job_id = job_id

    @classmethod
    async def from_custom_id(cls, interaction: discord.Interaction, item: discord.ui.Button, match: re.Match[str]) -> "CloseJobButton":
        return cls(match["id"])

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await interaction.response.defer(ephemeral=True, thinking=True)
            job = await api.close_job(job_id=self.job_id, by_id=interaction.user.id)
            await refresh_post(interaction.client, job, interaction.message)
            await respond(interaction, notice("success", "Position closed", "Nobody can apply anymore."), ephemeral=True)
        except Exception as exc:  # noqa: BLE001
            await report(interaction, exc, "CloseJobButton")


class JobModal(discord.ui.Modal, title="Post a staff position"):
    job_title = discord.ui.TextInput(label="Position", placeholder="e.g. Moderator, Community Manager", min_length=3, max_length=80)
    description = discord.ui.TextInput(label="About the role", style=discord.TextStyle.paragraph, max_length=1500,
                                       placeholder="What they'll do, hours, paid or volunteer…")
    requirements = discord.ui.TextInput(label="What you're looking for (optional)", style=discord.TextStyle.paragraph, required=False, max_length=800,
                                        placeholder="Experience, timezone, age…")

    def __init__(self, channel: discord.TextChannel) -> None:
        super().__init__(timeout=900)
        self.channel = channel

    async def on_submit(self, interaction: discord.Interaction) -> None:
        await interaction.response.defer(ephemeral=True, thinking=True)
        job = await api.create_job(guild_id=interaction.guild_id, channel_id=self.channel.id, owner_discord_id=interaction.user.id,
                                   server_name=interaction.guild.name if interaction.guild else "", title=str(self.job_title.value),
                                   description=str(self.description.value), requirements=str(self.requirements.value or ""))
        msg = await self.channel.send(view=job_view(job), files=job_files(job), allowed_mentions=discord.AllowedMentions.none())
        db.save_job(job["id"], interaction.guild_id or 0, self.channel.id, msg.id)
        where = "the applications channel" if db.settings(interaction.guild_id or 0).get("applications_channel") else "your DMs"
        await respond(interaction, notice("success", "Position posted", f"Live in {self.channel.mention}. Applications arrive in {where}."), ephemeral=True)

    async def on_error(self, interaction: discord.Interaction, error: Exception) -> None:  # type: ignore[override]
        await report(interaction, error, "JobModal")


class Hiring(commands.Cog):
    def __init__(self, bot: commands.Bot) -> None:
        self.bot = bot

    @app_commands.command(name="hiring", description="Post a staff position with an 'Apply with StaffCard' button.")
    @app_commands.describe(channel="Where to post it (default: here)")
    @app_commands.default_permissions(manage_guild=True)
    @app_commands.checks.has_permissions(manage_guild=True)
    @app_commands.guild_only()
    async def hiring(self, interaction: discord.Interaction, channel: discord.TextChannel | None = None) -> None:
        target = channel or interaction.channel
        if not isinstance(target, discord.TextChannel):
            await respond(interaction, notice("error", "Pick a text channel", "Hiring posts go in a normal text channel."), ephemeral=True)
            return
        await interaction.response.send_modal(JobModal(target))


async def setup(bot: commands.Bot) -> None:
    await bot.add_cog(Hiring(bot))
