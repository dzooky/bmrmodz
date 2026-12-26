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

Background application update manager for BMW iDrive 7 and iDrive 8. Works with the BMRMODZ Background Tool to check configured MGU Store repositories in the background for available updates, notify users when updates are available, and optionally install them automatically and restart the head unit, with KOMBI and HUD notifications where supported. Includes an information screen showing background update status and configurable update and notification settings.

## Features

- **Background Update Checks** – Automatically checks configured MGU Store repositories for available app updates without requiring user interaction.
- **Automatic Update Notifications** – Notifies the driver when updates are available, with support for KOMBI and HUD notifications.
- **Automatic Installation** – Optionally installs available updates automatically.
- **Automatic MGU Restart** – Optionally restart MGU (if needed) but only if transmission is in P.
- **Update Status Overview** – Displays background update status and available updates.
- **Configurable Notifications** – Allows users to enable or disable notifications and select supported notification destinations.
- **Simple Settings** – Provides straightforward controls for managing background updates, notifications and automatic installation.

## Prerequisites
<table>
<tr>
<td valign="top">

**BMRMODZ Tools**

| Tool | Min. Version |
|---|---:|
| Background Tool | 0.3.16 |
| Notification Tool | 0.3.5 |
| Car Equipment | 0.1.5 |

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
