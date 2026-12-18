import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Banner, Button, Card, Field, Pill, formatDate } from '../ui.jsx';

export function copyText(text, toast, label = 'Copied to clipboard') {
  const done = () => toast?.(label);
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallback());
  } else {
    fallback();
  }
  function fallback() {
    const el = document.createElement('textarea');
    el.value = text;
    document.body.appendChild(el);
    el.select();
    try {
      document.execCommand('copy');
    } catch {
      /* ignore */
    }
    document.body.removeChild(el);
    done();
  }
}

export const STATUS_TONE = { connected: 'ok', connecting: 'warn', error: 'err', disconnected: 'neutral' };

export default function Overview({ dashboard, guilds, guildError, refresh, toast }) {
  const { config, bot, panel } = dashboard;
  const [busy, setBusy] = useState(false);
  const [panelGuild, setPanelGuild] = useState('');
  const [channels, setChannels] = useState([]);
  const [panelChannel, setPanelChannel] = useState('');
  const [posting, setPosting] = useState(false);

  useEffect(() => {
    if (!panelGuild) {
      setChannels([]);
      return;
    }
    api(`/api/guilds/${panelGuild}/channels`)
      .then((res) => setChannels(res.channels || []))
      .catch((err) => {
        setChannels([]);
        toast(err.message, 'err');
      });
  }, [panelGuild, toast]);

  async function toggleBot() {
    setBusy(true);
    try {
      if (bot.state === 'connected') {
        await api('/api/bot/disconnect', { method: 'POST' });
        toast('Bot disconnected');
      } else {
        await api('/api/bot/connect', { method: 'POST' });
        toast('Bot connected');
      }
      await refresh();
    } catch (err) {
      toast(err.message, 'err');
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function postPanel() {
    if (!panelGuild || !panelChannel) {
      toast('Pick a server and a channel first', 'err');
      return;
    }
    setPosting(true);
    try {
      await api('/api/bot/panel', { method: 'POST', body: { guildId: panelGuild, channelId: panelChannel } });
      toast('Verification panel posted in Discord');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      setPosting(false);
    }
  }

  const steps = [
    { done: config.hasBotToken, label: 'Bot token saved and validated with Discord' },
    { done: Boolean(config.clientId) && config.hasClientSecret, label: 'OAuth2 Client ID and Client Secret saved' },
    { done: bot.state === 'connected', label: 'Bot connected to Discord' },
    { done: Boolean(dashboard.commandsSyncedAt), label: 'Custom commands synced to Discord' },
  ];

  return (
    <div className="stack">
      <div className="grid-3">
        <div className="stat">
          <span className="stat-value">{dashboard.verifiedCount}</span>
          <span className="stat-label">Verified members</span>
        </div>
        <div className="stat">
          <span className="stat-value">{guilds.length}</span>
          <span className="stat-label">Servers with the bot</span>
        </div>
        <div className="stat">
          <span className="stat-value">{dashboard.commandsCount}</span>
          <span className="stat-label">Custom commands</span>
        </div>
      </div>

      {guildError && <Banner type="warn">{guildError}</Banner>}

      <div className="grid-2">
        <Card
          title="Bot connection"
          subtitle="Connect your Discord bot with the token saved in Settings."
          actions={<Pill tone={STATUS_TONE[bot.state] || 'neutral'}>{bot.state}</Pill>}
        >
          {bot.error && <Banner type="err">{bot.error}</Banner>}
          {bot.user ? (
            <p className="kv">
              <strong>{bot.user.tag || bot.user.username}</strong>
              <span className="muted small"> · ID {bot.user.id}</span>
            </p>
          ) : (
            <p className="muted">
              {config.hasBotToken ? 'Bot is not connected to the gateway right now.' : 'No bot token saved yet — add it in Settings.'}
            </p>
          )}
          {bot.readyAt && <p className="muted small">Connected {formatDate(bot.readyAt)}</p>}
          <div className="row">
            <Button onClick={toggleBot} disabled={busy || (!config.hasBotToken && bot.state !== 'connected')}>
              {bot.state === 'connected' ? 'Disconnect bot' : 'Connect bot'}
            </Button>
            {config.hasBotToken && <span className="muted small">Token saved {config.botTokenHint}</span>}
          </div>
        </Card>

        <Card title="Verification link" subtitle="Share this link or post it as a Discord button.">
          <div className="copy-row">
            <code className="code-box">{panel.url}</code>
            <Button variant="ghost" size="sm" onClick={() => copyText(panel.url, toast)}>
              Copy
            </Button>
          </div>
          {config.panelEnabled ? (
            <Pill tone="ok">Verification open</Pill>
          ) : (
            <Pill tone="warn">Verification turned off in Settings</Pill>
          )}

          <hr className="sep" />
          <h3 className="sub-title">Post the Verify panel in Discord</h3>
          <div className="row wrap">
            <Field label="Server">
              <select value={panelGuild} onChange={(e) => { setPanelGuild(e.target.value); setPanelChannel(''); }}>
                <option value="">Choose a server…</option>
                {guilds.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Channel">
              <select value={panelChannel} onChange={(e) => setPanelChannel(e.target.value)} disabled={!panelGuild}>
                <option value="">{panelGuild ? 'Choose a channel…' : 'Pick a server first'}</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Button onClick={postPanel} disabled={posting || !panelChannel}>
            {posting ? 'Posting…' : 'Post Verify panel'}
          </Button>
        </Card>
      </div>

      <Card title="Setup checklist">
        <ul className="checklist">
          {steps.map((s) => (
            <li key={s.label} className={s.done ? 'done' : ''}>
              <span className="check">{s.done ? '✓' : '•'}</span>
              {s.label}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
