"""Weekly spotlight: most vouched members and newly verified staff, posted every Monday (and on demand)."""
from __future__ import annotations

import datetime as dt
import logging

import discord
from discord import app_commands
from discord.ext import commands, tasks

from ..api import ApiError, api
from ..db import db
from ..render import stats_line
from ..ui import VIOLET, Card, asset, link_button, notice, respond, safe

log = logging.getLogger("staffcard.spotlight")
BANNER = "spotlight.png"
MEDALS = ["🥇", "🥈", "🥉"]


def spotlight_view(data: dict) -> Card | None:
    top, fresh = data.get("mostVouched") or [], data.get("newlyVerified") or []
    if not top and not fresh:
        return None
    view = Card(color=VIOLET, timeout=None).banner(BANNER)
    view.text("## Weekly spotlight\nThe staff who stood out on StaffCard this week.")
    if top:
        view.divider()
        view.text("### Most vouched")
        for medal, entry in zip(MEDALS, top):
            c = entry["card"]
            week = f"+{entry['week']} {'vouch' if entry['week'] == 1 else 'vouches'} this week"
            view.section(f"{medal} **{safe(c['displayName'], 40)}** · {safe(c['mainRole'], 50)}\n-# {week}   ·   {stats_line(c)}",
                         button=link_button("View", c["url"]))
    if fresh:
        view.divider()
        view.text("### Newly verified")
        for entry in fresh:
            c = entry["card"]
            view.section(f"✅ **{safe(c['displayName'], 40)}**\n-# {safe(entry['role'], 40)} at {safe(entry['server'], 40)}",
                         button=link_button("View", c["url"]))
    return view


class Spotlight(commands.Cog):
    def __init__(self, bot: commands.Bot) -> None:
        self.bot = bot
        self.weekly.start()

    async def cog_unload(self) -> None:
        self.weekly.cancel()

    @tasks.loop(time=dt.time(hour=17, tzinfo=dt.timezone.utc))
    async def weekly(self) -> None:
        today = dt.datetime.now(dt.timezone.utc).date()
        if today.weekday() != 0 or db.get_meta("spotlight_last") == today.isoformat():
            return
        db.set_meta("spotlight_last", today.isoformat())
        try:
            data = await api.spotlight()
        except ApiError as exc:
            log.warning("spotlight unavailable: %s", exc)
            return
        if spotlight_view(data) is None:
            return  # quiet week: post nothing
        for g in db.guilds_with("spotlight_channel"):
            channel = self.bot.get_channel(g["spotlight_channel"])
            view = spotlight_view(data)  # a fresh view per message
            if isinstance(channel, discord.TextChannel) and view:
                try:
                    await channel.send(view=view, files=[asset(BANNER)], allowed_mentions=discord.AllowedMentions.none())
                except discord.HTTPException as exc:
                    log.info("spotlight post failed in %s: %s", g["guild_id"], exc)

    @weekly.before_loop
    async def before(self) -> None:
        await self.bot.wait_until_ready()

    @app_commands.command(name="spotlight", description="Post this week's StaffCard spotlight here.")
    @app_commands.default_permissions(manage_guild=True)
    @app_commands.checks.has_permissions(manage_guild=True)
    @app_commands.guild_only()
    async def spotlight(self, interaction: discord.Interaction) -> None:
        await interaction.response.defer(ephemeral=True, thinking=True)
        view = spotlight_view(await api.spotlight())
        if view is None:
            await respond(interaction, notice("info", "Quiet week", "No new vouches or verified roles in the last 7 days yet."), ephemeral=True)
            return
        await interaction.channel.send(view=view, files=[asset(BANNER)], allowed_mentions=discord.AllowedMentions.none())  # type: ignore[union-attr]
        await respond(interaction, notice("success", "Spotlight posted", "It goes out automatically every Monday once a spotlight channel is set in `/setup`."), ephemeral=True)


async def setup(bot: commands.Bot) -> None:
    await bot.add_cog(Spotlight(bot))
