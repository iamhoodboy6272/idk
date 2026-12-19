import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { Banner, Button, Field, useToast } from './ui.jsx';
import Overview from './panels/Overview.jsx';
import Verified from './panels/Verified.jsx';
import Servers from './panels/Servers.jsx';
import Commands from './panels/Commands.jsx';
import Settings from './panels/Settings.jsx';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'verified', label: 'Verified members' },
  { id: 'servers', label: 'Servers' },
  { id: 'commands', label: 'Commands' },
  { id: 'settings', label: 'Settings' },
];

function AuthGate({ mode, onDone }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (mode === 'setup' && password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await api(mode === 'setup' ? '/api/setup' : '/api/login', { method: 'POST', body: { password } });
      await onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function restoreFromBackup(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setBusy(true);
    try {
      const text = await file.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('That file is not valid JSON.');
      }
      await api('/api/restore', { method: 'POST', body: parsed });
      await onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="verify-wrap">
      <form className="verify-card" onSubmit={submit}>
        <div className="verify-badge">🔒</div>
        <h1>{mode === 'setup' ? 'Create owner password' : 'Owner login'}</h1>
        <p className="verify-text muted">
          {mode === 'setup'
            ? 'This dashboard is private. Only you will see verified members and your servers. Choose a strong password.'
            : 'Enter the owner password to open your dashboard.'}
        </p>
        {error && <Banner type="err">{error}</Banner>}
        <Field label="Password">
          <input
            type="password"
            value={password}
            autoComplete={mode === 'setup' ? 'new-password' : 'current-password'}
            onChange={(e) => setPassword(e.target.value)}
            minLength={8}
            required
          />
        </Field>
        {mode === 'setup' && (
          <Field label="Confirm password">
            <input type="password" value={confirm} autoComplete="new-password" onChange={(e) => setConfirm(e.target.value)} required />
          </Field>
        )}
        <Button type="submit" className="btn-block" disabled={busy || password.length < 8}>
          {busy ? 'Please wait…' : mode === 'setup' ? 'Create dashboard' : 'Log in'}
        </Button>
        {mode === 'setup' && (
          <div className="stack-sm">
            <p className="verify-text muted">
              Already have a backup? Restore it to recover your original password, verified members, settings and commands.
            </p>
            <label className="btn btn-ghost btn-block" style={{ position: 'relative', overflow: 'hidden' }}>
              {busy ? 'Restoring…' : 'Restore from backup…'}
              <input
                type="file"
                accept=".json,application/json"
                onChange={restoreFromBackup}
                disabled={busy}
                style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }}
              />
            </label>
          </div>
        )}
      </form>
    </div>
  );
}

export default function Dashboard() {
  const toast = useToast();
  const [session, setSession] = useState(null);
  const [dashboard, setDashboard] = useState(null);
  const [guilds, setGuilds] = useState([]);
  const [guildError, setGuildError] = useState('');
  const [tab, setTab] = useState('overview');

  const reload = useCallback(async () => {
    const s = await api('/api/session');
    setSession(s);
    if (!s.authenticated) {
      setDashboard(null);
      return;
    }
    const d = await api('/api/dashboard');
    setDashboard(d);
    if (d.config.hasBotToken) {
      try {
        const res = await api('/api/guilds');
        setGuilds(res.guilds || []);
        setGuildError('');
      } catch (err) {
        setGuilds([]);
        setGuildError(err.message);
      }
    } else {
      setGuilds([]);
      setGuildError('');
    }
  }, []);

  useEffect(() => {
    reload().catch(() => setSession({ initialized: true, authenticated: false }));
  }, [reload]);

  async function logout() {
    await api('/api/logout', { method: 'POST' });
    await reload();
    setTab('overview');
  }

  if (!session) {
    return (
      <div className="verify-wrap">
        <div className="verify-card">
          <p className="muted">Loading…</p>
        </div>
      </div>
    );
  }

  if (!session.initialized) return <AuthGate mode="setup" onDone={reload} />;
  if (!session.authenticated) return <AuthGate mode="login" onDone={reload} />;
  if (!dashboard) {
    return (
      <div className="verify-wrap">
        <div className="verify-card">
          <p className="muted">Opening dashboard…</p>
        </div>
      </div>
    );
  }

  const shared = { dashboard, guilds, guildError, refresh: reload, toast: toast.show };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" />
          <span>Verification Dashboard</span>
          <span className="pill pill-private">Owner only</span>
        </div>
        <nav className="tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`tab ${tab === t.id ? 'tab-active' : ''}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <div className="topbar-actions">
          <Button variant="ghost" size="sm" onClick={() => reload().then(() => toast.show('Refreshed'))}>
            Refresh
          </Button>
          <Button variant="ghost" size="sm" onClick={logout}>
            Log out
          </Button>
        </div>
      </header>
      <main className="content">
        {tab === 'overview' && <Overview {...shared} />}
        {tab === 'verified' && <Verified {...shared} />}
        {tab === 'servers' && <Servers {...shared} />}
        {tab === 'commands' && <Commands {...shared} />}
        {tab === 'settings' && <Settings {...shared} />}
      </main>
      {toast.node}
    </div>
  );
}
