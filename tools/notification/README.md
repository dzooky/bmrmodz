# BMRMODZ Notification Tool v0.3.7

Central notification output tool for iDrive 7 MGU. Applications supply localized text segments and timing; the Notification Tool owns text rasterization, queueing, deduplication, blink timing and display lifetime. It supports the KOMBI panel and the experimental HUD target.

Notification Tool requires the external MGU Store dependencies `idrive7-renderd >= 2.1.19` and `mgu-deploy >= 0.7.11`. OSA 0.2.86, DPF Status 0.1.129 and App Update Manager 0.2.7 require Notification Tool 0.3.6; Repo Explorer 0.6.23 requires Notification Tool 0.3.7.

## Text API

Send newline-delimited JSON to `/run/bmrmodz-notification/ctl.sock` or use the shared client `kit/runtime/notification-tool.js`:

```json
{"api":1,"op":"showText","target":"kombi","app":"dpf","id":"unique-id","durationMs":3000,"ttlMs":15000,"segments":[{"text":"DPF Regeneration: ","color":"#ffffff","blinkMs":0},{"text":"Started","color":"#ff2a2a","blinkMs":0}]}
```

- `target`: `kombi` or `hud`.
- `app`: lowercase identifier `^[a-z][a-z0-9_-]{0,31}$`.
- `id`: unique per `app`; used for deduplication (`app:id`).
- `durationMs`: 500–15000; `ttlMs`: 1000–60000.
- `segments`: 1–8 items with `text`, `color` (`#RRGGBB`) and `blinkMs` (0 or 125–3000); total text length 1–90 characters.

The tool replies `queued`, `duplicate`, or `sent_to_renderer`. A renderer submission is not proof that the display was physically visible. Factory BC coexistence is unverified; use only while parked. The experimental HUD target is bounded by the renderer scene and may displace stock HUD content while shown.

## Central notification policy

For the applications whose notification settings are managed by Notification Center (`osa`, `dpf`, `app-update-manager` and `mgu-directory`), Notification Tool 0.3.7 reads the central per-application target settings from Background Tool before displaying a foreground `showText` request:

- If the requested target is disabled in the central settings, the request is answered `{"ok":true,"status":"disabled","target":"..."}` and nothing is rendered.
- If the target is enabled, the display duration is replaced by the configured number of seconds (`durationMs = seconds * 1000`) and `ttlMs` is raised when needed.
- If Background Tool is unavailable, old, or does not return a valid row, the request falls back to the caller's original target and duration settings.
- Other applications and older clients are not affected and keep their original payload behavior.

Background Tool also applies the same central settings when dispatching registered background rules for these applications.

## Package and testing

`component.json` declares the service, renderer, font atlases and `bmrmodz-notification.service`. The renderer uses `cluster-render` at `BMRMODZ_CLUSTER_RENDER_SOCKET` (default `/dev/shm/cluster-render/render.sock`).

Run the offline mock-renderer tests and app notification regressions:

```sh
node tools/notification/test.js
node tools/notification/settings.test.js
node tools/notification/compatibility.test.js
node apps/dpf/regen-message.test.js
node apps/osa/oil-notification.test.js
```
