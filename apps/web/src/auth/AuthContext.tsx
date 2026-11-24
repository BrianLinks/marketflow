import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, getToken, onUnauthorized, setToken } from "../api/client.js";
import type { User } from "../api/types.js";

type AuthState = { status: "loading" } | { status: "out"; message?: string } | { status: "in"; user: User };

interface AuthValue {
  state: AuthState;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthValue | null>(null);
export function useAuth(): AuthValue {
  const v = useContext(AuthContext);
  if (!v) throw new Error("useAuth must be used inside <AuthProvider>");
  return v;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });

  const logout = useCallback(() => {
    setToken(null);
    setState({ status: "out" });
  }, []);

  useEffect(() => {
    // If the server ever says our sign-in is no longer valid, go back to the sign-in page and say why.
    onUnauthorized(() => {
      setToken(null);
      setState({ status: "out", message: "Your session has ended. Please sign in again." });
    });
    if (!getToken()) {
      setState({ status: "out" });
      return () => onUnauthorized(null);
    }
    let cancelled = false;
    api<User>("/auth/me").then(
      (user) => !cancelled && setState({ status: "in", user }),
      () => !cancelled && (setToken(null), setState({ status: "out" })),
    );
    return () => {
      cancelled = true;
      onUnauthorized(null);
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api<{ token: string; user: User }>("/auth/login", { method: "POST", body: { email, password } });
    setToken(res.token);
    setState({ status: "in", user: res.user });
  }, []);

  const value = useMemo(() => ({ state, login, logout }), [state, login, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
