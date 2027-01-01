'use strict';

const API_VERSION = 1;
const MAX_REQUEST_BYTES = 16384;
const MAX_ID = 64;
const MAX_APP = 32;
const MAX_TITLE = 128;
const MAX_TEXT = 256;
const MAX_NOTIFICATION_ID = 128;
const DEFAULT_TTL_MS = 10000;
const MIN_TTL_MS = 1000;
const MAX_TTL_MS = 60000;

const OPS = ['notify', 'status', 'update', 'destroy'];

function fails(code, error) {
  return { ok: false, code: code, error: error };
}

function validString(value, min, max) {
  if (typeof value !== 'string') return false;
  if (value.length < min || value.length > max) return false;
  // Native notifications are single-line text. Reject control characters.
  return !/[\u0000-\u001f]/.test(value);
}

function validApp(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
}

function validId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(value);
}

function validNotificationId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
}

function validTtl(value) {
  return Number.isInteger(value) && value >= MIN_TTL_MS && value <= MAX_TTL_MS;
}

function onlyKeys(req, allowed) {
  for (const key of Object.keys(req)) {
    if (allowed.indexOf(key) < 0) return false;
  }
  return true;
}

function validateRequest(req) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) {
    return fails('INVALID_REQUEST', 'Request must be a JSON object');
  }
  if (req.api !== API_VERSION) {
    return fails('INVALID_REQUEST', 'Unsupported or missing api version');
  }
  if (typeof req.op !== 'string' || OPS.indexOf(req.op) < 0) {
    return fails('INVALID_REQUEST', 'Unsupported operation');
  }

  if (req.op === 'status') {
    if (!onlyKeys(req, ['api', 'op'])) return fails('INVALID_REQUEST', 'Unexpected field');
    return { ok: true, request: { api: API_VERSION, op: 'status' } };
  }

  if (req.op === 'notify') {
    const allowed = ['api', 'op', 'id', 'app', 'title', 'text', 'bannerTitle', 'bannerText', 'notificationType', 'withBanner', 'deletable', 'ttlMs'];
    if (!onlyKeys(req, allowed)) return fails('INVALID_REQUEST', 'Unexpected field');
    if (!validId(req.id)) return fails('INVALID_REQUEST', 'Invalid request id');
    if (!validApp(req.app)) return fails('INVALID_REQUEST', 'Invalid app id');
    if (!validString(req.title, 1, MAX_TITLE)) return fails('INVALID_REQUEST', 'Invalid title');
    if (!validString(req.text, 1, MAX_TEXT)) return fails('INVALID_REQUEST', 'Invalid text');
    if (req.bannerTitle !== undefined && !validString(req.bannerTitle, 0, MAX_TITLE)) return fails('INVALID_REQUEST', 'Invalid bannerTitle');
    if (req.bannerText !== undefined && !validString(req.bannerText, 0, MAX_TEXT)) return fails('INVALID_REQUEST', 'Invalid bannerText');
    if (req.notificationType !== undefined && req.notificationType !== '1') return fails('UNSUPPORTED_OPTION', 'Only notificationType "1" is supported');
    if (req.withBanner !== undefined && req.withBanner !== true) return fails('UNSUPPORTED_OPTION', 'Only withBanner true is supported');
    if (req.deletable !== undefined && typeof req.deletable !== 'boolean') return fails('INVALID_REQUEST', 'deletable must be boolean');
    if (req.ttlMs !== undefined && !validTtl(req.ttlMs)) return fails('INVALID_REQUEST', 'ttlMs out of range');
    return {
      ok: true,
      request: {
        api: API_VERSION,
        op: 'notify',
        id: req.id,
        app: req.app,
        title: req.title,
        text: req.text,
        bannerTitle: req.bannerTitle === undefined ? req.title : req.bannerTitle,
        bannerText: req.bannerText === undefined ? req.text : req.bannerText,
        notificationType: '1',
        withBanner: true,
        deletable: req.deletable === undefined ? true : req.deletable,
        ttlMs: req.ttlMs === undefined ? DEFAULT_TTL_MS : req.ttlMs
      }
    };
  }

  if (req.op === 'update') {
    const allowed = ['api', 'op', 'id', 'app', 'notificationId', 'title', 'text', 'ttlMs'];
    if (!onlyKeys(req, allowed)) return fails('INVALID_REQUEST', 'Unexpected field');
    if (!validId(req.id)) return fails('INVALID_REQUEST', 'Invalid request id');
    if (!validApp(req.app)) return fails('INVALID_REQUEST', 'Invalid app id');
    if (!validNotificationId(req.notificationId)) return fails('INVALID_REQUEST', 'Invalid notificationId');
    if (!validString(req.title, 1, MAX_TITLE)) return fails('INVALID_REQUEST', 'Invalid title');
    if (!validString(req.text, 1, MAX_TEXT)) return fails('INVALID_REQUEST', 'Invalid text');
    if (req.ttlMs !== undefined && !validTtl(req.ttlMs)) return fails('INVALID_REQUEST', 'ttlMs out of range');
    return {
      ok: true,
      request: {
        api: API_VERSION,
        op: 'update',
        id: req.id,
        app: req.app,
        notificationId: req.notificationId,
        title: req.title,
        text: req.text,
        ttlMs: req.ttlMs === undefined ? DEFAULT_TTL_MS : req.ttlMs
      }
    };
  }

  const allowed = ['api', 'op', 'id', 'app', 'notificationId', 'ttlMs'];
  if (!onlyKeys(req, allowed)) return fails('INVALID_REQUEST', 'Unexpected field');
  if (!validId(req.id)) return fails('INVALID_REQUEST', 'Invalid request id');
  if (!validApp(req.app)) return fails('INVALID_REQUEST', 'Invalid app id');
  if (!validNotificationId(req.notificationId)) return fails('INVALID_REQUEST', 'Invalid notificationId');
  if (req.ttlMs !== undefined && !validTtl(req.ttlMs)) return fails('INVALID_REQUEST', 'ttlMs out of range');
  return {
    ok: true,
    request: {
      api: API_VERSION,
      op: 'destroy',
      id: req.id,
      app: req.app,
      notificationId: req.notificationId,
      ttlMs: req.ttlMs === undefined ? DEFAULT_TTL_MS : req.ttlMs
    }
  };
}

function parseLine(line) {
  if (typeof line !== 'string') return fails('INVALID_REQUEST', 'Request must be text');
  if (Buffer.byteLength(line, 'utf8') > MAX_REQUEST_BYTES) return fails('INVALID_REQUEST', 'Request too large');
  let req;
  try {
    req = JSON.parse(line);
  } catch (error) {
    return fails('INVALID_REQUEST', 'Invalid JSON');
  }
  return validateRequest(req);
}

module.exports = {
  API_VERSION,
  MAX_REQUEST_BYTES,
  MAX_ID,
  MAX_APP,
  MAX_TITLE,
  MAX_TEXT,
  MAX_NOTIFICATION_ID,
  DEFAULT_TTL_MS,
  MIN_TTL_MS,
  MAX_TTL_MS,
  parseLine,
  validateRequest
};
