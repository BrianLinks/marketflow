import { createContext, useContext, useEffect, useState } from "react";
import { api, ApiError } from "./client.js";

/** Bumping this makes every card on the page fetch again (the dashboard's refresh button). */
export const RefreshContext = createContext(0);
export const useRefresh = (): number => useContext(RefreshContext);

export interface Fetched<T> {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
}

/**
 * Loads `path` whenever it (or the page-wide refresh counter) changes. The previous result stays on
 * screen while the next one loads, so cards do not flicker. Pass null to skip loading.
 */
export function useApi<T>(path: string | null, extraVersion = 0): Fetched<T> {
  const version = useRefresh();
  const [state, setState] = useState<Fetched<T>>({ data: null, error: null, loading: path !== null });

  useEffect(() => {
    if (path === null) return;
    let cancelled = false;
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    api<T>(path, { signal: controller.signal }).then(
      (data) => {
        if (!cancelled) setState({ data, error: null, loading: false });
      },
      (error: unknown) => {
        if (cancelled || (error as { name?: string }).name === "AbortError") return;
        setState((s) => ({ data: s.data, error: error instanceof ApiError ? error : new ApiError(0, "ERROR", "Something went wrong"), loading: false }));
      },
    );
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [path, version, extraVersion]);

  return state;
}
