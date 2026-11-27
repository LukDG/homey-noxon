'use strict';

// How does this radio number its favourites?
//   node test/presets.js <ip> [pin]
// For DAB, FM and internet radio: shows the favourites list, plays favourite 1 and 2
// and shows what the radio reports afterwards. Takes about 1.5 minutes.
const FsApi = require('../lib/FsApi');

const host = process.argv[2] || '192.168.169.217';
const api = new FsApi({ host, pin: process.argv[3] || '1234', timeout: 8000 });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const g = node => api.get(node).catch(e => `ERR ${e.status || e.message}`);

async function state(label) {
  console.log(`   ${label.padEnd(22)} name="${await g('netRemote.play.info.name')}"  currentPreset=${await g('netRemote.nav.preset.currentPreset')}  freq=${await g('netRemote.play.frequency')}`);
}

(async () => {
  const modes = await api.list('netRemote.sys.caps.validModes');
  const startMode = await api.get('netRemote.sys.mode');
  for (const id of ['DAB', 'FM', 'IR']) {
    const mode = modes.find(m => m.id === id);
    if (!mode) continue;
    console.log(`\n=== ${id} (mode ${mode.key}) ===`);
    await api.set('netRemote.sys.mode', mode.key);
    await sleep(5000);
    await api.set('netRemote.nav.state', 1).catch(() => {});
    await sleep(1000);
    const list = await api.list('netRemote.nav.presets', 20);
    console.log('   presets:', list.map(p => `${p.key}="${String(p.name || '').trim()}"`).join('  '));
    await state('after switch');
    for (const key of [0, 1]) {
      await api.set('netRemote.nav.state', 1).catch(() => {});
      await api.set('netRemote.nav.action.selectPreset', key);
      await sleep(2000);
      await state(`selectPreset ${key} +2s`);
      await sleep(5000);
      await state(`selectPreset ${key} +7s`);
    }
  }
  await api.set('netRemote.sys.mode', startMode);
  console.log('\nDone, radio back on the original source.');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
