"""folders – app_folders and app_folder_threads

Revision ID: 0002
Revises: 0001
Create Date: 2026-03-05
"""

from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE IF NOT EXISTS app_folders (
            id          TEXT PRIMARY KEY,
            user_id     TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
            name        TEXT NOT NULL,
            color       TEXT,
            created_at  TIMESTAMPTZ DEFAULT NOW(),
            updated_at  TIMESTAMPTZ DEFAULT NOW(),
            deleted_at  TIMESTAMPTZ
        )
    """)

    op.execute("""
        CREATE INDEX IF NOT EXISTS idx_app_folders_user_id
            ON app_folders(user_id)
            WHERE deleted_at IS NULL
    """)

    op.execute("""
        CREATE TABLE IF NOT EXISTS app_folder_threads (
            id          TEXT PRIMARY KEY,
            folder_id   TEXT NOT NULL REFERENCES app_folders(id) ON DELETE CASCADE,
            thread_id   TEXT NOT NULL REFERENCES app_threads(id) ON DELETE CASCADE,
            user_id     TEXT NOT NULL REFERENCES app_users(id)   ON DELETE CASCADE,
            added_at    TIMESTAMPTZ DEFAULT NOW(),
            removed_at  TIMESTAMPTZ
        )
    """)

    op.execute("""
        CREATE UNIQUE INDEX IF NOT EXISTS uq_folder_thread_active
            ON app_folder_threads(folder_id, thread_id)
            WHERE removed_at IS NULL
    """)

    op.execute("""
        CREATE INDEX IF NOT EXISTS idx_aft_folder
            ON app_folder_threads(folder_id)
            WHERE removed_at IS NULL
    """)

    op.execute("""
        CREATE INDEX IF NOT EXISTS idx_aft_thread
            ON app_folder_threads(thread_id)
            WHERE removed_at IS NULL
    """)

    op.execute("""
        CREATE INDEX IF NOT EXISTS idx_aft_user
            ON app_folder_threads(user_id)
            WHERE removed_at IS NULL
    """)


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS app_folder_threads")
    op.execute("DROP TABLE IF EXISTS app_folders")
