import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { performance } from "node:perf_hooks";

const ALIAS = /^[a-z][a-z0-9_-]{0,47}$/;
const ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const IDENTIFIER = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_TOKEN_COUNT = 1_000_000_000_000;
const AVAILABILITY_POLL_MS = 250;

function problem(message, statusCode, code) {
  return Object.assign(new Error(message), { statusCode, status: statusCode, code });
}

function requestError(error) {
  const candidate = error?.statusCode ?? error?.status;
  const statusCode = Number.isInteger(candidate) && candidate >= 400 && candidate <= 599 ? candidate : 502;
  const code = typeof error?.code === "string" && ERROR_CODE.test(error.code) ? error.code : "gateway_request_failed";
  return problem(typeof error?.message === "string" ? error.message : "The inference request failed", statusCode, code);
}

function usageMetadata(value) {
  if (
    !value ||
    ![value.promptTokens, value.completionTokens].every(
      (count) => Number.isInteger(count) && count >= 0 && count <= MAX_TOKEN_COUNT,
    )
  )
    return undefined;
  return { promptTokens: value.promptTokens, completionTokens: value.completionTokens };
}

function hasControlCharacters(value) {
  return [...value].some((character) => character.charCodeAt(0) <= 31 || character.charCodeAt(0) === 127);
}

function publicRequest(item) {
  return {
    id: item.id,
    alias: item.alias,
    clientName: item.client.name,
    status: item.phase,
    createdAt: item.createdAt,
    startedAt: item.startedAt,
  };
}

/**
 * A shared foreground lease for one verified configuration. A cancelled
 * callback must settle before its slot can be reused: aborting a socket alone does not finish model loading,
 * rollback, or upstream generation. Request bodies exist only in this queue.
 */
export function createInferenceGateway({
  prepare,
  forward,
  canShare = () => false,
  available = () => true,
  record = async () => {},
  scheduler,
  maxQueued = 16,
  queueTimeoutMs = 120_000,
  requestTimeoutMs = 600_000,
}) {
  for (const [name, callback] of Object.entries({ prepare, forward, canShare, available, record })) {
    if (typeof callback !== "function") throw new TypeError(`${name} must be a function`);
  }
  for (const [name, value] of Object.entries({ maxQueued, queueTimeoutMs, requestTimeoutMs })) {
    if (!Number.isInteger(value) || value < 1 || value > 2_147_483_647)
      throw new RangeError(`${name} must be a positive bounded integer`);
  }
  if (scheduler != null && typeof scheduler.acquireForeground !== "function")
    throw new TypeError("scheduler must provide foreground GPU leases");

  const queue = [];
  const pending = new Set();
  const active = new Set();
  let sharedLease;
  let checkingShare = false;
  let availabilityTimer = null;
  let closed = false;
  let closing = null;

  function clearAvailabilityTimer() {
    if (availabilityTimer) clearTimeout(availabilityTimer);
    availabilityTimer = null;
  }

  function detach(item) {
    clearTimeout(item.queueTimer);
    clearTimeout(item.requestTimer);
    item.externalSignal?.removeEventListener("abort", item.onAbort);
  }

  function finish(item, outcome, result, error) {
    if (item.finished) return item.finishing;
    item.finished = true;
    detach(item);
    const finishedMs = performance.now();
    const meta = {
      id: item.id,
      clientId: item.client.id,
      clientName: item.client.name,
      alias: item.alias,
      status: outcome,
      createdAt: item.createdAt,
      finishedAt: new Date().toISOString(),
      queueMs: Math.max(0, (item.startedMs ?? finishedMs) - item.createdMs),
      loadMs: item.loadMs ?? 0,
      durationMs: Math.max(0, finishedMs - item.createdMs),
    };
    if (
      typeof item.modelPath === "string" &&
      item.modelPath.length <= 4096 &&
      isAbsolute(item.modelPath) &&
      !hasControlCharacters(item.modelPath)
    )
      meta.modelPath = item.modelPath;
    const usage = usageMetadata(result?.usage);
    if (usage) meta.usage = usage;
    if (error) meta.errorCode = error.code;

    // Drop sensitive body/launch references before persistence or the next lease.
    item.body = null;
    item.phase = outcome;
    item.finishing = (async () => {
      try {
        await record(meta);
      } catch {
        // Provider errors can contain prompts or credentials; never print them.
        console.error("Unable to record inference gateway request metadata");
      }
      if (error) item.reject(error);
      else item.resolve(result);
    })();
    return item.finishing;
  }

  function removeQueued(item, error, outcome = "failed") {
    if (item.finished || active.has(item)) return;
    const index = queue.indexOf(item);
    if (index !== -1) queue.splice(index, 1);
    void finish(item, outcome, undefined, error);
    pump();
  }

  function abortActive(item, error, outcome) {
    if (item.finished || item.abortError) return;
    item.abortError = error;
    item.abortOutcome = outcome;
    item.controller.abort(error);
  }

  function assertNotAborted(item) {
    if (item.abortError) throw item.abortError;
  }

  async function execute(item, reused) {
    let result;
    let error;
    let outcome = "completed";
    let prepareStarted;
    try {
      assertNotAborted(item);
      if (scheduler && !reused) {
        item.phase = "waiting";
        sharedLease = await scheduler.acquireForeground({
          id: item.id,
          label: `${item.client.name} · ${item.alias}`,
          signal: item.controller.signal,
        });
        assertNotAborted(item);
        clearTimeout(item.queueTimer);
        item.startedMs = performance.now();
        item.startedAt = new Date().toISOString();
        item.phase = "loading";
        startRequestTimer(item);
      }
      prepareStarted = performance.now();
      const prepared =
        reused ??
        (await prepare({
          alias: item.alias,
          endpoint: item.endpoint,
          body: item.body,
          client: { ...item.client },
          signal: item.controller.signal,
        }));
      const measuredLoadMs = Math.max(0, performance.now() - prepareStarted);
      item.loadMs =
        Number.isFinite(prepared?.loadMs) && prepared.loadMs >= 0 && prepared.loadMs <= 7 * 24 * 60 * 60 * 1000
          ? prepared.loadMs
          : measuredLoadMs;
      item.modelPath = prepared?.modelPath;
      assertNotAborted(item);
      item.prepared = prepared;
      item.phase = "running";
      pump();
      result = await forward({
        alias: item.alias,
        endpoint: item.endpoint,
        body: item.body,
        client: { ...item.client },
        signal: item.controller.signal,
        prepared,
        id: item.id,
      });
      assertNotAborted(item);
    } catch (failure) {
      item.loadMs ??= prepareStarted == null ? 0 : Math.max(0, performance.now() - prepareStarted);
      error = item.abortError ?? requestError(failure);
      outcome = item.abortOutcome ?? "failed";
    } finally {
      // Only this point proves preparation/rollback and forwarding have settled.
      // Recording is not a GPU lease and must not keep the next request blocked.
      detach(item);
      active.delete(item);
      item.prepared = null;
      const releasedLease = active.size === 0 ? sharedLease : null;
      if (releasedLease) sharedLease = null;
      const final = finish(item, outcome, result, error);
      // Queue the next foreground acquisition before handing ownership back.
      // This drains all already-waiting interactive requests ahead of background
      // resumption, including when recording is slow or an answer is cancelled.
      pump();
      releasedLease?.release();
      await final;
    }
  }

  function startRequestTimer(item) {
    item.requestTimer = setTimeout(() => {
      abortActive(
        item,
        problem("The inference request exceeded its deadline", 504, "gateway_request_timeout"),
        "failed",
      );
    }, requestTimeoutMs);
    item.requestTimer.unref?.();
  }

  function pump() {
    clearAvailabilityTimer();
    if (closed || !queue.length) return;
    if (active.size) {
      void fillSlots();
      return;
    }
    let canStart = false;
    try {
      canStart = available() === true;
    } catch {
      /* Fail closed until the queue deadline. */
    }
    if (!canStart) {
      availabilityTimer = setTimeout(() => {
        availabilityTimer = null;
        pump();
      }, AVAILABILITY_POLL_MS);
      availabilityTimer.unref?.();
      return;
    }
    const item = queue.shift();
    active.add(item);
    if (!scheduler) {
      clearTimeout(item.queueTimer);
      item.phase = "loading";
      item.startedMs = performance.now();
      item.startedAt = new Date().toISOString();
      startRequestTimer(item);
    }
    void execute(item);
  }

  async function fillSlots() {
    if (checkingShare) return;
    checkingShare = true;
    try {
      while (!closed && queue.length && active.size) {
        const owner = active.values().next().value;
        const prepared = owner.prepared;
        const slots = Number.isSafeInteger(prepared?.slots) && prepared.slots > 0 ? prepared.slots : 1;
        if (active.size >= slots || [...active].some((item) => item.phase !== "running")) break;
        const item = queue[0];
        let matches = false;
        try {
          matches =
            available() === true &&
            (await canShare({ alias: item.alias, body: item.body, client: { ...item.client } }, prepared)) === true;
        } catch {
          /* Drain before any uncertain configuration. */
        }
        // Awaiting identity resolution must not admit a removed head or reuse a
        // lease that drained (and may now belong to a background job).
        if (!active.has(owner) || owner.prepared !== prepared || queue[0] !== item) continue;
        if (!matches || closed) break; // FIFO: never scan past a switch.
        queue.shift();
        active.add(item);
        clearTimeout(item.queueTimer);
        item.phase = "loading";
        item.startedMs = performance.now();
        item.startedAt = new Date().toISOString();
        startRequestTimer(item);
        void execute(item, { ...prepared, loadMs: 0 });
      }
    } finally {
      checkingShare = false;
      if (!active.size) pump();
    }
  }

  return {
    submit({ client, alias, body, signal, endpoint = "chat" } = {}) {
      if (
        !client ||
        typeof client.id !== "string" ||
        !IDENTIFIER.test(client.id) ||
        typeof client.name !== "string" ||
        !client.name.trim() ||
        client.name.length > 80 ||
        hasControlCharacters(client.name) ||
        typeof alias !== "string" ||
        !ALIAS.test(alias) ||
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        !["chat", "embeddings"].includes(endpoint) ||
        (signal != null &&
          (typeof signal.addEventListener !== "function" || typeof signal.removeEventListener !== "function"))
      ) {
        return Promise.reject(problem("The gateway request is invalid", 400, "invalid_gateway_request"));
      }
      let resolve;
      let reject;
      const promise = new Promise((fulfilled, rejected) => {
        resolve = fulfilled;
        reject = rejected;
      });
      const item = {
        id: randomUUID(),
        alias,
        endpoint,
        client: { id: client.id, name: client.name.trim() },
        // The HTTP adapter uses this object as its private WeakMap key. Preserve
        // identity; callers must not mutate a body after submitting it.
        body,
        createdAt: new Date().toISOString(),
        createdMs: performance.now(),
        startedAt: null,
        phase: "queued",
        controller: new AbortController(),
        externalSignal: signal,
        resolve,
        reject,
      };
      pending.add(promise);
      const forget = () => pending.delete(promise);
      void promise.then(forget, forget);
      item.onAbort = () => {
        const error = problem("The inference request was cancelled", 499, "gateway_cancelled");
        if (active.has(item)) abortActive(item, error, "cancelled");
        else removeQueued(item, error, "cancelled");
      };

      if (closed) {
        void finish(
          item,
          "cancelled",
          undefined,
          problem("The inference gateway is shutting down", 503, "gateway_closed"),
        );
      } else if (signal?.aborted) {
        void finish(
          item,
          "cancelled",
          undefined,
          problem("The inference request was cancelled", 499, "gateway_cancelled"),
        );
      } else if (queue.length >= maxQueued) {
        void finish(
          item,
          "failed",
          undefined,
          problem("The inference gateway queue is full", 503, "gateway_queue_full"),
        );
      } else {
        signal?.addEventListener("abort", item.onAbort, { once: true });
        queue.push(item);
        item.queueTimer = setTimeout(() => {
          const error = problem("The inference request waited too long in the queue", 503, "gateway_queue_timeout");
          if (active.has(item) && item.startedMs == null) abortActive(item, error, "failed");
          else removeQueued(item, error);
        }, queueTimeoutMs);
        item.queueTimer.unref?.();
        pump();
      }
      return promise;
    },
    busy: () => active.size > 0,
    status: () => ({
      active: active.size ? publicRequest(active.values().next().value) : null,
      running: [...active].map(publicRequest),
      queued: queue.map(publicRequest),
      ...(scheduler ? { scheduling: scheduler.status() } : {}),
    }),
    close() {
      if (closing) return closing;
      closed = true;
      clearAvailabilityTimer();
      const error = problem("The inference gateway is shutting down", 503, "gateway_closed");
      for (const item of queue.splice(0)) void finish(item, "cancelled", undefined, error);
      for (const item of active) abortActive(item, error, "cancelled");
      closing = Promise.allSettled([...pending]).then(() => undefined);
      return closing;
    },
  };
}
