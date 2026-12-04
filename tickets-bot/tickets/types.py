"""Ticket types + questions (from ticket-types.json) and the checks for each kind of answer."""
from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .config import config

log = logging.getLogger("tickets.types")
KINDS = {"text", "number", "link", "invite", "attachment", "user", "handle"}
KEY_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,18}[a-z0-9]$")

HINTS = {
    "text": "Type your answer below.",
    "number": "Answer with a number.",
    "link": "Paste a link (https://…).",
    "invite": "Paste a discord.gg invite link.",
    "attachment": "Upload a screenshot or file, or paste a link.",
    "user": "Mention them or paste their user ID.",
    "handle": "Type your handle, for example `nova`.",
}


@dataclass(frozen=True)
class Question:
    id: str
    text: str
    kind: str = "text"
    optional: bool = False
    max: int = 1000


@dataclass(frozen=True)
class TicketType:
    key: str
    label: str
    emoji: str
    description: str
    color: int
    questions: tuple[Question, ...] = field(default_factory=tuple)

    @property
    def title(self) -> str:
        return f"{self.emoji} {self.label}"


def _color(value: Any) -> int:
    try:
        return int(str(value).lstrip("#"), 16)
    except (TypeError, ValueError):
        return 0x7C4DFF


def parse_types(raw: dict) -> dict[str, TicketType]:
    out: dict[str, TicketType] = {}
    for t in (raw.get("types") or [])[:25]:
        key = str(t.get("key", "")).strip().lower()
        if not KEY_RE.match(key) or key in out:
            log.warning("skipping ticket type with a bad or duplicate key: %r", key)
            continue
        questions: list[Question] = []
        seen: set[str] = set()
        for i, q in enumerate((t.get("questions") or [])[:8]):
            qid = str(q.get("id") or f"q{i + 1}")[:30]
            if qid in seen or not str(q.get("text", "")).strip():
                continue
            seen.add(qid)
            kind = q.get("kind", "text") if q.get("kind", "text") in KINDS else "text"
            questions.append(Question(qid, str(q["text"]).strip()[:300], kind, bool(q.get("optional")), int(q.get("max") or 1000)))
        out[key] = TicketType(key, str(t.get("label") or key.title())[:40], str(t.get("emoji") or "🎫")[:8],
                              str(t.get("description") or "")[:100], _color(t.get("color")), tuple(questions))
    return out


def load_types(path: Path | None = None) -> dict[str, TicketType]:
    path = path or config.types_file
    try:
        return parse_types(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, json.JSONDecodeError) as exc:
        log.error("could not read %s: %s", path, exc)
        return {}


_TYPES: dict[str, TicketType] = load_types()


def all_types() -> dict[str, TicketType]:
    return _TYPES


def get_type(key: str | None) -> TicketType | None:
    return _TYPES.get(key or "")


def reload_types() -> dict[str, TicketType]:
    global _TYPES
    _TYPES = load_types()
    return _TYPES


# ── answers ──────────────────────────────────────────────────────────────
URL_RE = re.compile(r"https?://\S+", re.I)
INVITE_RE = re.compile(r"(?:https?://)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com/invite)/[\w-]+", re.I)
NUMBER_RE = re.compile(r"^\s*~?\s*\d[\d.,\s']*\s*[kKmM]?\s*\+?\s*(?:members?)?\s*$")
USER_RE = re.compile(r"<@!?(\d{15,21})>|\b(\d{17,21})\b")
HANDLE_URL_RE = re.compile(r"/u/([a-z0-9-]{3,32})", re.I)
SKIP_WORDS = {"skip", "-", "none", "n/a", "na", "no"}


def check_answer(q: Question, content: str, files: list[str]) -> tuple[bool, dict[str, Any] | str]:
    """(True, answer) or (False, hint). An answer is {"text": str, "files": [urls]}."""
    text = (content or "").strip()
    if q.optional and not files and text.lower() in SKIP_WORDS:
        return True, {"text": "", "files": [], "skipped": True}
    if len(text) > q.max:
        return False, f"That's a bit long. Keep it under {q.max} characters."
    if q.kind == "attachment":
        if files or URL_RE.search(text):
            return True, {"text": text, "files": files}
        return False, "Upload a screenshot or file, or paste a link to it."
    if not text and not files:
        return False, HINTS.get(q.kind, HINTS["text"])
    if q.kind == "number" and not NUMBER_RE.match(text):
        return False, "Answer with a number, for example `1200`."
    if q.kind == "link" and not URL_RE.search(text):
        return False, "Paste a full link starting with https://"
    if q.kind == "invite" and not INVITE_RE.search(text):
        return False, "Paste a Discord invite, like `discord.gg/yourserver`."
    if q.kind == "user":
        m = USER_RE.search(text)
        if not m:
            return False, "Mention them (`@name`) or paste their user ID."
        return True, {"text": text, "files": files, "user_id": m.group(1) or m.group(2)}
    if q.kind == "handle":
        m = HANDLE_URL_RE.search(text)
        handle = (m.group(1) if m else text.lstrip("@").split()[0] if text.split() else "").lower()
        if text.lower() in SKIP_WORDS:
            return True, {"text": "none", "files": files}
        return True, {"text": text, "files": files, "handle": handle[:32]}
    return True, {"text": text, "files": files}
