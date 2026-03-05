"""
PostgreSQL helpers for users, threads, and folder metadata.
LangGraph's checkpointer handles its own tables; this module
manages the application-level tables.

Schema is managed via Alembic (see backend/migrations/). On startup,
`init_db()` runs `alembic upgrade head` so the schema is always current.
"""
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import psycopg
from psycopg.rows import dict_row
from alembic.config import Config as AlembicConfig
from alembic import command as alembic_command

DATABASE_URL = os.getenv("DATABASE_URL", "")

# Root of the backend package (one level up from this file)
_BACKEND_DIR = Path(__file__).resolve().parent.parent


def _run_migrations() -> None:
    """Run `alembic upgrade head` synchronously (called once at startup)."""
    cfg = AlembicConfig(_BACKEND_DIR / "alembic.ini")
    # Override the script location to an absolute path so it works regardless
    # of the current working directory.
    cfg.set_main_option("script_location", str(_BACKEND_DIR / "migrations"))
    cfg.set_main_option(
        "sqlalchemy.url",
        DATABASE_URL.replace("postgresql://", "postgresql+psycopg://", 1),
    )
    alembic_command.upgrade(cfg, "head")


async def init_db() -> None:
    """Apply all pending Alembic migrations then return."""
    _run_migrations()


async def upsert_user(
    google_sub: str,
    email: str,
    name: str,
    picture: Optional[str],
    user_id: Optional[str] = None,
) -> dict:
    async with await psycopg.AsyncConnection.connect(
        DATABASE_URL, row_factory=dict_row
    ) as conn:
        row = await (
            await conn.execute(
                "SELECT * FROM app_users WHERE google_sub = %s", (google_sub,)
            )
        ).fetchone()

        if row:
            await conn.execute(
                "UPDATE app_users SET name=%s, picture=%s WHERE id=%s",
                (name, picture, row["id"]),
            )
            await conn.commit()
            row["name"] = name
            row["picture"] = picture
            return row

        # Use the supplied id (dummy users) or generate a fresh one (real OAuth users).
        new_id = user_id or str(uuid.uuid4())
        await conn.execute(
            "INSERT INTO app_users (id, google_sub, email, name, picture) VALUES (%s, %s, %s, %s, %s)",
            (new_id, google_sub, email, name, picture),
        )
        await conn.commit()
        return {"id": new_id, "google_sub": google_sub, "email": email, "name": name, "picture": picture}


async def create_thread(user_id: str, title: str = "New Conversation") -> dict:
    thread_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    async with await psycopg.AsyncConnection.connect(
        DATABASE_URL, row_factory=dict_row
    ) as conn:
        await conn.execute(
            "INSERT INTO app_threads (id, user_id, title, created_at, updated_at) VALUES (%s, %s, %s, %s, %s)",
            (thread_id, user_id, title, now, now),
        )
        await conn.commit()
    return {"id": thread_id, "user_id": user_id, "title": title, "created_at": now, "updated_at": now}


async def list_threads(user_id: str) -> list[dict]:
    async with await psycopg.AsyncConnection.connect(
        DATABASE_URL, row_factory=dict_row
    ) as conn:
        rows = await (
            await conn.execute(
                "SELECT * FROM app_threads WHERE user_id = %s ORDER BY updated_at DESC",
                (user_id,),
            )
        ).fetchall()
    return list(rows)


async def get_thread(thread_id: str, user_id: str) -> Optional[dict]:
    async with await psycopg.AsyncConnection.connect(
        DATABASE_URL, row_factory=dict_row
    ) as conn:
        row = await (
            await conn.execute(
                "SELECT * FROM app_threads WHERE id = %s AND user_id = %s",
                (thread_id, user_id),
            )
        ).fetchone()
    return row


async def delete_thread(thread_id: str, user_id: str) -> bool:
    async with await psycopg.AsyncConnection.connect(DATABASE_URL) as conn:
        result = await conn.execute(
            "DELETE FROM app_threads WHERE id = %s AND user_id = %s",
            (thread_id, user_id),
        )
        await conn.commit()
        return result.rowcount > 0


async def touch_thread(thread_id: str, title: Optional[str] = None) -> None:
    """Update updated_at (and optionally title) on message activity."""
    async with await psycopg.AsyncConnection.connect(DATABASE_URL) as conn:
        if title:
            await conn.execute(
                "UPDATE app_threads SET updated_at=NOW(), title=%s WHERE id=%s",
                (title, thread_id),
            )
        else:
            await conn.execute(
                "UPDATE app_threads SET updated_at=NOW() WHERE id=%s",
                (thread_id,),
            )
        await conn.commit()


# ---------------------------------------------------------------------------
# Folder CRUD
# ---------------------------------------------------------------------------

async def create_folder(user_id: str, name: str, color: Optional[str] = None) -> dict:
    folder_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    async with await psycopg.AsyncConnection.connect(
        DATABASE_URL, row_factory=dict_row
    ) as conn:
        await conn.execute(
            """
            INSERT INTO app_folders (id, user_id, name, color, created_at, updated_at)
            VALUES (%s, %s, %s, %s, %s, %s)
            """,
            (folder_id, user_id, name, color, now, now),
        )
        await conn.commit()
    return {"id": folder_id, "user_id": user_id, "name": name, "color": color,
            "created_at": now, "updated_at": now, "deleted_at": None}


async def list_folders(user_id: str) -> list[dict]:
    async with await psycopg.AsyncConnection.connect(
        DATABASE_URL, row_factory=dict_row
    ) as conn:
        rows = await (
            await conn.execute(
                """
                SELECT * FROM app_folders
                WHERE user_id = %s AND deleted_at IS NULL
                ORDER BY created_at ASC
                """,
                (user_id,),
            )
        ).fetchall()
    return list(rows)


async def rename_folder(folder_id: str, user_id: str, name: str) -> Optional[dict]:
    async with await psycopg.AsyncConnection.connect(
        DATABASE_URL, row_factory=dict_row
    ) as conn:
        row = await (
            await conn.execute(
                """
                UPDATE app_folders
                SET name = %s, updated_at = NOW()
                WHERE id = %s AND user_id = %s AND deleted_at IS NULL
                RETURNING *
                """,
                (name, folder_id, user_id),
            )
        ).fetchone()
        await conn.commit()
    return row


async def delete_folder(folder_id: str, user_id: str) -> bool:
    """Soft-delete the folder; associations are cascaded via ON DELETE CASCADE
    on the folder_id FK — no extra work needed here."""
    async with await psycopg.AsyncConnection.connect(DATABASE_URL) as conn:
        result = await conn.execute(
            """
            UPDATE app_folders
            SET deleted_at = NOW()
            WHERE id = %s AND user_id = %s AND deleted_at IS NULL
            """,
            (folder_id, user_id),
        )
        await conn.commit()
        return result.rowcount > 0


# ---------------------------------------------------------------------------
# Folder ↔ Thread associations
# ---------------------------------------------------------------------------

async def add_thread_to_folder(
    folder_id: str, thread_id: str, user_id: str
) -> dict:
    assoc_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    async with await psycopg.AsyncConnection.connect(
        DATABASE_URL, row_factory=dict_row
    ) as conn:
        # Reactivate a previously removed association if one exists.
        row = await (
            await conn.execute(
                """
                UPDATE app_folder_threads
                SET removed_at = NULL, added_at = %s
                WHERE folder_id = %s AND thread_id = %s AND removed_at IS NOT NULL
                RETURNING *
                """,
                (now, folder_id, thread_id),
            )
        ).fetchone()
        if not row:
            await conn.execute(
                """
                INSERT INTO app_folder_threads
                    (id, folder_id, thread_id, user_id, added_at)
                VALUES (%s, %s, %s, %s, %s)
                """,
                (assoc_id, folder_id, thread_id, user_id, now),
            )
            row = {
                "id": assoc_id,
                "folder_id": folder_id,
                "thread_id": thread_id,
                "user_id": user_id,
                "added_at": now,
                "removed_at": None,
            }
        await conn.commit()
    return dict(row)


async def remove_thread_from_folder(
    folder_id: str, thread_id: str, user_id: str
) -> bool:
    """Soft-remove the association (sets removed_at = NOW())."""
    async with await psycopg.AsyncConnection.connect(DATABASE_URL) as conn:
        result = await conn.execute(
            """
            UPDATE app_folder_threads
            SET removed_at = NOW()
            WHERE folder_id = %s AND thread_id = %s AND user_id = %s
              AND removed_at IS NULL
            """,
            (folder_id, thread_id, user_id),
        )
        await conn.commit()
        return result.rowcount > 0


async def list_threads_in_folder(folder_id: str, user_id: str) -> list[dict]:
    """Return full thread rows for all active associations in a folder."""
    async with await psycopg.AsyncConnection.connect(
        DATABASE_URL, row_factory=dict_row
    ) as conn:
        rows = await (
            await conn.execute(
                """
                SELECT t.*
                FROM app_threads t
                JOIN app_folder_threads aft
                  ON aft.thread_id = t.id
                WHERE aft.folder_id = %s
                  AND aft.user_id   = %s
                  AND aft.removed_at IS NULL
                ORDER BY aft.added_at DESC
                """,
                (folder_id, user_id),
            )
        ).fetchall()
    return list(rows)


async def list_folders_for_thread(thread_id: str, user_id: str) -> list[dict]:
    """Return folder rows that contain the given thread (active only)."""
    async with await psycopg.AsyncConnection.connect(
        DATABASE_URL, row_factory=dict_row
    ) as conn:
        rows = await (
            await conn.execute(
                """
                SELECT f.*
                FROM app_folders f
                JOIN app_folder_threads aft
                  ON aft.folder_id = f.id
                WHERE aft.thread_id = %s
                  AND aft.user_id   = %s
                  AND aft.removed_at  IS NULL
                  AND f.deleted_at    IS NULL
                ORDER BY f.created_at ASC
                """,
                (thread_id, user_id),
            )
        ).fetchall()
    return list(rows)
