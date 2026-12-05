"""All settings come from the environment (.env)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()


def _bool(name: str, default: bool) -> bool:
    return os.getenv(name, str(default)).strip().lower() in {"1", "true", "yes", "on"}


def _int(name: str) -> int | None:
    value = os.getenv(name, "").strip()
    return int(value) if value.isdigit() else None


@dataclass(frozen=True)
class Config:
    token: str = field(default_factory=lambda: os.getenv("DISCORD_TOKEN", "").strip())
    site: str = field(default_factory=lambda: os.getenv("STAFFCARD_URL", "https://staffcard.me").rstrip("/"))
    api_key: str = field(default_factory=lambda: os.getenv("STAFFCARD_API_KEY", "").strip())
    staff_guild_id: int | None = field(default_factory=lambda: _int("STAFF_GUILD_ID"))
    # Where new roles and vouches waiting for review are posted, and who gets pinged (the Verification Team).
    # /setup in the staff server can still change both; these are the defaults when nothing is set there.
    review_channel_id: int | None = field(default_factory=lambda: _int("REVIEW_CHANNEL_ID") or 1576693190621143213)
    reviewer_role_id: int | None = field(default_factory=lambda: _int("REVIEWER_ROLE_ID") or 1576683822106411119)
    data_dir: Path = field(default_factory=lambda: Path(os.getenv("DATA_DIR", "./data")))
    log_level: str = field(default_factory=lambda: os.getenv("LOG_LEVEL", "INFO").upper())
    sync_commands: bool = field(default_factory=lambda: _bool("SYNC_COMMANDS", True))

    @property
    def signup_url(self) -> str:
        return f"{self.site}/signup/"

    @property
    def assets(self) -> Path:
        return Path(__file__).resolve().parent.parent / "assets"


config = Config()
