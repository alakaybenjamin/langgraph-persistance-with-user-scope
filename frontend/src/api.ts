import type { Thread, Message, MemoryItem, SSEEvent, Folder } from "./types";

const BASE = "/api";

function authHeader(): Record<string, string> {
  const token = localStorage.getItem("access_token");
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...authHeader(),
      ...(options.headers as Record<string, string> | undefined),
    },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail ?? "Request failed");
  }
  return res.json();
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export async function loginAs(
  username: string
): Promise<{ access_token: string; user: { id: string; email: string; name: string; picture?: string } }> {
  return request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ username }),
  });
}

// ---------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------

export function getThreads(): Promise<Thread[]> {
  return request("/threads");
}

export function createThread(title?: string): Promise<Thread> {
  return request("/threads", {
    method: "POST",
    body: JSON.stringify({ title: title ?? "New Conversation" }),
  });
}

export function deleteThread(threadId: string): Promise<void> {
  return request(`/threads/${threadId}`, { method: "DELETE" });
}

export function getMessages(threadId: string): Promise<Message[]> {
  return request(`/threads/${threadId}/messages`);
}

// ---------------------------------------------------------------------------
// Streaming chat
// ---------------------------------------------------------------------------

export function streamChat(
  threadId: string,
  message: string,
  onEvent: (event: SSEEvent) => void
): () => void {
  const controller = new AbortController();

  (async () => {
    const res = await fetch(`${BASE}/chat/${threadId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeader(),
      },
      body: JSON.stringify({ message }),
      signal: controller.signal,
    });

    if (!res.ok || !res.body) {
      const err = await res.json().catch(() => ({ detail: "Stream failed" }));
      onEvent({ type: "error", message: err.detail });
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (line.startsWith("data: ")) {
          try {
            const parsed = JSON.parse(line.slice(6));
            onEvent(parsed as SSEEvent);
          } catch {
            // ignore malformed lines
          }
        }
      }
    }
  })().catch((err) => {
    if (err.name !== "AbortError") {
      onEvent({ type: "error", message: String(err) });
    }
  });

  return () => controller.abort();
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

export function getFolders(): Promise<Folder[]> {
  return request("/folders");
}

export function createFolder(name: string, color?: string): Promise<Folder> {
  return request("/folders", {
    method: "POST",
    body: JSON.stringify({ name, color }),
  });
}

export function renameFolder(folderId: string, name: string): Promise<Folder> {
  return request(`/folders/${folderId}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
}

export function deleteFolder(folderId: string): Promise<void> {
  return request(`/folders/${folderId}`, { method: "DELETE" });
}

export function getFolderThreads(folderId: string): Promise<Thread[]> {
  return request(`/folders/${folderId}/threads`);
}

export function addThreadToFolder(
  folderId: string,
  threadId: string
): Promise<unknown> {
  return request(`/folders/${folderId}/threads`, {
    method: "POST",
    body: JSON.stringify({ thread_id: threadId }),
  });
}

export function removeThreadFromFolder(
  folderId: string,
  threadId: string
): Promise<void> {
  return request(`/folders/${folderId}/threads/${threadId}`, {
    method: "DELETE",
  });
}

export function getThreadFolders(threadId: string): Promise<Folder[]> {
  return request(`/threads/${threadId}/folders`);
}

// ---------------------------------------------------------------------------
// Memories
// ---------------------------------------------------------------------------

export function getMemories(): Promise<MemoryItem[]> {
  return request("/memories");
}

export function deleteMemory(key: string): Promise<void> {
  return request(`/memories/${key}`, { method: "DELETE" });
}
