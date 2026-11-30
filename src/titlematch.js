// Shared title tests for "is this listing the same product as ours?", used by the similar-listings
// search (price:comps in main.js) and the latest-sold check (sold.js). Keeping them here means both
// agree on what counts as a match.
const sku = require('./sku');

const STOP = new Set(['retro', 'men', 'mens', 'womens', 'wmns', 'women', 'unisex', 'shoes', 'shoe', 'sneakers', 'sneaker', 'the', 'and', 'og', 'new', 'brand']);
const CODE_RES = Object.values(sku.BRANDS).map((b) => new RegExp('\\b' + b.re.source.replace(/^\^|\$$/g, '').replace('(?=.{6})', '') + '\\b', 'gi'));
// Kids/infant pairs sell for far less; skip them unless the item itself is a kids' version.
const KIDS = /\b(infants?|toddlers?|td|ps|gs|pre-?school|grade school|youth|kids?|baby|\d{1,2}(\.5)?\s?[cy])\b/i;

// Words from the product name that identify it (brand, filler and stop words removed).
function queryTokens(name, brand) {
  return String(name || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOP.has(t) && t !== String(brand || '').toLowerCase());
}

// exact: the title carries our style code. ok: it is the same product (our code, or every name word
// present with no different style code in the title).
function titleTest(title, code, tokens) {
  const raw = String(title || '');
  const t = raw.toLowerCase();
  const codes = CODE_RES.flatMap((re) => raw.toUpperCase().match(re) || []);
  const hasCode = !!code && (t.includes(code.toLowerCase()) || codes.includes(code));
  const nameMatch = tokens.length >= 2 && tokens.every((w) => t.includes(w));
  const otherCode = codes.length && !codes.includes(code);
  return { exact: hasCode, ok: hasCode || (nameMatch && !otherCode) };
}

module.exports = { KIDS, queryTokens, titleTest };
