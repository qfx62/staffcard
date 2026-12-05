"""Review queue in Discord: every new role or vouch waiting for review is posted in the staff server's review channel
and pings the reviewer role. Decisions are made only on the website dashboard (/admin/); when one is made there,
the Discord message updates to show the outcome and who made it."""
from __future__ import annotations

import asyncio
import logging
import re
from typing import Any
from urllib.parse import quote as urlquote

import discord
from discord.ext import commands, tasks

from ..api import ApiError, api
from ..config import config
from ..db import db
from ..errors import report
from ..render import fmt_date, fmt_duration, fmt_members, role_months
from ..ui import DANGER, MUTED, SUCCESS, VIOLET, WARNING, Card, link_button, quote, safe, stars

log = logging.getLogger("staffcard.review")
OUTCOME = {"approve": ("✅", "Approved", SUCCESS), "reject": ("✕", "Rejected", DANGER), "gone": ("▫️", "Handled on the dashboard", MUTED)}


def dashboard_url(key: str | None = None) -> str:
    """The team dashboard (staffcard.me/admin/ forwards to admin.staffcard.me, keeping the #item)."""
    return f"{config.site}/admin/" + (f"#{urlquote(key, safe='')}" if key else "")


def _when(item: dict[str, Any]) -> str:
    start, end = item.get("start"), item.get("end")
    span = " – ".join(x for x in (fmt_date(start), fmt_date(end) if end else ("Present" if start else "")) if x)
    length = fmt_duration(role_months(start, end))
    return " · ".join(x for x in (span, length) if x)


def _age(days: Any) -> str:
    try:
        d = int(days)
    except (TypeError, ValueError):
        return ""
    return "today" if d < 1 else f"{d} days" if d < 60 else f"{d // 30} months" if d < 730 else f"{d // 365} years"


def item_view(item: dict[str, Any], *, ping_role: int | None = None, outcome: str | None = None,
              staff_id: int | None = None, note: str | None = None) -> Card:
    """One queue item. Open: pings the reviewer role and links to the dashboard. Decided: shows the outcome."""
    is_role = item.get("kind") == "role"
    color = OUTCOME[outcome][2] if outcome else (VIOLET if is_role else WARNING)
    view = Card(color=color, timeout=None)
    if ping_role and not outcome:
        view.text(f"<@&{ping_role}> · new {'staff role' if is_role else 'vouch'} to review")
    links = []
    if is_role:
        owner = item.get("owner") or {}
        members = fmt_members(item.get("members"))
        server_line = f"**{safe(item.get('server'), 60)}**" + (f" · {members} members" if members else "")
        view.section(f"-# 💼 STAFF ROLE TO VERIFY\n## {safe(item.get('role'), 60)}\n{server_line}\n-# {_when(item) or 'No dates given'}",
                     thumbnail=item.get("logoUrl") or owner.get("avatar"))
        who = safe(owner.get("name") or item.get("displayName"), 60)
        handle = f" · @{item['handle']}" if item.get("handle") else ""
        user = f" · Discord: {safe(owner['username'], 40)}" if owner.get("username") else ""
        facts = " · ".join(x for x in (
            f"Discord account {_age(owner.get('discordAgeDays'))}" if owner.get("discordAgeDays") is not None else "",
            f"{owner.get('verifiedRoles', 0)}/{owner.get('totalRoles', 0)} roles verified" if owner.get("totalRoles") is not None else "",
            f"{owner.get('vouches', 0)} vouches" if owner.get("vouches") is not None else "") if x)
        view.section(f"**Member**\n{who}{handle}{user}" + (f"\n-# {facts}" if facts else ""), thumbnail=owner.get("avatar") if item.get("logoUrl") else None)
        if item.get("summary"):
            view.text(quote(item["summary"], 240))
        if item.get("inviteUrl"):
            guild = safe(item.get("guildName") or "a server", 60)
            mismatch = f"-# ⚠️ That's not the name they typed ({safe(item.get('server'), 40)}). Check it's the same server."
            warn = ("\n" + mismatch) if item.get("nameMismatch") else ""
            view.text(f"🔗 Invite leads to **{guild}**" + (f" · ID {item['guildId']}" if item.get("guildId") else "") + warn)
            links.append(link_button("Join server", item["inviteUrl"], "🔗"))
        else:
            view.text("-# ⚠️ No invite: this role was added before invites were required.")
            links.append(link_button("Look up server", item["lookupUrl"], "🔎") if item.get("lookupUrl") else None)
    else:
        target = item.get("target") or {}
        source = " · sent from Discord" if item.get("source") == "discord" else ""
        rating = int(item.get("rating") or 0)
        author = safe(item.get("authorName"), 40)
        handle = f"@{item['authorHandle']}" if item.get("authorHandle") else (f"Discord: {safe(item['authorUsername'], 40)}" if item.get("authorUsername") else "no StaffCard")
        view.section(f"-# 💬 VOUCH TO REVIEW\n## {author} → {safe(item.get('targetName') or target.get('name'), 40)}\n"
                     f"{stars(rating)} **{rating}.0**{source}\n-# By {handle}", thumbnail=item.get("authorAvatar") or target.get("avatar"))
        if item.get("text"):
            view.text(quote(item["text"], 500))
    view.divider()
    if outcome:
        icon, label, _ = OUTCOME[outcome]
        by = f" by <@{staff_id}>" if staff_id else ""
        view.text(f"**{icon} {label}**{by}" + (f"\n-# {safe(note, 200)}" if note else ""))
        view.row(link_button("Open card", item["url"], "🪪") if item.get("url") else None)
    else:
        view.row(link_button("Review on dashboard", dashboard_url(item.get("key")), "🧾"),
                 link_button("Open card", item["url"], "🪪") if item.get("url") else None, *links)
    return view


class ReviewButton(discord.ui.DynamicItem[discord.ui.Button], template=r"sc:rv:(?P<act>[ar]):(?P<pid>\d+)"):
    """Buttons on review messages posted before reviews moved to the dashboard: they now point there."""

    def __init__(self, act: str, pid: int) -> None:
        super().__init__(discord.ui.Button(label="Review", style=discord.ButtonStyle.secondary, custom_id=f"sc:rv:{act}:{pid}"))
        self.pid = pid

    @classmethod
    async def from_custom_id(cls, interaction: discord.Interaction, item: discord.ui.Button, match: re.Match[str]) -> "ReviewButton":
        return cls(match["act"], int(match["pid"]))

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            post = db.review_post_by_id(self.pid)
            view = Card(color=VIOLET).text("### Reviews happen on the dashboard\nSign in with your staff account to approve or reject.")
            view.row(link_button("Review on dashboard", dashboard_url(post["key"] if post else None), "🧾"))
            await interaction.response.send_message(view=view, ephemeral=True)
        except Exception as exc:  # noqa: BLE001
            await report(interaction, exc, "ReviewButton")


class Review(commands.Cog):
    def __init__(self, bot: commands.Bot) -> None:
        self.bot = bot
        self.lock = asyncio.Lock()  # one sync at a time, so nothing is posted twice
        self.items: dict[str, dict[str, Any]] = {}  # queue key -> item, to redraw it once decided
        self.sync.start()

    async def cog_unload(self) -> None:
        self.sync.cancel()

    def review_channel(self) -> discord.TextChannel | None:
        """The channel set with /setup in the staff server, otherwise the default review channel."""
        channel_id = (db.settings(config.staff_guild_id).get("review_channel") if config.staff_guild_id else None) or config.review_channel_id
        channel = self.bot.get_channel(channel_id) if channel_id else None
        return channel if isinstance(channel, discord.TextChannel) else None

    def ping_role(self) -> int | None:
        """The reviewer role set with /setup, otherwise the Verification Team role if it exists in the review channel's server."""
        if config.staff_guild_id and (role := db.settings(config.staff_guild_id).get("reviewer_role")):
            return role
        channel = self.review_channel()
        if channel and config.reviewer_role_id and channel.guild.get_role(config.reviewer_role_id):
            return config.reviewer_role_id
        return None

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
        role = self.ping_role()
        for item in items:
            self.items[item["key"]] = item
            post = db.review_post(item["key"])
            if post and post.get("message_id"):
                continue
            pid = db.add_review_post(item["key"])
            try:
                mentions = discord.AllowedMentions(everyone=False, users=False, roles=[discord.Object(role)] if role else False)
                msg = await channel.send(view=item_view(item, ping_role=role), allowed_mentions=mentions)
                db.update_review_post(pid, channel_id=channel.id, message_id=msg.id)
            except discord.HTTPException as exc:
                log.warning("could not post review item: %s", exc)
        # Gone from the queue without a decision event yet (e.g. the bot was offline): mark it as handled.
        for post in db.open_review_posts():
            if post["key"] not in live:
                await self._redraw(post, "gone")

    async def _redraw(self, post: dict[str, Any], outcome: str, staff_id: int | None = None, note: str | None = None) -> None:
        db.update_review_post(post["id"], status="done")
        item = self.items.get(post["key"]) or {"kind": "role" if "/role/" in post["key"] else "vouch", "key": post["key"]}
        channel = self.bot.get_channel(post["channel_id"]) if post.get("channel_id") else None
        if not isinstance(channel, discord.TextChannel) or not post.get("message_id"):
            return
        try:
            msg = await channel.fetch_message(post["message_id"])
            if item.get("role") or item.get("authorName"):
                view = item_view(item, outcome=outcome, staff_id=staff_id, note=note)
            else:  # we no longer know the details: keep it short
                icon, label, color = OUTCOME[outcome]
                by = f" by <@{staff_id}>" if staff_id else ""
                view = Card(color=color, timeout=None).text(f"**{icon} {label}**{by}")
            await msg.edit(view=view, allowed_mentions=discord.AllowedMentions.none())
        except discord.HTTPException:
            pass

    async def decided(self, key: str, approved: bool, staff_id: Any = None, note: str | None = None) -> None:
        """Called by the event feed when a decision was made on the dashboard."""
        post = db.review_post(key)
        if not post:
            return
        staff = int(staff_id) if str(staff_id or "").isdigit() else None
        async with self.lock:
            await self._redraw(post, "approve" if approved else "reject", staff, note)
            self.items.pop(key, None)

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
