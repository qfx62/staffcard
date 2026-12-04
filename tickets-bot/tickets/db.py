"""SQLite store: per-server settings, per-type categories, tickets, ticket bans."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from typing import Any

from .config import config

# name -> (SQL type, default)
SETTINGS: dict[str, tuple[str, Any]] = {
    "staff_role": ("INTEGER", None),       # can see and handle every ticket
    "admin_role": ("INTEGER", None),       # admin+: can also delete tickets
    "closed_category": ("INTEGER", None),  # closed tickets move here
    "log_channel": ("INTEGER", None),      # any channel the bot can see, e.g. in the staff Discord
    "counter": ("INTEGER", 0),             # last ticket number
    "question_timeout_min": ("INTEGER", 30),   # no answer to a question -> ticket closes
    "remind_hours": ("INTEGER", 24),           # staff waiting on the user -> reminder ping
    "autoclose_hours": ("INTEGER", 48),        # ... and then closes (0 = never)
    "autodelete_days": ("INTEGER", 7),         # closed tickets are deleted after this (0 = never)
    "cooldown_min": ("INTEGER", 5),            # wait after a ticket closes before opening the same type again
}

TICKET_COLUMNS = """
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id INTEGER, number INTEGER, channel_id INTEGER UNIQUE, user_id INTEGER,
    type_key TEXT, status TEXT, created_at REAL, q_index INTEGER DEFAULT 0, asked_at REAL, question_msg INTEGER,
    answers TEXT DEFAULT '{}', cleanup TEXT DEFAULT '[]', card TEXT, member TEXT, summary_msg INTEGER, summary_at REAL,
    claimed_by INTEGER, claimed_at REAL, priority TEXT DEFAULT 'normal', first_response_at REAL, first_responder INTEGER,
    last_user_at REAL, last_staff_at REAL, reminded INTEGER DEFAULT 0,
    closed_by INTEGER, close_reason TEXT, closed_at REAL, closed_msg INTEGER, transcript_url TEXT,
    rating INTEGER, feedback TEXT, deleted_by INTEGER, deleted_at REAL
"""
JSON_FIELDS = ("answers", "cleanup", "card", "member")


class Database:
    def __init__(self, path=None) -> None:
        config.data_dir.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(path or config.data_dir / "tickets.sqlite3", check_same_thread=False, isolation_level=None)
        self.conn.row_factory = sqlite3.Row
        self.lock = threading.Lock()
        self.conn.execute("PRAGMA journal_mode=WAL")
        cols = ", ".join(f"{k} {t}" + (f" DEFAULT {d}" if d is not None else "") for k, (t, d) in SETTINGS.items())
        self.conn.executescript(f"""
            CREATE TABLE IF NOT EXISTS settings (guild_id INTEGER PRIMARY KEY, {cols});
            CREATE TABLE IF NOT EXISTS type_settings (guild_id INTEGER, type_key TEXT, category_id INTEGER, ping_role INTEGER,
                PRIMARY KEY (guild_id, type_key));
            CREATE TABLE IF NOT EXISTS tickets ({TICKET_COLUMNS});
            CREATE INDEX IF NOT EXISTS tickets_user ON tickets (guild_id, user_id, type_key, status);
            CREATE TABLE IF NOT EXISTS panels (message_id INTEGER PRIMARY KEY, guild_id INTEGER, title TEXT, body TEXT);
            CREATE TABLE IF NOT EXISTS bans (guild_id INTEGER, user_id INTEGER, reason TEXT, by INTEGER, at REAL,
                PRIMARY KEY (guild_id, user_id));
        """)
        have = {r["name"] for r in self.conn.execute("PRAGMA table_info(settings)").fetchall()}
        for k, (t, d) in SETTINGS.items():
            if k not in have:
                self.conn.execute(f"ALTER TABLE settings ADD COLUMN {k} {t}" + (f" DEFAULT {d}" if d is not None else ""))

    def _q(self, sql: str, args: tuple = ()) -> list[sqlite3.Row]:
        with self.lock:
            return self.conn.execute(sql, args).fetchall()

    def _x(self, sql: str, args: tuple = ()) -> int:
        with self.lock:
            return self.conn.execute(sql, args).lastrowid or 0

    # ── settings ──
    def settings(self, guild_id: int) -> dict[str, Any]:
        rows = self._q("SELECT * FROM settings WHERE guild_id=?", (guild_id,))
        out = {k: d for k, (_, d) in SETTINGS.items()}
        if rows:
            out.update({k: rows[0][k] for k in SETTINGS if rows[0][k] is not None})
        return out

    def set_settings(self, guild_id: int, **values: Any) -> None:
        values = {k: v for k, v in values.items() if k in SETTINGS}
        if not values:
            return
        self._x("INSERT OR IGNORE INTO settings (guild_id) VALUES (?)", (guild_id,))
        self._x(f"UPDATE settings SET {', '.join(f'{k}=?' for k in values)} WHERE guild_id=?", (*values.values(), guild_id))

    def next_number(self, guild_id: int) -> int:
        with self.lock:
            self.conn.execute("INSERT OR IGNORE INTO settings (guild_id) VALUES (?)", (guild_id,))
            self.conn.execute("UPDATE settings SET counter = COALESCE(counter, 0) + 1 WHERE guild_id=?", (guild_id,))
            return int(self.conn.execute("SELECT counter FROM settings WHERE guild_id=?", (guild_id,)).fetchone()[0])

    def type_setting(self, guild_id: int, key: str) -> dict[str, Any]:
        rows = self._q("SELECT category_id, ping_role FROM type_settings WHERE guild_id=? AND type_key=?", (guild_id, key))
        return dict(rows[0]) if rows else {"category_id": None, "ping_role": None}

    def type_settings(self, guild_id: int) -> dict[str, dict[str, Any]]:
        return {r["type_key"]: {"category_id": r["category_id"], "ping_role": r["ping_role"]}
                for r in self._q("SELECT * FROM type_settings WHERE guild_id=?", (guild_id,))}

    def set_type(self, guild_id: int, key: str, category_id: int | None, ping_role: int | None) -> None:
        self._x("INSERT INTO type_settings (guild_id, type_key, category_id, ping_role) VALUES (?,?,?,?) "
                "ON CONFLICT(guild_id, type_key) DO UPDATE SET category_id=excluded.category_id, ping_role=excluded.ping_role",
                (guild_id, key, category_id, ping_role))

    def remove_type(self, guild_id: int, key: str) -> None:
        self._x("DELETE FROM type_settings WHERE guild_id=? AND type_key=?", (guild_id, key))

    # ── tickets ──
    @staticmethod
    def _ticket(row: sqlite3.Row | None) -> dict[str, Any] | None:
        if row is None:
            return None
        t = dict(row)
        for f in JSON_FIELDS:
            try:
                t[f] = json.loads(t[f]) if t[f] else ({} if f != "cleanup" else [])
            except (TypeError, json.JSONDecodeError):
                t[f] = {} if f != "cleanup" else []
        return t

    def create_ticket(self, *, guild_id: int, number: int, channel_id: int, user_id: int, type_key: str,
                      card: dict | None, member: dict | None) -> int:
        now = time.time()
        return self._x("INSERT INTO tickets (guild_id, number, channel_id, user_id, type_key, status, created_at, card, member, last_user_at) "
                       "VALUES (?,?,?,?,?,?,?,?,?,?)",
                       (guild_id, number, channel_id, user_id, type_key, "questions", now, json.dumps(card or {}), json.dumps(member or {}), now))

    def ticket(self, ticket_id: int) -> dict[str, Any] | None:
        rows = self._q("SELECT * FROM tickets WHERE id=?", (ticket_id,))
        return self._ticket(rows[0] if rows else None)

    def ticket_by_channel(self, channel_id: int) -> dict[str, Any] | None:
        rows = self._q("SELECT * FROM tickets WHERE channel_id=? AND status != 'deleted'", (channel_id,))
        return self._ticket(rows[0] if rows else None)

    def update(self, ticket_id: int, **values: Any) -> None:
        if not values:
            return
        vals = [json.dumps(v) if k in JSON_FIELDS else v for k, v in values.items()]
        self._x(f"UPDATE tickets SET {', '.join(f'{k}=?' for k in values)} WHERE id=?", (*vals, ticket_id))

    def open_ticket_for(self, guild_id: int, user_id: int, type_key: str) -> dict[str, Any] | None:
        rows = self._q("SELECT * FROM tickets WHERE guild_id=? AND user_id=? AND type_key=? AND status IN ('questions','open') "
                       "ORDER BY id DESC LIMIT 1", (guild_id, user_id, type_key))
        return self._ticket(rows[0] if rows else None)

    def last_closed_at(self, guild_id: int, user_id: int, type_key: str) -> float | None:
        rows = self._q("SELECT MAX(closed_at) AS t FROM tickets WHERE guild_id=? AND user_id=? AND type_key=? AND closed_at IS NOT NULL",
                       (guild_id, user_id, type_key))
        return rows[0]["t"] if rows else None

    def previous_count(self, guild_id: int, user_id: int) -> tuple[int, float | None]:
        rows = self._q("SELECT COUNT(*) AS n, MAX(created_at) AS last FROM tickets WHERE guild_id=? AND user_id=?", (guild_id, user_id))
        return (rows[0]["n"], rows[0]["last"]) if rows else (0, None)

    def by_status(self, status: str) -> list[dict[str, Any]]:
        return [self._ticket(r) for r in self._q("SELECT * FROM tickets WHERE status=?", (status,))]  # type: ignore[misc]

    # ── panels (custom heading/text, so the panel can be redrawn) ──
    def save_panel(self, message_id: int, guild_id: int, title: str | None, body: str | None) -> None:
        self._x("INSERT OR REPLACE INTO panels VALUES (?,?,?,?)", (message_id, guild_id, title, body))

    def panel(self, message_id: int) -> dict[str, Any]:
        rows = self._q("SELECT title, body FROM panels WHERE message_id=?", (message_id,))
        return dict(rows[0]) if rows else {"title": None, "body": None}

    # ── bans ──
    def ban(self, guild_id: int, user_id: int, reason: str, by: int) -> None:
        self._x("INSERT OR REPLACE INTO bans VALUES (?,?,?,?,?)", (guild_id, user_id, reason, by, time.time()))

    def unban(self, guild_id: int, user_id: int) -> bool:
        found = bool(self._q("SELECT 1 FROM bans WHERE guild_id=? AND user_id=?", (guild_id, user_id)))
        self._x("DELETE FROM bans WHERE guild_id=? AND user_id=?", (guild_id, user_id))
        return found

    def banned(self, guild_id: int, user_id: int) -> dict[str, Any] | None:
        rows = self._q("SELECT * FROM bans WHERE guild_id=? AND user_id=?", (guild_id, user_id))
        return dict(rows[0]) if rows else None

    # ── stats ──
    def stats(self, guild_id: int, since: float, staff_id: int | None = None) -> dict[str, Any]:
        base = "FROM tickets WHERE guild_id=? AND created_at>=?"
        args: tuple = (guild_id, since)
        total = self._q(f"SELECT COUNT(*) n, SUM(status IN ('closed','deleted')) closed, SUM(status IN ('questions','open')) open_, "
                        f"AVG(rating) rating, COUNT(rating) rated, AVG(first_response_at - summary_at) resp {base}", args)[0]
        by_type = self._q(f"SELECT type_key, COUNT(*) n {base} GROUP BY type_key ORDER BY n DESC", args)
        staff = self._q(f"SELECT closed_by id, COUNT(*) closed, AVG(rating) rating, COUNT(rating) rated {base} AND closed_by IS NOT NULL "
                        f"GROUP BY closed_by ORDER BY closed DESC LIMIT 10", args)
        out: dict[str, Any] = {"total": dict(total), "by_type": [dict(r) for r in by_type], "staff": [dict(r) for r in staff]}
        if staff_id:
            me = self._q(f"SELECT SUM(closed_by=?) closed, SUM(claimed_by=?) claimed, "
                         f"AVG(CASE WHEN closed_by=? THEN rating END) rating, COUNT(CASE WHEN closed_by=? THEN rating END) rated, "
                         f"AVG(CASE WHEN first_responder=? THEN first_response_at - summary_at END) resp, SUM(first_responder=?) answered {base}",
                         (staff_id, staff_id, staff_id, staff_id, staff_id, staff_id, *args))[0]
            out["me"] = dict(me)
        return out


db = Database()
