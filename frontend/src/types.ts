export interface User {
  id: string;
  email: string;
  name: string;
  picture?: string;
}

export interface Thread {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: string;
  role: "human" | "ai";
  content: string;
  streaming?: boolean;
}

export interface Folder {
  id: string;
  user_id: string;
  name: string;
  color?: string | null;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
}

export interface MemoryItem {
  id: string;
  fact: string;
  created_at: string;
}

export type SSEEvent =
  | { type: "token"; content: string }
  | { type: "memory_save"; memory: string }
  | { type: "done" }
  | { type: "error"; message: string };
