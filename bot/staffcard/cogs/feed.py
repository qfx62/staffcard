"""Reads StaffCard's event feed and turns it into DMs, activity-log posts and automatic roles.

Events: role_submitted, role_verified, role_rejected, vouch_submitted, vouch_approved, vouch_rejected, card_published.
The feed position is saved, so after a restart the bot continues where it stopped (nothing is sent twice)."""
from __future__ import annotations

import logging
from typing import Any

import discord
from discord import app_commands
from discord.ext import commands, tasks

from ..api import ApiError, api
from ..config import config
from ..db import db
from ..ui import DANGER, SUCCESS, VIOLET, Card, link_button, notice, quote, respond, safe, stars

log = logging.getLogger("staffcard.feed")


def card_url(handle: str | None) -> str:
    return f"{config.site}/u/{handle}" if handle else config.site


# ── DMs ──────────────────────────────────────────────────────────────────
def dm_for(event: dict[str, Any]) -> list[tuple[int, Card]]:
    """(recipient id, card) pairs for one event."""
    t = event["type"]
    out: list[tuple[int, Card]] = []
    if t == "role_verified":
        out.append((int(event["ownerId"]), Card(color=SUCCESS).text(
            f"### ✅  Role verified\n**{safe(event['role'], 40)}** at **{safe(event['server'], 40)}** now has the Verified badge on your card.")
            .row(link_button("View your card", card_url(event.get("handle")), "🪪"))))
    elif t == "role_rejected":
        note = f"\n> {safe(event['note'], 300)}" if event.get("note") else ""
        out.append((int(event["ownerId"]), Card(color=DANGER).text(
            f"### Role not verified\nWe couldn't confirm **{safe(event['role'], 40)}** at **{safe(event['server'], 40)}**.{note}\n"
            "-# Edit the role (or reply to StaffCard staff with proof) and it goes back into review.")
            .row(link_button("Open the editor", f"{config.site}/edit/", "✏️"))))
    elif t == "vouch_approved":
        out.append((int(event["targetId"]), Card(color=VIOLET).text(
            f"### 💬  New vouch on your card\n**{safe(event['authorName'], 40)}** · {stars(event['rating'])}\n{quote(event.get('text') or '', 300)}")
            .row(link_button("View your card", card_url(event.get("targetHandle")), "🪪"))))
        if event.get("authorId"):
            out.append((int(event["authorId"]), notice("success", "Your vouch is live",
                f"Your vouch for **{safe(event.get('targetName'), 40)}** was approved and now shows on their card.")))
    elif t == "vouch_rejected" and event.get("authorId"):
        out.append((int(event["authorId"]), notice("warning", "Vouch not approved",
            f"Your vouch for **{safe(event.get('targetName'), 40)}** wasn't approved. See the verification policy for what we accept.")))
    return out


# ── activity log ─────────────────────────────────────────────────────────
def log_for(event: dict[str, Any]) -> Card | None:
    t = event["type"]
    if t == "card_published" and event.get("first"):
        return Card(color=VIOLET, timeout=None).text(f"✨ **{safe(event.get('displayName'), 40)}** published their StaffCard").row(
            link_button("View card", card_url(event.get("handle")), "🪪"))
    if t == "role_verified":
        return Card(color=SUCCESS, timeout=None).text(
            f"✅ **@{event.get('handle') or 'member'}** was verified as **{safe(event['role'], 40)}** at **{safe(event['server'], 40)}**").row(
            link_button("View card", card_url(event.get("handle")), "🪪"))
    if t == "vouch_approved":
        return Card(color=VIOLET, timeout=None).text(
            f"💬 **@{event.get('targetHandle') or 'member'}** received a vouch {stars(event['rating'])}").row(
            link_button("View card", card_url(event.get("targetHandle")), "🪪"))
    return None


class Feed(commands.Cog):
    def __init__(self, bot: commands.Bot) -> None:
        self.bot = bot
        self.poll.start()
        self.role_sync.start()

    async def cog_unload(self) -> None:
        self.poll.cancel()
        self.role_sync.cancel()

    # ── polling ──
    @tasks.loop(seconds=30)
    async def poll(self) -> None:
        cursor = db.get_meta("feed_cursor")
        try:
            data = await api.events(cursor)
        except ApiError as exc:
            log.warning("feed unavailable: %s", exc)
            return
        if not cursor:  # first run: start from now, don't replay history
            db.set_meta("feed_cursor", data["cursor"])
            return
        for event in data["events"]:
            try:
                await self.handle(event)
            except Exception:  # noqa: BLE001 - one bad event must not stop the feed
                log.exception("event %s failed", event.get("id"))
        db.set_meta("feed_cursor", data["cursor"])

    @poll.before_loop
    async def before_poll(self) -> None:
        await self.bot.wait_until_ready()

    async def handle(self, event: dict[str, Any]) -> None:
        if event["type"] in {"role_submitted", "vouch_submitted"}:
            review = self.bot.get_cog("Review")
            if review:
                review.poke()  # type: ignore[attr-defined]
            return
        if event["type"] in {"role_verified", "role_rejected", "vouch_approved", "vouch_rejected"} and event.get("key"):
            review = self.bot.get_cog("Review")
            if review:  # show the dashboard decision on the Discord review message
                await review.decided(event["key"], event["type"] in {"role_verified", "vouch_approved"},  # type: ignore[attr-defined]
                                     event.get("staffId"), event.get("note"))
        for user_id, view in dm_for(event):
            await self.dm(user_id, view)
        view = log_for(event)
        if view:
            for g in db.guilds_with("log_channel"):
                channel = self.bot.get_channel(g["log_channel"])
                if isinstance(channel, discord.TextChannel):
                    try:
                        await channel.send(view=log_for(event), allowed_mentions=discord.AllowedMentions.none())
                    except discord.HTTPException as exc:
                        log.info("log post failed in %s: %s", g["guild_id"], exc)
        if event["type"] == "role_verified":
            await self.give_role(int(event["ownerId"]), "verified_role")
        if event["type"] == "card_published":
            await self.give_role(int(event["discordId"]), "member_role")

    async def dm(self, user_id: int, view: Card) -> None:
        if not db.dm_allowed(user_id):
            return
        try:
            user = self.bot.get_user(user_id) or await self.bot.fetch_user(user_id)
            view.text("-# Turn these off with /notifications off")
            await user.send(view=view)
        except (discord.Forbidden, discord.NotFound):
            pass  # DMs closed or no shared server
        except discord.HTTPException as exc:
            log.info("DM to %s failed: %s", user_id, exc)

    # ── auto roles ──
    async def give_role(self, user_id: int, setting: str) -> None:
        for g in db.guilds_with(setting):
            guild = self.bot.get_guild(g["guild_id"])
            role = guild.get_role(g[setting]) if guild else None
            member = guild.get_member(user_id) if guild else None
            if role and member and role not in member.roles:
                try:
                    await member.add_roles(role, reason="StaffCard")
                except discord.HTTPException as exc:
                    log.info("role add failed in %s: %s", guild.id, exc)  # type: ignore[union-attr]

    async def sync_guild_roles(self, guild: discord.Guild, members: list[dict]) -> tuple[int, int]:
        """Make the StaffCard roles in one server match StaffCard. Returns (added, removed)."""
        s = db.settings(guild.id)
        by_id = {int(m["discordId"]): m for m in members}
        added = removed = 0
        for setting, wants in (("member_role", lambda m: m is not None), ("verified_role", lambda m: m is not None and m["verifiedRoles"] > 0)):
            role = guild.get_role(s[setting]) if s.get(setting) else None
            if not role:
                continue
            should = {uid for uid, m in by_id.items() if wants(m)}
            for member in guild.members:
                has, want = role in member.roles, member.id in should
                try:
                    if want and not has:
                        await member.add_roles(role, reason="StaffCard sync"); added += 1
                    elif has and not want:
                        await member.remove_roles(role, reason="StaffCard sync"); removed += 1
                except discord.HTTPException:
                    pass
        return added, removed

    @tasks.loop(hours=6)
    async def role_sync(self) -> None:
        guild_ids = {g["guild_id"] for g in db.guilds_with("member_role")} | {g["guild_id"] for g in db.guilds_with("verified_role")}
        if not guild_ids:
            return
        try:
            members = await api.members()
        except ApiError:
            return
        for gid in guild_ids:
            guild = self.bot.get_guild(gid)
            if guild:
                await self.sync_guild_roles(guild, members)

    @role_sync.before_loop
    async def before_roles(self) -> None:
        await self.bot.wait_until_ready()

    # ── commands ──
    @app_commands.command(name="notifications", description="Turn StaffCard DMs (verified roles, new vouches) on or off.")
    @app_commands.choices(setting=[app_commands.Choice(name="on", value="on"), app_commands.Choice(name="off", value="off")])
    async def notifications(self, interaction: discord.Interaction, setting: app_commands.Choice[str]) -> None:
        db.set_dm(interaction.user.id, setting.value == "on")
        text = "You'll get a DM when a role is verified or someone vouches for you." if setting.value == "on" else "No more StaffCard DMs. Turn them back on anytime."
        await respond(interaction, notice("success", f"Notifications {setting.value}", text), ephemeral=True)

    @app_commands.command(name="sync-roles", description="Update the StaffCard roles in this server right now.")
    @app_commands.default_permissions(manage_roles=True)
    @app_commands.checks.has_permissions(manage_roles=True)
    @app_commands.guild_only()
    async def sync_roles(self, interaction: discord.Interaction) -> None:
        await interaction.response.defer(ephemeral=True, thinking=True)
        added, removed = await self.sync_guild_roles(interaction.guild, await api.members())  # type: ignore[arg-type]
        await respond(interaction, notice("success", "Roles synced", f"Added **{added}**, removed **{removed}**. "
                                          "Set the roles with `/setup` if nothing changed."), ephemeral=True)


async def setup(bot: commands.Bot) -> None:
    await bot.add_cog(Feed(bot))
