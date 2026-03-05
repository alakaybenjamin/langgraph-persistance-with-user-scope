import { useState, useEffect, useRef, useCallback } from "react";
import type { Message, Thread, User } from "../types";
import { getMessages, streamChat } from "../api";
import { Send, BrainCircuit, User as UserIcon, Brain, Loader2 } from "lucide-react";

interface Props {
  thread: Thread;
  user: User;
  onThreadUpdated: () => void;
}

export default function ChatPane({ thread, user, onThreadUpdated }: Props) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [memorySaved, setMemorySaved] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<(() => void) | null>(null);

  const scrollToBottom = () => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    (async () => {
      setLoadingHistory(true);
      try {
        const msgs = await getMessages(thread.id);
        setMessages(msgs);
      } catch {
        setMessages([]);
      } finally {
        setLoadingHistory(false);
      }
    })();
    return () => abortRef.current?.();
  }, [thread.id]);

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || streaming) return;

    setInput("");
    setStreaming(true);
    setMemorySaved(null);

    const userMsg: Message = {
      id: `user-${Date.now()}`,
      role: "human",
      content: text,
    };
    const aiMsg: Message = {
      id: `ai-${Date.now()}`,
      role: "ai",
      content: "",
      streaming: true,
    };

    setMessages((prev) => [...prev, userMsg, aiMsg]);

    abortRef.current = streamChat(thread.id, text, (event) => {
      if (event.type === "token") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === aiMsg.id ? { ...m, content: m.content + event.content } : m
          )
        );
      } else if (event.type === "memory_save") {
        setMemorySaved(event.memory);
        setTimeout(() => setMemorySaved(null), 4000);
        // refresh memories tab
        window.dispatchEvent(new Event("memories:refresh"));
      } else if (event.type === "done") {
        setMessages((prev) =>
          prev.map((m) => (m.id === aiMsg.id ? { ...m, streaming: false } : m))
        );
        setStreaming(false);
        onThreadUpdated();
      } else if (event.type === "error") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === aiMsg.id
              ? { ...m, content: `Error: ${event.message}`, streaming: false }
              : m
          )
        );
        setStreaming(false);
      }
    });
  }, [input, streaming, thread.id, onThreadUpdated]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  // Auto-resize textarea
  const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value);
    const ta = textareaRef.current;
    if (ta) {
      ta.style.height = "auto";
      ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Thread header */}
      <header className="px-6 py-3.5 border-b border-surface-3 flex items-center gap-3 bg-surface-1/70 backdrop-blur-sm">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-muted">
          <BrainCircuit className="h-4 w-4 text-brand" />
        </div>
        <h2 className="font-medium text-sm text-white truncate">{thread.title}</h2>
      </header>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-4 py-6 space-y-1">
        {loadingHistory ? (
          <div className="flex justify-center py-12">
            <Loader2 className="h-5 w-5 text-brand animate-spin" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-16 text-center">
            <BrainCircuit className="h-10 w-10 text-zinc-700" />
            <p className="text-zinc-500 text-sm max-w-xs">
              Send a message to start the conversation. The agent will remember
              what you tell it.
            </p>
          </div>
        ) : (
          messages.map((msg) => <ChatMessage key={msg.id} message={msg} user={user} />)
        )}
        <div ref={bottomRef} />
      </div>

      {/* Memory toast */}
      {memorySaved && (
        <div className="mx-6 mb-2 flex items-center gap-2 rounded-lg border border-brand/30 bg-brand-muted px-4 py-2.5 text-sm text-brand animate-fadeIn">
          <Brain className="h-4 w-4 shrink-0" />
          <span>
            Saved to memory: <em className="not-italic font-medium">"{memorySaved}"</em>
          </span>
        </div>
      )}

      {/* Input area */}
      <div className="px-4 pb-5 pt-2">
        <div className="flex items-end gap-3 rounded-xl border border-surface-4 bg-surface-2 px-4 py-3 focus-within:border-brand/50 transition-colors">
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={handleInput}
            onKeyDown={handleKeyDown}
            placeholder="Message the agent… (Enter to send, Shift+Enter for new line)"
            className="flex-1 resize-none bg-transparent text-sm text-zinc-100 placeholder:text-zinc-600 outline-none leading-relaxed"
            style={{ maxHeight: "200px" }}
            disabled={streaming}
          />
          <button
            onClick={send}
            disabled={!input.trim() || streaming}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand hover:bg-brand-hover text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {streaming ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
          </button>
        </div>
        <p className="mt-1.5 text-center text-xs text-zinc-700">
          Thread history persisted via LangGraph PostgresSaver · Long-term memory via InMemoryStore
        </p>
      </div>
    </div>
  );
}

function ChatMessage({ message, user }: { message: Message; user: User }) {
  const isHuman = message.role === "human";

  return (
    <div
      className={`flex gap-3 py-2 px-2 rounded-lg animate-fadeIn ${
        isHuman ? "flex-row-reverse" : ""
      }`}
    >
      {/* Avatar */}
      <div className="shrink-0">
        {isHuman ? (
          user.picture ? (
            <img
              src={user.picture}
              alt={user.name}
              className="h-8 w-8 rounded-full object-cover"
            />
          ) : (
            <div className="h-8 w-8 rounded-full bg-zinc-700 flex items-center justify-center">
              <UserIcon className="h-4 w-4 text-zinc-300" />
            </div>
          )
        ) : (
          <div className="h-8 w-8 rounded-full bg-brand-muted flex items-center justify-center">
            <BrainCircuit className="h-4 w-4 text-brand" />
          </div>
        )}
      </div>

      {/* Bubble */}
      <div
        className={`max-w-[75%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
          isHuman
            ? "bg-brand text-white rounded-tr-sm"
            : "bg-surface-2 text-zinc-200 rounded-tl-sm"
        }`}
      >
        {message.streaming && !message.content ? (
          <span className="inline-flex gap-1 items-center">
            <span className="h-1.5 w-1.5 rounded-full bg-zinc-500 animate-pulse" style={{ animationDelay: "0ms" }} />
            <span className="h-1.5 w-1.5 rounded-full bg-zinc-500 animate-pulse" style={{ animationDelay: "200ms" }} />
            <span className="h-1.5 w-1.5 rounded-full bg-zinc-500 animate-pulse" style={{ animationDelay: "400ms" }} />
          </span>
        ) : (
          <div className="prose-chat whitespace-pre-wrap break-words">
            {message.content}
            {message.streaming && (
              <span className="inline-block w-0.5 h-4 ml-0.5 bg-zinc-400 animate-pulse align-text-bottom" />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
