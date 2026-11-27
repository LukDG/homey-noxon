'use strict';

/**
 * Map a Frontier mode ({ id, label }) to one of the fixed values of the
 * noxon_mode capability. Returns null for modes we don't map (they are still
 * available through the "select source" flow card).
 */
// Sources of the Noxon A550 (DMR and NETWORK are not selectable)
const MODE_TYPES = ['ir', 'music', 'dab', 'fm'];

function modeType(mode) {
  const s = `${mode.id || ''} ${mode.label || ''}`.toUpperCase();
  if (/AMAZON|DEEZER|TIDAL|QOBUZ|NAPSTER|PODCAST|ALEXA/.test(s)) return null;
  if (/\bIR\b|INTERNET/.test(s)) return 'ir';
  if (/DAB/.test(s)) return 'dab';
  if (/\bFM\b/.test(s)) return 'fm';
  if (/\bMP\b|MUSIC|MUZIEK/.test(s)) return 'music';
  return null;
}

module.exports = { MODE_TYPES, modeType };
