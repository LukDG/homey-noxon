'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const Homey = require('homey');
const FsApi = require('../../lib/FsApi');
const { discoverRadios } = require('../../lib/Discovery');
const { modeType } = require('../../lib/modes');

const MAX_FAILURES = 3;
const REDISCOVER_MIN_INTERVAL = 60 * 1000;

const CAPABILITIES = [
  'onoff', 'volume_set', 'volume_mute',
  'speaker_playing', 'speaker_prev', 'speaker_next',
  'speaker_track', 'speaker_artist', 'speaker_album',
  'noxon_mode',
  'noxon_preset_ir', 'noxon_preset_dab', 'noxon_preset_fm',
];

// favourites tabs: one picker per source type
const PRESET_TYPES = ['ir', 'dab', 'fm'];
const PRESET_REFRESH = 60 * 1000;

// own cover images in assets/covers/ for sources without a station logo
const COVERS = ['dab', 'fm', 'ir'];

// all languages Homey supports (station names are the same in every language)
const LANGUAGES = ['en', 'nl', 'de', 'fr', 'it', 'sv', 'no', 'es', 'da', 'ru', 'pl', 'ko', 'ar'];

const sleep = (homey, ms) => new Promise(r => homey.setTimeout(r, ms));

class NoxonDevice extends Homey.Device {

  async onInit() {
    this._failures = 0;
    this._modes = null;
    this._lastModeKey = null;
    this._lastArtUri = null;
    this._lastRediscover = 0;
    this._dabScanning = false;
    this._volumeSteps = this.getStoreValue('volumeSteps') || 33;

    await this._migrateCapabilities();
    this._presetReadAt = {};
    for (const type of PRESET_TYPES) {
      await this._applyPresetOptions(type, this.getStoreValue(`presets_${type}`) || []);
    }
    this._createApi();
    this._registerCapabilityListeners();
    await this._setupAlbumArt();

    this._poll().catch(err => this.error('First poll failed:', err.message));
    this._startPolling();

    this.log(`Noxon "${this.getName()}" initialised at ${this.getSetting('ip')}`);
  }

  async _migrateCapabilities() {
    for (const cap of this.getCapabilities()) {
      if (!CAPABILITIES.includes(cap)) await this.removeCapability(cap).catch(this.error);
    }
    for (const cap of CAPABILITIES) {
      if (!this.hasCapability(cap)) await this.addCapability(cap).catch(this.error);
    }
  }

  _createApi() {
    this.api = new FsApi({
      host: this.getSetting('ip'),
      pin: this.getSetting('pin') || '1234',
    });
  }

  _startPolling() {
    this.homey.clearInterval(this._pollTimer);
    const seconds = Math.max(2, Number(this.getSetting('poll_interval')) || 5);
    this._pollTimer = this.homey.setInterval(() => {
      this._poll().catch(() => { /* handled in _poll */ });
    }, seconds * 1000);
  }

  /* ------------------------------------------------------------------ */
  /* Rediscovery (the radio has no fixed IP)                            */
  /* ------------------------------------------------------------------ */

  /** True when an SSDP/FSAPI discovery result is this radio. */
  matches(radio) {
    const id = String(this.getData().id || '').toLowerCase();
    const radioId = String(radio.radioId || '').toLowerCase();
    const udn = this.getStoreValue('udn');
    return (radioId && radioId === id)
      || (udn && radio.udn && radio.udn === udn)
      || (radio.udn && radio.udn === id);
  }

  async _rediscover() {
    if (Date.now() - this._lastRediscover < REDISCOVER_MIN_INTERVAL) return false;
    this._lastRediscover = Date.now();
    this.log('Radio not reachable, searching via UPnP...');
    const radios = await discoverRadios({ pin: this.getSetting('pin') || '1234' }).catch(() => []);
    const me = radios.find(r => this.matches(r));
    if (!me) {
      this.log('Radio not found on the network');
      return false;
    }
    if (me.udn) await this.setStoreValue('udn', me.udn).catch(this.error);
    if (me.ip !== this.getSetting('ip')) {
      this.log(`Radio moved to ${me.ip}`);
      await this.setSettings({ ip: me.ip }).catch(this.error);
      this._createApi();
    }
    return true;
  }

  /** Called by the driver's discovery when it sees this radio. */
  async updateAddress(radio) {
    if (radio.udn && !this.getStoreValue('udn')) await this.setStoreValue('udn', radio.udn).catch(this.error);
    if (radio.ip && radio.ip !== this.getSetting('ip')) {
      this.log(`Radio address updated to ${radio.ip}`);
      await this.setSettings({ ip: radio.ip }).catch(this.error);
      this._createApi();
      this._schedulePoll(100);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Capability listeners                                               */
  /* ------------------------------------------------------------------ */

  _registerCapabilityListeners() {
    this.registerCapabilityListener('onoff', async value => {
      await this.api.set('netRemote.sys.power', value ? 1 : 0);
      this._schedulePoll();
    });

    this.registerCapabilityListener('volume_set', async value => {
      const max = Math.max(1, this._volumeSteps - 1);
      const raw = Math.round(Math.min(1, Math.max(0, value)) * max);
      await this.api.set('netRemote.sys.audio.volume', raw);
      this._notifyWidget();
    });

    this.registerCapabilityListener('volume_mute', async value => {
      await this.api.set('netRemote.sys.audio.mute', value ? 1 : 0);
      this._notifyWidget();
    });

    this.registerCapabilityListener('speaker_playing', async value => {
      if (value) {
        await this.api.playControl('play');
      } else {
        // internet radio streams often can't pause -> fall back to stop
        await this.api.playControl('pause').catch(() => this.api.playControl('stop'));
      }
      this._schedulePoll();
    });

    // In FM mode next/previous = seek up/down, in DAB = next/previous station
    this.registerCapabilityListener('speaker_next', async () => {
      await this.api.playControl('next');
      this._schedulePoll(1500);
    });

    this.registerCapabilityListener('speaker_prev', async () => {
      await this.api.playControl('previous');
      this._schedulePoll(1500);
    });

    this.registerCapabilityListener('noxon_mode', async value => {
      const modes = await this.getModes();
      const mode = modes.find(m => modeType(m) === value);
      if (!mode) {
        throw new Error(this.homey.__('error.mode_not_supported'));
      }
      await this.selectSource(mode.key);
    });

    for (const type of PRESET_TYPES) {
      this.registerCapabilityListener(`noxon_preset_${type}`, async value => {
        this.log(`[fav] Homey asks ${type} favourite: ${value}`);
        const number = Number(String(value).replace(/^p/, ''));
        await this.playFavourite(type, number);
      });
    }
  }

  _schedulePoll(delay = 1000) {
    this.homey.clearTimeout(this._quickPoll);
    this._quickPoll = this.homey.setTimeout(() => {
      this._poll().catch(() => {});
    }, delay);
  }

  /* ------------------------------------------------------------------ */
  /* Polling                                                            */
  /* ------------------------------------------------------------------ */

  async _poll() {
    if (this._polling || this._busy) return;
    this._polling = true;
    try {
      const power = await this.api.get('netRemote.sys.power');
      await this._set('onoff', power === 1);

      const volume = await this.api.get('netRemote.sys.audio.volume');
      const max = Math.max(1, this._volumeSteps - 1);
      await this._set('volume_set', Math.min(1, volume / max));

      const mute = await this.api.get('netRemote.sys.audio.mute').catch(() => null);
      if (mute !== null) await this._set('volume_mute', mute === 1);

      if (power === 1) {
        await this._pollPlayback();
      } else {
        await this._set('speaker_playing', false);
      }

      if (this._dabScanning) await this._pollDabScan();

      this._failures = 0;
      if (!this.getAvailable()) {
        await this.setAvailable();
        this._notifyWidget();
      }
    } catch (err) {
      this._failures++;
      this.error(`Poll failed (${this._failures}):`, err.message);
      if (err.status !== 'FS_PIN' && this._failures >= 2) {
        // maybe the radio got a new IP address from DHCP
        const moved = await this._rediscover().catch(() => false);
        if (moved) this._schedulePoll(200);
      }
      if (this._failures >= MAX_FAILURES && this.getAvailable()) {
        const msg = err.status === 'FS_PIN'
          ? this.homey.__('error.wrong_pin')
          : this.homey.__('error.unreachable');
        await this.setUnavailable(msg).catch(this.error);
        this._notifyWidget();
      }
      throw err;
    } finally {
      this._polling = false;
    }
  }

  async _pollPlayback() {
    const modeKey = await this.api.get('netRemote.sys.mode');
    let mode = null;
    try {
      mode = (await this.getModes()).find(m => m.key === modeKey) || null;
    } catch (err) { /* ignore */ }
    const type = mode ? modeType(mode) : null;
    await this._set('noxon_mode', type);

    if (modeKey !== this._lastModeKey) {
      const first = this._lastModeKey === null;
      this._lastModeKey = modeKey;
      this._notifyWidget();
      if (!first) {
        this.homey.flow.getDeviceTriggerCard('source_changed')
          .trigger(this, { source: mode ? mode.label : `Mode ${modeKey}` })
          .catch(this.error);
      }
    }

    if (type === 'fm') {
      const khz = await this.api.get('netRemote.play.frequency').catch(() => null);
      const mhz = khz ? Math.round(khz / 10) / 100 : null;
      if (mhz && mhz !== this._frequency) {
        this._frequency = mhz;
        this._notifyWidget();
      }
    }

    const status = await this.api.get('netRemote.play.status').catch(() => null);
    const statusName = FsApi.PLAY_STATUS[status];
    await this._set('speaker_playing', ['playing', 'buffering', 'rebuffering'].includes(statusName));

    const name = await this.api.get('netRemote.play.info.name').catch(() => '');
    const text = await this.api.get('netRemote.play.info.text').catch(() => '');
    const artist = await this.api.get('netRemote.play.info.artist').catch(() => '');
    const album = await this.api.get('netRemote.play.info.album').catch(() => '');

    if (PRESET_TYPES.includes(type)) await this._updatePresets(type, name);

    // Radio: "name" = station (or frequency on FM), "text" = RDS / DLS text
    await this._set('speaker_track', text || name || '');
    await this._set('speaker_artist', artist || name || '');
    await this._set('speaker_album', album || '');

    const uri = await this.api.get('netRemote.play.info.graphicUri').catch(() => '');
    // no logo from the radio (always the case on DAB/FM): use our own cover for the source
    let art = uri || (COVERS.includes(type) ? `cover:${type}` : '');
    // source unknown for a moment (slow answer from the radio): keep the current cover
    if (!uri && !type && this._lastArtUri) art = this._lastArtUri;
    if (type) this._artType = type;
    if (art !== this._lastArtUri) {
      this.log(`Album art: ${art || '(none)'}`);
      this._lastArtUri = art;
      await this._showAlbumArt(art);
    }
  }

  /** Switch the album art between our own cover images and the radio's image. */
  async _showAlbumArt(art) {
    try {
      const coverImage = art.startsWith('cover:') && this._coverImages && this._coverImages[art.slice(6)];
      if (coverImage) {
        await this.setAlbumArtImage(coverImage);
      } else if (this._albumArt) {
        await this.setAlbumArtImage(this._albumArt);
        await this._albumArt.update();
      }
    } catch (err) {
      this.error('Updating album art failed:', err.message);
    }
  }

  async _set(cap, value) {
    if (!this.hasCapability(cap)) return;
    if (this.getCapabilityValue(cap) === value) return;
    await this.setCapabilityValue(cap, value).catch(this.error);
    this._notifyWidget();
  }

  /** Tell open dashboard widgets that something changed (several changes = one event). */
  _notifyWidget() {
    this.homey.clearTimeout(this._notifyTimer);
    this._notifyTimer = this.homey.setTimeout(() => {
      try {
        Promise.resolve(this.homey.api.realtime('noxon_state', { id: String(this.getData().id) })).catch(() => {});
      } catch (err) { /* nobody listening */ }
    }, 250);
  }

  /* ------------------------------------------------------------------ */
  /* Favourites tabs                                                    */
  /* ------------------------------------------------------------------ */

  /** Read the presets of the active source (max once a minute) and select the playing one. */
  async _updatePresets(type, playingName) {
    const cap = `noxon_preset_${type}`;
    let presets = this.getStoreValue(`presets_${type}`) || [];
    const modeChanged = this._presetMode !== type;
    this._presetMode = type;
    if (modeChanged || !this._presetReadAt[type] || Date.now() - this._presetReadAt[type] > PRESET_REFRESH) {
      this._presetReadAt[type] = Date.now();
      try {
        const fresh = (await this.api.getPresets()).filter(p => p.key < 10);
        if (JSON.stringify(fresh) !== JSON.stringify(presets)) {
          presets = fresh;
          await this.setStoreValue(`presets_${type}`, presets).catch(this.error);
          await this._applyPresetOptions(type, presets);
        }
      } catch (err) {
        this.error(`Reading ${type} presets failed:`, err.message);
      }
    }
    const name = String(playingName || '').trim().toLowerCase();
    const freq = type === 'fm' ? this._frequency : null;
    // what is playing: on FM the frequency (RDS names change), otherwise the station name
    const playingId = freq ? `f${freq.toFixed(2)}` : name;

    let value = null;
    // a favourite chosen in Homey stays selected until something else clearly plays:
    // another frequency on FM, or the exact name of another favourite on DAB/internet radio
    // (stream names change while playing, e.g. "Nostalgie Vlaanderen" -> "Nostalgie")
    const chosen = this._chosen;
    if (chosen && chosen.type === type) {
      if (chosen.id === null) chosen.id = playingId;
      const other = presets.find(p => `p${p.key + 1}` !== chosen.value && p.name.toLowerCase() === name
        && !(type === 'fm' && NoxonDevice._parseFrequency(p.name) !== null));
      const moved = freq ? chosen.id !== playingId : !!other;
      if (moved) this._chosen = null;
      else value = chosen.value;
    } else if (chosen) {
      this._chosen = null;
    }

    if (!value) {
      let match = null;
      if (freq) {
        // FM favourites named after their frequency ("99.40", "102.8 FM")
        match = presets.find(p => {
          const f = NoxonDevice._parseFrequency(p.name);
          return f !== null && Math.abs(f - freq) < 0.03;
        });
      }
      if (!match) {
        // compare names, but never use a frequency-like name for this (RDS can send anything)
        match = presets.find(p => p.name.toLowerCase() === name
          && !(type === 'fm' && NoxonDevice._parseFrequency(p.name) !== null));
      }
      if (match) value = `p${match.key + 1}`;
    }
    if (this.getCapabilityValue(cap) !== value) {
      this.log(`[fav] ${type}: playing "${name}"${freq ? ` ${freq} MHz` : ''}, chosen ${this._chosen ? this._chosen.value : '-'} -> select ${value}`);
    }
    await this._set(cap, value);
    // the other tabs show nothing selected
    for (const other of PRESET_TYPES) {
      if (other !== type) await this._set(`noxon_preset_${other}`, null);
    }
  }

  /** "99.40", "102.8 FM", "FM 101,1" -> MHz, or null when the name is not a frequency */
  static _parseFrequency(text) {
    const m = String(text || '').match(/(\d{2,3})[.,](\d{1,2})/);
    if (!m) return null;
    const f = Number(`${m[1]}.${m[2]}`);
    return f >= 87.5 && f <= 108 ? f : null;
  }

  /** Show the real station names in the picker (only the presets that are filled in). */
  async _applyPresetOptions(type, presets) {
    if (!presets || !presets.length) return;
    const values = presets.map(p => {
      const title = `${p.key + 1}. ${p.name}`;
      return { id: `p${p.key + 1}`, title: Object.fromEntries(LANGUAGES.map(l => [l, title])) };
    });
    this.log(`[fav] ${type} list: ${values.map(v => `${v.id}=${v.title.en}`).join(', ')}`);
    try {
      await this.setCapabilityOptions(`noxon_preset_${type}`, { values });
    } catch (err) {
      this.error(`Could not set ${type} preset names:`, err.message);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Album art                                                          */
  /* ------------------------------------------------------------------ */

  async _setupAlbumArt() {
    try {
      this._albumArt = await this.homey.images.createImage();
      this._albumArt.setStream(async stream => {
        if (!this._lastArtUri) throw new Error('No album art');
        const cover = type => {
          stream.contentType = 'image/png';
          stream.filename = `${type}.png`;
          return fs.createReadStream(path.join(__dirname, '..', '..', 'assets', 'covers', `${type}.png`)).pipe(stream);
        };
        if (this._lastArtUri.startsWith('cover:')) {
          return cover(this._lastArtUri.slice(6));
        }
        try {
          const res = await NoxonDevice._httpGetStream(this._lastArtUri);
          stream.contentType = res.headers['content-type'] || 'image/png';
          stream.filename = this._lastArtUri.split('/').pop() || 'cover.png';
          return res.pipe(stream);
        } catch (err) {
          // the radio's image can't be loaded: fall back to our own cover for this source
          this.log(`Album art ${this._lastArtUri} failed (${err.message}), using cover`);
          if (COVERS.includes(this._artType)) return cover(this._artType);
          throw err;
        }
      });
      await this.setAlbumArtImage(this._albumArt);
    } catch (err) {
      this.error('Album art not available:', err.message);
    }

    // our own covers: copy assets/covers/*.png to /userdata, where Homey serves images from
    this._coverImages = {};
    for (const type of COVERS) {
      try {
        const target = `/userdata/cover-${type}.png`;
        fs.copyFileSync(path.join(__dirname, '..', '..', 'assets', 'covers', `${type}.png`), target);
        const image = await this.homey.images.createImage();
        image.setPath(target);
        this._coverImages[type] = image;
      } catch (err) {
        this.error(`Cover ${type} not available:`, err.message);
      }
    }
  }

  static _httpGetStream(url, redirects = 3) {
    const lib = /^https:/i.test(url) ? https : http;
    return new Promise((resolve, reject) => {
      lib.get(url, { timeout: 5000 }, res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
          res.resume();
          resolve(NoxonDevice._httpGetStream(res.headers.location, redirects - 1));
        } else if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
        } else resolve(res);
      }).on('error', reject);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Sources                                                            */
  /* ------------------------------------------------------------------ */

  async getModes(force = false) {
    if (!this._modes || force) {
      this._modes = await this.api.getModes();
    }
    return this._modes;
  }

  async _ensurePower() {
    const power = await this.api.get('netRemote.sys.power');
    if (power !== 1) {
      await this.api.set('netRemote.sys.power', 1);
      await sleep(this.homey, 1500);
    }
  }

  async selectSource(key) {
    await this._ensurePower();
    await this.api.set('netRemote.sys.mode', key);
    this._schedulePoll(1500);
  }

  /** Switch to the source of the given type (ir/dab/fm/...) if not active yet. */
  async _ensureModeType(type) {
    await this._ensurePower();
    const modes = await this.getModes();
    const mode = modes.find(m => modeType(m) === type);
    if (!mode) throw new Error(this.homey.__('error.mode_not_supported'));
    const current = await this.api.get('netRemote.sys.mode');
    if (current !== mode.key) {
      await this.api.set('netRemote.sys.mode', mode.key);
      await this._waitForMode(mode.key);
    }
    return mode;
  }

  /** Wait until the radio reports the new mode, plus a moment to settle. */
  async _waitForMode(key, maxMs = 8000) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      await sleep(this.homey, 500);
      const now = await this.api.get('netRemote.sys.mode').catch(() => null);
      if (now === key) break;
    }
    await sleep(this.homey, 1500);
  }

  /**
   * Play favourite <number> (1-based) of a source type ('ir', 'dab', 'fm'),
   * switching the radio to that source first when needed.
   */
  async playFavourite(type, number) {
    this._busy = true;
    try {
      await this._ensureModeType(type);
      const presets = await this._readPresets(type);
      const preset = presets.find(p => p.key === number - 1);
      if (!preset) throw new Error(this.homey.__('error.preset_empty'));

      const freq = NoxonDevice._parseFrequency(preset.name);
      if (type === 'fm' && freq !== null) {
        // FM favourite = a frequency: tune to it directly
        await this._setFrequency(freq);
      } else if (type === 'dab' && await this._selectDabByName(preset.name)) {
        // DAB favourite played from the station list (by name)
      } else {
        await this._selectPresetVerified(type, preset);
      }

      // show the choice right away and keep it while this station plays
      this._chosen = { type, value: `p${number}`, id: null };
      await this._set(`noxon_preset_${type}`, `p${number}`);
    } finally {
      this._busy = false;
    }
    this._schedulePoll(2500);
  }

  /** Fresh favourites list of the active source (navigation reset first). */
  async _readPresets(type) {
    await this.api.set('netRemote.nav.state', 0).catch(() => {});
    await this.api.set('netRemote.nav.state', 1).catch(() => {});
    await this.api.waitNavReady(5000);
    const presets = (await this.api.list('netRemote.nav.presets', 40))
      .filter(p => p.key < 10 && p.name && String(p.name).trim() !== '')
      .map(p => ({ key: p.key, name: String(p.name).trim() }));
    if (JSON.stringify(presets) !== JSON.stringify(this.getStoreValue(`presets_${type}`) || [])) {
      await this.setStoreValue(`presets_${type}`, presets).catch(this.error);
      await this._applyPresetOptions(type, presets);
    }
    this._presetReadAt[type] = Date.now();
    return presets;
  }

  static _norm(name) {
    return String(name || '').trim().toLowerCase();
  }

  /** Play a DAB station by name from the station list. Returns false when not found. */
  async _selectDabByName(name) {
    const items = await this.api.getNavList().catch(() => []);
    const want = NoxonDevice._norm(name);
    const item = items.find(i => NoxonDevice._norm(i.name) === want);
    if (!item) return false;
    await this.api.selectNavItem(item.key);
    return true;
  }

  /**
   * selectPreset, then check after a few seconds that the radio really changed station;
   * right after a source change it sometimes ignores the first request.
   */
  async _selectPresetVerified(type, preset) {
    const index = preset.key;
    const before = NoxonDevice._norm(await this.api.get('netRemote.play.info.name').catch(() => ''));
    await this.api.selectPreset(index);
    if (before === NoxonDevice._norm(preset.name)) return;
    await sleep(this.homey, 3000);
    const now = NoxonDevice._norm(await this.api.get('netRemote.play.info.name').catch(() => ''));
    if (now === before) {
      this.log(`Favourite "${preset.name}" not taken by the radio, trying again`);
      await this.api.set('netRemote.nav.state', 0).catch(() => {});
      await this.api.selectPreset(index);
    }
  }

  async isSource(key) {
    const current = await this.api.get('netRemote.sys.mode');
    return current === key;
  }

  /* ------------------------------------------------------------------ */
  /* Presets                                                            */
  /* ------------------------------------------------------------------ */

  async getPresets() {
    return this.api.getPresets();
  }

  /**
   * Favourites of every source, for the "play favourite" Flow card: [{ key, name, type, source }].
   * The radio only reports those of the active source, the others come from the last time they played.
   */
  async getAllFavourites() {
    const modes = await this.getModes().catch(() => []);
    const all = [];
    for (const type of PRESET_TYPES) {
      const mode = modes.find(m => modeType(m) === type);
      for (const p of this.getStoreValue(`presets_${type}`) || []) {
        all.push({ key: p.key, name: p.name, type, source: mode ? mode.label : type.toUpperCase() });
      }
    }
    return all;
  }

  /** @param {number} number 1-based preset number as shown on the radio */
  async playPreset(number, sourceKey = null) {
    // IR, DAB and FM go through the reliable favourite logic
    const modes = await this.getModes().catch(() => []);
    const key = sourceKey !== null && sourceKey !== undefined
      ? sourceKey : await this.api.get('netRemote.sys.mode').catch(() => null);
    const mode = modes.find(m => m.key === key);
    const type = mode ? modeType(mode) : null;
    if (PRESET_TYPES.includes(type)) {
      await this.playFavourite(type, number);
      return;
    }
    await this._ensurePower();
    if (sourceKey !== null && sourceKey !== undefined) {
      const current = await this.api.get('netRemote.sys.mode');
      if (current !== sourceKey) {
        await this.api.set('netRemote.sys.mode', sourceKey);
        await this._waitForMode(sourceKey);
      }
    }
    await this.api.selectPreset(number - 1);
    this._schedulePoll(1500);
  }

  /* ------------------------------------------------------------------ */
  /* FM                                                                 */
  /* ------------------------------------------------------------------ */

  /** @param {number} mhz e.g. 101.1 */
  async tuneFm(mhz) {
    await this._ensureModeType('fm');
    await this._setFrequency(mhz);
    this._schedulePoll(1500);
  }

  async _setFrequency(mhz) {
    const range = await this.api.getFmRange();
    let khz = Math.round(mhz * 1000);
    if (range.step) khz = Math.round((khz - range.lower) / range.step) * range.step + range.lower;
    khz = Math.min(range.upper, Math.max(range.lower, khz));
    await this.api.set('netRemote.play.frequency', khz);
  }

  /** @param {'up'|'down'} direction */
  async fmSeek(direction) {
    await this._ensureModeType('fm');
    await this.api.playControl(direction === 'down' ? 'previous' : 'next');
    this._schedulePoll(3000);
  }

  /* ------------------------------------------------------------------ */
  /* DAB                                                                */
  /* ------------------------------------------------------------------ */

  /**
   * DAB station list. Reading it requires DAB mode; when the radio is in
   * another mode we use the cached list (or switch to DAB if there is none).
   */
  async getDabStations() {
    const modes = await this.getModes();
    const dab = modes.find(m => modeType(m) === 'dab');
    if (!dab) throw new Error(this.homey.__('error.mode_not_supported'));
    const current = await this.api.get('netRemote.sys.mode');
    const cached = this.getStoreValue('dabStations') || [];
    if (current !== dab.key && cached.length) return cached;

    await this._ensureModeType('dab');
    const items = await this.api.getNavList();
    const stations = items.map(i => ({ key: i.key, name: i.name }));
    await this.setStoreValue('dabStations', stations).catch(this.error);
    return stations;
  }

  async playDabStation(station) {
    await this._ensureModeType('dab');
    const items = await this.api.getNavList();
    // key = DAB service id (stable); fall back to the name after a rescan
    const item = items.find(i => i.key === station.key && i.name === station.name)
      || items.find(i => i.name === station.name)
      || items.find(i => i.key === station.key);
    if (!item) throw new Error(this.homey.__('error.station_not_found'));
    await this.api.selectNavItem(item.key);
    this._schedulePoll(2000);
  }

  async startDabScan() {
    await this._ensureModeType('dab');
    await this.api.set('netRemote.nav.state', 0).catch(() => {});
    await this.api.set('netRemote.nav.state', 1).catch(() => {});
    await this.api.waitNavReady();
    await this.api.set('netRemote.nav.action.dabScan', 1);
    this._dabScanning = true;
    this._dabScanStarted = Date.now();
    this._notifyWidget();
  }

  async _pollDabScan() {
    // no answer = ask again at the next poll; safety stop after 5 minutes
    const scanning = await this.api.get('netRemote.nav.action.dabScan').catch(() => 1);
    if (scanning === 1 && Date.now() - this._dabScanStarted < 5 * 60 * 1000) return;
    this._dabScanning = false;
    let count = 0;
    try {
      const stations = (await this.api.getNavList()).map(i => ({ key: i.key, name: i.name }));
      await this.setStoreValue('dabStations', stations);
      count = stations.length;
    } catch (err) {
      this.error('Reading DAB list after scan failed:', err.message);
    }
    this.log(`DAB scan finished, ${count} stations`);
    this._notifyWidget();
    this.homey.flow.getDeviceTriggerCard('dab_scan_finished')
      .trigger(this, { stations: count })
      .catch(this.error);
  }

  /* ------------------------------------------------------------------ */
  /* Dashboard widget                                                   */
  /* ------------------------------------------------------------------ */

  /** Overview for the "Radios" tab on the app settings page. */
  getSettingsInfo() {
    const mode = (this._modes || []).find(m => m.key === this._lastModeKey);
    return {
      name: this.getName(),
      ip: this.getSetting('ip'),
      available: this.getAvailable(),
      on: this.getCapabilityValue('onoff'),
      source: mode ? mode.label : null,
      playing: this.getCapabilityValue('speaker_artist') || null,
      firmware: this.getStoreValue('version') || null,
      radioId: String(this.getData().id),
    };
  }

  async getWidgetState() {
    let modes = [];
    try {
      modes = (await this.getModes()).map(m => ({ key: m.key, label: m.label, type: modeType(m) }));
    } catch (err) { /* radio offline */ }
    return {
      name: this.getName(),
      available: this.getAvailable(),
      on: this.getCapabilityValue('onoff'),
      volume: this.getCapabilityValue('volume_set'),
      mute: this.getCapabilityValue('volume_mute'),
      playing: this.getCapabilityValue('speaker_playing'),
      track: this.getCapabilityValue('speaker_track'),
      artist: this.getCapabilityValue('speaker_artist'),
      modeKey: this._lastModeKey,
      modeType: this.getCapabilityValue('noxon_mode'),
      favourite: this._activeFavourite(),
      frequency: this._frequency ?? null,
      dabScanning: this._dabScanning,
      modes,
    };
  }

  async getWidgetLists() {
    // use what we already know; asking the radio again would disturb its menu
    const type = this.getCapabilityValue('noxon_mode');
    const known = PRESET_TYPES.includes(type) ? this.getStoreValue(`presets_${type}`) : null;
    const presets = known || await this.getPresets().catch(() => []);
    let stations = [];
    if (type === 'dab') {
      stations = this.getStoreValue('dabStations') || [];
      if (!stations.length) stations = await this.getDabStations().catch(() => []);
    }
    return { modeKey: this._lastModeKey, presets, stations };
  }

  /** Number of the selected favourite on the active source, or null. */
  _activeFavourite() {
    const type = this.getCapabilityValue('noxon_mode');
    if (!PRESET_TYPES.includes(type)) return null;
    const value = this.getCapabilityValue(`noxon_preset_${type}`);
    return value ? Number(value.slice(1)) : null;
  }

  async widgetAction(action, value) {
    switch (action) {
      case 'power': return this.triggerCapabilityListener('onoff', !!value);
      case 'volume': return this.triggerCapabilityListener('volume_set', Number(value));
      case 'mute': return this.triggerCapabilityListener('volume_mute', !!value);
      case 'play': return this.triggerCapabilityListener('speaker_playing', !!value);
      case 'next': return this.triggerCapabilityListener('speaker_next', true);
      case 'prev': return this.triggerCapabilityListener('speaker_prev', true);
      case 'source': return this.selectSource(Number(value));
      case 'preset': return this.playPreset(Number(value));
      case 'dab': return this.playDabStation(value);
      case 'dabScan': return this.startDabScan();
      case 'fmTune': return this.tuneFm(Number(value));
      case 'fmSeek': return this.fmSeek(value === 'down' ? 'down' : 'up');
      default: throw new Error(`Unknown action ${action}`);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Lifecycle                                                          */
  /* ------------------------------------------------------------------ */

  async onSettings({ newSettings, changedKeys }) {
    if (changedKeys.includes('ip') || changedKeys.includes('pin')) {
      const test = new FsApi({ host: newSettings.ip, pin: newSettings.pin || '1234' });
      try {
        await test.get('netRemote.sys.info.friendlyName');
      } catch (err) {
        throw new Error(err.status === 'FS_PIN'
          ? this.homey.__('error.wrong_pin')
          : this.homey.__('error.unreachable'));
      }
      this.api = test;
      this._modes = null;
    }
    if (changedKeys.includes('poll_interval')) {
      this.homey.setTimeout(() => this._startPolling(), 100);
    }
  }

  onDeleted() {
    this.homey.clearInterval(this._pollTimer);
    this.homey.clearTimeout(this._quickPoll);
    this.homey.clearTimeout(this._notifyTimer);
  }

  onUninit() {
    this.onDeleted();
  }

}

module.exports = NoxonDevice;
