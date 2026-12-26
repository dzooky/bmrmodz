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


# Data Provider v0.1.7

Data Provider is an autostart MGU OAP companion for compatible BMRMODZ applications. It exposes a private, owner-only local Unix socket (`data/bmrmodz-cc-native.sock`) used by Background Tool's Climate Comfort native adapter. The app has no user-visible configuration and its screen only explains that it runs in the background.

## Runtime

- Autostart app (`mguAppStartType: autostart`); headless bootstrap starts the local bridge before `mgu.run`.
- Requires external MGU Store dependencies `idrive7-renderd >= 2.1.19` and `mgu-inputgate >= 1.2.1`, plus BMRMODZ Data Tool `>= 0.1.81`.
- Signals declared in `app.json` provide only the read-only vehicle data and bounded Climate Comfort operations required by Background Tool:
  - vehicle condition and drive selector state,
  - steering-wheel heating state and the validated `requestHeating` operation,
  - front/rear seat-belt contact reads through TASU,
  - iDrive display language.
- The local socket is mode `0600`; no network listener, arbitrary vehicle write or user settings are exposed.

## Package and tests

`component`-style MGU Store packaging is provided by the standard Repo Tree `apps/*` build. Tests:

```sh
node apps/data-native-provider/bridge.test.js
node apps/data-native-provider/climate-control.test.js
node apps/data-native-provider/front.test.js
node apps/data-native-provider/headless.test.js
node apps/data-native-provider/manifest.test.js
```
