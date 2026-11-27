'use strict';

/**
 * Small log for the app settings page, kept in memory only (nothing is written to flash).
 * When it passes MAX_BYTES the oldest lines are dropped. The log is empty after an app restart.
 */
const MAX_BYTES = 256 * 1024;

class Logger {

  constructor(homey) {
    this.homey = homey;
    this.enabled = homey.settings.get('logEnabled') !== false; // on by default
    this._lines = [];
    this._size = 0;
    homey.settings.on('set', key => {
      if (key === 'logEnabled') this.enabled = homey.settings.get('logEnabled') !== false;
    });
  }

  /**
   * Copy everything written to stdout/stderr (that is where Homey's this.log and this.error
   * end up) into the log. Lines look like:
   * 2026-11-24T20:15:23.918Z [log] [ManagerDrivers] [Driver:radio] [Device:aeec3d87-...] Album art: cover:dab
   */
  capture() {
    if (this._captured) return;
    this._captured = true;
    const hook = (stream, level) => {
      const write = stream.write.bind(stream);
      stream.write = (chunk, ...rest) => {
        try {
          String(chunk).split('\n').forEach(raw => {
            if (!raw.trim()) return;
            let lineLevel = level;
            const line = raw
              .replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s*/, '')
              .replace(/^\[(log|err|error)\]\s*/i, m => { if (/err/i.test(m)) lineLevel = 'ERROR'; return ''; })
              .replace(/\[ManagerDrivers\]\s*/, '')
              .replace(/\[Device:([0-9a-f]{8})[0-9a-f-]*\]/i, '[Device:$1]');
            this._push(lineLevel, line);
          });
        } catch (err) { /* never break logging */ }
        return write(chunk, ...rest);
      };
    };
    hook(process.stdout, 'INFO');
    hook(process.stderr, 'ERROR');
  }

  _push(level, text) {
    if (!this.enabled) return;
    const line = `${new Date().toISOString()} ${level.padEnd(5)} ${text}`;
    this._lines.push(line);
    this._size += line.length + 1;
    while (this._size > MAX_BYTES && this._lines.length > 1) {
      this._size -= this._lines.shift().length + 1;
    }
  }

  add(level, source, args) {
    if (!this.enabled) return;
    const text = args.map(a => (a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    const line = `${new Date().toISOString()} ${level.padEnd(5)} ${source}: ${text}`;
    this._lines.push(line);
    this._size += line.length + 1;
    while (this._size > MAX_BYTES && this._lines.length > 1) {
      this._size -= this._lines.shift().length + 1;
    }
  }

  async read() {
    return this._lines.join('\n');
  }

  async clear() {
    this._lines = [];
    this._size = 0;
  }

  get size() {
    return this._size;
  }

  get maxSize() {
    return MAX_BYTES;
  }

}

module.exports = Logger;
