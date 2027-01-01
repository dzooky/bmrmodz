<p align="center">
  <img src="https://raw.githubusercontent.com/dzooky/bmrmodz/main/docs/brmodz_logo_github.png" alt="BMRMODZ logo" width="220">
</p>

<h1 align="center">BMRMODZ — App Update Manager</h1>

<p align="center">
  <a href="https://www.instagram.com/bmrmodz">Instagram</a>
  ·
  <a href="https://www.facebook.com/profile.php?id=61590181470490">Facebook</a>
  ·
  <a href="https://ko-fi.com/bmrmodz">Ko-Fi</a>
</p>

## Description

Background application update manager for BMW iDrive 7 and iDrive 8. Works with the BMRMODZ Background Tool to check configured MGU Store repositories for available app updates, notify users when updates are available, and optionally install them automatically. Automatic installation and automatic MGU restart are controlled independently. When automatic restart is enabled and an update requires a restart, the head unit is restarted only after the vehicle is confirmed to be in Park (P). Includes an information screen showing background update status and configurable update and notification settings.

## Features

- **Simple Settings** – Provides straightforward controls for managing background updates.
- **Background Update Checks** – Automatically checks configured MGU Store repositories for available app updates without requiring user interaction.
- **Automatic Equipment Detection** – Uses vehicle equipment reported by Background Tool and adapts available settings accordingly.
- **User Notifications** – Notifies the driver about update availability and installation status, with support for KOMBI and HUD notifications.
- **Notification Center Integration** – Allows users to switch notifications on or off, while notification targets and display duration are managed centrally in BMRMODZ Notification Center.
- **Automatic Installation** – Automatically installs available updates when enabled.
- **Automatic MGU Restart** – Restarts the MGU when required and enabled, but only when the transmission is in Park (P).

## Prerequisites
<table>
<tr>
<td valign="top">

**BMRMODZ Tools**

| Tool | Min. Version |
|---|---:|
| Background Tool | 0.3.26 |
| Notification Tool | 0.3.6 |

</td>
<td valign="top">

**External Tools**

| Tool | Min. Version |
|---|---:|
| iDrive7 Renderd | 2.1.19 |
| MGU Inputgate | 1.2.1 |
</td>
</tr>
</table>

## Workflow

```mermaid
flowchart TD
    A([Vehicle Wake-up]) --> B[Background Tool starts update cycle]
    B --> C[Load configured MGU Store repositories]
    C --> D[Check repositories for app updates]
    D --> E{Updates available?}

    E -->|No| F([Wait for next cycle])
    E -->|Yes| G[Update available apps status]

    G --> H{Automatic installation enabled?}
    H -->|No| I[Notify driver about available updates]
    I --> F

    H -->|Yes| J[Notify driver and start installation]
    J --> K[Install available updates]
    K --> L{Installation successful?}

    L -->|No| M[Notify driver about installation failure]
    M --> F

    L -->|Yes| N{MGU restart required?}
    N -->|No| O[Notify driver about completion]
    O --> F

    N -->|Yes| P{Automatic restart enabled?}
    P -->|No| Q[Notify driver - restart required]
    Q --> F

    P -->|Yes| R{Vehicle in P?}
    R -->|No| S[Notify driver - waiting for P]
    S --> T([Wait for next wake or boot cycle])
    T --> R

    R -->|Yes| U[Confirm gear position P]
    U --> V[Notify driver - MGU restarting]
    V --> W[Restart MGU]
    W --> F
```

## Screenshots 
![App Update Manager - Info card](https://raw.githubusercontent.com/dzooky/bmrmodz/main/docs/aum/aum-info.png)
![App Update Manager - Settings](https://raw.githubusercontent.com/dzooky/bmrmodz/main/docs/aum/aum-settings.png)
