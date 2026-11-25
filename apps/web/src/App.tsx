import { type ReactNode, useEffect, useState } from "react";
import { AuthProvider, useAuth } from "./auth/AuthContext.js";
import type { User } from "./api/types.js";
import { ActionsProvider, useActions } from "./components/Actions.js";
import { Icon, type IconName } from "./components/Icon.js";
import { NotificationBell } from "./components/NotificationBell.js";
import { relativeTime } from "./lib/format.js";
import { useRoute } from "./lib/router.js";
import { Activity } from "./pages/Activity.js";
import { Customers } from "./pages/Customers.js";
import { Inventory } from "./pages/Inventory.js";
import { Login } from "./pages/Login.js";
import { Orders } from "./pages/Orders.js";
import { Overview } from "./pages/Overview.js";
import { Products } from "./pages/Products.js";
import { Promotions } from "./pages/Promotions.js";

const NAV: Array<{ href: string; label: string; icon: IconName; match: (r: string) => boolean; adminOnly?: boolean }> = [
  { href: "#/", label: "Dashboard", icon: "dashboard", match: (r) => r === "/" },
  { href: "#/orders", label: "Orders", icon: "orders", match: (r) => r.startsWith("/orders") },
  { href: "#/products", label: "Products", icon: "products", match: (r) => r.startsWith("/products") },
  { href: "#/customers", label: "Customers", icon: "users", match: (r) => r.startsWith("/customers") },
  { href: "#/promotions", label: "Promotions", icon: "percent", match: (r) => r.startsWith("/promotions") },
  { href: "#/inventory", label: "Inventory", icon: "inventory", match: (r) => r.startsWith("/inventory") },
  { href: "#/activity", label: "Activity", icon: "history", match: (r) => r.startsWith("/activity"), adminOnly: true },
];

function titleFor(route: string): string {
  if (route === "/") return "Store Overview";
  return NAV.find((n) => n.match(route))?.label ?? "Not found";
}

function Page({ route }: { route: string }): ReactNode {
  if (route === "/") return <Overview />;
  if (route.startsWith("/orders")) return <Orders openId={route.split("/")[2]} />;
  if (route.startsWith("/customers")) return <Customers openId={route.split("/")[2]} />;
  if (route.startsWith("/promotions")) return <Promotions />;
  if (route.startsWith("/activity")) return <Activity />;
  if (route.startsWith("/products")) return <Products creating={route === "/products/new"} />;
  if (route.startsWith("/inventory")) return <Inventory />;
  return (
    <div className="card pad">
      <h2>Page not found</h2>
      <p className="muted">There is nothing at this address. <a className="link" href="#/">Back to the dashboard</a></p>
    </div>
  );
}

function LastUpdated() {
  const { lastRefreshed, refresh } = useActions();
  const [, tick] = useState(0);
  const when = relativeTime(lastRefreshed.toISOString());
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);
  return (
    <button type="button" className="updated" onClick={refresh} aria-label={`Last updated ${when}. Refresh all figures`}>
      <Icon name="refresh" size={13} />
      <span>Last updated {when}</span>
    </button>
  );
}

function Shell({ user }: { user: User }) {
  const route = useRoute();
  const { logout } = useAuth();
  return (
    <div className="app">
      <aside className="sidebar">
        <a className="brand" href="#/"><span className="logo">M</span><span>MarketFlow</span></a>
        <nav aria-label="Main">
          <ul>
            {NAV.filter((n) => !n.adminOnly || user.role === "admin").map((n) => (
              <li key={n.href}>
                <a href={n.href} className={n.match(route) ? "nav active" : "nav"} aria-current={n.match(route) ? "page" : undefined}>
                  <Icon name={n.icon} /> {n.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="side-foot">
          <div className="who" title={user.email}><Icon name="user" /> <span>{user.email}</span><small>{user.role}</small></div>
          <button type="button" className="nav" onClick={logout}><Icon name="logout" /> Log out</button>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <h1>{titleFor(route)}</h1>
          <LastUpdated />
          <div className="spacer" />
          <NotificationBell />
          <a className="btn btn-primary" href="#/products/new"><Icon name="plus" size={16} /> New product</a>
        </header>
        <main id="content">
          <Page route={route} />
        </main>
      </div>
    </div>
  );
}

function Gate() {
  const { state, logout } = useAuth();
  if (state.status === "loading") return <div className="splash" role="status">Loading…</div>;
  if (state.status === "out") return <Login message={state.message} />;
  if (state.user.role === "customer") {
    return (
      <main className="login-page">
        <div className="login-card">
          <h1>Staff only</h1>
          <p className="muted">This dashboard is for shop staff. Your account ({state.user.email}) is a customer account.</p>
          <button type="button" className="btn btn-block" onClick={logout}>Sign out</button>
        </div>
      </main>
    );
  }
  return (
    <ActionsProvider>
      <Shell user={state.user} />
    </ActionsProvider>
  );
}

export function App() {
  return (
    <AuthProvider>
      <Gate />
    </AuthProvider>
  );
}
