# DDE 8.32 DPF DID research (unverified on vehicle)

Source: user-provided D83BX7C0.prg and d83bx7c0a(1).prg, 2026-11-09.
PRG strings are XOR 0xF7 encoded. These are metadata entries from the larger PRG; **not yet tested against the vehicle**.

| DID | PRG result | PRG German description | Raw type | PRG factor | Offset |
|---|---|---|---|---|---|
| 44BD | STAT_OELASCHENMASSE_WERT | Oelaschemasse | unsigned int (16-bit) | 0.01525902 | 0 |
| 44BE | STAT_RUSSMASSE_IM_PARTIKELFILTER_WERT | Russmasse | unsigned int (16-bit) | 0.01525902 | 0 |
| 44BF | STAT_STRECKE_SEIT_ERFOLGREICHER_REGENERATION_WERT | Seit der letzten erfolgreichen Regeneration gefahrene Strecke | unsigned long (32-bit) | 1 | 0 |
| 4B2E | STAT_PFLT_LTOTRECSTRT_WERT | Kilometerstand beim Start der DPF-Statistik | unsigned long (32-bit) | 1 | 0 |
| 4B2F | STAT_PFLT_LTOTAVGLDG_WERT | Durchschnittliche Strecke zwischen DPF-Regenerationen | unsigned long (32-bit) | 1 | 0 |
| 4B44 | STAT_PFLT_LAVGDSTRGN_WERT | Durchschnittliche Anzahl an Kilometer waehrend DPF-Regeneration | unsigned long (32-bit) | 1 | 0 |
| 4B54 | STAT_PFLT_CTTOTSUCRGN_WERT | Bitcodierte Information ueber die Anzahl der erfolgreichen Regenerationen | unsigned int (16-bit) | 1 | 0 |
| 4B52 | STAT_PFLT_MSOTRGNAVGSTART_WERT | Durchschnittliche Russmasse beim Start der Regeneration | unsigned int (16-bit) | 0.01 | -327.67 |
| 4B53 | STAT_PFLT_MSOTRGNAVGEND_WERT | Durchschnittliche Russmasse am Ende der Regeneration | unsigned int (16-bit) | 0.01 | -327.67 |

All these entries advertise service `22;2C` in PRG metadata. Read via physical UDS `22 <DID high> <DID low>` first, e.g. `22 44 BE`; a positive response begins `62 44 BE`. A negative response `7F 22 xx` means do not assume DID supported in current ECU/session.

`STATUS_REGENERATION_CSF` job has distinct results `STAT_REGENERATION_ANGEFORDERT_WERT` and `STAT_REGENERATION_LAEUFT_WERT` (0/1). Their direct read-only UDS DIDs are **not yet identified**; do not substitute inferred status.

## Exhaust and DPF pressures (PRG D83BX7C0, decoded 2026-11-12)

Source: `d83bx7c0.prg.strings` metadata entries (`22;2C` service). These are the B57 DDE definitions; verified in car on 2026-12-02 only where stated.

| DID | Symbol | PRG description | Factor | Offset |
|---|---|---|---|---|
| 44EA | Exh_uRawPTrbnUs | raw ADC, pressure before turbine | 0.07629511 | 0 |
| 44EB | Exh_pSensPPFltUs | measured pressure before DPF | 0.03814755 | 500 |
| 44EC | Exh_pSensPPFltDiff | measured differential pressure at DPF | 0.04577707 | -1000 |
| 44ED | Exh_pPFltDiff | differential pressure at DPF | 0.04577707 | -1000 |
| 44EE | Exh_uRawPPFltDiff | raw ADC, differential sensor | 0.07629511 | 0 |
| 44EF | Exh_tPFltUs | temperature before DPF (corrected) | 0.03128099 | -50 |
| 44F0 | Exh_uRawPPFltUs | raw ADC, pressure sensor | 0.07629511 | 0 |
| 44F4 | Exh_pPFltUs | exhaust pressure before DPF | 0.09155413 | 0 |
| 44F8 | Exh_pAdapPPFltDiff | corrected (adapted) differential pressure | 0.04577707 | -1000 |
| 44FE | Exh_pRawAdapPPFltDiff | raw value of the corrected absolute backpressure | 0.04577707 | -1000 |
| 4504 | Exh_pAdapPPFltUs | corrected absolute backpressure of the DPF | not listed | not listed |
| 4506 | Exh_pFltPPFltUs | absolute pressure before DPF (filtered) | not listed | not listed |

In-car 2026-12-02 (B57, engine running): `44ED` = 22085 → 11.0 hPa at idle and 22369 → 23.9 hPa at 2000 rpm; `44F8` = 22019 → 8.0 hPa and 22303 → 20.9 hPa. ISTA 737 absolute was 999/1000 hPa at idle and ~1015 hPa at 2000 rpm, i.e. ambient (~990 hPa) plus `44ED`; `44EB` returned raw 0 in every sample, so the measured absolute channel is not populated on this car.

**Verified absolute pressure:** `4504` and `4506` return 0.1 hPa units (factor 0.1, offset 0), not 1:1:

| Engine | 4504 raw → hPa | 4506 raw → hPa | ISTA 737 |
|---|---|---|---|
| off / idle | 9900 → 990.0 | 9900 → 990.0 | 990 |
| ~2000 rpm | 10160 → 1016.0 | 10150 → 1015.0 | 1015–1016 |

DPF 0.1.104 therefore uses `0x4506` (Exh_pFltPPFltUs) with factor 0.1 for PRESSURE on B57. `44EB` stays in the probe only.

B47 uses the same DDE identifier space. This development implementation shows experimental B47 Detail measurements decoded from the PRG metadata: `0x44F8` (`Exh_pAdapPPFltDiff` ×0.04577707 −1000) for differential pressure, `0x434A` for temperature, `0x44B7` for runtime, `0x44C2` for permission and `0x44C1` for calculated soot. B47 regeneration state remains disabled and the Detail decode is not yet verified in-car. Public DPF Status supports only the four validated B47 Overview values (soot, ash, distance since the last successful regeneration and average distance between regenerations) and does not decode B47 regeneration state, pressure or temperature. B47 absolute pressure is not verified.



Safety: never execute `ABGLEICH_CSF_PROG`, write/IO-control/routine or forced regeneration. Do not enable unrestricted `0x2C` in the MGU read-only transport.

Next: verify physical DDE address via ECU discovery, then request the four overview DIDs individually and capture raw UDS response, refusal or timeout; confirm units against diagnostic output before exposing numbers. The 4B54 count is bit-coded and cannot yet be treated as a plain integer. The PRG does not establish that a full historical list of regeneration events is available.
