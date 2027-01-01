'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const path = require('path');
const catalog = require('./catalog');

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function sample() {
  return {
    schemaVersion: 1,
    development: true,
    repositories: [
      {
        key: 'repo-one',
        type: 'github',
        repo: 'Owner/Repo',
        channel: 'branch:main',
        title: 'Repo One',
        description: 'First sample repository.',
        categories: ['driving_data_diagnostics']
      },
      {
        key: 'repo-two',
        type: 'https',
        url: 'https://example.org/catalog.json',
        title: 'Repo Two',
        description: 'Second sample repository.',
        categories: ['vehicle_functions', 'media_streaming']
      }
    ],
    applications: [
      {
        key: 'app-one',
        repositoryKey: 'repo-one',
        packageId: 'app-one',
        title: 'App One',
        description: 'First application.',
        version: '1.2.3',
        compatibility: 'ID7',
        icon: 'icon-one.png',
        screenshots: ['shot-one.png']
      },
      {
        key: 'app-two',
        repositoryKey: 'repo-two',
        packageId: 'robertn_store',
        title: 'App Two',
        description: 'Second application.'
      }
    ]
  };
}

function invalid(mutate, expected, label) {
  const raw = sample();
  mutate(raw);
  const errors = catalog.validateCatalog(raw);
  assert.ok(errors.length > 0, (label || 'case') + ' must be invalid');
  if (expected) {
    assert.ok(errors.some(error => error.indexOf(expected) >= 0),
      (label || 'case') + ' errors should mention ' + JSON.stringify(expected) + ': ' + JSON.stringify(errors));
  }
  assert.throws(() => catalog.buildCatalog(raw), error => {
    assert.ok(error instanceof catalog.CatalogError, 'expected CatalogError');
    assert.strictEqual(error.code, 'invalid_catalog');
    assert.ok(Array.isArray(error.errors) && error.errors.length === errors.length);
    return true;
  });
}

function main() {
  /* ---- bundled development catalog ---- */
  const bundled = catalog.loadBundled();
  assert.strictEqual(bundled.development, true, 'bundled catalog must be marked as development data');
  const repos = bundled.listRepositories();
  const apps = bundled.listApplications();
  assert.ok(repos.length >= 3, 'bundled catalog should contain BMRMODZ, iDrive Apps and Bimmer Lab Apps');
  assert.strictEqual(apps.length, 0, 'applications are discovered at runtime, never persisted in catalog data');
  repos.forEach(repo => {
    assert.deepStrictEqual(bundled.listApplications(repo.key), [],
      'bundled applications must not be manually duplicated for ' + repo.key);
  });
  const firstRepo = bundled.getRepository('bmrmodz-dev');
  assert.strictEqual(firstRepo.title, 'BMRMODZ');
  assert.strictEqual(firstRepo.repo, 'dzooky/bmrmodz');
  assert.strictEqual(firstRepo.stars, null, 'BMRMODZ GitHub stars are fetched automatically, not stored in catalog data');
  assert.strictEqual(firstRepo.updatedAt, '2026-12-28T07:48:53Z');
  assert.deepStrictEqual(firstRepo.labels, ['app', 'root_tool', 'changes_car', 'internet', 'car_tested']);
  assert.deepStrictEqual(firstRepo.categories, ['driving_data_diagnostics', 'vehicle_functions', 'instrument_cluster_hud']);
  assert.strictEqual(bundled.getRepository('mgu-store'), null, 'MGU Store is pending category approval and inactive');
  assert.ok(firstRepo.description.indexOf('Independent repository for BMRMODZ\'s custom BMW MGU / iDrive 7 applications.') === 0);
  const idrive = bundled.getRepository('robertnisipeanu-idrive-apps');
  assert.ok(idrive, 'iDrive Apps repository must be in the bundled catalog');
  assert.strictEqual(idrive.title, 'iDrive Apps');
  assert.strictEqual(idrive.repo, 'robertnisipeanu/idrive-apps');
  assert.strictEqual(idrive.channel, 'branch:main');
  assert.strictEqual(idrive.description, 'A collection of applications and native system components for BMW iDrive 7 and iDrive 8 head units (MGU). Includes navigation map integration for the instrument cluster and head-up display, shared rendering infrastructure, and tools for extending the BMW infotainment experience.');
  assert.deepStrictEqual(idrive.labels, ['app', 'root_tool', 'changes_car', 'car_tested']);
  assert.deepStrictEqual(idrive.categories, ['instrument_cluster_hud']);
  assert.ok(Object.isFrozen(idrive.categories));
  assert.strictEqual(idrive.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(idrive.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  const carplay = bundled.getRepository('isaakbruno2-carplay-map-cluster');
  assert.ok(carplay, 'CarPlay Map Cluster repository must be in the bundled catalog');
  assert.strictEqual(carplay.title, 'CarPlay Map Cluster');
  assert.strictEqual(carplay.repo, 'isaakbruno2/carplay-map-cluster');
  assert.strictEqual(carplay.channel, 'branch:main');
  assert.strictEqual(carplay.description, 'Mirrors Apple CarPlay navigation maps (Waze, Google Maps and Apple Maps) from the central display to the BMW iDrive 7 instrument cluster. Includes an in-car toggle application and a background producer for capturing, processing and rendering the map.');
  assert.deepStrictEqual(carplay.labels, ['app', 'root_tool', 'changes_car', 'unknown_test']);
  assert.deepStrictEqual(carplay.categories, ['instrument_cluster_hud']);
  assert.strictEqual(carplay.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(carplay.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  const eva = bundled.getRepository('penguindukeydauto-idrive7-evahud');
  assert.ok(eva, 'EVA HUD repository must be in the bundled catalog');
  assert.strictEqual(eva.title, 'EVA HUD');
  assert.strictEqual(eva.repo, 'PenguinDukeYDAuto/idrive7-EVAHUD');
  assert.strictEqual(eva.channel, 'branch:main');
  assert.ok(eva.description.indexOf('NERV-inspired BMW iDrive 7 HUD and instrument cluster application') === 0);
  for (const fact of ['HUD-only, instrument-cluster-only and combined display modes', 'BMW M440i', 'not established', 'cluster-render', 'read-only', 'fonts', '.mgu package', 'MatissePro', 'commercial font licence', 'BC area', 'G31/B57']) {
    assert.ok(eva.description.includes(fact), 'EVA HUD description must document limitation: ' + fact);
  }
  assert.deepStrictEqual(eva.labels, ['app', 'changes_car', 'car_tested']);
  assert.deepStrictEqual(eva.categories, ['instrument_cluster_hud']);
  assert.strictEqual(eva.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(eva.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  const cluster = bundled.getRepository('cruzen991-cluster');
  assert.ok(cluster, 'ARC Cluster repository must be in the bundled catalog');
  assert.strictEqual(cluster.title, 'ARC Cluster');
  assert.strictEqual(cluster.repo, 'cruzen991/Cluster');
  assert.strictEqual(cluster.channel, 'branch:main');
  assert.ok(cluster.description.indexOf('Custom BMW iDrive 7 instrument cluster application') === 0);
  for (const fact of ['TurnCamera', 'cluster-render', 'BMW G20 M340i', 'G31', 'not established']) {
    assert.ok(cluster.description.includes(fact), 'ARC Cluster description must document: ' + fact);
  }
  assert.deepStrictEqual(cluster.labels, ['app', 'root_tool', 'changes_car', 'car_tested']);
  assert.deepStrictEqual(cluster.categories, ['instrument_cluster_hud']);
  assert.strictEqual(cluster.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(cluster.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  const gear = bundled.getRepository('sergshamiryan-mgu-gear-cluster');
  assert.ok(gear, 'Gear on Cluster repository must be in the bundled catalog');
  assert.strictEqual(gear.title, 'Gear on Cluster');
  assert.strictEqual(gear.repo, 'sergshamiryan/mgu-gear-cluster');
  assert.strictEqual(gear.channel, 'branch:main');
  assert.strictEqual(gear.description, 'BMW iDrive 7 application that displays the currently engaged transmission gear (D1–D8, R, N, P) on the instrument cluster or HUD. Supports configurable position, size, colour and display target, with a fallback gear estimation based on engine RPM and vehicle speed. Uses the external cluster-render service and includes an on-unit source build workflow. Developed for BMW G20; compatibility with other models has not been verified.');
  assert.deepStrictEqual(gear.labels, ['app', 'root_tool', 'changes_car', 'not_car_tested']);
  assert.deepStrictEqual(gear.categories, ['instrument_cluster_hud']);
  assert.strictEqual(gear.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(gear.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  const waze = bundled.getRepository('justanotherpu-waze-hud');
  assert.ok(waze, 'Waze HUD repository must be in the bundled catalog');
  assert.strictEqual(waze.title, 'Waze HUD');
  assert.strictEqual(waze.repo, 'JustAnotherPU/waze-hud');
  assert.strictEqual(waze.channel, 'branch:main');
  assert.ok(waze.description.indexOf('Waze HUD for BMW iDrive 7 displays Waze turn-by-turn guidance') === 0);
  for (const fact of ['BMW X5 G05', 'not established', 'cluster-render', 'robertnisipeanu/idrive-apps', 'both solutions patch CarPlay', 'G31 is unconfirmed']) {
    assert.ok(waze.description.includes(fact), 'Waze HUD description must document: ' + fact);
  }
  assert.deepStrictEqual(waze.labels, ['app', 'root_tool', 'changes_car', 'car_tested']);
  assert.deepStrictEqual(waze.categories, ['instrument_cluster_hud']);
  assert.strictEqual(waze.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(waze.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  const vizualyse = bundled.getRepository('vizualyse-idrive-apps');
  assert.ok(vizualyse, 'Vizualyse iDrive Apps repository must be in the bundled catalog');
  assert.strictEqual(vizualyse.title, 'Vizualyse iDrive Apps');
  assert.strictEqual(vizualyse.repo, 'Vizualyse/idrive-apps');
  assert.strictEqual(vizualyse.channel, 'branch:main');
  assert.ok(vizualyse.description.indexOf('A collection of experimental applications and native tools for BMW iDrive 7 (MGU).') === 0);
  for (const fact of ['Cast', 'Chromium', 'Cluster Themes', 'Moonlight', 'Steam', 'bench-tested', 'author-reported real-car testing', 'further features still awaiting verification', 'not every feature is car-tested', 'No specific BMW model compatibility is claimed']) {
    assert.ok(vizualyse.description.includes(fact), 'Vizualyse description must document: ' + fact);
  }
  assert.deepStrictEqual(vizualyse.labels, ['app', 'root_tool', 'changes_car', 'car_tested']);
  assert.deepStrictEqual(vizualyse.categories, ['instrument_cluster_hud']);
  assert.strictEqual(vizualyse.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(vizualyse.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  const vlad = bundled.getRepository('impossible43-vlad-mgu-apps');
  assert.ok(vlad, 'Vlad MGU Apps repository must be in the bundled catalog');
  assert.strictEqual(vlad.title, 'Vlad MGU Apps');
  assert.strictEqual(vlad.repo, 'Impossible43/vlad-mgu-apps');
  assert.strictEqual(vlad.channel, 'branch:main');
  for (const fact of ['cluster-render >= 0.3.7', 'mgu-deploy >= 0.7.0', 'app-privacy >= 0.1.0', 'vlad-carplay-mirror', 'Starts disabled after every head-unit boot', 'Does not patch BMW\'s CarPlay executable', 'create a separate video stream', 'BMW G20', 'G31', 'BMW X3 G01', 'no BMW emulator validation']) {
    assert.ok(vlad.description.includes(fact), 'Vlad description must document: ' + fact);
  }
  assert.deepStrictEqual(vlad.labels, ['app', 'root_tool', 'changes_car', 'not_car_tested']);
  assert.deepStrictEqual(vlad.categories, ['instrument_cluster_hud']);
  assert.strictEqual(vlad.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(vlad.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  const hamad = bundled.getRepository('noth4m4d-mgu-hamadstools');
  assert.ok(hamad, 'Hamad\'s MGU Tools repository must be in the bundled catalog');
  assert.strictEqual(hamad.title, 'Hamad\'s MGU Tools');
  assert.strictEqual(hamad.repo, 'noth4m4d/mgu-hamadstools');
  assert.strictEqual(hamad.channel, 'branch:main');
  for (const fact of ['AirPlay mirrors an iPhone screen to the central display', 'sound stays on Bluetooth', 'restricted to parked use', 'Waze Cards', 'instrument cluster', 'own native background services', 'own receiver and the GPU renderer from the idrive7-apps kit', 'cluster-render >= 0.3.10', 'Compatibility with specific BMW models is not confirmed', 'GPL-3.0-or-later', 'Waze Cards is MIT']) {
    assert.ok(hamad.description.includes(fact), 'Hamad description must document: ' + fact);
  }
  assert.deepStrictEqual(hamad.labels, ['app', 'root_tool', 'changes_car', 'not_car_tested']);
  assert.deepStrictEqual(hamad.categories, ['media_streaming', 'instrument_cluster_hud']);
  assert.strictEqual(hamad.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(hamad.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  const idriveCustom = bundled.getRepository('cauliflowermossgrape-idrive7-apps');
  assert.ok(idriveCustom, 'iDrive Custom Apps repository must be in the bundled catalog');
  assert.strictEqual(idriveCustom.title, 'iDrive Custom Apps');
  assert.strictEqual(idriveCustom.repo, 'cauliflowermossgrape/idrive7-apps');
  assert.strictEqual(idriveCustom.channel, 'branch:main');
  for (const fact of ['iDrive 7', 'mgu-renderd GPU renderer', 'M Vitals', 'Fault Scanner', 'eDrive', 'Engine Config', 'Doom', 'native helpers', 'real-car testing', 'not established', 'MIT-licensed', 'third-party']) {
    assert.ok(idriveCustom.description.includes(fact), 'iDrive Custom Apps description must document: ' + fact);
  }
  assert.deepStrictEqual(idriveCustom.labels, ['app', 'root_tool', 'changes_car', 'car_tested']);
  assert.deepStrictEqual(idriveCustom.categories, ['driving_data_diagnostics', 'vehicle_functions', 'games', 'instrument_cluster_hud']);
  assert.strictEqual(idriveCustom.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(idriveCustom.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  const mguApps = bundled.getRepository('namelsmissing-mgu-apps');
  assert.ok(mguApps, 'MGU Apps repository must be in the bundled catalog');
  assert.strictEqual(mguApps.title, 'MGU Apps');
  assert.strictEqual(mguApps.repo, 'NamelsMissing/mgu-apps');
  assert.strictEqual(mguApps.channel, 'branch:main');
  assert.strictEqual(mguApps.description, 'A collection of applications and native helper components for BMW iDrive 7 (MGU), covering vehicle comfort, diagnostics, cluster customization, multimedia, audio, lighting and developer tools. Applications are distributed and updated through MGU Store.');
  assert.deepStrictEqual(mguApps.labels, ['app', 'root_tool', 'changes_car', 'internet', 'car_tested']);
  assert.deepStrictEqual(mguApps.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']);
  assert.strictEqual(mguApps.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(mguApps.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('namelsmissing-mgu-apps'), [],
    'MGU Apps applications must be discovered dynamically, never stored in the catalog');
  const bmwApps = bundled.getRepository('aurelmarius-bmw-apps');
  assert.ok(bmwApps, 'BMW Apps repository must be in the bundled catalog');
  assert.strictEqual(bmwApps.title, 'BMW Apps');
  assert.strictEqual(bmwApps.repo, 'aurelmarius/bmw-apps');
  assert.strictEqual(bmwApps.channel, 'branch:main');
  assert.strictEqual(bmwApps.description, 'Custom applications for BMW iDrive 7 (MGU), including PHEV engine monitoring, hybrid driving cost analysis, steering wheel heating, AirPlay screen mirroring and IPTV playback. Includes native helper services and integration with MGU Store.');
  assert.deepStrictEqual(bmwApps.labels, ['app', 'root_tool', 'changes_car', 'internet', 'car_tested']);
  assert.deepStrictEqual(bmwApps.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']);
  assert.strictEqual(bmwApps.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(bmwApps.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('aurelmarius-bmw-apps'), [],
    'BMW Apps applications must be discovered dynamically, never stored in the catalog');
  const arefApps = bundled.getRepository('arefahmad-idrive7-apps');
  assert.ok(arefApps, 'iDrive 7 Apps repository must be in the bundled catalog');
  assert.strictEqual(arefApps.title, 'iDrive 7 Apps');
  assert.strictEqual(arefApps.repo, 'arefahmad/idrive7-apps');
  assert.strictEqual(arefApps.channel, 'branch:main');
  assert.strictEqual(arefApps.description, 'Custom applications and development tools for BMW iDrive 7 (MGU), covering vehicle diagnostics, driving data, instrument cluster customization, ambient lighting, multimedia, climate control and vehicle management. Includes a custom MGU application kit, simulator and developer utilities.');
  assert.deepStrictEqual(arefApps.labels, ['app', 'root_tool', 'changes_car', 'internet', 'car_tested']);
  assert.deepStrictEqual(arefApps.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']);
  assert.strictEqual(arefApps.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(arefApps.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('arefahmad-idrive7-apps'), [],
    'iDrive 7 Apps applications must be discovered dynamically, never stored in the catalog');
  const pinguApps = bundled.getRepository('pinguinooo-idrive7-apps');
  assert.ok(pinguApps, 'pinguinooo/idrive7-apps repository must be in the bundled catalog');
  assert.strictEqual(pinguApps.title, 'iDrive 7 Apps');
  assert.strictEqual(pinguApps.repo, 'pinguinooo/idrive7-apps');
  assert.strictEqual(pinguApps.channel, 'branch:main');
  assert.strictEqual(pinguApps.description, 'Custom applications for BMW iDrive 7 (MGU), including performance displays, engine monitoring, instrument cluster customization, online multimedia and vehicle log collection. Features a customized MGU App Kit, native helper services, crash protection and an extensive testing infrastructure.');
  assert.deepStrictEqual(pinguApps.labels, ['app', 'root_tool', 'changes_car', 'internet', 'car_tested']);
  assert.deepStrictEqual(pinguApps.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']);
  assert.strictEqual(pinguApps.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(pinguApps.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('pinguinooo-idrive7-apps'), [],
    'pinguinooo/idrive7-apps applications must be discovered dynamically, never stored in the catalog');
  const systemTools = bundled.getRepository('justanotherpu-mgu-apps');
  assert.ok(systemTools, 'JustAnotherPU/mgu-apps repository must be in the bundled catalog');
  assert.strictEqual(systemTools.title, 'MGU System Tools');
  assert.strictEqual(systemTools.repo, 'JustAnotherPU/mgu-apps');
  assert.strictEqual(systemTools.channel, 'releases');
  assert.strictEqual(systemTools.description, 'System monitoring and networking tools for BMW iDrive 7 (MGU), including iDrive resource monitoring, a WireGuard-based SOCKS5 network tunnel and a standalone Node.js 22 runtime for background services.');
  assert.deepStrictEqual(systemTools.labels, ['app', 'root_tool', 'changes_car', 'internet', 'car_tested']);
  assert.deepStrictEqual(systemTools.categories, ['vehicle_functions', 'driving_data_diagnostics']);
  assert.strictEqual(systemTools.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(systemTools.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('justanotherpu-mgu-apps'), [],
    'JustAnotherPU/mgu-apps applications must be discovered dynamically, never stored in the catalog');
  const monVitals = bundled.getRepository('benspa900-mon-vitals-idrive7');
  assert.ok(monVitals, 'benspa900/mon-vitals-idrive7 repository must be in the bundled catalog');
  assert.strictEqual(monVitals.title, 'Mon Vitals iDrive 7');
  assert.strictEqual(monVitals.repo, 'benspa900/mon-vitals-idrive7');
  assert.strictEqual(monVitals.channel, 'branch:main');
  assert.strictEqual(monVitals.description, 'Custom applications and system components for BMW iDrive 7 (MGU), featuring a multi-page vehicle monitoring dashboard, read-only diagnostics, F44 traffic sign interface discovery and experimental Waze HUD integration.');
  assert.deepStrictEqual(monVitals.labels, ['app', 'root_tool', 'changes_car', 'unknown_test']);
  assert.deepStrictEqual(monVitals.categories, ['vehicle_functions', 'driving_data_diagnostics']);
  assert.strictEqual(monVitals.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(monVitals.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('benspa900-mon-vitals-idrive7'), [],
    'Mon Vitals iDrive 7 applications must be discovered dynamically, never stored in the catalog');
  const hexlayApps = bundled.getRepository('hexlay-idrive7-custom-apps');
  assert.ok(hexlayApps, 'hexlay/idrive7-custom-apps repository must be in the bundled catalog');
  assert.strictEqual(hexlayApps.title, 'iDrive 7 Custom Apps');
  assert.strictEqual(hexlayApps.repo, 'hexlay/idrive7-custom-apps');
  assert.strictEqual(hexlayApps.channel, 'branch:main');
  assert.strictEqual(hexlayApps.description, 'Custom applications for BMW iDrive 7 (MGU), featuring a Spotify Connect media player and an AI-powered co-driver with vehicle telemetry and read-only diagnostics. Includes a custom GPU rendering runtime, browser emulator, build tools and development infrastructure.');
  assert.deepStrictEqual(hexlayApps.labels, ['app', 'root_tool', 'internet', 'unknown_test']);
  assert.deepStrictEqual(hexlayApps.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']);
  assert.strictEqual(hexlayApps.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(hexlayApps.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('hexlay-idrive7-custom-apps'), [],
    'iDrive 7 Custom Apps applications must be discovered dynamically, never stored in the catalog');
  const rideTube = bundled.getRepository('justanotherpu-ridetube');
  assert.ok(rideTube, 'JustAnotherPU/ridetube repository must be in the bundled catalog');
  assert.strictEqual(rideTube.title, 'RideTube');
  assert.strictEqual(rideTube.repo, 'JustAnotherPU/ridetube');
  assert.strictEqual(rideTube.channel, 'releases');
  assert.strictEqual(rideTube.description, 'An experimental YouTube video client for BMW iDrive 7 (MGU), featuring video streaming and downloads, YouTube account integration, SponsorBlock, offline playback and native hardware video decoding. Includes a dedicated background service and optional full-width touch support.');
  assert.deepStrictEqual(rideTube.labels, ['app', 'root_tool', 'changes_car', 'internet', 'car_tested']);
  assert.deepStrictEqual(rideTube.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']);
  assert.strictEqual(rideTube.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(rideTube.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('justanotherpu-ridetube'), [],
    'RideTube applications must be discovered dynamically, never stored in the catalog');
  const rideWatch = bundled.getRepository('justanotherpu-ridewatch');
  assert.ok(rideWatch, 'JustAnotherPU/ridewatch repository must be in the bundled catalog');
  assert.strictEqual(rideWatch.title, 'RideWatch');
  assert.strictEqual(rideWatch.repo, 'JustAnotherPU/ridewatch');
  assert.strictEqual(rideWatch.channel, 'releases');
  assert.strictEqual(rideWatch.description, 'Home security camera monitoring for BMW iDrive 7 (MGU), supporting UniFi Protect and RTSP cameras. Features live multi-camera viewing, event detection, video clips, doorbell popups, Home Assistant integration and native hardware video decoding through a dedicated background service and home server.');
  assert.deepStrictEqual(rideWatch.labels, ['app', 'root_tool', 'changes_car', 'internet', 'car_tested']);
  assert.deepStrictEqual(rideWatch.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']);
  assert.strictEqual(rideWatch.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(rideWatch.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('justanotherpu-ridewatch'), [],
    'RideWatch applications must be discovered dynamically, never stored in the catalog');
  const moonride = bundled.getRepository('justanotherpu-moonride');
  assert.ok(moonride, 'JustAnotherPU/moonride repository must be in the bundled catalog');
  assert.strictEqual(moonride.title, 'Moonride');
  assert.strictEqual(moonride.repo, 'JustAnotherPU/moonride');
  assert.strictEqual(moonride.channel, 'releases');
  assert.strictEqual(moonride.description, 'Moonlight game streaming for BMW iDrive 7 (MGU), allowing games and desktop applications from Sunshine, Apollo and Vibepollo hosts to be streamed to the vehicle\'s display. Features hardware video decoding, car audio integration, USB XInput gamepad support, touchscreen controls, remote pairing and connectivity through WireGuard or Tailscale.');
  assert.deepStrictEqual(moonride.labels, ['app', 'root_tool', 'changes_car', 'internet', 'car_tested']);
  assert.deepStrictEqual(moonride.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']);
  assert.strictEqual(moonride.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(moonride.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('justanotherpu-moonride'), [],
    'Moonride applications must be discovered dynamically, never stored in the catalog');
  const browser = bundled.getRepository('pllanaio-mgu-browser');
  assert.ok(browser, 'pllanaio/mgu-browser repository must be in the bundled catalog');
  assert.strictEqual(browser.title, 'MGU Browser');
  assert.strictEqual(browser.repo, 'pllanaio/mgu-browser');
  assert.strictEqual(browser.channel, 'releases');
  assert.strictEqual(browser.description, 'Experimental Chromium-based web browser for BMW iDrive 7 (MGU), featuring a native iDrive-controlled interface, multi-tab browsing, bookmarks, history, encrypted browser profiles, media playback, file transfers and a dedicated sandboxed Chromium engine with a separate background runtime.');
  assert.deepStrictEqual(browser.labels, ['app', 'root_tool', 'changes_car', 'internet', 'car_tested']);
  assert.deepStrictEqual(browser.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']);
  assert.strictEqual(browser.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(browser.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('pllanaio-mgu-browser'), [],
    'MGU Browser applications must be discovered dynamically, never stored in the catalog');
  const bube = bundled.getRepository('drake1804-bube-releases');
  assert.ok(bube, 'Drake1804/bube-releases repository must be in the bundled catalog');
  assert.strictEqual(bube.title, 'Bube Releases');
  assert.strictEqual(bube.repo, 'Drake1804/bube-releases');
  assert.strictEqual(bube.channel, 'releases');
  assert.strictEqual(bube.description, 'Experimental YouTube application for BMW iDrive 7 (MGU), featuring video streaming up to 720p, YouTube account integration, playlists, a dedicated playback service and hardware video decoding. Includes a separate diagnostic application for testing video, audio and player functionality.');
  assert.deepStrictEqual(bube.labels, ['app', 'root_tool', 'changes_car', 'internet', 'car_tested']);
  assert.deepStrictEqual(bube.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']);
  assert.strictEqual(bube.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(bube.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('drake1804-bube-releases'), [],
    'Bube Releases applications must be discovered dynamically, never stored in the catalog');
  const bmwGames = bundled.getRepository('aurelmarius-bmw-games');
  assert.ok(bmwGames, 'aurelmarius/bmw-games repository must be in the bundled catalog');
  assert.strictEqual(bmwGames.title, 'BMW Games');
  assert.strictEqual(bmwGames.repo, 'aurelmarius/bmw-games');
  assert.strictEqual(bmwGames.channel, 'releases');
  assert.strictEqual(bmwGames.description, 'A collection of 11 original games for BMW iDrive 7 (MGU), including arcade games, card games, racing challenges and pinball. Features GPU-accelerated graphics, iDrive controller and touchscreen controls, persistent game progress and independent game logic with automated tests.');
  assert.deepStrictEqual(bmwGames.labels, ['app', 'changes_car', 'unknown_test']);
  assert.deepStrictEqual(bmwGames.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics', 'games']);
  assert.strictEqual(bmwGames.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(bmwGames.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('aurelmarius-bmw-games'), [],
    'BMW Games applications must be discovered dynamically, never stored in the catalog');
  const idriveGames = bundled.getRepository('iabadia-idrive-games');
  assert.ok(idriveGames, 'iAbadia/idrive-games repository must be in the bundled catalog');
  assert.strictEqual(idriveGames.title, 'iDrive Games');
  assert.strictEqual(idriveGames.repo, 'iAbadia/idrive-games');
  assert.strictEqual(idriveGames.channel, 'branch:main');
  assert.strictEqual(idriveGames.description, 'M Arcade is a controller-first gaming application for BMW iDrive 7 (MGU), combining six classic games—2048, Minesweeper, Snake, Tetris, Space Invaders and Breakout—into one native app. Features a shared interface, animated game carousel, persistent progress, named records and touchscreen and iDrive controller support.');
  assert.deepStrictEqual(idriveGames.labels, ['app', 'changes_car', 'unknown_test']);
  assert.deepStrictEqual(idriveGames.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']);
  assert.strictEqual(idriveGames.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(idriveGames.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('iabadia-idrive-games'), [],
    'iDrive Games applications must be discovered dynamically, never stored in the catalog');
  const mguGames = bundled.getRepository('mistergahan-mgu-backgammon');
  assert.ok(mguGames, 'mistergahan/mgu-backgammon repository must be in the bundled catalog');
  assert.strictEqual(mguGames.title, 'MGU Games');
  assert.strictEqual(mguGames.repo, 'mistergahan/mgu-backgammon');
  assert.strictEqual(mguGames.channel, 'branch:main');
  assert.strictEqual(mguGames.description, 'A collection of two experimental offline games for BMW iDrive 7 (MGU): Backgammon and Tetris. Backgammon supports short and long variants, local two-player matches and gameplay against a computer opponent. Tetris features classic block gameplay, scoring, levels, records and saved progress. Both are independent native OAP applications with controller-based interaction and persistent game state.');
  assert.deepStrictEqual(mguGames.labels, ['app', 'changes_car', 'not_car_tested']);
  assert.deepStrictEqual(mguGames.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']);
  assert.strictEqual(mguGames.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(mguGames.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('mistergahan-mgu-backgammon'), [],
    'MGU Games applications must be discovered dynamically, never stored in the catalog');
  const storeApps = bundled.getRepository('evangoyuk-mgu-store-apps');
  assert.ok(storeApps, 'evangoyuk/mgu-store-apps repository must be in the bundled catalog');
  assert.strictEqual(storeApps.title, 'MGU Store Apps');
  assert.strictEqual(storeApps.repo, 'evangoyuk/mgu-store-apps');
  assert.strictEqual(storeApps.channel, 'releases');
  assert.strictEqual(storeApps.description, 'A collection of three BMW iDrive 7 (MGU) applications: Gentleman Function for passenger seat adjustment, Exhaust & Start/Stop for exhaust flap and automatic start/stop control, and Shift Lights for displaying BMW M-style shift indicators on the instrument cluster.');
  assert.deepStrictEqual(storeApps.labels, ['app', 'changes_car', 'unknown_test']);
  assert.deepStrictEqual(storeApps.categories, ['vehicle_functions', 'driving_data_diagnostics']);
  assert.strictEqual(storeApps.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(storeApps.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('evangoyuk-mgu-store-apps'), [],
    'MGU Store Apps applications must be discovered dynamically, never stored in the catalog');
  const ambient = bundled.getRepository('sembsa-idrive7-ambient');
  assert.ok(ambient, 'sembsa/idrive7-ambient repository must be in the bundled catalog');
  assert.strictEqual(ambient.title, 'iDrive 7 Ambient');
  assert.strictEqual(ambient.repo, 'sembsa/idrive7-ambient');
  assert.strictEqual(ambient.channel, 'releases');
  assert.strictEqual(ambient.description, 'A read-only ambient lighting diagnostic application for BMW iDrive 7 (MGU). Explores SOME/IP interfaces, displays detailed ambient lighting data structures and enum values, and monitors live interior lighting colour, profile and brightness changes with timestamped logging.');
  assert.deepStrictEqual(ambient.labels, ['app', 'unknown_test']);
  assert.deepStrictEqual(ambient.categories, ['vehicle_functions', 'driving_data_diagnostics']);
  assert.strictEqual(ambient.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(ambient.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('sembsa-idrive7-ambient'), [],
    'iDrive 7 Ambient applications must be discovered dynamically, never stored in the catalog');
  const x3 = bundled.getRepository('istt1899-x3');
  assert.ok(x3, 'istt1899/x3 repository must be in the bundled catalog');
  assert.strictEqual(x3.title, 'X3 MGU Apps');
  assert.strictEqual(x3.repo, 'istt1899/x3');
  assert.strictEqual(x3.channel, 'branch:main');
  assert.strictEqual(x3.description, 'A collection of BMW iDrive 7 (MGU) applications for the BMW X3 G01, covering vehicle diagnostics, coding research, ambient lighting control, video streaming, navigation and speed camera alerts, Home Assistant integration, vehicle warm-up monitoring and trip tracking. Includes dedicated background services and shared multimedia components.');
  assert.deepStrictEqual(x3.labels, ['app', 'root_tool', 'changes_car', 'internet', 'unknown_test']);
  assert.deepStrictEqual(x3.categories, ['vehicle_functions', 'media_streaming', 'driving_data_diagnostics']);
  assert.strictEqual(x3.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(x3.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.deepStrictEqual(bundled.listApplications('istt1899-x3'), [],
    'X3 MGU Apps components must be discovered dynamically, never stored in the catalog');
  const bimmer = bundled.getRepository('bimmer-lab-apps');
  assert.ok(bimmer, 'Bimmer Lab Apps repository must be in the bundled catalog');
  assert.strictEqual(bimmer.title, 'Bimmer Lab Apps');
  assert.strictEqual(bimmer.repo, 'bimmer-lab/apps');
  assert.strictEqual(bimmer.channel, 'branch:main');
  assert.strictEqual(bimmer.description, 'A collection of custom applications for BMW iDrive 7 (MGU), focused on instrument cluster themes and head-up display customization. Includes Cluster Themes with multiple dashboard designs and HUD Widgets for displaying vehicle data, shift indicators, temperatures, boost and navigation guidance. Built on the MGU App Kit and distributed through the MGU Store.');
  assert.deepStrictEqual(bimmer.labels, ['app', 'changes_car', 'unknown_test']);
  assert.deepStrictEqual(bimmer.categories, ['instrument_cluster_hud']);
  assert.strictEqual(bimmer.stars, null, 'dynamic GitHub stars must not be hardcoded');
  assert.strictEqual(bimmer.updatedAt, null, 'dynamic GitHub updatedAt must not be hardcoded');
  assert.strictEqual(bundled.getApplication('app-update-manager'), null,
    'bundled catalog must not expose manually duplicated applications');
  const dataSource = fs.readFileSync(path.join(__dirname, 'catalog-data.js'), 'utf8');
  assert.ok(/SAMPLE DATA ONLY/i.test(dataSource), 'catalog data must clearly mark sample/development data');
  assert.ok(dataSource.includes('development: true'), 'catalog data must set the development marker');
  assert.ok(!/^\s*stars\s*:/m.test(dataSource), 'catalog-data.js must not hardcode GitHub stars');
  assert.ok(!/repositoryKey\s*:/.test(dataSource), 'catalog-data.js must not manually define application entries');
  console.log('ok - bundled development catalog');

  /* ---- schema validation ---- */
  const validErrors = catalog.validateCatalog(sample());
  assert.deepStrictEqual(validErrors, [], 'valid sample catalog must pass validation');
  assert.deepStrictEqual(catalog.validateCatalog(null), ['catalog must be an object']);
  assert.deepStrictEqual(catalog.validateCatalog([]), ['catalog must be an object']);
  assert.deepStrictEqual(catalog.validateCatalog('catalog'), ['catalog must be an object']);

  invalid(raw => { raw.schemaVersion = 2; }, 'schemaVersion must be 1', 'schema version');
  invalid(raw => { delete raw.schemaVersion; }, 'schemaVersion must be 1', 'missing schema version');
  invalid(raw => { raw.development = 'yes'; }, 'development must be a boolean', 'development flag');
  invalid(raw => { raw.repositories = {}; }, 'repositories must be an array', 'repositories type');
  invalid(raw => { raw.applications = 'none'; }, 'applications must be an array', 'applications type');
  invalid(raw => { raw.extra = true; }, 'catalog.extra is not a catalog field', 'unknown catalog field');
  assert.strictEqual(catalog.buildCatalog(sample()).catalogId, null, 'catalog metadata is optional');
  assert.strictEqual(catalog.buildCatalog(sample()).catalogVersion, null);
  assert.strictEqual(catalog.buildCatalog(sample()).publishedAt, null);
  const withMetadata = sample();
  withMetadata.catalogId = 'test-catalog';
  withMetadata.catalogVersion = '1.0.0';
  withMetadata.publishedAt = '2027-01-01T00:00:00Z';
  assert.deepStrictEqual(catalog.validateCatalog(withMetadata), [], 'optional catalog metadata must pass validation');
  const withMetadataBuilt = catalog.buildCatalog(withMetadata);
  assert.strictEqual(withMetadataBuilt.catalogId, 'test-catalog');
  assert.strictEqual(withMetadataBuilt.catalogVersion, '1.0.0');
  assert.strictEqual(withMetadataBuilt.publishedAt, '2027-01-01T00:00:00Z');
  invalid(raw => { raw.catalogId = 'Bad Id'; }, 'catalog.catalogId must be a lower-case catalog identifier', 'catalog id');
  invalid(raw => { raw.catalogId = 5; }, 'catalog.catalogId must be a lower-case catalog identifier', 'catalog id type');
  invalid(raw => { raw.catalogVersion = ''; }, 'catalog.catalogVersion must be a non-empty version string', 'catalog version empty');
  invalid(raw => { raw.catalogVersion = '1 0'; }, 'catalog.catalogVersion must be a non-empty version string', 'catalog version space');
  invalid(raw => { raw.publishedAt = '2027-01-01'; }, 'catalog.publishedAt must be an ISO 8601 UTC timestamp', 'catalog publishedAt date only');
  invalid(raw => { raw.publishedAt = '2027-13-45T99:99:99Z'; }, 'catalog.publishedAt must be an ISO 8601 UTC timestamp', 'catalog publishedAt invalid date');
  invalid(raw => { raw.publishedAt = 1767225600; }, 'catalog.publishedAt must be an ISO 8601 UTC timestamp', 'catalog publishedAt numeric');
  invalid(raw => { raw.repositories[0] = 'repo'; }, 'repositories[0] must be an object', 'repository object');
  invalid(raw => { raw.applications[0] = null; }, 'applications[0] must be an object', 'application object');

  invalid(raw => { raw.repositories[0].key = 'Repo_One'; }, 'key must be a lower-case catalog key', 'repository key');
  invalid(raw => { raw.repositories[0].branch = 'main'; }, 'repositories[0].branch is not a catalog field', 'unknown repository field');
  invalid(raw => { raw.repositories[0].title = ' '; }, 'repositories[0].title must be a non-empty string', 'repository title');
  invalid(raw => { raw.repositories[0].description = ''; }, 'repositories[0].description must be a non-empty string', 'repository description');
  invalid(raw => { raw.repositories[0].type = 'gitlab'; }, 'repositories[0].type must be github or https', 'repository type');
  invalid(raw => { raw.repositories[0].repo = 'owner'; }, 'repositories[0].repo must be a GitHub', 'github identifier');
  invalid(raw => { raw.repositories[0].repo = 'owner/repo/extra'; }, 'repositories[0].repo must be a GitHub', 'github extra segment');
  invalid(raw => { raw.repositories[0].repo = '-owner/repo'; }, 'repositories[0].repo must be a GitHub', 'github leading dash');
  invalid(raw => { raw.repositories[0].url = 'https://example.org/catalog.json'; }, 'repositories[0].url is not allowed for a github repository', 'github with url');
  invalid(raw => { raw.repositories[0].channel = 'main'; }, 'repositories[0].channel must be releases', 'invalid channel');
  invalid(raw => { raw.repositories[0].channel = 'branch:'; }, 'repositories[0].channel must be releases', 'empty branch channel');
  invalid(raw => { raw.repositories[1].url = 'http://example.org/catalog.json'; }, 'repositories[1].url must be an https:// catalog URL', 'http url');
  invalid(raw => { delete raw.repositories[1].url; }, 'repositories[1].url must be an https:// catalog URL', 'missing https url');
  invalid(raw => { raw.repositories[1].url = 'https://user:secret@example.org/catalog.json'; }, 'repositories[1].url must be an https:// catalog URL', 'https userinfo password');
  invalid(raw => { raw.repositories[1].url = 'https://user@example.org/catalog.json'; }, 'repositories[1].url must be an https:// catalog URL', 'https userinfo name');
  invalid(raw => { raw.repositories[1].url = 'https://@example.org/catalog.json'; }, 'repositories[1].url must be an https:// catalog URL', 'https empty userinfo');
  invalid(raw => { raw.repositories[1].repo = 'owner/repo'; }, 'repositories[1].repo is not allowed for an https repository', 'https with repo');
  invalid(raw => { raw.repositories[1].channel = 'releases'; }, 'repositories[1].channel is not allowed for an https repository', 'https with channel');
  invalid(raw => { raw.repositories[1].stars = 3; }, 'repositories[1].stars is only allowed for a github repository', 'https with stars');
  invalid(raw => { raw.repositories[1].updatedAt = '2026-01-01T00:00:00Z'; }, 'repositories[1].updatedAt is only allowed for a github repository', 'https with updatedAt');
  invalid(raw => { raw.repositories[0].stars = -1; }, 'repositories[0].stars must be a non-negative integer', 'negative stars');
  invalid(raw => { raw.repositories[0].stars = 1.5; }, 'repositories[0].stars must be a non-negative integer', 'fractional stars');
  invalid(raw => { raw.repositories[0].stars = '7'; }, 'repositories[0].stars must be a non-negative integer', 'string stars');
  invalid(raw => { raw.repositories[0].updatedAt = '2026-01-01'; }, 'repositories[0].updatedAt must be a GitHub ISO 8601 UTC timestamp', 'date only updatedAt');
  invalid(raw => { raw.repositories[0].updatedAt = '2026-01-01T00:00:00+01:00'; }, 'repositories[0].updatedAt must be a GitHub ISO 8601 UTC timestamp', 'updatedAt offset');
  invalid(raw => { raw.repositories[0].updatedAt = '2026-13-45T99:99:99Z'; }, 'repositories[0].updatedAt must be a GitHub ISO 8601 UTC timestamp', 'invalid updatedAt date');
  invalid(raw => { raw.repositories[0].updatedAt = 1767225600; }, 'repositories[0].updatedAt must be a GitHub ISO 8601 UTC timestamp', 'numeric updatedAt');
  invalid(raw => { raw.repositories[0].updatedAt = ''; }, 'repositories[0].updatedAt must be a GitHub ISO 8601 UTC timestamp', 'empty updatedAt');
  assert.deepStrictEqual(catalog.validateCatalog((() => {
    const raw = sample();
    raw.repositories[0].updatedAt = '2026-12-28T07:48:53Z';
    return raw;
  })()), [], 'valid updatedAt timestamp');
  invalid(raw => { raw.repositories[0].labels = 'app'; }, 'repositories[0].labels must be an array', 'repository labels type');
  invalid(raw => { raw.repositories[0].labels = ['unknown']; }, 'repositories[0].labels contains unknown label: unknown', 'unknown repository label');
  invalid(raw => { raw.repositories[0].labels = ['app', 'app']; }, 'repositories[0].labels contains duplicate label: app', 'duplicate repository label');
  invalid(raw => { raw.repositories[0].labels = ['car_tested', 'unknown_test']; }, 'repositories[0].labels must contain at most one testing label', 'conflicting testing labels');
  assert.deepStrictEqual(catalog.validateCatalog((() => { const raw = sample(); raw.repositories[0].labels = ['app', 'car_tested']; return raw; })()), [], 'valid repository labels');
  invalid(raw => { raw.repositories[0].categories = []; }, 'repositories[0].categories must contain at least one category', 'empty categories');
  invalid(raw => { delete raw.repositories[0].categories; }, 'repositories[0].categories is required', 'missing categories');
  invalid(raw => { raw.repositories[0].categories = 'games'; }, 'repositories[0].categories must be an array', 'category string');
  invalid(raw => { raw.repositories[0].categories = ['unknown']; }, 'repositories[0].categories contains unknown category: unknown', 'unknown category');
  invalid(raw => { raw.repositories[0].categories = ['games', 'games']; }, 'repositories[0].categories contains duplicate category: games', 'duplicate category');
  invalid(raw => { raw.repositories[0].category = 'games'; delete raw.repositories[0].categories; }, 'repositories[0].category is not allowed; use categories', 'singular category');
  invalid(raw => { raw.repositories[0].category = 'games'; }, 'repositories[0].category is not allowed; use categories', 'singular category alongside categories');
  const single = sample();
  single.repositories[0].categories = ['games'];
  assert.deepStrictEqual(catalog.validateCatalog(single), [], 'valid single-category repository');
  const multi = sample();
  multi.repositories[0].categories = ['games', 'media_streaming', 'instrument_cluster_hud'];
  assert.deepStrictEqual(catalog.validateCatalog(multi), [], 'valid multi-category repository');

  invalid(raw => { raw.applications[0].key = 'App_One'; }, 'key must be a lower-case catalog key', 'application key');
  invalid(raw => { raw.applications[0].rating = 5; }, 'applications[0].rating is not a catalog field', 'unknown application field');
  invalid(raw => { delete raw.applications[0].repositoryKey; }, 'repositoryKey must name a catalog repository', 'missing repository reference');
  invalid(raw => { raw.applications[0].repositoryKey = 'missing-repo'; }, 'references unknown repository: missing-repo', 'unknown repository reference');
  invalid(raw => { raw.applications[0].title = ''; }, 'applications[0].title must be a non-empty string', 'application title');
  invalid(raw => { raw.applications[0].description = 5; }, 'applications[0].description must be a non-empty string', 'application description');
  invalid(raw => { raw.applications[0].version = '1.2'; }, 'version must be a x.y.z version', 'version format');
  invalid(raw => { raw.applications[0].version = 'v1.2.3'; }, 'version must be a x.y.z version', 'version prefix');
  invalid(raw => { raw.applications[0].version = '01.2.3'; }, 'version must be a x.y.z version', 'version leading zero');
  invalid(raw => { raw.applications[0].compatibility = ''; }, 'compatibility must be a non-empty string', 'compatibility empty');
  invalid(raw => { raw.applications[0].icon = '../evil.png'; }, 'icon must be a bundled PNG file name', 'icon traversal');
  invalid(raw => { raw.applications[0].icon = 'folder/icon.png'; }, 'icon must be a bundled PNG file name', 'icon folder');
  invalid(raw => { raw.applications[0].icon = 'icon.jpg'; }, 'icon must be a bundled PNG file name', 'icon extension');
  invalid(raw => { raw.applications[0].screenshots = 'shot.png'; }, 'screenshots must be an array', 'screenshots type');
  invalid(raw => { raw.applications[0].screenshots = ['../shot.png']; }, 'screenshots[0] must be a bundled PNG file name', 'screenshot traversal');

  const packageIds = ['', 'Bad', '-lead', 'has space', 'has/slash', 'a'.repeat(65), 7];
  packageIds.forEach(packageId => {
    invalid(raw => { raw.applications[0].packageId = packageId; }, 'packageId is not a valid package id', 'package id ' + String(packageId));
  });
  ['robertn_store', 'mgu-directory', 'a', 'a'.repeat(64)].forEach(packageId => {
    const raw = sample();
    raw.applications[0].packageId = packageId;
    assert.deepStrictEqual(catalog.validateCatalog(raw), [], 'valid package id rejected: ' + packageId);
  });

  assert.strictEqual(catalog.isHttpsCatalogUrl('https://example.org/catalog.json'), true);
  assert.strictEqual(catalog.isHttpsCatalogUrl('https://example.org/catalog.json?user=a@b'), true);
  assert.strictEqual(catalog.isHttpsCatalogUrl('https://user:secret@example.org/catalog.json'), false);
  assert.strictEqual(catalog.isHttpsCatalogUrl('https://user@example.org/catalog.json'), false);
  assert.strictEqual(catalog.isHttpsCatalogUrl('http://example.org/catalog.json'), false);
  const httpsWithAtInQuery = sample();
  httpsWithAtInQuery.repositories[1].url = 'https://example.org/catalog.json?user=a@b';
  assert.deepStrictEqual(catalog.validateCatalog(httpsWithAtInQuery), [], 'an @ in the path or query is not userinfo');
  const emptyCatalog = sample();
  emptyCatalog.repositories = [];
  emptyCatalog.applications = [];
  assert.deepStrictEqual(catalog.validateCatalog(emptyCatalog), [], 'empty catalog schema is valid for the empty-state UI');
  const emptyBuilt = catalog.buildCatalog(emptyCatalog);
  assert.deepStrictEqual(emptyBuilt.listRepositories(), []);
  assert.deepStrictEqual(emptyBuilt.listApplications(), []);
  console.log('ok - catalog schema validation');

  /* ---- duplicate keys and references ---- */
  invalid(raw => { raw.repositories.push(clone(raw.repositories[0])); }, 'duplicate repository key: repo-one', 'duplicate repository key');
  invalid(raw => { raw.applications.push(clone(raw.applications[0])); }, 'duplicate application key: app-one', 'duplicate application key');
  invalid(raw => { raw.applications[0].repositoryKey = 'repo-missing'; }, 'references unknown repository', 'missing repository');
  console.log('ok - duplicate keys and missing repository references');

  /* ---- normalisation and relationships ---- */
  const built = catalog.buildCatalog(sample());
  assert.strictEqual(built.development, true);
  const repoOne = built.getRepository('repo-one');
  const repoTwo = built.getRepository('repo-two');
  const appOne = built.getApplication('app-one');
  const appTwo = built.getApplication('app-two');
  assert.strictEqual(repoOne.repo, 'Owner/Repo');
  assert.strictEqual(repoOne.channel, 'branch:main');
  assert.strictEqual(repoOne.url, null);
  assert.strictEqual(repoOne.stars, null);
  assert.strictEqual(repoOne.updatedAt, null);
  assert.deepStrictEqual(repoOne.labels, []);
  assert.deepStrictEqual(repoOne.categories, ['driving_data_diagnostics']);
  assert.ok(Object.isFrozen(repoOne.categories), 'normalized categories must be immutable');
  assert.deepStrictEqual(repoTwo.categories, ['vehicle_functions', 'media_streaming']);
  assert.ok(Object.isFrozen(repoTwo.categories), 'normalized categories must be immutable');
  assert.strictEqual(repoTwo.repo, null);
  assert.strictEqual(repoTwo.channel, null);
  assert.strictEqual(repoTwo.url, 'https://example.org/catalog.json');
  assert.strictEqual(repoTwo.stars, null);
  assert.strictEqual(repoTwo.updatedAt, null);
  const ratedRaw = sample();
  ratedRaw.repositories[0].stars = 7;
  ratedRaw.repositories[0].updatedAt = '2026-12-28T07:48:53Z';
  const rated = catalog.buildCatalog(ratedRaw);
  assert.strictEqual(rated.getRepository('repo-one').stars, 7);
  assert.strictEqual(rated.getRepository('repo-one').updatedAt, '2026-12-28T07:48:53Z');
  const zeroRaw = sample();
  zeroRaw.repositories[0].stars = 0;
  assert.strictEqual(catalog.buildCatalog(zeroRaw).getRepository('repo-one').stars, 0);
  assert.strictEqual(appOne.version, '1.2.3');
  assert.strictEqual(appOne.compatibility, 'ID7');
  assert.strictEqual(appOne.icon, 'icon-one.png');
  assert.deepStrictEqual(appOne.screenshots, ['shot-one.png']);
  assert.strictEqual(appTwo.version, null);
  assert.strictEqual(appTwo.compatibility, null);
  assert.strictEqual(appTwo.icon, null);
  assert.deepStrictEqual(appTwo.screenshots, []);
  assert.ok(Object.isFrozen(repoOne) && Object.isFrozen(appOne) && Object.isFrozen(built));
  assert.deepStrictEqual(built.listApplications('repo-one'), [appOne]);
  assert.deepStrictEqual(built.listApplications('repo-two'), [appTwo]);
  assert.deepStrictEqual(built.listApplications('missing'), []);
  assert.strictEqual(built.getRepositoryForApplication('app-one'), repoOne);
  assert.strictEqual(built.getRepositoryForApplication(appOne), repoOne);
  assert.strictEqual(built.getRepositoryForApplication({ key: 'app-two' }), repoTwo);
  assert.strictEqual(built.getRepositoryForApplication('missing'), null);
  assert.strictEqual(built.getRepositoryForApplication({}), null);
  assert.strictEqual(built.getRepository('missing'), null);
  assert.strictEqual(built.getApplication('missing'), null);
  console.log('ok - relationships and repository resolution');

  /* ---- stable application lookup by catalog key ---- */
  const lookupRaw = sample();
  lookupRaw.applications = [
    { key: 'first-app', repositoryKey: 'repo-one', packageId: 'shared_id', title: 'First', description: 'First app.' },
    { key: 'second-app', repositoryKey: 'repo-two', packageId: 'shared_id', title: 'Second', description: 'Second app.' }
  ];
  const lookup = catalog.buildCatalog(lookupRaw);
  assert.strictEqual(lookup.getApplication('first-app').title, 'First');
  assert.strictEqual(lookup.getApplication('second-app').title, 'Second');
  assert.strictEqual(lookup.getApplication('first-app'), lookup.getApplication('first-app'));
  assert.deepStrictEqual(lookup.listApplications('repo-one').map(app => app.key), ['first-app']);
  assert.deepStrictEqual(lookup.listApplications('repo-two').map(app => app.key), ['second-app']);
  assert.strictEqual(lookup.getApplication('shared_id'), null, 'lookup uses the catalog key, not the package id');
  assert.strictEqual(lookup.getApplication('toString'), null);
  assert.strictEqual(lookup.getApplication('__proto__'), null);
  const reversed = clone(lookupRaw);
  reversed.applications.reverse();
  const reversedCatalog = catalog.buildCatalog(reversed);
  assert.strictEqual(reversedCatalog.getApplication('first-app').title, 'First');
  assert.strictEqual(reversedCatalog.getApplication('second-app').title, 'Second');
  console.log('ok - stable application lookup');

  /* ---- loading without network access ---- */
  const net = require('net');
  const http = require('http');
  const https = require('https');
  const originals = { createConnection: net.createConnection, connect: net.connect, request: http.request, secure: https.request };
  const forbid = () => { throw new Error('network access attempted'); };
  net.createConnection = forbid;
  net.connect = forbid;
  http.request = forbid;
  https.request = forbid;
  try {
    const offline = catalog.loadBundled();
    assert.ok(offline.getRepository('bmrmodz-dev'));
    assert.ok(offline.getRepository('bimmer-lab-apps'));
    assert.strictEqual(offline.getApplication('app-update-manager'), null);
  } finally {
    net.createConnection = originals.createConnection;
    net.connect = originals.connect;
    http.request = originals.request;
    https.request = originals.secure;
  }
  const providerSource = fs.readFileSync(path.join(__dirname, 'catalog.js'), 'utf8');
  for (const forbidden of ["require('net')", "require('http')", "require('https')", "require('./updater-client')", "require('./operation-journal')", '/dev/shm/mgu-updater']) {
    assert.ok(!providerSource.includes(forbidden), 'catalog provider must not contain ' + forbidden);
    assert.ok(!dataSource.includes(forbidden), 'catalog data must not contain ' + forbidden);
  }
  console.log('ok - catalog loads without network access');

  console.log('all catalog tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
