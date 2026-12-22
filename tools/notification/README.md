# BMRMODZ Notification Tool v0.3.5

Central notification output tool for iDrive 7 MGU. Applications supply localized text segments and timing; the Notification Tool owns text rasterization, queueing, deduplication, blink timing and display lifetime. It supports the KOMBI panel and the experimental HUD target.

Notification Tool requires the external MGU Store dependencies `idrive7-renderd >= 2.1.19` and `mgu-deploy >= 0.7.11`. OSA 0.2.78, DPF Status 0.1.117 and App Update Manager 0.2.1 require Notification Tool 0.3.5.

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

## Package and testing

`component.json` declares the service, renderer, font atlases and `bmrmodz-notification.service`. The renderer uses `cluster-render` at `BMRMODZ_CLUSTER_RENDER_SOCKET` (default `/dev/shm/cluster-render/render.sock`).

Run the offline mock-renderer test and app notification regressions:

```sh
node tools/notification/test.js
node apps/dpf/regen-message.test.js
node apps/osa/oil-notification.test.js
```
