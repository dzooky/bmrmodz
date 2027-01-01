'use strict';
// BMW iDrive 7 Notification Center use case client.
// Protocol mirrors the BMW stock x_call wrapper and the sas46 implementation.
const EventEmitter = require('events').EventEmitter;

const USE_CASE_ID = '11e59dfa-56ac-4d45-8036-886a4a5213c2';

const PARAM = {
  COMMAND: 100,
  TITLE: 1,
  TEXT: 2,
  NOTIFICATION_ID: 3,
  RESOURCE_ID: 4,
  BANNER_ID: 5,
  WITH_BANNER: 18,
  ICON: 24,
  RESOURCE_FLAG: 32,
  DELETEABLE: 34,
  BANNER_ICON: 40,
  BANNER_TITLE: 41,
  BANNER_TEXT: 42,
  TYPE: 60
};

const RESPONSE = {
  RESOURCE: 150,
  NOTIFICATION: 151,
  BANNER: 152,
  UPDATED: 153,
  CLICKED_NOTIFICATION: 201,
  CLICKED_RESOURCE: 202,
  DELETED_NOTIFICATION: 203,
  DELETED_RESOURCE: 204
};

function codedError(code, message, cause) {
  const error = message instanceof Error ? message : new Error(message || code);
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}

function normalizeError(error, fallbackCode) {
  if (error && error.code && error.message) return error;
  const text = error && error.message ? error.message : String(error || 'Unknown error');
  return codedError(fallbackCode, text, error);
}

function noop() {}

class NotificationCenter extends EventEmitter {
  constructor(options) {
    super();
    const opts = options || {};
    this.app = opts.app;
    this.log = opts.log || { info: noop, warn: noop, error: noop };
    this.iconName = opts.iconName || 'bmrmodz-notification-bridge_icon.png';
    this.requestTimeoutMs = opts.requestTimeoutMs === undefined ? 4500 : opts.requestTimeoutMs;
    this.reconnectBaseMs = opts.reconnectBaseMs === undefined ? 1000 : opts.reconnectBaseMs;
    this.reconnectMaxMs = opts.reconnectMaxMs === undefined ? 30000 : opts.reconnectMaxMs;
    this._state = 'STOPPED';
    this._lastError = '';
    this._current = null;
    this._busy = false;
    this._connecting = null;
    this._started = false;
    this._closed = false;
    this._factory = null;
    this._factoryPromise = null;
    this._factoryError = null;
    this._reconnectTimer = null;
    this._reconnectDelay = this.reconnectBaseMs;
    this._instanceDestroyedHandler = this._onInstanceDestroyed.bind(this);
  }

  _setState(state, error) {
    this._state = state;
    if (error) this._lastError = String(error.message || error);
    else if (state === 'READY') this._lastError = '';
    const info = { state: state, error: this._lastError };
    try { this.emit('state', info); } catch (e) { /* listener errors must not break the session */ }
  }

  _logInfo(message) {
    try { this.log.info('notification-bridge: ' + message); } catch (e) {}
  }

  _logWarn(message) {
    try { this.log.warn('notification-bridge: ' + message); } catch (e) {}
  }

  status() {
    const s = this._current;
    return {
      state: this._state,
      sessionStarted: !!(s && s.started),
      factoryFatal: !!this._factoryError,
      lastError: this._lastError,
      iconName: this.iconName
    };
  }

  start() {
    if (this._closed) return Promise.resolve(null);
    this._started = true;
    if (this._state === 'READY' || this._state === 'INITIALIZING' || this._state === 'RECONNECTING') {
      if (this._state === 'READY' || this._current && this._current.started) return Promise.resolve(this._current);
      if (this._connecting) return this._connecting;
    }
    if (this._state === 'STOPPED') this._setState('INITIALIZING');
    return this._connect().catch(() => null);
  }

  stop() {
    this._closed = true;
    this._started = false;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._factory && typeof this._factory.removeListener === 'function') {
      try { this._factory.removeListener('instanceDestroyed', this._instanceDestroyedHandler); } catch (e) {}
    }
    this._dispose(this._current);
    this._current = null;
    this._setState('STOPPED');
  }

  _getFactory() {
    if (this._factory) return Promise.resolve(this._factory);
    if (this._factoryError) return Promise.reject(this._factoryError);
    if (!this._factoryPromise) {
      const self = this;
      this._factoryPromise = Promise.resolve()
        .then(() => self.app.getUseCaseFactory())
        .then(factory => {
          if (!factory || typeof factory.create !== 'function') {
            throw codedError('FACTORY_INIT_FAILED', 'UseCaseFactory has no create()');
          }
          self._factory = factory;
          if (typeof factory.on === 'function') {
            factory.on('instanceDestroyed', self._instanceDestroyedHandler);
          }
          return factory;
        })
        .catch(error => {
          const failure = codedError('FACTORY_INIT_FAILED', 'UseCaseFactory init failed: ' + String(error && error.message || error), error);
          self._factoryError = failure;
          self._setState('FACTORY_FAILED', failure);
          throw failure;
        });
    }
    return this._factoryPromise;
  }

  _onInstanceDestroyed(proxy, reason) {
    const s = this._current;
    if (s && s.proxy === proxy) {
      this._handleSessionLost(s, 'INSTANCE_DESTROYED' + (reason ? ':' + String(reason) : ''));
    }
  }

  _connect() {
    if (this._closed) return Promise.reject(codedError('SHUTTING_DOWN', 'Notification Center is closed'));
    if (this._factoryError) return Promise.reject(this._factoryError);
    if (this._current && this._current.started) return Promise.resolve(this._current);
    if (this._connecting) return this._connecting;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    const self = this;
    if (this._state !== 'INITIALIZING') this._setState('RECONNECTING');
    this._connecting = this._startSession().then(
      s => {
        self._connecting = null;
        self._reconnectDelay = self.reconnectBaseMs;
        self._setState('READY');
        self._logInfo('Notification Center session READY');
        return s;
      },
      error => {
        self._connecting = null;
        const failure = normalizeError(error, self._factoryError ? 'FACTORY_INIT_FAILED' : 'PROVIDER_UNAVAILABLE');
        if (self._current) self._dispose(self._current);
        if (self._factoryError) {
          self._setState('FACTORY_FAILED', failure);
        } else if (!self._closed) {
          self._setState('RECONNECTING', failure);
          self._scheduleReconnect();
        }
        throw failure;
      }
    );
    return this._connecting;
  }

  async _startSession() {
    const factory = await this._getFactory();
    const instance = await factory.create(USE_CASE_ID);
    const proxy = instance && instance.proxy;
    const token = instance && instance.token;
    if (!proxy) throw codedError('PROVIDER_UNAVAILABLE', 'Notification Center returned no proxy');
    const self = this;
    const s = { proxy: proxy, token: token, listeners: [], started: false, wait: null, expected: null };
    this._current = s;
    await proxy.init();
    await proxy.waitUntilAvailable();
    if (this._current !== s) throw codedError('SESSION_LOST', 'Notification session expired');
    const listen = async (field, callback) => {
      if (!field || typeof field.subscribe !== 'function') throw codedError('PROVIDER_UNAVAILABLE', 'Provider field is unavailable');
      const id = await field.subscribe(callback);
      s.listeners.push([field, id]);
      if (this._current !== s) throw codedError('SESSION_LOST', 'Notification session expired');
    };
    await listen(proxy.heartBeat, () => {
      if (self._current !== s) return;
      Promise.resolve()
        .then(() => proxy.keepAlive({ token: s.token }))
        .catch(error => self._handleSessionLost(s, 'HEARTBEAT_FAILED', error));
    });
    await listen(proxy.notify, msg => self._onNotify(s, msg));
    const state = await proxy.interactionState.getValue();
    if (state !== 'READY') throw codedError('HMI_REJECTED', 'Notification Center: ' + state);
    if (this._current !== s) throw codedError('SESSION_LOST', 'Notification session expired');
    await proxy.start({ token: token, startParameters: new Map() });
    s.started = true;
    if (this._current !== s) throw codedError('SESSION_LOST', 'Notification session expired');
    return s;
  }

  _onNotify(s, msg) {
    if (this._current !== s || !msg) return;
    const interactionState = msg.interactionState;
    if (interactionState && ['ABORTED', 'FINISHED', 'FAILED'].indexOf(interactionState) >= 0) {
      this._handleSessionLost(s, 'STATE_' + interactionState);
      return;
    }
    const data = msg.interactionParameters;
    if (!data || typeof data.get !== 'function') return;
    if (s.wait && s.expected !== null && s.expected !== undefined) {
      const value = data.get(s.expected);
      if (value !== undefined && value !== null && value !== '') {
        const wait = s.wait;
        s.wait = null;
        s.expected = null;
        wait(null, String(value));
      }
    }
    const clicked = data.get(RESPONSE.CLICKED_NOTIFICATION);
    if (clicked !== undefined && clicked !== null && clicked !== '') {
      this.emit('click', { notificationId: String(clicked), resourceId: null });
    }
    const clickedResource = data.get(RESPONSE.CLICKED_RESOURCE);
    if (clickedResource !== undefined && clickedResource !== null && clickedResource !== '') {
      this.emit('click', { notificationId: null, resourceId: String(clickedResource) });
    }
    const deleted = data.get(RESPONSE.DELETED_NOTIFICATION);
    if (deleted !== undefined && deleted !== null && deleted !== '') {
      this.emit('deleted', { notificationId: String(deleted), resourceId: null });
    }
    const deletedResource = data.get(RESPONSE.DELETED_RESOURCE);
    if (deletedResource !== undefined && deletedResource !== null && deletedResource !== '') {
      this.emit('deleted', { notificationId: null, resourceId: String(deletedResource) });
    }
    const updated = data.get(RESPONSE.UPDATED);
    if (updated !== undefined && updated !== null && updated !== '') {
      this.emit('updated', { notificationId: String(updated) });
    }
  }

  _command(s, name, fields) {
    if (this._current !== s) return Promise.reject(codedError('SESSION_LOST', 'Notification session is not active'));
    const responseParameters = new Map([[PARAM.COMMAND, name]].concat(fields));
    return Promise.resolve().then(() => s.proxy.proceed({ token: s.token, responseParameters: responseParameters }));
  }

  _request(s, name, fields, expectedId) {
    const self = this;
    return new Promise((resolve, reject) => {
      if (self._current !== s || !s.started) return reject(codedError('SESSION_LOST', 'Notification session is not active'));
      if (s.wait) return reject(codedError('BUSY', 'Another Notification Center command is in progress'));
      let done = false;
      let timer = null;
      const finish = (error, value) => {
        if (done) return;
        done = true;
        if (timer) { clearTimeout(timer); timer = null; }
        s.wait = null;
        s.expected = null;
        if (error) reject(error);
        else resolve(value);
      };
      s.expected = expectedId;
      s.wait = (error, value) => finish(error, value);
      timer = setTimeout(() => finish(codedError('TIMEOUT', 'Notification Center command timed out: ' + name)), self.requestTimeoutMs);
      Promise.resolve()
        .then(() => self._command(s, name, fields))
        .catch(error => finish(normalizeError(error, 'SOMEIP_ERROR')));
    });
  }

  _locked(work) {
    if (this._busy) return Promise.reject(codedError('BUSY', 'Notification Center is busy'));
    this._busy = true;
    const self = this;
    return Promise.resolve()
      .then(work)
      .then(
        value => { self._busy = false; return value; },
        error => { self._busy = false; throw error; }
      );
  }

  _ensureSession() {
    if (this._factoryError) return Promise.reject(this._factoryError);
    if (this._current && this._current.started) return Promise.resolve(this._current);
    if (this._connecting) return this._connecting;
    return this._connect();
  }

  _icon() {
    try {
      const rhmi = this.app && this.app.rhmiApplication;
      const bundle = rhmi && typeof rhmi.getResourceBundle === 'function' ? rhmi.getResourceBundle() : null;
      if (!bundle || typeof bundle.getResourceHandle !== 'function') return '';
      const handle = bundle.getResourceHandle(this.iconName);
      return handle === undefined || handle === null ? '' : String(handle);
    } catch (e) {
      return '';
    }
  }

  _handleCommandFailure(s, error) {
    const failure = normalizeError(error, 'HMI_REJECTED');
    if (this._current === s) {
      this._dispose(s);
      if (!this._closed) {
        this._setState('RECONNECTING', failure);
        this._scheduleReconnect();
      }
    }
    return failure;
  }

  async show(item) {
    const self = this;
    return this._locked(async () => {
      const s = await self._ensureSession();
      try {
        const icon = self._icon();
        const resourceId = await self._request(s, 'createResource', [
          [PARAM.WITH_BANNER, 'true'],
          [PARAM.ICON, icon],
          [PARAM.RESOURCE_FLAG, 'false'],
          [PARAM.DELETEABLE, item.deletable === false ? 'false' : 'true']
        ], RESPONSE.RESOURCE);
        if (self._current !== s) throw codedError('SESSION_LOST', 'Notification session expired');
        const bannerId = await self._request(s, 'createBanner', [
          [PARAM.BANNER_ICON, icon],
          [PARAM.BANNER_TITLE, item.bannerTitle],
          [PARAM.BANNER_TEXT, item.bannerText]
        ], RESPONSE.BANNER);
        if (self._current !== s) throw codedError('SESSION_LOST', 'Notification session expired');
        const notificationId = await self._request(s, 'createNotification', [
          [PARAM.TITLE, item.title],
          [PARAM.TEXT, item.text],
          [PARAM.RESOURCE_ID, resourceId],
          [PARAM.BANNER_ID, bannerId],
          [PARAM.WITH_BANNER, 'true'],
          [PARAM.TYPE, '1']
        ], RESPONSE.NOTIFICATION);
        if (self._current !== s) throw codedError('SESSION_LOST', 'Notification session expired');
        return {
          notificationId: String(notificationId),
          resourceId: String(resourceId),
          bannerId: String(bannerId)
        };
      } catch (error) {
        throw self._handleCommandFailure(s, error);
      }
    });
  }

  async update(item) {
    const self = this;
    return this._locked(async () => {
      const s = await self._ensureSession();
      try {
        await self._command(s, 'updateNotification', [
          [PARAM.TITLE, item.title],
          [PARAM.TEXT, item.text],
          [PARAM.NOTIFICATION_ID, item.notificationId],
          [PARAM.RESOURCE_ID, item.resourceId],
          [PARAM.BANNER_ID, item.bannerId]
        ]);
        return { notificationId: String(item.notificationId) };
      } catch (error) {
        throw self._handleCommandFailure(s, error);
      }
    });
  }

  async destroy(notificationId) {
    const self = this;
    return this._locked(async () => {
      const s = await self._ensureSession();
      try {
        await self._command(s, 'destroyNotification', [[PARAM.NOTIFICATION_ID, notificationId]]);
        return { notificationId: String(notificationId) };
      } catch (error) {
        throw self._handleCommandFailure(s, error);
      }
    });
  }

  _scheduleReconnect() {
    if (this._closed || this._factoryError || this._reconnectTimer) return;
    const self = this;
    const delay = this._reconnectDelay;
    this._reconnectDelay = Math.min(this.reconnectMaxMs, Math.max(this.reconnectBaseMs, this._reconnectDelay * 2));
    this._reconnectTimer = setTimeout(() => {
      self._reconnectTimer = null;
      if (self._closed || self._factoryError) return;
      if (self._busy) {
        self._scheduleReconnect();
        return;
      }
      self._connect().catch(() => {});
    }, delay);
  }

  _handleSessionLost(s, reason, error) {
    if (this._current !== s) return;
    const failure = error ? normalizeError(error, reason) : codedError(reason || 'SESSION_LOST', 'Notification Center session lost');
    this._dispose(s);
    if (this._closed) return;
    this._setState('RECONNECTING', failure);
    this._scheduleReconnect();
  }

  _dispose(s) {
    if (!s) return;
    if (this._current === s) this._current = null;
    if (s.wait) {
      const wait = s.wait;
      s.wait = null;
      s.expected = null;
      wait(codedError('SESSION_LOST', 'Notification session closed'));
    }
    for (const listener of s.listeners.splice(0)) {
      const field = listener[0];
      const id = listener[1];
      Promise.resolve().then(() => field.unsubscribe(id)).catch(noop);
    }
    if (s.started) {
      s.started = false;
      Promise.resolve().then(() => s.proxy.abort({ token: s.token, abortParameters: new Map() })).catch(noop);
    }
  }
}

function create(options) {
  return new NotificationCenter(options);
}

module.exports = {
  create,
  NotificationCenter,
  USE_CASE_ID,
  PARAM,
  RESPONSE,
  codedError,
  normalizeError
};
