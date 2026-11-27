'use strict';

// Check how the radio offers DAB slideshow (SLS) images.
//   node test/sls.js <ip> [pin]
// Put the radio on a DAB station that sends slides first.
// Watches graphicUri for 60 s, downloads every image and saves it in test/sls/.
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const FsApi = require('../lib/FsApi');

const host = process.argv[2] || '192.168.169.217';
const api = new FsApi({ host, pin: process.argv[3] || '1234' });
const outDir = path.join(__dirname, 'sls');
fs.mkdirSync(outDir, { recursive: true });

function download(url) {
  return new Promise((resolve, reject) => {
    http.get(url, { timeout: 5000 }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

(async () => {
  console.log('mode   :', await api.get('netRemote.sys.mode'));
  console.log('station:', await api.get('netRemote.play.info.name').catch(e => e.message));
  const seen = new Set();
  for (let i = 0; i < 12; i++) {
    const uri = await api.get('netRemote.play.info.graphicUri').catch(e => `ERROR ${e.message}`);
    let info = '';
    if (/^https?:\/\//.test(uri)) {
      try {
        const r = await download(uri);
        const hash = crypto.createHash('md5').update(r.body).digest('hex').slice(0, 8);
        info = `HTTP ${r.status} ${r.type} ${r.body.length} bytes md5 ${hash}`;
        if (!seen.has(hash) && r.status === 200 && r.body.length) {
          seen.add(hash);
          const ext = /png/.test(r.type || '') ? 'png' : 'jpg';
          fs.writeFileSync(path.join(outDir, `slide-${seen.size}.${ext}`), r.body);
          info += '  -> saved';
        }
      } catch (e) {
        info = `download failed: ${e.message}`;
      }
    }
    console.log(`${String(i * 5).padStart(2)}s  ${uri || '(empty)'}  ${info}`);
    await new Promise(r => setTimeout(r, 5000));
  }
  console.log(`\n${seen.size} different image(s) saved in test/sls/`);
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
