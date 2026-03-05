# AGENTS.md — AI Agent Guide for Memory Chat

This file is for AI coding agents (Cursor, Claude, Codex, etc.) working on this
project. Read it before making any changes.

---

## What this project is

A full-stack demo of **LangGraph's two-tier memory system**:
- **Short-term** — per-thread conversation state, persisted via `AsyncShallowPostgresSaver`
- **Long-term** — cross-thread user facts, stored in `InMemoryStore` via a `save_memory` tool

Stack: FastAPI + LangGraph backend (Python/uv), React + Vite + Tailwind frontend (TypeScript).

---

## Running the project

```bash
# Backend (from backend/)
export $(grep -v '^#' ../.env | xargs)
uv run serve                         # uvicorn on :8000 with reload

# Frontend (from frontend/)
npm run dev                          # Vite on :5173
```

The frontend proxies `/api` to `:8000` via Vite config.

---

## Environment variables

All secrets live in the root `.env`. Never commit this file.

```
OPENAI_API_KEY=...
DATABASE_URL=postgresql://user:pass@localhost:5432/dbname
JWT_SECRET=...
FRONTEND_URL=http://localhost:5173
```

---

## Database — two separate migration paths

This is the most important architectural constraint. There are **two independent
schema owners** and they must never be mixed.

### 1. App tables — owned by Alembic

```bash
cd backend
uv run alembic upgrade head          # apply all pending migrations
uv run alembic current               # check current revision
uv run alembic revision -m "..."     # scaffold a new migration
```

Migrations live in `backend/migrations/versions/`. Always write raw SQL via
`op.execute()` — we do not use SQLAlchemy ORM models.

| Revision | Tables created |
|----------|---------------|
| `0001`   | `app_users`, `app_threads` |
| `0002`   | `app_folders`, `app_folder_threads` |

### 2. Checkpoint tables — owned by LangGraph

```bash
cd backend
uv run setup-checkpointer            # runs AsyncShallowPostgresSaver.setup()
```

Tables: `checkpoints`, `checkpoint_blobs`, `checkpoint_writes`,
`checkpoint_migrations`. These are created and versioned by the
`langgraph-checkpoint-postgres` library itself.

**NEVER add these tables to an Alembic migration.** See `MEMORY_ARCHITECTURE.md`
for the full rationale.

### Recommended deploy order

```
1. uv run alembic upgrade head
2. uv run setup-checkpointer
3. uv run serve
```

---

## Version pins — do not loosen without review

The following packages are pinned exactly because schema changes or breaking API
changes can ship in minor versions without warning:

```toml
"langchain==1.2.10"
"langchain-core==1.2.17"
"langchain-openai==1.1.10"
"langgraph==1.0.10"
"langgraph-checkpoint-postgres==3.0.4"   # checkpoint schema: 8 revisions (v=0..7)
```

When upgrading `langgraph-checkpoint-postgres`, run `uv run setup-checkpointer`
on a staging DB first and inspect the BEFORE/AFTER diff before promoting to
production.

---

## Key files

```
backend/
  app/
    main.py          FastAPI app + all routes (auth, threads, folders, chat, memories)
    agent.py         LangGraph graph, save_memory tool, checkpointer singleton
    database.py      psycopg3 helpers for app_* tables; calls alembic on startup
    auth.py          Dummy-user login (Alice/Bob/Jeff) + JWT creation/verification
    models.py        Pydantic request/response models
  migrations/
    env.py           Alembic env — reads DATABASE_URL, converts to psycopg3 dialect
    versions/        Migration files (raw SQL via op.execute)
  scripts/
    setup_checkpointer.py   Standalone script to run LangGraph setup() with audit output
  alembic.ini        Alembic config (no hardcoded URL)

frontend/
  src/
    api.ts           All typed fetch helpers + SSE stream
    types.ts         Shared TypeScript interfaces
    components/
      Sidebar.tsx    Folders + thread history + memories (main navigation)
      ChatPane.tsx   Streaming chat, SSE token handling, memory toasts
      Login.tsx      User-picker cards (Alice / Bob / Jeff)
      ChatApp.tsx    Layout shell

schema.drawio              Full ER diagram (open in draw.io or app.diagrams.net)
MEMORY_ARCHITECTURE.md     Deep dive: checkpointer vs store, shallow vs full saver
OPTIMISTIC_LOCKING.md      Design doc: multi-tab conflict detection (not yet implemented)
```

---

## Auth model

Three hardcoded dummy users in `backend/app/auth.py`:

| Username | ID prefix |
|----------|-----------|
| `alice`  | `user-alice-0001` |
| `bob`    | `user-bob-0001`   |
| `jeff`   | `user-jeff-0001`  |

Login via `POST /api/auth/login` with `{ "username": "alice" }`. Returns a JWT.
All subsequent requests carry `Authorization: Bearer <token>`.

---

## Database schema summary

```
app_users ──< app_threads ──< app_folder_threads >── app_folders
    │                                                      │
    └──────────────────────────────────────────────────────┘
              (user_id FK on every table)

app_threads.id ··· checkpoints.thread_id        (logical, no DB FK)
app_threads.id ··· checkpoint_blobs.thread_id   (logical, no DB FK)
app_threads.id ··· checkpoint_writes.thread_id  (logical, no DB FK)
```

Soft-delete pattern:
- `app_folders.deleted_at` — folder soft delete
- `app_folder_threads.removed_at` — association soft remove
- All queries filter `WHERE deleted_at IS NULL` / `WHERE removed_at IS NULL`

---

## What is NOT yet implemented

- **Optimistic locking** for multi-tab conflict detection — full spec in
  `OPTIMISTIC_LOCKING.md`. Involves `checkpoint_id` token on `ChatRequest` and
  a 409 response path.
- **Durable long-term memory** — `InMemoryStore` resets on server restart.
  Swap for `AsyncPostgresStore` in `agent.py` for production.

---

## Things to never do

- Do not add `checkpoints`, `checkpoint_blobs`, `checkpoint_writes`, or
  `checkpoint_migrations` to any Alembic migration.
- Do not loosen the exact version pins on LangGraph/LangChain packages without
  reviewing the changelog and testing against staging.
- Do not commit `.env` — it contains real secrets.
- Do not hard-delete rows from `app_folders` or `app_folder_threads` — use the
  soft-delete pattern (`deleted_at` / `removed_at`).
- Do not call `alembic --autogenerate` — we use raw SQL migrations, not
  SQLAlchemy ORM models, so autogenerate produces empty files.
