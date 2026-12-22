# BMRMODZ Data Tool Diagnostics v0.1.3

Diagnostic MGU OAP application for checking the Data Tool service. Data Tool Diagnostics requires Data Tool `0.1.8` or newer (`0.1.81` in this repository); it never opens TASU or CDS connections itself and uses only the local Unix socket provided by the systemd tool.

## Operation

1. Park securely before running diagnostics.
2. Open the app. The first tab is Info with the development notice.
3. Select Diagnostics and press **Run diagnostics**. This sends only allowlisted read-only operations to Data Tool. Nothing runs automatically.
4. On Results, review individual PASS/FAIL/SKIP states. Missing tool, module or configuration produces an explicit failure or skip.
5. Press **Send report** to POST the sanitized JSON to the configured LAN report receiver (`http://192.168.0.10/bmrmodz.php`). The receiver returns an anonymous report ID. The LAN transport is unencrypted; use only on a trusted isolated network and never expose it publicly.
6. Press **Export report** to save the sanitized JSON in the app data folder and show a QR code carrying a compact summary. Full JSON is available from the app data directory.

## Scope

- Service startup and socket API checks.
- Passive SOME/IP module, catalog and configuration checks; isolated module load.
- Read-only DDE `22 44BB`, EGS `22 6000`, IHKA `22 D8D7`, BDC `22 D074` and ACSM `22 4053` checks.
- CDS `statusEngineTemperature` and `statusEngineSpeed2` via the isolated Data Tool worker.
- No write/routine controls and no autonomous background polling.

A PASS means a matching response was seen, not that the decoded vehicle value is correct. The report contains no raw UDS bytes, VIN, VO/FA, GPS coordinates or secrets. Actual vehicle operation and display require in-car confirmation; run tests only while stationary.
