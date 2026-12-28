# Background Tool v0.3.19 API v1 — open local registration

Socket: `/run/bmrmodz-background-tool/ctl.sock`. Messages are UTF-8 newline-delimited JSON, one request per connection. `appId` is a voluntary namespace, not authentication; never expose the socket over a network. Reserved namespaces: `diagnostics` and `background-test`.

Background Tool requires the external dependency `mgu-deploy >= 0.7.11` and local BMRMODZ dependencies Data Tool `>= 0.1.75` and Notification Tool `0.3.5`. It evaluates registered declarative rules using Data Tool demand/cache only and has no direct ECU reads, arbitrary shell, actuator or vehicle-write actions.

## Operations

All public operations require `api: 1` and `appId` matching `^[a-z][a-z0-9_-]{0,31}$`:

- `register` / `update`: register or replace a rule; identical rules preserve state, changed rules reset it.
- `unregister`: remove the rule and its demand when no other rule needs the fields.
- `status`: with `appId` returns scoped rule state; without `appId` returns global health, including `storeNotify` when the App Update Manager handoff is active.

Example:

```json
{"api":1,"op":"register","appId":"example","rule":{"api":1,"appId":"example","ruleId":"reference","fields":[{"name":"dpf.b57.request","freshnessMs":5000}],"condition":{"field":"dpf.b57.request","op":"gte","value":0},"trigger":"once","actions":[{"type":"notification","name":"kombi","payload":{"durationMs":3000,"ttlMs":10000,"segments":[{"text":"Reference OK","color":"#00ff00","blinkMs":0}]}}]}}
{"api":1,"op":"status","appId":"example"}
{"api":1,"op":"unregister","appId":"example","ruleId":"reference"}
```

## Rules

- `fields`: 1–12 named Data Tool catalog fields with `freshnessMs` 5000–300000. Only valid samples no older than three times the requested interval are used.
- `condition`: leaf comparisons `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `bitSet`, `bitClear` with numeric `value`, or nested `all` / `any` groups (up to depth 4, eight entries per group).
- `trigger`: `once`, `rising` (with optional `rearm` condition) or `state`.
- `state` rules define up to eight ordered states `{id, condition, actions, from?, repeat?}`. The first matching state wins; `from` restricts entry actions to listed previous state IDs; `repeat` uses `{delayMs 1000–300000, intervalMs 10000–3600000, actions}`.
- Actions are notification-only: `type: "notification"`, `name: "kombi"` or `"hud"`, and a Notification Tool payload with `durationMs` 500–15000, `ttlMs` 1000–60000, 1–8 segments and 1–90 total characters. Segment colors use `#RRGGBB`; `blinkMs` is 0 or 125–3000.
- Limits: 64 rules globally, eight per app, 12 shared fields; rule JSON at most 16 KiB. Rule failures are isolated and actions are not retried ambiguously.
- v0.3.17: state rules re-synchronise silently after missing/stale/invalid samples (or unreadable sentinel conditions) and after a service restart; the first valid matching state after such a break updates the persisted state without firing entry or repeat actions.
- v0.3.18: state rules may declare `capture:{name:field}` and `track:{name:{field,mode:'min'|'max'}}` persisted in `rules.json`; comparisons may use `{field,op:'deltaEq',variable,value}`; rule fields may be marked `optional:true` so missing/stale optional samples do not invalidate state evaluation.
- v0.3.19: state rules persist `stateEnteredAt`; states may declare `entryTimeFrom:[field...]` and `requireFrom:true`; comparison leaves may declare `afterStateEntry:true` and/or `minStateAgeMs`. On resync/restart a persisted matching state keeps its entry timestamp and captures, and an action-ready transition is deferred until the next normal tick.

## App integrations

### Climate Comfort

Global `status` includes `climate.configured`, `climate.state`, `climate.stage` and `climate.lastAction` where available. Climate Comfort (`climate-comfort`) registers normalized climate options through the private `registerClimate` operation. Background Tool validates the proof from the verified Climate Comfort app data directory and reads the owner-only handoff file only while processing that request. Disabling Climate Comfort removes the registration. Public rule registration accepts only notification actions; no climate control commands are exposed.

### App Update Manager

App Update Manager (`app-update-manager`) uses the private `registerStoreNotifyTest` handoff with an owner-only request file and token proof. Background Tool uses the registered language, notification targets, duration, automatic-install and automatic-restart settings for update notifications and tasks. The global `status` reply includes `storeNotify: {registered, lastUpdateCheck, repositoriesChecked, availableUpdates, cycleStatus}` derived from persisted state without starting a new background operation.

### Notification Tool

Background Tool sends automatic notifications through Notification Tool using `op: "showText"` with `app`, unique `id`, `target`, duration, TTL and segments. It requires Notification Tool 0.3.5 for independent KOMBI/HUD sessions.
