"use client";

import { Children, isValidElement, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ClipboardCheck,
  Copy,
  Download,
  History,
  MessageSquareText,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Save,
  Search,
  Settings2,
  Square,
  Trash2,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  CHAT_LIMITS,
  conversationMarkdown,
  conversationTitle,
  createConversation,
  editConversationTurn,
  exportChats,
  importChats,
  loadChats,
  newChatId,
  requestMessages,
  retryConversationTurn,
  saveChats,
  searchConversations,
} from "./chat-storage.mjs";
import { CHAT_INTENT_EVENT, takeChatIntent } from "./chat-intent";
import { ChatImportButton } from "./chat-import";
import type { Notify } from "./toasts.mjs";
import type { ChatConversation, ChatMessage, ChatSettings } from "./chat-storage.mjs";
import { ChatStreamError, readChatResponse } from "./chat-stream.mjs";
import type { ChatStreamSnapshot } from "./chat-stream.mjs";
import type { InferenceRuntimeStatus } from "./orbit-api";
import { confirmAction, requestText } from "./dialogs";
import { SaveCheckDialog } from "./save-check-dialog";
import { compactTokens, contextUsage } from "./context-usage.mjs";
import type { SavedPrompt } from "./prompt-library.mjs";
import { loadPrompts, removePrompt, savePrompts, upsertPrompt } from "./prompt-library.mjs";

type GatewayAlias = { name: string; modelPath?: string | null; context?: number | null };
type ChatState = { conversations: ChatConversation[]; activeId: string | null; loaded: boolean };
type ActiveRequest = { controller: AbortController; conversationId: string; messageId: string; startedAt: number };

function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
function modelName(value?: string | null) {
  return value
    ? value
        .split("/")
        .at(-1)
        ?.replace(/\.gguf$/i, "") || value
    : "Model not reported";
}
function elapsed(value: number) {
  return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}s`;
}
function downloadFile(name: string, type: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function fileSlug(value: string) {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "chat"
  );
}
function updatedDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

type ChatConfirmation = { title: string; detail: string; label: string; confirm: () => void };
function ConfirmChatAction({ value, close }: { value: ChatConfirmation; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="orbit-chat-confirm"
      aria-labelledby="chat-confirm-title"
      onCancel={close}
      onClose={close}
    >
      <h2 id="chat-confirm-title">{value.title}</h2>
      <p>{value.detail}</p>
      <div>
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className="orbit-chat-primary"
          onClick={() => {
            close();
            value.confirm();
          }}
        >
          {value.label}
        </button>
      </div>
    </dialog>
  );
}

function CodeBlock({ children, copy }: { children?: ReactNode; copy: (text: string, label?: string) => void }) {
  const code = Children.toArray(children)[0];
  const element = isValidElement<{ children?: ReactNode; className?: string }>(code) ? code : null;
  const content = typeof element?.props.children === "string" ? element.props.children : "";
  const language = element?.props.className?.match(/language-([^ ]+)/)?.[1] ?? "Code";
  return (
    <div className="orbit-chat-code">
      <div>
        <span>{language}</span>
        <button type="button" onClick={() => copy(content.replace(/\n$/, ""), "Code")} aria-label="Copy code">
          <Copy size={13} />
          Copy
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

const ChatMarkdown = memo(function ChatMarkdown({
  text,
  copy,
}: {
  text: string;
  copy: (text: string, label?: string) => void;
}) {
  const components = useMemo(
    () => ({
      pre: ({ children }: { children?: ReactNode }) => <CodeBlock copy={copy}>{children}</CodeBlock>,
      a: ({ href, children }: { href?: string; children?: ReactNode }) => (
        <a href={href} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      ),
      img: ({ alt }: { alt?: string }) => (
        <span className="orbit-chat-image-placeholder">
          [Image{alt ? `: ${alt}` : ""}; remote images are not loaded]
        </span>
      ),
    }),
    [copy],
  );
  return (
    <div className="orbit-chat-markdown">
      <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});

function snapshotPatch(snapshot: ChatStreamSnapshot): Partial<ChatMessage> {
  return {
    content: snapshot.content,
    reasoning: snapshot.reasoning,
    ...(snapshot.model ? { model: snapshot.model } : {}),
    ...(snapshot.finishReason ? { finishReason: snapshot.finishReason } : {}),
    metrics: {
      durationMs: snapshot.durationMs,
      ...(snapshot.firstTokenMs !== null ? { firstTokenMs: snapshot.firstTokenMs } : {}),
      ...(snapshot.tokensPerSecond !== null ? { tokensPerSecond: snapshot.tokensPerSecond } : {}),
      ...(snapshot.usage ? { usage: snapshot.usage } : {}),
    },
  };
}

export function ChatWorkspace({
  backendConnected,
  notify,
  runtimeStatus,
  routeDetail = null,
  setRouteDetail,
  onNavigate,
}: {
  backendConnected: boolean;
  notify: Notify;
  runtimeStatus?: InferenceRuntimeStatus | null;
  routeDetail?: string | null;
  setRouteDetail?: (detail: string | null) => void;
  onNavigate?: (page: string) => void;
}) {
  const [state, setState] = useState<ChatState>({ conversations: [], activeId: null, loaded: false });
  const [storageError, setStorageError] = useState("");
  const [storageProtected, setStorageProtected] = useState(false);
  const [aliases, setAliases] = useState<GatewayAlias[]>([{ name: "current" }]);
  const [aliasError, setAliasError] = useState("");
  const [generating, setGenerating] = useState(false);
  const [liveElapsed, setLiveElapsed] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [editingMessage, setEditingMessage] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [confirmation, setConfirmation] = useState<ChatConfirmation | null>(null);
  const [historyQuery, setHistoryQuery] = useState("");
  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
  const [checkTarget, setCheckTarget] = useState<ChatMessage | null>(null);
  const linkedChat = useRef(routeDetail);
  const notifyRef = useRef(notify);
  useEffect(() => {
    notifyRef.current = notify;
  });
  const searchInput = useRef<HTMLInputElement>(null);
  const dataRef = useRef(state);
  const storageBlocked = useRef(false);
  const mounted = useRef(false);
  const requestRef = useRef<ActiveRequest | null>(null);
  const persistenceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const historyPanel = useRef<HTMLElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const editInput = useRef<HTMLTextAreaElement>(null);
  const followBottom = useRef(true);
  const conversation = state.conversations.find((item) => item.id === state.activeId) ?? null;
  const selectedAlias = aliases.find((alias) => alias.name === conversation?.settings.alias);
  const aliasUnavailable = Boolean(conversation && !selectedAlias && !aliasError);

  const persist = useCallback(() => {
    if (storageBlocked.current || !dataRef.current.loaded) return;
    const result = saveChats(browserStorage(), dataRef.current.conversations, dataRef.current.activeId);
    if (mounted.current) setStorageError(result.error);
  }, []);

  const commit = useCallback(
    (next: ChatState) => {
      dataRef.current = next;
      if (mounted.current) setState(next);
      if (!persistenceTimer.current)
        persistenceTimer.current = setTimeout(() => {
          persistenceTimer.current = null;
          persist();
        }, 250);
    },
    [persist],
  );

  const updateConversation = useCallback(
    (id: string, update: (value: ChatConversation) => ChatConversation) => {
      const current = dataRef.current;
      commit({
        ...current,
        conversations: current.conversations.map((item) => (item.id === id ? update(item) : item)),
      });
    },
    [commit],
  );

  const updateMessage = useCallback(
    (conversationId: string, messageId: string, patch: Partial<ChatMessage>) => {
      updateConversation(conversationId, (item) => ({
        ...item,
        updatedAt: new Date().toISOString(),
        messages: item.messages.map((message) => (message.id === messageId ? { ...message, ...patch } : message)),
      }));
    },
    [updateConversation],
  );

  const stopGeneration = useCallback(
    (announce = true) => {
      const active = requestRef.current;
      if (!active) return;
      active.controller.abort();
      updateMessage(active.conversationId, active.messageId, {
        status: "cancelled",
        error: "Generation stopped. The partial reply was kept.",
        metrics: {
          ...dataRef.current.conversations
            .find((item) => item.id === active.conversationId)
            ?.messages.find((message) => message.id === active.messageId)?.metrics,
          durationMs: performance.now() - active.startedAt,
        },
      });
      requestRef.current = null;
      if (mounted.current) setGenerating(false);
      persist();
      if (announce) notify("Generation stopped; partial reply saved");
    },
    [notify, persist, updateMessage],
  );

  useEffect(() => {
    mounted.current = true;
    queueMicrotask(() => {
      if (!mounted.current) return;
      const loaded = loadChats(browserStorage());
      storageBlocked.current = Boolean(loaded.error);
      setStorageProtected(Boolean(loaded.error));
      setStorageError(loaded.error);
      const initial = loaded.conversations.length ? loaded.conversations : [createConversation()];
      const linked =
        linkedChat.current && initial.some((item) => item.id === linkedChat.current) ? linkedChat.current : null;
      if (linkedChat.current && !linked)
        notifyRef.current("That chat is not saved in this browser. Chats stay in the browser that created them.");
      linkedChat.current = null;
      setPrompts(loadPrompts(browserStorage()));
      const next = { conversations: initial, activeId: linked ?? loaded.activeId ?? initial[0].id, loaded: true };
      dataRef.current = next;
      setState(next);
    });
    const flush = () => persist();
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", flush);
    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("pagehide", flush);
      if (persistenceTimer.current) {
        clearTimeout(persistenceTimer.current);
        persistenceTimer.current = null;
      }
      const active = requestRef.current;
      if (active) {
        active.controller.abort();
        const current = dataRef.current;
        dataRef.current = {
          ...current,
          conversations: current.conversations.map((item) =>
            item.id === active.conversationId
              ? {
                  ...item,
                  messages: item.messages.map((message) =>
                    message.id === active.messageId
                      ? {
                          ...message,
                          status: "cancelled",
                          error: "Interrupted when this page closed. The partial reply was kept.",
                        }
                      : message,
                  ),
                }
              : item,
          ),
        };
        requestRef.current = null;
      }
      persist();
    };
  }, [persist]);

  useEffect(() => {
    if (!backendConnected) return;
    const controller = new AbortController();
    let alive = true;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const refresh = async () => {
      if (document.visibilityState === "hidden") return;
      timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        const response = await fetch("/api/gateway", { signal: controller.signal, cache: "no-store" });
        const payload = await response.json();
        if (!response.ok)
          throw new Error(
            typeof payload.error === "string" ? payload.error : "Gateway model names could not be loaded.",
          );
        if (!Array.isArray(payload.aliases))
          throw new Error("The gateway returned invalid model names. Update the Ubuntu backend.");
        const entries = payload.aliases.filter(
          (alias: GatewayAlias) => alias && typeof alias.name === "string" && /^[a-zA-Z0-9._-]{1,80}$/.test(alias.name),
        );
        if (!entries.some((alias: GatewayAlias) => alias.name === "current")) entries.unshift({ name: "current" });
        if (mounted.current && !controller.signal.aborted) {
          setAliases(entries);
          setAliasError("");
        }
      } catch (error) {
        if (mounted.current && alive)
          setAliasError(
            controller.signal.aborted
              ? "Gateway model discovery timed out. Check the Ubuntu connection."
              : error instanceof Error
                ? error.message
                : "Gateway model names could not be loaded.",
          );
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    };
    void refresh();
    return () => {
      alive = false;
      controller.abort();
      if (timeout) clearTimeout(timeout);
    };
  }, [backendConnected]);

  useEffect(() => {
    if (!generating) return;
    const timer = setInterval(() => {
      if (requestRef.current) setLiveElapsed(performance.now() - requestRef.current.startedAt);
    }, 250);
    return () => clearInterval(timer);
  }, [generating]);

  useEffect(() => {
    if (followBottom.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [conversation?.messages, settingsOpen]);

  useEffect(() => {
    const input = composerRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(190, input.scrollHeight)}px`;
  }, [conversation?.draft, state.loaded]);

  useEffect(() => {
    if (!historyOpen) return;
    historyPanel.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setHistoryOpen(false);
        historyButton.current?.focus();
      }
      if (event.key === "Tab") {
        const controls = Array.from(
          historyPanel.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), [tabindex="0"]',
          ) ?? [],
        ).filter((element) => element.getClientRects().length);
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    const resized = () => {
      if (window.innerWidth > 760) setHistoryOpen(false);
    };
    document.addEventListener("keydown", close);
    window.addEventListener("resize", resized);
    return () => {
      document.removeEventListener("keydown", close);
      window.removeEventListener("resize", resized);
    };
  }, [historyOpen]);

  useEffect(() => {
    if (renaming) renameInput.current?.focus();
    if (editingMessage) editInput.current?.focus();
  }, [renaming, editingMessage]);
  useEffect(() => {
    if (state.loaded) setRouteDetail?.(state.activeId);
  }, [state.loaded, state.activeId, setRouteDetail]);

  const copy = useCallback(
    (text: string, label = "Message") => {
      if (!navigator.clipboard?.writeText) {
        notify("Clipboard unavailable. Select the text to copy it.");
        return;
      }
      void navigator.clipboard
        .writeText(text)
        .then(() => notify(`${label} copied`))
        .catch(() => notify("Clipboard unavailable. Select the text to copy it."));
    },
    [notify],
  );

  const beginReply = useCallback(
    async (base: ChatConversation) => {
      if (requestRef.current || !backendConnected) {
        notify(
          !backendConnected
            ? "Connect to Ubuntu before sending a message"
            : "Stop the current reply before sending another message",
        );
        return;
      }
      if (base.messages.length >= CHAT_LIMITS.messages) {
        notify("This chat reached its message limit. Start a new chat.");
        return;
      }
      const messageId = newChatId();
      const assistant: ChatMessage = {
        id: messageId,
        role: "assistant",
        content: "",
        reasoning: "",
        createdAt: new Date().toISOString(),
        status: "streaming",
        metrics: {},
      };
      const next = { ...base, draft: "", updatedAt: new Date().toISOString(), messages: [...base.messages, assistant] };
      updateConversation(base.id, () => next);
      followBottom.current = true;
      setAtBottom(true);
      const controller = new AbortController();
      const startedAt = performance.now();
      const active = { controller, conversationId: base.id, messageId, startedAt };
      requestRef.current = active;
      setGenerating(true);
      setLiveElapsed(0);
      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          signal: controller.signal,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: base.settings.alias,
            messages: requestMessages(base),
            max_tokens: base.settings.maxTokens,
            temperature: base.settings.temperature,
            stream: true,
          }),
        });
        const result = await readChatResponse(response, {
          signal: controller.signal,
          startedAt,
          onUpdate: (snapshot) => {
            if (requestRef.current === active) updateMessage(base.id, messageId, snapshotPatch(snapshot));
          },
        });
        if (requestRef.current === active)
          updateMessage(base.id, messageId, { ...snapshotPatch(result), status: "complete" });
      } catch (error) {
        if (requestRef.current === active) {
          const cancelled = controller.signal.aborted || (error instanceof ChatStreamError && error.cancelled);
          updateMessage(base.id, messageId, {
            ...(error instanceof ChatStreamError
              ? snapshotPatch(error.snapshot)
              : { metrics: { durationMs: performance.now() - startedAt } }),
            status: cancelled ? "cancelled" : "error",
            error: cancelled
              ? "Generation stopped. The partial reply was kept."
              : error instanceof Error
                ? error.message
                : "The request failed. Retry or check the Ubuntu connection.",
          });
        }
      } finally {
        if (requestRef.current === active) {
          requestRef.current = null;
          if (mounted.current) setGenerating(false);
          persist();
        }
      }
    },
    [backendConnected, notify, persist, updateConversation, updateMessage],
  );

  const send = (event?: FormEvent) => {
    event?.preventDefault();
    const current = dataRef.current.conversations.find((item) => item.id === dataRef.current.activeId);
    if (!current || !current.draft.trim() || generating || aliasUnavailable) return;
    if (current.messages.length + 2 > CHAT_LIMITS.messages) {
      notify("This chat reached its message limit. Start a new chat.");
      return;
    }
    const text = current.draft.trim();
    const user: ChatMessage = {
      id: newChatId(),
      role: "user",
      content: text,
      reasoning: "",
      createdAt: new Date().toISOString(),
      status: "complete",
      metrics: {},
    };
    void beginReply({
      ...current,
      title: current.title === "New chat" ? conversationTitle(text) : current.title,
      messages: [...current.messages, user],
    });
  };

  const newConversation = () => {
    if (dataRef.current.conversations.length >= CHAT_LIMITS.conversations) {
      notify("Chat history is full. Delete an older chat before creating another.");
      return;
    }
    stopGeneration(false);
    const fresh = createConversation(conversation?.settings);
    commit({ ...dataRef.current, conversations: [fresh, ...dataRef.current.conversations], activeId: fresh.id });
    setEditingMessage(null);
    setRenaming(null);
    setHistoryOpen(false);
    setSettingsOpen(false);
    followBottom.current = true;
    setAtBottom(true);
    requestAnimationFrame(() => composerRef.current?.focus());
  };

  const selectConversation = (id: string) => {
    if (id !== dataRef.current.activeId) stopGeneration(false);
    commit({ ...dataRef.current, activeId: id });
    setHistoryOpen(false);
    setEditingMessage(null);
    setRenaming(null);
    followBottom.current = true;
    setAtBottom(true);
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    });
  };

  const deleteConversation = (item: ChatConversation) => {
    setConfirmation({
      title: "Delete this chat?",
      detail: `“${item.title}” and all its messages will be removed from this browser. You can undo this briefly from the notification.`,
      label: "Delete chat",
      confirm: () => removeConversation(item),
    });
  };
  const removeConversation = (item: ChatConversation) => {
    if (requestRef.current?.conversationId === item.id) stopGeneration(false);
    const remaining = dataRef.current.conversations.filter((chat) => chat.id !== item.id);
    if (!remaining.length) remaining.push(createConversation());
    commit({
      ...dataRef.current,
      conversations: remaining,
      activeId: dataRef.current.activeId === item.id ? remaining[0].id : dataRef.current.activeId,
    });
    setEditingMessage(null);
    setRenaming(null);
    followBottom.current = true;
    setAtBottom(true);
    notify(`“${item.title}” deleted`, {
      action: {
        label: "Undo",
        run: () => {
          const current = dataRef.current;
          if (current.conversations.some((chat) => chat.id === item.id)) return;
          // Drop the placeholder chat created when the last chat was deleted.
          const kept = current.conversations.filter(
            (chat) => chat.messages.length || chat.title !== "New chat" || chat.draft,
          );
          if (kept.length >= CHAT_LIMITS.conversations) {
            notify("Chat history is full; the deleted chat could not be restored", { tone: "error" });
            return;
          }
          commit({ ...current, conversations: [item, ...kept], activeId: item.id });
          notify("Chat restored", { tone: "success" });
        },
      },
    });
  };

  const saveRename = (event: FormEvent) => {
    event.preventDefault();
    if (renaming && renameText.trim())
      updateConversation(renaming, (item) => ({
        ...item,
        title: renameText.trim().slice(0, 100),
        updatedAt: new Date().toISOString(),
      }));
    setRenaming(null);
  };

  const setSettings = (patch: Partial<ChatSettings>) => {
    if (conversation && !generating)
      updateConversation(conversation.id, (item) => ({ ...item, settings: { ...item.settings, ...patch } }));
  };

  const resendEdited = () => {
    if (!conversation || !editingMessage || !editText.trim() || generating) return;
    if (!backendConnected) {
      notify("Connect to Ubuntu before resending");
      return;
    }
    const next = editConversationTurn(conversation, editingMessage, editText);
    setEditingMessage(null);
    void beginReply(next);
  };

  const regenerate = (message: ChatMessage) => {
    if (!conversation || generating) return;
    const index = conversation.messages.findIndex((entry) => entry.id === message.id);
    if (index < conversation.messages.length - 1) {
      setConfirmation({
        title: "Regenerate this reply?",
        detail: "This reply and all messages after it will be replaced.",
        label: "Regenerate",
        confirm: () => {
          void beginReply(retryConversationTurn(conversation, message.id));
        },
      });
      return;
    }
    void beginReply(retryConversationTurn(conversation, message.id));
  };

  const togglePin = (item: ChatConversation) => {
    updateConversation(item.id, (chat) => {
      const next = { ...chat };
      if (chat.pinned) delete next.pinned;
      else next.pinned = true;
      return next;
    });
    notify(item.pinned ? "Chat unpinned" : "Chat pinned");
  };

  const exportConversation = () => {
    if (!conversation?.messages.length) {
      notify("This chat has no messages to export");
      return;
    }
    downloadFile(`${fileSlug(conversation.title)}.md`, "text/markdown", conversationMarkdown(conversation));
  };
  const exportAll = () => {
    const chats = dataRef.current.conversations.filter((item) => item.messages.length);
    if (!chats.length) {
      notify("No chats with messages to export");
      return;
    }
    downloadFile(`orbit-chats-${new Date().toISOString().slice(0, 10)}.json`, "application/json", exportChats(chats));
    notify(`${chats.length} ${chats.length === 1 ? "chat" : "chats"} exported`);
  };
  const importFile = async (file: File) => {
    try {
      if (file.size > CHAT_LIMITS.storedCharacters) throw new Error("This file is larger than chat storage allows.");
      const { conversations: imported, skipped } = importChats(await file.text(), dataRef.current.conversations);
      if (!imported.length) {
        notify(
          skipped
            ? `No chats imported: ${skipped} invalid, or chat history is full (${CHAT_LIMITS.conversations} max)`
            : "The file contains no chats",
        );
        return;
      }
      commit({
        ...dataRef.current,
        conversations: [...imported, ...dataRef.current.conversations],
        activeId: imported[0].id,
      });
      notify(
        `${imported.length} ${imported.length === 1 ? "chat" : "chats"} imported${skipped ? ` · ${skipped} skipped` : ""}`,
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : "Chats could not be imported");
    }
  };

  const applyIntent = useRef<() => void>(() => undefined);
  useEffect(() => {
    applyIntent.current = () => {
      if (!dataRef.current.loaded) return;
      const intent = takeChatIntent();
      if (!intent) return;
      if (intent.type === "new") newConversation();
      else if (intent.type === "open") {
        if (dataRef.current.conversations.some((item) => item.id === intent.id)) selectConversation(intent.id);
        else notify("That chat is no longer saved");
      } else {
        if (window.innerWidth <= 760) setHistoryOpen(true);
        requestAnimationFrame(() => searchInput.current?.focus());
      }
    };
  });
  useEffect(() => {
    const listener = () => applyIntent.current();
    window.addEventListener(CHAT_INTENT_EVENT, listener);
    return () => window.removeEventListener(CHAT_INTENT_EVENT, listener);
  }, []);
  useEffect(() => {
    if (state.loaded) applyIntent.current();
  }, [state.loaded]);

  useEffect(() => {
    if (!generating) return;
    const stop = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !historyOpen &&
        !document.querySelector("dialog[open]")
      ) {
        event.preventDefault();
        stopGeneration();
      }
    };
    document.addEventListener("keydown", stop);
    return () => document.removeEventListener("keydown", stop);
  }, [generating, historyOpen, stopGeneration]);

  const matchingPrompt = conversation
    ? prompts.find((item) => item.text === conversation.settings.systemPrompt)
    : undefined;
  const applyPrompt = (id: string) => {
    const prompt = prompts.find((item) => item.id === id);
    if (!prompt || !conversation) return;
    setSettings({
      systemPrompt: prompt.text,
      ...(prompt.temperature !== undefined ? { temperature: prompt.temperature } : {}),
      ...(prompt.maxTokens !== undefined ? { maxTokens: prompt.maxTokens } : {}),
    });
    notify(`Using “${prompt.name}” for the next reply`);
  };
  const savePrompt = async () => {
    if (!conversation?.settings.systemPrompt.trim()) return;
    const name = await requestText({
      title: "Save system prompt",
      detail:
        "Saved in this browser with this chat’s temperature and output limit. Saving under an existing name replaces it.",
      field: "Name",
      initial: matchingPrompt?.name ?? "",
      label: "Save prompt",
      maxLength: 80,
    });
    if (!name) return;
    try {
      const next = upsertPrompt(prompts, {
        id: newChatId(),
        name,
        text: conversation.settings.systemPrompt,
        temperature: conversation.settings.temperature,
        maxTokens: conversation.settings.maxTokens,
      });
      setPrompts(next);
      if (savePrompts(browserStorage(), next)) notify(`Prompt “${name}” saved`, { tone: "success" });
      else notify("Browser storage is unavailable; the prompt lasts for this visit only", { tone: "error" });
    } catch (error) {
      notify((error as Error).message, { tone: "error" });
    }
  };
  const deletePrompt = async (prompt: SavedPrompt) => {
    if (
      !(await confirmAction({
        title: `Delete “${prompt.name}”?`,
        detail: "The saved prompt is removed from this browser. Chats already using its text are unchanged.",
        label: "Delete prompt",
        tone: "danger",
      }))
    )
      return;
    const next = removePrompt(prompts, prompt.id);
    setPrompts(next);
    savePrompts(browserStorage(), next);
    notify("Saved prompt deleted");
  };

  const contextTokens =
    selectedAlias?.context ??
    (conversation?.settings.alias === "current" && runtimeStatus?.healthy && runtimeStatus.context.totalTokens > 0
      ? Math.floor(runtimeStatus.context.totalTokens / Math.max(1, runtimeStatus.requests.slots))
      : null);
  const usage = conversation
    ? contextUsage({
        messages: conversation.messages,
        draft: conversation.draft,
        systemPrompt: conversation.settings.systemPrompt,
        contextTokens,
      })
    : null;

  const visibleChats = searchConversations(state.conversations, historyQuery);
  const lastMessage = conversation?.messages.at(-1);
  const waiting = generating && !lastMessage?.content && !lastMessage?.reasoning;
  const currentModel =
    selectedAlias?.modelPath || (conversation?.settings.alias === "current" ? runtimeStatus?.model.path : null);

  return (
    <section className={`orbit-chat${historyOpen ? " orbit-chat-history-open" : ""}`} aria-label="Local model chat">
      {confirmation && <ConfirmChatAction value={confirmation} close={() => setConfirmation(null)} />}
      {checkTarget && conversation && (
        <SaveCheckDialog
          conversation={conversation}
          message={checkTarget}
          close={() => setCheckTarget(null)}
          saved={(packName) =>
            notify(`Check saved to “${packName}”`, {
              tone: "success",
              ...(onNavigate ? { action: { label: "Open checks", run: () => onNavigate("Benchmarks") } } : {}),
            })
          }
        />
      )}
      {historyOpen && (
        <button
          type="button"
          className="orbit-chat-scrim"
          aria-label="Close chat history"
          onClick={() => {
            setHistoryOpen(false);
            historyButton.current?.focus();
          }}
        />
      )}
      <aside
        className="orbit-chat-history"
        ref={historyPanel}
        role={historyOpen ? "dialog" : undefined}
        aria-modal={historyOpen || undefined}
        aria-label="Conversation history"
      >
        <div className="orbit-chat-history-heading">
          <h2>Your chats</h2>
          <button
            type="button"
            className="orbit-chat-history-close"
            aria-label="Close chat history"
            onClick={() => {
              setHistoryOpen(false);
              historyButton.current?.focus();
            }}
          >
            <X size={17} />
          </button>
        </div>
        <button type="button" className="orbit-chat-new" onClick={newConversation} disabled={!state.loaded}>
          <Plus size={16} />
          New chat
        </button>
        <label className="orbit-chat-search">
          <Search size={14} aria-hidden="true" />
          <span className="orbit-chat-sr-only">Search chats</span>
          <input
            ref={searchInput}
            type="search"
            placeholder="Search chats"
            value={historyQuery}
            onChange={(event) => setHistoryQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && historyQuery) {
                event.stopPropagation();
                setHistoryQuery("");
              }
            }}
          />
        </label>
        <div className="orbit-chat-history-list">
          {historyQuery.trim() && !visibleChats.length && (
            <p className="orbit-chat-search-empty">No chats match “{historyQuery.trim()}”.</p>
          )}
          {visibleChats.map(({ conversation: item, snippet }) => (
            <div
              key={item.id}
              className={`orbit-chat-history-item${item.id === state.activeId ? " selected" : ""}${item.pinned ? " pinned" : ""}`}
            >
              {renaming === item.id ? (
                <form onSubmit={saveRename}>
                  <input
                    aria-label="Chat name"
                    ref={renameInput}
                    maxLength={100}
                    value={renameText}
                    onChange={(event) => setRenameText(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setRenaming(null);
                    }}
                  />
                  <div>
                    <button type="submit" disabled={!renameText.trim()} aria-label="Save chat name">
                      <Check size={13} />
                    </button>
                    <button type="button" aria-label="Cancel rename" onClick={() => setRenaming(null)}>
                      <X size={13} />
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    className="orbit-chat-history-select"
                    aria-current={item.id === state.activeId ? "true" : undefined}
                    title={item.title}
                    onClick={() => selectConversation(item.id)}
                  >
                    <span>
                      {item.pinned && <Pin size={11} aria-label="Pinned" />}
                      {item.title}
                    </span>
                    {snippet && <em className="orbit-chat-search-snippet">{snippet}</em>}
                    <small>
                      {updatedDate(item.updatedAt)}
                      {item.messages.length
                        ? ` · ${Math.floor(item.messages.length / 2)} ${item.messages.length < 4 ? "reply" : "replies"}`
                        : " · Empty"}
                    </small>
                  </button>
                  <div className="orbit-chat-history-actions">
                    <button
                      type="button"
                      title={item.pinned ? "Unpin chat" : "Pin chat"}
                      aria-label={`${item.pinned ? "Unpin" : "Pin"} ${item.title}`}
                      onClick={() => togglePin(item)}
                    >
                      {item.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                    </button>
                    <button
                      type="button"
                      title="Rename chat"
                      aria-label={`Rename ${item.title}`}
                      onClick={() => {
                        setRenaming(item.id);
                        setRenameText(item.title);
                      }}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      title="Delete chat"
                      aria-label={`Delete ${item.title}`}
                      onClick={() => deleteConversation(item)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
        <div className="orbit-chat-transfer">
          <button type="button" onClick={exportAll} disabled={!state.loaded} title="Download all chats as JSON">
            <Download size={13} />
            Export
          </button>
          <ChatImportButton disabled={!state.loaded || storageProtected} onFile={(file) => void importFile(file)} />
        </div>
        <p className="orbit-chat-history-note">
          History stays in this browser. Messages are sent to your Ubuntu model, not stored in gateway logs.
        </p>
      </aside>
      <div className="orbit-chat-main">
        <header className="orbit-chat-toolbar">
          <div className="orbit-chat-chat-title">
            <button
              type="button"
              ref={historyButton}
              className="orbit-chat-history-toggle"
              aria-expanded={historyOpen}
              aria-label="Open chat history"
              onClick={() => setHistoryOpen(true)}
            >
              <History size={17} />
            </button>
            <h2 title={conversation?.title}>{conversation?.title ?? "Chat"}</h2>
          </div>
          <div className="orbit-chat-toolbar-actions">
            <label className="orbit-chat-alias">
              <span className="orbit-chat-sr-only">Model alias</span>
              <select
                value={conversation?.settings.alias ?? "current"}
                disabled={generating || !state.loaded || !backendConnected}
                onChange={(event) => setSettings({ alias: event.target.value })}
              >
                {aliasUnavailable && (
                  <option value={conversation?.settings.alias}>{conversation?.settings.alias} (unavailable)</option>
                )}
                {aliases.map((alias) => (
                  <option key={alias.name} value={alias.name}>
                    {alias.name === "current" ? "Current model" : alias.name}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} aria-hidden="true" />
            </label>
            <button
              type="button"
              className="orbit-chat-settings-toggle"
              onClick={exportConversation}
              disabled={!conversation?.messages.length}
              aria-label="Export this chat as Markdown"
              title="Export this chat as Markdown"
            >
              <Download size={17} />
              <span>Export</span>
            </button>
            <button
              type="button"
              className={`orbit-chat-settings-toggle${settingsOpen ? " selected" : ""}`}
              aria-label="Chat settings"
              aria-expanded={settingsOpen}
              onClick={() => setSettingsOpen((open) => !open)}
            >
              <Settings2 size={17} />
              <span>Settings</span>
            </button>
          </div>
        </header>
        {storageError && (
          <div className="orbit-chat-notice warning" role="alert">
            <span>{storageError}</span>
            {storageProtected && (
              <button
                type="button"
                onClick={() => {
                  setConfirmation({
                    title: "Replace unreadable history?",
                    detail: "Save the chats currently shown here? Existing unreadable saved data will be overwritten.",
                    label: "Save current chats",
                    confirm: () => {
                      storageBlocked.current = false;
                      setStorageProtected(false);
                      persist();
                    },
                  });
                }}
              >
                Save current chats
              </button>
            )}
          </div>
        )}
        {aliasError && (
          <div className="orbit-chat-notice warning" role="status">
            {aliasError} The built-in current model is still available; saved aliases may be out of date.
          </div>
        )}
        {aliasUnavailable && (
          <div className="orbit-chat-notice warning" role="status">
            This chat’s model alias was removed. Choose an available model above before sending.
          </div>
        )}
        {settingsOpen && conversation && (
          <section className="orbit-chat-settings" aria-label="Chat settings">
            <div className="orbit-chat-settings-model">
              <span>
                {currentModel
                  ? modelName(currentModel)
                  : conversation.settings.alias === "current"
                    ? "The gateway will use the running model or last saved launch."
                    : "Saved gateway launch configuration"}
              </span>
              <p>Changing an alias can load another model. Settings apply to the next reply.</p>
            </div>
            <div className="orbit-chat-sampler-fields">
              <label>
                <span>Temperature</span>
                <input
                  type="number"
                  min="0"
                  max="2"
                  step="0.1"
                  value={conversation.settings.temperature}
                  disabled={generating}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (event.target.value && Number.isFinite(value) && value >= 0 && value <= 2)
                      setSettings({ temperature: value });
                  }}
                />
              </label>
              <label>
                <span>Output token limit</span>
                <input
                  type="number"
                  min="1"
                  max="65536"
                  step="1"
                  value={conversation.settings.maxTokens}
                  disabled={generating}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isInteger(value) && value >= 1 && value <= 65536) setSettings({ maxTokens: value });
                  }}
                />
              </label>
            </div>
            <div className="orbit-chat-prompt-library">
              <label>
                <span className="orbit-chat-sr-only">Saved system prompts</span>
                <select
                  value={matchingPrompt?.id ?? ""}
                  disabled={generating || !prompts.length}
                  onChange={(event) => applyPrompt(event.target.value)}
                >
                  <option value="">
                    {prompts.length
                      ? matchingPrompt
                        ? matchingPrompt.name
                        : "Use a saved prompt…"
                      : "No saved prompts yet"}
                  </option>
                  {prompts
                    .filter((item) => item.id !== matchingPrompt?.id)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                </select>
                <ChevronDown size={13} aria-hidden="true" />
              </label>
              <button
                type="button"
                disabled={generating || !conversation.settings.systemPrompt.trim()}
                onClick={() => void savePrompt()}
              >
                <Save size={13} />
                {matchingPrompt ? "Update" : "Save as…"}
              </button>
              {matchingPrompt && (
                <button
                  type="button"
                  aria-label={`Delete saved prompt ${matchingPrompt.name}`}
                  title="Delete saved prompt"
                  onClick={() => void deletePrompt(matchingPrompt)}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
            <label className="orbit-chat-system-prompt">
              <span>
                System prompt <small>Optional</small>
              </span>
              <textarea
                value={conversation.settings.systemPrompt}
                maxLength={30_000}
                rows={3}
                placeholder="Give the model instructions for this conversation…"
                disabled={generating}
                onChange={(event) => setSettings({ systemPrompt: event.target.value })}
              />
            </label>
          </section>
        )}
        <div
          className="orbit-chat-transcript"
          ref={scrollRef}
          onScroll={() => {
            const scroll = scrollRef.current;
            if (!scroll) return;
            const near = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 100;
            followBottom.current = near;
            setAtBottom(near);
          }}
        >
          {!state.loaded ? (
            <p className="orbit-chat-loading" role="status">
              Loading your chats…
            </p>
          ) : !conversation?.messages.length ? (
            <div className="orbit-chat-empty">
              <MessageSquareText size={25} strokeWidth={1.3} />
              <h3>A conversation with your local model.</h3>
              <p>Ask a question, work through an idea, or paste something you want help with.</p>
              <div className="orbit-chat-suggestions">
                {[
                  "Help me debug a piece of code",
                  "Think through a decision with me",
                  "Explain something step by step",
                ].map((suggestion) => (
                  <button
                    type="button"
                    key={suggestion}
                    onClick={() => {
                      if (conversation) updateConversation(conversation.id, (item) => ({ ...item, draft: suggestion }));
                      composerRef.current?.focus();
                    }}
                  >
                    {suggestion}
                    <ArrowUp size={13} />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="orbit-chat-messages">
              {conversation.messages.map((message) => (
                <article
                  className={`orbit-chat-message ${message.role}`}
                  key={message.id}
                  aria-label={message.role === "user" ? "Your message" : "Model reply"}
                >
                  <header>
                    <span>{message.role === "user" ? "You" : "Model"}</span>
                    {message.model && message.role === "assistant" && (
                      <small title={message.model}>{modelName(message.model)}</small>
                    )}
                    {message.status === "streaming" && (
                      <small className="orbit-chat-stream-status">
                        {message.content ? "Writing…" : message.reasoning ? "Thinking…" : "Waiting for model…"}
                      </small>
                    )}
                  </header>
                  {editingMessage === message.id ? (
                    <div className="orbit-chat-edit">
                      <textarea
                        aria-label="Edit message"
                        value={editText}
                        maxLength={CHAT_LIMITS.draftCharacters}
                        ref={editInput}
                        rows={4}
                        onChange={(event) => setEditText(event.target.value)}
                      />
                      <p>Resending replaces all messages after this one.</p>
                      <div>
                        <button type="button" onClick={() => setEditingMessage(null)}>
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="orbit-chat-primary"
                          disabled={!editText.trim() || generating || !backendConnected || aliasUnavailable}
                          onClick={resendEdited}
                        >
                          Resend message
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {message.reasoning && (
                        <details className="orbit-chat-reasoning">
                          <summary>
                            {message.status === "streaming" && !message.content ? "Thinking" : "Reasoning"}
                          </summary>
                          <ChatMarkdown text={message.reasoning} copy={copy} />
                        </details>
                      )}
                      {message.content ? (
                        message.role === "user" ? (
                          <div className="orbit-chat-user-text">{message.content}</div>
                        ) : (
                          <ChatMarkdown text={message.content} copy={copy} />
                        )
                      ) : message.status === "streaming" ? (
                        <div className="orbit-chat-waiting" role="status">
                          {message.reasoning ? "Waiting for the answer…" : "Waiting for the gateway and model…"}
                        </div>
                      ) : (
                        <p className="orbit-chat-no-answer">No visible answer</p>
                      )}
                      {message.error && (
                        <p
                          className={`orbit-chat-message-error${message.status === "cancelled" ? " cancelled" : ""}`}
                          role={message.status === "error" ? "alert" : "status"}
                        >
                          {message.error}
                        </p>
                      )}
                      {message.finishReason === "length" && (
                        <p className="orbit-chat-truncated">
                          Output limit reached. Increase it in Settings and regenerate for a longer answer.
                        </p>
                      )}
                      <footer>
                        <div className="orbit-chat-message-actions">
                          {message.content && (
                            <button
                              type="button"
                              onClick={() => copy(message.content)}
                              aria-label={message.role === "user" ? "Copy your message" : "Copy model reply"}
                              title="Copy message"
                            >
                              <Copy size={13} />
                              <span>Copy</span>
                            </button>
                          )}
                          {message.role === "user" ? (
                            <button
                              type="button"
                              disabled={generating}
                              onClick={() => {
                                setEditingMessage(message.id);
                                setEditText(message.content);
                              }}
                              title="Edit and resend message"
                            >
                              <Pencil size={13} />
                              <span>Edit</span>
                            </button>
                          ) : (
                            message.status !== "streaming" && (
                              <>
                                <button
                                  type="button"
                                  disabled={generating || !backendConnected || aliasUnavailable}
                                  onClick={() => regenerate(message)}
                                >
                                  <RotateCcw size={13} />
                                  <span>{message.status === "complete" ? "Regenerate" : "Retry"}</span>
                                </button>
                                {message.status === "complete" && message.content.trim() && (
                                  <button
                                    type="button"
                                    disabled={!backendConnected}
                                    onClick={() => setCheckTarget(message)}
                                    title="Save this exchange as a repeatable personal check"
                                  >
                                    <ClipboardCheck size={13} />
                                    <span>Save as check</span>
                                  </button>
                                )}
                              </>
                            )
                          )}
                        </div>
                        {message.role === "assistant" && message.status !== "streaming" && (
                          <div className="orbit-chat-metrics">
                            {message.finishReason && message.finishReason !== "stop" && (
                              <span>
                                {message.finishReason === "length"
                                  ? "Truncated"
                                  : message.finishReason.replaceAll("_", " ")}
                              </span>
                            )}
                            {message.metrics.durationMs != null && (
                              <span title="Total request time, including queue and model loading">
                                {elapsed(message.metrics.durationMs)} total
                              </span>
                            )}
                            {message.metrics.firstTokenMs != null && (
                              <span title="Time to first content or reasoning token, including queue and model loading">
                                {elapsed(message.metrics.firstTokenMs)} first token
                              </span>
                            )}
                            {message.metrics.usage?.completionTokens != null && (
                              <span
                                title={
                                  message.metrics.usage.promptTokens != null
                                    ? `${message.metrics.usage.promptTokens.toLocaleString()} input tokens reported by the model`
                                    : "Output tokens reported by the model"
                                }
                              >
                                {message.metrics.usage.completionTokens.toLocaleString()} output tokens
                              </span>
                            )}
                            {message.metrics.tokensPerSecond != null && (
                              <span title="Generation rate reported by the model">
                                {message.metrics.tokensPerSecond.toFixed(1)} tok/s
                              </span>
                            )}
                          </div>
                        )}
                      </footer>
                    </>
                  )}
                </article>
              ))}
            </div>
          )}
        </div>
        <div className="orbit-chat-composer-area">
          {usage && usage.level !== "ok" && (
            <div className={`orbit-chat-notice orbit-chat-context-warning ${usage.level}`} role="status">
              {usage.level === "critical"
                ? "This chat has nearly filled the model’s context. The next reply may be cut short or lose earlier messages."
                : "This chat is using most of the model’s context. Long chats eventually lose earlier messages."}{" "}
              <button type="button" onClick={newConversation}>
                Start a new chat
              </button>
            </div>
          )}
          {!atBottom && (
            <button
              type="button"
              className="orbit-chat-jump"
              onClick={() => {
                followBottom.current = true;
                setAtBottom(true);
                if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
              }}
            >
              <ArrowDown size={14} />
              Latest message
            </button>
          )}
          <form className="orbit-chat-composer" onSubmit={send}>
            <textarea
              ref={composerRef}
              aria-label="Message your local model"
              value={conversation?.draft ?? ""}
              rows={2}
              disabled={!state.loaded || !conversation}
              maxLength={CHAT_LIMITS.draftCharacters}
              placeholder="Message your local model…"
              onChange={(event) => {
                if (conversation)
                  updateConversation(conversation.id, (item) => ({ ...item, draft: event.target.value }));
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing &&
                  !window.matchMedia("(pointer: coarse)").matches
                ) {
                  event.preventDefault();
                  if (!generating) send();
                }
              }}
            />
            <div className="orbit-chat-composer-foot">
              {usage && (
                <span
                  className={`orbit-chat-context ${usage.level}`}
                  title={`${usage.estimated ? "About " : ""}${usage.used.toLocaleString()} of ${usage.total.toLocaleString()} context tokens${usage.estimated ? ". Newer text is estimated at four characters per token" : ", as reported by the model"}.`}
                >
                  <i aria-hidden="true">
                    <b style={{ width: `${usage.percent}%` }} />
                  </i>
                  {usage.estimated ? "≈" : ""}
                  {compactTokens(usage.used)} / {compactTokens(usage.total)}
                </span>
              )}
              <span>
                {generating
                  ? `${waiting ? "Waiting for model" : lastMessage?.content ? "Writing" : "Thinking"} · ${elapsed(liveElapsed)}`
                  : !backendConnected
                    ? "Ubuntu is disconnected. Your draft is saved locally."
                    : "Enter to send · Shift + Enter for a new line"}
              </span>
              {generating ? (
                <button type="button" className="orbit-chat-stop" onClick={() => stopGeneration()}>
                  <Square size={12} fill="currentColor" />
                  Stop
                </button>
              ) : (
                <button
                  type="submit"
                  className="orbit-chat-send"
                  disabled={
                    !backendConnected ||
                    !state.loaded ||
                    !conversation?.draft.trim() ||
                    aliasUnavailable ||
                    Boolean(editingMessage)
                  }
                  aria-label="Send message"
                >
                  <ArrowUp size={19} />
                </button>
              )}
            </div>
          </form>
          <p className="orbit-chat-composer-note">
            {conversation?.settings.alias === "current"
              ? "Uses your current model; the gateway can wake the last saved launch."
              : `Uses the ${conversation?.settings.alias ?? "current"} alias.`}{" "}
            Check important answers.
          </p>
        </div>
      </div>
    </section>
  );
}
