import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Avatar, Banner, Button, Card, Empty, Pill, formatDate } from '../ui.jsx';

export default function Servers({ guilds, guildError, toast }) {
  const [activeId, setActiveId] = useState('');
  const [listed, setListed] = useState(null);
  const [members, setMembers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [verifiedIds, setVerifiedIds] = useState(() => new Set());

  useEffect(() => {
    api('/api/verified')
      .then((res) => setVerifiedIds(new Set((res.verified || []).map((v) => v.id))))
      .catch(() => {});
  }, []);

  const loadMembers = useCallback(
    async (guildId, q = '') => {
      if (!guildId) return;
      setLoading(true);
      setError('');
      try {
        const res = await api(`/api/guilds/${guildId}/members?limit=100&q=${encodeURIComponent(q.trim())}`);
        setMembers(res.members || []);
        setListed(guildId);
      } catch (err) {
        setMembers([]);
        setError(err.message);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  const active = guilds.find((g) => g.id === activeId) || null;

  return (
    <div className="stack">
      {guildError && <Banner type="warn">{guildError}</Banner>}

      <Card title="Your servers" subtitle="Every server the bot is currently in. Pull the live member list of any of them.">
        {!guilds.length ? (
          <Empty>
            No servers found. Save a valid bot token in Settings and invite the bot to a server, then press Refresh.
          </Empty>
        ) : (
          <div className="server-grid">
            {guilds.map((g) => (
              <button
                key={g.id}
                type="button"
                className={`server-card ${activeId === g.id ? 'server-card-active' : ''}`}
                onClick={() => {
                  setActiveId(g.id);
                  setQuery('');
                  loadMembers(g.id);
                }}
              >
                <Avatar url={g.iconUrl} name={g.name} />
                <div>
                  <div className="member-name">{g.name}</div>
                  <div className="muted small">ID {g.id}</div>
                </div>
              </button>
            ))}
          </div>
        )}
      </Card>

      {active && (
        <Card
          title={`Members of ${active.name}`}
          subtitle="Live pull from Discord (max 100 per search). Requires the Server Members Intent for full lists."
          actions={
            <Button size="sm" variant="ghost" onClick={() => loadMembers(active.id, query)} disabled={loading}>
              {loading ? 'Pulling…' : 'Pull members'}
            </Button>
          }
        >
          {error && <Banner type="err">{error}</Banner>}
          <div className="row wrap search-row">
            <input
              className="search"
              type="search"
              placeholder="Search members by name…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') loadMembers(active.id, query);
              }}
            />
            <Button size="sm" onClick={() => loadMembers(active.id, query)} disabled={loading}>
              Search
            </Button>
          </div>

          {loading && !members.length ? (
            <p className="muted">Pulling members from Discord…</p>
          ) : !members.length ? (
            <Empty>
              {listed === active.id ? 'No members returned for this search.' : 'Press “Pull members” to fetch the list.'}
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Joined</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => (
                    <tr key={m.id}>
                      <td>
                        <div className="member-cell">
                          <Avatar url={m.avatarUrl} name={m.username} />
                          <div>
                            <div className="member-name">
                              {m.nickname || m.globalName || m.username}{' '}
                              {m.bot && <Pill tone="neutral">BOT</Pill>}
                            </div>
                            <div className="muted small">
                              @{m.username} · {m.id}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>{formatDate(m.joinedAt)}</td>
                      <td>
                        {verifiedIds.has(m.id) ? <Pill tone="ok">Verified</Pill> : <Pill tone="neutral">Not verified</Pill>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
