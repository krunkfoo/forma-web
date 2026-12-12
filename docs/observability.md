# MakeTurn observability (OBS1)

## App contract

`POST /api/mt/telemetry` accepts JSON without authentication. If a valid MakeTurn bearer session or `mt_session` cookie is present, the install is associated with that user and an active company. Body:

```json
{"install_id":"<uuid>","app_build":"66","ios":"26.1","device":"iPhone17,1","sent_at":"<ISO8601>","events":[{"id":"<uuid>","t":"<ISO8601>","type":"scan_started","scan_id":"<uuid or null>","props":{}}]}
```

Maximum 100 events and 64 KB per request; overage is 413. Accepted batches return 202. Event IDs are globally idempotent. The per-install limit is 600 new events per hour (429 when exceeded). An invalid batch or any forbidden field is rejected in full with 400. App collection can be disabled server-side without breaking the app; disabled valid requests return 202 and are discarded.

Allowed event types and property keys are defined in `routes/mtTelemetry.js`: `app_open`; `scan_started`; `scan_finished` (`walls`, `doors`, `windows`, `objects`, `floors`, `rooms`, `seconds`, `area_sqft`); `scan_stalled` (`seconds_without_new_wall`, `walls`, `tracking`, `thermal`); `tracking_limited` (`seconds`, `reason`); `area_prompt` (`kind`: `suggest` or `urgent`, `dismissed`); `floor_changed` (`from`, `to`); `capture_error` (`code`); `save_failed` (`where`); `memory_warning`; `thermal_serious`; `recovery_used` (`kind`); `share_sent` (`kind`); `credits_event`; `crash` (`signature`); `user_feedback` (`text`, at most 500 characters). Properties are flat and string, finite number or boolean only. Do not put customer content in code, reason, signature, kind or similar fields.

`GET /api/mt/telemetry/config` returns `{ "enabled": true, "min_app_build": "66", "messages": [] }`. `TELEMETRY_ENABLED=false` disables ingest. `TELEMETRY_MIN_APP_BUILD` and `TELEMETRY_MESSAGES` (JSON array of up to five short strings) change the config response without an app release.

## Privacy

Telemetry is diagnostic metadata only. Do not send scan geometry, photos, video, GPS or precise location, addresses, room names, or other typed free text, except the explicit optional `user_feedback.text`. The server rejects unknown keys, including `lat`, `lon`, `longitude`, and `address`, anywhere the contract permits keys. No analytics SDK is used. Signed-out installs have only a random install UUID; a signed-in session links the same install to the account. The admin page has no scan media or geometry. OBS2 must provide an in-app switch to turn collection off; the app remains fully usable when it is off.

## Alerts

Edit thresholds only in `lib/telemetryRules.js`: tracking limited for more than 30 seconds; any `scan_stalled`, `capture_error`, or `save_failed`; three distinct problem scans per install in a day; more than 12 distinct problem scans across installs in an hour; and any `crash`. Alerts have unique keys per scan, install/day, hour, or crash event. One email per install per hour is sent through the existing Resend wrapper when `ADMIN_ALERT_EMAIL` is set. Additional alerts remain in the admin page with `grouped` delivery state. The daily digest sends the previous UTC day's alert counts once, on the next server start or daily tick. Delivery failure is recorded on the alert row and shown on `/admin/alerts`.

## Admin and operations

`/admin` uses the existing MakeTurn session and requires the session email in `ADMIN_EMAILS`, a comma-separated allowlist. All other requests get 404. It shows overview, users and installs, user detail, alerts and problems. Alert status and notes can be changed there. Every user-detail view and alert update is recorded in `telemetry_admin_audit`. The page is read-only with respect to user data. `ADMIN_EMAILS` and `ADMIN_ALERT_EMAIL` are set by Raj; do not put values in source.

Apply `db/migrations/017_telemetry.sql` before server traffic (the existing migration runner also applies it at boot). `lib/telemetryPurge.js` deletes event rows older than 180 days, using `received_at`. It runs at boot and daily. To run a manual cleanup, call the exported function in that file in the server environment. Install records, alert rows and audit rows are retained to support account identification and operational history; account deletion cascades or detaches references according to migration 017. Review their retention separately before production rollout.

To add an event type, add its property allowlist in `routes/mtTelemetry.js`, document it here and on the privacy page if collection changes, add validation and alert tests, and coordinate the exact contract change with OBS2 before app integration.
