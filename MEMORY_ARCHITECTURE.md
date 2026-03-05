# LangGraph Memory Architecture

A deep-dive into how LangGraph implements short-term and long-term memory,
based on hands-on exploration of this codebase and the live PostgreSQL data.

---

## The Core Mental Model

LangGraph memory is not one thing — it is two orthogonal concerns:

```
                        SCOPE
                ┌───────────┬────────────────┐
                │ Per-thread│  Cross-thread  │
  DURABILITY ───┼───────────┼────────────────┤
  Ephemeral     │     —     │ InMemoryStore  │
  Persistent    │ Checkpter │ PostgresStore  │
                └───────────┴────────────────┘
```

- **Short-term** = scoped to one conversation thread (checkpointer)
- **Long-term** = scoped to a user across all threads (store)

The naming "short" and "long" refers entirely to **scope**, not to which
backend is used. Both can use PostgreSQL. Both can use in-memory backends.
The terms describe *how wide* the memory reaches, not *how durable* it is.

---

## Tier 1 — Short-Term Memory: The Checkpointer

### What it is

A checkpointer is a persistence adapter that LangGraph calls automatically
after every node execution. It serialises the full graph state and writes it
to a storage backend keyed by `thread_id`.

### What gets stored

Three PostgreSQL tables are created by `checkpointer.setup()`:

| Table | One-line purpose |
|-------|-----------------|
| `checkpoints` | Manifest — records *which version* of each state channel is current |
| `checkpoint_blobs` | The data — serialised state values (msgpack bytes), one row per channel |
| `checkpoint_writes` | Write-ahead log — node outputs staged *during* execution before commit |

---

### `checkpoints` — the index

**Schema (AsyncShallowPostgresSaver):**

```
thread_id       TEXT   — the conversation ID
checkpoint_ns   TEXT   — namespace ('' for the root graph)
checkpoint_id   TEXT   — UUID of this checkpoint
checkpoint      JSONB  — manifest of channel versions
metadata        JSONB  — your configurable values (user_id, step number, etc.)
```

**Primary key:** `(thread_id, checkpoint_ns)` — only **one row per thread**.
With the shallow saver every new checkpoint overwrites this single row in place.

The `checkpoint` JSONB column does **not** hold the actual message data.
It holds a *pointer map* — which version of each channel blob is current:

```json
{
  "channel_versions": {
    "messages":       "000...0015.0.833...",
    "__start__":      "000...0014.0.282...",
    "branch:to:agent":"000...0015.0.833..."
  },
  "updated_channels": ["messages"]
}
```

The `metadata` column carries your own config values:

```json
{ "step": 13, "source": "loop", "user_id": "user-alice-0001" }
```

**What happens on each turn:**

| Event | Effect on `checkpoints` |
|-------|------------------------|
| User sends a message | Row is UPSERTED — `checkpoint_id` and `ts` are updated |
| Agent node finishes | Row is UPSERTED again with new channel versions |
| Tool node finishes | Row is UPSERTED again |
| Turn complete | Row contains the final state manifest for this turn |

With the shallow saver the row count stays at **1 per thread forever**.

---

### `checkpoint_blobs` — the actual data

**Schema:**

```
thread_id       TEXT   — the conversation ID
checkpoint_ns   TEXT   — namespace
channel         TEXT   — state field name (e.g. "messages", "__start__")
type            TEXT   — serialisation format ("msgpack")
blob            BYTEA  — the serialised value
```

**Primary key:** `(thread_id, checkpoint_ns, channel)` — one row **per channel
per thread**. With the shallow saver there is no `version` column — each channel
row is overwritten in place every turn.

The channels you will see for this app:

| Channel | What it contains |
|---------|-----------------|
| `messages` | The entire `[HumanMessage, AIMessage, ...]` list for the thread — this is the conversation history. Grows by ~1–2 KB per turn. |
| `__start__` | The input that was passed into the graph on the last invocation |
| `branch:to:agent` | Internal LangGraph routing signal (tools_condition result) |
| `copilotkit` | Present if CopilotKit middleware is active; otherwise absent |

**What happens on each turn:**

| Event | Effect on `checkpoint_blobs` |
|-------|------------------------------|
| User sends message | `messages` blob is rewritten with the new `HumanMessage` appended |
| Agent node finishes | `messages` blob is rewritten with the new `AIMessage` appended |
| Tool node finishes | `messages` blob is rewritten with the `ToolMessage` result appended |
| Turn complete | `messages` blob holds the full conversation up to this point |

The blob size grows with every turn (more messages = larger serialised list),
but the **row count stays at 4 per thread forever**.

Observed blob sizes from 10-turn conversation:

```
Turn 2:   ~1 KB
Turn 6:   ~6–7 KB
Turn 10:  ~8 KB
```

---

### `checkpoint_writes` — the write-ahead log

**Schema:**

```
thread_id       TEXT     — the conversation ID
checkpoint_ns   TEXT     — namespace
checkpoint_id   TEXT     — the PARENT checkpoint ID (state before this node ran)
task_id         TEXT     — UUID of the specific node invocation that produced this
idx             INTEGER  — ordering index if a node writes multiple channels
channel         TEXT     — which state channel was written
type            TEXT     — serialisation format ("msgpack")
blob            BYTEA    — the serialised output value
```

**Primary key:** `(thread_id, checkpoint_ns, checkpoint_id, task_id, idx)`

---

### The WAL pattern and crash recovery internals

`checkpoint_writes` is a classic **write-ahead log (WAL)** — the same pattern
used by PostgreSQL, SQLite, and most databases to guarantee durability.

The critical detail is what `checkpoint_id` points to. From the live database:

```
checkpoint_writes.checkpoint_id  =  1f1183be-81a5-...   ← PARENT checkpoint
checkpoints (current) .id        =  1f1183be-879f-...   ← NEW committed checkpoint
```

They are **different IDs**. The write row always points to the checkpoint that
was current *before* the node ran — not the one that was produced after.

This is intentional. It is the key to crash recovery.

---

### Step-by-step: what happens during a normal turn

```
State before turn:
  checkpoints row  →  checkpoint_id = "AAA"
  checkpoint_blobs →  messages blob = [msg1, msg2, msg3]

─────────────────────────────────────────────────────────
Step 1: User sends message
  LangGraph reads checkpoint "AAA" from checkpoints
  Appends HumanMessage to messages → new state ready

Step 2: Agent node executes (LLM call)
  Node produces: AIMessage("Hi Alice, 2+2=4")
  
  ── WRITE-AHEAD ──────────────────────────────────────
  INSERT INTO checkpoint_writes:
    checkpoint_id = "AAA"   ← parent, not the new one
    task_id       = "TASK1"
    channel       = "messages"
    blob          = msgpack([msg1...msg4, AIMessage])
  ─────────────────────────────────────────────────────

Step 3: Checkpoint commit
  New checkpoint_id "BBB" is generated
  UPSERT checkpoints    →  checkpoint json now points to "BBB"
  UPSERT checkpoint_blobs → messages blob rewritten with all messages
  checkpoint_writes row remains (now points to old parent "AAA")

Turn complete:
  checkpoints row  →  checkpoint_id = "BBB"
  checkpoint_blobs →  messages blob = [msg1...msg4, AIMessage]
  checkpoint_writes → checkpoint_id = "AAA" (parent of BBB)
```

---

### Step-by-step: what happens on a crash

```
Scenario: process crashes AFTER step 2 but BEFORE step 3 completes
(write succeeded, checkpoint commit did not)

Database state after crash:
  checkpoints      →  still shows "AAA" (commit never finished)
  checkpoint_blobs →  still shows old messages (not yet rewritten)
  checkpoint_writes → has the row with checkpoint_id="AAA", blob=full output ✓

On server restart → setup_agent() runs → graph reloads:

Recovery sequence:
  1. graph.astream_events(...) called for this thread
  2. LangGraph loads latest checkpoint: "AAA"
  3. LangGraph queries:
       SELECT * FROM checkpoint_writes
       WHERE thread_id = ? AND checkpoint_id = "AAA"
  4. Finds the pending write row  ← this is the rescue
  5. LangGraph knows: "node TASK1 already ran and produced this output
     during checkpoint AAA — I don't need to re-run it"
  6. Applies the write → constructs the next state
  7. Commits checkpoint "BBB" properly this time
  8. Conversation continues from exactly where it crashed
```

**Nothing is re-sent to the LLM. No duplicate messages. No double tool calls.**
The output is replayed from the write row, not recomputed.

---

### HITL: the same mechanism, intentionally paused

When `interrupt()` is used in a node, LangGraph writes the node's output to
`checkpoint_writes` and then *deliberately does not commit the next checkpoint*.
The graph is suspended mid-step. The human reviews and either approves or rejects.

```
interrupt() flow:
  Node runs → output written to checkpoint_writes (checkpoint_id = "AAA")
  ↓
  Graph paused — checkpoint stays at "AAA"
  ↓
  Human calls graph.invoke(None, config) to resume
  ↓
  LangGraph finds the pending write (same recovery path as crash)
  ↓
  Commits "BBB", continues execution
```

HITL is crash recovery used on purpose.

---

### What happens on each turn (with shallow saver)

| Event | `checkpoint_writes` |
|-------|---------------------|
| Agent node finishes (LLM call) | Row written: `checkpoint_id = parent, channel = messages` |
| Checkpoint committed | `checkpoints` and `checkpoint_blobs` updated; write row kept |
| Tool node finishes (save_memory) | Row overwritten: `checkpoint_id = new parent` |
| Final agent node finishes | Row overwritten again with final output |
| Turn fully complete | 1 row remains — latest node's staged output |

With the shallow saver the **row count stays at 1 per thread forever**.
Older write rows are replaced because their `checkpoint_id` (the parent) no
longer matches the current checkpoint — the shallow saver discards them on the
next UPSERT.

---

### Row count summary (proven over 10 turns)

```
                         AsyncPostgresSaver    AsyncShallowPostgresSaver
                         (old — unbounded)     (current — static)
checkpoints per thread:  1 per super-step      1  ← always
checkpoint_blobs:        1 per channel         4  ← always (one per channel)
                         per version
checkpoint_writes:       1 per node output     1  ← always (latest only)
                         per step

After 10 turns:          ~30 / ~40 / ~30       1 / 4 / 1
After 1,000 turns:       ~3000 / ~4000 / ~3000 1 / 4 / 1
```

### How it is wired into the graph

```python
graph = builder.compile(checkpointer=checkpointer)
```

After that single line, LangGraph handles everything automatically:

1. On invocation, reads the latest checkpoint for `thread_id` from the DB
2. Reconstructs `MessagesState` from the stored blobs
3. Appends the new `HumanMessage` to the restored state
4. Runs the agent node
5. After every node, serialises the full updated state and writes a new
   checkpoint row to PostgreSQL

### How conversation resumption works

```python
state = await graph.aget_state({"configurable": {"thread_id": "abc"}})
messages = state.values["messages"]  # full history, loaded from PostgreSQL
```

No application code manages message storage. The checkpointer is the entire
implementation.

### Scope boundary

A checkpointer is **thread-scoped**. Alice's thread-1 and Alice's thread-2
are completely separate checkpoints. The checkpointer has no concept of
"user" — only `thread_id`.

---

## Tier 2 — Long-Term Memory: The Store

### What it is

A `BaseStore` implementation is a key-value store organised by **namespace**.
It is compiled into the graph alongside the checkpointer but operates
independently — it is not tied to any thread.

```python
graph = builder.compile(checkpointer=checkpointer, store=store)
```

### Namespace design

Facts are stored under a namespace tuple that identifies the user:

```python
await store.aput(
    ("users", user_id),   # namespace — scoped to this user, cross-thread
    str(uuid.uuid4()),    # key — unique per fact
    {"fact": "Alice enjoys hiking", "created_at": "2026-03-05T..."}
)
```

Any thread belonging to `user_id` reads the same namespace:

```python
memories = await store.asearch(("users", user_id))
# Returns every fact stored for this user, regardless of which thread saved it
```

### How facts get into the store (the save_memory tool)

The LLM does not write to the store directly. It calls a tool:

```python
@tool
async def save_memory(
    memory: str,                                    # what the LLM wants to save
    config: RunnableConfig,                         # injected — carries user_id
    store: Annotated[BaseStore, InjectedStore()],   # injected — the store instance
) -> str:
    user_id = config["configurable"].get("user_id", "anonymous")
    await store.aput(("users", user_id), str(uuid.uuid4()), {"fact": memory})
    return f"Saved to long-term memory: {memory}"
```

`InjectedStore()` is a LangGraph annotation that tells the `ToolNode` to
inject the compiled graph's store instance automatically — the LLM never sees
this parameter.

The agent is instructed via its system prompt to call this tool when it learns
something meaningful about the user (name, job, preferences, hobbies, etc.).

### How facts are read back

At the start of **every** agent node invocation, before the LLM is called:

```python
async def call_model(state, config, *, store: BaseStore):
    user_id = config["configurable"].get("user_id", "anonymous")
    memory_items = await store.asearch(("users", user_id))
    facts = "\n".join(f"- {item.value['fact']}" for item in memory_items)

    system_prompt = f"""
    You are a helpful assistant.
    What you know about this user:
    {facts}
    """
    # facts are injected into the system prompt — the LLM reads them as context
```

The store does not give the LLM a special memory mechanism. It just prepends
facts to the system prompt on every call. The LLM experiences them as
background knowledge it "already knew".

### Backend options

| Backend | Durability | Use case |
|---------|-----------|---------|
| `InMemoryStore` | Lost on restart | Development, demos |
| `PostgresStore` | Persistent | Production |

Both implement the same `BaseStore` interface. Swapping backends requires
changing one line:

```python
# Development
from langgraph.store.memory import InMemoryStore
store = InMemoryStore()

# Production — same interface, durable backend
from langgraph.store.postgres import AsyncPostgresStore
store = AsyncPostgresStore.from_conn_string(DATABASE_URL)
```

---

## The Full Message Lifecycle

```
User types "My name is Alice and I love hiking"
│
├─ POST /api/chat/{thread_id}
│
├─ graph.astream_events({"messages": [HumanMessage(...)]}, config)
│   │
│   ├─ Checkpointer loads prior messages from PostgreSQL for thread_id
│   │   └─ state["messages"] = [all previous messages + new HumanMessage]
│   │
│   ├─ agent node:
│   │   ├─ store.asearch(("users", user_id))  → load long-term facts
│   │   ├─ Build system prompt with facts injected
│   │   └─ LLM decides to call save_memory("Alice enjoys hiking")
│   │
│   ├─ tools node (save_memory):
│   │   └─ store.aput(("users", alice_id), uuid, {"fact": "Alice enjoys hiking"})
│   │   └─ Checkpointer saves state to PostgreSQL (checkpoint after tools node)
│   │
│   ├─ agent node (second pass, after tool):
│   │   └─ LLM generates final response, tokens streamed to client
│   │   └─ Checkpointer saves final state to PostgreSQL
│   │
└─ Thread has a new checkpoint. Store has a new memory.
   Both scopes updated in one invocation.
```

---

## The Context Window Problem

The checkpointer stores every message faithfully. But when resuming, **all
messages are passed to the LLM**:

```python
messages = [SystemMessage(content=system_prompt)] + list(state["messages"])
response = await model.ainvoke(messages)  # grows unbounded
```

At 1,000 turns this exceeds `gpt-4o-mini`'s 128k token context window and the
API call crashes. Three strategies exist:

### Option 1 — Sliding window (simplest)
Only send the last N messages. Easy, but old context is invisible to the LLM.

```python
recent = list(state["messages"])[-40:]
```

### Option 2 — Rolling summary (recommended)
Add a `summary` field to state. Periodically compress old messages into a
running summary string, discard the raw messages from state, and inject the
summary into every system prompt.

The summary is part of graph state so it is also checkpointed to PostgreSQL —
it travels forward with the thread automatically. The raw verbatim text of
compressed messages is gone, but their distilled meaning survives.

### Option 3 — Semantic retrieval
Store every message as a vector embedding in the long-term store. Before each
response, retrieve the top-K most semantically relevant past messages. Requires
pgvector and an embedding model.

---

## Table Growth and the Shallow Checkpointer

### Why tables grow

`AsyncPostgresSaver` writes a new checkpoint row after every graph node. A
15-turn conversation produces ~30 checkpoint rows, ~30 blob versions, and ~30
write rows. These accumulate indefinitely.

Observed growth in this project after moderate use:

| Table | Rows | Size |
|-------|------|------|
| `checkpoints` | 748 | 936 KB |
| `checkpoint_blobs` | 933 | 1.6 MB |
| `checkpoint_writes` | 1,648 | 1.3 MB |

### Why most of those rows are not needed

Only **one checkpoint per thread** is needed to resume a conversation: the
latest one. Every older checkpoint only enables **time travel** — replaying
the graph from a historical step. For a chat application, time travel is not
a user-facing feature.

### Manual purge (if keeping AsyncPostgresSaver)

Safe to delete, in order:

```sql
-- 1. Writes for all but the latest checkpoint per thread
DELETE FROM checkpoint_writes
WHERE (thread_id, checkpoint_id) NOT IN (
    SELECT DISTINCT ON (thread_id) thread_id, checkpoint_id
    FROM checkpoints ORDER BY thread_id, checkpoint_id DESC
);

-- 2. All but the latest checkpoint per thread
DELETE FROM checkpoints
WHERE checkpoint_id NOT IN (
    SELECT DISTINCT ON (thread_id) checkpoint_id
    FROM checkpoints ORDER BY thread_id, checkpoint_id DESC
);

-- 3. Blobs no longer referenced by any remaining checkpoint
DELETE FROM checkpoint_blobs cb
WHERE NOT EXISTS (
    SELECT 1 FROM checkpoints c
    WHERE c.thread_id = cb.thread_id
    AND c.checkpoint -> 'channel_versions' ->> cb.channel = cb.version
);
```

### The built-in solution: AsyncShallowPostgresSaver

LangGraph ships a drop-in replacement that **only ever stores the latest
checkpoint** per thread — it overwrites instead of appending:

```python
# Before
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

# After — one line change, identical API
from langgraph.checkpoint.postgres.aio import AsyncShallowPostgresSaver
```

From the official docs:
> *"This checkpointer ONLY stores the most recent checkpoint and does NOT
> retain any history. It is meant to be a light-weight drop-in replacement
> for the AsyncPostgresSaver that supports most of the LangGraph persistence
> functionality with the exception of time travel."*

Feature comparison:

| Feature | AsyncPostgresSaver | AsyncShallowPostgresSaver |
|---------|--------------------|--------------------------|
| Resume latest conversation | ✅ | ✅ |
| Full message history | ✅ | ✅ |
| Long-term memory (store) | ✅ | ✅ |
| HITL interrupts | ✅ | ✅ |
| Table size bounded | ❌ grows forever | ✅ always 1 row per thread |
| Time travel / replay | ✅ | ❌ |

For a production chat application that does not expose time travel to users,
`AsyncShallowPostgresSaver` is the correct default. It eliminates an entire
category of operational overhead with zero impact on application behaviour.

---

## Summary

```
Short-term memory  = checkpointer  = thread-scoped  = AsyncShallowPostgresSaver
Long-term memory   = store         = user-scoped    = InMemoryStore → PostgresStore

Checkpointer handles:  message history, conversation resumption, fault tolerance
Store handles:         user facts, cross-thread recall, personalisation

Both are compiled into the graph at startup.
Both are injected automatically into nodes and tools at runtime.
Application code never manually saves or loads messages.
```
