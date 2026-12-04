"""What tickets do: open, ask questions, summarise, claim, prioritise, move, close, reopen, delete, rate."""
from __future__ import annotations

import asyncio
import io
import logging
import time
from typing import Any

import discord

from . import render
from .db import db
from .staffcard import staffcard
from .transcript import build_transcript
from .types import TicketType, check_answer, get_type
from .ui import NO_MENTIONS, Card, UserFacingError, notice, respond, safe, stars

log = logging.getLogger("tickets.core")
_locks: dict[int, asyncio.Lock] = {}
bot_ref: dict[str, discord.Client] = {}  # set by the bot on start


def bot() -> discord.Client:
    return bot_ref["bot"]


def lock(ticket_id: int) -> asyncio.Lock:
    return _locks.setdefault(ticket_id, asyncio.Lock())


# ── permissions ──────────────────────────────────────────────────────────
def is_admin(member: Any, s: dict[str, Any]) -> bool:
    if not isinstance(member, discord.Member):
        return False
    return member.guild_permissions.administrator or any(r.id == s.get("admin_role") for r in member.roles)


def is_staff(member: Any, s: dict[str, Any]) -> bool:
    if not isinstance(member, discord.Member):
        return False
    if is_admin(member, s) or member.guild_permissions.manage_guild:
        return True
    return any(r.id in (s.get("staff_role"), s.get("admin_role")) for r in member.roles)


USER_ALLOW = discord.PermissionOverwrite(view_channel=True, send_messages=True, read_message_history=True, attach_files=True,
                                         embed_links=True, add_reactions=True)
STAFF_ALLOW = discord.PermissionOverwrite(view_channel=True, send_messages=True, read_message_history=True, attach_files=True,
                                          embed_links=True, manage_messages=True)
BOT_ALLOW = discord.PermissionOverwrite(view_channel=True, send_messages=True, read_message_history=True, attach_files=True,
                                        embed_links=True, manage_messages=True, manage_channels=True)


def _load(ticket_id: int) -> tuple[dict[str, Any], TicketType]:
    t = db.ticket(ticket_id)
    if not t or t["status"] == "deleted":
        raise UserFacingError("This ticket doesn't exist anymore.", "Ticket gone")
    tt = get_type(t["type_key"])
    if tt is None:
        raise UserFacingError(f"The ticket type `{t['type_key']}` was removed from ticket-types.json.", "Unknown ticket type")
    return t, tt


def _require_staff(interaction: discord.Interaction, s: dict[str, Any]) -> None:
    if not is_staff(interaction.user, s):
        raise UserFacingError("Only the support team can do that.", "Staff only")


async def send_log(guild: discord.Guild | None, view: Card, files: list[discord.File] | None = None) -> discord.Message | None:
    """Post to the log channel (can be in another server, e.g. the staff Discord)."""
    if guild is None:
        return None
    channel_id = db.settings(guild.id).get("log_channel")
    if not channel_id:
        return None
    channel = bot().get_channel(channel_id)
    if channel is None:
        try:
            channel = await bot().fetch_channel(channel_id)
        except discord.HTTPException:
            log.warning("log channel %s not reachable for guild %s", channel_id, guild.id)
            return None
    try:
        return await channel.send(view=view, files=files or [], allowed_mentions=NO_MENTIONS)  # type: ignore[union-attr]
    except discord.HTTPException as exc:
        log.warning("could not post ticket log: %s", exc)
        return None


async def _note(channel: discord.abc.Messageable, text: str, *, mentions: discord.AllowedMentions = NO_MENTIONS) -> None:
    try:
        await channel.send(view=Card(timeout=None, footer=None).text(text), allowed_mentions=mentions)
    except discord.HTTPException:
        pass


def _rename_later(channel: discord.TextChannel, name: str) -> None:
    """Discord allows 2 renames per 10 minutes: never make a button wait for it."""
    async def go() -> None:
        try:
            await asyncio.wait_for(channel.edit(name=name), timeout=15)
        except (discord.HTTPException, asyncio.TimeoutError):
            pass
    asyncio.create_task(go())


def _channel(t: dict[str, Any]) -> discord.TextChannel | None:
    ch = bot().get_channel(t["channel_id"])
    return ch if isinstance(ch, discord.TextChannel) else None


# ── open ─────────────────────────────────────────────────────────────────
async def open_ticket(interaction: discord.Interaction, key: str) -> None:
    guild, user = interaction.guild, interaction.user
    if guild is None or not isinstance(user, discord.Member):
        raise UserFacingError("Tickets only work inside a server.")
    tt = get_type(key)
    if tt is None:
        raise UserFacingError("That ticket type isn't available anymore.")
    s = db.settings(guild.id)
    category = guild.get_channel(db.type_setting(guild.id, key).get("category_id") or 0)
    if not isinstance(category, discord.CategoryChannel):
        raise UserFacingError(f"**{tt.label}** tickets aren't set up yet. Please tell a staff member.", "Not available")
    ban = db.banned(guild.id, user.id)
    if ban:
        raise UserFacingError("You can't open tickets here right now." + (f"\n**Reason:** {safe(ban['reason'], 200)}" if ban.get("reason") else ""), "Ticket ban")
    existing = db.open_ticket_for(guild.id, user.id, key)
    if existing and guild.get_channel(existing["channel_id"]):
        raise UserFacingError(f"You already have an open {tt.label} ticket: <#{existing['channel_id']}>", "Already open")
    last = db.last_closed_at(guild.id, user.id, key)
    wait = (s.get("cooldown_min") or 0) * 60
    if last and time.time() - last < wait:
        raise UserFacingError(f"You can open a new {tt.label} ticket <t:{int(last + wait)}:R>.", "One moment")

    await interaction.response.defer(ephemeral=True, thinking=True)
    card = await staffcard.by_discord_id(user.id) if staffcard.enabled else None
    n = db.next_number(guild.id)
    overwrites: dict[Any, discord.PermissionOverwrite] = {guild.default_role: discord.PermissionOverwrite(view_channel=False),
                                                          guild.me: BOT_ALLOW, user: USER_ALLOW}
    for rid in {s.get("staff_role"), s.get("admin_role")}:
        role = guild.get_role(rid or 0)
        if role:
            overwrites[role] = STAFF_ALLOW
    channel = await guild.create_text_channel(
        render.channel_name(tt, n), category=category, overwrites=overwrites,
        topic=f"Ticket #{n:04d} · {tt.label} · {user} ({user.id})", reason=f"Ticket #{n:04d} opened by {user}")
    prev, last_at = db.previous_count(guild.id, user.id)
    member = {"name": str(user), "display": user.display_name, "avatar": user.display_avatar.url,
              "created": user.created_at.timestamp(), "joined": user.joined_at.timestamp() if user.joined_at else None,
              "previous": prev, "last": last_at}
    tid = db.create_ticket(guild_id=guild.id, number=n, channel_id=channel.id, user_id=user.id, type_key=key, card=card, member=member)
    await respond(interaction, notice("success", "Ticket opened", f"Head over to {channel.mention}, a few quick questions are waiting."), ephemeral=True)
    await ask_next(tid, first=True)


# ── questions ────────────────────────────────────────────────────────────
async def ask_next(ticket_id: int, *, first: bool = False) -> None:
    t, tt = _load(ticket_id)
    channel = _channel(t)
    if channel is None:
        return
    answers, idx = dict(t["answers"]), t["q_index"]
    card = t.get("card") or {}
    # Handle questions answer themselves when the person has a published StaffCard.
    while idx < len(tt.questions) and tt.questions[idx].kind == "handle" and card.get("published"):
        answers[tt.questions[idx].id] = {"text": card.get("url") or card.get("handle"), "handle": card.get("handle"), "auto": True, "files": []}
        idx += 1
    if idx >= len(tt.questions):
        db.update(ticket_id, answers=answers, q_index=idx)
        await finish_questions(ticket_id)
        return
    db.update(ticket_id, answers=answers, q_index=idx)
    t["q_index"] = idx
    msg = await channel.send(view=render.question_view(t, tt, idx, first=first),
                             allowed_mentions=discord.AllowedMentions(users=[discord.Object(t["user_id"])]) if first else NO_MENTIONS)
    db.update(ticket_id, question_msg=msg.id, asked_at=time.time(), cleanup=[*t["cleanup"], msg.id])


async def handle_answer(message: discord.Message, ticket_id: int) -> None:
    async with lock(ticket_id):
        t, tt = _load(ticket_id)
        if t["status"] != "questions" or t["q_index"] >= len(tt.questions):
            return
        q = tt.questions[t["q_index"]]
        files = [a.url for a in message.attachments]
        ok, res = check_answer(q, message.content, files)
        cleanup = list(t["cleanup"])
        if not files:
            cleanup.append(message.id)  # text answers are tidied away once the summary is posted
        if not ok:
            hint = await message.channel.send(view=notice("warning", "Not quite", str(res)), allowed_mentions=NO_MENTIONS)
            db.update(ticket_id, cleanup=[*cleanup, hint.id])
            return
        answer: dict[str, Any] = dict(res)  # type: ignore[arg-type]
        if files:
            answer["jump"] = message.jump_url
        if q.kind == "handle" and answer.get("handle") and staffcard.enabled:
            other = await staffcard.by_handle(answer["handle"])
            if other is not None:
                answer["card"] = other
        answers = {**t["answers"], q.id: answer}
        db.update(ticket_id, answers=answers, cleanup=cleanup, q_index=t["q_index"] + 1, last_user_at=time.time())
    await ask_next(ticket_id)


async def skip_question(interaction: discord.Interaction, ticket_id: int) -> None:
    async with lock(ticket_id):
        t, tt = _load(ticket_id)
        if interaction.user.id != t["user_id"]:
            raise UserFacingError("Only the person who opened the ticket can answer.", "Not your ticket")
        if t["status"] != "questions" or t["q_index"] >= len(tt.questions) or not tt.questions[t["q_index"]].optional:
            await interaction.response.defer()
            return
        if interaction.message and interaction.message.id != t.get("question_msg"):
            await interaction.response.defer()  # an old question's button
            return
        q = tt.questions[t["q_index"]]
        db.update(ticket_id, answers={**t["answers"], q.id: {"text": "", "files": [], "skipped": True}}, q_index=t["q_index"] + 1)
        await interaction.response.defer()
    await ask_next(ticket_id)


async def cancel_ticket(interaction: discord.Interaction, ticket_id: int) -> None:
    t, tt = _load(ticket_id)
    s = db.settings(t["guild_id"])
    if interaction.user.id != t["user_id"] and not is_staff(interaction.user, s):
        raise UserFacingError("Only the person who opened the ticket can cancel it.", "Not your ticket")
    if t["status"] != "questions":
        raise UserFacingError("This ticket is already with the team. Ask them to close it.", "Too late to cancel")
    await interaction.response.send_message(view=notice("info", "Cancelled", "This ticket will be removed in a few seconds."))
    db.update(ticket_id, status="deleted", deleted_by=interaction.user.id, deleted_at=time.time(), closed_at=time.time())
    await send_log(interaction.guild, render.log_view("cancelled", t=t, tt=tt, actor=interaction.user.id,
                                                      lines=["-# Cancelled while answering the questions"]))
    await asyncio.sleep(3)
    channel = _channel(t)
    if channel:
        try:
            await channel.delete(reason=f"Ticket #{t['number']:04d} cancelled")
        except discord.HTTPException:
            pass


async def finish_questions(ticket_id: int) -> None:
    t, tt = _load(ticket_id)
    channel = _channel(t)
    if channel is None:
        return
    now = time.time()
    db.update(ticket_id, status="open", summary_at=now, question_msg=None)
    # Tidy the channel: questions, hints and text answers go; answers with files stay.
    ids = [discord.Object(i) for i in t["cleanup"]]
    for i in range(0, len(ids), 100):
        try:
            await channel.delete_messages(ids[i:i + 100])
        except discord.HTTPException:
            for obj in ids[i:i + 100]:
                try:
                    await channel.get_partial_message(obj.id).delete()
                except discord.HTTPException:
                    pass
    t = db.ticket(ticket_id) or t
    ping = db.type_setting(t["guild_id"], t["type_key"]).get("ping_role") or db.settings(t["guild_id"]).get("staff_role")
    msg = await channel.send(view=render.summary_view(t, tt, ping_role=ping),
                             allowed_mentions=discord.AllowedMentions(roles=True, users=False, everyone=False))
    db.update(ticket_id, summary_msg=msg.id, cleanup=[])
    try:
        await msg.pin(reason="Ticket summary")
    except discord.HTTPException:
        pass
    t = db.ticket(ticket_id) or t
    await send_log(channel.guild, render.log_view("opened", t=t, tt=tt, lines=render.opened_log_lines(t, tt), url=msg.jump_url))


async def refresh_summary(ticket_id: int) -> None:
    t, tt = _load(ticket_id)
    channel = _channel(t)
    if channel is None or not t.get("summary_msg"):
        return
    ping = db.type_setting(t["guild_id"], t["type_key"]).get("ping_role") or db.settings(t["guild_id"]).get("staff_role")
    try:
        await channel.get_partial_message(t["summary_msg"]).edit(view=render.summary_view(t, tt, ping_role=ping), allowed_mentions=NO_MENTIONS)
    except discord.HTTPException as exc:
        log.info("could not refresh summary of ticket %s: %s", ticket_id, exc)


# ── staff actions ────────────────────────────────────────────────────────
async def claim(interaction: discord.Interaction, ticket_id: int) -> None:
    t, tt = _load(ticket_id)
    s = db.settings(t["guild_id"])
    _require_staff(interaction, s)
    if t["status"] != "open":
        raise UserFacingError("This ticket isn't open.")
    me = interaction.user.id
    if t.get("claimed_by") == me:
        db.update(ticket_id, claimed_by=None, claimed_at=None)
        kind, text = "unclaimed", f"↩️ <@{me}> unclaimed this ticket. Someone else will pick it up."
    else:
        before = t.get("claimed_by")
        db.update(ticket_id, claimed_by=me, claimed_at=time.time())
        kind = "claimed"
        text = f"🙋 <@{me}> is now handling your ticket." + (f"\n-# Taken over from <@{before}>" if before else "")
    await interaction.response.defer()
    await refresh_summary(ticket_id)
    if interaction.channel:
        await _note(interaction.channel, text)  # type: ignore[arg-type]
    await send_log(interaction.guild, render.log_view(kind, t=db.ticket(ticket_id), tt=tt, actor=me))


async def set_priority(interaction: discord.Interaction, ticket_id: int, value: str) -> None:
    t, tt = _load(ticket_id)
    s = db.settings(t["guild_id"])
    _require_staff(interaction, s)
    if value not in render.PRIORITIES or value == t.get("priority"):
        await interaction.response.defer()
        return
    db.update(ticket_id, priority=value)
    await interaction.response.defer()
    await refresh_summary(ticket_id)
    channel = _channel(t)
    if channel:
        _rename_later(channel, render.channel_name(tt, t["number"], value))
        emoji, label, _ = render.PRIORITIES[value]
        ping = db.type_setting(t["guild_id"], t["type_key"]).get("ping_role") or s.get("staff_role")
        if value == "urgent" and ping:
            await _note(channel, f"{emoji} <@&{ping}> this ticket was marked **urgent** by <@{interaction.user.id}>.",
                        mentions=discord.AllowedMentions(roles=True))
        else:
            await _note(channel, f"{emoji} Priority set to **{label}** by <@{interaction.user.id}>.")
    await send_log(interaction.guild, render.log_view("priority", t=db.ticket(ticket_id), tt=tt, actor=interaction.user.id,
                                                      lines=[f"{render.PRIORITIES[t.get('priority') or 'normal'][1]} → **{render.PRIORITIES[value][1]}**"]))


async def transfer(interaction: discord.Interaction, ticket_id: int, key: str) -> None:
    t, old = _load(ticket_id)
    s = db.settings(t["guild_id"])
    _require_staff(interaction, s)
    new = get_type(key)
    if new is None or key == t["type_key"]:
        await interaction.response.defer()
        return
    guild = interaction.guild
    category = guild.get_channel(db.type_setting(guild.id, key).get("category_id") or 0) if guild else None
    if not isinstance(category, discord.CategoryChannel):
        raise UserFacingError(f"**{new.label}** has no category yet. Set one with `/ticket-setup type`.")
    await interaction.response.defer()
    db.update(ticket_id, type_key=key)
    channel = _channel(t)
    if channel:
        try:
            await channel.edit(category=category, sync_permissions=False, reason=f"Moved to {new.label}")
        except discord.HTTPException:
            pass
        _rename_later(channel, render.channel_name(new, t["number"], t.get("priority") or "normal"))
        ping = db.type_setting(guild.id, key).get("ping_role")  # type: ignore[union-attr]
        await _note(channel, f"🔀 Moved from **{old.label}** to **{new.title}** by <@{interaction.user.id}>."
                    + (f" <@&{ping}>" if ping else ""), mentions=discord.AllowedMentions(roles=True))
    await refresh_summary(ticket_id)
    await send_log(guild, render.log_view("moved", t=db.ticket(ticket_id), tt=new, actor=interaction.user.id,
                                          lines=[f"{old.title} → **{new.title}**"]))


# ── edit answers ─────────────────────────────────────────────────────────
class EditModal(discord.ui.Modal):
    def __init__(self, t: dict[str, Any], tt: TicketType) -> None:
        super().__init__(title=f"Edit answers · ticket #{t['number']:04d}", timeout=600)
        self.ticket_id = t["id"]
        self.inputs: dict[str, discord.ui.TextInput] = {}
        editable = [q for q in tt.questions if q.kind not in ("attachment",) and not (t["answers"].get(q.id) or {}).get("auto")][:5]
        for q in editable:
            current = (t["answers"].get(q.id) or {}).get("text") or ""
            field = discord.ui.TextInput(label=q.text[:45], default=current[:1000] or None, required=not q.optional,
                                         style=discord.TextStyle.paragraph if q.kind == "text" else discord.TextStyle.short,
                                         max_length=min(q.max, 1000))
            self.inputs[q.id] = field
            self.add_item(field)

    async def on_submit(self, interaction: discord.Interaction) -> None:
        async with lock(self.ticket_id):
            t, tt = _load(self.ticket_id)
            answers = dict(t["answers"])
            changed = []
            for q in tt.questions:
                field = self.inputs.get(q.id)
                if field is None:
                    continue
                old = answers.get(q.id) or {}
                if (field.value or "") == (old.get("text") or ""):
                    continue
                ok, res = check_answer(q, field.value or "", [])
                if not ok:
                    raise UserFacingError(f"**{q.text}**\n{res}", "Check that answer")
                answers[q.id] = {**res, "files": old.get("files") or [], **({"jump": old["jump"]} if old.get("jump") else {})}  # type: ignore[dict-item]
                changed.append(q.text)
            db.update(self.ticket_id, answers=answers)
        if not changed:
            await interaction.response.send_message(view=notice("info", "Nothing changed"), ephemeral=True)
            return
        await interaction.response.defer()
        await refresh_summary(self.ticket_id)
        if interaction.channel:
            await _note(interaction.channel, f"✏️ <@{interaction.user.id}> updated: " + ", ".join(f"*{safe(c, 60)}*" for c in changed))  # type: ignore[arg-type]
        await send_log(interaction.guild, render.log_view("edited", t=db.ticket(self.ticket_id), tt=tt, actor=interaction.user.id,
                                                          lines=[", ".join(safe(c, 60) for c in changed)]))

    async def on_error(self, interaction: discord.Interaction, error: Exception) -> None:  # type: ignore[override]
        from .errors import report
        await report(interaction, error, "EditModal")


async def open_edit(interaction: discord.Interaction, ticket_id: int) -> None:
    t, tt = _load(ticket_id)
    s = db.settings(t["guild_id"])
    if interaction.user.id != t["user_id"] and not is_staff(interaction.user, s):
        raise UserFacingError("Only the person who opened the ticket or staff can edit the answers.", "Not your ticket")
    if t["status"] != "open":
        raise UserFacingError("This ticket is closed.")
    modal = EditModal(t, tt)
    if not modal.inputs:
        raise UserFacingError("There are no text answers to edit. Send files as a new message instead.", "Nothing to edit")
    await interaction.response.send_modal(modal)


# ── close ────────────────────────────────────────────────────────────────
class CloseModal(discord.ui.Modal, title="Close ticket"):
    reason = discord.ui.TextInput(label="Reason (shown to the user)", required=False, max_length=300,
                                  placeholder="e.g. Solved, refund sent")

    def __init__(self, ticket_id: int) -> None:
        super().__init__(timeout=600)
        self.ticket_id = ticket_id

    async def on_submit(self, interaction: discord.Interaction) -> None:
        await interaction.response.send_message(view=notice("info", "Closing…", "Saving the transcript and locking the channel."))
        await close_ticket(self.ticket_id, interaction.user.id, str(self.reason.value or "").strip())

    async def on_error(self, interaction: discord.Interaction, error: Exception) -> None:  # type: ignore[override]
        from .errors import report
        await report(interaction, error, "CloseModal")


async def ask_close(interaction: discord.Interaction, ticket_id: int) -> None:
    t, _ = _load(ticket_id)
    s = db.settings(t["guild_id"])
    if interaction.user.id != t["user_id"] and not is_staff(interaction.user, s):
        raise UserFacingError("Only staff or the person who opened the ticket can close it.", "Not allowed")
    if t["status"] not in ("open", "questions"):
        raise UserFacingError("This ticket is already closed.")
    await interaction.response.send_modal(CloseModal(ticket_id))


def _file(name: str, data: bytes) -> discord.File:
    return discord.File(io.BytesIO(data), filename=name)


async def close_ticket(ticket_id: int, by_id: int | None, reason: str = "") -> bool:
    """Transcript → lock (the opener loses access, staff can read but not write) → closed category → DM + log."""
    async with lock(ticket_id):
        t, tt = _load(ticket_id)
        if t["status"] not in ("open", "questions"):
            return False
        channel = _channel(t)
        guild = channel.guild if channel else bot().get_guild(t["guild_id"])
        now = time.time()
        db.update(ticket_id, status="closed", closed_by=by_id, close_reason=reason or None, closed_at=now)
        t = db.ticket(ticket_id) or t
        by_name = ""
        if by_id and guild:
            m = guild.get_member(by_id)
            by_name = str(m) if m else str(by_id)
        transcript: tuple[str, bytes] | None = None
        if channel:
            try:
                transcript = await build_transcript(channel, t, tt, closed_by=by_name or "StaffCard Support", reason=reason)
            except discord.HTTPException as exc:
                log.warning("transcript failed for ticket %s: %s", ticket_id, exc)
            s = db.settings(t["guild_id"])
            overwrites = dict(channel.overwrites)
            for target in list(overwrites):
                if isinstance(target, (discord.Member, discord.User, discord.Object)) and target.id != channel.guild.me.id:
                    overwrites[target] = discord.PermissionOverwrite(view_channel=False)  # opener + added users
                elif isinstance(target, discord.Role) and target.id in (s.get("staff_role"),):
                    overwrites[target] = discord.PermissionOverwrite(view_channel=True, read_message_history=True, send_messages=False)
            closed_cat = channel.guild.get_channel(s.get("closed_category") or 0)
            try:
                await channel.edit(name=render.closed_name(t["number"]), overwrites=overwrites, sync_permissions=False,
                                   category=closed_cat if isinstance(closed_cat, discord.CategoryChannel) else channel.category,
                                   reason=f"Ticket #{t['number']:04d} closed")
            except discord.HTTPException as exc:
                log.warning("could not lock ticket %s: %s", ticket_id, exc)
            try:
                closed = await channel.send(view=render.closed_view(t), allowed_mentions=NO_MENTIONS)
                db.update(ticket_id, closed_msg=closed.id)
            except discord.HTTPException:
                pass
        await refresh_summary(ticket_id)
        took = render.duration(now - (t.get("created_at") or now))
        lines = [f"**Reason:** {safe(reason, 300)}" if reason else "", f"-# Open for {took}"
                 + (f" · claimed by <@{t['claimed_by']}>" if t.get("claimed_by") else "")]
        logged = await send_log(guild, render.log_view("closed", t=t, tt=tt, actor=by_id, lines=lines),
                                files=[_file(*transcript)] if transcript else None)
        if logged:
            db.update(ticket_id, transcript_url=logged.jump_url)
        # DM the opener: transcript + rating.
        user = bot().get_user(t["user_id"])
        try:
            user = user or await bot().fetch_user(t["user_id"])
            await user.send(view=render.dm_closed_view(t, tt, guild.name if guild else "the server"),
                            files=[_file(*transcript)] if transcript else [])
        except discord.HTTPException:
            pass  # DMs closed
        return True


async def reopen(interaction: discord.Interaction, ticket_id: int) -> None:
    t, tt = _load(ticket_id)
    s = db.settings(t["guild_id"])
    _require_staff(interaction, s)
    if t["status"] != "closed":
        raise UserFacingError("This ticket isn't closed.")
    channel = _channel(t)
    if channel is None:
        raise UserFacingError("The ticket channel is gone.")
    await interaction.response.defer()
    overwrites = dict(channel.overwrites)
    member = channel.guild.get_member(t["user_id"]) or discord.Object(t["user_id"], type=discord.Member)
    overwrites[member] = USER_ALLOW
    for rid in (s.get("staff_role"), s.get("admin_role")):
        role = channel.guild.get_role(rid or 0)
        if role:
            overwrites[role] = STAFF_ALLOW
    category = channel.guild.get_channel(db.type_setting(t["guild_id"], t["type_key"]).get("category_id") or 0)
    await channel.edit(name=render.channel_name(tt, t["number"], t.get("priority") or "normal"), overwrites=overwrites,
                       category=category if isinstance(category, discord.CategoryChannel) else channel.category,
                       sync_permissions=False, reason="Ticket reopened")
    db.update(ticket_id, status="open", closed_by=None, closed_at=None, close_reason=None, reminded=0, last_staff_at=None)
    if t.get("closed_msg"):
        try:
            await channel.get_partial_message(t["closed_msg"]).edit(view=notice("success", "Reopened", f"by <@{interaction.user.id}>"))
        except discord.HTTPException:
            pass
    await refresh_summary(ticket_id)
    await _note(channel, f"🔓 <@{t['user_id']}> your ticket was reopened by <@{interaction.user.id}>.",
                mentions=discord.AllowedMentions(users=[discord.Object(t["user_id"])]))
    await send_log(channel.guild, render.log_view("reopened", t=db.ticket(ticket_id), tt=tt, actor=interaction.user.id))


# ── delete ───────────────────────────────────────────────────────────────
async def delete_ticket(ticket_id: int, by_id: int | None, *, reason: str = "") -> None:
    """Admins (or the auto-cleanup). An open ticket is closed first, so it's transcribed and locked."""
    t, tt = _load(ticket_id)
    if t["status"] in ("open", "questions"):
        await close_ticket(ticket_id, by_id, reason or "Deleted")
        t = db.ticket(ticket_id) or t
    channel = _channel(t)
    db.update(ticket_id, status="deleted", deleted_by=by_id, deleted_at=time.time())
    guild = channel.guild if channel else bot().get_guild(t["guild_id"])
    lines = [f"**Reason:** {safe(reason, 200)}" if reason else "",
             f"[Transcript]({t['transcript_url']})" if t.get("transcript_url") else "-# No transcript"]
    await send_log(guild, render.log_view("deleted", t=t, tt=tt, actor=by_id, lines=lines))
    if channel:
        try:
            await channel.delete(reason=f"Ticket #{t['number']:04d} deleted")
        except discord.HTTPException as exc:
            log.warning("could not delete ticket channel %s: %s", channel.id, exc)


async def delete_button(interaction: discord.Interaction, ticket_id: int) -> None:
    t, _ = _load(ticket_id)
    if not is_admin(interaction.user, db.settings(t["guild_id"])):
        raise UserFacingError("Only admins can delete tickets.", "Admins only")
    await interaction.response.send_message(view=notice("warning", "Deleting…", "This channel will be removed in a few seconds."))
    await asyncio.sleep(3)
    await delete_ticket(ticket_id, interaction.user.id)


# ── rating (DM) ──────────────────────────────────────────────────────────
def _load_any(ticket_id: int) -> tuple[dict[str, Any], TicketType | None]:
    """Like _load, but also finds deleted tickets (people can rate after the channel is gone)."""
    t = db.ticket(ticket_id)
    if not t:
        raise UserFacingError("This ticket doesn't exist anymore.", "Ticket gone")
    return t, get_type(t["type_key"])


class FeedbackModal(discord.ui.Modal, title="Anything to add?"):
    feedback = discord.ui.TextInput(label="Your feedback (optional)", style=discord.TextStyle.paragraph, required=False, max_length=500,
                                    placeholder="What went well, what could be better?")

    def __init__(self, ticket_id: int) -> None:
        super().__init__(timeout=900)
        self.ticket_id = ticket_id

    async def on_submit(self, interaction: discord.Interaction) -> None:
        text = str(self.feedback.value or "").strip()
        if text:
            db.update(self.ticket_id, feedback=text)
        t, tt = _load_any(self.ticket_id)
        guild = bot().get_guild(t["guild_id"])
        if tt:
            await interaction.response.edit_message(view=render.rated_view(t, tt, guild.name if guild else "the server"))
        else:
            await interaction.response.edit_message(view=notice("success", "Thanks for your feedback!"))
        if text:
            await send_log(guild, render.log_view("rated", t=t, tt=tt, lines=[f"{stars(t.get('rating'))} **{t.get('rating')}/5**", f"> {safe(text, 400)}"]))

    async def on_error(self, interaction: discord.Interaction, error: Exception) -> None:  # type: ignore[override]
        from .errors import report
        await report(interaction, error, "FeedbackModal")


async def rate(interaction: discord.Interaction, ticket_id: int, value: int) -> None:
    t, tt = _load_any(ticket_id)
    if interaction.user.id != t["user_id"]:
        raise UserFacingError("This rating isn't for you.")
    if t.get("rating"):
        raise UserFacingError(f"You already rated this ticket {stars(t['rating'])}. Thanks!", "Already rated")
    db.update(ticket_id, rating=value)
    await interaction.response.send_modal(FeedbackModal(ticket_id))
    t["rating"] = value
    await send_log(bot().get_guild(t["guild_id"]), render.log_view("rated", t=t, tt=tt, lines=[
        f"{stars(value)} **{value}/5**" + (f" · closed by <@{t['closed_by']}>" if t.get("closed_by") else "")
        + (f" · claimed by <@{t['claimed_by']}>" if t.get("claimed_by") else "")]))
