<p align="center">
  <img src="docs/brmodz_logo_github.png" alt="BMRMODZ logo" width="220">
</p>

<h1 align="center">BMRMODZ — BMW MGU Apps</h1>

<p align="center">
  <a href="https://www.instagram.com/bmrmodz">Instagram</a>
  ·
  <a href="https://www.facebook.com/profile.php?id=61590181470490">Facebook</a>
  ·
  <a href="https://ko-fi.com/bmrmodz">Ko-Fi</a>
</p>

Independent repository for BMRMODZ's custom BMW MGU / iDrive 7 applications. I test these apps in an emulator and on my own BMW G31 LCI. The apps are developed for European-specification BMW vehicles and include AI-generated translations into 20 languages. On first launch, the apps detect the iDrive system language and automatically select it.

## BMRMODZ takes a different approach

Our apps aren't just for BMW enthusiasts. They're also designed for everyday drivers, helping them enjoy their cars and every journey.

We created these apps because we felt something was missing. We wanted to make everyday driving easier and more enjoyable, while making sure our apps never get in your way or become a distraction.

**Because your BMW is about the joy of driving — not the apps.**

## Built for Everyday Use. Designed to Work in the Background

Many BMW drivers only open their iDrive apps occasionally. They explore them a few times, but eventually forget about them and stop using them.

Our applications are designed to become part of your daily driving experience. Instead of requiring you to constantly open apps and check information, supported applications work quietly in the background, keeping an eye on your vehicle and letting you know when something needs your attention.

You don't have to remember to open an app, check vehicle information or keep an eye on things yourself. The applications do the work for you.

Whether it's monitoring engine temperatures, tracking DPF status, managing vehicle comfort or notifying you about relevant events, BMRMODZ brings useful features together to make your driving experience easier and more enjoyable.

**Less time managing apps. More time enjoying the drive.**

## Stay connected with us
If you enjoy our work, stay connected with us on our social media channels, <a href="https://www.instagram.com/bmrmodz">Instagram</a> and <a href="https://www.facebook.com/profile.php?id=61590181470490">Facebook</a>.

There are many ways you can support BMRMODZ. You can try our apps, share your ideas for new useful features, or help us improve by reporting bugs whenever you find them. You'll find the relevant QR codes directly in our apps.

And if you really enjoy what we do and would like to support the project financially, you can also "buy us a coffee" through <a href="https://ko-fi.com/bmrmodz">Ko-Fi</a>. Every bit of support helps us keep improving and developing new apps for the BMW community.

**Thank you for being part of BMRMODZ!**


## Applications

![BMRMODZ applications](docs/bmrmodz_apps.png)

- **App Update Manager (AUM) 0.2.7** — Background application update manager for BMW iDrive 7 and iDrive 8. Works with the BMRMODZ Background Tool to check configured MGU Store repositories in the background for available updates, notify users when updates are available, and optionally install them automatically and restart the head unit, with KOMBI and HUD notifications where supported. Includes an information screen showing background update status and configurable update and notification settings.

- **Oil Service Assistant (OSA) 0.2.86** — An independent BMW MGU application for monitoring engine oil, engine coolant and transmission oil temperatures during service procedures.

  - **Engine warm-up:** Monitors engine oil and coolant temperatures, displays live estimates for reaching the selected target temperatures, and compares the current warm-up with previous sessions under similar starting conditions.
  - **Transmission temperature:** Monitors transmission oil temperature and records warm-up and cool-down times to provide useful service-temperature information.
  - **Local history:** OSA records starting temperatures, outside temperature and the time taken to reach target temperatures. Transmission warm-up and cool-down observations are recorded as well. This history is stored locally on the BMW head unit and is used for historical comparisons; it is not uploaded to a cloud service.
  - **Live estimates:** Estimates are based on current temperature trends and driving conditions, while the locally stored history provides a reference from comparable previous sessions.
![Oil Service Assistant engine view](docs/osa/osa_engine.png)

- **DPF Status 0.1.129** — Read-only diesel particulate filter monitor for BMW iDrive 7. Supports B57 and B47 DDE units. B57 shows soot and ash mass, regeneration distances and status, pressure before DPF (0x4506, 0.1 hPa), regeneration count and total time, and the supported Detail measurements. B47 shows validated Overview values and experimental Detail measurements; B47 regeneration state is not decoded.
![DPF Status overview](docs/dpf/dpf-status_overview.png)

- **Notification Center 0.2.12** — Central notification management for BMRMODZ applications. Configures per-application KOMBI and HUD notification targets and display duration for supported apps, and provides the opt-in activation telemetry consent setting. Telemetry is disabled by default and this version only maintains local counters in Background Tool without uploading them.

- **Repo Explorer 0.6.23** — Explore and install applications from curated MGU repositories. Browses application repositories, discovers available applications, checks repository availability, supports category filtering and sorting, and hands installation to the MGU Store updater. Includes a Recommend repo page for submitting a repository suggestion.

- **Climate Comfort 0.1.73** — A BMW MGU application for convenient control of vehicle comfort features directly from the iDrive display. Provides dedicated controls for front and rear climate comfort, seat heating and steering wheel heating, depending on vehicle equipment. Uses the shared BMRMODZ Car Equipment component to identify supported vehicle features and avoid displaying unavailable controls; Data Tool supplies foreground temperatures and Background Tool executes the automatic climate rules from settings published by the app.

![Climate Comfort – Front](docs/cc/climate-comfort_front.png)

- **Data Native Provider 0.1.7** — Autostart companion for Climate Comfort and Background Tool that exposes the owner-only local bridge for vehicle condition, selector state, seat-belt inputs and bounded steering-wheel heating operations.

- **Spritmonitor (in development) 0.1.45** — A third-party BMW iDrive 7 app for Spritmonitor.de, designed to log fuel and AdBlue fill-ups directly from the car.

## Head-unit tools

The repository also provides the BMRMODZ tools that BMRMODZ apps use: **Car Equipment 0.1.5**, **Background Tool 0.3.26**, **Notification Tool 0.3.7** and **Data Tool 0.1.81**. They are registered in `mgu-repo.json` and resolved through MGU Store together with the apps that require them. External dependencies such as `idrive7-renderd`, `mgu-inputgate`, `iteriodev-comfort` and `mgu-deploy` are not redistributed here; MGU Store installs them from their own sources.

## Build

The repository follows the MGU Store repository format in `mgu-repo.json`.

The repository is configured for **mgu-store** to build its apps on the head unit.
The Store supplies the BMW SDK donor and links the SDK into each app during its
source build. The build script therefore omits `node_modules/oap-sdk` from the
published package; BMW's SDK is not redistributed.

For a standalone local build (outside mgu-store), the SDK must first be extracted
from an app on your own head unit with:

```sh
node kit/tools/extract_sdk.js /path/to/app.js
python3 kit/tools/build.py osa
```

Keep the generated `oap-sdk/` directory local; it is intentionally not committed.

## Credits and licensing

The shared MGU runtime, build tooling and renderer are carried over from the MIT-licensed MGU Custom Apps project. See [LICENSE](LICENSE) and the renderer licenses in `kit/renderd/prebuilt/`.

Only the files required for BMRMODZ applications are included; unrelated apps from the source repository are not copied.
