# Data Tool Public API v1 — 0.1.81

Open to local MGU applications on the same head unit. `appId` is an informational label, not authentication. The API exposes read-only validated data only; there are no ECU write, control, routine or actuator operations.

## Transport and session

Socket: `/run/bmrmodz-data-tool/ctl.sock`. Messages are newline-delimited UTF-8 JSON, one request per connection, with a 20-second connection timeout.

1. Send an `apiHello` request:

```json
{"op":"apiHello","api":1,"appId":"osa"}
```

Optional scopes `cds`, `egs` and `ihka` are selected by adding `"scope":"cds"` (or `"egs"` / `"ihka"`). Without a scope the service selects the detected DPF profile (`B57` or `B47`). The app ID must match `^[a-zA-Z0-9._-]{1,64}$`.

2. Send requests wrapped in an API envelope:

```json
{"op":"apiRequest","request":{"op":"catalog"}}
{"op":"apiRequest","request":{"op":"demand","fields":["dpf.b57.request"],"freshnessMs":{"dpf.b57.request":5000}}}
{"op":"apiRequest","request":{"op":"snapshot"}}
{"op":"apiRequest","request":{"op":"release"}}
```

## Limits

- Maximum eight sessions, 16 demanded fields per session, 10 operations per session per second and one physical scheduler read start per second globally.
- Lease: 15 seconds, renewed by a valid `demand` request.
- Freshness: 1000 ms minimum for CDS, 5000 ms minimum for EGS and IHKA, maximum 300000 ms. DPF profile minimums apply per field.
- Snapshot validity is three times the requested freshness interval (`validityMs`), with sample age reported as `ageMs` and timestamp as `sampledAt`.

## Operations

- `catalog`: returns `engine` and supported fields with per-field minimum freshness, plus limits.
- `demand`: replaces the session demand and renews the lease. `fields` must be a non-duplicated subset of the selected profile; `freshnessMs` must contain exactly the requested fields and meet each profile minimum.
- `snapshot`: returns `{ok, active, fields}` without causing ECU reads. Each valid field includes unsigned `raw`, `validityMs`, `ageMs` and `sampledAt`; CDS, EGS and IHKA fields also include decoded numeric `value` and `unit`.
- `release`: removes the session demand and stops shared acquisition when no other consumer needs it.

## Profiles and scopes

### DPF B57 (`engine: "B57"`)

Fields: `dpf.b57.soot`, `dpf.b57.ash`, `dpf.b57.since`, `dpf.b57.average`, `dpf.b57.request`, `dpf.b57.mode`, `dpf.b57.pressure`, `dpf.b57.temp`, `dpf.b57.runtime`, `dpf.b57.lock`, `dpf.b57.avg_temp`, `dpf.b57.remaining`, `dpf.b57.regen_count`, `dpf.b57.regen_total`.

Minimum freshness: `REQUEST`/`MODE` 5000 ms, `PRESSURE` 3000 ms, `TEMP` 10000 ms, all other fields 60000 ms.

### DPF B47 (`engine: "B47"`)

Fields: `dpf.b47.soot`, `dpf.b47.ash`, `dpf.b47.since`, `dpf.b47.average`, `dpf.b47.pressure`, `dpf.b47.temp`, `dpf.b47.runtime`, `dpf.b47.lock`, `dpf.b47.soot_calculated`.

Public DPF Status 0.1.117 demands and displays only the four validated Overview fields (`soot`, `ash`, `since`, `average`); B47 regeneration state, pressure and temperature are not decoded by the app. Minimum freshness is 60000 ms for statistics, 3000 ms for `pressure` and 10000 ms for `temp`.

### CDS (`scope: "cds"`)

Fields: `engine.oilTemperature`, `engine.coolantTemperature`, `engine.rpm`, `vehicle.speed`, `environment.outsideTemperature`. Minimum freshness 1000 ms. Decoded values include `unit` (`°C`, `rpm`, `km/h`) and numeric `value`.

### EGS (`scope: "egs"`)

Field: `transmission.oilTemperature`. Minimum freshness 5000 ms; decoded value in `°C`.

### IHKA (`scope: "ihka"`)

Fields: `climate.frontLeftFootwell`, `climate.frontRightFootwell`, `climate.rearLeftFootwell`, `climate.rearRightFootwell`. Minimum freshness 5000 ms; decoded value in `°C`.

## Errors

Replies use `{ok:false, error:"CODE"}` for invalid requests, unsupported profiles, invalid demand, rate limiting, capacity and expired sessions. No arbitrary ECU/DID reads or vehicle control requests are accepted.
