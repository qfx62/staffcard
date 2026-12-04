"""All settings come from the environment (.env). Ticket types and questions live in ticket-types.json."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()
ROOT = Path(__file__).resolve().parent.parent


def _bool(name: str, default: bool) -> bool:
    return os.getenv(name, str(default)).strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Config:
    token: str = field(default_factory=lambda: os.getenv("DISCORD_TOKEN", "").strip())
    # Optional: the StaffCard website + the bot key (the same STAFFCARD_API_KEY the card bot uses).
    # Without a key the bot still works, it just doesn't show StaffCard profiles in tickets.
    site: str = field(default_factory=lambda: os.getenv("STAFFCARD_URL", "https://staffcard.pages.dev").rstrip("/"))
    api_key: str = field(default_factory=lambda: os.getenv("STAFFCARD_API_KEY", "").strip())
    data_dir: Path = field(default_factory=lambda: Path(os.getenv("DATA_DIR", str(ROOT / "data"))))
    types_file: Path = field(default_factory=lambda: Path(os.getenv("TICKET_TYPES_FILE", str(ROOT / "ticket-types.json"))))
    log_level: str = field(default_factory=lambda: os.getenv("LOG_LEVEL", "INFO").upper())
    sync_commands: bool = field(default_factory=lambda: _bool("SYNC_COMMANDS", True))


config = Config()
