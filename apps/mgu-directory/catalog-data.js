'use strict';

// Bundled development catalog for Repo Explorer.
//
// SAMPLE DATA ONLY: this offline catalog is not a live catalog, is not read
// from any server and is not connected to MGU Updater or repository discovery.
// The entries below use real metadata from the BMRMODZ DEV workspace as
// realistic examples for Stage 3; curated production data replaces them later.

module.exports = {
  schemaVersion: 1,
  development: true,
  repositories: [
    {
      key: 'bmrmodz-dev',
      type: 'github',
      repo: 'dzooky/bmrmodz',
      channel: 'branch:main',
      title: 'BMRMODZ',
      description: 'Independent repository for BMRMODZ\'s custom BMW MGU / iDrive 7 applications. I test these apps in an emulator and on my own BMW G31 LCI. The apps are developed for European-specification BMW vehicles and include AI-generated translations into 20 languages. On first launch, the apps detect the iDrive system language and automatically select it.',
      updatedAt: '2026-12-28T07:48:53Z',
      labels: ['app', 'root_tool', 'changes_car', 'internet', 'car_tested'],
      categories: ['driving_data_diagnostics', 'vehicle_functions', 'instrument_cluster_hud']
    },
    {
      key: 'robertnisipeanu-idrive-apps',
      type: 'github',
      repo: 'robertnisipeanu/idrive-apps',
      channel: 'branch:main',
      title: 'iDrive Apps',
      description: 'A collection of applications and native system components for BMW iDrive 7 and iDrive 8 head units (MGU). Includes navigation map integration for the instrument cluster and head-up display, shared rendering infrastructure, and tools for extending the BMW infotainment experience.',
      labels: ['app', 'root_tool', 'changes_car', 'car_tested'],
      categories: ['instrument_cluster_hud']
    },
    {
      key: 'bimmer-lab-apps',
      type: 'github',
      repo: 'bimmer-lab/apps',
      channel: 'branch:main',
      title: 'Bimmer Lab Apps',
      description: 'A collection of custom applications for BMW iDrive 7 (MGU), focused on instrument cluster themes and head-up display customization. Includes Cluster Themes with multiple dashboard designs and HUD Widgets for displaying vehicle data, shift indicators, temperatures, boost and navigation guidance. Built on the MGU App Kit and distributed through the MGU Store.',
      labels: ['app', 'changes_car', 'unknown_test'],
      categories: ['instrument_cluster_hud']
    },
    {
      key: 'isaakbruno2-carplay-map-cluster',
      type: 'github',
      repo: 'isaakbruno2/carplay-map-cluster',
      channel: 'branch:main',
      title: 'CarPlay Map Cluster',
      description: 'Mirrors Apple CarPlay navigation maps (Waze, Google Maps and Apple Maps) from the central display to the BMW iDrive 7 instrument cluster. Includes an in-car toggle application and a background producer for capturing, processing and rendering the map.',
      labels: ['app', 'root_tool', 'changes_car', 'unknown_test'],
      categories: ['instrument_cluster_hud']
    },
    {
      key: 'penguindukeydauto-idrive7-evahud',
      type: 'github',
      repo: 'PenguinDukeYDAuto/idrive7-EVAHUD',
      channel: 'branch:main',
      title: 'EVA HUD',
      description: 'NERV-inspired BMW iDrive 7 HUD and instrument cluster application with customizable driving-mode layouts, diagnostic data displays, graphical alerts and integrated cluster-render support. Supports HUD-only, instrument-cluster-only and combined display modes. Designed for BMW iDrive 7 / MGU; layouts were calibrated on a BMW M440i and compatibility with other vehicle models is not established (including G31/B57, not tested). It uses an external cluster-render service, declares engine diagnostics as read-only, does not include required fonts or a built .mgu package, and MatissePro requires a separate commercial font licence; some full-panel layouts may affect the availability of the BC area.',
      labels: ['app', 'changes_car', 'car_tested'],
      categories: ['instrument_cluster_hud']
    },
    {
      key: 'cruzen991-cluster',
      type: 'github',
      repo: 'cruzen991/Cluster',
      channel: 'branch:main',
      title: 'ARC Cluster',
      description: 'Custom BMW iDrive 7 instrument cluster application featuring a large central tachometer, speed and gear display, engine and vehicle data readouts, shift lights and customizable driving-mode layouts. Includes Arc and Half Moon layouts, multiple backgrounds, boost visualization and safety mechanisms for releasing the display back to the original BMW cluster. The repository also contains a separate TurnCamera application and supporting rendering components. Uses cluster-render to draw custom graphics on the cluster panel. Developed and tested by its author on a BMW G20 M340i; compatibility with other BMW models, including G31, is not established.',
      labels: ['app', 'root_tool', 'changes_car', 'car_tested'],
      categories: ['instrument_cluster_hud']
    },
    {
      key: 'sergshamiryan-mgu-gear-cluster',
      type: 'github',
      repo: 'sergshamiryan/mgu-gear-cluster',
      channel: 'branch:main',
      title: 'Gear on Cluster',
      description: 'BMW iDrive 7 application that displays the currently engaged transmission gear (D1–D8, R, N, P) on the instrument cluster or HUD. Supports configurable position, size, colour and display target, with a fallback gear estimation based on engine RPM and vehicle speed. Uses the external cluster-render service and includes an on-unit source build workflow. Developed for BMW G20; compatibility with other models has not been verified.',
      labels: ['app', 'root_tool', 'changes_car', 'not_car_tested'],
      categories: ['instrument_cluster_hud']
    },
    {
      key: 'justanotherpu-waze-hud',
      type: 'github',
      repo: 'JustAnotherPU/waze-hud',
      channel: 'branch:main',
      title: 'Waze HUD',
      description: 'Waze HUD for BMW iDrive 7 displays Waze turn-by-turn guidance using BMW\'s native head-up display and streams CarPlay or Android Auto navigation maps to the instrument cluster. Includes native CarPlay and Android Auto patching, HUD guidance integration, persistent turn information, diagnostics and rollback support. Requires a compatible MGU, instrument cluster coding and specific software versions. Tested on BMW X5 G05; compatibility with other models is not established. Requires cluster-render and conflicts with Waze on Cluster from robertnisipeanu/idrive-apps because both solutions patch CarPlay; compatibility with G31 is unconfirmed.',
      labels: ['app', 'root_tool', 'changes_car', 'car_tested'],
      categories: ['instrument_cluster_hud']
    },
    {
      key: 'vizualyse-idrive-apps',
      type: 'github',
      repo: 'Vizualyse/idrive-apps',
      channel: 'branch:main',
      title: 'Vizualyse iDrive Apps',
      description: 'A collection of experimental applications and native tools for BMW iDrive 7 (MGU). Includes Cast for streaming phone content to the instrument cluster, HUD and media console; Chromium for browser content; Cluster Themes for custom instrument cluster layouts; Moonlight for PC game streaming; and Steam for running PC games on the head unit. Includes shared platform modules, rendering integrations and experimental CarPlay cluster-map support. Several components are bench-tested, while real-vehicle compatibility and testing vary by application. Cluster Themes has author-reported real-car testing with further features still awaiting verification; Cast, Chromium, Moonlight and Steam have significant bench development and testing, and not every feature is car-tested. No specific BMW model compatibility is claimed.',
      labels: ['app', 'root_tool', 'changes_car', 'car_tested'],
      categories: ['instrument_cluster_hud']
    },
    {
      key: 'impossible43-vlad-mgu-apps',
      type: 'github',
      repo: 'Impossible43/vlad-mgu-apps',
      channel: 'branch:main',
      title: 'Vlad MGU Apps',
      description: 'Experimental BMW iDrive 7 application that mirrors the existing CarPlay Dashboard map to the instrument cluster using cluster-render. Automatically detects the Dashboard layout, crops and scales the map, and hides output when incompatible screens are detected. Supports configurable map sizing and persistent view presets. Does not patch BMW\'s CarPlay executable or create a separate video stream. Starts disabled after every head-unit boot and automatically hides output on incompatible screens. Requires cluster-render >= 0.3.7, mgu-deploy >= 0.7.0, app-privacy >= 0.1.0 and its own vlad-carplay-mirror native service. Tested on BMW G20 upstream; compatibility with other vehicles, including G31, remains unconfirmed. Version 0.1.0 was tried on BMW X3 G01 with capture/output working but incorrect detection and scaling; 0.1.3 still requires real-car confirmation on that vehicle, and no BMW emulator validation was performed.',
      labels: ['app', 'root_tool', 'changes_car', 'not_car_tested'],
      categories: ['instrument_cluster_hud']
    },
    {
      key: 'noth4m4d-mgu-hamadstools',
      type: 'github',
      repo: 'noth4m4d/mgu-hamadstools',
      channel: 'branch:main',
      title: 'Hamad\'s MGU Tools',
      description: 'Applications for BMW iDrive 7 (MGU). AirPlay mirrors an iPhone screen to the central display; sound stays on Bluetooth, and the display can be restricted to parked use. AirPlay uses its own receiver and the GPU renderer from the idrive7-apps kit. Waze Cards shows Waze navigation and arrival cards, or the Waze map, on the instrument cluster while Waze guides through CarPlay; it uses cluster-render >= 0.3.10. Both applications have their own native background services. Compatibility with specific BMW models is not confirmed. AirPlay is licensed under GPL-3.0-or-later; Waze Cards is MIT.',
      labels: ['app', 'root_tool', 'changes_car', 'not_car_tested'],
      categories: ['media_streaming', 'instrument_cluster_hud']
    },
    {
      key: 'cauliflowermossgrape-idrive7-apps',
      type: 'github',
      repo: 'cauliflowermossgrape/idrive7-apps',
      channel: 'branch:main',
      title: 'iDrive Custom Apps',
      description: 'Independent collection of iDrive 7 / MGU applications and the MGU App Kit, using the repository\'s own mgu-renderd GPU renderer with a PNG fallback; most app manifests also declare ID8 support. Includes live vehicle data and diagnostics (M Vitals, Live Data, Fault Scanner, Service, Warm-Up), performance tools (Drag Timer, Virtual Dyno, Brake Test, G-Force, Redline), electric and hybrid data (eDrive), vehicle configuration (Ambient config, Engine Config, Transmission Config, Flex Fuel) and Doom for parked use. Some apps send vehicle commands, while the bundled GPU renderer and controller gate are native helpers installed with the apps rather than separate user applications. The author reports real-car testing and logs; several features and experimental apps remain unverified, and independent verification on this vehicle is not established. Original code is MIT-licensed; Doom and third-party components have separate licenses.',
      labels: ['app', 'root_tool', 'changes_car', 'car_tested'],
      categories: ['driving_data_diagnostics', 'vehicle_functions', 'games', 'instrument_cluster_hud']
    },
    {
      key: 'namelsmissing-mgu-apps',
      type: 'github',
      repo: 'NamelsMissing/mgu-apps',
      channel: 'branch:main',
      title: 'MGU Apps',
      description: 'A collection of applications and native helper components for BMW iDrive 7 (MGU), covering vehicle comfort, diagnostics, cluster customization, multimedia, audio, lighting and developer tools. Applications are distributed and updated through MGU Store.',
      labels: ['app', 'root_tool', 'changes_car', 'internet', 'car_tested'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']
    },
    {
      key: 'aurelmarius-bmw-apps',
      type: 'github',
      repo: 'aurelmarius/bmw-apps',
      channel: 'branch:main',
      title: 'BMW Apps',
      description: 'Custom applications for BMW iDrive 7 (MGU), including PHEV engine monitoring, hybrid driving cost analysis, steering wheel heating, AirPlay screen mirroring and IPTV playback. Includes native helper services and integration with MGU Store.',
      labels: ['app', 'root_tool', 'changes_car', 'internet', 'car_tested'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']
    },
    {
      key: 'arefahmad-idrive7-apps',
      type: 'github',
      repo: 'arefahmad/idrive7-apps',
      channel: 'branch:main',
      title: 'iDrive 7 Apps',
      description: 'Custom applications and development tools for BMW iDrive 7 (MGU), covering vehicle diagnostics, driving data, instrument cluster customization, ambient lighting, multimedia, climate control and vehicle management. Includes a custom MGU application kit, simulator and developer utilities.',
      labels: ['app', 'root_tool', 'changes_car', 'internet', 'car_tested'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']
    },
    {
      key: 'pinguinooo-idrive7-apps',
      type: 'github',
      repo: 'pinguinooo/idrive7-apps',
      channel: 'branch:main',
      title: 'iDrive 7 Apps',
      description: 'Custom applications for BMW iDrive 7 (MGU), including performance displays, engine monitoring, instrument cluster customization, online multimedia and vehicle log collection. Features a customized MGU App Kit, native helper services, crash protection and an extensive testing infrastructure.',
      labels: ['app', 'root_tool', 'changes_car', 'internet', 'car_tested'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']
    },
    {
      key: 'justanotherpu-mgu-apps',
      type: 'github',
      repo: 'JustAnotherPU/mgu-apps',
      channel: 'releases',
      title: 'MGU System Tools',
      description: 'System monitoring and networking tools for BMW iDrive 7 (MGU), including iDrive resource monitoring, a WireGuard-based SOCKS5 network tunnel and a standalone Node.js 22 runtime for background services.',
      labels: ['app', 'root_tool', 'changes_car', 'internet', 'car_tested'],
      categories: ['vehicle_functions', 'driving_data_diagnostics']
    },
    {
      key: 'benspa900-mon-vitals-idrive7',
      type: 'github',
      repo: 'benspa900/mon-vitals-idrive7',
      channel: 'branch:main',
      title: 'Mon Vitals iDrive 7',
      description: 'Custom applications and system components for BMW iDrive 7 (MGU), featuring a multi-page vehicle monitoring dashboard, read-only diagnostics, F44 traffic sign interface discovery and experimental Waze HUD integration.',
      labels: ['app', 'root_tool', 'changes_car', 'unknown_test'],
      categories: ['vehicle_functions', 'driving_data_diagnostics']
    },
    {
      key: 'hexlay-idrive7-custom-apps',
      type: 'github',
      repo: 'hexlay/idrive7-custom-apps',
      channel: 'branch:main',
      title: 'iDrive 7 Custom Apps',
      description: 'Custom applications for BMW iDrive 7 (MGU), featuring a Spotify Connect media player and an AI-powered co-driver with vehicle telemetry and read-only diagnostics. Includes a custom GPU rendering runtime, browser emulator, build tools and development infrastructure.',
      labels: ['app', 'root_tool', 'internet', 'unknown_test'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']
    },
    {
      key: 'justanotherpu-ridetube',
      type: 'github',
      repo: 'JustAnotherPU/ridetube',
      channel: 'releases',
      title: 'RideTube',
      description: 'An experimental YouTube video client for BMW iDrive 7 (MGU), featuring video streaming and downloads, YouTube account integration, SponsorBlock, offline playback and native hardware video decoding. Includes a dedicated background service and optional full-width touch support.',
      labels: ['app', 'root_tool', 'changes_car', 'internet', 'car_tested'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']
    },
    {
      key: 'justanotherpu-ridewatch',
      type: 'github',
      repo: 'JustAnotherPU/ridewatch',
      channel: 'releases',
      title: 'RideWatch',
      description: 'Home security camera monitoring for BMW iDrive 7 (MGU), supporting UniFi Protect and RTSP cameras. Features live multi-camera viewing, event detection, video clips, doorbell popups, Home Assistant integration and native hardware video decoding through a dedicated background service and home server.',
      labels: ['app', 'root_tool', 'changes_car', 'internet', 'car_tested'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']
    },
    {
      key: 'justanotherpu-moonride',
      type: 'github',
      repo: 'JustAnotherPU/moonride',
      channel: 'releases',
      title: 'Moonride',
      description: 'Moonlight game streaming for BMW iDrive 7 (MGU), allowing games and desktop applications from Sunshine, Apollo and Vibepollo hosts to be streamed to the vehicle\'s display. Features hardware video decoding, car audio integration, USB XInput gamepad support, touchscreen controls, remote pairing and connectivity through WireGuard or Tailscale.',
      labels: ['app', 'root_tool', 'changes_car', 'internet', 'car_tested'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']
    },
    {
      key: 'pllanaio-mgu-browser',
      type: 'github',
      repo: 'pllanaio/mgu-browser',
      channel: 'releases',
      title: 'MGU Browser',
      description: 'Experimental Chromium-based web browser for BMW iDrive 7 (MGU), featuring a native iDrive-controlled interface, multi-tab browsing, bookmarks, history, encrypted browser profiles, media playback, file transfers and a dedicated sandboxed Chromium engine with a separate background runtime.',
      labels: ['app', 'root_tool', 'changes_car', 'internet', 'car_tested'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']
    },
    {
      key: 'drake1804-bube-releases',
      type: 'github',
      repo: 'Drake1804/bube-releases',
      channel: 'releases',
      title: 'Bube Releases',
      description: 'Experimental YouTube application for BMW iDrive 7 (MGU), featuring video streaming up to 720p, YouTube account integration, playlists, a dedicated playback service and hardware video decoding. Includes a separate diagnostic application for testing video, audio and player functionality.',
      labels: ['app', 'root_tool', 'changes_car', 'internet', 'car_tested'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']
    },
    {
      key: 'aurelmarius-bmw-games',
      type: 'github',
      repo: 'aurelmarius/bmw-games',
      channel: 'releases',
      title: 'BMW Games',
      description: 'A collection of 11 original games for BMW iDrive 7 (MGU), including arcade games, card games, racing challenges and pinball. Features GPU-accelerated graphics, iDrive controller and touchscreen controls, persistent game progress and independent game logic with automated tests.',
      labels: ['app', 'changes_car', 'unknown_test'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics', 'games']
    },
    {
      key: 'iabadia-idrive-games',
      type: 'github',
      repo: 'iAbadia/idrive-games',
      channel: 'branch:main',
      title: 'iDrive Games',
      description: 'M Arcade is a controller-first gaming application for BMW iDrive 7 (MGU), combining six classic games—2048, Minesweeper, Snake, Tetris, Space Invaders and Breakout—into one native app. Features a shared interface, animated game carousel, persistent progress, named records and touchscreen and iDrive controller support.',
      labels: ['app', 'changes_car', 'unknown_test'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']
    },
    {
      key: 'mistergahan-mgu-backgammon',
      type: 'github',
      repo: 'mistergahan/mgu-backgammon',
      channel: 'branch:main',
      title: 'MGU Games',
      description: 'A collection of two experimental offline games for BMW iDrive 7 (MGU): Backgammon and Tetris. Backgammon supports short and long variants, local two-player matches and gameplay against a computer opponent. Tetris features classic block gameplay, scoring, levels, records and saved progress. Both are independent native OAP applications with controller-based interaction and persistent game state.',
      labels: ['app', 'changes_car', 'not_car_tested'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']
    },
    {
      key: 'evangoyuk-mgu-store-apps',
      type: 'github',
      repo: 'evangoyuk/mgu-store-apps',
      channel: 'releases',
      title: 'MGU Store Apps',
      description: 'A collection of three BMW iDrive 7 (MGU) applications: Gentleman Function for passenger seat adjustment, Exhaust & Start/Stop for exhaust flap and automatic start/stop control, and Shift Lights for displaying BMW M-style shift indicators on the instrument cluster.',
      labels: ['app', 'changes_car', 'unknown_test'],
      categories: ['vehicle_functions', 'driving_data_diagnostics']
    },
    {
      key: 'sembsa-idrive7-ambient',
      type: 'github',
      repo: 'sembsa/idrive7-ambient',
      channel: 'releases',
      title: 'iDrive 7 Ambient',
      description: 'A read-only ambient lighting diagnostic application for BMW iDrive 7 (MGU). Explores SOME/IP interfaces, displays detailed ambient lighting data structures and enum values, and monitors live interior lighting colour, profile and brightness changes with timestamped logging.',
      labels: ['app', 'unknown_test'],
      categories: ['vehicle_functions', 'driving_data_diagnostics']
    },
    {
      key: 'istt1899-x3',
      type: 'github',
      repo: 'istt1899/x3',
      channel: 'branch:main',
      title: 'X3 MGU Apps',
      description: 'A collection of BMW iDrive 7 (MGU) applications for the BMW X3 G01, covering vehicle diagnostics, coding research, ambient lighting control, video streaming, navigation and speed camera alerts, Home Assistant integration, vehicle warm-up monitoring and trip tracking. Includes dedicated background services and shared multimedia components.',
      labels: ['app', 'root_tool', 'changes_car', 'internet', 'unknown_test'],
      categories: ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']
    }
    // PENDING CATEGORY APPROVAL — MGU Store is an App Store (an excluded
    // category) and contains no project belonging to any of the five approved
    // categories. The existing entry is preserved below unchanged until a
    // resolution is approved; it is not part of the active catalog.
    // {
    //   key: 'mgu-store',
    //   type: 'github',
    //   repo: 'dzooky/mgu-store',
    //   title: 'MGU Store',
    //   description: 'MGU Store application and MGU Updater integration source.'
    // }
  ],
  // Application entries are discovered at runtime from each GitHub
  // repository's mgu-repo.json structure; they are never maintained here.
  applications: []
};
