"use client";
import { createPortal } from "react-dom";
import { useAppearance } from "./appearance";
import { ChatArt } from "./chat-art";
import { downloadFile } from "./download";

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
  Box,
  BookOpen,
  CodeXml,
  Languages,
  Lightbulb,
  ListChecks,
  Map as MapIcon,
  PenLine,
  SquarePen,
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
import { displayModelName, orbitRequest } from "./orbit-api";
import type { InferenceRuntimeStatus } from "./orbit-api";
import { confirmAction, requestText } from "./dialogs";
import { copyWithToast } from "./clipboard";
import { SaveCheckDialog } from "./save-check-dialog";
import { compactTokens, contextUsage } from "./context-usage.mjs";
import type { SavedPrompt } from "./prompt-library.mjs";
import { loadPrompts, removePrompt, savePrompts, upsertPrompt } from "./prompt-library.mjs";

const starters = {
  halo: [
    { Icon: PenLine, title: "Help me write", draft: "Help me write a short email about " },
    { Icon: MapIcon, title: "Plan a trip", draft: "Help me plan a weekend in " },
    { Icon: Lightbulb, title: "Brainstorm", draft: "Suggest five different ideas for " },
    { Icon: CodeXml, title: "Write code", draft: "Write a function that " },
  ],
  paper: [
    { Icon: PenLine, title: "Help me write", draft: "Help me write a short note about " },
    { Icon: BookOpen, title: "Explain a topic", draft: "Explain this in plain language with one example. " },
    { Icon: Languages, title: "Translate text", draft: "Translate the following text into " },
    { Icon: ListChecks, title: "Organize my week", draft: "Help me plan my week. Start by asking about my priorities." },
  ],
};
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
  if (!value) return "Model not reported";
  const name = displayModelName(value).replace(/\.gguf$/i, "") || value;
  const starter = name.match(/^qwen(2\.5|3)-(0\.5|1\.5|4)b-instruct(?:-2507)?-q4_k_m$/i);
  return starter ? `Qwen${starter[1]} ${starter[2]}B` : name;
}
function elapsed(value: number) {
  return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}s`;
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
const countOf = (count: number, noun: string) => `${count} ${count === 1 ? noun : `${noun}s`}`;
const STOPPED = "Generation stopped. The partial reply was kept.";
const LIMIT_REACHED = "This chat reached its message limit. Start a new chat.";
function chatMessage(role: ChatMessage["role"], content: string, status: ChatMessage["status"]): ChatMessage {
  return { id: newChatId(), role, content, reasoning: "", createdAt: new Date().toISOString(), status, metrics: {} };
}
// Patch one message (and touch its chat) without mutating the stored state.
function withMessage(
  state: ChatState,
  conversationId: string,
  messageId: string,
  patch: Partial<ChatMessage> | ((message: ChatMessage) => Partial<ChatMessage>),
): ChatState {
  return {
    ...state,
    conversations: state.conversations.map((item) =>
      item.id !== conversationId
        ? item
        : {
            ...item,
            updatedAt: new Date().toISOString(),
            messages: item.messages.map((message) =>
              message.id === messageId ? { ...message, ...(typeof patch === "function" ? patch(message) : patch) } : message,
            ),
          },
    ),
  };
}
// A cancelled reply keeps its partial text and records how long it ran.
const cancelled =
  (active: ActiveRequest, error: string) =>
  (message: ChatMessage): Partial<ChatMessage> => ({
    status: "cancelled",
    error,
    metrics: { ...message.metrics, durationMs: performance.now() - active.startedAt },
  });
// Footer readings for a finished reply: [tooltip, text].
function replyMetrics({ finishReason, metrics }: ChatMessage): Array<[string | undefined, string]> {
  const { durationMs, firstTokenMs, usage, tokensPerSecond } = metrics;
  return [
    finishReason && finishReason !== "stop" ? [undefined, finishReason === "length" ? "Truncated" : finishReason.replaceAll("_", " ")] : null,
    durationMs != null ? ["Total request time, including queue and model loading", `${elapsed(durationMs)} total`] : null,
    firstTokenMs != null
      ? ["Time to first content or reasoning token, including queue and model loading", `${elapsed(firstTokenMs)} first token`]
      : null,
    usage?.completionTokens != null
      ? [
          usage.promptTokens != null
            ? `${usage.promptTokens.toLocaleString()} input tokens reported by the model`
            : "Output tokens reported by the model",
          `${usage.completionTokens.toLocaleString()} output tokens`,
        ]
      : null,
    tokensPerSecond != null ? ["Generation rate reported by the model", `${tokensPerSecond.toFixed(1)} tok/s`] : null,
  ].filter((entry): entry is [string | undefined, string] => entry !== null);
}

type ChatConfirmation = { title: string; detail: string; label: string; confirm: () => void };
function ConfirmChatAction({ value, close }: { value: ChatConfirmation; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="orbit-chat-confirm" aria-labelledby="chat-confirm-title" onCancel={close} onClose={close}>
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

const ChatMarkdown = memo(function ChatMarkdown({ text, copy }: { text: string; copy: (text: string, label?: string) => void }) {
  const components = useMemo(
    () => ({
      pre: ({ children }: { children?: ReactNode }) => <CodeBlock copy={copy}>{children}</CodeBlock>,
      a: ({ href, children }: { href?: string; children?: ReactNode }) => (
        <a href={href} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      ),
      img: ({ alt }: { alt?: string }) => (
        <span className="orbit-chat-image-placeholder">[Image{alt ? `: ${alt}` : ""}; remote images are not loaded]</span>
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

// Avoid reparsing the entire chain of thought for every token while it is hidden.
function ChatReasoning({ message, copy }: { message: ChatMessage; copy: (text: string, label?: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details className="orbit-chat-reasoning" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>{message.status === "streaming" && !message.content ? "Thinking" : "Reasoning"}</summary>
      {expanded && <ChatMarkdown text={message.reasoning} copy={copy} />}
    </details>
  );
}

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
  chatHeader,
  backendConnected,
  notify,
  runtimeStatus,
  inferenceService,
  routeDetail = null,
  setRouteDetail,
  onNavigate,
}: {
  chatHeader?: HTMLDivElement | null;
  backendConnected: boolean;
  notify: Notify;
  runtimeStatus?: InferenceRuntimeStatus | null;
  inferenceService?: { localEngine?: unknown } | null;
  routeDetail?: string | null;
  setRouteDetail?: (detail: string | null) => void;
  onNavigate?: (page: string) => void;
}) {
  const appearance = useAppearance();
  const paper = appearance.layout === "paper";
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
    if (persistenceTimer.current !== null) {
      clearTimeout(persistenceTimer.current);
      persistenceTimer.current = null;
    }
    if (storageBlocked.current || !dataRef.current.loaded) return;
    const result = saveChats(browserStorage(), dataRef.current.conversations, dataRef.current.activeId);
    if (mounted.current) setStorageError(result.error);
  }, []);

  const commit = useCallback(
    (next: ChatState) => {
      dataRef.current = next;
      if (mounted.current) setState(next);
      if (persistenceTimer.current === null) persistenceTimer.current = setTimeout(persist, 250);
    },
    [persist],
  );

  const updateConversation = useCallback(
    (id: string, update: (value: ChatConversation) => ChatConversation) => {
      const current = dataRef.current;
      commit({ ...current, conversations: current.conversations.map((item) => (item.id === id ? update(item) : item)) });
    },
    [commit],
  );

  const updateMessage = useCallback(
    (conversationId: string, messageId: string, patch: Parameters<typeof withMessage>[3]) =>
      commit(withMessage(dataRef.current, conversationId, messageId, patch)),
    [commit],
  );

  const stopGeneration = useCallback(
    (announce = true) => {
      const active = requestRef.current;
      if (!active) return;
      active.controller.abort();
      updateMessage(active.conversationId, active.messageId, cancelled(active, STOPPED));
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
      const linked = linkedChat.current && initial.some((item) => item.id === linkedChat.current) ? linkedChat.current : null;
      if (linkedChat.current && !linked) notifyRef.current("That chat is not saved in this browser. Chats stay in the browser that created them.");
      linkedChat.current = null;
      setPrompts(loadPrompts(browserStorage()));
      const next = { conversations: initial, activeId: linked ?? loaded.activeId ?? initial[0].id, loaded: true };
      dataRef.current = next;
      setState(next);
    });
    // Leaving an idle tab must not overwrite newer history saved by another tab.
    const flush = () => {
      if (persistenceTimer.current !== null) persist();
    };
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", flush);
    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("pagehide", flush);
      const active = requestRef.current;
      if (active) {
        active.controller.abort();
        dataRef.current = withMessage(
          dataRef.current,
          active.conversationId,
          active.messageId,
          cancelled(active, "Interrupted when this page closed. The partial reply was kept."),
        );
        requestRef.current = null;
      }
      if (active) persist();
      else flush();
    };
  }, [persist]);

  // Runs once per connection, even if the tab starts hidden, so the alias list never stays stale.
  useEffect(() => {
    if (!backendConnected) return;
    const controller = new AbortController();
    orbitRequest<{ aliases?: unknown }>("/api/gateway", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) })
      .then(({ aliases: listed }) => {
        if (!Array.isArray(listed)) throw new Error("The gateway returned invalid model names. Update the Orbit backend.");
        const entries = listed.filter((alias: GatewayAlias) => alias && typeof alias.name === "string" && /^[a-zA-Z0-9._-]{1,80}$/.test(alias.name));
        if (!entries.some((alias: GatewayAlias) => alias.name === "current")) entries.unshift({ name: "current" });
        if (controller.signal.aborted) return;
        setAliases(entries);
        setAliasError("");
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted)
          setAliasError(
            error.name === "TimeoutError"
              ? "Gateway model discovery timed out. Check the connection to Orbit."
              : error.message || "Gateway model names could not be loaded.",
          );
      });
    return () => controller.abort();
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
  }, [conversation?.messages, settingsOpen, appearance.font, appearance.textSize, appearance.width, paper]);

  useEffect(() => {
    const input = composerRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(190, input.scrollHeight)}px`;
  }, [conversation?.draft, state.loaded, appearance.font, appearance.textSize, appearance.width, paper]);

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
          historyPanel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]') ?? [],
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
      if (!paper && window.innerWidth > 760) setHistoryOpen(false);
    };
    resized();
    document.addEventListener("keydown", close);
    window.addEventListener("resize", resized);
    return () => {
      document.removeEventListener("keydown", close);
      window.removeEventListener("resize", resized);
    };
  }, [historyOpen, paper]);

  useEffect(() => {
    if (renaming) renameInput.current?.focus();
    if (editingMessage) editInput.current?.focus();
  }, [renaming, editingMessage]);
  useEffect(() => {
    if (state.loaded) setRouteDetail?.(state.activeId);
  }, [state.loaded, state.activeId, setRouteDetail]);

  const copy = useCallback((text: string, label = "Message") => void copyWithToast(text, label, notify), [notify]);
  const scrollToLatest = () => {
    followBottom.current = true;
    setAtBottom(true);
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  };
  // Switching or removing chats ends any edit or rename and follows the newest message again.
  const resetView = () => {
    setEditingMessage(null);
    setRenaming(null);
    followBottom.current = true;
    setAtBottom(true);
  };
  const closeHistory = () => {
    setHistoryOpen(false);
    historyButton.current?.focus();
  };
  const setDraft = (draft: string) => {
    if (conversation) updateConversation(conversation.id, (item) => ({ ...item, draft }));
  };

  const beginReply = useCallback(
    async (base: ChatConversation) => {
      if (requestRef.current || !backendConnected) {
        notify(!backendConnected ? "Connect to the host before sending a message" : "Stop the current reply before sending another message");
        return;
      }
      if (base.messages.length >= CHAT_LIMITS.messages) {
        notify(LIMIT_REACHED);
        return;
      }
      const assistant = chatMessage("assistant", "", "streaming");
      const messageId = assistant.id;
      const next = { ...base, updatedAt: new Date().toISOString(), messages: [...base.messages, assistant] };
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
          body: JSON.stringify({ model: base.settings.alias, messages: requestMessages(base), temperature: base.settings.temperature, stream: true }),
        });
        const result = await readChatResponse(response, {
          signal: controller.signal,
          startedAt,
          onUpdate: (snapshot) => {
            if (requestRef.current === active) updateMessage(base.id, messageId, snapshotPatch(snapshot));
          },
        });
        if (requestRef.current === active) updateMessage(base.id, messageId, { ...snapshotPatch(result), status: "complete" });
      } catch (error) {
        if (requestRef.current === active) {
          const cancelled = controller.signal.aborted || (error instanceof ChatStreamError && error.cancelled);
          updateMessage(base.id, messageId, {
            ...(error instanceof ChatStreamError ? snapshotPatch(error.snapshot) : { metrics: { durationMs: performance.now() - startedAt } }),
            status: cancelled ? "cancelled" : "error",
            error: cancelled ? STOPPED : error instanceof Error ? error.message : "The request failed. Retry or check the connection to Orbit.",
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
    // Enter must respect the same rules as the disabled send button, including an open message edit.
    if (!current || !current.draft.trim() || generating || aliasUnavailable || editingMessage) return;
    if (current.messages.length + 2 > CHAT_LIMITS.messages) {
      notify(LIMIT_REACHED);
      return;
    }
    const text = current.draft.trim();
    void beginReply({
      ...current,
      draft: "",
      title: current.title === "New chat" ? conversationTitle(text) : current.title,
      messages: [...current.messages, chatMessage("user", text, "complete")],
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
    resetView();
    setHistoryOpen(false);
    setSettingsOpen(false);
    requestAnimationFrame(() => composerRef.current?.focus());
  };

  const selectConversation = (id: string) => {
    if (id !== dataRef.current.activeId) stopGeneration(false);
    commit({ ...dataRef.current, activeId: id });
    setHistoryOpen(false);
    resetView();
    requestAnimationFrame(scrollToLatest);
  };

  const deleteConversation = (item: ChatConversation) => {
    setConfirmation({
      title: "Delete this chat?",
      detail: `“${item.title}” and all its messages will be removed from this browser. You can undo this briefly from the notification.`,
      label: "Delete chat",
      confirm: () => removeConversation(item.id),
    });
  };
  const removeConversation = (id: string) => {
    if (requestRef.current?.conversationId === id) stopGeneration(false);
    // The reply may have progressed or stopped while the delete dialog was open.
    const item = dataRef.current.conversations.find((chat) => chat.id === id);
    if (!item) return;
    const remaining = dataRef.current.conversations.filter((chat) => chat.id !== item.id);
    const placeholder = remaining.length ? null : createConversation();
    if (placeholder) remaining.push(placeholder);
    const deletingCurrent = dataRef.current.activeId === id;
    commit({ ...dataRef.current, conversations: remaining, activeId: deletingCurrent ? remaining[0].id : dataRef.current.activeId });
    if (deletingCurrent) resetView();
    notify(`“${item.title}” deleted`, {
      action: {
        label: "Undo",
        run: () => {
          const current = dataRef.current;
          if (current.conversations.some((chat) => chat.id === item.id)) return;
          // Drop the placeholder created when the last chat was deleted, unless it has been used since.
          const kept = current.conversations.filter((chat) => chat.id !== placeholder?.id || chat.messages.length || chat.draft);
          if (kept.length >= CHAT_LIMITS.conversations) {
            notify("Chat history is full; the deleted chat could not be restored", { tone: "error" });
            return;
          }
          const activeId = requestRef.current?.conversationId ?? item.id;
          commit({ ...current, conversations: [item, ...kept], activeId });
          if (mounted.current && activeId !== current.activeId) resetView();
          notify("Chat restored", { tone: "success" });
        },
      },
    });
  };

  const saveRename = (event: FormEvent) => {
    event.preventDefault();
    if (renaming && renameText.trim())
      updateConversation(renaming, (item) => ({ ...item, title: renameText.trim().slice(0, 100), updatedAt: new Date().toISOString() }));
    setRenaming(null);
  };

  const setSettings = (patch: Partial<ChatSettings>) => {
    if (conversation && !generating) updateConversation(conversation.id, (item) => ({ ...item, settings: { ...item.settings, ...patch } }));
  };

  const resendEdited = () => {
    if (!conversation || !editingMessage || !editText.trim() || generating) return;
    if (!backendConnected) return notify("Connect to the host before resending");
    setEditingMessage(null);
    void beginReply(editConversationTurn(conversation, editingMessage, editText));
  };

  const regenerate = (message: ChatMessage) => {
    if (!conversation || generating) return;
    // Read the chat when the reply starts so a draft typed while confirming is not lost.
    const retry = () => {
      const current = dataRef.current.conversations.find((item) => item.id === conversation.id);
      if (current) void beginReply(retryConversationTurn(current, message.id));
    };
    if (conversation.messages.at(-1)?.id === message.id) retry();
    else
      setConfirmation({
        title: "Regenerate this reply?",
        detail: "This reply and all messages after it will be replaced.",
        label: "Regenerate",
        confirm: retry,
      });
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
    notify(`${countOf(chats.length, "chat")} exported`);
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
      if (!mounted.current) return;
      const activeId = requestRef.current?.conversationId ?? imported[0].id;
      commit({ ...dataRef.current, conversations: [...imported, ...dataRef.current.conversations], activeId });
      if (activeId === imported[0].id) resetView();
      notify(`${countOf(imported.length, "chat")} imported${skipped ? ` · ${skipped} skipped` : ""}`);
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
        if (paper || window.innerWidth <= 760) setHistoryOpen(true);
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
      if (event.key === "Escape" && !event.defaultPrevented && !historyOpen && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        stopGeneration();
      }
    };
    document.addEventListener("keydown", stop);
    return () => document.removeEventListener("keydown", stop);
  }, [generating, historyOpen, stopGeneration]);

  const matchingPrompt = conversation ? prompts.find((item) => item.text === conversation.settings.systemPrompt) : undefined;
  const applyPrompt = (id: string) => {
    const prompt = prompts.find((item) => item.id === id);
    if (!prompt || !conversation) return;
    setSettings({ systemPrompt: prompt.text, ...(prompt.temperature !== undefined ? { temperature: prompt.temperature } : {}) });
    notify(`Using “${prompt.name}” for the next reply`);
  };
  const savePrompt = async () => {
    if (!conversation?.settings.systemPrompt.trim()) return;
    const name = await requestText({
      title: "Save system prompt",
      detail: "Saved in this browser with this chat’s temperature setting. Saving under an existing name replaces it.",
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
    ? contextUsage({ messages: conversation.messages, draft: conversation.draft, systemPrompt: conversation.settings.systemPrompt, contextTokens })
    : null;

  const visibleChats = useMemo(() => searchConversations(state.conversations, historyQuery), [state.conversations, historyQuery]);
  const welcome = state.loaded && !conversation?.messages.length && !settingsOpen;
  const lastMessage = conversation?.messages.at(-1);
  const waiting = generating && !lastMessage?.content && !lastMessage?.reasoning;
  const currentModel = selectedAlias?.modelPath || (conversation?.settings.alias === "current" ? runtimeStatus?.model.path : null);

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
      {historyOpen && <button type="button" className="orbit-chat-scrim" aria-label="Close chat history" onClick={closeHistory} />}
      <aside
        className="orbit-chat-history"
        ref={historyPanel}
        role={historyOpen ? "dialog" : undefined}
        aria-modal={historyOpen || undefined}
        aria-label="Conversation history"
      >
        <div className="orbit-chat-history-heading">
          <h2>Your chats</h2>
          <button type="button" className="orbit-chat-history-close" aria-label="Close chat history" onClick={closeHistory}>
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
          {historyQuery.trim() && !visibleChats.length && <p className="orbit-chat-search-empty">No chats match “{historyQuery.trim()}”.</p>}
          {visibleChats.map(({ conversation: item, snippet }) => (
            <div key={item.id} className={`orbit-chat-history-item${item.id === state.activeId ? " selected" : ""}${item.pinned ? " pinned" : ""}`}>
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
                      {new Date(item.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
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
                    <button type="button" title="Delete chat" aria-label={`Delete ${item.title}`} onClick={() => deleteConversation(item)}>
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
        <p className="orbit-chat-history-note">History stays in this browser. Your model runs locally.</p>
      </aside>
      <div className="orbit-chat-main" data-welcome={welcome}>
        {chatHeader &&
          createPortal(
            <>
              <button
                type="button"
                ref={historyButton}
                className="chat-open-history"
                aria-expanded={historyOpen}
                title="Open chat history"
                aria-label="Open chat history"
                onClick={() => setHistoryOpen(true)}
              >
                <History size={18} />
              </button>
              <h1 title={conversation?.title}>{conversation?.title ?? "Chat"}</h1>
              <button
                type="button"
                className="chat-header-new"
                title="New chat"
                aria-label="Start a new chat"
                onClick={newConversation}
                disabled={!state.loaded}
              >
                <SquarePen size={17} />
              </button>
              {Boolean(conversation?.messages.length) && (
                <button
                  type="button"
                  className="chat-export"
                  onClick={exportConversation}
                  disabled={!conversation?.messages.length}
                  aria-label="Export this chat as Markdown"
                  title="Export this chat as Markdown"
                >
                  <Download size={17} />
                </button>
              )}
            </>,
            chatHeader,
          )}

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
                    ? "Orbit will start your last model if needed."
                    : "Saved model settings"}
              </span>
              <p>Changes apply to your next message.</p>
            </div>
            <div className="orbit-chat-sampler-fields">
              <label>
                <span>Temperature</span>
                <input
                  type="number"
                  placeholder="Model default"
                  min={0}
                  max={2}
                  step={0.01}
                  value={conversation.settings.temperature ?? ""}
                  disabled={generating}
                  onChange={(event) => {
                    const value = event.target.valueAsNumber;
                    if (!event.target.value) setSettings({ temperature: undefined });
                    else if (value >= 0 && value <= 2) setSettings({ temperature: value });
                  }}
                />
              </label>
              <button
                type="button"
                disabled={generating || conversation.settings.temperature === undefined}
                onClick={() => setSettings({ temperature: undefined })}
              >
                Use model default
              </button>
            </div>
            <div className="orbit-chat-prompt-library">
              <label>
                <span className="orbit-chat-sr-only">Saved system prompts</span>
                <select
                  value={matchingPrompt?.id ?? ""}
                  disabled={generating || !prompts.length}
                  onChange={(event) => applyPrompt(event.target.value)}
                >
                  <option value="">{prompts.length ? (matchingPrompt ? matchingPrompt.name : "Use a saved prompt…") : "No saved prompts yet"}</option>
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
              <button type="button" disabled={generating || !conversation.settings.systemPrompt.trim()} onClick={() => void savePrompt()}>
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
          ) : conversation?.messages.length ? (
            <div className="orbit-chat-messages" key={conversation.id}>
              {conversation.messages.map((message) => (
                <article
                  className={`orbit-chat-message ${message.role}`}
                  key={message.id}
                  aria-label={message.role === "user" ? "Your message" : "Model reply"}
                >
                  <header>
                    <span>{message.role === "user" ? "You" : "Model"}</span>
                    {message.model && message.role === "assistant" && <small title={message.model}>{modelName(message.model)}</small>}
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
                      {message.reasoning && <ChatReasoning message={message} copy={copy} />}
                      {message.content ? (
                        message.role === "user" ? (
                          <div className="orbit-chat-user-text">{message.content}</div>
                        ) : (
                          <ChatMarkdown text={message.content} copy={copy} />
                        )
                      ) : message.status === "streaming" ? (
                        <div className="orbit-chat-waiting" role="status">
                          {message.reasoning ? "Waiting for the answer…" : "Waiting for the model…"}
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
                        <p className="orbit-chat-truncated">The model stopped before finishing. Ask it to continue or try a longer context.</p>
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
                                  disabled={generating || !backendConnected || aliasUnavailable || Boolean(editingMessage)}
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
                            {replyMetrics(message).map(([title, text]) => (
                              <span key={text} title={title}>
                                {text}
                              </span>
                            ))}
                          </div>
                        )}
                      </footer>
                    </>
                  )}
                </article>
              ))}
            </div>
          ) : null}
        </div>
        <div className="orbit-chat-composer-area">
          {welcome && (
            <div className="chat-intro" data-enter>
              {appearance.artwork === "show" && <ChatArt layout={appearance.layout} />}
              <h2>{paper ? "Start a conversation" : "What’s on your mind?"}</h2>
            </div>
          )}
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
            <button type="button" className="orbit-chat-jump" onClick={scrollToLatest}>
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
              title="Enter to send · Shift + Enter for a new line"
              placeholder={paper ? "Write a message…" : "Ask anything…"}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !window.matchMedia("(pointer: coarse)").matches) {
                  event.preventDefault();
                  if (!generating) send();
                }
              }}
            />
            <div className="orbit-chat-composer-foot">
              <label className="orbit-chat-alias">
                <Box size={16} aria-hidden="true" />
                <span className="orbit-chat-sr-only">Chat model</span>
                <select
                  value={conversation?.settings.alias ?? "current"}
                  disabled={generating || !state.loaded || !backendConnected}
                  onChange={(event) => (event.target.value === ":choose" ? onNavigate?.("Setup") : setSettings({ alias: event.target.value }))}
                >
                  {aliasUnavailable && <option value={conversation?.settings.alias}>{conversation?.settings.alias} (unavailable)</option>}
                  {aliases.map((alias) => (
                    <option key={alias.name} value={alias.name}>
                      {alias.name === "current" ? (runtimeStatus?.model.path ? modelName(runtimeStatus.model.path) : "Current model") : alias.name}
                    </option>
                  ))}
                  {Boolean(inferenceService?.localEngine) && onNavigate && <option value=":choose">Choose a model…</option>}
                </select>
                <ChevronDown size={13} aria-hidden="true" />
              </label>
              {usage && (!welcome || usage.level !== "ok") && (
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
              <span className="chat-input-hint" data-idle={!generating && backendConnected}>
                {generating
                  ? `${waiting ? "Waiting for model" : lastMessage?.content ? "Writing" : "Thinking"} · ${elapsed(liveElapsed)}`
                  : !backendConnected
                    ? "Orbit is disconnected. Your draft is saved locally."
                    : "Enter to send · Shift + Enter for a new line"}
              </span>
              <button
                type="button"
                className={`orbit-chat-settings-toggle${settingsOpen ? " selected" : ""}`}
                aria-label="Chat settings"
                title="Chat settings"
                aria-expanded={settingsOpen}
                onClick={() => setSettingsOpen((open) => !open)}
              >
                <Settings2 size={17} />
              </button>
              {generating ? (
                <button type="button" className="orbit-chat-stop" onClick={() => stopGeneration()}>
                  <Square size={12} fill="currentColor" />
                  Stop
                </button>
              ) : (
                <button
                  type="submit"
                  className="orbit-chat-send"
                  disabled={!backendConnected || !state.loaded || !conversation?.draft.trim() || aliasUnavailable || Boolean(editingMessage)}
                  aria-label="Send message"
                >
                  <ArrowUp size={19} />
                </button>
              )}
            </div>
          </form>
          {welcome && (
            <div className="chat-starters" data-drafting={Boolean(conversation?.draft)}>
              {starters[paper ? "paper" : "halo"].map(({ Icon, title, draft }) => (
                <button
                  type="button"
                  key={title}
                  onClick={() => {
                    setDraft(draft);
                    composerRef.current?.focus();
                  }}
                >
                  <Icon size={16} />
                  {title}
                </button>
              ))}
            </div>
          )}
          <p className="orbit-chat-composer-note">
            {conversation?.settings.alias === "current"
              ? "Orbit starts your model when you send a message."
              : `Uses the ${conversation?.settings.alias ?? "current"} alias.`}{" "}
            Check important answers.
          </p>
        </div>
      </div>
    </section>
  );
}
