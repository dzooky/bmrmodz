<p align="center">
  <img src="https://raw.githubusercontent.com/dzooky/bmrmodz/main/docs/brmodz_logo_github.png" alt="BMRMODZ logo" width="220">
</p>

<h1 align="center">BMRMODZ — Climate Comfort</h1>

<p align="center">
  <a href="https://www.instagram.com/bmrmodz">Instagram</a>
  ·
  <a href="https://www.facebook.com/profile.php?id=61590181470490">Facebook</a>
  ·
  <a href="https://ko-fi.com/bmrmodz">Ko-Fi</a>
</p>

## Description

Climate Comfort is a BMW iDrive 7 application that automatically manages seat heating, seat ventilation and steering wheel heating at vehicle startup, based on vehicle conditions and configured temperature targets. It adapts its operation to the vehicle's detected equipment, supporting front and rear seats as well as heated steering wheels where available. This allows the vehicle to automatically activate the appropriate comfort features at startup without requiring manual adjustments on every journey.

## Features

- **Automatic Startup Activation** – automatically activates configured comfort features when the vehicle starts.
- **Automatic Equipment Detection** – detects installed vehicle equipment and adapts available controls accordingly.
- **Seat Heating Control** – configurable heating temperature and level for supported front and rear seats.
- **Seat Ventilation Control** – configurable ventilation temperature and level for supported front and rear seats.
- **Steering Wheel Heating** – automatic heating with configurable temperature.
- **Temperature-Based Control** – uses inside or outside temperature readings as configurable activation sources.
- **Seat Synchronization** – synchronize front seat settings or apply them to all supported seats.
- **Configurable Seatbelt Check** – set the delay before checking seatbelt status.
- **Vehicle-Specific Adaptation** – takes vehicle configuration and steering wheel position into account.

## Prerequisites
<table>
<tr>
<td valign="top">

**BMRMODZ Tools**

| **Tool**          | **Min. Version** |
| ----------------- | ---------------- |
| Background Tool   | 0.3.16           |
| Car Equipment     | 0.1.5            |
| Data Tool         | 0.1.81           |

</td>
<td valign="top">

**External Tools**
| **Tool**              | **Min. Version** |
| --------------------- | ---------------- |
| iDrive7 Renderd       | 2.1.19           |
| MGU Inputgate         | 1.2.1            |
| Data Native Provider  | 0.1.7            |
</td>
</tr>
</table>

## Workflow

```mermaid
flowchart TD
    A([Vehicle Startup]) --> B[Background Tool starts activation cycle]
    B --> C{Climate Comfort enabled?}

    C -->|No| Z([Wait for next startup])
    C -->|Yes| D[Read engine data]

    D --> E{Engine data fresh and valid?}
    E -->|No| D
    E -->|Yes| F{Engine running - RPM >= 300?}

    F -->|No| D
    F -->|Yes| G[Start 60-second activation window]

    G --> H[Load vehicle equipment and configured settings]
    H --> I[Select next supported comfort function]
    I --> J{More functions available?}

    J -->|No| Z
    J -->|Yes| K[Read configured temperature source]

    K --> L{Temperature condition met?}
    L -->|No| I
    L -->|Yes| M{Function already active or pending?}

    M -->|Yes| I
    M -->|No| N[Check driver or passenger seatbelt]

    N --> O{Seatbelt secured?}
    O -->|No| P[Wait and check seatbelt repeatedly]
    P --> Q{Activation conditions still valid?}

    Q -->|No| I
    Q -->|Yes| O

    O -->|Yes| R[Recheck activation conditions]
    R --> S{Within activation window and conditions valid?}

    S -->|No| I
    S -->|Yes| T[Activate configured comfort function]

    T --> U{Activation successful?}
    U -->|Yes| V[Mark function as completed]
    U -->|No| W[Schedule another attempt]

    V --> I
    W --> I
```

## Screenshots
