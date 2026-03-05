# Memory Chat

A minimal showcase of **LangGraph's two-tier memory system** wrapped in a modern React chat UI.

```
┌────────────────────────────────────────────────────────────────┐
│  React + Tailwind  (Vite dev server :5173)                     │
│                                                                 │
│  ┌─────────────────────┐   ┌──────────────────────────────┐   │
│  │  Sidebar            │   │  Chat pane                   │   │
│  │  • Folders          │   │  • Streaming tokens (SSE)    │   │
│  │  • Thread history   │   │  • Memory-save toast         │   │
│  │  • Memories tab     │   │                              │   │
│  │  • Collapsible      │   │                              │   │
│  └─────────────────────┘   └──────────────────────────────┘   │
└────────────────────────────────────────────────────────────────┘
                   │ proxy /api → :8000
┌────────────────────────────────────────────────────────────────┐
│  FastAPI  (uvicorn :8000)                                      │
│                                                                 │
│  POST /api/auth/login           — dummy-user login → JWT      │
│  GET  /api/threads              — list user's threads         │
│  POST /api/threads              — create thread               │
│  POST /api/chat/{id}            — streaming chat (SSE)        │
│  GET  /api/memories             — list long-term memories     │
│  GET/POST /api/folders          — folder CRUD                 │
│  PATCH/DELETE /api/folders/{id} — rename / soft-delete        │
│  GET/POST/DELETE /api/folders/{id}/threads — thread↔folder   │
└────────────────────────────────────────────────────────────────┘
                   │
┌────────────────────────────────────────────────────────────────┐
│  LangGraph Agent                                               │
│                                                                 │
│  Short-term memory  ──► AsyncShallowPostgresSaver (per thread)│
│  Long-term memory   ──► InMemoryStore (cross-thread, per user)│
│                                                                 │
│  Tools: save_memory — called by the LLM when it learns        │
│         something important about the user                     │
└────────────────────────────────────────────────────────────────┘
                   │
         PostgreSQL (your DATABASE_URL)
```

---

## Prerequisites

| Tool | Min version |
|------|-------------|
| Python | 3.10 |
| uv | latest (`pip install uv`) |
| Node.js | 20 |
| PostgreSQL | 14 |

---

## 1 · Environment variables

Copy and edit the root `.env`:

```bash
OPENAI_API_KEY=sk-...
DATABASE_URL=postgresql://user:password@localhost:5432/yourdb
JWT_SECRET=some-long-random-string
FRONTEND_URL=http://localhost:5173
```

---

## 2 · Database migrations (Alembic)

Schema is managed by **Alembic**. Migrations live in `backend/migrations/versions/`.

### First-time setup / running migrations manually

```bash
cd backend
export $(grep -v '^#' ../.env | xargs)   # load DATABASE_URL into shell

# Apply all pending migrations (creates tables on a fresh DB):
uv run alembic upgrade head
```

### Check current state

```bash
# Which revision is the DB at right now?
uv run alembic current

# Full migration history:
uv run alembic history --verbose
```

### Create a new migration

Whenever you need to add or alter a table, create a new revision file:

```bash
# Auto-generate a blank revision:
uv run alembic revision -m "add_some_column"

# The new file appears in backend/migrations/versions/.
# Edit its upgrade() and downgrade() functions, then apply:
uv run alembic upgrade head
```

Because our migrations use raw SQL via `op.execute()` (no SQLAlchemy ORM models),
the `--autogenerate` flag will produce an empty migration. Always write the SQL
yourself inside the generated file.

### Roll back one revision

```bash
uv run alembic downgrade -1
```

### Roll back to a specific revision

```bash
uv run alembic downgrade 0001
```

### Roll back everything (back to empty DB)

```bash
uv run alembic downgrade base
```

### Stamp without running SQL (e.g. an existing DB)

If your database already has the tables but no `alembic_version` row (e.g. from
the old inline-DDL approach), stamp it to the current head so Alembic knows it
is up to date:

```bash
uv run alembic stamp head
```

### Migrations at server startup

`init_db()` in `backend/app/database.py` calls `alembic upgrade head`
automatically every time the FastAPI app starts. This means:

- **Fresh database** → all migrations run, tables are created.
- **Already up to date** → Alembic is a no-op (< 1 ms).
- **New migration added** → deploying the new code automatically applies it.

### Migration history

| Revision | Description |
|----------|-------------|
| `0001`   | `app_users`, `app_threads` |
| `0002`   | `app_folders`, `app_folder_threads` (soft-delete, partial indexes) |

---

## 3 · Checkpointer tables (LangGraph-owned)

LangGraph manages its own tables (`checkpoints`, `checkpoint_blobs`,
`checkpoint_writes`, `checkpoint_migrations`) through its own internal
migration system — completely separate from Alembic. **Never include these
tables in an Alembic revision.**

### Run the checkpointer setup script

```bash
cd backend
export $(grep -v '^#' ../.env | xargs)

uv run setup-checkpointer
```

The script:
1. Prints a **BEFORE** snapshot of `checkpoint_migrations` — every revision
   already applied, by version number.
2. Calls `AsyncShallowPostgresSaver.setup()`, which is fully idempotent: it
   only applies revisions not yet recorded.
3. Prints an **AFTER** snapshot so you can see exactly what changed.

Example output (already up to date):

```
============================================================
LangGraph checkpointer setup
DB : postgresql://****@localhost:5432/postgres
============================================================

BEFORE: 8 migration(s) already applied:
  [v=0] … [v=7]

Running AsyncShallowPostgresSaver.setup() …
setup() completed.

AFTER : 8 migration(s) recorded:
  [v=0] … [v=7]

  ✓ No new migrations — schema was already up to date.
```

### Recommended deploy order

```
1. uv run alembic upgrade head        # app_* tables (Alembic-owned)
2. uv run setup-checkpointer          # checkpoint* tables (LangGraph-owned)
3. start the app (uv run serve)        # setup() is also called here — idempotent
```

Running steps 1 and 2 before starting the app means you have a full audit
trail and can abort before any traffic is served if something looks unexpected.

### Upgrading `langgraph-checkpoint-postgres`

The checkpoint schema is controlled by the library version pinned in
`pyproject.toml`. Before bumping that pin:

1. Read the LangGraph changelog for schema changes.
2. Run `uv run setup-checkpointer` on a **staging** database first and inspect
   which new `v=N` rows appear in the AFTER snapshot.
3. Only promote to production once you have verified the new migrations are
   safe and reversible (LangGraph does not currently support downgrade).

---

## 3 · Start the backend

```bash
cd backend
export $(grep -v '^#' ../.env | xargs)

uv run serve
# or: uv run uvicorn app.main:app --reload --port 8000
```

On first boot the app:
- Runs `alembic upgrade head` (creates all app tables if they don't exist)
- Calls `checkpointer.setup()` which creates LangGraph's checkpoint tables

---

## 4 · Start the frontend

```bash
cd frontend
npm install   # first time only
npm run dev
```

Open **http://localhost:5173** and sign in as **Alice**, **Bob**, or **Jeff**.

---

## Memory architecture

### Short-term (in-thread) — `AsyncShallowPostgresSaver`

Every message exchanged within a conversation is check-pointed to PostgreSQL by
LangGraph's `AsyncShallowPostgresSaver`. Only the **latest checkpoint** per
thread is kept (no time-travel history), which keeps the `checkpoints` and
`checkpoint_blobs` tables bounded. If the server restarts, a thread's full
history is transparently reloaded from the database on the next request.

### Long-term (cross-thread) — `InMemoryStore`

The agent is given a `save_memory` tool. Whenever the LLM detects something
worth remembering (the user's name, preferences, occupation, etc.) it calls that
tool. Facts are stored in `InMemoryStore` under the namespace `("users", user_id)`
and injected into the system prompt of **every future conversation** with that
user, regardless of thread.

> **To make long-term memory survive server restarts**, swap `InMemoryStore` for
> `AsyncPostgresStore` in `backend/app/agent.py`. The rest of the code is identical.

See [MEMORY_ARCHITECTURE.md](MEMORY_ARCHITECTURE.md) for a deep dive.

---

## Project layout

```
history-memory/
├── .env                             # root secrets (backend reads these)
├── README.md
├── MEMORY_ARCHITECTURE.md           # deep-dive on LangGraph memory
├── backend/
│   ├── pyproject.toml               # uv-managed Python project
│   ├── alembic.ini                  # Alembic configuration
│   ├── migrations/
│   │   ├── env.py                   # Alembic env (reads DATABASE_URL)
│   │   └── versions/
│   │       ├── 20260305_0001_initial.py    # app_users, app_threads
│   │       └── 20260305_0002_folders.py    # app_folders, app_folder_threads
│   └── app/
│       ├── main.py                  # FastAPI app + lifespan + all routes
│       ├── agent.py                 # LangGraph graph, nodes, memory tools
│       ├── auth.py                  # dummy-user login + JWT
│       ├── database.py              # DB helpers (psycopg3); runs migrations on startup
│       └── models.py                # Pydantic request/response models
└── frontend/
    ├── package.json
    └── src/
        ├── App.tsx                  # auth gate
        ├── api.ts                   # typed fetch helpers + SSE stream
        ├── types.ts                 # shared TypeScript types
        └── components/
            ├── Login.tsx            # user-picker (Alice / Bob / Jeff)
            ├── ChatApp.tsx          # layout shell
            ├── Sidebar.tsx          # folders, thread history, memories
            └── ChatPane.tsx         # streaming chat + memory toasts
```
