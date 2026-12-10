# Local Setup, Credentials, and Running FleetPulse

This guide takes a fresh checkout to a running dispatcher console with live weather, routing, bay calendars, and Gemini ranking. Every provider is optional for startup: the console opens without any keys, and each feature fails with a clear error until its credential is configured.

For the full list of variables and their validation rules, see [CONFIGURATION.md](CONFIGURATION.md).

## Contents

1. [Prerequisites](#1-prerequisites)
2. [Install](#2-install)
3. [Create the environment files](#3-create-the-environment-files)
4. [Local secrets](#4-local-secrets)
5. [OpenWeatherMap](#5-openweathermap)
6. [OpenRouteService](#6-openrouteservice)
7. [Gemini](#7-gemini)
8. [Google Calendar bays](#8-google-calendar-bays)
9. [Email](#9-email)
   - [Autopilot and scheduled scans](#autopilot-and-scheduled-scans-read-before-running-with-live-keys)
10. [Run the stack](#10-run-the-stack)
11. [Verify it works](#11-verify-it-works)
12. [Troubleshooting](#12-troubleshooting)
13. [Security rules](#13-security-rules)

## What each credential enables

| Credential | Feature | Without it |
| --- | --- | --- |
| `WEBHOOK_HMAC_SECRET`, `DISPATCHER_API_KEY` | Signed reply links and session signing; machine key for feeds and schedulers | Development placeholders work locally; production rejects them |
| `DISPATCHER_USERS` | Console sign-in accounts | Leave empty locally to use the demo accounts; required in production |
| `OPENWEATHERMAP_API_KEY` | Weather sampling along the corridor | Risk evaluation fails |
| `OPENROUTESERVICE_API_KEY` | Road routing and drive times | Routing and stop resequencing fail |
| `GEMINI_API_KEY` | Ranking mitigation options; parsing stakeholder replies | Planning fails once mitigation is needed |
| Google Calendar (service account + bay map) | Bay availability checks and reservations | Bay planning fails |
| `SENDGRID_API_KEY` or Gmail | Real stakeholder email | Notices are written to the API log (`EMAIL_PROVIDER=console`) |

---

## 1. Prerequisites

| Tool | Version | Needed for |
| --- | --- | --- |
| [Node.js](https://nodejs.org/) | 22.9 or newer | npm workflow (`--env-file-if-exists`); the Docker images bring their own Node |
| npm | 10 or newer | Workspaces |
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | Compose v2 | Docker workflow (optional) |
| A Google account | — | Gemini and Calendar |

## 2. Install

```bash
git clone <repository-url> fleetpulse-dispatch-ai
cd fleetpulse-dispatch-ai
npm install
npm run build:shared
```

`build:shared` compiles `packages/shared`, which both the API and the console import. Re-run it after any change in `packages/shared`.

## 3. Create the environment files

The API reads **`apps/api/.env`**, not the root `.env`. Docker Compose loads the same file.

```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
chmod 600 apps/api/.env
```

Both files are gitignored. Never commit them.

Formatting rules for `apps/api/.env`:

- One `NAME=value` per line, with no spaces around `=`.
- No quotes around plain keys.
- Wrap JSON values in single quotes: `GOOGLE_CALENDAR_BAY_MAP='{"ADAMA:ADAMA-BAY-1":"…"}'`.
- Variables already set in your shell override the file.

## 4. Local secrets

These need no account. Generate two random values:

```bash
openssl rand -hex 32   # paste as WEBHOOK_HMAC_SECRET
openssl rand -hex 32   # paste as DISPATCHER_API_KEY
```

```dotenv
WEBHOOK_HMAC_SECRET=<first value>
DISPATCHER_API_KEY=<second value>
```

`DISPATCHER_API_KEY` is the machine key for scripts, vehicle feeds and Cloud Scheduler (`x-api-key` header). It can plan and scan, but it cannot approve or undo: only a signed-in dispatcher can.

**Console accounts.** People sign in to the console with a username and password. While `DISPATCHER_USERS` is empty and `NODE_ENV` is not `production`, two demo accounts exist:

| Username | Password | Can do |
| --- | --- | --- |
| `dispatcher` | `fleetpulse-demo` | Everything: check risk, approve, undo, practice tools |
| `viewer` | `fleetpulse-demo` | Watch only; buttons are greyed out |

To create real accounts, hash each password (at least 12 characters; it is read from the keyboard and never echoed to logs):

```bash
npm run hash-password -w @fleetpulse/api
```

Then put the accounts in `apps/api/.env` on one line, using single quotes so the `$` signs survive:

```dotenv
DISPATCHER_USERS='[{"username":"amina","displayName":"Amina T.","role":"DISPATCHER","passwordHash":"scrypt$..."},{"username":"ops-screen","displayName":"Ops screen","role":"VIEWER","passwordHash":"scrypt$..."}]'
```

Setting any account turns the demo accounts off. Restart the API after changing the list; removed users are signed out on their next request. Sessions last 12 hours and are kept only for the browser tab.

Set `DEMO_SEED_SHIPMENT=true` to load the demo shipment `DEMO-COLD-CHAIN-001` (Addis Ababa → Adama → Modjo, vaccines). Docker turns it on by default; the npm workflow uses whatever `apps/api/.env` says.

## 5. OpenWeatherMap

Used for current weather at sampled points along each route.

1. Create a free account at <https://home.openweathermap.org/users/sign_up>.
2. Confirm the email address.
3. Open <https://home.openweathermap.org/api_keys> and copy the **Default** key, or create a new one named `fleetpulse-local`.
4. Add it to `apps/api/.env`:
   ```dotenv
   OPENWEATHERMAP_API_KEY=<key>
   ```

New keys can take up to about two hours to activate. Until then, requests return `401`.

## 6. OpenRouteService

Used for heavy-goods-vehicle routing and drive times.

1. Open <https://openrouteservice.org/dev/#/login> and choose **Sign up**. You may be redirected to the HeiGIT account site (`account.heigit.org`); that is expected.
2. Activate the account from the confirmation email. Check spam if it does not arrive.
3. Log in. The **API Key** tab shows your **Basic Key**; every account has one, so you do not need to create a token. Click **Copy**.
4. Add it to `apps/api/.env`:
   ```dotenv
   OPENROUTESERVICE_API_KEY=<key>
   ```

Quota for the free plan is listed at <https://account.heigit.org/info/plans>. The API caches each route for 30 minutes.

The old host `api.openrouteservice.org` was shut down on 24 November 2026. FleetPulse calls `https://api.heigit.org/openrouteservice/v2/directions/...`. Existing keys work on the new host without changes.

## 7. Gemini

Used to rank server-built mitigation candidates and to parse stakeholder replies. The model can only choose from candidates the server supplies, and every result is re-checked by the policy verifier.

1. Open <https://aistudio.google.com/apikey>.
2. Click **Create API key** and choose (or create) a Google Cloud project.
3. Copy the key.
4. Add it to `apps/api/.env`:
   ```dotenv
   GEMINI_API_KEY=<key>
   GEMINI_MODEL=gemini-3.5-flash-lite
   ```

Notes:

- `gemini-2.5-flash` is no longer available to new accounts and returns `404`. Use `gemini-3.5-flash-lite` (the default).
- `gemini-3.5-flash` also works but returns `503 high demand` more often.
- On the free tier, Google may use prompts to improve its products. Prompts contain shipment data, so use a billing-enabled project for real data.

## 8. Google Calendar bays

Each dock bay is one Google Calendar. An event on it means the bay is occupied. FleetPulse needs:

- a Google identity it can sign in as, and
- one calendar per bay, shared with that identity.

Choose one sign-in option:

| Option | Use when | Gmail sending (section 9) |
| --- | --- | --- |
| **A. Service account** (recommended) | You can download service-account keys | Not supported |
| **B. Your own Google login** | Your organisation blocks key downloads, or you want Gmail sending | Supported |

### Option A: service account

**A1. Create a Google Cloud project**

1. Open <https://console.cloud.google.com/projectcreate>.
2. Name it, for example `fleetpulse-dev`, and note the **Project ID** shown below the name.
3. Click **Create**, then select the project in the picker at the top of the console.

**A2. Enable the Calendar API**

1. Open <https://console.cloud.google.com/apis/library/calendar-json.googleapis.com>.
2. Confirm your project is selected and click **Enable**.

**A3. Create the service account**

1. Open <https://console.cloud.google.com/iam-admin/serviceaccounts>.
2. Click **Create service account**, name it `fleetpulse-calendar`, then **Create and continue**.
3. Skip the role and principal steps (**Continue**, then **Done**). Calendar access comes from sharing, not project roles.
4. Copy the account email, for example `fleetpulse-calendar@<project-id>.iam.gserviceaccount.com`.

**A4. Download its key**

1. Click the service account, open **Keys**, then **Add key → Create new key → JSON → Create**.
   If you see "Service account key creation is disabled", use Option B.
2. Move the file out of Downloads and restrict it:
   ```bash
   mkdir -p ~/.config/fleetpulse
   mv ~/Downloads/<project-id>-*.json ~/.config/fleetpulse/calendar-sa.json
   chmod 600 ~/.config/fleetpulse/calendar-sa.json
   ```
   This file is a password. Keep it outside the repository.

**A5. Create one calendar per bay**

1. Open <https://calendar.google.com/calendar/r/settings/createcalendar>.
2. Create one calendar per bay. For the demo shipment:
   - `FleetPulse ADAMA-BAY-1`
   - `FleetPulse ADAMA-BAY-2`
   - `FleetPulse MODJO-BAY-2`

Use new, empty calendars. Approving a plan creates real events on them.

**A6. Share each calendar with the service account**

1. Open <https://calendar.google.com/calendar/r/settings>.
2. Under **Settings for my calendars**, select the calendar.
3. Under **Share with specific people or groups**, click **Add people and groups**.
4. Paste the service-account email and choose **Make changes to events**. Click **Send** (no email is delivered; that is normal).
5. Repeat for every bay calendar.

**A7. Copy each Calendar ID**

On the same settings page, scroll to **Integrate calendar** and copy the **Calendar ID** (`…@group.calendar.google.com`).

**A8. Configure `apps/api/.env`**

```dotenv
GOOGLE_CALENDAR_ENABLED=true
GOOGLE_CALENDAR_BAY_MAP='{"ADAMA:ADAMA-BAY-1":"<calendar-id-1>","ADAMA:ADAMA-BAY-2":"<calendar-id-2>","MODJO:MODJO-BAY-2":"<calendar-id-3>"}'
GOOGLE_CALENDAR_REEFER_BAY_IDS=ADAMA:ADAMA-BAY-1,ADAMA:ADAMA-BAY-2,MODJO:MODJO-BAY-2
GOOGLE_APPLICATION_CREDENTIALS=/Users/<you>/.config/fleetpulse/calendar-sa.json
```

Bay map rules:

- Keys are `HUB:BAY` codes exactly as the shipment stops use them (`hubId` and `assignedBayId`), **not** calendar names.
- A key without a `HUB:` prefix applies to every hub.
- Only bays listed in `GOOGLE_CALENDAR_REEFER_BAY_IDS` are offered to refrigerated cargo. The demo cargo is refrigerated, so leaving this empty means no bay qualifies.
- `GOOGLE_APPLICATION_CREDENTIALS` must be an absolute path.

### Option B: your own Google login

Do A1 and A2 first.

**B1. Configure the consent screen**

1. Open <https://console.cloud.google.com/auth/overview> and click **Get started**.
2. Enter an app name (`FleetPulse local`) and your support email.
3. For **Audience**, choose **External**. Add your contact email, accept the terms, and click **Create**.
4. Open <https://console.cloud.google.com/auth/audience>. Under **Test users**, add your own Google address.

**B2. Create a desktop OAuth client**

1. Open <https://console.cloud.google.com/auth/clients> and click **Create client**.
2. Choose **Desktop app**, name it `fleetpulse-cli`, and click **Create**.
3. Click **Download JSON**, then:
   ```bash
   mkdir -p ~/.config/fleetpulse
   mv ~/Downloads/client_secret_*.json ~/.config/fleetpulse/oauth-client.json
   ```

**B3. Install the Google Cloud CLI and log in**

1. Install it from <https://cloud.google.com/sdk/docs/install>.
2. Log in with your own client. The built-in `gcloud` client is blocked for Calendar and Gmail scopes.
   ```bash
   gcloud auth application-default login \
     --client-id-file="$HOME/.config/fleetpulse/oauth-client.json" \
     --scopes=https://www.googleapis.com/auth/calendar.events,https://www.googleapis.com/auth/cloud-platform
   ```
3. Google shows "Google hasn't verified this app". For your own test app, click **Continue**, then **Allow**.

**B4. Create the bay calendars** with A5 and A7. Sharing (A6) is not needed because the calendars are yours.

**B5. Configure `apps/api/.env`** as in A8, but leave out `GOOGLE_APPLICATION_CREDENTIALS`. The login from B3 is found automatically.

## 9. Email

Leave `EMAIL_PROVIDER=console` until stakeholder addresses point to your own test inboxes. In console mode, notices are written to the API log and nothing is sent. The demo stakeholder `warehouse@example.test` is a reserved domain and cannot receive mail.

### SendGrid

1. Sign up at <https://signup.sendgrid.com>. Check <https://sendgrid.com/en-us/pricing> for the current free or trial terms.
2. Verify a sender at <https://app.sendgrid.com/settings/sender_auth/senders/new> and click the confirmation link SendGrid emails you.
3. Open <https://app.sendgrid.com/settings/api_keys> and click **Create API Key**.
4. Choose **Restricted Access** and set only **Mail Send** to **Full Access**. Click **Create & View**; the key is shown once.
5. Configure:
   ```dotenv
   EMAIL_PROVIDER=sendgrid
   SENDGRID_API_KEY=<key>
   EMAIL_FROM_ADDRESS=<verified sender address>
   ```

### Receiving replies by email (SendGrid Inbound Parse)

Stakeholder notices and bay calendar events include a signed action token. When a reply to the notice reaches `POST /api/webhooks/inbound-response`, FleetPulse reads the token from the quoted notice. It accepts the reply only if SendGrid reports that SPF or DKIM passed and the sender is one of the shipment's `stakeholderEmails`. Then it parses the reply with Gemini and replans.

1. Your API must be reachable over public HTTPS: a Cloud Run URL, or a tunnel to your machine for testing.
2. Add an MX record for a subdomain you control (for example `reply.example.com`) pointing to `mx.sendgrid.net`. See <https://www.twilio.com/docs/sendgrid/for-developers/parsing-email/setting-up-the-inbound-parse-webhook>.
3. In SendGrid, open **Settings → Inbound Parse** (<https://app.sendgrid.com/settings/parse>) and add the subdomain. Set the destination URL to `https://<your-api>/api/webhooks/inbound-response`. Leave **POST the raw, full MIME message** unchecked.
4. Set `EMAIL_FROM_ADDRESS` (or the notice's reply-to) to an address on that subdomain, so replies route through SendGrid.

The console's inbound reply simulator posts the same JSON body directly and needs none of this.

### Gmail (requires Calendar Option B)

FleetPulse sends Gmail as the logged-in user. A service account cannot send Gmail with this code.

1. Enable the Gmail API: <https://console.cloud.google.com/apis/library/gmail.googleapis.com>.
2. Repeat the B3 login with `gmail.send` added:
   ```bash
   gcloud auth application-default login \
     --client-id-file="$HOME/.config/fleetpulse/oauth-client.json" \
     --scopes=https://www.googleapis.com/auth/calendar.events,https://www.googleapis.com/auth/gmail.send,https://www.googleapis.com/auth/cloud-platform
   ```
3. Configure, with no `GOOGLE_APPLICATION_CREDENTIALS` line:
   ```dotenv
   EMAIL_PROVIDER=gmail
   EMAIL_FROM_ADDRESS=<your Gmail address>
   ```

## Autopilot and scheduled scans: read before running with live keys

Two settings make FleetPulse act on its own (spec 3.1):

| Variable | Default | Effect |
| --- | --- | --- |
| `AUTOPILOT_MINOR_CHANGES` | `true` | A verified, top-ranked bay shift under 30 minutes delay that keeps the SLA executes without approval: it **books the bay calendar and sends the notices**. Cross-docks, relays, resequencing and longer delays always wait for a dispatcher. |
| `MONITORING_SCAN_INTERVAL_MINUTES` | `15` | Every interval, every shipment in `MONITORING` gets a risk check and, if needed, a plan. Each scan calls OpenWeatherMap/ORS, and Gemini when risk is material. |

With live Calendar credentials and a real email provider, the defaults can create real bookings and real email while the API runs. For first runs or demos where nothing should be written, set:

```dotenv
AUTOPILOT_MINOR_CHANGES=false
MONITORING_SCAN_INTERVAL_MINUTES=0
```

You can still scan on demand with **Scan all now** in the console, or with `POST /api/monitoring/scan`.

**Cross-docks in the demo.** The demo catalog includes the Dukem cold-storage hub (`DUKEM-CS`). To see cross-dock options, add a calendar for at least one of its bays to the bay map and mark it reefer. Without one, the planner's cross-dock tool reports "No Google Calendar bays are configured for the requested hub", and the remaining tools still run:

```dotenv
GOOGLE_CALENDAR_BAY_MAP='{"ADAMA:ADAMA-BAY-1":"…","ADAMA:ADAMA-BAY-2":"…","MODJO:MODJO-BAY-2":"…","DUKEM-CS:DUKEM-CS-BAY-1":"<calendar id>"}'
GOOGLE_CALENDAR_REEFER_BAY_IDS=ADAMA:ADAMA-BAY-1,ADAMA:ADAMA-BAY-2,MODJO:MODJO-BAY-2,DUKEM-CS:DUKEM-CS-BAY-1
```

In demo mode the API re-reports the parked demo truck's position every 10 minutes. This keeps cross-dock, relay and resequencing options available, because they require a position under 15 minutes old.

## 10. Run the stack

### npm (hot reload)

Use two terminals from the repository root:

```bash
npm run dev:api   # API on http://localhost:3001, loads apps/api/.env
npm run dev:web   # Console on http://localhost:5173
```

`dev:api` and `npm start -w @fleetpulse/api` load `apps/api/.env` through Node's `--env-file-if-exists` (Node 22.9+). Restart the API after editing `.env`.

### Docker (no calendar credentials)

```bash
docker compose up --build
```

- Console: <http://localhost:8080>
- API health: <http://localhost:3001/api/health>
- Stop: `docker compose down`

Compose sets `DEMO_SEED_SHIPMENT=true` unless you override it. Change host ports with `API_PORT` and `WEB_PORT`.

### Docker with Google Calendar

The container cannot see files in your home folder. `compose.calendar.yaml` mounts the service-account key read-only and points `GOOGLE_APPLICATION_CREDENTIALS` at it; the key never enters the image.

```bash
GOOGLE_CREDENTIALS_FILE=$HOME/.config/fleetpulse/calendar-sa.json \
  docker compose -f compose.yaml -f compose.calendar.yaml up --build
```

Compose stops with a clear error if `GOOGLE_CREDENTIALS_FILE` is not set. Option B logins (your own Google account) are not mounted; use the npm workflow for them.

### Docker with the Firestore emulator

```bash
docker compose -f compose.yaml -f compose.firestore.yaml up --build
```

Add `-f compose.calendar.yaml` (with `GOOGLE_CREDENTIALS_FILE`) to combine both. The emulator is published on host port `8081`.

## 11. Verify it works

**1. Health**

```bash
curl http://localhost:3001/api/health
```

Expect `"status":"ok"`.

**2. Console**

Open the console (<http://localhost:5173> or <http://localhost:8080>), sign in as `dispatcher` / `fleetpulse-demo` (or your own account), and select the demo shipment. The card at the top right always says what is happening and what to do next. "See this shipment's history" opens the decision log.

**3. Plan from the command line**

These calls never print the key:

```bash
KEY=$(grep '^DISPATCHER_API_KEY=' apps/api/.env | cut -d= -f2-)

# Normal plan: weather + routing. In calm weather this returns LOW risk and stops before bays/Gemini.
curl -s -X POST -H "x-api-key: $KEY" -H 'content-type: application/json' -d '{}' \
  http://localhost:3001/api/shipments/DEMO-COLD-CHAIN-001/plan

# Simulated flash flood (75 min delay): also exercises Calendar and Gemini.
curl -s -X POST -H "x-api-key: $KEY" -H 'content-type: application/json' \
  -d '{"scenario":"CORRIDOR_FLASH_FLOOD"}' \
  http://localhost:3001/api/shipments/DEMO-COLD-CHAIN-001/simulate-disruption

unset KEY
```

A successful flood simulation ends in `AWAITING_APPROVAL` with two or three verified options. The live trace shows each discovery tool the AI planner called, how long it took, and its arguments. Planning only reads calendars. **Approving** an option, or the autopilot executing one, creates real calendar events and, with SendGrid or Gmail, sends real email.

```bash
KEY=$(grep '^DISPATCHER_API_KEY=' apps/api/.env | cut -d= -f2-)
# Monitoring status, then a scan of every MONITORING shipment
curl -s -H "x-api-key: $KEY" http://localhost:3001/api/monitoring
curl -s -X POST -H "x-api-key: $KEY" http://localhost:3001/api/monitoring/scan
# Bay timeline at the remaining hubs (reads calendars)
curl -s -H "x-api-key: $KEY" http://localhost:3001/api/shipments/DEMO-COLD-CHAIN-001/bay-schedule
unset KEY
```

**4. Repository checks** (no credentials needed)

```bash
npm run typecheck && npm run lint && npm test && npm run eval:scenarios
```

## 12. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Keys seem ignored | Keys are in the root `.env`, or the API was not restarted | Put them in `apps/api/.env` and restart |
| `Shipment DEMO-COLD-CHAIN-001 not found` | Demo seeding is off | Set `DEMO_SEED_SHIPMENT=true` and restart |
| OpenWeatherMap `401` | New key not active yet | Wait up to about two hours |
| OpenRouteService `410` | Code or tool still uses `api.openrouteservice.org` | Use `api.heigit.org/openrouteservice/...` |
| OpenRouteService `404`, code `2010` "Could not find routable point" | A stop or position is more than 350 m from a road | Correct the coordinates in the shipment data |
| Gemini `404` "no longer available to new users" | Retired model | `GEMINI_MODEL=gemini-3.5-flash-lite` |
| Gemini `503` "high demand" | Google capacity spike | Retry, or use `gemini-3.5-flash-lite` |
| "Google Calendar credentials are unavailable" | `GOOGLE_APPLICATION_CREDENTIALS` unset or wrong; in Docker, key not mounted | Use an absolute path; run Docker with `compose.calendar.yaml` |
| "Google Calendar bay availability is disabled" | `GOOGLE_CALENDAR_ENABLED=false` | Set it to `true` |
| "No Google Calendar bays are configured for the requested hub" | Bay-map keys use calendar names or the wrong hub | Use `HUB:BAY` codes from the shipment stops |
| Trace: "findColdStorageCrossDocks failed: No Google Calendar bays are configured" | No bay calendar for the cross-dock hub (`DUKEM-CS` in the demo) | Add one, as described in "Autopilot and scheduled scans" |
| A plan executed without anyone approving it | Autopilot executed a bay shift under 30 minutes | Expected; set `AUTOPILOT_MINOR_CHANGES=false` to require approval for everything |
| Inbound email reply rejected with 401 | SPF and DKIM both failed, no token in the reply, or sender not in `stakeholderEmails` | Reply from a listed address and keep the quoted notice text |
| No bays offered for refrigerated cargo | Bays not listed in `GOOGLE_CALENDAR_REEFER_BAY_IDS` | List every reefer bay key |
| Calendar `404` / `403` on a bay | Calendar not shared with the service account, or wrong ID | Repeat A6/A7 |
| Gmail fails with a service account | Code sends as the logged-in user | Use Calendar Option B, or SendGrid |
| Browser CORS error | Console origin missing from `CORS_ORIGINS` | Add it, for example `http://localhost:5173` |
| The console keeps returning to the sign-in page | Session expired (12 hours), the account was removed from `DISPATCHER_USERS`, or `WEBHOOK_HMAC_SECRET` changed | Sign in again |
| "Username or password is incorrect" with the demo password | `DISPATCHER_USERS` is set, which turns demo accounts off | Sign in with an account from that list |
| Buttons are greyed out | Signed in as a viewer | Sign in as a dispatcher |
| "Too many failed sign-ins" | Five wrong passwords for that username | Wait 15 minutes or restart the API |
| Undo button missing | The plan was approved by a dispatcher, or more than 15 minutes have passed | Run a new risk check instead |

## 13. Security rules

- `apps/api/.env`, `apps/web/.env`, service-account keys, and OAuth client files are never committed. Keep key files in `~/.config/fleetpulse/` with mode `600`.
- Never paste keys into chat, issues, or logs. If one leaks, revoke it in the provider's console and create a new one.
- Use test calendars and test inboxes locally. Approvals mutate real calendars and can send real email.
- Production (`NODE_ENV=production`) rejects placeholder secrets, requires a dispatcher key of at least 32 characters, at least one `DISPATCHER` account in `DISPATCHER_USERS`, explicit CORS origins, Firestore mode, and the Gemini, routing, and weather keys plus Calendar. Fault injection and the test reply-token endpoint are refused. See [CONFIGURATION.md](CONFIGURATION.md).
