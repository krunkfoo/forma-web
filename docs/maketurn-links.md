# MakeTurn share links

Contractors price a job on a web page (`/b/<token>`). Owners approve a turnover on a web page (`/a/<token>`). The iOS app creates the link, shares the URL, and later reads the responses.

## Env vars

| Var | Purpose |
| --- | --- |
| `MAKETURN_APP_KEY` | Required. The API returns 503 while it is unset. |
| `PUBLIC_BASE_URL` | Base of returned URLs. Default `https://maketurn.ai`. |
| `RESEND_API_KEY`, `NOTIFY_EMAIL` | Optional. Both set: pilot sign-ups are emailed to `NOTIFY_EMAIL`. |
| `MT_REVIEW_EMAIL`, `MT_REVIEW_CODE` | Optional. Both set: the App Review account (see the end of this file). Unset: off. |
| `SHOP_CATALOG_ENABLED` | Set to `1` only for demo/testing to enable the Shop product catalog. Default off until Shopify approves MakeTurn as an agent. |
| `PROPERTY_CONTEXT_ENABLED` | Set to `1` to enable public property context lookup. Default off. |
| `OVERTURE_BUILDINGS_ENDPOINT` | Optional URL for a service over an Overture buildings GeoParquet extract. Building footprints stay disabled until configured. |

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

### `GET /api/mt/products`

Sends `X-App-Key: <MAKETURN_APP_KEY>`, like the share-link API. Required query parameter: `category`. Optional parameters: `style`, `maxWidth`, `maxDepth` (inches), and `budget` (store currency units). Category and style keys are defined in `data/product-queries.json`; unsupported keys or invalid numeric limits return `400 {"error":"invalid_query"}`. When `SHOP_CATALOG_ENABLED` is not `1`, the route returns `503 {"error":"catalog_off"}` after app-key authentication.

Example: `/api/mt/products?category=sofa&style=scandinavian&maxWidth=90&maxDepth=40&budget=1500`. The response is `{ "products": [...], "fetchedAt": "<ISO timestamp>", "note": "Prices and stock from the store, checked <time>." }`. Each product has a clean store URL, price, currency, image, and shop name. The route checks public product JSON for dimensions on at most ten results, excludes known oversize items, and marks unknown sizes with `sizeStatus: "check size"`. Products with known dimensions sort first, then by price. Search results are cached for 15 minutes and dimensions for 24 hours; the timestamp reflects the API check, and buyers should confirm current price, stock, and size with the store.

### `GET /api/mt/property-context?lat=&lon=`

Sends `X-App-Key: <MAKETURN_APP_KEY>`. Only numeric latitude and longitude are accepted (`400 {"error":"invalid_coordinates"}`); no address or user ID is sent to providers. With `PROPERTY_CONTEXT_ENABLED` unset or not `1`, returns `503 {"error":"property_context_off"}` after app-key authentication. Coordinates must be within ±90 and ±180 degrees.

Returns `{ "layers": [{ "id", "label", "value", "units"?, "source", "sourceUrl", "license", "fetchedAt", "confidence", "note"? }], "errors": [{ "id", "message" }] }`. Each provider has a 10 second request deadline. Provider failures appear as plain errors and do not fail the entire route. Successful and partial results are cached in process for 30 days under latitude and longitude rounded to five decimal places; no user ID is part of the key. The cache resets when the server restarts. Responses are `no-store` to clients.

Layer metadata and source URLs live in `data/property-context-providers.json`. Provider adapters live separately under `lib/propertyContext/`. These are public context layers only: they are never site measurements or price inputs. Check source maps and field conditions before using any context for a decision.

- `usgs_elevation`: [USGS Elevation Point Query Service](https://epqs.nationalmap.gov/v1/json), public domain. Point elevation in feet, plus approximate maximum fall and average adjacent grade from a 5 × 5 grid over ±40 m (~20 m spacing). This coarse grid is not a lot survey.
- `usgs_lidar_coverage`: [The National Map Access API](https://tnmaccess.nationalmap.gov/api/v1/products), public domain. Queries a ±100 m bounding box for Lidar Point Cloud and Digital Elevation Model 1 meter products; reports the newest project title/year and whether a 1 m DEM appears in the returned products.
- `fema_flood_zone`: [FEMA NFHL ArcGIS REST flood hazard zones](https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28), public domain. Returns flood zone and Special Flood Hazard Area flag when available.
- `cal_fire_fhsz`: [CAL FIRE FHSZ ArcGIS layer](https://services.gis.ca.gov/arcgis/rest/services/Environment/Fire_Hazard_Severity_Zones/MapServer/0), public domain. Queried only in an approximate California bounds gate; emitted only where the state layer returns a zone. State data: check the official map.
- `usda_soils`: [USDA NRCS Soil Data Access](https://sdmdataaccess.sc.egov.usda.gov/Tabular/post.rest), public domain. Returns dominant map unit name, drainage class and hydrologic group at the point; useful as landscaping and drainage context.
- `building_footprints`: [Overture Maps buildings](https://docs.overturemaps.org/guides/buildings/), CDLA-Permissive-2.0 (attribution). Overture publishes GeoParquet on public cloud. This adapter expects `OVERTURE_BUILDINGS_ENDPOINT` to serve a GeoJSON FeatureCollection for `lat`, `lon`, and `radiusMeters=100` from a configured cloud query or local extract. It stays disabled until an endpoint is set. Stored output contains only the count and Overture attribution; do not use OpenStreetMap-derived share-alike data in stored outputs.

Fixture responses in `test/fixtures/property-context.json` are **shape from docs, verify live**. Before enabling the flag in production, validate source endpoints, layer IDs, field names, dataset filtering and attribution against live provider responses.

### `GET /api/mt/parcel?lat=&lon=`

Uses the same `X-App-Key`, coordinate validation, and `PROPERTY_CONTEXT_ENABLED=1` gate as property context. Returns `{parcel, facts, roofImage}` for a matched county parcel, or `{ "available": false, "message": "Parcel lines aren't available for this county yet." }`. A provider failure also fails closed with that unavailable shape. The response carries `Cache-Control: no-store`.

`parcel` contains the APN, WGS84 exterior ring, geodesic `areaAcres`, optional county `recordedAcres`, source, source URL, fetch time, and `"County record, not a survey"`. Facts are ordered property type, zoning, land use, year built, jurisdiction, fire agency, and units where available. Every fact includes its source and confidence. Missing facts are omitted, never inferred.

County sources and URLs are configurable in `data/parcel-providers.json`; parsers live in `lib/parcel/`. Sonoma uses [One Stop Parcels](https://socogis.sonomacounty.ca.gov/map/rest/services/OneStopMapPublic/One_Stop_Parcels/FeatureServer/0) for the polygon and facts, plus [ParcelsPublic](https://socogis.sonomacounty.ca.gov/map/rest/services/CRAPublic/ParcelsPublic/FeatureServer/0) for recorded `LandSizeAcres` when available. San Francisco uses [DataSF active parcels](https://data.sf.gov/Geographic-Locations-and-Boundaries/Parcels-Active-and-Retired/acdm-wktn), [zoning districts](https://data.sf.gov/Geographic-Locations-and-Boundaries/Zoning-Map-Zoning-Districts/3i4a-hu95), and the [assessor tax roll](https://data.sf.gov/Housing-and-Buildings/Assessor-Historical-Secured-Property-Tax-Rolls/wv5m-vpq2). The SF zoning dataset ID was checked against the DataSF listing; validate spatial queries against live rows before production rollout. The assessor roll is historical and annual. Other counties are unavailable until a provider is added.

The optional `roofImage` is a 1024 px PNG from [USGS The National Map USDA NAIP ImageServer](https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer). It covers the parcel bounding box plus roughly 15 m on each side. The server caches the PNG in memory for 90 days by county and APN; a restart clears it. Fetch its `url` with the same app-key header through `GET /api/mt/parcel/roof/:key`. The image's acquisition year comes from ImageServer identify metadata when available; otherwise it is labeled “year unknown.” Aerial imagery is for display only and is not used for measurements. No Google imagery is used.

Upstream queries use coordinates for spatial lookups and APN for the assessor join. ArcGIS `outFields` and Socrata `$select` explicitly exclude owner names and mailing addresses. Responses and caches contain only the selected parcel attributes, facts, and image bytes; owner details are never requested or stored. The Sonoma fixture includes the verified Dec 6 APN `028-340-030` facts and the parcel ring from `LandscapeAR/tools/usgs/plum-ranch-parcel.geojson`.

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

### `GET /api/mt/site-package?lat=&lon=` or `?apn=&county=`

The in-app 3D context package uses the same `X-App-Key` and `PROPERTY_CONTEXT_ENABLED=1` gate as `/api/mt/parcel`. `county` is `sonoma` or `sanFrancisco`; APN requests use the county's public parcel record. Responses are `Cache-Control: no-store`. Successful packages and their binary assets are cached in process for 30 days by county/APN; restarting Render clears the cache. A package error returns 502, an unavailable county parcel returns `available:false`, and invalid input returns 400.

The JSON package contains a WGS84 southwest `origin` and an approximate local east/north metric frame. `parcel.ring` and `buildings[].ring` are `[east,north]` metres from that origin. `bbox` is the parcel bounds plus 30 m on each side. The `terrain` header gives `width`, `height` (each ≤256), `encoding: Float32LE`, `units: metres`, `originMeters`, `spacingMeters`, and `rowOrder: north to south`. Fetch `terrain.url` with the app key to get the row-major little-endian Float32 array. It requests a USGS 3DEP 1 m DEM TIFF first, then 1/3 arc-second on failure; `resolution` names the tier used. `resolutionVerified` is false unless an operator configures and validates the corresponding mosaic rule. A successful export by itself **does not prove source resolution**: the 3DEP ImageServer may mosaic several source resolutions. Do not present 1 m as verified to users until the rule is checked against live catalog metadata. Raster values are elevation in metres, with no-data values to be treated as missing. `USGS_3DEP_IMAGE_URL` overrides the default [3DEP ImageServer](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer); `USGS_3DEP_1M_MOSAIC_RULE` and `USGS_3DEP_THIRD_ARC_MOSAIC_RULE` accept ArcGIS mosaic-rule JSON for verified source selection. The server handles simple Float32 TIFF strips, including uncompressed, LZW, and Deflate; unsupported TIFF variants return 502 rather than silently changing elevation.

`texture.url` is a 1024 px JPEG from the PI4 NAIP ImageServer over that same 30 m bbox. It is optional and **display only**. `buildings` is optional and carries Overture footprint rings and Overture heights when present. Missing heights remain `heightMeters:null`; `displayHeightMeters:3.2` and `heightEstimated:true` identify the one-storey rendering estimate. The package does not infer roof height from terrain alone. If `USGS_3DEP_DSM_IMAGE_URL` points to a lidar first-return DSM ImageServer, the server requests a matching TIFF and uses the DSM-minus-DEM value at each footprint center when it is a plausible 1–100 m; otherwise the estimate remains. Verify DSM coverage, vertical datum, source year, and first-return semantics before relying on this height. Every component includes source, year (null when the provider does not give one), and license; the package says “Context only, not a survey” and the parcel says “County record, not a survey.” Overture requires attribution **© Overture Maps Foundation**, CDLA-Permissive-2.0.

For Overture, set `OVERTURE_BUILDINGS_FILE` to a precomputed GeoJSON FeatureCollection on Render, or set `OVERTURE_BUILDINGS_ENDPOINT` to a service that accepts a `bbox=west,south,east,north` query and returns that shape. The file path takes precedence. Set `OVERTURE_BUILDINGS_YEAR` to the release year when known. To precompute outside Render, install Python `duckdb`, set `OVERTURE_PARQUET_URI` to an Overture public buildings GeoParquet release path on S3 or Azure, then run `python tools/precompute-overture-buildings.py --bbox west,south,east,north --out buildings.geojson`. The script uses DuckDB's spatial extension and a GeoParquet bbox filter. Review the current Overture release URI and columns before running; Render does not need DuckDB or remote Parquet access. Keep the extract limited to the service area. With neither buildings provider configured, `buildingsSource.available:false` and `buildings:[]` explicitly show the missing layer.

The tests use a synthetic TIFF and mocked county, 3DEP, and NAIP fetches. The Plum Ranch parcel ring is from `LandscapeAR/tools/usgs/plum-ranch-parcel.geojson` (APN `028-340-030`); its 1989 house position is not established by the parcel record. **Fixtures are shape from docs, verify live.** Before enabling the flag in production, check the 3DEP TIFF encoding and mosaic rules, NAIP JPEG response, county APN queries, Overture release schema and attribution against live providers.
