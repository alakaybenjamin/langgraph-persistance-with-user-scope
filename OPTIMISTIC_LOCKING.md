# Optimistic Locking for Multi-Tab Conflict Detection

## Background

LangGraph's `AsyncShallowPostgresSaver` stores a conversation as a **single
checkpoint blob** — the entire message list is replaced on every turn. If a
user has the same thread open in two browser tabs and both tabs send a message,
the second write silently overwrites the first. The earlier tab's messages are
permanently gone from the checkpoint with no warning to either user.

ChatGPT avoids this because it stores conversations as a **message tree**
(each message row has a `parent_message_id`). Conflicting writes create forks;
both branches survive and the latest is shown by default. Our model has no such
safety net — conflicts are genuinely destructive.

Optimistic locking closes that gap without WebSockets or server-side session
tracking. The core idea: every tab carries a version token (`checkpoint_id`)
representing the last state it read. Before the server writes a new checkpoint
it checks whether the token is still current. If not, it rejects the write and
forces the tab to reload.

---

## How it works

```
Tab A loads thread          →  receives checkpoint_id = "abc"
Tab B loads same thread     →  receives checkpoint_id = "abc"

Tab A sends message         →  POST body includes checkpoint_id = "abc"
                               Server reads current checkpoint_id = "abc" ✓ match
                               Graph runs, new checkpoint_id = "xyz" written

Tab B sends message later   →  POST body includes checkpoint_id = "abc"
                               Server reads current checkpoint_id = "xyz" ✗ mismatch
                               → 409 Conflict returned, Tab B reloads
```

The `checkpoint_id` is a UUID that LangGraph generates and stores alongside
every checkpoint write. It is already present in the `checkpoints` table and
surfaced via `graph.aget_state()` — no schema changes required.

---

## Implementation details

### Backend — 3 files

#### 1. `app/agent.py` — new helper

```python
async def get_thread_checkpoint_id(thread_id: str, user_id: str) -> str | None:
    """
    Return the current checkpoint_id for a thread, or None if no
    checkpoint exists yet (new / empty thread).
    """
    graph = get_graph()
    snapshot = await graph.aget_state(langgraph_config(thread_id, user_id))
    return snapshot.config["configurable"].get("checkpoint_id")
```

- Calls `graph.aget_state()` which does a single primary-key lookup on the
  `checkpoints` table by `(thread_id, checkpoint_ns)`.
- Returns `None` for a brand-new thread that has no messages yet.
- Reused by both the messages endpoint and the chat endpoint — not called twice.

#### 2. `app/models.py` — two changes

```python
# Extend ChatRequest with the version token the client last saw
class ChatRequest(BaseModel):
    message: str
    checkpoint_id: Optional[str] = None   # ← add this


# New response wrapper for the messages endpoint
class MessagesResponse(BaseModel):
    messages: list[MessageOut]
    checkpoint_id: Optional[str] = None   # ← current version token
```

#### 3. `app/main.py` — two route changes

**`GET /api/threads/{thread_id}/messages`**

```python
@app.get("/api/threads/{thread_id}/messages")
async def thread_messages(thread_id: str, user: CurrentUser = Depends(get_current_user)):
    thread = await get_thread(thread_id, user.id)
    if not thread:
        raise HTTPException(status_code=404, detail="Thread not found.")

    messages = await get_thread_messages(thread_id, user.id)
    checkpoint_id = await get_thread_checkpoint_id(thread_id, user.id)
    # NOTE: get_thread_messages already calls aget_state() internally.
    # Refactor both to share a single aget_state() call to avoid a
    # double DB read. See the note on DB trips below.
    return {"messages": messages, "checkpoint_id": checkpoint_id}
```

**`POST /api/chat/{thread_id}`**

```python
@app.post("/api/chat/{thread_id}")
async def chat(
    thread_id: str,
    body: ChatRequest,
    user: CurrentUser = Depends(get_current_user),
):
    thread = await get_thread(thread_id, user.id)
    if not thread:
        raise HTTPException(status_code=404, detail="Thread not found.")

    # Optimistic locking check — only when client sends a token.
    # New threads (no messages yet) always have checkpoint_id = None,
    # so we skip the check to allow the very first message through.
    if body.checkpoint_id is not None:
        current = await get_thread_checkpoint_id(thread_id, user.id)
        if current != body.checkpoint_id:
            raise HTTPException(
                status_code=409,
                detail="Conversation updated elsewhere — please reload.",
            )

    # ... rest of streaming logic unchanged
```

> **DB trips note:** The 409 check adds one extra `checkpoints` table read
> (a single PK lookup) per chat request on the hot path. LangGraph's graph
> invocation reads the same checkpoint again internally when it starts, so the
> checkpoint is read twice per turn. This is sub-millisecond on a local
> Postgres. A future optimisation would be to pass the already-read snapshot
> directly into the graph invocation to eliminate the second read, but
> LangGraph does not currently expose a clean API for this.

---

### Frontend — 3 files

#### 4. `types.ts` — new response wrapper type

```ts
export interface MessagesResponse {
  messages: Message[];
  checkpoint_id: string | null;
}
```

#### 5. `api.ts` — two function changes

```ts
// Return the wrapper instead of a bare array
export function getMessages(threadId: string): Promise<MessagesResponse> {
  return request(`/threads/${threadId}/messages`);
}

// Accept and forward the version token
export function streamChat(
  threadId: string,
  message: string,
  checkpointId: string | null,       // ← add this
  onEvent: (event: SSEEvent) => void
): () => void {
  // ... include checkpointId in the POST body JSON
}
```

#### 6. `ChatPane.tsx` — state + 409 handling

```ts
// Store the token alongside messages
const [checkpointId, setCheckpointId] = useState<string | null>(null);

// Set both after loading
const { messages, checkpoint_id } = await getMessages(threadId);
setMessages(messages);
setCheckpointId(checkpoint_id);

// Forward token on every send
streamChat(threadId, input, checkpointId, (event) => {
  if (event.type === "conflict") {      // mapped from 409
    showToast("Conversation updated in another tab — reloading…");
    reloadMessages();                   // calls getMessages(), resets both states
    return;
  }
  // ... normal token/done handling
});
```

The `streamChat` helper needs to surface the 409 as a typed SSE-like event
(`{ type: "conflict" }`) before handing it to `onEvent`, since the fetch
response status must be checked before the stream reader is opened.

---

## What the user sees

| Scenario | Behaviour |
|----------|-----------|
| Single tab, normal use | No change — zero overhead |
| Tab A writes, Tab B writes after | Tab B gets a toast: "Conversation updated in another tab — reloading." Messages refresh. Tab B can then send its message on the fresh state. |
| Tab A writes, Tab B was idle (no pending message) | Tab B is unaffected — it will see stale messages until it reloads the page, but it cannot accidentally overwrite anything |
| Brand new thread, first message from any tab | `checkpoint_id = null` on both sides, check is skipped, write proceeds normally |

---

## What this does NOT cover

- **Simultaneous sends** (both tabs hit POST within the same millisecond): one
  will win the race inside Postgres's upsert; the other will read the updated
  checkpoint and return 409. Still safe — just relies on the DB write being
  atomic, which it is.
- **Real-time sync across tabs**: Tab A will not automatically see Tab B's new
  messages appear. That requires WebSockets or SSE polling. This implementation
  only prevents silent data loss — it does not provide live collaboration.
- **Branching / message tree**: if the full ChatGPT-style fork model is ever
  needed, that requires a fundamentally different storage layer (individual
  message rows with parent pointers) rather than a patch to the checkpoint
  approach.
