import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { Avatar, Banner, Button, Card, Empty, Field, Pill, formatDate } from '../ui.jsx';

export default function Verified({ guilds, toast }) {
  const [list, setList] = useState([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [target, setTarget] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [report, setReport] = useState(null);

  const guildNames = useMemo(() => new Map(guilds.map((g) => [g.id, g.name])), [guilds]);

  const load = useCallback(
    async (q) => {
      setLoading(true);
      try {
        const res = await api(`/api/verified?q=${encodeURIComponent(q)}`);
        setList(res.verified || []);
        setTotal(res.total || 0);
        setError('');
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    const t = setTimeout(() => load(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query, load]);

  useEffect(() => {
    if (!target && guilds.length) setTarget(guilds[0].id);
  }, [guilds, target]);

  const allChecked = list.length > 0 && list.every((v) => selected.has(v.id));

  function toggle(id) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelected((prev) => {
      if (allChecked) return new Set();
      const next = new Set(prev);
      for (const v of list) next.add(v.id);
      return next;
    });
  }

  async function pushOne(member) {
    if (!target) {
      toast('Choose a target server first', 'err');
      return;
    }
    setBusyId(member.id);
    try {
      await api(`/api/verified/${member.id}/push`, { method: 'POST', body: { guildId: target } });
      toast(`${member.globalName || member.username} added to ${guildNames.get(target) || 'the server'}`);
      await load(query.trim());
    } catch (err) {
      toast(err.message, 'err');
      await load(query.trim());
    } finally {
      setBusyId(null);
    }
  }

  async function pushSelected() {
    if (!target) {
      toast('Choose a target server first', 'err');
      return;
    }
    if (!selected.size) {
      toast('Select at least one verified member', 'err');
      return;
    }
    setBatchBusy(true);
    setReport(null);
    try {
      const res = await api('/api/verified/push-batch', {
        method: 'POST',
        body: { guildId: target, userIds: [...selected] },
      });
      setReport(res);
      toast(`Added ${res.added} member(s)${res.failed ? `, ${res.failed} failed` : ''}`);
      setSelected(new Set());
      await load(query.trim());
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      setBatchBusy(false);
    }
  }

  async function remove(member) {
    if (!window.confirm(`Remove ${member.username} from the verified list?`)) return;
    try {
      await api(`/api/verified/${member.id}`, { method: 'DELETE' });
      toast('Removed from verified list');
      await load(query.trim());
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  return (
    <div className="stack">
      {error && <Banner type="err">{error}</Banner>}

      <Card
        title="Verified members"
        subtitle={`Private list — only you can see this. ${total} verified in total.`}
        actions={
          <div className="row">
            <Field label="Target server">
              <select value={target} onChange={(e) => setTarget(e.target.value)}>
                {!guilds.length && <option value="">No servers available</option>}
                {guilds.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </Field>
            <Button onClick={pushSelected} disabled={batchBusy || !selected.size}>
              {batchBusy ? 'Adding…' : `Add selected to server (${selected.size})`}
            </Button>
          </div>
        }
      >
        {!guilds.length && (
          <Banner type="warn">
            The bot is not in any server yet (or the bot is not connected). Invite it to a server with the token saved in
            Settings, then refresh.
          </Banner>
        )}

        {report && (
          <Banner type={report.failed ? 'warn' : 'ok'}>
            Added {report.added} member(s) to {guildNames.get(target) || 'the server'}.
            {report.failed > 0 && (
              <ul className="report-list">
                {report.results
                  .filter((r) => !r.ok)
                  .map((r) => (
                    <li key={r.id}>
                      {r.username || r.id}: {r.error}
                    </li>
                  ))}
              </ul>
            )}
          </Banner>
        )}

        <div className="row wrap search-row">
          <input
            className="search"
            type="search"
            placeholder="Search by username, display name or ID…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {list.length > 0 && (
            <label className="inline-check">
              <input type="checkbox" checked={allChecked} onChange={toggleAll} /> Select all shown
            </label>
          )}
        </div>

        {loading && !list.length ? (
          <p className="muted">Loading verified members…</p>
        ) : !list.length ? (
          <Empty>
            {total ? 'No verified member matches your search.' : 'Nobody has verified yet. Share your verification link from the Overview tab.'}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 36 }} />
                  <th>Member</th>
                  <th>Verified</th>
                  <th>Added to servers</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((m) => {
                  const name = m.globalName || m.username;
                  return (
                    <tr key={m.id}>
                      <td>
                        <input type="checkbox" checked={selected.has(m.id)} onChange={() => toggle(m.id)} aria-label={`Select ${name}`} />
                      </td>
                      <td>
                        <div className="member-cell">
                          <Avatar url={m.avatarUrl} name={name} />
                          <div>
                            <div className="member-name">{name}</div>
                            <div className="muted small">
                              @{m.username} · {m.id}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div>{formatDate(m.verifiedAt)}</div>
                        {!m.hasToken && <Pill tone="warn">Needs re-verify</Pill>}
                      </td>
                      <td>
                        {m.pushes?.filter((p) => p.ok).length ? (
                          <div className="push-list">
                            {m.pushes
                              .filter((p) => p.ok)
                              .slice(0, 3)
                              .map((p, i) => (
                                <Pill key={i} tone="ok">
                                  {guildNames.get(p.guildId) || p.guildId}
                                </Pill>
                              ))}
                          </div>
                        ) : (
                          <span className="muted small">Not added yet</span>
                        )}
                      </td>
                      <td>
                        <div className="row end">
                          <Button size="sm" onClick={() => pushOne(m)} disabled={busyId === m.id || !target}>
                            {busyId === m.id ? 'Adding…' : 'Add to server'}
                          </Button>
                          <Button size="sm" variant="danger" onClick={() => remove(m)}>
                            Remove
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
