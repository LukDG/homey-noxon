'use strict';

// Quick check from your PC (same LAN as the radio):
//   node test/probe.js 192.168.169.217 [pin]
const FsApi = require('../lib/FsApi');

(async () => {
  const host = process.argv[2] || '192.168.169.217';
  const pin = process.argv[3] || '1234';
  const api = new FsApi({ host, pin });

  console.log('Info     :', await api.getInfo());
  console.log('Power    :', await api.get('netRemote.sys.power'));
  console.log('Volume   :', await api.get('netRemote.sys.audio.volume'));
  console.log('Mute     :', await api.get('netRemote.sys.audio.mute').catch(e => e.message));
  console.log('Mode     :', await api.get('netRemote.sys.mode'));
  console.log('Modes    :', await api.getModes());
  console.log('Status   :', FsApi.PLAY_STATUS[await api.get('netRemote.play.status').catch(() => -1)]);
  console.log('Name     :', await api.get('netRemote.play.info.name').catch(e => e.message));
  console.log('Text     :', await api.get('netRemote.play.info.text').catch(e => e.message));
  console.log('Art      :', await api.get('netRemote.play.info.graphicUri').catch(e => e.message));
  console.log('Presets  :', await api.getPresets().catch(e => e.message));
})().catch(err => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
