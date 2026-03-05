import { useState } from "react";
import type { User, Thread } from "../types";
import Sidebar from "./Sidebar";
import ChatPane from "./ChatPane";
import { BrainCircuit, MessageSquarePlus } from "lucide-react";
import { createThread } from "../api";

interface Props {
  user: User;
  onLogout: () => void;
}

export default function ChatApp({ user, onLogout }: Props) {
  const [activeThread, setActiveThread] = useState<Thread | null>(null);

  const handleSelectThread = (thread: Thread) => {
    setActiveThread(thread);
  };

  const handleNewThread = async () => {
    const thread = await createThread();
    window.dispatchEvent(new Event("threads:refresh"));
    setActiveThread(thread);
  };

  return (
    <div className="flex h-full overflow-hidden">
      <Sidebar
        user={user}
        activeThreadId={activeThread?.id ?? null}
        onSelectThread={handleSelectThread}
        onLogout={onLogout}
      />

      <main className="flex-1 flex flex-col overflow-hidden">
        {activeThread ? (
          <ChatPane
            key={activeThread.id}
            thread={activeThread}
            user={user}
            onThreadUpdated={() => window.dispatchEvent(new Event("threads:refresh"))}
          />
        ) : (
          <EmptyState onNew={handleNewThread} />
        )}
      </main>
    </div>
  );
}

function EmptyState({ onNew }: { onNew: () => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-8 p-8 text-center">
      <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-muted">
        <BrainCircuit className="h-8 w-8 text-brand" />
      </div>
      <div className="space-y-2 max-w-sm">
        <h2 className="text-xl font-semibold text-white">Start a conversation</h2>
        <p className="text-zinc-500 text-sm leading-relaxed">
          Select an existing thread from the sidebar or start a new one. The agent
          will remember facts about you across all conversations.
        </p>
      </div>
      <button
        onClick={onNew}
        className="flex items-center gap-2 rounded-lg bg-brand hover:bg-brand-hover px-5 py-2.5 text-white text-sm font-medium transition-colors"
      >
        <MessageSquarePlus className="h-4 w-4" />
        New conversation
      </button>
    </div>
  );
}
