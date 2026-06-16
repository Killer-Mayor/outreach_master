# OutreachKit

Self-hosted Gmail outreach tooling with a Chrome MV3 extension, FastAPI backend, Supabase Postgres storage, Gmail API sending, open tracking, click tracking, campaign mail merge, follow-up rules, and an injected Gmail sidebar.

## Structure

```text
backend/
  main.py
  auth.py
  gmail_client.py
  scheduler.py
  routers/
  db/schema.sql
extension/
  manifest.json
  config.js
  background/
  content/
  popup/
  styles/
```

## Backend setup

1. Create a Supabase project.
2. Run `backend/db/schema.sql` in the Supabase SQL editor.
3. Copy `backend/.env.example` to `backend/.env` and fill in values.
4. Create one Google OAuth client:
   - Type: Chrome Extension.
   - Extension ID: `nokhfchegdgfgdfipfmbkagdmmjambep` for the checked-in development `manifest.key`.
   - Client ID: paste it into `extension/manifest.json` and `CHROME_OAUTH_CLIENT_ID`.
5. Install and run:

```bash
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

Health check:

```bash
curl http://localhost:8000/health
```

## Extension setup

1. In Google Cloud Console, enable Gmail API.
2. Load the extension unpacked once. The checked-in `manifest.json` includes a `key` field, so the development extension ID should stay pinned to `nokhfchegdgfgdfipfmbkagdmmjambep`.
3. Put that Chrome Extension OAuth client ID in `extension/manifest.json`.
4. Put the same client ID in `backend/.env` as `CHROME_OAUTH_CLIENT_ID`.
5. Set `extension/config.js` to your backend URL.
6. In Chrome, open `chrome://extensions`, enable Developer Mode, and load the `extension/` folder unpacked.

When Gmail opens, click **Connect Gmail** in the OutreachKit sidebar or popup. The extension calls `chrome.identity.getAuthToken({ interactive: true })`, sends that Google access token to `POST /auth/connect`, and the backend validates it with Google before storing the current access token in Supabase.

This simplified flow does not use a Google Web Application OAuth client, client secret, backend callback route, or redirect URI. The extension refreshes the token cache through Chrome Identity and periodically re-syncs the backend while Chrome can do so non-interactively.

For production, add your deployed backend host to `extension/manifest.json` under `host_permissions`.

## Gmail compose workflow

1. Open Gmail and start a normal compose window.
2. Write the subject and body directly in Gmail.
3. Click **Merge** in the compose toolbar.
4. Upload or paste a CSV with an `email` column.
5. Click variable chips like `{{first_name}}` to insert them into the Gmail subject, Gmail body, or follow-up fields.
6. Preview a recipient from the compose panel.
7. Add an optional follow-up rule.
8. Click **Send campaign** from the compose panel.

The browser-action popup is only a launcher/status surface. Campaign drafting now happens inside Gmail compose.

## Supabase notes

The extension never receives a Supabase secret. It authenticates with Google through `chrome.identity`, then the FastAPI backend validates the Google token, maps the Google `sub` claim to `users.google_id`, stores the latest Chrome-issued Google access token in the same `users` row, and uses the Supabase service key server-side. The backend does not need a Google OAuth client secret.

All public tables in `schema.sql` have RLS enabled. No browser-facing `anon` or `authenticated` table grants are required for this architecture. New Supabase projects may also require explicit Data API exposure for tables, but this app does not need direct browser access to those tables.

## Render deploy

This repo includes `render.yaml`. The equivalent manual settings are:

- Root directory: `backend/`
- Build command: `pip install -r requirements.txt`
- Start command: `uvicorn main:app --host 0.0.0.0 --port $PORT`

Add all backend environment variables in Render, including `BASE_URL` set to the Render service URL.

## API surface

- `GET /health`
- `GET /track/open?id=<uuid>&uid=single|campaign`
- `GET /track/click?id=<uuid>&uid=single|campaign&url=<encoded-url>`
- `POST /auth/connect`
- `GET /auth/gmail/status`
- `POST /send/single`
- `POST /send/campaign`
- `POST /send/campaign/send`
- `POST /followups/process`
- `GET /emails/tracked`

Authenticated endpoints expect `Authorization: Bearer <google-token>`.
