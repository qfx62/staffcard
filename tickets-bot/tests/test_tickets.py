"""Offline checks (no Discord connection): every message fits Discord's Components v2 limits, answers are checked
correctly, storage works, transcripts are safe HTML.  Run:  python tests/test_tickets.py"""
from __future__ import annotations

import asyncio
import os
import re
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ["DATA_DIR"] = tempfile.mkdtemp()
os.environ["STAFFCARD_API_KEY"] = ""

import discord  # noqa: E402

from tickets import render  # noqa: E402
from tickets.components import ALL_ITEMS  # noqa: E402
from tickets.db import Database  # noqa: E402
from tickets.staffcard import snapshot  # noqa: E402
from tickets.transcript import build_transcript, component_text  # noqa: E402
from tickets.types import all_types, check_answer, get_type, parse_types  # noqa: E402

CARD = snapshot({"found": True, "published": True, "handle": "nova", "url": "https://staffcard.pages.dev/u/nova", "displayName": "Nova",
                 "mainRole": "Head Moderator", "avatarUrl": "https://cdn.discordapp.com/embed/avatars/1.png", "verifiedRoles": 3,
                 "roles": [1, 2, 3, 4], "vouches": {"count": 9, "rating": 4.8}, "availability": {"label": "Open to work"}})


def ticket(type_key="bug", **extra):
    tt = get_type(type_key)
    answers = {q.id: {"text": ("Long answer with @everyone and **markdown** " * 40), "files": ["https://cdn.example/x.png"] if q.kind == "attachment" else [],
                      "jump": "https://discord.com/channels/1/2/3"} for q in tt.questions}
    t = {"id": 42, "guild_id": 1, "number": 7, "channel_id": 555, "user_id": 123456789012345678, "type_key": type_key, "status": "open",
         "created_at": time.time() - 3600, "q_index": 0, "answers": answers, "cleanup": [], "card": CARD,
         "member": {"name": "nova#0", "display": "Nova", "avatar": "https://cdn.discordapp.com/embed/avatars/2.png",
                    "created": time.time() - 9e7, "joined": time.time() - 9e6, "previous": 3, "last": time.time() - 86400},
         "priority": "urgent", "claimed_by": 99, "claimed_at": time.time(), "closed_by": 99, "close_reason": "Solved " * 50,
         "closed_at": time.time(), "rating": 4, "feedback": "Fast and friendly " * 30}
    t.update(extra)
    return t, tt


def walk(components):
    for c in components:
        yield c
        for key in ("components",):
            yield from walk(c.get(key) or [])
        if c.get("accessory"):
            yield from walk([c["accessory"]])


def check_limits(test: unittest.TestCase, view: discord.ui.LayoutView, name: str) -> None:
    comps = list(walk(view.to_components()))
    test.assertLessEqual(len(comps), 40, f"{name}: {len(comps)} components (max 40)")
    text = sum(len(c.get("content") or "") for c in comps if c.get("type") == 10)
    test.assertLessEqual(text, 4000, f"{name}: {text} characters of text (max 4000)")
    for c in comps:
        if c.get("custom_id"):
            test.assertLessEqual(len(c["custom_id"]), 100, name)
        if c.get("type") == 3:
            test.assertLessEqual(len(c.get("options") or []), 25, name)
            test.assertGreaterEqual(len(c.get("options") or []), 1, name)


class Views(unittest.TestCase):
    def test_every_view_fits(self):
        types = list(all_types().values())
        check_limits(self, render.panel_view(1, types), "panel")
        for tt in types:
            t, _ = ticket(tt.key)
            for i in range(len(tt.questions)):
                check_limits(self, render.question_view(t, tt, i, first=i == 0), f"question {tt.key} {i}")
            for status in ("open", "closed"):
                for card in (CARD, {"found": False}, {"found": True, "published": False, "handle": "x"}, None):
                    t2 = {**t, "status": status, "card": card}
                    check_limits(self, render.summary_view(t2, tt, ping_role=1234), f"summary {tt.key} {status}")
            check_limits(self, render.closed_view(t), "closed")
            check_limits(self, render.dm_closed_view(t, tt, "StaffCard"), "dm")
            check_limits(self, render.rated_view(t, tt, "StaffCard"), "rated")
            for kind in render.LOG_STYLE:
                check_limits(self, render.log_view(kind, t=t, tt=tt, actor=5, lines=render.opened_log_lines(t, tt), url="https://x.y"), f"log {kind}")
        stats = {"total": {"n": 10, "closed": 8, "open_": 2, "rating": 4.5, "rated": 6, "resp": 754},
                 "by_type": [{"type_key": k, "n": 3} for k in all_types()],
                 "staff": [{"id": i, "closed": 10 - i, "rating": 4.2, "rated": 3} for i in range(10)],
                 "me": {"closed": 5, "claimed": 6, "rating": 4.9, "rated": 4, "resp": 99, "answered": 5}}
        check_limits(self, render.stats_view(stats, days=30, member=SimpleNamespace(display_name="Mod")), "stats")
        guild = SimpleNamespace(name="StaffCard")
        check_limits(self, render.settings_view(guild, {"staff_role": 1, "admin_role": None, "closed_category": 2, "log_channel": 3,
                                                        "question_timeout_min": 30, "remind_hours": 24, "autoclose_hours": 48,
                                                        "autodelete_days": 7, "cooldown_min": 5}, {"bug": {"category_id": 9, "ping_role": 8}}), "settings")

    def test_summary_shows_the_important_parts(self):
        t, tt = ticket("partner")
        text = " ".join(c.get("content") or "" for c in walk(render.summary_view(t, tt, ping_role=77).to_components()))
        self.assertIn("<@&77>", text, "team ping")
        self.assertIn("TICKET #0007", text)
        self.assertIn("https://staffcard.pages.dev/u/nova", text, "StaffCard link")
        self.assertIn("3 verified roles", text)
        self.assertNotIn("@everyone", text.replace("@​everyone", ""), "mentions in answers are made harmless")
        self.assertIn("Claimed by <@99>", text)

    def test_custom_ids_match_their_templates(self):
        samples = [render.panel_view(5, list(all_types().values()))]
        t, tt = ticket("support", status="open")
        samples += [render.summary_view(t, tt), render.closed_view(t), render.dm_closed_view(t, tt, "x"), render.question_view(t, tt, 0, first=True)]
        ids = [c["custom_id"] for v in samples for c in walk(v.to_components()) if c.get("custom_id")]
        self.assertTrue(ids)
        templates = [item.__discord_ui_compiled_template__ for item in ALL_ITEMS]
        for cid in ids:
            self.assertTrue(any(tpl.fullmatch(cid) for tpl in templates), cid)


class Answers(unittest.TestCase):
    def q(self, kind, optional=False):
        return SimpleNamespace(kind=kind, optional=optional, max=1000, text="?", id="x")

    def test_kinds(self):
        self.assertTrue(check_answer(self.q("text"), "hello", [])[0])
        self.assertFalse(check_answer(self.q("text"), "  ", [])[0])
        self.assertTrue(check_answer(self.q("number"), "1,200", [])[0])
        self.assertTrue(check_answer(self.q("number"), "~5k members", [])[0])
        self.assertFalse(check_answer(self.q("number"), "a lot", [])[0])
        self.assertTrue(check_answer(self.q("invite"), "discord.gg/abc", [])[0])
        self.assertTrue(check_answer(self.q("invite"), "https://discord.com/invite/abc", [])[0])
        self.assertFalse(check_answer(self.q("invite"), "my server", [])[0])
        self.assertTrue(check_answer(self.q("link"), "see https://x.y/z", [])[0])
        self.assertFalse(check_answer(self.q("attachment"), "here", [])[0])
        self.assertTrue(check_answer(self.q("attachment"), "", ["https://cdn/x.png"])[0])
        ok, res = check_answer(self.q("user"), "it was <@!123456789012345678>", [])
        self.assertTrue(ok) and self.assertEqual(res["user_id"], "123456789012345678")
        self.assertFalse(check_answer(self.q("user"), "some guy", [])[0])
        ok, res = check_answer(self.q("handle"), "https://staffcard.pages.dev/u/Nova", [])
        self.assertEqual(res["handle"], "nova")
        ok, res = check_answer(self.q("attachment", optional=True), "skip", [])
        self.assertTrue(ok and res["skipped"])
        self.assertFalse(check_answer(SimpleNamespace(kind="text", optional=False, max=5, text="?", id="x"), "too long", [])[0])

    def test_types_file_is_cleaned(self):
        types = parse_types({"types": [{"key": "Bad Key!"}, {"key": "ok", "questions": [{"text": "a", "kind": "weird"}, {"text": ""}]},
                                       {"key": "ok"}]})
        self.assertEqual(list(types), ["ok"])
        self.assertEqual(types["ok"].questions[0].kind, "text")
        self.assertEqual(len(types["ok"].questions), 1)


class Storage(unittest.TestCase):
    def test_flow(self):
        db = Database(Path(tempfile.mkdtemp()) / "t.sqlite3")
        self.assertEqual(db.settings(1)["cooldown_min"], 5)
        db.set_settings(1, staff_role=10, log_channel=20)
        self.assertEqual(db.settings(1)["staff_role"], 10)
        self.assertEqual([db.next_number(1) for _ in range(3)], [1, 2, 3])
        db.set_type(1, "bug", 30, None)
        db.set_type(1, "bug", 31, 40)
        self.assertEqual(db.type_setting(1, "bug"), {"category_id": 31, "ping_role": 40})
        tid = db.create_ticket(guild_id=1, number=4, channel_id=50, user_id=60, type_key="bug", card={"found": False}, member={"name": "x"})
        self.assertEqual(db.open_ticket_for(1, 60, "bug")["id"], tid)
        db.update(tid, answers={"a": {"text": "hi"}}, status="open", summary_at=time.time() - 100, first_response_at=time.time() - 40, first_responder=70)
        self.assertEqual(db.ticket_by_channel(50)["answers"]["a"]["text"], "hi")
        db.update(tid, status="closed", closed_at=time.time(), closed_by=70, rating=5, claimed_by=70)
        self.assertIsNone(db.open_ticket_for(1, 60, "bug"))
        self.assertIsNotNone(db.last_closed_at(1, 60, "bug"))
        st = db.stats(1, 0, 70)
        self.assertEqual(st["total"]["n"], 1)
        self.assertEqual(st["me"]["closed"], 1)
        self.assertAlmostEqual(st["me"]["resp"], 60, delta=2)
        db.ban(1, 60, "spam", 70)
        self.assertEqual(db.banned(1, 60)["reason"], "spam")
        self.assertTrue(db.unban(1, 60))
        self.assertIsNone(db.banned(1, 60))
        db.update(tid, status="deleted")
        self.assertIsNone(db.ticket_by_channel(50))


class FakeMsg(SimpleNamespace):
    pass


class FakeChannel:
    def __init__(self, msgs):
        self.msgs = msgs

    async def history(self, limit=None, oldest_first=True):
        for m in self.msgs:
            yield m


class Transcript(unittest.TestCase):
    def test_html_is_escaped_and_complete(self):
        author = SimpleNamespace(display_name="<script>bad</script>", bot=False, display_avatar=SimpleNamespace(url="https://a/b.png"))
        botuser = SimpleNamespace(display_name="StaffCard Support", bot=True, display_avatar=SimpleNamespace(url="https://a/c.png"))
        when = datetime(2026, 12, 4, 12, 0, tzinfo=timezone.utc)
        text_display = SimpleNamespace(content="### Question 1\nWhat happened?", type=discord.ComponentType.text_display)
        container = SimpleNamespace(children=[text_display, SimpleNamespace(label="Skip", type=discord.ComponentType.button)])
        msgs = [
            FakeMsg(author=botuser, content="", components=[container], embeds=[], attachments=[], created_at=when),
            FakeMsg(author=author, content="hi <b>there</b> https://x.y/z", components=[], embeds=[],
                    attachments=[SimpleNamespace(filename="shot.png", url="https://cdn/shot.png")], created_at=when),
        ]
        t, tt = ticket("bug")
        name, data = asyncio.run(build_transcript(FakeChannel(msgs), t, tt, closed_by="mod", reason="done"))
        html_ = data.decode()
        self.assertEqual(name, "ticket-0007.html")
        self.assertNotIn("<script>bad", html_)
        self.assertIn("&lt;b&gt;there&lt;/b&gt;", html_)
        self.assertIn('href="https://x.y/z"', html_)
        self.assertIn("What happened?", html_)
        self.assertIn("[Skip]", html_)
        self.assertIn("https://cdn/shot.png", html_)
        self.assertIn("staffcard.pages.dev/u/nova", html_)
        self.assertEqual(component_text([container])[0], "### Question 1\nWhat happened?")


if __name__ == "__main__":
    unittest.main(verbosity=1)
