'use strict';

// Runs the app's own favourite logic against the real radio and logs every step.
//   node test/favourite.js <ip> <ir|dab|fm> <number 1-10> [pin]
// Example: node test/favourite.js 192.168.169.217 ir 1
const Module = require('module');

const origLoad = Module._load;
class FakeDevice {}
Module._load = function load(req, ...rest) {
  if (req === 'homey') return { Device: FakeDevice, Driver: class {}, App: class {} };
  return origLoad.call(this, req, ...rest);
};

const FsApi = require('../lib/FsApi');
const NoxonDevice = require('../drivers/radio/device');

const [host = '192.168.169.217', type = 'ir', num = '1', pin = '1234'] = process.argv.slice(2);
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s`;

const port = Number(process.env.NOXON_PORT || 80);
const raw = new FsApi({ host, pin, port, timeout: 8000 });
// log every request the app sends to the radio
const api = new FsApi({ host, pin, port, timeout: 8000 });
const origSet = api.set.bind(api);
api.set = async (node, value) => {
  console.log(`${ts()}   -> SET ${node.replace('netRemote.', '')} = ${value}`);
  return origSet(node, value);
};

const caps = {};
const store = {};
const d = Object.create(NoxonDevice.prototype);
Object.assign(d, {
  api,
  _presetReadAt: {},
  homey: {
    setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: id => clearTimeout(id), __: k => k,
  },
  log: (...a) => console.log(`${ts()}   LOG ${a.join(' ')}`),
  error: (...a) => console.log(`${ts()}   ERR ${a.join(' ')}`),
  getStoreValue: k => store[k],
  setStoreValue: async (k, v) => { store[k] = v; },
  hasCapability: () => true,
  getCapabilityValue: c => caps[c],
  setCapabilityValue: async (c, v) => {
    if (caps[c] !== v && /preset/.test(c)) console.log(`${ts()}   picker ${c} = ${v}`);
    caps[c] = v;
  },
  setCapabilityOptions: async () => {},
  _schedulePoll() {},
});

async function radioState(label) {
  const name = await raw.get('netRemote.play.info.name').catch(e => e.message);
  const mode = await raw.get('netRemote.sys.mode').catch(e => e.message);
  console.log(`${ts()} ${label.padEnd(18)} mode=${mode} name="${name}"`);
  return name;
}

(async () => {
  const number = Number(num);
  await radioState('start');
  const presets = await raw.list('netRemote.nav.presets', 20).catch(() => []);
  console.log(`        current source favourites: ${presets.map(p => `${p.key + 1}="${String(p.name || '').trim()}"`).join(' ')}`);

  console.log(`\n${ts()} >>> playFavourite('${type}', ${number})`);
  await d.playFavourite(type, number);
  console.log(`${ts()} <<< done`);
  console.log(`        ${type} favourites as the app read them: ${(store[`presets_${type}`] || []).map(p => `${p.key + 1}="${p.name}"`).join(' ')}`);

  // simulate the app's polls for 20 seconds
  for (let i = 0; i < 8; i++) {
    await new Promise(r => setTimeout(r, 2500));
    const name = await radioState(`poll ${i + 1}`);
    if (type === 'fm') d._frequency = (await raw.get('netRemote.play.frequency')) / 1000;
    d._presetMode = type;
    d._presetReadAt[type] = Date.now();
    await d._updatePresets(type, name);
    console.log(`${ts()}   picker shows ${caps[`noxon_preset_${type}`]}`);
  }
})().catch(e => { console.error('FAILED:', e.stack || e.message); process.exit(1); });
