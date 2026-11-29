"""StaffCard Discord bot. Start with:  python bot.py"""
from __future__ import annotations

import logging
import sys

import discord
from discord import app_commands
from discord.ext import commands

from staffcard.api import api
from staffcard.config import config
from staffcard.errors import report

EXTENSIONS = ["cards", "vouch_panel", "review", "feed", "claim", "setup", "spotlight", "hiring", "help"]
log = logging.getLogger("staffcard")


class StaffCardBot(commands.Bot):
    def __init__(self) -> None:
        intents = discord.Intents.default()
        intents.members = True  # auto roles need the member list (turn on "Server Members Intent" in the portal)
        super().__init__(command_prefix=commands.when_mentioned, intents=intents, help_command=None,
                         allowed_mentions=discord.AllowedMentions.none(),
                         activity=discord.CustomActivity(name="Your staff history, proven"))

    async def setup_hook(self) -> None:
        from staffcard.browse import BrowseButton, PageButton
        from staffcard.cogs.claim import FindCardButton
        from staffcard.cogs.hiring import ApplyButton, CloseJobButton
        from staffcard.cogs.review import ReviewButton
        from staffcard.cogs.vouch_panel import PanelPicker
        from staffcard.vouching import VouchButton

        await api.start()
        for name in EXTENSIONS:
            await self.load_extension(f"staffcard.cogs.{name}")
        # Buttons on old messages keep working after a restart.
        self.add_dynamic_items(VouchButton, PanelPicker, ReviewButton, FindCardButton, ApplyButton, CloseJobButton, BrowseButton, PageButton)
        self.tree.on_error = self.on_app_command_error  # type: ignore[assignment]
        if config.sync_commands:
            synced = await self.tree.sync()
            log.info("synced %d slash commands", len(synced))

    async def on_app_command_error(self, interaction: discord.Interaction, error: app_commands.AppCommandError) -> None:
        await report(interaction, error, interaction.command.qualified_name if interaction.command else "command")

    async def on_ready(self) -> None:
        log.info("online as %s in %d servers", self.user, len(self.guilds))

    async def close(self) -> None:
        from staffcard import media
        await api.close()
        await media.close()
        await super().close()


def main() -> None:
    logging.basicConfig(level=config.log_level, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    logging.getLogger("discord.gateway").setLevel(logging.WARNING)
    missing = [n for n, v in (("DISCORD_TOKEN", config.token), ("STAFFCARD_API_KEY", config.api_key)) if not v]
    if missing:
        sys.exit(f"Missing {', '.join(missing)} in .env (copy .env.example to .env and fill it in).")
    StaffCardBot().run(config.token, log_handler=None)


if __name__ == "__main__":
    main()
