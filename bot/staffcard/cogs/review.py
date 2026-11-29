"""Review queue in Discord: roles and vouches waiting for StaffCard staff, with Verify / Reject buttons.
Same queue as /admin/ on the website. Only works in the StaffCard server (STAFF_GUILD_ID); the API checks
that whoever clicks is on the staff list."""
from __future__ import annotations

import asyncio
import logging
import re
from typing import Any

import discord
from discord.ext import commands, tasks

from ..api import ApiError, api
from ..config import config
from ..db import db
from ..errors import report
from ..render import fmt_date
from ..ui import DANGER, MUTED, SUCCESS, VIOLET, WARNING, Card, link_button, notice, quote, safe, stars

log = logging.getLogger("staffcard.review")


def item_view(item: dict[str, Any], pid: int, *, outcome: str | None = None) -> Card:
    """The card for one queue item. `outcome` set = decided (buttons removed)."""
    color = {"approve": SUCCESS, "reject": DANGER, "gone": MUTED}.get(outcome or "", VIOLET if item["kind"] == "role" else WARNING)
    view = Card(color=color, timeout=None)
    if item["kind"] == "role":
        when = " – ".join(x for x in (fmt_date(item.get("start")), fmt_date(item.get("end")) if item.get("end") else "Present") if x)
        handle = " · @" + item["handle"] if item.get("handle") else ""
        view.text(f"-# 💼 ROLE TO VERIFY\n## {safe(item['role'], 40)} at {safe(item['server'], 40)}\n"
                  f"**{safe(item.get('displayName'), 40)}**{handle}\n-# {when}")
        if item.get("summary"):
            view.text(quote(item["summary"], 240))
        view.text("-# Confirm with the server's owner or staff list before verifying.")
    else:
        source = "   ·   from Discord" if item.get("source") == "discord" else ""
        view.text(f"-# 💬 VOUCH TO REVIEW\n## {safe(item['authorName'], 40)} → {safe(item['targetName'], 40)}\n{stars(item['rating'])}{source}")
        view.text(quote(item["text"], 500))
    view.divider()
    if outcome:
        label = {"approve": "✅ Approved", "reject": "✕ Rejected", "gone": "Handled on the website"}[outcome]
        view.text(f"-# {label}")
        if item.get("url"):
            view.row(link_button("Open card", item["url"], "🪪"))
    else:
        view.row(ReviewButton("a", pid), ReviewButton("r", pid), link_button("Open card", item["url"], "🪪") if item.get("url") else None)
    return view


class RejectModal(discord.ui.Modal, title="Reject"):
    note = discord.ui.TextInput(label="Note (optional, kept with the decision)", style=discord.TextStyle.paragraph, required=False, max_length=300)

    def __init__(self, pid: int) -> None:
        super().__init__(timeout=300)
        self.pid = pid

    async def on_submit(self, interaction: discord.Interaction) -> None:
        await decide(interaction, self.pid, "reject", str(self.note.value or ""))

    async def on_error(self, interaction: discord.Interaction, error: Exception) -> None:  # type: ignore[override]
        await report(interaction, error, "RejectModal")


class ReviewButton(discord.ui.DynamicItem[discord.ui.Button], template=r"sc:rv:(?P<act>[ar]):(?P<pid>\d+)"):
    def __init__(self, act: str, pid: int) -> None:
        button = (discord.ui.Button(label="Verify" , emoji="✅", style=discord.ButtonStyle.success, custom_id=f"sc:rv:a:{pid}") if act == "a"
                  else discord.ui.Button(label="Reject", style=discord.ButtonStyle.danger, custom_id=f"sc:rv:r:{pid}"))
        super().__init__(button)
        self.act, self.pid = act, pid

    @classmethod
    async def from_custom_id(cls, interaction: discord.Interaction, item: discord.ui.Button, match: re.Match[str]) -> "ReviewButton":
        return cls(match["act"], int(match["pid"]))

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            if self.act == "r":
                await interaction.response.send_modal(RejectModal(self.pid))
            else:
                await decide(interaction, self.pid, "approve", "")
        except Exception as exc:  # noqa: BLE001
            await report(interaction, exc, "ReviewButton")


async def decide(interaction: discord.Interaction, pid: int, decision: str, note: str) -> None:
    post = db.review_post_by_id(pid)
    if not post:
        await interaction.response.send_message(view=notice("error", "Unknown item", "This review message is no longer tracked."), ephemeral=True)
        return
    await interaction.response.defer(ephemeral=True, thinking=True)
    item = next((i for i in await api.queue() if i["key"] == post["key"]), None)
    try:
        await api.review(key=post["key"], decision=decision, staff_id=interaction.user.id, note=note)
    except ApiError as exc:
        if exc.status == 409 and item is None:  # already decided elsewhere
            db.update_review_post(pid, status="done")
        raise
    db.update_review_post(pid, status="done")
    if item and interaction.message:
        view = item_view(item, pid, outcome=decision)
        view.text(f"-# by {interaction.user.mention}" + (f" · {safe(note, 120)}" if note else ""))
        await interaction.message.edit(view=view, allowed_mentions=discord.AllowedMentions.none())
    await interaction.followup.send(view=notice("success", "Approved" if decision == "approve" else "Rejected",
                                                "The card updates straight away."), ephemeral=True)


class Review(commands.Cog):
    def __init__(self, bot: commands.Bot) -> None:
        self.bot = bot
        self.lock = asyncio.Lock()  # one sync at a time, so nothing is posted twice
        self.sync.start()

    async def cog_unload(self) -> None:
        self.sync.cancel()

    def review_channel(self) -> discord.TextChannel | None:
        if not config.staff_guild_id:
            return None
        channel_id = db.settings(config.staff_guild_id).get("review_channel")
        channel = self.bot.get_channel(channel_id) if channel_id else None
        return channel if isinstance(channel, discord.TextChannel) else None

    @tasks.loop(seconds=60)
    async def sync(self) -> None:
        async with self.lock:
            await self._sync()

    async def _sync(self) -> None:
        channel = self.review_channel()
        if channel is None:
            return
        try:
            items = await api.queue()
        except ApiError as exc:
            log.warning("queue unavailable: %s", exc)
            return
        live = {i["key"] for i in items}
        for item in items:
            post = db.review_post(item["key"])
            if post and post.get("message_id"):
                continue
            pid = db.add_review_post(item["key"])
            try:
                msg = await channel.send(view=item_view(item, pid), allowed_mentions=discord.AllowedMentions.none())
                db.update_review_post(pid, channel_id=channel.id, message_id=msg.id)
            except discord.HTTPException as exc:
                log.warning("could not post review item: %s", exc)
        # Items decided on the website: mark their Discord message as handled.
        for post in db.open_review_posts():
            if post["key"] in live:
                continue
            db.update_review_post(post["id"], status="done")
            try:
                msg = await channel.fetch_message(post["message_id"])
                await msg.edit(view=Card(color=MUTED, timeout=None).text("-# Handled on the website"))
            except discord.HTTPException:
                pass

    @sync.before_loop
    async def before(self) -> None:
        await self.bot.wait_until_ready()

    def poke(self) -> None:
        """Sync now instead of waiting for the next minute (called when the feed sees a new submission)."""
        async def once() -> None:
            async with self.lock:
                await self._sync()
        self.bot.loop.create_task(once())


async def setup(bot: commands.Bot) -> None:
    await bot.add_cog(Review(bot))
