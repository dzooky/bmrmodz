<p align="center">
  <img src="https://raw.githubusercontent.com/dzooky/bmrmodz/main/docs/brmodz_logo_github.png" alt="BMRMODZ logo" width="220">
</p>

<h1 align="center">BMRMODZ — Data Provider</h1>

<p align="center">
  <a href="https://www.instagram.com/bmrmodz">Instagram</a>
  ·
  <a href="https://www.facebook.com/profile.php?id=61590181470490">Facebook</a>
  ·
  <a href="https://ko-fi.com/bmrmodz">Ko-Fi</a>
</p>


## Description

Background system application for BMW iDrive 7 and iDrive 8 that provides native vehicle data and controlled vehicle operations to compatible BMRMODZ applications. Runs automatically in the background and exposes a secure local communication interface for accessing vehicle information and supported Climate Comfort functions. Requires no user interaction or configuration.

## Features

- **Automatic Startup** – Starts automatically with the MGU and runs in the background without requiring user interaction.
- **Native Vehicle Data** – Provides compatible BMRMODZ applications with access to supported native vehicle data.
- **Climate Comfort Integration** – Exposes supported Climate Comfort functions, including steering-wheel heating control.
- **Secure Local Communication** – Provides a private local communication interface for authorized BMRMODZ components.
- **Controlled Vehicle Operations** – Exposes only explicitly supported vehicle operations, without allowing arbitrary vehicle commands.
- **No User Configuration** – Requires no user settings or manual interaction.

## Prerequisites

| Dependency | Min. Version |
|---|---:|
| iDrive7 Renderd | 2.1.19 |
| MGU Inputgate | 1.2.1 |
| BMRMODZ Data Tool | 0.1.81 |

## Workflow

```mermaid
flowchart TD
    A([MGU Startup]) --> B[Data Provider autostart]
    B --> C[Initialize headless runtime]
    C --> D[Start secure local Unix socket]
    D --> E([Wait for authorized requests])

    E --> F[Background Tool connects]
    F --> G{Request type?}

    G -->|Vehicle data| H[Provide supported vehicle data]
    G -->|Climate Comfort| I[Execute validated operation]

    H --> E
    I --> E
```
node apps/data-native-provider/manifest.test.js
```
