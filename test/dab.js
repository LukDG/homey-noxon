'use strict';

// DAB diagnostics. Run from your PC:  node test/dab.js <ip> [pin] [scan]
// Prints the raw answers of the radio so we can see what the A550 supports.
// Add "scan" as 3rd argument to also try starting a DAB scan.
const FsApi = require('../lib/FsApi');

const host = process.argv[2] || '192.168.169.217';
const pin = process.argv[3] || '1234';
const doScan = process.argv[4] === 'scan';
const api = new FsApi({ host, pin, timeout: 8000 });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clean = x => String(x).replace(/<\?xml[^>]*>/, '').replace(/\s+/g, ' ').slice(0, 1500);

async function show(label, op, node, extra) {
  try {
    console.log(`${label.padEnd(28)} ${clean(await api.raw(op, node, extra))}`);
  } catch (e) {
    console.log(`${label.padEnd(28)} ERROR ${e.message}`);
  }
}

(async () => {
  const modes = await api.list('netRemote.sys.caps.validModes');
  console.log('Modes:', modes.map(m => `${m.key}=${m.id}/${m.label}${m.selectable === 0 ? ' (not selectable)' : ''}`).join(', '));
  const dab = modes.find(m => /DAB/i.test(`${m.id} ${m.label}`));
  if (!dab) { console.log('No DAB mode found!'); return; }

  await show('power', 'GET', 'netRemote.sys.power');
  await show('mode (before)', 'GET', 'netRemote.sys.mode');
  await show('SET power=1', 'SET', 'netRemote.sys.power', { value: '1' });
  await show(`SET mode=${dab.key} (DAB)`, 'SET', 'netRemote.sys.mode', { value: String(dab.key) });
  await sleep(4000);
  await show('mode (after)', 'GET', 'netRemote.sys.mode');
  await show('play.info.name', 'GET', 'netRemote.play.info.name');
  await show('play.info.text', 'GET', 'netRemote.play.info.text');
  await show('play.status', 'GET', 'netRemote.play.status');

  await show('nav.state (get)', 'GET', 'netRemote.nav.state');
  await show('SET nav.state=0', 'SET', 'netRemote.nav.state', { value: '0' });
  await show('SET nav.state=1', 'SET', 'netRemote.nav.state', { value: '1' });
  for (let i = 0; i < 5; i++) {
    await show(`nav.status #${i}`, 'GET', 'netRemote.nav.status');
    await sleep(800);
  }
  await show('nav.numItems', 'GET', 'netRemote.nav.numItems');
  await show('nav.caps', 'GET', 'netRemote.nav.caps');
  await show('nav.list (10)', 'LIST_GET_NEXT', 'netRemote.nav.list/-1', { maxItems: '10' });
  await show('nav.list (50)', 'LIST_GET_NEXT', 'netRemote.nav.list/-1', { maxItems: '50' });
  await show('nav.presets', 'LIST_GET_NEXT', 'netRemote.nav.presets/-1', { maxItems: '10' });
  await show('dabScan (get)', 'GET', 'netRemote.nav.action.dabScan');
  await show('dabScanUpdate', 'GET', 'netRemote.nav.dabScanUpdate');
  await show('dabFreqList', 'LIST_GET_NEXT', 'netRemote.sys.caps.dabFreqList/-1', { maxItems: '5' });

  if (doScan) {
    await show('SET dabScan=1', 'SET', 'netRemote.nav.action.dabScan', { value: '1' });
    for (let i = 0; i < 8; i++) {
      await sleep(5000);
      await show(`dabScan after ${(i + 1) * 5}s`, 'GET', 'netRemote.nav.action.dabScan');
      await show('  dabScanUpdate', 'GET', 'netRemote.nav.dabScanUpdate');
    }
  }
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
