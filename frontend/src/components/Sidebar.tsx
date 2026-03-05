import { useState, useEffect, useRef } from "react";
import {
  MessageSquarePlus,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  BrainCircuit,
  Clock,
  LogOut,
  Brain,
  Folder,
  FolderPlus,
  FolderOpen,
  Pencil,
  Check,
  X,
  FolderInput,
} from "lucide-react";
import type { Thread, User, MemoryItem, Folder as FolderType } from "../types";
import {
  createThread,
  deleteThread,
  getThreads,
  getMemories,
  deleteMemory,
  getFolders,
  createFolder,
  renameFolder,
  deleteFolder,
  addThreadToFolder,
  removeThreadFromFolder,
  getFolderThreads,
} from "../api";

interface Props {
  user: User;
  activeThreadId: string | null;
  onSelectThread: (thread: Thread) => void;
  onLogout: () => void;
}

export default function Sidebar({ user, activeThreadId, onSelectThread, onLogout }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [folders, setFolders] = useState<FolderType[]>([]);
  const [folderThreads, setFolderThreads] = useState<Record<string, Thread[]>>({});
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<"threads" | "memories">("threads");
  const [creating, setCreating] = useState(false);
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameFolderName, setRenameFolderName] = useState("");
  const [folderPopoverThreadId, setFolderPopoverThreadId] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const loadThreads = async () => {
    try {
      const data = await getThreads();
      setThreads(data);
    } catch {
      /* ignore */
    } finally {
      setLoadingThreads(false);
    }
  };

  const loadMemories = async () => {
    try {
      const data = await getMemories();
      setMemories(data);
    } catch {
      /* ignore */
    }
  };

  const loadFolders = async () => {
    try {
      const data = await getFolders();
      setFolders(data);
    } catch {
      /* ignore */
    }
  };

  const loadFolderThreads = async (folderId: string) => {
    try {
      const data = await getFolderThreads(folderId);
      setFolderThreads((prev) => ({ ...prev, [folderId]: data }));
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    loadThreads();
    loadFolders();
  }, []);

  useEffect(() => {
    if (tab === "memories") loadMemories();
  }, [tab]);

  useEffect(() => {
    const handle = () => loadThreads();
    window.addEventListener("threads:refresh", handle);
    return () => window.removeEventListener("threads:refresh", handle);
  }, []);

  // Close folder popover when clicking outside
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setFolderPopoverThreadId(null);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const handleNew = async () => {
    setCreating(true);
    try {
      const thread = await createThread();
      setThreads((prev) => [thread, ...prev]);
      onSelectThread(thread);
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    await deleteThread(id);
    setThreads((prev) => prev.filter((t) => t.id !== id));
    setFolderThreads((prev) => {
      const updated = { ...prev };
      for (const fid of Object.keys(updated)) {
        updated[fid] = updated[fid].filter((t) => t.id !== id);
      }
      return updated;
    });
    if (activeThreadId === id) onSelectThread(null as unknown as Thread);
  };

  const handleDeleteMemory = async (key: string) => {
    await deleteMemory(key);
    setMemories((prev) => prev.filter((m) => m.id !== key));
  };

  // --- Folder actions ---

  const toggleFolder = async (folderId: string) => {
    const next = new Set(expandedFolders);
    if (next.has(folderId)) {
      next.delete(folderId);
    } else {
      next.add(folderId);
      if (!folderThreads[folderId]) {
        await loadFolderThreads(folderId);
      }
    }
    setExpandedFolders(next);
  };

  const handleCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name) return;
    try {
      const folder = await createFolder(name);
      setFolders((prev) => [...prev, folder]);
      setNewFolderName("");
      setCreatingFolder(false);
    } catch {
      /* ignore */
    }
  };

  const handleRenameFolder = async (folderId: string) => {
    const name = renameFolderName.trim();
    if (!name) return;
    try {
      const updated = await renameFolder(folderId, name);
      setFolders((prev) => prev.map((f) => (f.id === folderId ? updated : f)));
      setRenamingFolderId(null);
    } catch {
      /* ignore */
    }
  };

  const handleDeleteFolder = async (e: React.MouseEvent, folderId: string) => {
    e.stopPropagation();
    await deleteFolder(folderId);
    setFolders((prev) => prev.filter((f) => f.id !== folderId));
    setFolderThreads((prev) => {
      const updated = { ...prev };
      delete updated[folderId];
      return updated;
    });
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      next.delete(folderId);
      return next;
    });
  };

  const handleAddToFolder = async (folderId: string, threadId: string) => {
    try {
      await addThreadToFolder(folderId, threadId);
      // Reload that folder's threads if it was already expanded
      if (expandedFolders.has(folderId)) {
        await loadFolderThreads(folderId);
      } else {
        // Invalidate so it reloads on next expand
        setFolderThreads((prev) => {
          const updated = { ...prev };
          delete updated[folderId];
          return updated;
        });
      }
    } catch {
      /* ignore */
    } finally {
      setFolderPopoverThreadId(null);
    }
  };

  const handleRemoveFromFolder = async (
    e: React.MouseEvent,
    folderId: string,
    threadId: string
  ) => {
    e.stopPropagation();
    await removeThreadFromFolder(folderId, threadId);
    setFolderThreads((prev) => ({
      ...prev,
      [folderId]: (prev[folderId] ?? []).filter((t) => t.id !== threadId),
    }));
  };

  return (
    <aside
      className={`flex flex-col bg-surface-1 border-r border-surface-3 transition-all duration-300 ease-in-out ${
        collapsed ? "w-14" : "w-72"
      } shrink-0 relative`}
    >
      {/* Header */}
      <div className="flex items-center gap-2.5 px-3 py-4 border-b border-surface-3">
        {!collapsed && (
          <>
            <BrainCircuit className="h-5 w-5 text-brand shrink-0" />
            <span className="font-semibold text-sm text-white truncate">Memory Chat</span>
          </>
        )}
        {collapsed && <BrainCircuit className="h-5 w-5 text-brand mx-auto" />}
        <button
          onClick={() => setCollapsed((c) => !c)}
          className="ml-auto p-1 rounded-md hover:bg-surface-3 text-zinc-500 hover:text-zinc-300 transition-colors"
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? (
            <ChevronRight className="h-4 w-4" />
          ) : (
            <ChevronLeft className="h-4 w-4" />
          )}
        </button>
      </div>

      {!collapsed && (
        <>
          {/* Tabs */}
          <div className="flex border-b border-surface-3">
            <TabBtn
              active={tab === "threads"}
              onClick={() => setTab("threads")}
              icon={<Clock className="h-3.5 w-3.5" />}
              label="History"
            />
            <TabBtn
              active={tab === "memories"}
              onClick={() => setTab("memories")}
              icon={<Brain className="h-3.5 w-3.5" />}
              label="Memories"
            />
          </div>

          {/* Thread + Folder list */}
          {tab === "threads" && (
            <div className="flex flex-col flex-1 overflow-hidden">
              {/* New conversation button */}
              <div className="px-3 py-2.5">
                <button
                  onClick={handleNew}
                  disabled={creating}
                  className="w-full flex items-center gap-2 rounded-lg px-3 py-2 bg-brand hover:bg-brand-hover text-white text-sm font-medium transition-colors disabled:opacity-50"
                >
                  <MessageSquarePlus className="h-4 w-4" />
                  {creating ? "Creating…" : "New conversation"}
                </button>
              </div>

              <div className="flex-1 overflow-y-auto pb-2">
                {/* ── Folders section ── */}
                <div className="px-3 pt-1 pb-0.5 flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-600">
                    Folders
                  </span>
                  <button
                    onClick={() => {
                      setCreatingFolder(true);
                      setNewFolderName("");
                    }}
                    title="New folder"
                    className="p-1 rounded hover:bg-surface-3 text-zinc-600 hover:text-zinc-300 transition-colors"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Inline create-folder input */}
                {creatingFolder && (
                  <div className="mx-2 mb-1 flex items-center gap-1 rounded-lg px-2 py-1.5 bg-surface-2">
                    <Folder className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                    <input
                      autoFocus
                      value={newFolderName}
                      onChange={(e) => setNewFolderName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleCreateFolder();
                        if (e.key === "Escape") setCreatingFolder(false);
                      }}
                      placeholder="Folder name…"
                      className="flex-1 bg-transparent text-xs text-white placeholder-zinc-600 outline-none"
                    />
                    <button
                      onClick={handleCreateFolder}
                      className="text-zinc-500 hover:text-brand transition-colors"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => setCreatingFolder(false)}
                      className="text-zinc-500 hover:text-red-400 transition-colors"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {folders.length === 0 && !creatingFolder && (
                  <p className="text-[11px] text-zinc-700 px-3 pb-2">
                    No folders yet.
                  </p>
                )}

                {folders.map((folder) => (
                  <div key={folder.id} className="px-2 mb-0.5">
                    {/* Folder row */}
                    <div className="group flex items-center gap-1.5 rounded-lg px-2 py-1.5 hover:bg-surface-2 transition-colors">
                      <button
                        onClick={() => toggleFolder(folder.id)}
                        className="flex items-center gap-1.5 flex-1 min-w-0 text-left"
                      >
                        <ChevronDown
                          className={`h-3 w-3 text-zinc-500 shrink-0 transition-transform ${
                            expandedFolders.has(folder.id) ? "" : "-rotate-90"
                          }`}
                        />
                        {expandedFolders.has(folder.id) ? (
                          <FolderOpen className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                        ) : (
                          <Folder className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                        )}

                        {renamingFolderId === folder.id ? (
                          <input
                            autoFocus
                            value={renameFolderName}
                            onChange={(e) => setRenameFolderName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") handleRenameFolder(folder.id);
                              if (e.key === "Escape") setRenamingFolderId(null);
                            }}
                            onClick={(e) => e.stopPropagation()}
                            className="flex-1 bg-transparent text-xs text-white outline-none border-b border-brand"
                          />
                        ) : (
                          <span className="flex-1 text-xs text-zinc-300 truncate">
                            {folder.name}
                          </span>
                        )}
                      </button>

                      {renamingFolderId === folder.id ? (
                        <>
                          <button
                            onClick={() => handleRenameFolder(folder.id)}
                            className="text-zinc-500 hover:text-brand transition-colors"
                          >
                            <Check className="h-3 w-3" />
                          </button>
                          <button
                            onClick={() => setRenamingFolderId(null)}
                            className="text-zinc-500 hover:text-red-400 transition-colors"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </>
                      ) : (
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setRenamingFolderId(folder.id);
                              setRenameFolderName(folder.name);
                            }}
                            title="Rename"
                            className="p-0.5 rounded text-zinc-600 hover:text-zinc-300 transition-colors"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            onClick={(e) => handleDeleteFolder(e, folder.id)}
                            title="Delete folder"
                            className="p-0.5 rounded text-zinc-600 hover:text-red-400 transition-colors"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Folder's threads */}
                    {expandedFolders.has(folder.id) && (
                      <div className="ml-5 space-y-0.5 mt-0.5">
                        {(folderThreads[folder.id] ?? []).length === 0 ? (
                          <p className="text-[11px] text-zinc-700 px-2 py-1">
                            Empty folder.
                          </p>
                        ) : (
                          (folderThreads[folder.id] ?? []).map((t) => (
                            <button
                              key={t.id}
                              onClick={() => onSelectThread(t)}
                              className={`w-full group/ft flex items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                                t.id === activeThreadId
                                  ? "bg-brand-muted text-white"
                                  : "text-zinc-400 hover:bg-surface-3 hover:text-zinc-200"
                              }`}
                            >
                              <MessageSquarePlus className="h-3 w-3 shrink-0 opacity-50" />
                              <span className="flex-1 text-xs truncate">{t.title}</span>
                              <span
                                role="button"
                                onClick={(e) => handleRemoveFromFolder(e, folder.id, t.id)}
                                title="Remove from folder"
                                className="shrink-0 opacity-0 group-hover/ft:opacity-100 text-zinc-600 hover:text-red-400 transition-all p-0.5 rounded"
                              >
                                <X className="h-3 w-3" />
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                ))}

                {/* ── All Conversations ── */}
                <div className="px-3 pt-3 pb-0.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-600">
                    All conversations
                  </span>
                </div>

                <div className="px-2 space-y-0.5">
                  {loadingThreads ? (
                    <div className="flex justify-center py-8">
                      <span className="h-5 w-5 rounded-full border-2 border-brand border-t-transparent animate-spin" />
                    </div>
                  ) : threads.length === 0 ? (
                    <p className="text-center text-zinc-600 text-xs py-8 px-4">
                      No conversations yet. Start one!
                    </p>
                  ) : (
                    threads.map((t) => (
                      <div key={t.id} className="relative">
                        <ThreadRow
                          thread={t}
                          active={t.id === activeThreadId}
                          onClick={() => onSelectThread(t)}
                          onDelete={(e) => handleDelete(e, t.id)}
                          onFolderClick={(e) => {
                            e.stopPropagation();
                            setFolderPopoverThreadId((prev) =>
                              prev === t.id ? null : t.id
                            );
                          }}
                        />

                        {/* Folder assignment popover */}
                        {folderPopoverThreadId === t.id && (
                          <div
                            ref={popoverRef}
                            className="absolute left-0 right-0 top-full z-50 mt-0.5 rounded-lg bg-surface-1 border border-surface-3 shadow-xl overflow-hidden"
                          >
                            <p className="text-[10px] uppercase font-semibold text-zinc-600 px-3 pt-2 pb-1 tracking-wider">
                              Add to folder
                            </p>
                            {folders.length === 0 ? (
                              <p className="text-xs text-zinc-600 px-3 pb-3">
                                No folders yet.
                              </p>
                            ) : (
                              folders.map((f) => (
                                <button
                                  key={f.id}
                                  onClick={() => handleAddToFolder(f.id, t.id)}
                                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs text-zinc-300 hover:bg-surface-3 transition-colors"
                                >
                                  <Folder className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                                  {f.name}
                                </button>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Memory list */}
          {tab === "memories" && (
            <div className="flex flex-col flex-1 overflow-hidden">
              <div className="px-4 py-3 border-b border-surface-3">
                <p className="text-xs text-zinc-500 leading-relaxed">
                  Facts the agent has saved about you across all conversations.
                </p>
              </div>
              <div className="flex-1 overflow-y-auto px-2 py-2 space-y-1.5">
                {memories.length === 0 ? (
                  <p className="text-center text-zinc-600 text-xs py-8 px-4">
                    No memories yet. Chat and the agent will start learning about you.
                  </p>
                ) : (
                  memories.map((m) => (
                    <div
                      key={m.id}
                      className="group flex items-start gap-2.5 rounded-lg px-3 py-2.5 bg-surface-2 hover:bg-surface-3 transition-colors"
                    >
                      <Brain className="h-3.5 w-3.5 text-brand mt-0.5 shrink-0" />
                      <p className="flex-1 text-xs text-zinc-300 leading-relaxed">{m.fact}</p>
                      <button
                        onClick={() => handleDeleteMemory(m.id)}
                        className="shrink-0 opacity-0 group-hover:opacity-100 text-zinc-600 hover:text-red-400 transition-all"
                        title="Forget this"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* User footer */}
          <div className="border-t border-surface-3 p-3 flex items-center gap-3">
            {user.picture ? (
              <img
                src={user.picture}
                alt={user.name}
                className="h-8 w-8 rounded-full object-cover shrink-0"
              />
            ) : (
              <div className="h-8 w-8 rounded-full bg-brand flex items-center justify-center text-white text-sm font-medium shrink-0">
                {user.name[0]}
              </div>
            )}
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-white truncate">{user.name}</p>
              <p className="text-xs text-zinc-500 truncate">{user.email}</p>
            </div>
            <button
              onClick={onLogout}
              title="Sign out"
              className="p-1.5 rounded-md hover:bg-surface-3 text-zinc-500 hover:text-zinc-300 transition-colors"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </>
      )}

      {/* Collapsed: icon-only buttons */}
      {collapsed && (
        <div className="flex flex-col flex-1 items-center gap-2 px-1 py-3">
          <button
            onClick={handleNew}
            disabled={creating}
            title="New conversation"
            className="p-2 rounded-lg bg-brand hover:bg-brand-hover text-white transition-colors"
          >
            <MessageSquarePlus className="h-4 w-4" />
          </button>
        </div>
      )}

      {collapsed && (
        <div className="border-t border-surface-3 p-2 flex justify-center">
          {user.picture ? (
            <img
              src={user.picture}
              alt={user.name}
              className="h-8 w-8 rounded-full object-cover"
            />
          ) : (
            <div className="h-8 w-8 rounded-full bg-brand flex items-center justify-center text-white text-sm font-medium">
              {user.name[0]}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

function TabBtn({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 text-xs font-medium transition-colors border-b-2 ${
        active
          ? "border-brand text-brand"
          : "border-transparent text-zinc-500 hover:text-zinc-300"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

function ThreadRow({
  thread,
  active,
  onClick,
  onDelete,
  onFolderClick,
}: {
  thread: Thread;
  active: boolean;
  onClick: () => void;
  onDelete: (e: React.MouseEvent) => void;
  onFolderClick: (e: React.MouseEvent) => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full group flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-left transition-colors ${
        active
          ? "bg-brand-muted text-white"
          : "text-zinc-400 hover:bg-surface-3 hover:text-zinc-200"
      }`}
    >
      <MessageSquarePlus className="h-3.5 w-3.5 shrink-0 opacity-60" />
      <span className="flex-1 text-xs truncate">{thread.title}</span>
      <span
        onClick={onFolderClick}
        role="button"
        title="Add to folder"
        className="shrink-0 opacity-0 group-hover:opacity-100 text-zinc-600 hover:text-amber-400 transition-all p-0.5 rounded"
      >
        <FolderInput className="h-3.5 w-3.5" />
      </span>
      <span
        onClick={onDelete}
        role="button"
        className="shrink-0 opacity-0 group-hover:opacity-100 text-zinc-600 hover:text-red-400 transition-all p-0.5 rounded"
        title="Delete"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </span>
    </button>
  );
}
