// All calls are named, bounded main-process operations. Never fall back to a
// browser database if the preload is absent or the encrypted session is locked.
let pending = Promise.resolve();
export function invoke(action, ...args) {
  const next = pending.then(async () => {
    const api = globalThis.proveitFullApp;
    if (!api || typeof api[action] !== "function") throw new Error("Encrypted workspace is unavailable.");
    const result = await api[action](...args);
    if (!result || result.error) throw new Error(result?.error || "Encrypted workspace request failed.");
    return result;
  });
  pending = next.catch(() => {});
  return next;
}
export const unavailable = () => Promise.reject(new Error("Not enabled in this generated desktop test. No changes were saved."));
