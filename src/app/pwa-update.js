/**
 * Pick the waiting worker to activate, if any.
 * Install already calls skipWaiting(), so a worker captured when the toast
 * opened is often already active by Reload time — callers must reload then.
 * @param {{ state?: string } | null | undefined} worker
 * @param {{ state?: string } | null | undefined} registrationWaiting
 * @returns {{ state?: string } | null}
 */
export function resolveWaitingServiceWorker(worker, registrationWaiting) {
  if (worker?.state === "installed") return worker;
  return registrationWaiting || null;
}

/**
 * Decide how Reload should apply a waiting update.
 * @param {{ state?: string } | null | undefined} worker
 * @param {{ state?: string } | null | undefined} registrationWaiting
 * @returns {{ mode: "skip-waiting", waiting: { state?: string } } | { mode: "reload" }}
 */
export function planUpdateReload(worker, registrationWaiting) {
  const waiting = resolveWaitingServiceWorker(worker, registrationWaiting);
  if (waiting) return { mode: "skip-waiting", waiting };
  return { mode: "reload" };
}
