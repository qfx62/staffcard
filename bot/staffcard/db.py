"""Small SQLite store: per-server settings, review posts, feed position, DM opt-outs, job posts."""
from __future__ import annotations

import sqlite3
import threading
from typing import Any

from .config import config

SETTINGS = ("log_channel", "spotlight_channel", "applications_channel", "review_channel", "verified_role", "member_role", "reviewer_role")


class Database:
    def __init__(self) -> None:
        config.data_dir.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(config.data_dir / "staffcard-bot.sqlite3", check_same_thread=False, isolation_level=None)
        self.conn.row_factory = sqlite3.Row
        self.lock = threading.Lock()
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.executescript(f"""
            CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
            CREATE TABLE IF NOT EXISTS guilds (guild_id INTEGER PRIMARY KEY, {", ".join(f"{s} INTEGER" for s in SETTINGS)});
            CREATE TABLE IF NOT EXISTS review_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE, channel_id INTEGER,
                message_id INTEGER, status TEXT DEFAULT 'open');
            CREATE TABLE IF NOT EXISTS dm_optout (user_id INTEGER PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS jobs (job_id TEXT PRIMARY KEY, guild_id INTEGER, channel_id INTEGER, message_id INTEGER);
        """)
        # Settings added after the first release: add their columns to existing databases.
        have = {r["name"] for r in self.conn.execute("PRAGMA table_info(guilds)").fetchall()}
        for name in SETTINGS:
            if name not in have:
                self.conn.execute(f"ALTER TABLE guilds ADD COLUMN {name} INTEGER")

    def _q(self, sql: str, args: tuple = ()) -> list[sqlite3.Row]:
        with self.lock:
            return self.conn.execute(sql, args).fetchall()

    # meta
    def get_meta(self, key: str) -> str | None:
        rows = self._q("SELECT v FROM meta WHERE k=?", (key,))
        return rows[0]["v"] if rows else None

    def set_meta(self, key: str, value: str) -> None:
        self._q("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (key, value))

    # guild settings
    def settings(self, guild_id: int) -> dict[str, Any]:
        rows = self._q("SELECT * FROM guilds WHERE guild_id=?", (guild_id,))
        return dict(rows[0]) if rows else {"guild_id": guild_id, **{s: None for s in SETTINGS}}

    def set_setting(self, guild_id: int, name: str, value: int | None) -> None:
        assert name in SETTINGS
        self._q(f"INSERT INTO guilds (guild_id, {name}) VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET {name}=excluded.{name}", (guild_id, value))

    def guilds_with(self, name: str) -> list[dict[str, Any]]:
        assert name in SETTINGS
        return [dict(r) for r in self._q(f"SELECT * FROM guilds WHERE {name} IS NOT NULL")]

    # review posts
    def review_post(self, key: str) -> dict | None:
        rows = self._q("SELECT * FROM review_posts WHERE key=?", (key,))
        return dict(rows[0]) if rows else None

    def review_post_by_id(self, pid: int) -> dict | None:
        rows = self._q("SELECT * FROM review_posts WHERE id=?", (pid,))
        return dict(rows[0]) if rows else None

    def add_review_post(self, key: str) -> int:
        self._q("INSERT OR IGNORE INTO review_posts (key) VALUES (?)", (key,))
        return self.review_post(key)["id"]  # type: ignore[index]

    def update_review_post(self, pid: int, **fields: Any) -> None:
        sets = ", ".join(f"{k}=?" for k in fields)
        self._q(f"UPDATE review_posts SET {sets} WHERE id=?", (*fields.values(), pid))

    def open_review_posts(self) -> list[dict]:
        return [dict(r) for r in self._q("SELECT * FROM review_posts WHERE status='open' AND message_id IS NOT NULL")]

    # DMs
    def dm_allowed(self, user_id: int) -> bool:
        return not self._q("SELECT 1 FROM dm_optout WHERE user_id=?", (user_id,))

    def set_dm(self, user_id: int, allowed: bool) -> None:
        self._q("DELETE FROM dm_optout WHERE user_id=?" if allowed else "INSERT OR IGNORE INTO dm_optout (user_id) VALUES (?)", (user_id,))

    # jobs
    def save_job(self, job_id: str, guild_id: int, channel_id: int, message_id: int) -> None:
        self._q("INSERT OR REPLACE INTO jobs VALUES (?, ?, ?, ?)", (job_id, guild_id, channel_id, message_id))

    def job(self, job_id: str) -> dict | None:
        rows = self._q("SELECT * FROM jobs WHERE job_id=?", (job_id,))
        return dict(rows[0]) if rows else None


db = Database()
