import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { Banner, Button, Card, Empty, Field, Pill, formatDate } from '../ui.jsx';

const BLANK = { name: '', description: '', response: '', ephemeral: false, guildId: '', enabled: true };

export default function Commands({ guilds, refresh, toast }) {
  const [commands, setCommands] = useState([]);
  const [syncedAt, setSyncedAt] = useState(null);
  const [form, setForm] = useState(BLANK);
  const [editingId, setEditingId] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const guildNames = useMemo(() => new Map(guilds.map((g) => [g.id, g.name])), [guilds]);

  const load = useCallback(async () => {
    try {
      const res = await api('/api/commands');
      setCommands(res.commands || []);
      setSyncedAt(res.syncedAt || null);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function set(key, value) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  function startEdit(cmd) {
    setEditingId(cmd.id);
    setForm({
      name: cmd.name,
      description: cmd.description,
      response: cmd.response,
      ephemeral: Boolean(cmd.ephemeral),
      guildId: cmd.guildId || '',
      enabled: cmd.enabled !== false,
    });
    setError('');
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(BLANK);
    setError('');
  }

  async function save(e) {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      if (editingId) {
        await api(`/api/commands/${editingId}`, { method: 'PUT', body: form });
        toast('Command updated — sync to apply in Discord');
      } else {
        await api('/api/commands', { method: 'POST', body: form });
        toast('Command created — sync to apply in Discord');
      }
      cancelEdit();
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function remove(cmd) {
    if (!window.confirm(`Delete the /${cmd.name} command?`)) return;
    try {
      await api(`/api/commands/${cmd.id}`, { method: 'DELETE' });
      toast('Command deleted — sync to apply in Discord');
      if (editingId === cmd.id) cancelEdit();
      await load();
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function sync() {
    setSyncing(true);
    setError('');
    try {
      const res = await api('/api/commands/sync', { method: 'POST' });
      setSyncedAt(res.syncedAt);
      toast(`Synced ${res.report.reduce((n, r) => n + r.count, 0)} command(s) to Discord`);
      await load();
      await refresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setSyncing(false);
    }
  }

  const placeholder = /[{}]/.test(form.response) ? form.response : form.response;

  return (
    <div className="stack">
      {error && <Banner type="err">{error}</Banner>}

      <div className="grid-2">
        <Card title={editingId ? 'Edit command' : 'Create a custom command'} subtitle="Slash commands the bot answers in Discord.">
          <form onSubmit={save} className="stack-sm">
            <Field label="Command name" hint="Lowercase letters, numbers, - or _ (max 32). Used as /name in Discord.">
              <input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="hello" maxLength={32} required />
            </Field>
            <Field label="Description" hint="Shown in Discord's command picker (max 100 characters).">
              <input
                value={form.description}
                onChange={(e) => set('description', e.target.value)}
                placeholder="Greets the user"
                maxLength={100}
                required
              />
            </Field>
            <Field
              label="Bot response"
              hint="Placeholders: {user} mentions the caller, {username}, {displayname}, {server}, {membercount}."
            >
              <textarea
                rows={4}
                value={form.response}
                onChange={(e) => set('response', e.target.value)}
                placeholder="Hello {user}, welcome to {server}!"
                maxLength={2000}
                required
              />
            </Field>
            <Field label="Visibility">
              <select
                value={form.ephemeral ? 'hidden' : 'public'}
                onChange={(e) => set('ephemeral', e.target.value === 'hidden')}
              >
                <option value="public">Public — everyone sees the reply</option>
                <option value="hidden">Only the caller sees the reply</option>
              </select>
            </Field>
            <Field label="Scope">
              <select value={form.guildId} onChange={(e) => set('guildId', e.target.value)}>
                <option value="">Global — every server the bot is in</option>
                {guilds.map((g) => (
                  <option key={g.id} value={g.id}>
                    Only in {g.name}
                  </option>
                ))}
              </select>
            </Field>
            <label className="inline-check">
              <input type="checkbox" checked={form.enabled} onChange={(e) => set('enabled', e.target.checked)} /> Enabled (synced to
              Discord)
            </label>
            <div className="row">
              <Button type="submit" disabled={saving}>{saving ? 'Saving…' : editingId ? 'Save changes' : 'Create command'}</Button>
              {editingId && (
                <Button variant="ghost" onClick={cancelEdit}>
                  Cancel
                </Button>
              )}
            </div>
          </form>
        </Card>

        <Card
          title="Synced commands"
          subtitle={syncedAt ? `Last synced ${formatDate(syncedAt)}` : 'Not synced to Discord yet.'}
          actions={
            <Button size="sm" onClick={sync} disabled={syncing || !commands.length}>
              {syncing ? 'Syncing…' : 'Sync to Discord'}
            </Button>
          }
        >
          {!commands.length ? (
            <Empty>No custom commands yet. Create your first one on the left — for example /hello.</Empty>
          ) : (
            <div className="stack-sm">
              {commands.map((cmd) => (
                <div key={cmd.id} className="cmd-row">
                  <div className="cmd-main">
                    <div className="cmd-name">
                      /{cmd.name}{' '}
                      {cmd.enabled ? <Pill tone="ok">enabled</Pill> : <Pill tone="neutral">disabled</Pill>}
                      {cmd.ephemeral && <Pill tone="info">private reply</Pill>}
                      {cmd.syncedAt ? <Pill tone="ok">synced</Pill> : <Pill tone="warn">needs sync</Pill>}
                    </div>
                    <div className="muted small">{cmd.description}</div>
                    <div className="muted small">
                      Scope: {cmd.guildId ? guildNames.get(cmd.guildId) || cmd.guildId : 'Global'}
                    </div>
                  </div>
                  <div className="row end">
                    <Button size="sm" variant="ghost" onClick={() => startEdit(cmd)}>
                      Edit
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => remove(cmd)}>
                      Delete
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <p className="muted small">
            Global commands can take a few minutes to appear in Discord; server-scoped commands appear almost instantly.
            Re-sync after every change.
          </p>
        </Card>
      </div>
    </div>
  );
}
