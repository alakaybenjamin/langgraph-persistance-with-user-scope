import json
import os
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from langchain_core.messages import HumanMessage

from app.agent import (
    delete_memory,
    get_graph,
    get_thread_messages,
    get_user_memories,
    langgraph_config,
    setup_agent,
    teardown_agent,
)
from app.auth import CurrentUser, create_app_token, get_current_user, get_dummy_user
from app.database import (
    add_thread_to_folder,
    create_folder,
    create_thread,
    delete_folder,
    delete_thread,
    get_thread,
    init_db,
    list_folders,
    list_folders_for_thread,
    list_threads,
    list_threads_in_folder,
    remove_thread_from_folder,
    rename_folder,
    touch_thread,
    upsert_user,
)
from app.models import (
    AddThreadToFolderRequest,
    ChatRequest,
    CreateFolderRequest,
    CreateThreadRequest,
    FolderOut,
    LoginRequest,
    RenameFolderRequest,
    ThreadOut,
    UserOut,
)

FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:5173")


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    await setup_agent()
    yield
    await teardown_agent()


app = FastAPI(title="History Memory API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[FRONTEND_URL, "http://localhost:5173", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ---------------------------------------------------------------------------
# Auth routes
# ---------------------------------------------------------------------------


@app.post("/api/auth/login")
async def login(body: LoginRequest):
    """Sign in as one of the three dummy users."""
    dummy = get_dummy_user(body.username)

    # Ensure the user row exists in the DB with the same fixed ID the JWT will carry.
    await upsert_user(
        google_sub=dummy["id"],
        email=dummy["email"],
        name=dummy["name"],
        picture=dummy["picture"],
        user_id=dummy["id"],
    )

    token = create_app_token(
        user_id=dummy["id"],
        email=dummy["email"],
        name=dummy["name"],
    )
    return {"access_token": token, "user": dummy}


@app.get("/api/auth/me", response_model=UserOut)
async def me(user: CurrentUser = Depends(get_current_user)):
    return UserOut(id=user.id, email=user.email, name=user.name)


# ---------------------------------------------------------------------------
# Thread routes
# ---------------------------------------------------------------------------


@app.get("/api/threads", response_model=list[ThreadOut])
async def get_threads(user: CurrentUser = Depends(get_current_user)):
    rows = await list_threads(user.id)
    return [ThreadOut(**r) for r in rows]


@app.post("/api/threads", response_model=ThreadOut, status_code=status.HTTP_201_CREATED)
async def new_thread(
    body: CreateThreadRequest = CreateThreadRequest(),
    user: CurrentUser = Depends(get_current_user),
):
    thread = await create_thread(user.id, body.title or "New Conversation")
    return ThreadOut(**thread)


@app.delete("/api/threads/{thread_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_thread(thread_id: str, user: CurrentUser = Depends(get_current_user)):
    ok = await delete_thread(thread_id, user.id)
    if not ok:
        raise HTTPException(status_code=404, detail="Thread not found.")


@app.get("/api/threads/{thread_id}/messages")
async def thread_messages(thread_id: str, user: CurrentUser = Depends(get_current_user)):
    thread = await get_thread(thread_id, user.id)
    if not thread:
        raise HTTPException(status_code=404, detail="Thread not found.")
    messages = await get_thread_messages(thread_id, user.id)
    return messages


# ---------------------------------------------------------------------------
# Chat (streaming)
# ---------------------------------------------------------------------------


@app.post("/api/chat/{thread_id}")
async def chat(
    thread_id: str,
    body: ChatRequest,
    user: CurrentUser = Depends(get_current_user),
):
    thread = await get_thread(thread_id, user.id)
    if not thread:
        raise HTTPException(status_code=404, detail="Thread not found.")

    graph = get_graph()
    config = langgraph_config(thread_id, user.id)
    state = {"messages": [HumanMessage(content=body.message)]}

    async def event_stream():
        full_content = []
        try:
            async for event in graph.astream_events(state, config, version="v2"):
                kind = event.get("event")

                if kind == "on_chat_model_stream":
                    chunk = event["data"]["chunk"]
                    if chunk.content:
                        full_content.append(chunk.content)
                        yield f"data: {json.dumps({'type': 'token', 'content': chunk.content})}\n\n"

                elif kind == "on_tool_start":
                    tool_name = event.get("name", "")
                    if tool_name == "save_memory":
                        inp = event["data"].get("input", {})
                        yield f"data: {json.dumps({'type': 'memory_save', 'memory': inp.get('memory', '')})}\n\n"

            # After stream completes, update thread's updated_at.
            # Rename thread with first few words of first human message if still default.
            new_title = None
            if thread["title"] == "New Conversation":
                words = body.message.split()[:6]
                new_title = " ".join(words) + ("…" if len(body.message.split()) > 6 else "")
            await touch_thread(thread_id, new_title)

            yield f"data: {json.dumps({'type': 'done'})}\n\n"

        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'message': str(exc)})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


# ---------------------------------------------------------------------------
# Folder routes
# ---------------------------------------------------------------------------


@app.get("/api/folders", response_model=list[FolderOut])
async def get_folders(user: CurrentUser = Depends(get_current_user)):
    rows = await list_folders(user.id)
    return [FolderOut(**r) for r in rows]


@app.post("/api/folders", response_model=FolderOut, status_code=status.HTTP_201_CREATED)
async def new_folder(
    body: CreateFolderRequest,
    user: CurrentUser = Depends(get_current_user),
):
    folder = await create_folder(user.id, body.name, body.color)
    return FolderOut(**folder)


@app.patch("/api/folders/{folder_id}", response_model=FolderOut)
async def update_folder(
    folder_id: str,
    body: RenameFolderRequest,
    user: CurrentUser = Depends(get_current_user),
):
    folder = await rename_folder(folder_id, user.id, body.name)
    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found.")
    return FolderOut(**folder)


@app.delete("/api/folders/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_folder(folder_id: str, user: CurrentUser = Depends(get_current_user)):
    ok = await delete_folder(folder_id, user.id)
    if not ok:
        raise HTTPException(status_code=404, detail="Folder not found.")


@app.get("/api/folders/{folder_id}/threads", response_model=list[ThreadOut])
async def get_folder_threads(
    folder_id: str, user: CurrentUser = Depends(get_current_user)
):
    rows = await list_threads_in_folder(folder_id, user.id)
    return [ThreadOut(**r) for r in rows]


@app.post(
    "/api/folders/{folder_id}/threads",
    status_code=status.HTTP_201_CREATED,
)
async def add_to_folder(
    folder_id: str,
    body: AddThreadToFolderRequest,
    user: CurrentUser = Depends(get_current_user),
):
    assoc = await add_thread_to_folder(folder_id, body.thread_id, user.id)
    return assoc


@app.delete(
    "/api/folders/{folder_id}/threads/{thread_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def remove_from_folder(
    folder_id: str,
    thread_id: str,
    user: CurrentUser = Depends(get_current_user),
):
    ok = await remove_thread_from_folder(folder_id, thread_id, user.id)
    if not ok:
        raise HTTPException(status_code=404, detail="Association not found.")


@app.get("/api/threads/{thread_id}/folders", response_model=list[FolderOut])
async def get_thread_folders(
    thread_id: str, user: CurrentUser = Depends(get_current_user)
):
    rows = await list_folders_for_thread(thread_id, user.id)
    return [FolderOut(**r) for r in rows]


# ---------------------------------------------------------------------------
# Memory routes
# ---------------------------------------------------------------------------


@app.get("/api/memories")
async def list_memories(user: CurrentUser = Depends(get_current_user)):
    return await get_user_memories(user.id)


@app.delete("/api/memories/{memory_key}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_memory(memory_key: str, user: CurrentUser = Depends(get_current_user)):
    await delete_memory(user.id, memory_key)


# ---------------------------------------------------------------------------
# Dev entrypoint
# ---------------------------------------------------------------------------


def run():
    import uvicorn

    uvicorn.run("app.main:app", host="0.0.0.0", port=8000, reload=True)
