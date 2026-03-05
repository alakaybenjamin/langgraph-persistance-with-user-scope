import { useState } from "react";
import { loginAs } from "../api";
import type { User } from "../types";
import { BrainCircuit, MessageSquare, Database, Brain, Loader2 } from "lucide-react";

interface Props {
  onLogin: (user: User, token: string) => void;
}

const DEMO_USERS = [
  {
    username: "alice",
    name: "Alice",
    email: "alice@example.com",
    avatar: "https://api.dicebear.com/9.x/avataaars/svg?seed=Alice",
    tagline: "Product designer · loves minimalism",
    color: "from-violet-500/20 to-purple-600/10 border-violet-500/30",
    ring: "ring-violet-500/40",
  },
  {
    username: "bob",
    name: "Bob",
    email: "bob@example.com",
    avatar: "https://api.dicebear.com/9.x/avataaars/svg?seed=Bob",
    tagline: "Backend engineer · coffee enthusiast",
    color: "from-sky-500/20 to-blue-600/10 border-sky-500/30",
    ring: "ring-sky-500/40",
  },
  {
    username: "jeff",
    name: "Jeff",
    email: "jeff@example.com",
    avatar: "https://api.dicebear.com/9.x/avataaars/svg?seed=Jeff",
    tagline: "ML researcher · avid reader",
    color: "from-emerald-500/20 to-teal-600/10 border-emerald-500/30",
    ring: "ring-emerald-500/40",
  },
] as const;

export default function Login({ onLogin }: Props) {
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSelect = async (username: string) => {
    setLoading(username);
    setError(null);
    try {
      const { access_token, user } = await loginAs(username);
      onLogin(user, access_token);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Login failed. Is the backend running?");
    } finally {
      setLoading(null);
    }
  };

  return (
    <div className="flex min-h-full">
      {/* Left branding panel */}
      <div className="hidden lg:flex lg:w-5/12 flex-col justify-between bg-surface-1 border-r border-surface-3 p-14">
        <div className="flex items-center gap-3">
          <BrainCircuit className="h-7 w-7 text-brand" />
          <span className="text-lg font-semibold tracking-tight">Memory Chat</span>
        </div>

        <div className="space-y-10">
          <div className="space-y-4">
            <h1 className="text-4xl font-bold leading-tight text-white">
              AI that actually{" "}
              <span className="text-brand">remembers</span> you.
            </h1>
            <p className="text-zinc-400 text-base leading-relaxed">
              A LangGraph showcase — pick a user to see how thread history and
              long-term memory work across conversations.
            </p>
          </div>

          <div className="space-y-5">
            <Feature
              icon={<MessageSquare className="h-4 w-4 text-brand" />}
              title="Thread history"
              desc="Every conversation is check-pointed to PostgreSQL. Restart the server — history is still there."
            />
            <Feature
              icon={<Brain className="h-4 w-4 text-brand" />}
              title="Long-term memory"
              desc="The agent calls save_memory when it learns something about you. Those facts carry across all future threads."
            />
            <Feature
              icon={<Database className="h-4 w-4 text-brand" />}
              title="Per-user isolation"
              desc="Switch between Alice, Bob, and Jeff to see that each user has their own threads and memories."
            />
          </div>
        </div>

        <p className="text-xs text-zinc-600">LangGraph · FastAPI · React · PostgreSQL</p>
      </div>

      {/* Right login panel */}
      <div className="flex flex-1 flex-col items-center justify-center bg-surface p-8">
        <div className="w-full max-w-md space-y-8">
          {/* Mobile logo */}
          <div className="flex lg:hidden items-center gap-2 justify-center">
            <BrainCircuit className="h-6 w-6 text-brand" />
            <span className="text-base font-semibold">Memory Chat</span>
          </div>

          <div className="space-y-1 text-center">
            <h2 className="text-2xl font-bold text-white">Choose a user</h2>
            <p className="text-zinc-500 text-sm">
              Each user has their own isolated threads and memories.
            </p>
          </div>

          <div className="space-y-3">
            {DEMO_USERS.map((u) => (
              <button
                key={u.username}
                onClick={() => handleSelect(u.username)}
                disabled={loading !== null}
                className={`
                  w-full flex items-center gap-4 rounded-xl border bg-gradient-to-r px-5 py-4
                  transition-all duration-150 group
                  hover:scale-[1.01] hover:shadow-lg hover:shadow-black/30
                  disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100
                  ${u.color}
                  ${loading === u.username ? `ring-2 ${u.ring}` : ""}
                `}
              >
                {/* Avatar */}
                <div className="relative shrink-0">
                  <img
                    src={u.avatar}
                    alt={u.name}
                    className="h-12 w-12 rounded-full bg-surface-3 object-cover"
                  />
                  {loading === u.username && (
                    <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/50">
                      <Loader2 className="h-4 w-4 text-white animate-spin" />
                    </span>
                  )}
                </div>

                {/* Info */}
                <div className="flex-1 text-left">
                  <p className="font-semibold text-white text-sm">{u.name}</p>
                  <p className="text-xs text-zinc-400">{u.tagline}</p>
                </div>

                {/* Arrow */}
                <span className="text-zinc-600 group-hover:text-zinc-300 transition-colors text-lg leading-none">
                  →
                </span>
              </button>
            ))}
          </div>

          {error && (
            <div className="rounded-lg border border-red-800/40 bg-red-950/30 px-4 py-3 text-sm text-red-400 text-center animate-fadeIn">
              {error}
            </div>
          )}

          <p className="text-center text-xs text-zinc-700">
            Demo mode — no real authentication. Data stored in your local PostgreSQL.
          </p>
        </div>
      </div>
    </div>
  );
}

function Feature({
  icon,
  title,
  desc,
}: {
  icon: React.ReactNode;
  title: string;
  desc: string;
}) {
  return (
    <div className="flex gap-3.5">
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-muted">
        {icon}
      </div>
      <div>
        <p className="font-medium text-white text-sm">{title}</p>
        <p className="text-zinc-500 text-xs leading-relaxed mt-0.5">{desc}</p>
      </div>
    </div>
  );
}
