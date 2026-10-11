import { randomUUID } from "node:crypto";

function schedulerError(message, code = "gpu_scheduler_closed") {
  return Object.assign(new Error(message), { status: 503, statusCode: 503, code });
}

function abortError(signal) {
  return signal?.reason instanceof Error
    ? signal.reason
    : schedulerError("The GPU wait was cancelled", "gpu_wait_cancelled");
}

function publicEntry(entry) {
  return { id: entry.id, kind: entry.kind, label: entry.label, priority: entry.priority, queuedAt: entry.queuedAt };
}

/**
 * Cooperative single-GPU ownership. A background lease retains ownership while
 * an answer (or a model load/rollback) is in flight. Only its caller's explicit
 * checkpoint can hand the GPU to queued foreground work. After that work drains,
 * the exact background model must be restored before another answer is allowed.
 * Aborting a lease holder never releases ownership: its callback must settle.
 */
export function createGpuScheduler() {
  const foreground = [];
  const background = [];
  let owner = null;
  let closed = false;

  function pump() {
    if (closed || owner) return;
    const next = foreground.shift() ?? background.shift();
    if (!next) return;
    next.signal?.removeEventListener("abort", next.onAbort);
    next.lease.waiter = null;
    owner = next.lease;
    next.resolve(next.lease.api);
  }

  function relinquish(lease) {
    if (owner === lease) owner = null;
    pump();
  }

  function acquire(lease, signal) {
    if (closed || lease.released) return Promise.reject(schedulerError("The GPU scheduler is shutting down"));
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (owner === lease) return Promise.resolve(lease.api);
    if (lease.waiter) return Promise.reject(schedulerError("This GPU lease is already waiting", "gpu_wait_duplicate"));
    return new Promise((resolve, reject) => {
      const queue = lease.priority === "foreground" ? foreground : background;
      const entry = { ...lease, lease, signal, queuedAt: new Date().toISOString(), resolve, reject };
      entry.onAbort = () => {
        const index = queue.indexOf(entry);
        if (index === -1) return; // Ownership was granted; only release() can free it.
        queue.splice(index, 1);
        signal?.removeEventListener("abort", entry.onAbort);
        lease.waiter = null;
        reject(abortError(signal));
        pump();
      };
      lease.waiter = entry;
      queue.push(entry);
      signal?.addEventListener("abort", entry.onAbort, { once: true });
      pump();
    });
  }

  async function notify(callback, waiting) {
    try {
      await callback?.(waiting);
    } catch {
      /* Reporting must not strand GPU ownership. */
    }
  }

  function makeLease(priority, options = {}) {
    const lease = {
      id: typeof options.id === "string" && options.id ? options.id.slice(0, 128) : randomUUID(),
      kind: priority === "foreground" ? "interactive" : String(options.kind ?? "background").slice(0, 48),
      label: String(options.label ?? (priority === "foreground" ? "Interactive request" : "Background task")).slice(
        0,
        160,
      ),
      priority,
      queuedAt: new Date().toISOString(),
      released: false,
      waiter: null,
    };
    lease.api = {
      held: () => owner === lease,
      async checkpoint({ resume, signal = options.signal, onWaiting } = {}) {
        if (priority !== "background") throw new TypeError("Only background jobs can yield at a GPU checkpoint");
        if (typeof resume !== "function")
          throw new TypeError("A checkpoint needs an exact background restore callback");
        signal?.throwIfAborted();
        if (owner !== lease || lease.released)
          throw schedulerError("The background job no longer owns the GPU", "gpu_lease_not_held");
        if (!foreground.length) return false;
        relinquish(lease);
        const pending = acquire(lease, signal);
        // Handle cancellation immediately even if the reporting write is slow.
        void pending.catch(() => {});
        await notify(onWaiting, true);
        try {
          await pending;
          signal?.throwIfAborted();
          // No foreground request can start during resume or its rollback.
          await resume();
          signal?.throwIfAborted();
          return true;
        } finally {
          await notify(onWaiting, false);
        }
      },
      async runCleanup(callback) {
        if (typeof callback !== "function") throw new TypeError("Cleanup must be a function");
        // Cancellation stops measurement, not the safe baseline restoration.
        await acquire(lease);
        return callback();
      },
      release() {
        if (lease.released) return;
        lease.released = true;
        if (lease.waiter) {
          const entry = lease.waiter;
          const queue = lease.priority === "foreground" ? foreground : background;
          const index = queue.indexOf(entry);
          if (index !== -1) queue.splice(index, 1);
          entry.signal?.removeEventListener("abort", entry.onAbort);
          lease.waiter = null;
          entry.reject(schedulerError("The GPU lease was released", "gpu_lease_released"));
        }
        relinquish(lease);
      },
    };
    return acquire(lease, options.signal);
  }

  return {
    acquireForeground: (options) => makeLease("foreground", options),
    acquireBackground: (options) => makeLease("background", options),
    busy: () => owner !== null,
    status: () => ({
      active: owner ? publicEntry(owner) : null,
      queued: [...foreground, ...background].map(publicEntry),
      foregroundQueued: foreground.length,
      backgroundQueued: background.length,
      waitingForForeground: background.length > 0 && (owner?.priority === "foreground" || foreground.length > 0),
    }),
    close() {
      closed = true;
      for (const entry of [...foreground.splice(0), ...background.splice(0)]) {
        entry.signal?.removeEventListener("abort", entry.onAbort);
        entry.lease.waiter = null;
        entry.reject(schedulerError("The GPU scheduler is shutting down"));
      }
      // Keep an active lease held until its owner finishes its current answer.
    },
  };
}
