"""initial – app_users and app_threads

Revision ID: 0001
Revises:
Create Date: 2026-03-05
"""

from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE IF NOT EXISTS app_users (
            id          TEXT PRIMARY KEY,
            google_sub  TEXT UNIQUE NOT NULL,
            email       TEXT NOT NULL,
            name        TEXT NOT NULL,
            picture     TEXT,
            created_at  TIMESTAMPTZ DEFAULT NOW()
        )
    """)

    op.execute("""
        CREATE TABLE IF NOT EXISTS app_threads (
            id          TEXT PRIMARY KEY,
            user_id     TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
            title       TEXT NOT NULL DEFAULT 'New Conversation',
            created_at  TIMESTAMPTZ DEFAULT NOW(),
            updated_at  TIMESTAMPTZ DEFAULT NOW()
        )
    """)

    op.execute("""
        CREATE INDEX IF NOT EXISTS idx_app_threads_user_id
            ON app_threads(user_id)
    """)


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS app_threads")
    op.execute("DROP TABLE IF EXISTS app_users")
