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
4. Install and run:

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
2. Create an OAuth client for a Chrome extension and add the extension ID after loading it unpacked.
3. Put that OAuth client ID in `extension/manifest.json`.
4. Set `extension/config.js` to your backend URL.
5. In Chrome, open `chrome://extensions`, enable Developer Mode, and load the `extension/` folder unpacked.

For production, add your deployed backend host to `extension/manifest.json` under `host_permissions`.

## Supabase notes

The extension never receives a Supabase secret. It authenticates with Google through `chrome.identity`, then the FastAPI backend validates the Google token, maps the Google `sub` claim to `users.google_id`, and uses the Supabase service key server-side.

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
- `POST /send/single`
- `POST /send/campaign`
- `POST /send/campaign/send`
- `POST /followups/process`
- `GET /emails/tracked`

Authenticated endpoints expect `Authorization: Bearer <google-token>`.
