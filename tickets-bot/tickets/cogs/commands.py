"""Slash commands: /ticket … for staff in tickets, /ticket-setup … for admins."""
from __future__ import annotations

import time

import discord
from discord import app_commands
from discord.ext import commands

from .. import core, render
from ..db import db
from ..staffcard import staffcard
from ..types import all_types, get_type, reload_types
from ..ui import UserFacingError, notice, respond, safe


async def type_autocomplete(interaction: discord.Interaction, current: str) -> list[app_commands.Choice[str]]:
    cur = current.lower()
    return [app_commands.Choice(name=f"{t.emoji} {t.label}", value=t.key) for t in all_types().values()
            if cur in t.key or cur in t.label.lower()][:25]


def _ticket_here(interaction: discord.Interaction) -> dict:
    t = db.ticket_by_channel(interaction.channel_id or 0)
    if not t:
        raise UserFacingError("Use this inside a ticket channel.", "Not a ticket")
    return t


def _staff(interaction: discord.Interaction) -> dict:
    s = db.settings(interaction.guild_id or 0)
    if not core.is_staff(interaction.user, s):
        raise UserFacingError("Only the support team can use this.", "Staff only")
    return s


class Tickets(commands.Cog):
    ticket = app_commands.Group(name="ticket", description="Tickets", guild_only=True)
    setup_group = app_commands.Group(name="ticket-setup", description="Set up tickets", guild_only=True,
                                     default_permissions=discord.Permissions(manage_guild=True))

    def __init__(self, bot: commands.Bot) -> None:
        self.bot = bot

    # ── /ticket ──
    @ticket.command(name="panel", description="Post the ticket panel (the menu people open tickets with).")
    @app_commands.describe(channel="Where to post it (default: here)", title="Optional heading", text="Optional text under the heading")
    @app_commands.default_permissions(manage_guild=True)
    @app_commands.checks.has_permissions(manage_guild=True)
    async def panel(self, interaction: discord.Interaction, channel: discord.TextChannel | None = None,
                    title: str | None = None, text: str | None = None) -> None:
        guild = interaction.guild
        assert guild
        configured = db.type_settings(guild.id)
        types = [t for t in all_types().values() if (configured.get(t.key) or {}).get("category_id")]
        if not types:
            raise UserFacingError("No ticket type has a category yet. Run `/ticket-setup type` first.", "Nothing to show")
        target = channel or interaction.channel
        msg = await target.send(view=render.panel_view(guild.id, types, title=title, text=text))  # type: ignore[union-attr]
        db.save_panel(msg.id, guild.id, title, text)
        await respond(interaction, notice("success", "Panel posted", f"In {target.mention} with {len(types)} ticket types."), ephemeral=True)  # type: ignore[union-attr]

    @ticket.command(name="add", description="Let someone else see and write in this ticket.")
    async def add(self, interaction: discord.Interaction, user: discord.Member) -> None:
        _staff(interaction)
        t = _ticket_here(interaction)
        await interaction.channel.set_permissions(user, overwrite=core.USER_ALLOW, reason=f"Added to ticket by {interaction.user}")  # type: ignore[union-attr]
        await respond(interaction, notice("success", "Added", f"{user.mention} can now see this ticket."),
                      mentions=discord.AllowedMentions(users=[user]))
        await core.send_log(interaction.guild, render.log_view("user_added", t=t, tt=get_type(t["type_key"]), actor=interaction.user.id,
                                                               lines=[f"{user.mention} (`{user.id}`)"]))

    @ticket.command(name="remove", description="Remove someone you added from this ticket.")
    async def remove(self, interaction: discord.Interaction, user: discord.Member) -> None:
        _staff(interaction)
        t = _ticket_here(interaction)
        if user.id == t["user_id"]:
            raise UserFacingError("That's the person who opened the ticket. Close it instead.")
        await interaction.channel.set_permissions(user, overwrite=None, reason=f"Removed from ticket by {interaction.user}")  # type: ignore[union-attr]
        await respond(interaction, notice("success", "Removed", f"{user.mention} can't see this ticket anymore."))
        await core.send_log(interaction.guild, render.log_view("user_removed", t=t, tt=get_type(t["type_key"]), actor=interaction.user.id,
                                                               lines=[f"{user.mention} (`{user.id}`)"]))

    @ticket.command(name="rename", description="Rename this ticket channel.")
    async def rename(self, interaction: discord.Interaction, name: str) -> None:
        _staff(interaction)
        t = _ticket_here(interaction)
        clean = "-".join(name.lower().split())[:90]
        await interaction.response.send_message(view=notice("success", "Renaming", f"`{safe(clean, 90)}` (can take a moment)."), ephemeral=True)
        core._rename_later(interaction.channel, clean)  # type: ignore[arg-type]
        await core.send_log(interaction.guild, render.log_view("renamed", t=t, tt=get_type(t["type_key"]), actor=interaction.user.id,
                                                               lines=[f"→ `{safe(clean, 90)}`"]))

    @ticket.command(name="close", description="Close this ticket (saves the transcript and locks it).")
    @app_commands.describe(reason="Shown to the person who opened it")
    async def close(self, interaction: discord.Interaction, reason: str | None = None) -> None:
        t = _ticket_here(interaction)
        s = db.settings(t["guild_id"])
        if interaction.user.id != t["user_id"] and not core.is_staff(interaction.user, s):
            raise UserFacingError("Only staff or the person who opened the ticket can close it.")
        await interaction.response.send_message(view=notice("info", "Closing…", "Saving the transcript and locking the channel."))
        if not await core.close_ticket(t["id"], interaction.user.id, (reason or "").strip()):
            await respond(interaction, notice("warning", "Already closed"), ephemeral=True)

    @ticket.command(name="delete", description="Delete this ticket (admins only). Open tickets are transcribed first.")
    async def delete(self, interaction: discord.Interaction, reason: str | None = None) -> None:
        t = _ticket_here(interaction)
        if not core.is_admin(interaction.user, db.settings(t["guild_id"])):
            raise UserFacingError("Only admins can delete tickets.", "Admins only")
        await interaction.response.send_message(view=notice("warning", "Deleting…", "Saving the transcript, then removing this channel."))
        await core.delete_ticket(t["id"], interaction.user.id, reason=(reason or "").strip())

    @ticket.command(name="ban", description="Stop someone from opening tickets.")
    async def ban(self, interaction: discord.Interaction, user: discord.User, reason: str | None = None) -> None:
        _staff(interaction)
        db.ban(interaction.guild_id or 0, user.id, (reason or "").strip(), interaction.user.id)
        await respond(interaction, notice("success", "Ticket ban added", f"{user.mention} can't open tickets anymore."), ephemeral=True)
        await core.send_log(interaction.guild, render.log_view("banned", actor=interaction.user.id,
                                                               lines=[f"{user.mention} (`{user.id}`)", f"**Reason:** {safe(reason, 200)}" if reason else ""]))

    @ticket.command(name="unban", description="Allow someone to open tickets again.")
    async def unban(self, interaction: discord.Interaction, user: discord.User) -> None:
        _staff(interaction)
        if not db.unban(interaction.guild_id or 0, user.id):
            raise UserFacingError(f"{user.mention} isn't ticket-banned.", "Nothing to undo")
        await respond(interaction, notice("success", "Ticket ban lifted", f"{user.mention} can open tickets again."), ephemeral=True)
        await core.send_log(interaction.guild, render.log_view("unbanned", actor=interaction.user.id, lines=[f"{user.mention} (`{user.id}`)"]))

    @ticket.command(name="stats", description="Ticket numbers for the team, or for one staff member.")
    @app_commands.describe(member="A staff member (optional)", days="How far back (default 30)")
    async def stats(self, interaction: discord.Interaction, member: discord.Member | None = None,
                    days: app_commands.Range[int, 1, 365] = 30) -> None:
        _staff(interaction)
        data = db.stats(interaction.guild_id or 0, time.time() - days * 86400, member.id if member else None)
        await respond(interaction, render.stats_view(data, days=days, member=member), ephemeral=True)

    @ticket.command(name="card", description="Show someone's StaffCard (from the website).")
    async def card(self, interaction: discord.Interaction, user: discord.User) -> None:
        _staff(interaction)
        if not staffcard.enabled:
            raise UserFacingError("The StaffCard connection isn't set up. Add STAFFCARD_API_KEY to the bot's .env.", "Not connected")
        snap = await staffcard.by_discord_id(user.id)
        text, thumb, url = render.staffcard_block(snap)
        view = render.Card(timeout=None)
        if url:
            view.section(f"{user.mention}\n{text}", button=render.link_button("Open StaffCard", url, "🪪"))
        else:
            view.text(f"{user.mention}\n{text or 'StaffCard could not be reached right now.'}")
        await respond(interaction, view, ephemeral=True)

    # ── /ticket-setup ──
    @setup_group.command(name="roles", description="Who handles tickets (staff) and who can delete them (admin).")
    async def setup_roles(self, interaction: discord.Interaction, staff: discord.Role, admin: discord.Role | None = None) -> None:
        db.set_settings(interaction.guild_id or 0, staff_role=staff.id, **({"admin_role": admin.id} if admin else {}))
        await respond(interaction, notice("success", "Roles saved", f"Staff: {staff.mention}" + (f" · Admin+: {admin.mention}" if admin else "")
                                          + "\n-# New tickets use these. People with Administrator always count as admin."), ephemeral=True)

    @setup_group.command(name="type", description="Choose the category (and team to ping) for a ticket type.")
    @app_commands.describe(type="Ticket type", category="Category new tickets of this type go in",
                           ping="Role pinged when the questions are done (default: the staff role)", disable="Hide this type from the panel")
    @app_commands.autocomplete(type=type_autocomplete)
    async def setup_type(self, interaction: discord.Interaction, type: str, category: discord.CategoryChannel | None = None,
                         ping: discord.Role | None = None, disable: bool = False) -> None:
        tt = get_type(type)
        if tt is None:
            raise UserFacingError("Pick a type from the list.", "Unknown type")
        gid = interaction.guild_id or 0
        if disable:
            db.remove_type(gid, tt.key)
            await respond(interaction, notice("success", f"{tt.title} hidden", "Re-post the panel with `/ticket panel` to update it."), ephemeral=True)
            return
        current = db.type_setting(gid, tt.key)
        cat_id = category.id if category else current.get("category_id")
        if not cat_id:
            raise UserFacingError("Choose a category for this type.", "Category needed")
        db.set_type(gid, tt.key, cat_id, ping.id if ping else current.get("ping_role"))
        await respond(interaction, notice("success", f"{tt.title} saved", f"Tickets go in <#{cat_id}>"
                                          + (f" and ping {ping.mention}" if ping else "") + ".\n-# Re-post the panel with `/ticket panel` to show new types."),
                      ephemeral=True)

    @setup_group.command(name="closed", description="The category closed tickets move to.")
    async def setup_closed(self, interaction: discord.Interaction, category: discord.CategoryChannel) -> None:
        db.set_settings(interaction.guild_id or 0, closed_category=category.id)
        await respond(interaction, notice("success", "Closed category saved", f"Closed tickets move to <#{category.id}>."), ephemeral=True)

    @setup_group.command(name="logs", description="Where ticket logs go. Paste a channel ID to log into another server (e.g. the staff Discord).")
    @app_commands.describe(channel_id="Channel ID (right-click the channel → Copy Channel ID). The bot must be in that server.")
    async def setup_logs(self, interaction: discord.Interaction, channel_id: str) -> None:
        if not channel_id.strip().isdigit():
            raise UserFacingError("That's not a channel ID. Turn on Developer Mode, right-click the channel and Copy Channel ID.")
        try:
            channel = self.bot.get_channel(int(channel_id)) or await self.bot.fetch_channel(int(channel_id))
        except discord.HTTPException:
            channel = None
        if not isinstance(channel, (discord.TextChannel, discord.Thread)):
            raise UserFacingError("I can't see that channel. Make sure the bot is in that server and can view the channel.", "Channel not found")
        try:
            await channel.send(view=notice("success", "Ticket logs connected", f"Tickets from **{safe(interaction.guild.name if interaction.guild else '', 60)}** are logged here."))
        except discord.HTTPException:
            raise UserFacingError("I can see that channel but can't post there. Give me Send Messages and Attach Files.", "No permission")
        db.set_settings(interaction.guild_id or 0, log_channel=channel.id)
        await respond(interaction, notice("success", "Log channel saved", f"Logs go to {channel.mention} in **{safe(channel.guild.name, 60)}**."), ephemeral=True)

    @setup_group.command(name="timers", description="Timeouts, reminders, auto-close, auto-delete and the cooldown.")
    @app_commands.describe(question_timeout="Minutes to answer a question before the ticket closes (0 = never)",
                           remind_after="Hours of silence before the user gets a reminder (0 = never)",
                           autoclose_after="Hours of silence before the ticket closes (0 = never)",
                           delete_closed_after="Days before closed tickets are deleted (0 = never)",
                           cooldown="Minutes before someone can open the same type again")
    async def setup_timers(self, interaction: discord.Interaction,
                           question_timeout: app_commands.Range[int, 0, 1440] | None = None,
                           remind_after: app_commands.Range[int, 0, 720] | None = None,
                           autoclose_after: app_commands.Range[int, 0, 720] | None = None,
                           delete_closed_after: app_commands.Range[int, 0, 365] | None = None,
                           cooldown: app_commands.Range[int, 0, 1440] | None = None) -> None:
        values = {k: v for k, v in {"question_timeout_min": question_timeout, "remind_hours": remind_after, "autoclose_hours": autoclose_after,
                                    "autodelete_days": delete_closed_after, "cooldown_min": cooldown}.items() if v is not None}
        db.set_settings(interaction.guild_id or 0, **values)
        guild = interaction.guild
        assert guild
        await respond(interaction, render.settings_view(guild, db.settings(guild.id), db.type_settings(guild.id)), ephemeral=True)

    @setup_group.command(name="show", description="Show the current ticket setup.")
    async def setup_show(self, interaction: discord.Interaction) -> None:
        guild = interaction.guild
        assert guild
        view = render.settings_view(guild, db.settings(guild.id), db.type_settings(guild.id))
        view.text(f"-# StaffCard profiles in tickets: {'**on**' if staffcard.enabled else '**off** (no STAFFCARD_API_KEY)'}")
        await respond(interaction, view, ephemeral=True)

    @setup_group.command(name="reload", description="Reload ticket-types.json after editing it.")
    async def setup_reload(self, interaction: discord.Interaction) -> None:
        types = reload_types()
        await respond(interaction, notice("success", "Ticket types reloaded", f"{len(types)} types: " + ", ".join(t.title for t in types.values())
                                          + "\n-# Re-post the panel with `/ticket panel` to show changes."), ephemeral=True)


async def setup(bot: commands.Bot) -> None:
    await bot.add_cog(Tickets(bot))
