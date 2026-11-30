# Home Dashboard — Architecture

Version: 0.2 · Date: 2026-11-27 · Status: Initial local implementation; live integrations pending

## 1. Scope and architectural decisions

Home Dashboard is a self-hosted single-owner dashboard with zero external npm runtime dependencies. The required behavior is defined in [product-requirements.md](product-requirements.md); presentation follows [design-system.md](design-system.md). [README.md](README.md) and [mac-setup.md](mac-setup.md) describe startup, configuration, and recovery commands.

### Implementation decision — self-contained runtime

The implementation uses the Node.js 24 runtime, built-in `node:sqlite`, built-in `node:crypto` (scrypt + WebAuthn CBOR/COSE verification), and browser ES modules, with no external npm dependency installation or frontend build step. Passwords use built-in asynchronous scrypt with N=32768, r=8, p=3 and a random per-password salt, matching an OWASP-listed configuration [S8].

The browser-openable `preview.html` is generated from the same frontend sources. It is an explicitly labeled, isolated in-memory preview; it never reads private API data. `/preview` exists only in loopback development mode. Production disables that route. This exception exposes no real catalog or camera media.

Verification: automated domain and in-process tests cover provider metadata, persistence, authorization, WebAuthn passkeys, checks, player teardown, and private camera setup. Installer tests also reject missing/duplicate checksums, corrupted archives, failed downloads, and oversized responses.

| Decision | Current choice / direction | Reason / boundary |
| --- | --- | --- |
| Hosting | Local host (macOS or Linux); loopback first | HTTPS/LAN access requires explicit reverse-proxy configuration. |
| Frontend | Browser JavaScript ES modules | Responsive UI with no package download or compilation requirement. |
| Backend | Node.js built-in HTTP server | One same-origin API, authentication boundary, checker, and bounded media proxy. |
| Validation | Explicit allowlisted input validators | Validate API requests, imports, and configuration at boundaries. |
| Database | Built-in `node:sqlite` | One local SQLite database with ordered schema migrations. |
| Styling | Local CSS with semantic tokens | Directly implements the design contract with a small dependency footprint. |
| Deployment | Local Node process and macOS Terminal launcher; Caddy template for later HTTPS | No background login service or automatic startup installed by default. |
| Camera gateway | Native MediaMTX 1.21.4 or optional container | Installer verifies official release SHA-256; gateway remains private and authenticated. |
| Camera transport | Authenticated same-origin HLS first | Avoid extra browser-to-gateway media ports; accept several seconds of latency. |
| Jellyfin | Launcher first; separate login | Do not recreate the client or introduce an API secret just for a shortcut. |
| Remote access | Private VPN / Tailscale / WireGuard preferred | Do not expose camera or dashboard ports directly to the public internet. |

The implementation targets Node.js 24.14+ (`package.json` `engines.node`). There are no required external npm dependencies. A locally vendored `hls.js` distribution can be installed via `npm run hls:install` (SHA-512 verified) for browsers without native HLS support.

## 2. Runtime topology

```mermaid
flowchart TD
    B["Authenticated browser"] -->|"HTTPS"| P["Caddy"]
    P --> A["Dashboard app and API"]
    A --> D[("SQLite")]
    A -->|"Bounded health checks"| S["Configured services"]
    A -->|"Authenticated HLS proxy"| G["MediaMTX"]
    G -->|"Read-only RTSP"| C["Cameras or recorder"]
```

The browser separately opens Jellyfin and other applications using their configured launcher URLs. Those applications retain their own authentication and permissions. The diagram's authentication label describes behavior after login; the login page and process liveness endpoint are the only intended public entry points.

Caddy serves the dashboard origin and forwards requests to the app. The app serves the built frontend, API, and authorized HLS routes. No browser connects directly to the gateway's management or HLS listener. The gateway must reach the camera network; its HLS listener is reachable only by the app.

## 3. Component responsibilities

### Frontend

Render pages, manage forms and local interactions, and request sanitized data through `/api/v1`. Use one API client and explicit validated contracts. Poll cached service status every 30 seconds while visible; avoid per-card upstream requests. Display retained results as stale when disconnected.

The dedicated video module uses native HLS when supported and looks for a locally vendored `hls.js` distribution (`public/vendor/hls.min.js`) for other compatible browsers. Its absence produces a clear local setup error rather than a CDN request. No raw camera source URL or upstream authentication material enters browser code. Keep ephemeral UI state in memory; persist catalog/preferences through the API. Do not store authentication tokens in localStorage.

### Backend

Own login/session validation, WebAuthn passkey registration/assertion verification, persisted configuration, import/export, scheduled checks, normalized errors, and media authorization. Use separate modules for auth, webauthn, catalog, checks, cameras/media, preferences, and persistence inside a single process. Do not build a general plugin runtime or remote job runner.

Serve only known media resources for a known camera. The media handler is a streaming proxy with bounded buffering, cancellation when the browser disconnects, and media-appropriate timeouts. It is not a general-purpose URL fetch endpoint.

### Camera gateway

MediaMTX pulls explicitly configured read-only camera/recorder streams, preferably on demand. Its source configuration is a protected server-side file. Disable unused listeners, publishing, recording, management API, command hooks, and wildcard stream paths. Limit gateway outbound traffic to known camera destinations. No arbitrary source creation through the browser.

The Wansview RTSP setup generates an explicit loopback HLS listener and a random-password internal read account restricted to the configured aliases. The Node proxy sends that account's Basic authentication only to the fixed gateway; `/api/v1/meta`, browser media, and catalog exports never expose it. Optional gateway username/password fields are validated as a pair. Legacy isolated gateways without credentials remain compatible; the generated configuration always enables gateway authentication.

Gateway selection and transport remain subject to camera codec compatibility. MediaMTX documents HLS and WebRTC browser playback [S1]. HLS is a product tradeoff here: easier same-origin access control and routing in exchange for latency. WebRTC can be evaluated later, with explicit media-port policy, authenticated signaling, session revocation, and connectivity tests.

## 4. Current project organization

| Path | Responsibility |
| --- | --- |
| `public/` | Pages, UI templates, CSS tokens, security/passkey flows, API client, icons, and camera player. |
| `server/` | HTTP app, auth, WebAuthn verifier, validation, storage, checks, media proxy, owner and backup commands. |
| `scripts/` | Syntax checking, HLS/MediaMTX installers, local launcher, and standalone preview generation. |
| `tests/` | Domain, persistence, simulated transport, player lifecycle, and in-process HTTP tests. |
| `deploy/` | Caddy and secret-free gateway/configuration templates. |
| `preview.html` | Generated, self-contained design preview; no private data. |
| `data/` | Local development database; ignored by version control. |
| `secrets/` | Local protected configuration; ignored by version control. |

The four planning documents and operational README remain at the project root. The schema is defined in `server/store.mjs` and recorded in `schema_migrations`; introduce ordered migrations before any incompatible schema change.

## 5. Data model

The table below describes conceptual fields. Current service/camera/status/preference records use schema-validated JSON bodies in SQLite; users and sessions use dedicated columns. IDs and foreign keys are relational. No claim is made that every conceptual field below is an individual SQL column.

| Entity | Main fields | Notes |
| --- | --- | --- |
| `users` | id, username, password_hash | One owner initially; no public registration. |
| `sessions` | token_hash, session_id, user_id, csrf, label, auth_method, created_at, last_seen_at, expires_at | Store only a SHA-256 hash of an opaque random session token; `session_id` allows safe per-device revocation. |
| `passkeys` | id, user_id, credential_id, public_key_spki, algorithm, sign_count, transports, name, backed_up, created_at, last_used_at | WebAuthn Level 2/3 credentials (`ES256`, `EdDSA`, `RS256`); public keys and raw credential IDs are never returned by APIs. |
| `auth_events` | id, event, detail, ip, created_at | Bounded security audit log (retained up to 200 entries); never records passwords, tokens, or secrets. |
| `services` | id, name, description, launch_url, category, icon_key, tags_json, favorite, sort_order, check_enabled, check_target_id, check_path, expected_codes_json, created_at, updated_at | No passwords or URL userinfo. A check target references protected deployment policy. |
| `service_status` | service_id, state, last_checked_at, last_success_at, latency_ms, consecutive_failures, reason_code | Latest result only; not an unbounded time series. |
| `cameras` | id, name, location, provider, model, stream_alias, enabled, sort_order | Provider is generic, wansview, or wyze; alias maps to a configured gateway path. No source credentials here. |
| `preferences` | user_id, settings_json, updated_at | Display preferences only; service favorites and ordering live on service rows. |
| `schema_migrations` | version, applied_at | Schema version 2 adds `passkeys`, `auth_events`, and session device metadata. |

Enable foreign keys, WAL mode, a busy timeout, and transactional writes. Run one application writer instance against a local disk volume, not a shared network filesystem. Validate length/size limits and uniqueness in schemas and database constraints.

Server configuration separately contains the canonical dashboard origin, allowed check destinations, gateway address, camera source mapping, and any future Jellyfin adapter secret. These values are excluded from catalog export and version control. File access is restricted to the operating account/container that needs it. A protected camera source file may contain plaintext credentials; file permissions, restricted mounts, and encrypted backups are necessary rather than assuming the file is encrypted.

## 6. API contract

The implemented application API uses `/api/v1`. Require the owner session for all routes except auth status, one-time initial setup, login, passkey login ceremonies, and the deliberately minimal liveness endpoint. CSRF protection applies to authenticated mutations. `/api/v1/meta` additionally returns safe available alias/target identifiers and player-library availability; it returns no source credentials.

| Method and route | Responsibility |
| --- | --- |
| `GET /api/v1/auth/status` | Return safe initialization, passkey-availability, and lockout state without user enumeration. |
| `POST /api/v1/auth/setup` | Verify one-time Terminal setup code, create initial owner, and permanently lock (`409`) afterward. |
| `POST /api/v1/auth/login` | Verify owner password with progressive brute-force cooldowns, issue session cookie. |
| `POST /api/v1/auth/passkeys/login/options` | Issue single-use WebAuthn assertion challenge for registered passkeys. |
| `POST /api/v1/auth/passkeys/login/verify` | Verify WebAuthn assertion (`rpIdHash`, `UP`+`UV`, signature, `signCount` clone check) and issue session. |
| `POST /api/v1/auth/logout` | Revoke session and clear cookie. |
| `GET /api/v1/auth/me` | Return minimal current-user information and CSRF token. |
| `GET /api/v1/auth/security` | Return sanitized passkey list, active device sessions, and recent security audit events. |
| `POST /api/v1/auth/password` | Re-verify current password, update scrypt hash, rotate current session, and revoke other sessions. |
| `POST /api/v1/auth/passkeys/register/options` | Verify step-up password (or fresh initial setup) and issue single-use WebAuthn registration challenge. |
| `POST /api/v1/auth/passkeys/register/verify` | Decode CBOR attestation, validate COSE key, and persist passkey. |
| `DELETE /api/v1/auth/passkeys/:id` | Remove a registered passkey. |
| `DELETE /api/v1/auth/sessions/:id` | Revoke a specific remote session. |
| `POST /api/v1/auth/sessions/revoke-others` | Revoke all sessions except the caller's current session. |
| `GET /api/v1/services` | Return sanitized catalog and cached status. |
| `POST /api/v1/services` | Validate and create a service. |
| `PATCH /api/v1/services/:id` | Update catalog metadata, favorite/order, or allowed check configuration. |
| `DELETE /api/v1/services/:id` | Remove the dashboard entry only. |
| `POST /api/v1/services/:id/check` | Schedule a rate-limited check of the saved approved destination. |
| `GET /api/v1/status` | Return cached aggregate status and result timestamps. |
| `GET /api/v1/cameras` | Return camera display metadata and safe playback routes. |
| `POST /api/v1/cameras` | Create metadata referencing an already configured stream alias. |
| `PATCH /api/v1/cameras/:id` | Update display metadata, enabled state, or approved alias. |
| `DELETE /api/v1/cameras/:id` | Remove dashboard metadata; do not modify the camera/recorder. |
| `GET /api/v1/cameras/wansview/status` | Return sanitized configuration and optional LAN reachability status for Wansview RTSP slots. |
| `POST /api/v1/cameras/wansview/connect` | Validate and persist mode-0600 Wansview RTSP streams and display records without exposing credentials. |
| `GET /api/v1/cameras/:id/hls/*` | Authorize and proxy only that camera's approved HLS resources. |
| `GET /api/v1/preferences` | Return display preferences. |
| `PATCH /api/v1/preferences` | Validate and persist display preferences. |
| `GET /api/v1/config/export` | Download a secret-free versioned catalog/display export. |
| `POST /api/v1/config/import/validate` | Validate an upload and return a summary without writing. |
| `POST /api/v1/config/import` | Revalidate and atomically replace catalog/display configuration after explicit submission. |
| `GET /healthz` | Return minimal process liveness only; no upstream addresses or check results. |

Use stable resource IDs and UTC ISO-8601 timestamps; display local time according to the user's device. Reject unknown fields on administrative inputs. Use appropriate HTTP statuses: 400 validation, 401 missing/expired session, 403 failed authorization/CSRF, 404 unknown resource, 409 conflict, 429 rate limit, 502/504 upstream media failure.

Normalize application errors as `{ "error": { "code": "VALIDATION_ERROR", "message": "Enter a valid application address.", "requestId": "opaque-id" } }`. Internal details go to redacted server logs. No endpoint accepts an arbitrary `url` parameter to proxy or check.

## 7. Service access and health checks

1. The owner saves an HTTP/HTTPS launcher URL without credentials. It is never automatically fetched for previews or icons.
2. Checks are off by default. Enabling a check requires a target from an operator-maintained allowlist: exact scheme, hostname/IP, port, and approved IP destination/range. The browser supplies only the selected target ID and a validated relative health path.
3. The backend checker uses a fixed HTTP method, a 5-second timeout, a 64KiB response cap, a 30-second schedule with jitter, and no more than five simultaneous checks. Discard bodies after the information needed for the check.
4. Redirect following is disabled; report unexpected 3xx responses as Degraded. Generic check paths cannot override host, scheme, authority, or port.
5. Resolve allowed hostnames and validate all candidate A/AAAA addresses; connect only to a validated address while preserving hostname/SNI verification. Reapply policy on retries. Do not permit cloud metadata, link-local, loopback, multicast, or unspecified destinations. A necessary loopback-hosted service requires a specific deployment-policy exception, not a broad bypass.
6. Allow approved private LAN addresses because those are the intended targets. Do not use a blanket block of every private IP as the SSRF defense. Conversely, being on a private network is not sufficient authorization.
7. Persist the latest normalized result. Apply the exact state/threshold rules in product-requirements.md section 8; stale results become Unknown after 90 seconds.

OWASP's SSRF guidance supports destination allowlisting, redirect controls, and connecting to validated DNS results [S4]. The exact policy above is this project's design. Manual checks are coalesced/rate-limited so repeated clicks cannot flood a home service.

## 8. Camera media flow and compatibility gate

Supported provider categories include generic RTSP/NVR streams, Wansview Cloud (local RTSP), and Wyze (via compatible local RTSP or self-hosted bridge). The dashboard persists provider/model display metadata and offers setup guidance, without signing in to vendor cloud APIs. Existing records without a provider retain generic behavior; version-1 imports remain compatible. Unknown imported aliases are disabled while preserving provider/model labels.

`npm run cameras:setup` (or the authenticated Wansview setup modal) accepts authenticated RTSP URLs with literal private LAN IPs. It rejects public/loopback/link-local/hostname destinations and duplicate sources, preserves existing apps, and writes private gateway/configuration files as mode `0600`. A transaction and file rollback handle save failures. No source URLs enter camera metadata or catalog exports.

Use native local streaming only when supported by the exact model and firmware. A community Wyze Bridge may supply a verified local feed for a compatible camera; introducing it requires separate configuration and cloud-dependency review. Do not assume that all Wyze cameras need legacy firmware or a bridge, or that every Wansview Cloud camera exposes RTSP. Gateway architecture and authorization do not change based on a display label.

Before relying on a camera source in production, verify reachability, read-only authentication, H.264 video profile, audio codec compatibility, stream resolution/bitrate, and concurrent-reader limits. Do not guess source paths or assume ONVIF/RTSP support from a camera model name. ONVIF discovery, if useful, is a separate opt-in setup task rather than a background network scan.

1. An operator configures an explicit stream alias and protected source in MediaMTX; prefer a lower-resolution substream for grid viewing.
2. Camera metadata references that alias. The API verifies that it is an approved configured alias.
3. On View camera, the browser requests the camera's same-origin HLS playlist with its dashboard session cookie.
4. The app authorizes every playlist, nested playlist, initialization file, part, and segment request. Map resource paths to the fixed gateway and camera alias; reject traversal, encoded separators, arbitrary authorities, and unknown query keys. Preserve only validated protocol parameters needed by the pinned HLS implementation.
5. Proxy or rewrite all playlist URI references, including URI attributes, so they remain inside the guarded camera route. Never emit upstream addresses, source URLs, or credentials. Cap playlist size; reject unexpected external references.
6. Stream bytes with backpressure and request cancellation. Do not record or persist camera media. Permit longer upstream read timeouts for HLS requests where needed; the 5-second health-check timeout does not apply to live media.
7. Use `Cache-Control: no-store` for camera media and sensitive APIs. Logout prevents subsequent media requests; clear player buffers on logout/navigation. Already delivered frames cannot be recalled.
8. Stop a stalled player after a bounded retry sequence and display a recoverable error. Destroy players when stopped/unmounted and after a tab is hidden for 30 seconds. Do not automatically resume every feed.

Start muted. No PTZ, talk-back, recording, arbitrary publishing, or gateway configuration UI. Prefer codec pass-through; a gateway is not a guarantee of codec conversion. If the actual source needs transcoding, document its CPU/GPU cost and agree the revised scope before introducing it. Test native HLS on Safari and the hls.js path on other target browsers.

## 9. Jellyfin integration

M1 requires only the real browser-accessible Jellyfin URL. Launch it in a new tab; keep Jellyfin's authentication intact. An optional generic check proves only reachability at the chosen endpoint, not playback readiness or server health.

A future read-only adapter may request selected server/library information through the backend after consulting the deployed server's API documentation [S2]. Never put an API key in the browser, a launch URL, or client storage. Do not assume an API key has fine-grained read-only scopes; account for the actual credential privileges and explicitly allow only needed read operations in the adapter.

Do not embed Jellyfin in an iframe by default. Third-party framing policy, cookies, and protocol differences can prevent embedding. If reverse proxying Jellyfin is separately requested, follow its official guidance for WebSockets, base paths, Known Proxies, and secret-bearing URL logs [S3]. Dashboard authentication is not Jellyfin single sign-on.

## 10. Authentication and trust boundaries

- Create/reset the owner through a local operator command (`npm run owner`) or the one-time local Terminal setup token; never ship a default credential or expose an unauthenticated first-user setup race.
- Hash passwords with the built-in asynchronous scrypt configuration recorded above. Rate-limit login, cap concurrent verification work, and return generic failures. Reassess parameters with runtime and security updates.
- Use opaque random session tokens with server-side revocation. Production cookie: `__Host-hd_session`, `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no Domain attribute. Proposed expiry: 12 hours idle, seven days absolute. Password resets revoke all sessions.
- Enforce an exact canonical Host/Origin policy. Protect authenticated writes with a CSRF token and Origin verification; protect login against cross-origin submissions too. No permissive CORS. Trust forwarded headers only from Caddy.
- Authorize sensitive routes on the server even if controls are hidden in the frontend. Disable caching of private responses. Serve a restrictive CSP with local scripts/styles, no objects, and no third-party frames by default.
- Keep secrets out of git, frontend environment variables, telemetry, screenshots, catalog exports, and logs. Redact cookies, authorization headers, query tokens, URL userinfo, and upstream error bodies. Record reason codes and resource IDs instead.
- Protect both the app's outbound HTTP client and the gateway's source configuration. A safe checker does not make an unrestricted camera gateway safe.
- The app runs without the Docker socket, host root access, privileged mode, or a general command-execution interface.

Local development may use a clearly documented loopback-only HTTP cookie configuration. It must fail closed when production settings are missing and must not silently become the LAN production configuration.

## 11. Deployment and networking

On macOS, `Setup-Cameras.command` runs the pinned native MediaMTX installer and private Wansview RTSP setup for a fresh installation. `Start-Dashboard.command` runs the local launcher, installing any missing runtime assets (`hls.js` or `MediaMTX` when camera configuration exists), printing a one-time setup token when no owner exists, and starting the Node dashboard alongside its local gateway. The launcher stops only children it started, handles interrupts/early failures, and suppresses gateway diagnostics that may contain source URLs. It installs no login/background service. See [mac-setup.md](mac-setup.md).

Caddy configuration is a template for later HTTPS/LAN access. A future Compose deployment can contain `caddy`, `dashboard`, and an optional `mediamtx` profile. Publish only Caddy's intended LAN-bound web listener(s); app/database/gateway management and media ports must not be published to the LAN or internet. Give the app/gateway the outbound routing needed for approved services/cameras.

Proposed local name: `dashboard.home.arpa`, subject to router/local DNS support. RFC 8375 reserves home.arpa for residential local naming [S6]; this does not create DNS records automatically. Set local DNS and a DHCP reservation explicitly. An IP-based local HTTPS certificate is an alternative if local DNS is unavailable.

Caddy may issue local certificates through its internal authority; each client must trust that authority [S5]. Preserve Caddy's certificate data securely. Do not claim local HTTPS is automatically trusted on every phone/computer. Resolve client trust before production use; do not disable browser certificate verification.

Keep SQLite and protected configuration persistent on the host machine. If containers are introduced, use persistent volumes, read-only secret configuration mounts, restart policies, log rotation, and pinned images. Router/firewall/VLAN changes, installing trust roots, and public exposure are separate operator-authorized operations.

## 12. Backup, import/export, and upgrades

- Catalog export: versioned JSON with services, camera display metadata, and preferences; no accounts, sessions, secrets, source URLs, or status cache. Validate referenced check targets/stream aliases on import; unresolved references become disabled and are shown in the preview.
- Full recovery backup: consistent SQLite backup plus separately encrypted/protected server configuration and necessary Caddy state. Use SQLite's backup API or stop the writer before copying; do not copy only a live WAL database file.
- Default operational target: daily backup to an owner-selected destination with seven daily copies, adjusted to available storage. No backup job is created by this planning task. Data-loss target is at most 24 hours only once that schedule actually exists.
- Do not persist sessions in a reusable recovery export. A full database restore must revoke sessions before the instance becomes reachable. Password reset remains available through the local operator workflow.
- Before a migration, retain a compatible backup. Run ordered migrations once, record the version, and verify startup. Roll back application and database together; an older binary may not read a newer schema.
- Restore-test into an isolated instance with checks/camera pulling disabled until the operator enables them. Confirm catalog counts, owner login, configuration mapping, and launch behavior.

## 13. Observability and validation

Use structured, rotated logs with request ID, internal resource ID, result code, and duration. Keep credentials, full sensitive URLs, frames, and media bytes out of logs. `/healthz` checks the process, not the availability of every upstream service; upstream outages must not trigger restart loops. Readiness should fail if required database/config initialization fails.

| Layer | Meaningful validation |
| --- | --- |
| Domain | URL/schema validation, service status thresholds and staleness, import validation, player lifecycle rules. |
| API/storage | Auth and CSRF enforcement, CRUD/restart persistence, migration behavior, transactional import, session revocation. |
| Network | DNS destination pinning, forbidden targets, disabled redirects, timeouts, bounded responses, coalesced checks. |
| Media | Real compatible source; authenticated master/nested playlists, init files and segments; no upstream URL leaks; path isolation; disconnect cleanup. |
| Browser | Main journeys, keyboard/focus, responsive layouts, native HLS/hls.js compatibility, hidden-tab cleanup. |
| Recovery | Consistent backup, isolated restore, session invalidation, catalog and alias reconciliation. |

Do not claim real camera or Jellyfin integration from mocks. Record simulated and hardware-backed checks separately. Use the PRD acceptance checklist as the release gate.

## 14. Extension strategy and decision triggers

Generic application links require configuration only. Rich integrations use an explicit backend adapter registry, with capabilities such as `health` or `summary`, schema-validated configuration, sanitized output, and contract tests. An adapter never implies universal authentication, write permissions, or automatic installation of the target application.

Revisit architecture when requirements change: multiple users need a permissions model; server controls need scoped authorization and auditability; metrics need a dedicated exporter; recording/detection needs an NVR design; remote viewing needs VPN/media networking; multiple app replicas need a new persistence/session plan. Do not prebuild these systems for a single-owner launcher.

## 15. Sources and verification notes

Official/primary references consulted or identified on 2026-11-27. These inform compatibility and security constraints; stack choices and product targets above are project proposals. Recheck installed-version documentation before implementation.

- [S1 — MediaMTX: browser playback](https://mediamtx.org/docs/read/web-browsers) and [configuration reference](https://mediamtx.org/docs/references/configuration-file). Browser HLS/WebRTC support, explicit stream paths, and listener/source configuration.
- [S2 — Jellyfin API documentation](https://api.jellyfin.org/). Official portal identified through Jellyfin's documentation; automated retrieval returned HTTP 403, so no endpoint-level API claim is made here. Use the actual deployed server's compatible API surface for any future adapter.
- [S3 — Jellyfin reverse proxy guidance](https://jellyfin.org/docs/general/post-install/networking/reverse-proxy/). Forwarded-header trust and secret-bearing URL logging.
- [S4 — OWASP SSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html). Destination allowlisting, redirect handling, and DNS connection enforcement.
- [S5 — Caddy automatic/local HTTPS](https://caddyserver.com/docs/automatic-https). Internal issuing authority and client trust requirements.
- [S6 — RFC 8375](https://www.rfc-editor.org/rfc/rfc8375.html). Residential home.arpa naming scope.
- [S7 — Node.js 24.19 SQLite](https://nodejs.org/download/release/v24.19.0/docs/api/sqlite.html) and [crypto](https://nodejs.org/download/release/v24.19.0/docs/api/crypto.html). Built-in database backup and asynchronous password derivation primitives.
- [S8 — OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). Scrypt configurations when Argon2id is unavailable.
