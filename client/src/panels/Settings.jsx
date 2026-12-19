import { useState } from 'react';
import { api } from '../api.js';
import { Banner, Button, Card, Field, Pill } from '../ui.jsx';
import { copyText } from './Overview.jsx';

export default function Settings({ dashboard, refresh, toast }) {
  const cfg = dashboard.config;
  const [botToken, setBotToken] = useState('');
  const [clientId, setClientId] = useState(cfg.clientId || '');
  const [clientSecret, setClientSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState(cfg.redirectUri || '');
  const [publicUrl, setPublicUrl] = useState(cfg.publicUrl || '');
  const [autoStart, setAutoStart] = useState(Boolean(cfg.autoStart));
  const [panelEnabled, setPanelEnabled] = useState(Boolean(cfg.panelEnabled));
  const [panelTitle, setPanelTitle] = useState(cfg.panelTitle || '');
  const [panelMessage, setPanelMessage] = useState(cfg.panelMessage || '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);

  async function save(e, extra = {}) {
    e?.preventDefault?.();
    setError('');
    setSaving(true);
    const payload = {
      clientId: clientId.trim(),
      redirectUri: redirectUri.trim(),
      publicUrl: publicUrl.trim(),
      autoStart,
      panelEnabled,
      panelTitle,
      panelMessage,
      ...extra,
    };
    if (botToken.trim()) payload.botToken = botToken.trim();
    if (clientSecret.trim()) payload.clientSecret = clientSecret.trim();
    try {
      await api('/api/config', { method: 'PUT', body: payload });
      setBotToken('');
      setClientSecret('');
      toast('Settings saved');
      await refresh();
    } catch (err) {
      setError(err.message);
      await refresh();
    } finally {
      setSaving(false);
    }
  }

  async function downloadBackup() {
    try {
      setError('');
      const data = await api('/api/backup');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `discord-dashboard-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Backup downloaded — keep the file private');
    } catch (err) {
      setError(err.message);
    }
  }

  async function restoreBackup(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!window.confirm('Restore this backup? It replaces the current settings, verified members and commands.')) return;
    setRestoring(true);
    setError('');
    try {
      const text = await file.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('That file is not valid JSON.');
      }
      const res = await api('/api/restore', { method: 'POST', body: parsed });
      toast(`Backup restored (${res.verifiedCount} verified, ${res.commandsCount} commands). Reloading…`);
      setTimeout(() => window.location.reload(), 600);
    } catch (err) {
      setError(err.message);
      setRestoring(false);
    }
  }

  const inviteUrl = cfg.clientId
    ? `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(cfg.clientId)}&permissions=8&scope=bot%20applications.commands`
    : '';

  return (
    <div className="stack">
      {error && <Banner type="err">{error}</Banner>}

      <form onSubmit={save} className="stack">
        <Card
          title="Discord bot"
          subtitle="Paste the bot token from the Discord Developer Portal → your app → Bot → Reset Token."
          actions={
            cfg.hasBotToken ? <Pill tone="ok">Token saved {cfg.botTokenHint}</Pill> : <Pill tone="warn">No token yet</Pill>
          }
        >
          <Field label="Bot token" hint="Checked live against Discord before it is saved. Stored encrypted-ish server-side and never shown again.">
            <input
              type="password"
              value={botToken}
              onChange={(e) => setBotToken(e.target.value)}
              placeholder={cfg.hasBotToken ? 'Leave blank to keep the saved token' : 'Paste your bot token'}
              autoComplete="off"
            />
          </Field>
          {cfg.hasBotToken && (
            <Button size="sm" variant="danger" type="button" onClick={() => save(null, { botToken: '' })} disabled={saving}>
              Remove saved bot token
            </Button>
          )}
          <label className="inline-check">
            <input type="checkbox" checked={autoStart} onChange={(e) => setAutoStart(e.target.checked)} /> Connect the bot
            automatically when the app starts
          </label>
        </Card>

        <Card title="OAuth2 verification" subtitle="Discord Developer Portal → your app → OAuth2. Needed for users to verify.">
          <div className="grid-2">
            <Field label="Client ID" hint="Application ID, found on the General Information page.">
              <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="123456789012345678" />
            </Field>
            <Field
              label="Client Secret"
              hint={cfg.hasClientSecret ? 'A client secret is saved (leave blank to keep it).' : 'OAuth2 → Client Secret → Reset Secret.'}
            >
              <input
                type="password"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder={cfg.hasClientSecret ? 'Leave blank to keep the saved secret' : 'Paste your client secret'}
                autoComplete="off"
              />
            </Field>
          </div>
          <Field
            label="Redirect URI"
            hint="Add this exact URL under OAuth2 → Redirects in the Developer Portal. Leave blank to use the default below."
          >
            <input value={redirectUri} onChange={(e) => setRedirectUri(e.target.value)} placeholder={dashboard.redirectUri} />
          </Field>
          <div className="copy-row">
            <code className="code-box">{dashboard.redirectUri}</code>
            <Button size="sm" variant="ghost" type="button" onClick={() => copyText(dashboard.redirectUri, toast)}>
              Copy
            </Button>
          </div>
          {dashboard.redirectUri.startsWith('http://localhost') && (
            <Banner type="warn">
              The default redirect URI uses localhost. After deploying, open the app at its public URL (or set Public URL
              below) and update the Redirect URI in the Discord Developer Portal to match.
            </Banner>
          )}
        </Card>

        <Card title="Verification page" subtitle="What verified members see when they open your verification link.">
          <label className="inline-check">
            <input type="checkbox" checked={panelEnabled} onChange={(e) => setPanelEnabled(e.target.checked)} /> Verification is
            open (people can verify)
          </label>
          <Field label="Page title">
            <input value={panelTitle} onChange={(e) => setPanelTitle(e.target.value)} maxLength={100} />
          </Field>
          <Field label="Page message">
            <textarea rows={3} value={panelMessage} onChange={(e) => setPanelMessage(e.target.value)} maxLength={500} />
          </Field>
        </Card>

        <Card title="Public URL" subtitle="Advanced: how members reach this dashboard (used in links and redirect URI).">
          <Field label="Public URL" hint="Example: https://my-app.example.com — leave blank to auto-detect.">
            <input value={publicUrl} onChange={(e) => setPublicUrl(e.target.value)} placeholder="https://…" />
          </Field>
        </Card>

        <div className="row">
          <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</Button>
        </div>
      </form>

      <Card
        title="Backup & restore"
        subtitle="Save your settings, verified list and commands before redeploying; restore them after a reset."
      >
        <Banner type="warn">
          Free-plan redeploys wipe saved data. Download a backup before updating. After a reset, choose “Restore from
          backup…” on the create-password screen to recover your original password, settings, verified members and commands.
          Backup files contain your saved credentials — keep them private.
        </Banner>
        <div className="row">
          <Button size="sm" onClick={downloadBackup}>
            Download backup
          </Button>
          <label className="btn btn-ghost btn-sm" style={{ position: 'relative', overflow: 'hidden' }}>
            {restoring ? 'Restoring…' : 'Restore backup…'}
            <input
              type="file"
              accept=".json,application/json"
              onChange={restoreBackup}
              disabled={restoring}
              style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }}
            />
          </label>
        </div>
      </Card>

      {inviteUrl && (
        <Card title="Invite the bot" subtitle="Send this link to add the bot to a server with the permissions it needs.">
          <div className="copy-row">
            <code className="code-box">{inviteUrl}</code>
            <Button size="sm" variant="ghost" onClick={() => copyText(inviteUrl, toast)}>
              Copy
            </Button>
          </div>
        </Card>
      )}

      <Card title="Discord Developer Portal checklist">
        <ol className="checklist numbered">
          <li>Create an application at discord.com/developers/applications and open the <strong>Bot</strong> tab.</li>
          <li>Reset and copy the <strong>Bot Token</strong>, then paste it above and save.</li>
          <li>Copy the <strong>Application ID</strong> (Client ID) and the <strong>Client Secret</strong> from OAuth2.</li>
          <li>Under OAuth2 → Redirects, add the Redirect URI shown above.</li>
          <li>Enable <strong>Server Members Intent</strong> on the Bot tab so the Servers tab can pull member lists.</li>
          <li>Use the invite link above to add the bot to your servers, then press Connect on the Overview tab.</li>
        </ol>
      </Card>
    </div>
  );
}
