'use strict';

const Homey = require('homey');
const FsApi = require('../../lib/FsApi');
const { discoverRadios } = require('../../lib/Discovery');

class NoxonDriver extends Homey.Driver {

  async onInit() {
    this._registerFlowCards();
    this.log('Noxon driver initialised');
  }

  _registerFlowCards() {
    const sourceAutocomplete = async (query, args) => {
      const modes = await args.device.getModes(true);
      const q = (query || '').toLowerCase();
      return modes
        .filter(m => m.label.toLowerCase().includes(q))
        .map(m => ({ name: m.label, description: m.id, key: m.key }));
    };

    const selectSource = this.homey.flow.getActionCard('select_source');
    selectSource.registerArgumentAutocompleteListener('source', sourceAutocomplete);
    selectSource.registerRunListener(async args => args.device.selectSource(args.source.key));

    const sourceIs = this.homey.flow.getConditionCard('source_is');
    sourceIs.registerArgumentAutocompleteListener('source', sourceAutocomplete);
    sourceIs.registerRunListener(async args => args.device.isSource(args.source.key));

    const playPreset = this.homey.flow.getActionCard('play_preset');
    playPreset.registerArgumentAutocompleteListener('source', sourceAutocomplete);
    playPreset.registerRunListener(async args => {
      const key = args.source ? args.source.key : null;
      await args.device.playPreset(args.number, key);
    });

    const playPresetNamed = this.homey.flow.getActionCard('play_preset_named');
    playPresetNamed.registerArgumentAutocompleteListener('preset', async (query, args) => {
      const favourites = await args.device.getAllFavourites();
      const q = (query || '').toLowerCase();
      return favourites
        .filter(p => `${p.name} ${p.source}`.toLowerCase().includes(q))
        .map(p => ({
          name: `${p.key + 1}. ${p.name}`, description: p.source, key: p.key, type: p.type,
        }));
    });
    playPresetNamed.registerRunListener(async args => {
      const { key, type } = args.preset;
      // Flows saved before the source was stored use the active source
      if (type) await args.device.playFavourite(type, key + 1);
      else await args.device.playPreset(key + 1);
    });

    // FM
    this.homey.flow.getActionCard('tune_fm')
      .registerRunListener(async args => args.device.tuneFm(args.frequency));
    this.homey.flow.getActionCard('fm_seek')
      .registerRunListener(async args => args.device.fmSeek(args.direction));

    // DAB
    const playDab = this.homey.flow.getActionCard('play_dab_station');
    playDab.registerArgumentAutocompleteListener('station', async (query, args) => {
      const stations = await args.device.getDabStations();
      const q = (query || '').toLowerCase();
      return stations
        .filter(s => s.name.toLowerCase().includes(q))
        .map(s => {
          const dup = stations.filter(o => o.name === s.name).length > 1;
          return { name: s.name, description: dup ? `ID ${s.key}` : undefined, key: s.key };
        });
    });
    playDab.registerRunListener(async args => args.device.playDabStation(args.station));

    this.homey.flow.getActionCard('dab_scan')
      .registerRunListener(async args => args.device.startDabScan());
  }

  /** Called from pairing and repair: find radios, mark the ones already added. */
  async _discover(pin) {
    const radios = await discoverRadios({ pin, log: (...a) => this.log(...a) });
    const devices = this.getDevices();
    // keep paired devices' addresses up to date while we're at it
    for (const radio of radios) {
      const device = devices.find(d => d.matches(radio));
      if (device) device.updateAddress(radio).catch(this.error);
    }
    return radios.map(r => ({
      ...r,
      paired: devices.some(d => d.matches(r)),
    }));
  }

  async _check(ip, pin) {
    ip = String(ip || '').trim();
    pin = String(pin || '1234').trim();
    if (!ip) throw new Error(this.homey.__('pair.no_ip'));
    const api = new FsApi({ host: ip, pin });
    try {
      await api.get('netRemote.sys.info.friendlyName');
    } catch (err) {
      throw new Error(err.status === 'FS_PIN'
        ? this.homey.__('error.wrong_pin')
        : `${this.homey.__('error.unreachable')} (${err.message})`);
    }
    const info = await api.getInfo();
    return { ip, pin, info };
  }

  async onPair(session) {
    let lastDiscovery = [];

    session.setHandler('discover', async ({ pin }) => {
      lastDiscovery = await this._discover(String(pin || '1234'));
      return lastDiscovery.map(r => ({
        ip: r.ip, name: r.name, pinOk: r.pinOk, paired: r.paired,
      }));
    });

    // returns a device object for Homey.createDevice()
    session.setHandler('check', async ({ ip, pin }) => {
      const { info } = await this._check(ip, pin);
      const disc = lastDiscovery.find(r => r.ip === ip);
      const udn = disc ? disc.udn : null;
      return {
        name: info.friendlyName || 'Noxon',
        data: { id: info.radioId || udn || ip },
        settings: { ip, pin: String(pin || '1234'), poll_interval: 5 },
        store: { volumeSteps: info.volumeSteps || 33, version: info.version || '', udn },
      };
    });
  }

  async onRepair(session, device) {
    session.setHandler('discover', async ({ pin }) => {
      const radios = await this._discover(String(pin || '1234'));
      return radios.map(r => ({
        ip: r.ip, name: r.name, pinOk: r.pinOk, paired: false, self: device.matches(r),
      }));
    });

    session.setHandler('check', async ({ ip, pin }) => {
      const { info } = await this._check(ip, pin);
      if (info.radioId && String(device.getData().id).toLowerCase() !== info.radioId.toLowerCase()
        && /^[0-9a-f]{12}$/i.test(String(device.getData().id))) {
        throw new Error(this.homey.__('error.other_radio'));
      }
      await device.setSettings({ ip: String(ip).trim(), pin: String(pin || '1234').trim() });
      device.api = new FsApi({ host: String(ip).trim(), pin: String(pin || '1234').trim() });
      device._modes = null;
      return { name: device.getName() };
    });
  }

}

module.exports = NoxonDriver;
