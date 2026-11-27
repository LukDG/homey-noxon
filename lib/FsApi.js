'use strict';

const http = require('http');

/**
 * Minimal client for the Frontier Silicon "NetRemote" API (FSAPI),
 * used by Noxon, Hama, Medion, Roberts, Revo, ... internet radios.
 *
 *   GET  http://<ip>/fsapi/GET/<node>?pin=1234
 *   SET  http://<ip>/fsapi/SET/<node>?pin=1234&value=<v>
 *   LIST http://<ip>/fsapi/LIST_GET_NEXT/<node>/-1?pin=1234&maxItems=100
 */

const PLAY_STATUS = {
  0: 'idle',
  1: 'buffering',
  2: 'playing',
  3: 'paused',
  4: 'rebuffering',
  5: 'error',
  6: 'stopped',
};

const PLAY_CONTROL = {
  stop: 0,
  play: 1,
  pause: 2,
  next: 3,
  previous: 4,
};

class FsApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'FsApiError';
    this.status = status;
  }
}

function decodeXml(str) {
  return String(str)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}

/** Parse a single <value><TYPE>..</TYPE></value> into a JS value. */
function parseTypedValue(xml) {
  if (!xml) return null;
  const m = xml.match(/<(u8|u16|u32|s8|s16|s32|e8|c8_array|array)>([\s\S]*?)<\/\1>/);
  if (!m) {
    // empty strings come back as <c8_array/> or <c8_array></c8_array>
    if (/<c8_array\s*\/>/.test(xml)) return '';
    return null;
  }
  const [, type, raw] = m;
  if (type === 'c8_array' || type === 'array') return decodeXml(raw);
  return Number(raw);
}

class FsApi {
  /**
   * @param {object} opts
   * @param {string} opts.host  IP address or hostname
   * @param {string|number} [opts.pin=1234]
   * @param {number} [opts.port=80]
   * @param {number} [opts.timeout=5000]
   */
  constructor({ host, pin = '1234', port = 80, timeout = 5000 }) {
    this.host = host;
    this.pin = String(pin);
    this.port = port;
    this.timeout = timeout;
    // Many Frontier modules can only handle one request at a time:
    // serialise everything through a small promise queue.
    this._queue = Promise.resolve();
  }

  _request(path) {
    const run = () => new Promise((resolve, reject) => {
      const req = http.get({
        host: this.host,
        port: this.port,
        path,
        timeout: this.timeout,
        headers: { Connection: 'close' },
      }, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode === 403) {
            reject(new FsApiError('Wrong PIN (HTTP 403)', 'FS_PIN'));
            return;
          }
          if (res.statusCode !== 200) {
            reject(new FsApiError(`HTTP ${res.statusCode}`, `HTTP_${res.statusCode}`));
            return;
          }
          resolve(body);
        });
      });
      req.on('timeout', () => req.destroy(new FsApiError(`Timeout contacting ${this.host}`, 'TIMEOUT')));
      req.on('error', reject);
    });

    const p = this._queue.then(run, run);
    // keep the queue alive even if this request fails
    this._queue = p.catch(() => {});
    return p;
  }

  _url(op, node, extra = {}) {
    const params = new URLSearchParams({ pin: this.pin, ...extra });
    return `/fsapi/${op}/${node}?${params.toString()}`;
  }

  static _checkStatus(xml, node) {
    const m = xml.match(/<status>([^<]+)<\/status>/);
    const status = m ? m[1] : 'UNKNOWN';
    if (status !== 'FS_OK' && status !== 'FS_LIST_END') {
      throw new FsApiError(`${node}: ${status}`, status);
    }
    return status;
  }

  async get(node) {
    const xml = await this._request(this._url('GET', node));
    FsApi._checkStatus(xml, node);
    const v = xml.match(/<value>([\s\S]*?)<\/value>/);
    return parseTypedValue(v ? v[1] : '');
  }

  /** Raw XML of any FSAPI call (for diagnostics). */
  async raw(op, node, extra = {}) {
    return this._request(this._url(op, node, extra));
  }

  async set(node, value) {
    const xml = await this._request(this._url('SET', node, { value: String(value) }));
    FsApi._checkStatus(xml, node);
    return true;
  }

  /**
   * Read a list node. Returns [{ key, ...fields }].
   */
  async list(node, maxItems = 100) {
    const items = [];
    let start = -1;
    // page through the list in case the device caps maxItems
    for (let page = 0; page < 20; page++) {
      const xml = await this._request(`${this._url('LIST_GET_NEXT', `${node}/${start}`, { maxItems: String(maxItems) })}`);
      const status = FsApi._checkStatus(xml, node);
      const itemRe = /<item key="(-?\d+)">([\s\S]*?)<\/item>/g;
      let m;
      let lastKey = null;
      while ((m = itemRe.exec(xml)) !== null) {
        const key = Number(m[1]);
        const item = { key };
        const fieldRe = /<field name="([^"]+)">([\s\S]*?)<\/field>/g;
        let f;
        while ((f = fieldRe.exec(m[2])) !== null) {
          item[f[1]] = parseTypedValue(f[2]);
        }
        items.push(item);
        lastKey = key;
      }
      if (status === 'FS_LIST_END' || /<listend\s*\/>/.test(xml) || lastKey === null) break;
      start = lastKey;
    }
    return items;
  }

  /* ---------- convenience helpers ---------- */

  async getInfo() {
    const info = {};
    info.friendlyName = await this.get('netRemote.sys.info.friendlyName').catch(() => null);
    info.radioId = await this.get('netRemote.sys.info.radioId').catch(() => null);
    info.version = await this.get('netRemote.sys.info.version').catch(() => null);
    info.volumeSteps = await this.get('netRemote.sys.caps.volumeSteps').catch(() => null);
    return info;
  }

  /** Selectable modes / sources: [{ key, id, label }] */
  async getModes() {
    const modes = await this.list('netRemote.sys.caps.validModes');
    return modes
      .filter(m => m.selectable === undefined || m.selectable === 1)
      .map(m => ({ key: m.key, id: m.id || String(m.key), label: m.label || m.id || `Mode ${m.key}` }));
  }

  /** Presets of the *current* mode: [{ key, name }] */
  async getPresets() {
    // the nav tree must be enabled before presets can be listed
    await this.set('netRemote.nav.state', 1).catch(() => {});
    const presets = await this.list('netRemote.nav.presets', 40);
    return presets
      .filter(p => p.name && String(p.name).trim() !== '')
      .map(p => ({ key: p.key, name: String(p.name).trim() }));
  }

  async selectPreset(key) {
    await this.set('netRemote.nav.state', 1).catch(() => {});
    await this.waitNavReady(5000);
    return this.set('netRemote.nav.action.selectPreset', key);
  }

  /** Wait until the navigation tree is ready (after a mode change / nav.state=1). */
  async waitNavReady(maxMs = 8000) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      const st = await this.get('netRemote.nav.status').catch(() => null);
      if (st === 1 || st === 4) return true;
      if (st === 2 || st === 3) return false;
      await new Promise(r => setTimeout(r, 400));
    }
    return false;
  }

  /** Enable navigation and list the items of the current (root) folder. */
  async getNavList(maxItems = 50) {
    // toggle nav.state so the radio rebuilds the menu for the current mode
    await this.set('netRemote.nav.state', 0).catch(() => {});
    await this.set('netRemote.nav.state', 1).catch(() => {});
    await this.waitNavReady();
    const items = await this.list('netRemote.nav.list', maxItems);
    return items
      .filter(i => i.name && String(i.name).trim() !== '')
      .map(i => ({ key: i.key, name: String(i.name).trim(), type: i.type }));
  }

  async selectNavItem(key) {
    await this.set('netRemote.nav.state', 1).catch(() => {});
    return this.set('netRemote.nav.action.selectItem', key);
  }

  /** FM range in kHz, e.g. { lower: 87500, upper: 108000, step: 50 } */
  async getFmRange() {
    const lower = await this.get('netRemote.sys.caps.fmFreqRange.lower').catch(() => 87500);
    const upper = await this.get('netRemote.sys.caps.fmFreqRange.upper').catch(() => 108000);
    const step = await this.get('netRemote.sys.caps.fmFreqRange.stepSize').catch(() => 50);
    return { lower, upper, step };
  }

  async playControl(action) {
    const v = PLAY_CONTROL[action];
    if (v === undefined) throw new Error(`Unknown play control ${action}`);
    return this.set('netRemote.play.control', v);
  }
}

FsApi.PLAY_STATUS = PLAY_STATUS;
FsApi.PLAY_CONTROL = PLAY_CONTROL;
FsApi.FsApiError = FsApiError;

module.exports = FsApi;
