"""/card, /check and the "View StaffCard" right-click menu."""
from __future__ import annotations

import io

import discord
from discord import app_commands
from discord.ext import commands

from ..api import api
from ..card_image import card_image
from ..media import decorated_avatar, fix_avatars
from ..render import card_view, missing_view
from ..ui import Card, hex_color, link_button, respond, safe
from ..vouching import VouchButton


def possessive(name: str) -> str:
    return f"{name}'" if name.lower().endswith("s") else f"{name}'s"


def picture_view(card: dict, *, vouch_button: bool) -> Card:
    """/card: the profile picture as thumbnail next to "<name>'s StaffCard", the stats picture below,
    then "Open card" (and "Vouch")."""
    view = Card(color=hex_color(card["theme"]["via"]))
    name = safe(card["displayName"], 60) or f"@{card['handle']}"
    sub = f"@{card['handle']}"  # the headline is in the picture
    view.section(f"## {possessive(name)} StaffCard\n-# {sub}", thumbnail=card["avatarUrl"])
    alt = f"{card['displayName']}: {card['verifiedRoles']} verified roles, {card['vouches']['count']} vouches"
    view.container.add_item(discord.ui.MediaGallery(discord.MediaGalleryItem("attachment://staffcard.png", description=alt[:1000])))
    return view.row(link_button("Open card", card["url"], "🪪"), VouchButton(int(card["discordId"])) if vouch_button else None)


async def show_card(interaction: discord.Interaction, user: discord.abc.User | None, *, handle: str | None = None,
                    compact: bool = False, ephemeral: bool = False, picture: bool = False) -> None:
    await interaction.response.defer(ephemeral=ephemeral, thinking=True)
    if handle:
        card = await api.card(handle=handle.lstrip("@").strip())
        is_self = card.get("discordId") == str(interaction.user.id)
        name = f"@{handle.lstrip('@')}"
    else:
        target = user or interaction.user
        card = await api.card(discord_id=target.id)
        is_self, name = target.id == interaction.user.id, target.display_name
    if not card.get("found") or not card.get("published"):
        await respond(interaction, missing_view(is_self=is_self, name=name, draft=bool(card.get("found"))), ephemeral=ephemeral)
        return
    await fix_avatars(card)
    pic = await decorated_avatar(card)  # their avatar decoration, if they picked one
    if picture:  # the stats picture; if it can't be drawn, the text card below is sent instead
        png = await card_image(card)
        if png:
            files = [discord.File(io.BytesIO(png), filename="staffcard.png"), *([pic] if pic else [])]
            await respond(interaction, picture_view(card, vouch_button=not is_self), ephemeral=ephemeral, files=files)
            return
    await respond(interaction, card_view(card, compact=compact, vouch_button=not is_self), ephemeral=ephemeral, files=[pic] if pic else [])


class Cards(commands.Cog):
    def __init__(self, bot: commands.Bot) -> None:
        self.bot = bot
        self.menu = app_commands.ContextMenu(name="View StaffCard", callback=self.view_menu)
        bot.tree.add_command(self.menu)

    async def cog_unload(self) -> None:
        self.bot.tree.remove_command(self.menu.name, type=self.menu.type)

    @app_commands.command(name="card", description="Show someone's StaffCard (or yours).")
    @app_commands.describe(user="Whose card to show", handle="Or look up a StaffCard handle, e.g. nova")
    @app_commands.checks.cooldown(1, 4)
    async def card(self, interaction: discord.Interaction, user: discord.User | None = None, handle: str | None = None) -> None:
        await show_card(interaction, user, handle=handle, picture=True)

    @app_commands.command(name="check", description="Private recruiter check: verified roles, vouches and rating.")
    @app_commands.describe(user="The applicant to check")
    @app_commands.checks.cooldown(1, 3)
    async def check(self, interaction: discord.Interaction, user: discord.User) -> None:
        await show_card(interaction, user, compact=True, ephemeral=True)

    async def view_menu(self, interaction: discord.Interaction, user: discord.User) -> None:
        await show_card(interaction, user, ephemeral=True)


async def setup(bot: commands.Bot) -> None:
    await bot.add_cog(Cards(bot))
