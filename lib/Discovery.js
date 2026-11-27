'use strict';

const dgram = require('dgram');
const FsApi = require('./FsApi');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;

// Frontier Silicon radios answer to one or more of these search targets
const SEARCH_TARGETS = [
  'urn:schemas-frontier-silicon-com:undok:fsapi:1',
  'urn:schemas-frontier-silicon-com:fs_reference:fsapi:1',
  'urn:schemas-upnp-org:device:MediaRenderer:1',
  'ssdp:all',
];

function parseHeaders(msg) {
  const headers = {};
  String(msg).split(/\r?\n/).slice(1).forEach(line => {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  });
  return headers;
}

/**
 * Send SSDP M-SEARCH requests and collect the IP addresses that answer.
 * @returns {Promise<Map<string, object>>} ip -> headers of the first answer
 */
function ssdpSearch({ timeout = 4000 } = {}) {
  return new Promise(resolve => {
    const found = new Map();
    let socket;
    try {
      socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch (err) {
      resolve(found);
      return;
    }

    const finish = () => {
      try { socket.close(); } catch (e) { /* ignore */ }
      resolve(found);
    };

    socket.on('message', (msg, rinfo) => {
      if (!found.has(rinfo.address)) found.set(rinfo.address, parseHeaders(msg));
    });
    socket.on('error', finish);

    socket.bind(0, () => {
      try { socket.setMulticastTTL(4); } catch (e) { /* ignore */ }
      SEARCH_TARGETS.forEach((st, i) => {
        const req = [
          'M-SEARCH * HTTP/1.1',
          `HOST: ${SSDP_ADDR}:${SSDP_PORT}`,
          'MAN: "ssdp:discover"',
          'MX: 2',
          `ST: ${st}`,
          '', '',
        ].join('\r\n');
        // send each a couple of times, UDP is lossy
        [0, 600].forEach(delay => setTimeout(() => {
          socket.send(req, SSDP_PORT, SSDP_ADDR, () => {});
        }, delay + i * 50));
      });
    });

    setTimeout(finish, timeout);
  });
}

function udnFromHeaders(headers = {}) {
  const m = String(headers.usn || '').match(/uuid:([0-9a-f-]+)/i);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Find Frontier Silicon (FSAPI) radios on the LAN.
 * Every IP that answers SSDP is checked with a FSAPI request.
 * @returns {Promise<Array<{ip, name, radioId, udn, pinOk, volumeSteps, version}>>}
 */
async function discoverRadios({ pin = '1234', timeout = 4000, log = () => {} } = {}) {
  const answers = await ssdpSearch({ timeout });
  log(`SSDP: ${answers.size} device(s) answered`);

  const checks = [...answers.entries()].map(async ([ip, headers]) => {
    const api = new FsApi({ host: ip, pin, timeout: 2500 });
    try {
      await api.get('netRemote.sys.info.friendlyName');
    } catch (err) {
      const looksFrontier = /frontier|fsapi|undok|fsl/i.test(JSON.stringify(headers));
      if (err.status === 'FS_PIN' && looksFrontier) {
        // it is a Frontier radio, but with another PIN
        return { ip, name: ip, radioId: null, udn: udnFromHeaders(headers), pinOk: false };
      }
      return null; // not a Frontier radio
    }
    const info = await api.getInfo();
    return {
      ip,
      name: info.friendlyName || 'Noxon',
      radioId: info.radioId || null,
      udn: udnFromHeaders(headers),
      pinOk: true,
      volumeSteps: info.volumeSteps,
      version: info.version,
    };
  });

  const results = (await Promise.all(checks)).filter(Boolean);
  log(`FSAPI radios: ${results.map(r => `${r.name}@${r.ip}`).join(', ') || 'none'}`);
  return results;
}

module.exports = { discoverRadios, ssdpSearch };
