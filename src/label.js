// Courier label HTML for the label printer (see label:print in main.js). Self-contained: no scripts,
// no outside resources. Pure: nothing here stores or logs the address it is given.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Tracking number as printed on the parcel: 20 digits as five groups of four, anything else as it is.
const groupRef = (ref) => (/^\d{20}$/.test(ref) ? ref.match(/.{4}/g).join('-') : ref);

// Sizes in mm. width is across the roll, length along the feed. rotate turns the content 90° so the
// number runs along the length (the way a 50 × 80 mm label is written on).
function labelHtml({ ref, courier, address }, { width, length, rotate }) {
  const num = groupRef(String(ref));
  // The content box before it is turned: sideways, its width runs along the label's length.
  const w = rotate ? length : width;
  const h = rotate ? width : length;
  // Arial/Helvetica bold: the 24 characters of a grouped 20-digit number are about 12.5em wide.
  const numMm = ((w - 6) / 12.5) * (24 / num.length);
  const courierMm = 3.2;
  // Address: as large as fits five lines in the height left under the courier and the number.
  const addrMm = Math.min(4.5, Math.max(2.5, (h - 6 - courierMm * 1.3 - numMm * 1.15 - 2) / (5 * 1.25)));
  const lines = address ? [address.name, ...(address.lines || [])].filter(Boolean) : [];
  const f = (n) => n.toFixed(2);
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Label</title><style>
@page { size: ${f(width)}mm ${f(length)}mm; margin: 0 }
html, body { margin: 0; padding: 0; background: #fff; color: #000; }
.page { position: relative; width: ${f(width)}mm; height: ${f(length)}mm; overflow: hidden; }
.box { position: absolute; left: 0; top: 0; width: ${f(w)}mm; height: ${f(h)}mm; padding: 3mm; box-sizing: border-box; overflow: hidden;
  display: flex; flex-direction: column; font-family: Arial, Helvetica, sans-serif;
  transform-origin: 0 0; ${rotate ? `transform: translate(${f(width)}mm, 0) rotate(90deg);` : ''} }
.courier { font-size: ${f(courierMm)}mm; font-weight: 700; text-transform: uppercase; letter-spacing: 0.2mm; line-height: 1.2; }
.num { font-size: ${f(numMm)}mm; font-weight: 700; white-space: nowrap; line-height: 1.1; margin: 1mm 0 1.5mm; }
.addr { font-size: ${f(addrMm)}mm; line-height: 1.25; overflow: hidden; word-break: break-word; }
</style></head><body><div class="page"><div class="box">
<div class="courier">${esc(courier || 'Courier')}</div>
<div class="num">${esc(num)}</div>
${lines.length ? `<div class="addr">${lines.map((l) => `<div>${esc(l)}</div>`).join('')}</div>` : ''}
</div></div></body></html>`;
}

module.exports = { labelHtml, groupRef };
