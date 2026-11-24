import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";
import { RefreshContext } from "../api/hooks.js";

export type Tone = "ok" | "error";
interface Toast {
  id: number;
  text: string;
  tone: Tone;
}
interface ActionsValue {
  /** Fetch every card on the page again. */
  refresh: () => void;
  notify: (text: string, tone?: Tone) => void;
  lastRefreshed: Date;
}

const ActionsContext = createContext<ActionsValue>({ refresh: () => undefined, notify: () => undefined, lastRefreshed: new Date(0) });
export const useActions = (): ActionsValue => useContext(ActionsContext);

/** Holds the page-wide refresh counter and the little pop-up messages. */
export function ActionsProvider({ children }: { children: ReactNode }) {
  const [version, setVersion] = useState(0);
  const [lastRefreshed, setLast] = useState(() => new Date());
  const [toasts, setToasts] = useState<Toast[]>([]);

  const refresh = useCallback(() => {
    setVersion((v) => v + 1);
    setLast(new Date());
  }, []);
  const notify = useCallback((text: string, tone: Tone = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);
  const value = useMemo(() => ({ refresh, notify, lastRefreshed }), [refresh, notify, lastRefreshed]);

  return (
    <ActionsContext.Provider value={value}>
      <RefreshContext.Provider value={version}>{children}</RefreshContext.Provider>
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>{t.text}</div>
        ))}
      </div>
    </ActionsContext.Provider>
  );
}
