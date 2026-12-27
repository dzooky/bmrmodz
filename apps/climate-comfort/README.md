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
    A([Vehicle Startup]) --> B[Background Tool starts Climate Comfort]
    B --> C{Application enabled?}

    C -->|No| Z([Wait for next startup])
    C -->|Yes| D[Load configuration]

    D --> E[Read vehicle equipment and sensor data]
    E --> F[Evaluate configured comfort functions]

    F --> G{Function supported?}
    G -->|No| P[Skip function]
    G -->|Yes| H{Temperature condition met?}

    H -->|No| P
    H -->|Yes| I{Seatbelt secured?}

    I -->|Yes| J[Activate configured comfort level]
    I -->|No| K[Wait for seatbelt or configured timeout]

    K --> L{Activation conditions still valid?}
    L -->|Yes| J
    L -->|No| P

    J --> M{More functions to process?}
    P --> M
    M -->|Yes| F
    M -->|No| Z
```

## Screenshots
