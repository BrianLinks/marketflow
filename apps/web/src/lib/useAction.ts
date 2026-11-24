import { useRef, useState } from "react";
import { ApiError, newKey } from "../api/client.js";

/**
 * Runs one user action at a time. The same idempotency key is reused until the action succeeds, so a
 * double click or a retry after a network blip can never do it twice; a fresh key is issued afterwards.
 */
export function useAction() {
  const key = useRef(newKey());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run<T>(fn: (key: string) => Promise<T>): Promise<T | undefined> {
    if (busy) return undefined;
    setBusy(true);
    setError(null);
    try {
      const result = await fn(key.current);
      key.current = newKey();
      return result;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong");
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { run, busy, error, clearError: () => setError(null) };
}
