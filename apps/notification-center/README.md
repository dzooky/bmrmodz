<p align="center">
  <img src="https://raw.githubusercontent.com/dzooky/bmrmodz/main/docs/brmodz_logo_github.png" alt="BMRMODZ logo" width="220">
</p>

<h1 align="center">BMRMODZ — Notification Center</h1>

<p align="center">
  <a href="https://www.instagram.com/bmrmodz">Instagram</a>
  ·
  <a href="https://www.facebook.com/profile.php?id=61590181470490">Facebook</a>
  ·
  <a href="https://ko-fi.com/bmrmodz">Ko-Fi</a>
</p>

## Description

Central notification management application for supported BMRMODZ applications. Notification Center stores per-application KOMBI and HUD notification settings in Background Tool and provides the opt-in activation telemetry consent setting. It also shows the current vehicle equipment and background service status on the Info screen.

## Features

- **Central Notification Settings** – Configures KOMBI and HUD target availability and display duration independently for each supported application.
- **Supported Applications** – Manages settings for OSA, DPF Status, App Update Manager and Repo Explorer.
- **Equipment-Aware Tabs** – Cluster and HUD tabs are shown only when supported by the vehicle equipment reported by Background Tool.
- **Opt-in Telemetry Consent** – Activation telemetry is disabled by default. The Telemetry screen lets the user enable or disable consent; this version only keeps local counters in Background Tool and does not upload them.
- **Multilingual Interface** – Supports multiple languages, including automatic iDrive language selection.

## Prerequisites

<table>
<tr>
<td valign="top">

**BMRMODZ Tools**

| **Tool**          | **Min. Version** |
| ----------------- | ---------------- |
| Background Tool   | 0.3.25           |

</td>
<td valign="top">

**External Tools**

| **Tool**        | **Min. Version** |
| --------------- | ---------------- |
| iDrive7 Renderd | 2.1.19           |
| MGU Inputgate   | 1.2.1            |
</td>
</tr>
</table>

## Notes

- Notification Center requires Background Tool to manage notification settings and telemetry consent.
- Displaying notifications through the native BMW Notification Center has not been verified in a vehicle in this release.
