'use strict';

// Search the LAN for Frontier/Noxon radios via UPnP (SSDP), from your PC:
//   node test/discover.js [pin]
const { ssdpSearch, discoverRadios } = require('../lib/Discovery');

(async () => {
  const answers = await ssdpSearch({ timeout: 4000 });
  for (const [ip, h] of answers) console.log('SSDP', ip, h.st || h.nt || '', h.usn || '', h.server || '');
  console.log('\nRadios:', await discoverRadios({ pin: process.argv[2] || '1234' }));
})();
