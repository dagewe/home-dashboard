# Home Dashboard — Product Requirements

Version: 0.2 · Date: 2026-11-27 · Status: Initial implementation; real connections and release validation pending

## 1. Purpose

Create one private website where a household owner can open home applications, view compatible security cameras, access Jellyfin, and add more home services over time. The dashboard should make everyday access easy without becoming another complicated server to manage.

This document defines what to build. [design-system.md](design-system.md) defines its appearance and interactions; [architecture.md](architecture.md) defines its technical design; [ai-agents.md](ai-agents.md) guides implementation work.

## 2. Scope and working defaults

| Item | Status | Requirement or default |
| --- | --- | --- |
| Central website | Core | One starting point for home applications and servers. |
| Cameras | Core | Access compatible local RTSP cameras through an authenticated gateway proxy. |
| Camera providers | Supported | Generic RTSP cameras, Wansview local RTSP streams, and optional self-hosted Wyze Bridge feeds. |
| Jellyfin | Core | Launch an existing Jellyfin server with optional reachability checks. |
| Future applications | Core | Add applications later through configuration without rebuilding the dashboard. |
| Deployment host | Default | Local loopback development on macOS/Linux; HTTPS behind Caddy for LAN access. |
| Accounts | Default | One owner account with scrypt password hashing and WebAuthn Passkeys / Touch ID. |
| Visual style | Default | Warm dark charcoal surfaces, sage-mint and peach accents, rounded bento cards. |
| Cost | Default | Zero mandatory cloud accounts, paid services, external fonts, or runtime CDNs. |
| Devices | Default | Desktop, tablet, and mobile browsers. |

## 3. Product principles

1. Useful on the first screen: show favorite apps, service status, and access to cameras and media.
2. Private by default: require login and keep camera feeds and credentials private.
3. Honest status: distinguish a saved shortcut, a reachable service, and a working integration.
4. Extend through configuration: ordinary future apps start as links; richer integrations are optional.
5. Resilient operation: one unavailable application must not break the dashboard.
6. Small operational footprint: use one application backend and one database; add media infrastructure only when needed.

## 4. Users and main journeys

The first user is the owner. Additional household accounts, guest access, and unattended wall displays are future work because they need separate permissions and privacy choices.

| Journey | Expected result |
| --- | --- |
| Open the dashboard | After login, see favorites and current service check results. |
| Watch a camera | Open Cameras, choose a configured camera, start its feed, and enter full screen if wanted. |
| Open Jellyfin | Select Open Jellyfin and continue in Jellyfin's own interface and login session. |
| Add a future app | Enter its name, browser URL, category, icon, and optional check configuration in Settings. |
| Investigate an outage | See when the service was checked, a readable reason, and a retry option. |
| Use a phone | Open the same dashboard with touch controls and no horizontal page scrolling. |

## 5. First-release scope

P0 means required for the first complete release. P1 means a later enhancement. Delivery milestones in section 11 split P0 into manageable parts; an earlier milestone is not the full first release.

| ID | Priority | Requirement | Acceptance criteria |
| --- | --- | --- | --- |
| HD-01 | P0 | Private owner login | Anonymous users cannot read saved configuration, upstream check results, or camera media. No default password or public registration. Logout revokes the session. |
| HD-02 | P0 | Home overview | Show favorite services, an honest service summary, and links to Cameras, Media, and Services. Empty installations show setup guidance. |
| HD-03 | P0 | Service catalog | Create, edit, delete, categorize, favorite, and reorder service entries through Settings. Changes survive application restarts. |
| HD-04 | P0 | App launcher | Open a configured HTTP/HTTPS browser URL in a new tab. The dashboard does not need to proxy or embed the application. Invalid or credential-bearing URLs are rejected. |
| HD-05 | P0 | Search and filtering | Filter services by name, category, and tags. Show a clear no-results state and a reset action. |
| HD-06 | P0 | Optional service checks | Check only explicitly configured destinations from the backend. Show Online, Degraded, Offline, or Unknown with a last-checked time and reason. A link with checks disabled remains Unknown. |
| HD-07 | P0 | Camera catalog | Show configured camera names and locations with honest setup and playback states. Metadata references a server-configured stream alias; credentials are never returned to the browser. |
| HD-08 | P0 | Compatible live camera viewing | Play a verified camera stream through an authenticated same-origin media route. Support muted playback, stop, retry, and full screen. Start at most four feeds per browser tab. |
| HD-09 | P0 | Camera resource controls | Do not start feeds on the Home page or automatically start the entire camera grid. Release playback connections when stopped, when leaving the page, or when the tab has been hidden for 30 seconds. |
| HD-10 | P0 | Jellyfin access | Show a Jellyfin service card and Media page with Open Jellyfin and an optional reachability check. Jellyfin keeps its own login and playback interface. No API key is required for the launcher. |
| HD-11 | P0 | Responsive, accessible interface | Usable at 360, 768, 1024, and 1440 CSS-pixel viewport widths, by touch and keyboard, with visible focus and labeled controls. |
| HD-12 | P0 | Settings | Manage the service catalog, camera display metadata, favorites/order, and display preferences. Describe when server-side setup is required. |
| HD-13 | P0 | Export and recovery | Export and import versioned, secret-free catalog/display configuration. Validate imports before an atomic replacement. Document a separate full backup and restore process. |
| HD-14 | P0 | Clear failure states | An unavailable service or camera affects its own card/player. Authentication failures and unsupported codecs have distinct messages. Preserve saved user configuration. |
| HD-15 | P0 | Future app extension | Add a generic service without source changes or a rebuild; a specialized adapter is needed only for custom data or controls. |

Camera live viewing depends on cameras or a local recorder exposing a browser-compatible stream through MediaMTX. The Cameras page includes Wansview local RTSP and Wyze Bridge setup guidance; display metadata supports provider and model labels without storing stream credentials in the catalog.

## 6. Explicitly outside the first release

- Camera recording, playback history, person/package detection, alerts, PTZ, and two-way audio.
- A replacement Jellyfin client, media transcoding, synchronized login, personalized watch history, or playback control.
- Starting, stopping, updating, or provisioning servers and containers from the website.
- Host CPU/RAM/disk metrics, which require a separate authenticated metrics source.
- Public internet hosting, router port forwarding, remote access, and public camera links.
- Multiple household users, SSO, guest access, or a permanent kiosk session.
- Plugin marketplaces, arbitrary scripts, AI chat, and automation execution.

These are possible extensions, not implied functionality of the first dashboard.

## 7. Navigation and page content

| Route | Purpose | Main content |
| --- | --- | --- |
| `/login` | Authenticate | Owner login; generic failure message. |
| `/` | Daily starting point | Favorites, checked-service summary, quick links, last refresh. |
| `/cameras` | View cameras | Camera grid, click-to-start playback, setup/failure states. |
| `/media` | Access Jellyfin | Jellyfin card, check result, Open Jellyfin, integration guidance. |
| `/services` | Browse applications | Search, category filter, service cards, launch actions. |
| `/settings` | Configure the dashboard | Service forms, camera metadata, display preferences, import/export. |

The Services page includes server administration web apps as ordinary links. Calling an entry a server does not imply that the dashboard can manage or measure its host machine.

## 8. Status and data behavior

- A launcher URL is for the user's browser. An optional check endpoint is for the dashboard server; they can differ.
- Show the source of each status: an HTTP check, a specialized adapter, or no check configured.
- Default enabled-check interval: 30 seconds; timeout: 5 seconds; no more than five simultaneous checks.
- One failed check changes a previously healthy entry to Degraded; three consecutive failed checks change it to Offline. A successful check restores Online. Before any successful check, use Unknown until three failed checks establish Offline.
- A completed HTTP response outside the configured success codes is Degraded with a reason. A connection, DNS, TLS, or timeout failure counts toward Offline.
- Results older than 90 seconds become Unknown with a stale label. A dashboard-to-backend failure must not turn every service Offline.
- Camera playback state is separate from service check status. Live means frames are advancing, not just that a connection opened.
- Exported configuration excludes accounts, sessions, passwords, API keys, camera source URLs, and recorded media. No camera footage is recorded by this application.

## 9. Quality targets

These are targets to measure on the chosen deployment host, not performance claims about an unbuilt application.

| Area | Target and measurement |
| --- | --- |
| Initial usability | Home controls usable within 2 seconds on a normal home LAN with a warm server; no camera streams included in this measurement. |
| Catalog scale | 50 service entries and eight configured cameras without a navigation redesign. |
| Camera load | Up to four concurrent 720p H.264 feeds per tab on the reference desktop, without unplanned transcoding; validate hardware before committing to a larger deployment. |
| Playback startup | First frame within 10 seconds in the verified local HLS test setup; show progress and a useful timeout after 15 seconds. |
| Mobile behavior | One feed starts at a time by default; additional feeds require an explicit user action, subject to the four-feed cap. |
| Accessibility | WCAG 2.2 AA target for the dashboard interface; check contrast, keyboard behavior, labels, focus, and reduced motion. Third-party application UIs are outside its control. |
| Privacy | No analytics, external font/CDN requests, or third-party camera requests in normal dashboard operation. |
| Durability | Saved catalog and preferences survive restarts; successful restore on a clean test instance before first release. |
| Availability | Local features work during an internet outage when local DNS, the host, cameras, and applications remain available. |

## 10. Security and operational requirements

Require authenticated, server-side authorization on all dashboard data and media routes. Keep upstream credentials on the server. Production access uses HTTPS with the local certificate authority trusted on client devices, as described in architecture.md; no certificate warnings are treated as a normal user flow.

Use one persistent owner account and revocable server-side sessions. Camera viewing is read-only. Opening Jellyfin or another application does not bypass that application's own access controls. Do not mount the Docker socket or expose a general network proxy.

Back up the database and separately protected server configuration. A catalog export is not a full backup. Restoring over live configuration requires a preview and an explicit import/restore action; deployment and network changes remain separate tasks.

## 11. Delivery sequence

| Milestone | Deliverable | Exit condition |
| --- | --- | --- |
| M0 — Planning | These four documents | Goals, defaults, constraints, and unresolved deployment inputs are recorded. No application or infrastructure is created. |
| M1 — Private launcher | Login, navigation, service catalog, favorites, search, responsive styles, persistence | Owner can save and open Jellyfin and another real app; unauthorized data access fails. |
| M2 — Checks and recovery | Background checks, status states, import/export, backup procedure | Failure/stale behavior is verified; configuration survives restart and recovery. |
| M3 — Cameras | Compatibility spike, gateway, authenticated player, cleanup | HD-07–09 work with the actual configured camera source(s), including media access checks and target browsers. |
| M4 — First-release validation | Full acceptance pass and deployment instructions | All P0 requirements pass or the owner explicitly revises scope; remaining limitations are recorded. |
| Later | Richer Jellyfin data, private VPN access, automation/monitoring integrations | Each extension gets its own requirements and authorization boundaries. |

## 12. Inputs needed before real integration

| Input | Why it matters | Safe planning default |
| --- | --- | --- |
| Always-on host and OS | Determines installation, storage, and resource budget | Develop on the Mac; target a Linux Docker Compose deployment unless another host is selected. |
| Camera/recorder models and count | Determines whether local streams are possible | Assume no verified protocol support; do not invent RTSP paths. |
| Stream URLs, codecs, and read-only credentials | Required for the camera compatibility spike | Supply through protected server configuration; never through these documents. |
| Jellyfin browser address | Required for a real launcher entry | Keep the installation empty until the actual address is supplied. |
| Server-side destinations and network ranges | Required for safe outbound checks | Checks remain disabled until exact destinations are allowed. |
| Target devices and browsers | Determines camera codec/player validation | Desktop Safari/Chrome/Firefox plus iOS Safari and Android Chrome. |
| Remote-access need | Determines future VPN/routing work | Local network only; no public exposure. |

The above inputs block live integration or deployment, not creation of these planning documents or later local UI scaffolding.

## 13. First-release acceptance checklist

- [ ] Log in, reload, and log out; access to protected data/media fails after logout.
- [ ] Add, edit, search, favorite, reorder, and remove services without changing source code.
- [ ] Open the actual Jellyfin server and another application through their own interfaces.
- [ ] Verify Online, Degraded, Offline, Unknown, disabled-check, and stale states.
- [ ] Play a verified camera feed; stop/retry/full-screen work and resources are released.
- [ ] Reject anonymous playlist, segment, and media initialization-file requests.
- [ ] Confirm camera credentials are absent from HTML, frontend bundles, API responses, URLs, and logs.
- [ ] Navigate by keyboard and test the specified desktop/mobile layouts.
- [ ] Restart the application and retain configuration; restore a backup into an isolated instance.
- [ ] Add one more generic application through Settings without rebuilding.
- [ ] Remove or visibly label any demonstration data; report unverified hardware behavior honestly.
