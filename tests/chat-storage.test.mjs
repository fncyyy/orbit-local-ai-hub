import assert from "node:assert/strict";
import test from "node:test";
import { CHAT_LIMITS, CHAT_STORAGE_KEY, conversationTitle, createConversation, editConversationTurn, loadChats, normalizeChatSettings, requestMessages, retryConversationTurn, saveChats } from "../app/chat-storage.mjs";

function memoryStorage() { const values = new Map(); return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }; }
function message(role, content, extra = {}) { return { id: crypto.randomUUID(), role, content, reasoning: "", status: "complete", metrics: {}, createdAt: new Date().toISOString(), ...extra }; }

test("new chats use a real unique id and no output cap with an empty system prompt", () => {
  const first = createConversation();
  const second = createConversation();
  assert.notEqual(first.id, second.id);
  assert.equal(first.settings.alias, "current");
  assert.equal(first.settings.maxTokens, undefined);
  assert.equal(first.settings.systemPrompt, "");
  assert.deepEqual(first.messages, []);
});

test("durable history preserves title, draft, alias, model identity, measured usage and timing", () => {
  const storage = memoryStorage();
  const chat = createConversation({ alias: "coding", temperature: 0.3, maxTokens: 8192, systemPrompt: "Be precise." });
  chat.title = "My code review";
  chat.draft = "Follow up";
  chat.messages = [message("user", "hello"), message("assistant", "world", { model: "observed-gguf", finishReason: "stop", metrics: { durationMs: 4500, firstTokenMs: 230, tokensPerSecond: 25.4, usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 } } })];
  assert.equal(saveChats(storage, [chat], chat.id).ok, true);
  const result = loadChats(storage);
  assert.equal(result.error, "");
  assert.deepEqual(result.conversations, [chat]);
  assert.equal(result.activeId, chat.id);
});

test("partial streamed answers recover as interrupted rather than stuck streaming", () => {
  const storage = memoryStorage();
  const chat = createConversation();
  chat.messages = [message("user", "question"), message("assistant", "partial answer", { status: "streaming", reasoning: "partial reasoning" })];
  saveChats(storage, [chat], chat.id);
  const recovered = loadChats(storage).conversations[0].messages[1];
  assert.equal(recovered.status, "cancelled");
  assert.equal(recovered.content, "partial answer");
  assert.equal(recovered.reasoning, "partial reasoning");
  assert.match(recovered.error, /Interrupted/);
});

test("malformed storage and wrong version do not rewrite existing data", () => {
  const storage = memoryStorage();
  for (const raw of ["{bad", JSON.stringify({ version: 2, conversations: [] }), JSON.stringify({ version: 1, conversations: "bad" })]) {
    storage.setItem(CHAT_STORAGE_KEY, raw);
    assert.match(loadChats(storage).error, /not changed/);
    assert.equal(storage.getItem(CHAT_STORAGE_KEY), raw);
  }
});

test("invalid IDs, duplicate chats, invalid messages and oversized histories are rejected", () => {
  const storage = memoryStorage();
  const good = createConversation();
  const broken = { ...createConversation(), messages: [message("tool", "not a supported role")] };
  const oversized = { ...createConversation(), messages: Array.from({ length: CHAT_LIMITS.messages + 1 }, () => message("user", "text")) };
  storage.setItem(CHAT_STORAGE_KEY, JSON.stringify({ version: 1, activeId: "missing", conversations: [{ ...good, id: "<script>" }, good, good, broken, oversized] }));
  const result = loadChats(storage);
  assert.equal(result.conversations.length, 1);
  assert.equal(result.activeId, good.id);
  assert.match(result.error, /invalid or oversized/);
});

test("settings validate bounds and do not accept unsafe aliases or NaN", () => {
  assert.deepEqual(normalizeChatSettings({ alias: "../../etc", temperature: NaN, maxTokens: -1, systemPrompt: 5 }), { alias: "current", temperature: undefined, systemPrompt: "" });
  assert.equal(normalizeChatSettings({ alias: "valid-alias.1", temperature: 0, maxTokens: 1 }).temperature, 0);
  assert.equal(normalizeChatSettings({ temperature: 2, maxTokens: 65_536 }).maxTokens, undefined);
  assert.equal(normalizeChatSettings({ temperature: 2.1, maxTokens: 65_537 }).maxTokens, undefined);
});

test("storage exceptions and quota failures keep in-memory data intact", () => {
  const chat = createConversation();
  chat.messages.push(message("user", "Keep this message"));
  const locked = { getItem() { throw new Error("Storage denied"); }, setItem() { throw new DOMException("Quota", "QuotaExceededError"); } };
  assert.match(loadChats(locked).error, /Storage denied/);
  assert.match(saveChats(locked, [chat], chat.id).error, /storage is full/);
  assert.equal(chat.messages[0].content, "Keep this message");
  assert.equal(saveChats(null, [chat], chat.id).ok, false);
});

test("storage limits fail explicitly instead of silently deleting older conversations", () => {
  const storage = memoryStorage();
  storage.setItem(CHAT_STORAGE_KEY, "original");
  const chats = Array.from({ length: CHAT_LIMITS.conversations + 1 }, () => createConversation());
  assert.equal(saveChats(storage, chats, chats[0].id).ok, false);
  assert.equal(storage.getItem(CHAT_STORAGE_KEY), "original");
  const chat = createConversation();
  chat.messages = [message("assistant", "x".repeat(610000))];
  assert.equal(saveChats(storage, [chat], chat.id).ok, true);
  assert.equal(loadChats(storage).conversations[0].messages[0].content.length,610000);
  chat.messages = [message("assistant", "x".repeat(CHAT_LIMITS.storedCharacters + 1))];
  assert.equal(saveChats(storage, [chat], chat.id).ok, false);
});

test("requests use real message history and system prompt but never send reasoning or failed empty answers", () => {
  const chat = createConversation();
  chat.settings.systemPrompt = "Be helpful.";
  chat.messages = [message("user", "one"), message("assistant", "answer", { reasoning: "PRIVATE_THOUGHT", status: "cancelled" }), message("user", "two"), message("assistant", "", { reasoning: "more thought", status: "error" }), message("assistant", "not sent while streaming", { status: "streaming" })];
  assert.deepEqual(requestMessages(chat), [{ role: "system", content: "Be helpful." }, { role: "user", content: "one" }, { role: "assistant", content: "answer" }, { role: "user", content: "two" }]);
  assert.ok(!JSON.stringify(requestMessages(chat)).includes("PRIVATE_THOUGHT"));
});

test("edit and resend truncate future turns without mutating the saved source", () => {
  const chat = createConversation();
  chat.messages = [message("user", "first"), message("assistant", "reply"), message("user", "second"), message("assistant", "second reply")];
  const edited = editConversationTurn(chat, chat.messages[0].id, "  changed question  ");
  assert.equal(edited.messages.length, 1);
  assert.equal(edited.messages[0].content, "changed question");
  assert.equal(chat.messages[0].content, "first");
  assert.equal(chat.messages.length, 4);
  assert.throws(() => editConversationTurn(chat, chat.messages[1].id, "bad target"), /user message/);
  assert.throws(() => editConversationTurn(chat, chat.messages[0].id, " "), /enter text/);
});

test("regenerate and retry remove the selected answer and subsequent turns", () => {
  const chat = createConversation();
  chat.messages = [message("user", "first"), message("assistant", "reply", { status: "error" }), message("user", "second"), message("assistant", "second reply")];
  assert.deepEqual(retryConversationTurn(chat, chat.messages[1].id).messages, [chat.messages[0]]);
  assert.equal(retryConversationTurn(chat, chat.messages[3].id).messages.length, 3);
  assert.throws(() => retryConversationTurn(chat, chat.messages[0].id), /no user message/);
  assert.equal(conversationTitle(" A\n\n useful    question "), "A useful question");
});

test("pinned flag survives storage and pinned chats sort first", async () => {
  const { orderConversations } = await import("../app/chat-storage.mjs");
  const storage = memoryStorage();
  const a = createConversation(); const b = createConversation();
  b.pinned = true;
  saveChats(storage, [a, b], a.id);
  const loaded = loadChats(storage).conversations;
  assert.equal(loaded[1].pinned, true);
  assert.equal("pinned" in loaded[0], false);
  assert.deepEqual(orderConversations(loaded).map((item) => item.id), [b.id, a.id]);
});

test("search matches titles and message text with a snippet", async () => {
  const { searchConversations } = await import("../app/chat-storage.mjs");
  const a = createConversation(); a.title = "Rust lifetimes";
  const b = createConversation(); b.title = "Other"; b.messages = [message("user", "How do I configure   flash attention in llama.cpp for a long context?")];
  assert.equal(searchConversations([a, b], "").length, 2);
  assert.deepEqual(searchConversations([a, b], "rust").map((item) => [item.conversation.id, item.snippet]), [[a.id, ""]]);
  const [hit] = searchConversations([a, b], "FLASH attention");
  assert.equal(hit.conversation.id, b.id);
  assert.match(hit.snippet, /configure flash attention/);
  assert.deepEqual(searchConversations([a, b], "nothing here"), []);
});

test("markdown export includes system prompt, roles, reasoning and model", async () => {
  const { conversationMarkdown } = await import("../app/chat-storage.mjs");
  const chat = createConversation({ alias: "fast", temperature: 0.2, maxTokens: 100, systemPrompt: "Be brief." });
  chat.title = "Demo";
  chat.messages = [message("user", "hi"), message("assistant", "hello", { reasoning: "greet back", model: "/m/Qwen.gguf" })];
  const markdown = conversationMarkdown(chat);
  assert.match(markdown, /^# Demo\n/);
  assert.match(markdown, /## System\n\nBe brief\./);
  assert.match(markdown, /## You\n\nhi/);
  assert.match(markdown, /## Model \(Qwen\.gguf\)/);
  assert.match(markdown, /<summary>Reasoning<\/summary>\n\ngreet back/);
});

test("JSON export round-trips through import without overwriting existing chats", async () => {
  const { exportChats, importChats } = await import("../app/chat-storage.mjs");
  const chat = createConversation(); chat.title = "Keep"; chat.draft = "unsent"; chat.messages = [message("user", "q"), message("assistant", "a")];
  const text = exportChats([chat]);
  assert.equal(JSON.parse(text).conversations[0].draft, "");
  const fresh = importChats(text, []);
  assert.equal(fresh.conversations[0].id, chat.id);
  assert.equal(fresh.conversations[0].messages.length, 2);
  const collided = importChats(text, [chat]);
  assert.notEqual(collided.conversations[0].id, chat.id);
  assert.equal(collided.conversations[0].title, "Keep");
});

test("import rejects foreign files, skips invalid chats and respects the conversation limit", async () => {
  const { exportChats, importChats } = await import("../app/chat-storage.mjs");
  assert.throws(() => importChats("not json", []), /not valid JSON/);
  assert.throws(() => importChats(JSON.stringify({ version: 1, conversations: [] }), []), /not an Orbit chat export/);
  const valid = createConversation();
  const payload = JSON.parse(exportChats([valid]));
  payload.conversations.push({ id: "bad id!", messages: [] });
  assert.deepEqual([importChats(JSON.stringify(payload), []).conversations.length, importChats(JSON.stringify(payload), []).skipped], [1, 1]);
  const full = Array.from({ length: CHAT_LIMITS.conversations }, () => createConversation());
  const result = importChats(exportChats([createConversation()]), full);
  assert.deepEqual([result.conversations.length, result.skipped], [0, 1]);
});
