# Home Dashboard — Design System

Version: 0.2 · Date: 2026-11-27 · Status: Implemented locally

Related documents: [product-requirements.md](product-requirements.md), [architecture.md](architecture.md), [ai-agents.md](ai-agents.md).

## 1. Design direction

Use a warm tactile bento aesthetic: warm charcoal surfaces, large rounded cards, a compact floating icon rail, a circular application-count widget, and muted mint/peach camera and server cards. Show real configured counts and honest setup guidance rather than decorative thermostat, music-player, or energy controls.

Use restrained surfaces and borders. The header and navigation use subtle translucency, and feature illustrations use soft gradients. Avoid neon glows, fabricated charts, and unsupported controls. Real service logos retain their original brand colors. `public/styles.css` is the implemented token authority.

## 2. Color tokens

Components must use semantic tokens instead of individual hard-coded colors. The following CSS is the starting token contract, not an implemented stylesheet.

```css
:root {
  color-scheme: dark;
  --color-bg: #202522;
  --color-surface: #303632;
  --color-surface-raised: #3a413c;
  --color-surface-hover: #434b45;
  --color-border: #4e5750;
  --color-control-border: #849188;
  --color-text: #f3f4ef;
  --color-text-muted: #c2c9bf;
  --color-text-subtle: #adb8ad;
  --color-accent: #91cba5;
  --color-accent-hover: #adddbb;
  --color-on-accent: #152e21;
  --color-success: #9bd5ae;
  --color-warning: #efd09a;
  --color-danger: #ffb1ad;
  --color-info: #c0d3e1;
  --color-focus: #d2edd9;
  --color-overlay: rgb(9 18 12 / 76%);
  --color-mint: #9ecdad;
  --color-peach: #deb59d;
}
```

| Role | Rule |
| --- | --- |
| Page background | `--color-bg`; no animated or photographic background. |
| Cards and navigation | Surface tokens; borders distinguish groups without heavy shadows. |
| Primary action | Accent fill with on-accent text; normally one primary action per section. |
| Secondary action | Neutral surface with readable text and a control boundary. |
| Status | Semantic color plus a text label and an icon; never color alone. |
| Focus | Visible 2px outline with 3px offset; not replaced by hover styling. |
| Essential control boundary | Use control-border when the boundary is needed to identify the input; decorative borders may be quieter. |

Target text contrast is at least 4.5:1 for ordinary text and 3:1 for large text; essential control/focus indicators target 3:1 against adjacent colors. Check actual combinations, overlays, and interaction states during implementation. Do not assume every possible token pairing is valid.

## 3. Typography and spacing

Use a local system font stack: `-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`. Use `ui-monospace, SFMono-Regular, Consolas, monospace` only for technical addresses and diagnostic values. Do not fetch fonts from a CDN.

| Token | Size / line height | Use |
| --- | --- | --- |
| `text-xs` | 12 / 18px | Supporting timestamps only. |
| `text-sm` | 14 / 20px | Labels, navigation, badges, secondary details. |
| `text-base` | 16 / 24px | Body content and form fields. |
| `text-lg` | 18 / 26px | Card and subsection headings. |
| `text-xl` | 24 / 32px | Section headings. |
| `text-2xl` | 30 / 38px | Page headings; 26 / 34px on small screens. |

Use weights 400, 500, and 600. Avoid thin text on dark backgrounds. Use tabular numerals for counts and timestamps.

Spacing scale: 4, 8, 12, 16, 24, 32, 40, and 48px. Default card padding is 20–24px, grid gap 15–18px, and page padding 24–34px desktop / 14–16px mobile. Border radii follow the video: 10–12px controls, 22px cards, 22px dialogs; full rounding for the floating rail, pills, orbit, and avatars. Icons are normally 20–21px.

## 4. Layout and navigation

Desktop uses a 64px floating icon rail and a flexible content area within a 1530px workspace. The rail provides Overview, Cameras, Media, Applications, and Settings. Icons have accessible names and tooltips. The header contains the home identity, search trigger, private-space note, and owner profile. On phones, the rail becomes a labeled fixed bottom navigation bar; no modal navigation drawer is needed.

| Viewport | Navigation | Service grid | Camera grid |
| --- | --- | --- | --- |
| 360–639px | Top header and labeled bottom navigation | One column | One column; click to start |
| 640–1023px | Compact floating rail | One or two columns where cards fit | One column below 940px |
| 1024–1279px | Floating icon rail | Two or three columns | Two columns |
| 1280px and wider | Floating icon rail | Three or four columns | Two columns by default |

Grid columns must respect available content width; use a minimum service-card width around 240px. Do not squeeze labels to hit a nominal column count. Main content uses `min-width: 0`; long addresses wrap or truncate within the card without widening the page.

The active page has both a visual marker and `aria-current="page"`. Modal configuration dialogs use native dialog focus containment, Escape, and focus restoration.

## 5. Page composition

### Home

Use the video's mixed card layout: home application count at left, Jellyfin feature at upper right, camera/server feature cards below it, then a live local clock and favorites. The orbit shows a real catalog count, not a fabricated temperature or percentage. Show setup guidance when no apps/cameras are configured. Explain Unknown results instead of treating them as healthy; no automatic camera playback.

### Cameras

Use consistent 16:9 preview regions. A camera card shows its name, optional location, playback state, and a clearly labeled View camera or Stop action. Before playback, use an icon/neutral placeholder; a still preview is optional only when the configured source provides one securely. Never fabricate a camera image.

The full-screen player preserves the source aspect ratio with `object-fit: contain`; the preview may use `cover` only when no important camera content is concealed. Controls are readable over a dark scrim. Show Live only while frames advance. Display Connecting, Buffering, Stopped, Connection lost, or Unsupported stream when appropriate.

### Media

Jellyfin is the main card, with its name/logo, reachability state, and Open Jellyfin. Explain that playback continues in Jellyfin. Do not show fabricated posters, watch progress, or library counts. Richer data appears only after a real adapter exists.

### Services

Place search and category filtering before the grid. Cards show icon, name, short description, category, status, and launch action. Editing belongs in Settings or a clearly labeled overflow action; launching an application should remain easy.

### Settings

Group service catalog, camera display metadata, display preferences, and import/export. Keep forms narrow enough to read. Put technical diagnostics in expandable details. Camera source credentials are managed on the server for the first release; the UI describes the next setup step.

## 6. Component contracts

| Component | Required behavior |
| --- | --- |
| `AppShell` | Floating rail/mobile bottom navigation, header, skip link, main landmark, consistent page spacing. |
| `ServiceCard` | Name, icon fallback, description, status, favorite toggle, launch link. Avoid nested buttons inside a clickable card. |
| `StatusBadge` | Text and icon for Online, Degraded, Offline, Unknown; last-check detail available nearby. |
| `CameraCard` | Playback state, explicit start/stop, 16:9 media area, error recovery. |
| `CameraPlayer` | Muted start, controls, labeled full-screen toggle, cleanup, frame-stall detection. |
| `SearchField` | Visible or programmatic label, clear action, keyboard access, result count. |
| `Button` | Primary, secondary, quiet, danger; loading state retains width and readable action text. |
| `FormField` | Persistent label, helper text, inline error, association through `aria-describedby`. |
| `Dialog` | Labeled heading, focus trap, Escape, focus restoration, explicit submit/cancel actions. |
| `EmptyState` | Explain what is missing and show one useful action. |
| `ErrorState` | Readable cause, retry/configuration action, optional technical detail. |
| `Toast` | Short non-blocking feedback; failures also remain next to the affected object. |

The initial implementation uses a consistent local SVG icon set and original vector camera/server illustrations. Service logos/icons are local; do not download arbitrary remote favicons at runtime. These illustrations do not represent live camera images or connected hardware.

## 7. Interaction rules

- Use native links for navigation and native buttons for actions. External app launches open a new tab with `rel="noopener noreferrer"` and an accessible new-tab indication.
- Favorite, filters, and ordering persist. Settings changes show Saving, Saved, or an error; avoid optimistic success for failed writes.
- Reorder with Move up / Move down controls first. Drag and drop is optional and must have keyboard alternatives.
- Service deletion asks to remove the dashboard entry; it must not suggest the underlying application will be deleted.
- Import presents a validated summary before replacing the existing catalog/display configuration.
- Use 44×44px minimum target areas for primary touch controls; small icons sit inside larger hit areas.
- Camera audio starts muted. Audio playback requires an explicit action and a supported source; no microphone or talk-back control in the first release.
- Stop hidden-tab playback after 30 seconds. On return, show Resume; do not silently restart all feeds.
- Avoid whole-page reloads for filtering or status refreshes. Do not announce every periodic successful check to screen readers.

## 8. States and copy

| Situation | Example copy | Action |
| --- | --- | --- |
| No services | “Your home apps will appear here.” | Add service |
| No cameras | “No cameras configured yet.” | View setup guidance |
| Checks disabled | “Status not checked.” | Configure check |
| Stale results | “Status unavailable. Last checked 4 minutes ago.” | Retry |
| Camera connecting | “Connecting to Front door…” | Stop |
| Camera unavailable | “Couldn't connect to Front door.” | Retry |
| Unsupported stream | “This stream cannot play in this browser.” | View setup guidance |
| Missing Jellyfin entry | “Add your Jellyfin address to get started.” | Add Jellyfin |
| Integration login required | “The service responded, but needs authentication.” | Open service |
| Backend unavailable | “Dashboard connection lost. Saved results may be out of date.” | Retry |
| Successful save | “Service saved.” | No extra action |

Use plain, short language. Technical terms such as RTSP, TLS, or API key belong in setup or diagnostic details. Do not show a stack trace, password, raw upstream URL with credentials, or configuration file contents in an error message.

## 9. Motion and accessibility

Transitions normally last 120–180ms with ease-out; use motion for hover, menu, and dialog feedback. Respect `prefers-reduced-motion`; disable nonessential transitions and animated skeletons. No continuous decorative animation.

Use semantic headings, landmarks, accessible names for icon buttons, visible focus, and a skip-to-content link. Inputs remain at least 16px on mobile. Support browser zoom to 200% without lost controls. Video status text must remain understandable without seeing color or animation. Offline is an upstream state; it must not hide the application's launch link.

## 10. Handoff and visual acceptance

- [ ] Implement semantic tokens centrally and use them across every page.
- [ ] Review 360, 768, 1024, and 1440px layouts with realistic long names and addresses.
- [ ] Confirm keyboard operation, dialog focus behavior, and meaningful reading order.
- [ ] Measure contrast for normal, hover, focus, error, and disabled states.
- [ ] Exercise empty, loading, stale, offline, missing-configuration, and unsupported-camera states.
- [ ] Confirm service branding is accurate and the dashboard remains mostly neutral.
- [ ] Confirm no camera autoplays on Home and no media is shown before authentication.
- [ ] Keep placeholders visibly identified as demonstration data until real integrations are configured.

Reference: [WCAG 2.2](https://www.w3.org/TR/WCAG22/). Verify implementation against the standard; these tokens and checklists alone do not establish conformance.
