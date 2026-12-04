"""Turn any exception into a clean error card; log the unexpected ones."""
from __future__ import annotations

import logging

import discord
from discord import app_commands

from .ui import UserFacingError, notice, respond

log = logging.getLogger("tickets.errors")


def describe(error: BaseException) -> tuple[str, str] | None:
    """(title, message) for expected problems; None means it's a bug worth logging."""
    error = getattr(error, "original", None) or error
    if isinstance(error, UserFacingError):
        return error.title, str(error)
    if isinstance(error, app_commands.MissingPermissions):
        perms = ", ".join(f"**{p.replace('_', ' ').title()}**" for p in error.missing_permissions)
        return "Missing permission", f"You need {perms}."
    if isinstance(error, app_commands.NoPrivateMessage):
        return "Server only", "Use this inside a server."
    if isinstance(error, app_commands.CheckFailure):
        return "Not allowed", str(error) or "You can't use this here."
    if isinstance(error, discord.Forbidden):
        return "Missing bot permission", "I can't do that here. Check my role and the category permissions (Manage Channels, Manage Roles, Manage Messages)."
    return None


async def report(target: discord.Interaction, error: BaseException, where: str = "") -> None:
    info = describe(error)
    if info is None:
        log.error("Unhandled error in %s", where or "?", exc_info=getattr(error, "original", None) or error)
        info = ("Something went wrong", "That failed unexpectedly. Please try again in a moment.")
    try:
        await respond(target, notice("error", *info), ephemeral=True)
    except discord.HTTPException:
        pass
