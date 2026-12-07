import type { ComponentChildren } from 'preact';
import { LocationProvider, Route, Router, useLocation } from 'preact-iso';
import { useEffect, useState } from 'preact/hooks';
import { loginWithToken, useLive, useNow } from './api.js';
import { type Health, STATUS, decoderHealth, mqttHealth, receiverHealth } from './health.js';
import { Dashboard } from './pages/Dashboard.js';
import { Listen } from './pages/Listen.js';
import { Logs } from './pages/Logs.js';
import { MeterDetail } from './pages/MeterDetail.js';
import { Meters } from './pages/Meters.js';
import { Settings } from './pages/Settings.js';

const NAV = [
  { href: '/', label: 'Dashboard' },
  { href: '/meters', label: 'Meters' },
  { href: '/listen', label: 'Listen' },
  { href: '/logs', label: 'Logs' },
  { href: '/settings', label: 'Settings' },
];

type Theme = 'system' | 'light' | 'dark';

function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>((localStorage.getItem('theme') as Theme) ?? 'system');
  useEffect(() => {
    if (theme === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
  }, [theme]);
  return [theme, setTheme];
}

function Login({ authError }: { authError: boolean }) {
  const [token, setToken] = useState('');
  const submit = (e: Event) => {
    e.preventDefault();
    if (token.trim()) loginWithToken(token);
  };
  return (
    <main class="min-h-screen flex items-center justify-center bg-base-200 p-4">
      <form class="card w-full max-w-sm bg-base-100 border border-base-300" onSubmit={submit}>
        <div class="card-body gap-3">
          <h1 class="card-title">wmbus2mqtt</h1>
          <fieldset class="fieldset">
            <legend class="fieldset-legend">Auth token</legend>
            <input
              type="password"
              class="input w-full"
              autoFocus
              value={token}
              onInput={(e) => setToken(e.currentTarget.value)}
            />
          </fieldset>
          {authError && <div class="alert alert-error text-sm py-2">Invalid auth token.</div>}
          <div class="card-actions justify-end">
            <button type="submit" class="btn btn-primary" disabled={!token.trim()}>
              Sign in
            </button>
          </div>
        </div>
      </form>
    </main>
  );
}

function Dot({ label, health }: { label: string; health: Health | null }) {
  return (
    <span class="tooltip tooltip-bottom flex items-center gap-1.5 text-sm" data-tip={health?.message ?? 'Connecting'}>
      <span class={`status ${health ? STATUS[health.level] : 'status-neutral'}`} />
      {label}
    </span>
  );
}

function Navbar({ theme, setTheme }: { theme: Theme; setTheme: (t: Theme) => void }) {
  const { status, connected } = useLive();
  const now = useNow();
  const s = connected ? status : null;
  return (
    <div class="navbar bg-base-100 border-b border-base-300 gap-2">
      <label for="nav" class="btn btn-ghost btn-square lg:hidden" aria-label="Open menu">
        ☰
      </label>
      <div class="flex-1 flex gap-4 flex-wrap">
        {!connected && <span class="badge badge-error">Bridge not reachable</span>}
        <Dot label="Receiver" health={s && receiverHealth(s, now)} />
        <Dot label="Decoder" health={s && decoderHealth(s, now)} />
        <Dot label="MQTT" health={s && mqttHealth(s, now)} />
      </div>
      <select
        class="select select-sm w-28"
        aria-label="Theme"
        value={theme}
        onChange={(e) => setTheme(e.currentTarget.value as Theme)}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </div>
  );
}

function Sidebar() {
  const { path } = useLocation();
  const { status } = useLive();
  const active = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));
  return (
    <div class="drawer-side z-20">
      <label for="nav" class="drawer-overlay" aria-label="Close menu" />
      <aside class="bg-base-200 min-h-full w-56 flex flex-col">
        <div class="px-4 py-4 text-xl font-semibold">
          wmbus2mqtt <span class="text-xs font-normal opacity-60">{status?.version}</span>
        </div>
        <ul class="menu w-full">
          {NAV.map((n) => (
            <li key={n.href}>
              <a href={n.href} class={active(n.href) ? 'menu-active' : ''}>
                {n.label}
              </a>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}

function Layout({ children }: { children: ComponentChildren }) {
  const { authRequired, authError } = useLive();
  const [theme, setTheme] = useTheme();
  if (authRequired) return <Login authError={authError} />;
  return (
    <div class="drawer lg:drawer-open">
      <input id="nav" type="checkbox" class="drawer-toggle" />
      <div class="drawer-content flex flex-col min-h-screen">
        <Navbar theme={theme} setTheme={setTheme} />
        <main class="p-4 lg:p-6 flex-1">{children}</main>
      </div>
      <Sidebar />
    </div>
  );
}

export function App() {
  return (
    <LocationProvider>
      <Layout>
        <Router>
          <Route path="/" component={Dashboard} />
          <Route path="/meters" component={Meters} />
          <Route path="/meters/:id" component={MeterDetail} />
          <Route path="/listen" component={Listen} />
          <Route path="/logs" component={Logs} />
          <Route path="/settings" component={Settings} />
          <Route default component={Dashboard} />
        </Router>
      </Layout>
    </LocationProvider>
  );
}
