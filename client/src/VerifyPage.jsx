import { useEffect, useState } from 'react';
import { api } from './api.js';

export default function VerifyPage({ token }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('error')) setError(`Discord returned: ${params.get('error')}`);
    api(`/api/verify/info?panel=${encodeURIComponent(token)}`)
      .then(setInfo)
      .catch(() => setInfo({ enabled: false }));
  }, [token]);

  if (!info) {
    return (
      <div className="verify-wrap">
        <div className="verify-card">
          <p className="muted">Loading verification…</p>
        </div>
      </div>
    );
  }

  if (!info.enabled) {
    return (
      <div className="verify-wrap">
        <div className="verify-card">
          <h1>Verification unavailable</h1>
          <p className="muted">This verification link is invalid or has been turned off by the server owner.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="verify-wrap">
      <div className="verify-card">
        <div className="verify-badge">✓</div>
        <h1>{info.title || 'Server Verification'}</h1>
        <p className="verify-text">{info.message}</p>
        {error && <p className="banner banner-err">{error}</p>}
        <a className="btn btn-primary btn-block" href={`/auth/discord/start?panel=${encodeURIComponent(token)}`}>
          Verify with Discord
        </a>
        <p className="muted small">
          You will be asked to authorize Discord login. After verifying, the server owner can add you to their servers.
        </p>
      </div>
    </div>
  );
}

export function VerifySuccess() {
  const name = new URLSearchParams(window.location.search).get('name') || 'Member';
  return (
    <div className="verify-wrap">
      <div className="verify-card">
        <div className="verify-badge verify-badge-ok">✓</div>
        <h1>You are verified</h1>
        <p className="verify-text">
          Thanks, <strong>{name}</strong>! Your account is now on the verified member list. The server owner can add you to
          any of their servers — you can close this page.
        </p>
      </div>
    </div>
  );
}
