export const CHAT_STORAGE_KEY = "orbit.chat.v1";
export const CHAT_LIMITS = Object.freeze({
  conversations: 50,
  messages: 300,
  messageCharacters: 300_000,
  storedCharacters: 3_000_000,
  draftCharacters: 60_000,
});
export const DEFAULT_CHAT_SETTINGS = Object.freeze({
  alias: "current",
  temperature: 0.7,
  maxTokens: 4096,
  systemPrompt: "",
});

const object = (value) => Boolean(value && typeof value === "object" && !Array.isArray(value));
const finite = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const date = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));
const id = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
const clipped = (value, length) => (typeof value === "string" ? value.slice(0, length) : "");

export function newChatId() {
  return (
    globalThis.crypto?.randomUUID?.() ?? `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
  );
}

export function normalizeChatSettings(value) {
  const source = object(value) ? value : {};
  return {
    alias: typeof source.alias === "string" && /^[a-zA-Z0-9._-]{1,80}$/.test(source.alias) ? source.alias : "current",
    temperature: finite(source.temperature) && source.temperature <= 2 ? source.temperature : 0.7,
    maxTokens:
      Number.isInteger(source.maxTokens) && source.maxTokens >= 1 && source.maxTokens <= 65_536
        ? source.maxTokens
        : 4096,
    systemPrompt: clipped(source.systemPrompt, 30_000),
  };
}

export function createConversation(settings = DEFAULT_CHAT_SETTINGS) {
  const now = new Date().toISOString();
  return {
    id: newChatId(),
    title: "New chat",
    createdAt: now,
    updatedAt: now,
    settings: normalizeChatSettings(settings),
    draft: "",
    messages: [],
  };
}

function normalizeUsage(value) {
  if (!object(value)) return undefined;
  const usage = {};
  for (const key of ["promptTokens", "completionTokens", "totalTokens"])
    if (Number.isSafeInteger(value[key]) && value[key] >= 0) usage[key] = value[key];
  return Object.keys(usage).length ? usage : undefined;
}

function normalizeMessage(value) {
  if (
    !object(value) ||
    !id(value.id) ||
    !["user", "assistant"].includes(value.role) ||
    typeof value.content !== "string" ||
    !date(value.createdAt)
  )
    return null;
  if (
    value.content.length > CHAT_LIMITS.messageCharacters ||
    (typeof value.reasoning === "string" && value.reasoning.length > CHAT_LIMITS.messageCharacters)
  )
    return null;
  const status = ["complete", "cancelled", "error", "streaming"].includes(value.status) ? value.status : "complete";
  const metrics = object(value.metrics) ? value.metrics : {};
  const restored = status === "streaming";
  return {
    id: value.id,
    role: value.role,
    content: value.content,
    reasoning: clipped(value.reasoning, CHAT_LIMITS.messageCharacters),
    createdAt: value.createdAt,
    status: restored ? "cancelled" : status,
    ...(restored
      ? { error: "Interrupted when this page closed. The partial reply was kept." }
      : typeof value.error === "string"
        ? { error: clipped(value.error, 1200) }
        : {}),
    ...(typeof value.model === "string" ? { model: clipped(value.model, 300) } : {}),
    ...(typeof value.finishReason === "string" ? { finishReason: clipped(value.finishReason, 80) } : {}),
    metrics: {
      ...(finite(metrics.durationMs) ? { durationMs: metrics.durationMs } : {}),
      ...(finite(metrics.firstTokenMs) ? { firstTokenMs: metrics.firstTokenMs } : {}),
      ...(finite(metrics.tokensPerSecond) ? { tokensPerSecond: metrics.tokensPerSecond } : {}),
      ...(normalizeUsage(metrics.usage) ? { usage: normalizeUsage(metrics.usage) } : {}),
    },
  };
}

function normalizeConversation(candidate) {
  if (
    !object(candidate) ||
    !id(candidate.id) ||
    !date(candidate.createdAt) ||
    !date(candidate.updatedAt) ||
    !Array.isArray(candidate.messages) ||
    candidate.messages.length > CHAT_LIMITS.messages
  )
    return null;
  const messages = candidate.messages.map(normalizeMessage);
  if (messages.some((message) => !message) || new Set(messages.map((message) => message.id)).size !== messages.length)
    return null;
  return {
    id: candidate.id,
    title: clipped(candidate.title, 100).trim() || "New chat",
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
    ...(candidate.pinned === true ? { pinned: true } : {}),
    settings: normalizeChatSettings(candidate.settings),
    draft: clipped(candidate.draft, CHAT_LIMITS.draftCharacters),
    messages,
  };
}

export function loadChats(storage) {
  try {
    const raw = storage?.getItem(CHAT_STORAGE_KEY);
    if (!raw) return { conversations: [], activeId: null, error: "" };
    if (raw.length > CHAT_LIMITS.storedCharacters)
      throw new Error("Saved chat history is too large to load safely. Your existing storage was not changed.");
    const payload = JSON.parse(raw);
    if (!object(payload) || payload.version !== 1 || !Array.isArray(payload.conversations))
      throw new Error("Saved chat history could not be read. Your existing storage was not changed.");
    const conversations = [];
    const seen = new Set();
    let skipped = 0;
    for (const candidate of payload.conversations.slice(0, CHAT_LIMITS.conversations)) {
      const conversation = normalizeConversation(candidate);
      if (!conversation || seen.has(conversation.id)) {
        skipped++;
        continue;
      }
      seen.add(conversation.id);
      conversations.push(conversation);
    }
    return {
      conversations,
      activeId: conversations.some((conversation) => conversation.id === payload.activeId)
        ? payload.activeId
        : (conversations[0]?.id ?? null),
      error:
        skipped || payload.conversations.length > CHAT_LIMITS.conversations
          ? "Some invalid or oversized saved chats were not loaded. Your existing storage was not changed."
          : "",
    };
  } catch (error) {
    return {
      conversations: [],
      activeId: null,
      error:
        error instanceof SyntaxError
          ? "Saved chat history contains invalid data. Your existing storage was not changed."
          : error instanceof Error
            ? error.message
            : "Chat storage is unavailable.",
    };
  }
}

export function saveChats(storage, conversations, activeId) {
  try {
    if (!storage) throw new Error("Browser storage is unavailable. Chats will remain in this page only.");
    if (
      conversations.length > CHAT_LIMITS.conversations ||
      conversations.some(
        (conversation) =>
          conversation.messages.length > CHAT_LIMITS.messages ||
          conversation.messages.some(
            (message) =>
              message.content.length > CHAT_LIMITS.messageCharacters ||
              (message.reasoning?.length ?? 0) > CHAT_LIMITS.messageCharacters,
          ),
      )
    )
      throw new Error(
        "Chat history reached its storage limit. Delete or copy older chats before continuing; current messages are still in this page.",
      );
    const raw = JSON.stringify({ version: 1, activeId, conversations });
    if (raw.length > CHAT_LIMITS.storedCharacters)
      throw new Error(
        "Chat history reached its storage limit. Delete or copy older chats before continuing; current messages are still in this page.",
      );
    storage.setItem(CHAT_STORAGE_KEY, raw);
    return { ok: true, error: "" };
  } catch (error) {
    return {
      ok: false,
      error:
        error?.name === "QuotaExceededError"
          ? "Browser storage is full. New replies remain in this page but cannot be saved. Copy them or delete older chats."
          : error instanceof Error
            ? error.message
            : "Chats could not be saved in this browser.",
    };
  }
}

export function conversationTitle(text) {
  return text.replace(/\s+/g, " ").trim().slice(0, 72) || "New chat";
}

export function requestMessages(conversation) {
  const messages = conversation.messages
    .filter((message) => message.content.trim() && message.status !== "streaming")
    .map((message) => ({ role: message.role, content: message.content }));
  return conversation.settings.systemPrompt.trim()
    ? [{ role: "system", content: conversation.settings.systemPrompt }, ...messages]
    : messages;
}

export function editConversationTurn(conversation, messageId, content) {
  const index = conversation.messages.findIndex((message) => message.id === messageId && message.role === "user");
  if (index < 0 || !content.trim()) throw new Error("Choose a user message and enter text before resending.");
  return {
    ...conversation,
    updatedAt: new Date().toISOString(),
    messages: [...conversation.messages.slice(0, index), { ...conversation.messages[index], content: content.trim() }],
  };
}

export function retryConversationTurn(conversation, messageId) {
  const index = conversation.messages.findIndex((message) => message.id === messageId && message.role === "assistant");
  if (index < 1 || conversation.messages[index - 1].role !== "user")
    throw new Error("This reply has no user message to retry.");
  return { ...conversation, updatedAt: new Date().toISOString(), messages: conversation.messages.slice(0, index) };
}

// Pinned chats first; otherwise keep the stored (most recent first) order.
export function orderConversations(conversations) {
  return [...conversations.filter((item) => item.pinned), ...conversations.filter((item) => !item.pinned)];
}

const SNIPPET_RADIUS = 40;
export function searchConversations(conversations, query) {
  const needle = query.replace(/\s+/g, " ").trim().toLowerCase();
  if (!needle) return orderConversations(conversations).map((conversation) => ({ conversation, snippet: "" }));
  const results = [];
  for (const conversation of orderConversations(conversations)) {
    if (conversation.title.toLowerCase().includes(needle)) {
      results.push({ conversation, snippet: "" });
      continue;
    }
    for (const message of conversation.messages) {
      const flat = message.content.replace(/\s+/g, " ");
      const index = flat.toLowerCase().indexOf(needle);
      if (index < 0) continue;
      const start = Math.max(0, index - SNIPPET_RADIUS);
      const end = Math.min(flat.length, index + needle.length + SNIPPET_RADIUS);
      results.push({
        conversation,
        snippet: `${start ? "…" : ""}${flat.slice(start, end).trim()}${end < flat.length ? "…" : ""}`,
      });
      break;
    }
  }
  return results;
}

export function conversationMarkdown(conversation) {
  const lines = [
    `# ${conversation.title}`,
    "",
    `_Exported from Orbit · ${new Date(conversation.updatedAt).toLocaleString()} · alias \`${conversation.settings.alias}\` · temperature ${conversation.settings.temperature}_`,
    "",
  ];
  if (conversation.settings.systemPrompt.trim())
    lines.push("## System", "", conversation.settings.systemPrompt.trim(), "");
  for (const message of conversation.messages) {
    if (!message.content.trim() && !message.reasoning.trim()) continue;
    lines.push(
      `## ${message.role === "user" ? "You" : `Model${message.model ? ` (${message.model.split("/").at(-1)})` : ""}`}`,
      "",
    );
    if (message.reasoning.trim())
      lines.push("<details><summary>Reasoning</summary>", "", message.reasoning.trim(), "", "</details>", "");
    lines.push(message.content.trim() || "_No visible answer_", "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function exportChats(conversations) {
  return JSON.stringify(
    {
      format: "orbit-chats",
      version: 1,
      exportedAt: new Date().toISOString(),
      conversations: conversations.map((conversation) => ({ ...conversation, draft: "" })),
    },
    null,
    2,
  );
}

// Imported chats never overwrite existing ones: colliding ids get fresh ids.
export function importChats(text, existing) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error("This file is not valid JSON. Choose a file exported from Orbit chats.");
  }
  if (
    !object(payload) ||
    payload.format !== "orbit-chats" ||
    payload.version !== 1 ||
    !Array.isArray(payload.conversations)
  )
    throw new Error("This file is not an Orbit chat export.");
  const taken = new Set(existing.map((conversation) => conversation.id));
  const room = CHAT_LIMITS.conversations - existing.length;
  const imported = [];
  let skipped = 0;
  for (const candidate of payload.conversations) {
    const conversation = normalizeConversation(candidate);
    if (!conversation) {
      skipped++;
      continue;
    }
    if (imported.length >= room) {
      skipped++;
      continue;
    }
    if (taken.has(conversation.id)) conversation.id = newChatId();
    taken.add(conversation.id);
    imported.push(conversation);
  }
  return { conversations: imported, skipped };
}
