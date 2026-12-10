# Deploying FleetPulse to Google Cloud (spec section 8)

This guide covers the API on Cloud Run with Firestore Native Mode, the console as static files, and Cloud Scheduler for monitoring scans. The commands have not been run from this repository. Check every value, and expect each step to create billable resources once a free tier runs out.

Before you start, finish local setup ([SETUP.md](SETUP.md)) and confirm the 12 evaluation scenarios pass.

## 1. Project and APIs

```bash
export PROJECT_ID=<your-project-id>
export REGION=europe-west1          # choose a region near your hubs
gcloud config set project "$PROJECT_ID"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  firestore.googleapis.com secretmanager.googleapis.com cloudscheduler.googleapis.com calendar-json.googleapis.com
gcloud firestore databases create --location="$REGION" --type=firestore-native
```

## 2. Runtime identity

The API runs as its own service account. It reads and writes Firestore, and it needs access to the bay calendars. Share each calendar with this account's email as **Make changes to events**, as in SETUP section 8, Option A.

```bash
gcloud iam service-accounts create fleetpulse-api --display-name="FleetPulse API"
export API_SA=fleetpulse-api@$PROJECT_ID.iam.gserviceaccount.com
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$API_SA" --role=roles/datastore.user
```

On Cloud Run, Application Default Credentials come from this account. Do not set `GOOGLE_APPLICATION_CREDENTIALS`, and do not upload key files.

## 3. Secrets

```bash
for name in WEBHOOK_HMAC_SECRET DISPATCHER_API_KEY DISPATCHER_USERS GEMINI_API_KEY OPENROUTESERVICE_API_KEY OPENWEATHERMAP_API_KEY SENDGRID_API_KEY; do
  gcloud secrets create "$name" --replication-policy=automatic
  printf '%s' "<value for $name>" | gcloud secrets versions add "$name" --data-file=-
  gcloud secrets add-iam-policy-binding "$name" --member="serviceAccount:$API_SA" --role=roles/secretmanager.secretAccessor
done
```

Generate `WEBHOOK_HMAC_SECRET` and `DISPATCHER_API_KEY` with `openssl rand -base64 48`. `DISPATCHER_USERS` is the JSON account list described in [SETUP.md](SETUP.md) (hash passwords with `npm run hash-password -w @fleetpulse/api`); keeping it in Secret Manager keeps the hashes out of the service definition. Production startup rejects placeholders, dispatcher keys shorter than 32 characters, and an account list without a `DISPATCHER`. Rotating `WEBHOOK_HMAC_SECRET` signs everyone out.

## 4. API on Cloud Run

Build the image with the repository's API Dockerfile, then deploy it.

```bash
gcloud artifacts repositories create fleetpulse --repository-format=docker --location="$REGION"
export IMAGE=$REGION-docker.pkg.dev/$PROJECT_ID/fleetpulse/api:$(git rev-parse --short HEAD)
cat > /tmp/cloudbuild-api.yaml <<EOF
steps:
- name: gcr.io/cloud-builders/docker
  args: [build, -f, apps/api/Dockerfile, -t, $IMAGE, .]
images: [$IMAGE]
EOF
gcloud builds submit --config=/tmp/cloudbuild-api.yaml .
steps:
- name: gcr.io/cloud-builders/docker
  args: [build, -f, apps/api/Dockerfile, -t, $IMAGE, .]
images: [$IMAGE]
EOF

gcloud run deploy fleetpulse-api --image="$IMAGE" --region="$REGION" --service-account="$API_SA" \
  --allow-unauthenticated --min-instances=0 --max-instances=2 \
  --set-env-vars=NODE_ENV=production,FIRESTORE_MODE=firestore,GCP_PROJECT_ID=$PROJECT_ID,GOOGLE_CALENDAR_ENABLED=true,EMAIL_PROVIDER=sendgrid,EMAIL_FROM_ADDRESS=<verified sender>,MONITORING_SCAN_INTERVAL_MINUTES=0,AUTOPILOT_MINOR_CHANGES=true,CORS_ORIGINS=https://<console host> \
  --set-env-vars=^@^GOOGLE_CALENDAR_BAY_MAP='{"HUB:BAY":"calendar-id"}'@GOOGLE_CALENDAR_REEFER_BAY_IDS=HUB:BAY \
  --set-secrets=WEBHOOK_HMAC_SECRET=WEBHOOK_HMAC_SECRET:latest,DISPATCHER_API_KEY=DISPATCHER_API_KEY:latest,DISPATCHER_USERS=DISPATCHER_USERS:latest,GEMINI_API_KEY=GEMINI_API_KEY:latest,OPENROUTESERVICE_API_KEY=OPENROUTESERVICE_API_KEY:latest,OPENWEATHERMAP_API_KEY=OPENWEATHERMAP_API_KEY:latest,SENDGRID_API_KEY=SENDGRID_API_KEY:latest
export API_URL=$(gcloud run services describe fleetpulse-api --region="$REGION" --format='value(status.url)')
curl -s "$API_URL/api/health"
```

The `^@^` prefix changes gcloud's separator, because the bay map contains commas. `--allow-unauthenticated` exposes the service at the network level. Application access is still enforced by `ApiAuthGuard` (dispatcher sessions or the `x-api-key` machine key) and by the signed-token webhook guard. The console sends `Authorization`, which the API's CORS settings allow. Cloud Run supplies `PORT`.

Load the operational catalogs (`cold_storage_hubs`, `relay_candidates`) and your shipments into Firestore as described in [RESOURCE_CATALOG.md](RESOURCE_CATALOG.md) and [OPERATIONAL_DATA.md](OPERATIONAL_DATA.md). Demo seeding is refused in production.

## 5. Scheduled monitoring

With `--min-instances=0`, Cloud Run throttles CPU between requests, so the in-process interval is unreliable. Keep it at `0` and let Cloud Scheduler call the scan endpoint:

```bash
gcloud scheduler jobs create http fleetpulse-monitoring-scan --location="$REGION" \
  --schedule="*/15 * * * *" --http-method=POST --uri="$API_URL/api/monitoring/scan" \
  --headers="x-api-key=<DISPATCHER_API_KEY>,Content-Type=application/json" --message-body='{}' \
  --attempt-deadline=300s
```

The key is stored in the job definition. Anyone with `cloudscheduler.jobs.get` on the project can read it, so restrict that role. Every scan calls OpenWeatherMap and ORS for each monitored shipment, and calls Gemini when risk is material. Size the schedule to your free-tier quotas.

## 6. Console

The web image proxies `/api` to the Compose host `api`, which does not exist on Cloud Run. Instead, serve the static build from Firebase Hosting and point it at the API URL:

```bash
VITE_API_BASE_URL="$API_URL" npm run build -w apps/web
npm install -g firebase-tools && firebase login
firebase init hosting      # public directory: apps/web/dist, single-page app: yes
firebase deploy --only hosting
```

Add the Hosting URL to the API's `CORS_ORIGINS`, then redeploy the API (`gcloud run services update fleetpulse-api --update-env-vars=...`). Dispatchers paste the API key into the console at runtime. Never bake it into the build.

## 7. Email replies

Point a SendGrid Inbound Parse subdomain at `$API_URL/api/webhooks/inbound-response` (SETUP section 9, "Receiving replies by email").

## 8. After deploying

- Confirm `GET /api/monitoring` reports `intervalMinutes: 0` and the autopilot state you intended.
- Run one plan on a test shipment whose stakeholder and driver addresses are your own inboxes before adding real ones.
- Outstanding before production use: calibrating the risk heuristic on historical routes, load and concurrency testing against Firestore and Calendar, and a real telematics feed for `POST /api/shipments/:id/telemetry`.
