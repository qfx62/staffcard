"""StaffCard Support: the ticket bot. Start with:  python bot.py"""
from __future__ import annotations

import logging
import sys

import discord
from discord import app_commands
from discord.ext import commands

from tickets import core
from tickets.config import config
from tickets.errors import report
from tickets.staffcard import staffcard
from tickets.types import all_types

log = logging.getLogger("tickets")


class TicketBot(commands.Bot):
    def __init__(self) -> None:
        intents = discord.Intents.default()
        intents.message_content = True  # answers to questions are normal messages ("Message Content Intent" in the portal)
        intents.members = True          # account age / join date and staff role checks
        super().__init__(command_prefix=commands.when_mentioned, intents=intents, help_command=None,
                         allowed_mentions=discord.AllowedMentions.none(),
                         activity=discord.CustomActivity(name="Open a ticket for help"))

    async def setup_hook(self) -> None:
        from tickets.components import ALL_ITEMS
        core.bot_ref["bot"] = self
        await staffcard.start()
        for name in ("flow", "commands"):
            await self.load_extension(f"tickets.cogs.{name}")
        self.add_dynamic_items(*ALL_ITEMS)
        self.tree.on_error = self.on_app_command_error  # type: ignore[assignment]
        if config.sync_commands:
            synced = await self.tree.sync()
            log.info("synced %d slash commands", len(synced))

    async def on_app_command_error(self, interaction: discord.Interaction, error: app_commands.AppCommandError) -> None:
        await report(interaction, error, interaction.command.qualified_name if interaction.command else "command")

    async def on_ready(self) -> None:
        log.info("online as %s in %d servers · %d ticket types · StaffCard profiles %s",
                 self.user, len(self.guilds), len(all_types()), "on" if staffcard.enabled else "off")

    async def close(self) -> None:
        await staffcard.close()
        await super().close()


def main() -> None:
    logging.basicConfig(level=config.log_level, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    logging.getLogger("discord.gateway").setLevel(logging.WARNING)
    if not config.token:
        sys.exit("DISCORD_TOKEN is missing. Run setup.ps1 (or copy .env.example to .env and fill it in).")
    if not all_types():
        sys.exit("No ticket types found. Check ticket-types.json.")
    TicketBot().run(config.token, log_handler=None)


if __name__ == "__main__":
    main()
