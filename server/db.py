"""SQLite database helpers for Open Council."""
from __future__ import annotations

import os
import sqlite3
from pathlib import Path
from typing import Any

DEFAULT_DB_PATH = Path(__file__).resolve().parent.parent / "data" / "open_council.db"


def get_db_path() -> Path:
    env_path = os.environ.get("OPEN_COUNCIL_DB")
    if env_path:
        return Path(env_path)
    return DEFAULT_DB_PATH


def get_connection() -> sqlite3.Connection:
    db_path = get_db_path()
    conn = sqlite3.connect(str(db_path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def db_exists() -> bool:
    return get_db_path().is_file()


def get_table_counts(conn: sqlite3.Connection) -> dict[str, int]:
    cur = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    )
    tables = [row["name"] for row in cur.fetchall()]
    counts: dict[str, int] = {}
    for table in sorted(tables):
        # Skip FTS internal shadow tables
        if any(table.endswith(suf) for suf in ("_data", "_idx", "_content", "_docsize", "_config")):
            continue
        try:
            row = conn.execute(f'SELECT COUNT(*) AS c FROM "{table}"').fetchone()
            counts[table] = int(row["c"]) if row else 0
        except sqlite3.Error:
            counts[table] = 0
    return counts


def get_table_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    try:
        rows = conn.execute(f'PRAGMA table_info("{table}")').fetchall()
        return {row["name"] for row in rows}
    except sqlite3.Error:
        return set()


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any]:
    if row is None:
        return {}
    return dict(row)
