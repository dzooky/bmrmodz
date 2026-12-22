# BMRMODZ Data Tool v0.1.81

Read-only, on-demand vehicle data service for BMRMODZ MGU applications. Data Tool owns shared vehicle data acquisition, scheduling, deduplication and validated cached values; applications declare only the named data and freshness they need.

Data Tool requires the external MGU Store dependencies `iteriodev-comfort >= 0.6.3` and `mgu-deploy >= 0.7.11`. It is used by OSA 0.2.78, DPF Status 0.1.117 and Data Tool Diagnostics 0.1.3.

## Runtime

- The service starts a local Unix socket at `/run/bmrmodz-data-tool/ctl.sock` and performs no ECU reads at startup.
- Diagnostic reads use only preapproved UDS `0x22` ECU/DID combinations in `profiles.js`; the service does not send writes or control services.
- One shared queue serialises reads, coalesces concurrent identical requests and uses a short validated cache. Negative responses are not cached.
- Applications use the versioned public API described in [API.md](API.md): `apiHello`, `catalog`, `demand`, `snapshot` and `release`, with separate `cds`, `egs` and `ihka` scopes.
- DPF data controls its foreground demand lease and freshness; DPF B57 uses 14 named fields and DPF B47 uses four Overview fields. OSA uses the CDS and EGS scopes for engine and transmission values.
- Data Tool never activates CDS configuration or registers BMW SOME/IP ACLs.

## Package

`component.json` declares the packaged files and the `bmrmodz-data-tool.service` unit. During MGU Store installation the service runs from `/var/opt/bmrmodz-data-tool/current` and keeps tool state under `/var/opt/bmrmodz-data-tool`.

## Testing

Run the offline service and public API regression checks from the repository root:

```sh
node tools/data-tool/test.js
node tools/data-tool/public-api.test.js
node tools/data-tool/public-runtime.test.js
node tools/data-tool/public-cds.test.js
node tools/data-tool/dpf-compat.test.js
node tools/data-tool/health-startup.test.js
```
