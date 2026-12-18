# Discord Verification Dashboard

A private, owner-only verification panel for your own Discord bot:

- **Connect your bot** — paste the bot token in Settings; it is checked live against Discord and never shown again.
- **Verification link / button** — members sign in with Discord (OAuth2 `identify guilds.join`). Every verified member is added to a private list only you can see (protected by your owner password).
- **Pull members** — list the live members of any server the bot is in.
- **Send verified members to any of your servers** — uses the OAuth2 `guilds.join` flow with the bot's token.
- **Custom command creator** — build slash commands (`/hello`, …) with placeholder responses (`{user}`, `{username}`, `{displayname}`, `{server}`, `{membercount}`), either globally or scoped to a server, then sync them to Discord. The connected bot answers them.

## Run

```bash
npm install
npm run build
npm start          # http://localhost:3000
```

Data (owner password hash, config, verified members, commands) is stored in `data/store.json` (`DATA_DIR` overrides the folder). Set `data/` on a persistent disk or volume for long-term use.

## Setup inside the dashboard

1. Create an application at <https://discord.com/developers/applications> and open **Bot**.
2. **Reset Token** and paste the bot token in **Settings**.
3. Copy the **Application ID** (Client ID) and the **OAuth2 Client Secret** and paste both in **Settings**.
4. Under **OAuth2 → Redirects**, add the Redirect URI shown in Settings (`<public-url>/auth/discord/callback`).
5. Turn on **Server Members Intent** on the Bot tab (needed to pull member lists).
6. Use the bot invite link shown in Settings to add the bot to your servers, press **Connect bot** on Overview, and optionally post the Verify panel to a channel.

## Optional environment variables

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default `3000`, listen host `0.0.0.0`) |
| `DATA_DIR` | Folder for `store.json` (default `./data`) |
| `SESSION_SECRET` | Overrides the generated cookie-signing secret |
| `DISCORD_BOT_TOKEN` | Pre-fills the bot token on first boot if set before first start |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI` | Pre-fill OAuth2 config on first boot |
| `DISCORD_API_BASE` | Overrides the Discord REST base (used by tests with a local mock) |

Everything can also be entered in the dashboard — the environment variables are optional.

## Tests

`npm test` starts a local mock Discord REST API (`server/discord.js` honours `DISCORD_API_BASE`) and exercises owner auth, OAuth verification, owner-only list access, guild push/refresh, member pull and command sync.

## How verification works

1. Visitor opens `/verify/<panel-token>` and clicks **Verify with Discord**.
2. `/auth/discord/start` redirects to Discord's OAuth2 authorize page with a signed `state` and a CSRF nonce cookie.
3. `/auth/discord/callback` exchanges the code for an access token, fetches the Discord user, and stores the member (tokens encrypted at rest with AES-256-GCM) in the owner-only list.
4. When the owner pushes a verified member into a server, the server calls `PUT /guilds/{guild}/members/{user}` with the bot token and the member's OAuth token, refreshing the token when it has expired.
