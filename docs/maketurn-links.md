# MakeTurn share links

Contractors price a job on a web page (`/b/<token>`). Owners approve a turnover on a web page (`/a/<token>`). The iOS app creates the link, shares the URL, and later reads the responses.

## Env vars

| Var | Purpose |
| --- | --- |
| `MAKETURN_APP_KEY` | Required. The API returns 503 while it is unset. |
| `PUBLIC_BASE_URL` | Base of returned URLs. Default `https://maketurn.ai`. |
| `RESEND_API_KEY`, `NOTIFY_EMAIL` | Optional. Both set: pilot sign-ups are emailed to `NOTIFY_EMAIL`. |
| `MT_REVIEW_EMAIL`, `MT_REVIEW_CODE` | Optional. Both set: the App Review account (see the end of this file). Unset: off. |

## API

Every call sends `X-App-Key: <MAKETURN_APP_KEY>`. A missing or wrong key returns 401.

### `POST /api/links`

```json
{ "kind": "bid" | "approval", "title": "Maple St 4B painting", "payload": { } }
```

Returns `201 {"id": "<uuid>", "url": "https://maketurn.ai/b/<token>", "secret": "<secret>"}`. `url` uses `/a/` for approvals. Keep `id` and `secret`; the secret is shown once and is needed to read or revoke the link. The link expires after 45 days. The payload may be at most 1.5 MB (413 above that). Invalid input returns 400.

### `GET /api/links/:id` (header `X-Link-Secret`)

Returns `{"kind", "status": "active" | "expired" | "revoked", "responses": [...]}`.

- Bid responses (latest per email only, newest first): `{bidder_name, company, email, phone, line_prices: {"P1": 450}, total, notes, submitted_at}`. `total` is computed by the server from the line prices. Also `revision_id` (the scope revision priced, or null), `excluded` (refs the bidder does not cover), `line_notes` (`{"P1": "note"}`) and `exclusions` (the bidder's overall exclusions). `line_prices` and `total` leave out excluded lines.
- Approval responses (all, newest first): `{name, decision: "approved" | "changes", comment, submitted_at}`.

### `DELETE /api/links/:id` (header `X-Link-Secret`)

Revokes the link. Returns `{"status": "revoked"}`. The page then shows a polite "no longer active" message.

An unknown id or a wrong secret returns 404 for both calls (the two cases look the same).

## Payloads

### Bid

```json
{
  "property": "Maple Court",
  "unit": "4B",
  "trade": "painting",
  "lines": [
    { "ref": "P1", "room": "Living room", "work": "Repaint walls, 2 coats", "quantity": "about 320 sq ft", "spec": "Eggshell, white" }
  ],
  "notes": ["Access by lockbox"],
  "checks": ["Confirm ceiling height", "Check for water stains in the bathroom"],
  "due_date": "2026-12-15"
}
```

- Optional `scope` (revision, revisionId, inclusions, exclusions, lines with prep, coats, material, confidence, note) follows the scope contract. When present, its `lines` are shown and priced, and a submission must carry the same `revisionId` or it gets 409 "This scope was updated. Please refresh."
- `trade`: `"painting"` or `"flooring"`.
- `lines` is required. Each `ref` is a non-empty string, unique within the link. Responses key prices by `ref`.
- `notes` and `checks` are arrays of strings. `checks` is shown as "Contractor to check". `due_date` is optional free text, shown as is.

### Approval

```json
{
  "property": "Maple Court",
  "unit": "4B",
  "rooms": [ { "name": "Living room", "decision": "Repaint", "finish": "Eggshell, Swiss Coffee" } ],
  "bids": [ { "trade": "painting", "bidder": "Acme Painting", "total": 1850 } ],
  "total": 3200,
  "completion_date": "2026-12-20",
  "images": [ { "caption": "Living room, before", "data_url": "data:image/jpeg;base64,..." } ]
}
```

- `images`: at most 6. `data_url` must be `data:image/jpeg;base64,...` and at most 300 KB (307,200 characters) as sent. The whole payload must still fit in 1.5 MB, so keep images near 200 KB each when sending six.
- `total` and `bids[].total` are numbers (dollars).

All text is escaped when shown. Pages are served with `Cache-Control: no-store`.

## App Review account and account deletion

Apple's reviewers cannot read an emailed sign-in code, and they check that an account can be deleted (Guideline 5.1.1(v)). Set both env vars on the server:

- `MT_REVIEW_EMAIL`: the review email, for example `review@maketurn.ai` (compared in lower case).
- `MT_REVIEW_CODE`: exactly 6 digits.

When both are set, `POST /api/mt/auth/start` for that email sends no email, and `POST /api/mt/auth/verify` accepts `MT_REVIEW_CODE` for it. Everything else is the normal sign-in: the code works once, expires after 15 minutes and locks after 5 wrong tries (then the reviewer taps "send code" again). Any other email is unaffected. If either var is missing, or the code is not 6 digits, the account is off and the email gets a normal code. Put the email and code in the App Store Connect review notes. Anyone who knows the pair can sign in as that account, so use a mailbox you do not otherwise use, and unset both vars after approval.

`DELETE /api/mt/me` (bearer token or `mt_session` cookie, no body) deletes the signed-in user and answers `204`. The review account is deleted like any other; the next sign-in with the same email and code creates it again with no companies. See `docs/app-store-readiness.md` section 1 for what is removed and kept.
