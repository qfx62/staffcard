"""Answers to questions, who talked last, and the timers (unanswered questions, reminders, auto-close, auto-delete)."""
from __future__ import annotations

import logging
import time

import discord
from discord.ext import commands, tasks

from .. import core, render
from ..db import db
from ..types import get_type

log = logging.getLogger("tickets.flow")


class Flow(commands.Cog):
    def __init__(self, bot: commands.Bot) -> None:
        self.bot = bot
        self.timers.start()

    def cog_unload(self) -> None:
        self.timers.cancel()

    @commands.Cog.listener()
    async def on_message(self, message: discord.Message) -> None:
        if message.author.bot or message.guild is None:
            return
        t = db.ticket_by_channel(message.channel.id)
        if not t:
            return
        if t["status"] == "questions":
            if message.author.id == t["user_id"]:
                try:
                    await core.handle_answer(message, t["id"])
                except Exception:  # noqa: BLE001
                    log.exception("answer handling failed for ticket %s", t["id"])
            return
        if t["status"] != "open":
            return
        now = time.time()
        if message.author.id == t["user_id"]:
            db.update(t["id"], last_user_at=now, reminded=0)
        elif core.is_staff(message.author, db.settings(t["guild_id"])):
            values = {"last_staff_at": now}
            if not t.get("first_response_at"):
                values.update(first_response_at=now, first_responder=message.author.id)
            db.update(t["id"], **values)

    @commands.Cog.listener()
    async def on_guild_channel_delete(self, channel: discord.abc.GuildChannel) -> None:
        """Someone deleted a ticket channel by hand: mark it gone (and log it)."""
        t = db.ticket_by_channel(channel.id)
        if not t:
            return
        db.update(t["id"], status="deleted", deleted_at=time.time())
        tt = get_type(t["type_key"])
        actor = None
        try:
            async for entry in channel.guild.audit_logs(limit=5, action=discord.AuditLogAction.channel_delete):
                if entry.target and entry.target.id == channel.id:
                    actor = entry.user.id if entry.user else None
                    break
        except discord.HTTPException:
            pass
        if actor == channel.guild.me.id:
            return  # the bot deleted it and already logged that
        await core.send_log(channel.guild, render.log_view("deleted", t=t, tt=tt, actor=actor,
                                                           lines=["-# The channel was deleted by hand (no transcript)" if t["status"] != "closed"
                                                                  else (f"[Transcript]({t['transcript_url']})" if t.get("transcript_url") else "")]))

    @tasks.loop(minutes=2)
    async def timers(self) -> None:
        now = time.time()
        # 1. Questions nobody answered.
        for t in db.by_status("questions"):
            s = db.settings(t["guild_id"])
            limit = (s.get("question_timeout_min") or 0) * 60
            if limit and now - (t.get("asked_at") or t["created_at"]) > limit:
                await self._safe(core.close_ticket(t["id"], None, "No answer to the questions"))
        # 2. Open tickets waiting on the user.
        for t in db.by_status("open"):
            s = db.settings(t["guild_id"])
            staff_at, user_at = t.get("last_staff_at"), t.get("last_user_at") or 0
            if not staff_at or user_at > staff_at:
                continue
            quiet = now - staff_at
            if s.get("autoclose_hours") and quiet > s["autoclose_hours"] * 3600:
                await self._safe(core.close_ticket(t["id"], None, f"No reply for {s['autoclose_hours']} hours"))
            elif s.get("remind_hours") and quiet > s["remind_hours"] * 3600 and not t.get("reminded"):
                channel = self.bot.get_channel(t["channel_id"])
                if isinstance(channel, discord.TextChannel):
                    left = f" It closes automatically <t:{int(staff_at + s['autoclose_hours'] * 3600)}:R> if there's no answer." if s.get("autoclose_hours") else ""
                    await core._note(channel, f"⏰ <@{t['user_id']}> the team is waiting for your reply.{left}",
                                     mentions=discord.AllowedMentions(users=[discord.Object(t["user_id"])]))
                db.update(t["id"], reminded=1)
        # 3. Closed tickets past their keep time.
        for t in db.by_status("closed"):
            s = db.settings(t["guild_id"])
            days = s.get("autodelete_days") or 0
            if days and t.get("closed_at") and now - t["closed_at"] > days * 86400:
                await self._safe(core.delete_ticket(t["id"], None, reason=f"Closed for {days} days"))

    @timers.before_loop
    async def _wait(self) -> None:
        await self.bot.wait_until_ready()

    @staticmethod
    async def _safe(coro) -> None:  # type: ignore[no-untyped-def]
        try:
            await coro
        except Exception:  # noqa: BLE001
            log.exception("ticket timer action failed")


async def setup(bot: commands.Bot) -> None:
    await bot.add_cog(Flow(bot))
