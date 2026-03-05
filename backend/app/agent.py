"""
LangGraph chat agent with two tiers of memory:

  1. Short-term / in-thread  — PostgresSaver checkpointer
     Every message in a conversation is automatically check-pointed so the
     full thread history survives server restarts.

  2. Long-term / cross-thread — InMemoryStore (swap for PostgresStore in prod)
     When the agent learns something important about the user it calls the
     `save_memory` tool.  These facts are injected into the system prompt of
     every future conversation with that user, across all threads.
"""

import os
import uuid
from typing import Annotated

from langchain_core.messages import SystemMessage, AIMessage, HumanMessage
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import tool
from langchain_openai import ChatOpenAI
from langgraph.checkpoint.postgres.aio import AsyncShallowPostgresSaver as AsyncPostgresSaver
from langgraph.graph import StateGraph, START, END, MessagesState
from langgraph.prebuilt import InjectedStore, ToolNode, tools_condition
from langgraph.store.base import BaseStore
from langgraph.store.memory import InMemoryStore

DATABASE_URL = os.getenv("DATABASE_URL", "")

# ---------------------------------------------------------------------------
# Long-term memory tool
# ---------------------------------------------------------------------------

@tool
async def save_memory(
    memory: str,
    config: RunnableConfig,
    store: Annotated[BaseStore, InjectedStore()],
) -> str:
    """
    Persist an important fact about the user to long-term memory.
    Use this whenever you learn the user's name, preferences, occupation,
    location, interests, or any detail worth remembering across conversations.

    Args:
        memory: A concise, self-contained sentence about the user.
    """
    user_id = config["configurable"].get("user_id", "anonymous")
    key = str(uuid.uuid4())
    await store.aput(
        ("users", user_id),
        key,
        {"fact": memory, "created_at": __import__("datetime").datetime.utcnow().isoformat()},
    )
    return f"Saved to long-term memory: {memory}"


TOOLS = [save_memory]

# ---------------------------------------------------------------------------
# Model
# ---------------------------------------------------------------------------

_model = ChatOpenAI(model="gpt-4o-mini", streaming=True)
_model_with_tools = _model.bind_tools(TOOLS)

# ---------------------------------------------------------------------------
# Graph nodes
# ---------------------------------------------------------------------------

async def call_model(
    state: MessagesState,
    config: RunnableConfig,
    *,
    store: BaseStore,
) -> dict:
    """Main agent node: load long-term memories, call the model."""
    user_id = config["configurable"].get("user_id", "anonymous")

    # Load cross-thread memories for this user
    memory_items = await store.asearch(("users", user_id))
    if memory_items:
        facts = "\n".join(f"- {item.value['fact']}" for item in memory_items)
        memory_section = f"What you know about this user (from past conversations):\n{facts}"
    else:
        memory_section = "You have no stored memories about this user yet."

    system_prompt = f"""\
You are a helpful, friendly AI assistant with persistent memory.

{memory_section}

Guidelines:
• Greet the user by name if you know it.
• When you learn something meaningful about the user (name, job, preferences,
  hobbies, location, etc.) call the `save_memory` tool immediately so you
  remember it in future conversations.
• Keep responses concise unless the user asks for detail.
"""

    messages = [SystemMessage(content=system_prompt)] + list(state["messages"])
    response = await _model_with_tools.ainvoke(messages, config)
    return {"messages": [response]}


# ---------------------------------------------------------------------------
# Graph construction
# ---------------------------------------------------------------------------

def _build_graph(checkpointer: AsyncPostgresSaver, store: BaseStore):
    tool_node = ToolNode(TOOLS)

    builder = StateGraph(MessagesState)
    builder.add_node("agent", call_model)
    builder.add_node("tools", tool_node)

    builder.add_edge(START, "agent")
    builder.add_conditional_edges("agent", tools_condition)
    builder.add_edge("tools", "agent")

    return builder.compile(checkpointer=checkpointer, store=store)


# ---------------------------------------------------------------------------
# Singleton setup – call once at app startup
# ---------------------------------------------------------------------------

_graph = None
_store: InMemoryStore = InMemoryStore()
_checkpointer_ctx = None


async def setup_agent() -> None:
    """Initialise the checkpointer and compile the graph. Call on startup."""
    global _graph, _checkpointer_ctx

    _checkpointer_ctx = AsyncPostgresSaver.from_conn_string(DATABASE_URL)
    checkpointer = await _checkpointer_ctx.__aenter__()
    await checkpointer.setup()

    _graph = _build_graph(checkpointer, _store)


async def teardown_agent() -> None:
    global _checkpointer_ctx
    if _checkpointer_ctx:
        await _checkpointer_ctx.__aexit__(None, None, None)


def get_graph():
    if _graph is None:
        raise RuntimeError("Agent not initialised – call setup_agent() first.")
    return _graph


def get_store() -> InMemoryStore:
    return _store


# ---------------------------------------------------------------------------
# Helpers used by the API
# ---------------------------------------------------------------------------

def langgraph_config(thread_id: str, user_id: str) -> dict:
    return {"configurable": {"thread_id": thread_id, "user_id": user_id}}


async def get_thread_messages(thread_id: str, user_id: str) -> list[dict]:
    """Return all messages for a thread as plain dicts."""
    graph = get_graph()
    state = await graph.aget_state(langgraph_config(thread_id, user_id))
    msgs = state.values.get("messages", [])
    result = []
    for msg in msgs:
        if isinstance(msg, HumanMessage):
            role = "human"
        elif isinstance(msg, AIMessage):
            # skip pure tool-call messages (empty content, only tool_calls populated)
            if not msg.content:
                continue
            role = "ai"
        else:
            continue
        result.append(
            {
                "id": getattr(msg, "id", str(uuid.uuid4())),
                "role": role,
                "content": msg.content if isinstance(msg.content, str) else str(msg.content),
            }
        )
    return result


async def get_user_memories(user_id: str) -> list[dict]:
    """Return all long-term memory items for a user."""
    store = get_store()
    items = await store.asearch(("users", user_id))
    return [
        {
            "id": item.key,
            "fact": item.value.get("fact", ""),
            "created_at": item.value.get("created_at", ""),
        }
        for item in items
    ]


async def delete_memory(user_id: str, memory_key: str) -> None:
    store = get_store()
    await store.adelete(("users", user_id), memory_key)
