"""A whole ticket, start to finish, against a fake Discord: questions → summary → claim → priority → edit → close → rate → reopen → delete.
Run:  python tests/test_flow.py"""
from __future__ import annotations

import asyncio
import itertools
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ["DATA_DIR"] = tempfile.mkdtemp()
os.environ["STAFFCARD_API_KEY"] = ""

import discord  # noqa: E402

from tickets import core  # noqa: E402
from tickets.db import db  # noqa: E402

ids = itertools.count(1000)
USER, STAFF, ADMIN = 111, 222, 333


def texts(view) -> str:
    out = []

    def walk(cs):
        for c in cs:
            if c.get("content"):
                out.append(c["content"])
            walk(c.get("components") or [])
            if c.get("accessory"):
                walk([c["accessory"]])
    walk(view.to_components())
    return "\n".join(out)


class Msg:
    def __init__(self, channel, view=None, author=None, content="", attachments=()):
        self.id = next(ids)
        self.channel, self.view, self.content = channel, view, content
        self.author = author or SimpleNamespace(id=0, bot=True, display_name="bot", display_avatar=SimpleNamespace(url="https://a"))
        self.attachments = list(attachments)
        self.jump_url = f"https://discord.com/channels/1/{channel.id}/{self.id}"
        self.components, self.embeds = [], []
        self.created_at = discord.utils.utcnow()
        self.pinned = False

    async def pin(self, reason=None):
        self.pinned = True

    async def edit(self, view=None, **_):
        self.view = view

    async def delete(self):
        self.channel.messages = [m for m in self.channel.messages if m.id != self.id]


class Channel:
    def __init__(self, guild, name="t", cid=None):
        self.id = cid or next(ids)
        self.guild, self.name, self.messages, self.deleted = guild, name, [], False
        self.overwrites = {}
        self.category = None
        self.mention = f"<#{self.id}>"

    async def send(self, view=None, files=(), allowed_mentions=None, **_):
        m = Msg(self, view)
        m.files = list(files)
        self.messages.append(m)
        return m

    async def delete_messages(self, objs):
        drop = {o.id for o in objs}
        self.messages = [m for m in self.messages if m.id not in drop]

    def get_partial_message(self, mid):
        return next((m for m in self.messages if m.id == mid), Msg(self))

    async def edit(self, name=None, overwrites=None, category=None, **_):
        if name:
            self.name = name
        if overwrites is not None:
            self.overwrites = overwrites
        if category is not None:
            self.category = category

    async def set_permissions(self, target, overwrite=None, **_):
        self.overwrites[target] = overwrite

    async def delete(self, reason=None):
        self.deleted = True

    async def history(self, limit=None, oldest_first=True):
        for m in list(self.messages):
            yield m


class Guild:
    def __init__(self):
        self.id, self.name = 1, "StaffCard"
        self.me = SimpleNamespace(id=999)
        self.channels = {}

    def get_channel(self, cid):
        return self.channels.get(cid)

    def get_member(self, uid):
        return None

    def get_role(self, rid):
        return None


class User:
    def __init__(self, uid):
        self.id = uid
        self.dms: list = []

    async def send(self, view=None, files=(), **_):
        self.dms.append((view, list(files)))


class Bot:
    def __init__(self, guild):
        self.guild = guild
        self.users = {USER: User(USER)}
        self.logs = Channel(guild, "logs", cid=4242)

    def get_channel(self, cid):
        return self.logs if cid == self.logs.id else self.guild.channels.get(cid)

    async def fetch_channel(self, cid):
        return self.get_channel(cid)

    def get_guild(self, gid):
        return self.guild

    def get_user(self, uid):
        return self.users.get(uid)

    async def fetch_user(self, uid):
        return self.users[uid]


class Response:
    def __init__(self):
        self.done, self.modal, self.sent = False, None, []

    def is_done(self):
        return self.done

    async def defer(self, **_):
        self.done = True

    async def send_message(self, view=None, **_):
        self.done = True
        self.sent.append(view)

    async def send_modal(self, modal):
        self.done = True
        self.modal = modal

    async def edit_message(self, view=None, **_):
        self.done = True
        self.sent.append(view)


def interaction(user_id, channel, guild):
    return SimpleNamespace(user=SimpleNamespace(id=user_id), channel=channel, channel_id=channel.id if channel else None,
                           guild=guild, guild_id=guild.id, response=Response(), message=None,
                           followup=SimpleNamespace(send=lambda **k: asyncio.sleep(0)))


class Lifecycle(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.guild = Guild()
        self.bot = Bot(self.guild)
        core.bot_ref["bot"] = self.bot
        core._channel = lambda t: self.guild.channels.get(t["channel_id"])  # fake channels aren't real TextChannels
        core.is_staff = lambda member, s: getattr(member, "id", 0) in (STAFF, ADMIN)
        core.is_admin = lambda member, s: getattr(member, "id", 0) == ADMIN
        db.set_settings(1, log_channel=self.bot.logs.id, staff_role=55)
        db.set_type(1, "partner", 77, 66)

    async def test_whole_ticket(self):
        ch = Channel(self.guild, "🤝・partner-0001")
        self.guild.channels[ch.id] = ch
        tid = db.create_ticket(guild_id=1, number=1, channel_id=ch.id, user_id=USER, type_key="partner",
                               card={"found": True, "published": True, "handle": "nova", "url": "https://staffcard.pages.dev/u/nova",
                                     "name": "Nova", "verified": 2, "vouches": 4, "rating": 5}, member={"display": "Nova"})
        await core.ask_next(tid, first=True)
        self.assertIn(f"<@{USER}>", texts(ch.messages[-1].view), "first question pings the user")
        self.assertIn("Question 1 of 4", texts(ch.messages[-1].view))

        def say(text, uid=USER, files=()):
            m = Msg(ch, author=SimpleNamespace(id=uid, bot=False, display_name="u", display_avatar=SimpleNamespace(url="https://a")),
                    content=text, attachments=files)
            ch.messages.append(m)
            return m

        await core.handle_answer(say("Nova's Lounge"), tid)
        self.assertIn("Question 2 of 4", texts(ch.messages[-1].view))
        await core.handle_answer(say("not an invite"), tid)
        self.assertIn("Not quite", texts(ch.messages[-1].view), "bad answers get a hint")
        self.assertEqual(db.ticket(tid)["q_index"], 1)
        await core.handle_answer(say("discord.gg/nova"), tid)
        await core.handle_answer(say("12k"), tid)
        await core.handle_answer(say("Cross-promotion and shared events"), tid)

        t = db.ticket(tid)
        self.assertEqual(t["status"], "open")
        self.assertEqual(len(ch.messages), 1, "questions, hints and answers are tidied away")
        summary = ch.messages[0]
        self.assertTrue(summary.pinned)
        s = texts(summary.view)
        self.assertIn("<@&66>", s, "pings the type's team")
        for part in ("Nova's Lounge", "discord.gg/nova", "12k", "Cross-promotion", "staffcard.pages.dev/u/nova"):
            self.assertIn(part, s)
        self.assertIn("New ticket", texts(self.bot.logs.messages[-1].view))

        # claim, priority, edit
        i = interaction(STAFF, ch, self.guild)
        await core.claim(i, tid)
        self.assertEqual(db.ticket(tid)["claimed_by"], STAFF)
        self.assertIn(f"Claimed by <@{STAFF}>", texts(summary.view))
        with self.assertRaises(core.UserFacingError):
            await core.claim(interaction(USER, ch, self.guild), tid)
        await core.set_priority(interaction(STAFF, ch, self.guild), tid, "urgent")
        self.assertEqual(db.ticket(tid)["priority"], "urgent")
        self.assertIn("Urgent", texts(summary.view))
        i = interaction(USER, ch, self.guild)
        await core.open_edit(i, tid)
        modal = i.response.modal
        modal.inputs["members"]._value = "15000"
        await modal.on_submit(interaction(USER, ch, self.guild))
        self.assertEqual(db.ticket(tid)["answers"]["members"]["text"], "15000")
        self.assertIn("15000", texts(summary.view))

        # close → transcript, lock, DM with rating, log
        ok = await core.close_ticket(tid, STAFF, "All set")
        self.assertTrue(ok)
        t = db.ticket(tid)
        self.assertEqual(t["status"], "closed")
        self.assertEqual(ch.name, "🔒・closed-0001")
        log = self.bot.logs.messages[-1]
        self.assertIn("Ticket closed", texts(log.view))
        self.assertEqual(log.files[0].filename, "ticket-0001.html")
        dm_view, dm_files = self.bot.users[USER].dms[-1]
        self.assertIn("All set", texts(dm_view))
        self.assertEqual(dm_files[0].filename, "ticket-0001.html")
        self.assertFalse(await core.close_ticket(tid, STAFF), "closing twice does nothing")

        # rate from DM
        i = interaction(USER, None, self.guild)
        await core.rate(i, tid, 5)
        self.assertEqual(db.ticket(tid)["rating"], 5)
        i.response.modal.feedback._value = "Super quick!"
        await i.response.modal.on_submit(interaction(USER, None, self.guild))
        self.assertEqual(db.ticket(tid)["feedback"], "Super quick!")
        with self.assertRaises(core.UserFacingError):
            await core.rate(interaction(USER, None, self.guild), tid, 1)

        # reopen + delete (admin only)
        await core.reopen(interaction(STAFF, ch, self.guild), tid)
        self.assertEqual(db.ticket(tid)["status"], "open")
        with self.assertRaises(core.UserFacingError):
            await core.delete_button(interaction(STAFF, ch, self.guild), tid)
        await core.delete_ticket(tid, ADMIN)
        self.assertEqual(db.ticket(tid)["status"], "deleted")
        self.assertTrue(ch.deleted)
        kinds = [texts(m.view).splitlines()[0] for m in self.bot.logs.messages]
        self.assertTrue(any("Ticket deleted" in k for k in kinds))
        self.assertTrue(sum("Ticket closed" in k for k in kinds) == 2, "an open ticket is closed (transcribed) before it's deleted")

    async def test_skip_and_handle_autofill(self):
        ch = Channel(self.guild)
        self.guild.channels[ch.id] = ch
        db.set_type(1, "verify", 78, None)
        tid = db.create_ticket(guild_id=1, number=2, channel_id=ch.id, user_id=USER, type_key="verify",
                               card={"found": True, "published": True, "handle": "nova", "url": "https://staffcard.pages.dev/u/nova", "name": "Nova"},
                               member={})
        await core.ask_next(tid, first=True)
        t = db.ticket(tid)
        self.assertTrue(t["answers"]["handle"]["auto"], "handle filled in from StaffCard")
        self.assertIn("Question 2 of 3", texts(ch.messages[-1].view))
        await core.handle_answer(Msg(ch, author=SimpleNamespace(id=USER, bot=False), content="Mod at Emberfall"), tid)
        i = interaction(USER, ch, self.guild)
        i.message = SimpleNamespace(id=db.ticket(tid)["question_msg"])
        await core.skip_question(i, tid)
        t = db.ticket(tid)
        self.assertEqual(t["status"], "open")
        self.assertTrue(t["answers"]["proof"]["skipped"])
        self.assertIn("Filled in from their StaffCard", texts(ch.messages[-1].view))

    async def test_cancel_only_while_answering(self):
        ch = Channel(self.guild)
        self.guild.channels[ch.id] = ch
        tid = db.create_ticket(guild_id=1, number=3, channel_id=ch.id, user_id=USER, type_key="partner", card=None, member={})
        await core.ask_next(tid, first=True)
        with self.assertRaises(core.UserFacingError):
            await core.cancel_ticket(interaction(444, ch, self.guild), tid)
        real_sleep = asyncio.sleep
        core.asyncio.sleep = lambda s: real_sleep(0)  # type: ignore[assignment]
        try:
            await core.cancel_ticket(interaction(USER, ch, self.guild), tid)
        finally:
            core.asyncio.sleep = real_sleep  # type: ignore[assignment]
        self.assertTrue(ch.deleted)
        self.assertEqual(db.ticket(tid)["status"], "deleted")


if __name__ == "__main__":
    unittest.main(verbosity=1)
