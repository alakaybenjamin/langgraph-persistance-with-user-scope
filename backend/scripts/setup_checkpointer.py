"""
Standalone script: initialise (or verify) LangGraph's checkpointer tables.

Usage
-----
    cd backend
    export $(grep -v '^#' ../.env | xargs)
    uv run setup-checkpointer          # via pyproject.toml script entry
    # or directly:
    uv run python scripts/setup_checkpointer.py

What it does
------------
1. Connects to the database specified by DATABASE_URL.
2. Reads the current contents of `checkpoint_migrations` (if it exists) so you
   can see exactly what has already been applied — the BEFORE snapshot.
3. Calls AsyncShallowPostgresSaver.setup(), which is idempotent: it only runs
   revisions that are not yet recorded in `checkpoint_migrations`.
4. Reads `checkpoint_migrations` again and prints the AFTER snapshot, showing
   any new rows that were inserted.

Nothing is changed if the schema is already up to date.
This script is safe to run multiple times.

Why a separate script?
----------------------
LangGraph owns its checkpoint tables; Alembic owns the app_* tables.
Running this script independently (e.g. as a pre-deploy step) keeps the two
migration paths clearly separated and gives you a full audit trail before the
app process starts.
"""

import asyncio
import os
import sys

import psycopg
from psycopg.rows import dict_row

# Allow running from the backend/ directory without installing the package.
sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

from dotenv import load_dotenv

load_dotenv(os.path.join(os.path.dirname(__file__), "..", "..", ".env"))

from langgraph.checkpoint.postgres.aio import AsyncShallowPostgresSaver

DATABASE_URL = os.environ.get("DATABASE_URL", "")


async def _read_migrations(conn) -> list[dict]:
    """Return current rows from checkpoint_migrations, or [] if the table doesn't exist yet."""
    try:
        rows = await (
            await conn.execute(
                "SELECT * FROM checkpoint_migrations ORDER BY v ASC"
            )
        ).fetchall()
        return list(rows)
    except psycopg.errors.UndefinedTable:
        return []


async def main() -> None:
    if not DATABASE_URL:
        print("ERROR: DATABASE_URL environment variable is not set.", file=sys.stderr)
        sys.exit(1)

    print("=" * 60)
    print("LangGraph checkpointer setup")
    print(f"DB : {_redact(DATABASE_URL)}")
    print("=" * 60)

    # ── BEFORE snapshot ────────────────────────────────────────────
    async with await psycopg.AsyncConnection.connect(
        DATABASE_URL, row_factory=dict_row
    ) as probe:
        before = await _read_migrations(probe)

    if before:
        print(f"\nBEFORE: {len(before)} migration(s) already applied:")
        for row in before:
            print(f"  [v={row['v']}]")
    else:
        print("\nBEFORE: checkpoint_migrations table does not exist yet (fresh install).")

    # ── Run setup() ────────────────────────────────────────────────
    print("\nRunning AsyncShallowPostgresSaver.setup() …")
    async with AsyncShallowPostgresSaver.from_conn_string(DATABASE_URL) as checkpointer:
        await checkpointer.setup()
    print("setup() completed.")

    # ── AFTER snapshot ─────────────────────────────────────────────
    async with await psycopg.AsyncConnection.connect(
        DATABASE_URL, row_factory=dict_row
    ) as probe:
        after = await _read_migrations(probe)

    print(f"\nAFTER : {len(after)} migration(s) recorded:")
    for row in after:
        print(f"  [v={row['v']}]")

    new_rows = [r for r in after if r not in before]
    if new_rows:
        print(f"\n  ✓ {len(new_rows)} new migration(s) applied this run.")
    else:
        print("\n  ✓ No new migrations — schema was already up to date.")

    print("\nDone.\n")


def _redact(url: str) -> str:
    """Hide the password in the printed URL."""
    import re
    return re.sub(r"(?<=://)[^@]+@", "****@", url)


def main_sync() -> None:
    """Synchronous entry point for the `uv run setup-checkpointer` script."""
    asyncio.run(main())


if __name__ == "__main__":
    main_sync()
