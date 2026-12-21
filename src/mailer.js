// Buyer emails. Once a sale has a courier tracking number, the buyer is emailed that the parcel will be
// picked up today (before noon) or tomorrow. Automatic, production only, sales from after the setting was switched on.
// The guard: an email goes out only while NZ Post shows NO scans for the parcel. A parcel already
// collected (e.g. booked through the Trade Me app) never gets one. Every send and skip goes in the log,
// so nothing is emailed twice. Same shape as feedback.js.
const store = require('./store');
const gmail = require('./gmail');
const nz = require('./nzdates');

const PER_RUN = 10; // emails (or attempts) per background check
const MAX_TRIES = 3; // a failed send is retried this many times, then left alone
// Gmail didn't say yes or no (connection dropped, timeout, Gmail server error): the email may have gone out, so it is
// never retried automatically.
const UNSURE = "Gmail didn't confirm it was sent. It may have gone out: check Gmail's Sent folder before sending again.";
// A sale the auto-send must leave alone: sent, skipped, mid-send, maybe sent, or out of retries.
const settled = (r) => !!r && (r.ok || r.skipped || r.pending || r.unsure || (r.tries || 0) >= MAX_TRIES);
const recordOf = (id) => store.gmailLog().find((e) => String(e.purchaseId) === String(id));

// Trade Me dates come back as "/Date(ms)/" in JSON.
const msOf = (d) => {
  const m = /Date\((\d+)/.exec(d || '');
  return m ? +m[1] : Date.parse(d || '') || 0;
};

// Courier pickup day from the computer's (NZ) clock: before noon today, after noon tomorrow, moved on to the
// next business day when that is a weekend or public holiday. phrase reads in a sentence ("today", "tomorrow",
// "on Tuesday"); label is for the details panel ("Today", "Tomorrow", "Tue 29 Dec").
function pickupDay(now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const date = nz.nextBusinessDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() + (now.getHours() < 12 ? 0 : 1)));
  const diff = Math.round((date - today) / 864e5);
  const phrase = diff === 0 ? 'today' : diff === 1 ? 'tomorrow' : `on ${date.toLocaleDateString('en-NZ', { weekday: 'long' })}`;
  const label = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : nz.formatDay(date);
  return { date, phrase, label };
}
const pickupPhrase = (d = new Date()) => pickupDay(d).phrase;

// Rural delivery takes 3 business days after pickup, everything else 1. Rural if the buyer chose a rural
// option (SelectedShipping), or the address carries a rural delivery number such as "RD 1".
function isRural(item) {
  const addr = Object.values(item?.DeliveryAddress || {}).filter((v) => typeof v !== 'object').join(' ');
  return /rural/i.test(String(item?.SelectedShipping || '')) || /\bR\.?D\.?\s*\d+\b/i.test(addr);
}

// Estimated delivery: `days` business days after the pickup day (see pickupDay).
function deliveryEstimate({ now = new Date(), rural = false } = {}) {
  const days = rural ? 3 : 1;
  const date = nz.addBusinessDays(pickupDay(now).date, days);
  return { text: nz.formatDay(date), rural: !!rural, earliest: date, latest: date };
}

// NZ Post's public tracking page takes the number with no spaces or dashes.
const trackingUrl = (ref) => `https://www.nzpost.co.nz/tools/tracking?trackid=${String(ref || '').replace(/[^A-Za-z0-9]/g, '')}`;

// The seller's Trade Me listings (the "Listings from <seller>" page). null when the account has no member number.
const listingsUrl = (memberId) => (memberId ? `https://www.trademe.co.nz/a/marketplace/search?member_listing=${encodeURIComponent(String(memberId))}` : null);

// {token} → its value. A token with no value (or not in the list) comes out as nothing.
const render = (tpl, vars) =>
  String(tpl || '').replace(/\{(\w+)\}/g, (_, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : ''));

// Sample values for the Settings preview and the test email.
const sample = (seller) => {
  const now = new Date();
  return {
    buyer: 'Sam',
    item: 'Example sneakers',
    tracking: '00794210393023352342',
    trackingUrl: trackingUrl('00794210393023352342'),
    courier: 'NZ Post',
    pickup: pickupPhrase(now),
    pickupLabel: pickupDay(now).label,
    delivery: deliveryEstimate({ now, rural: false }).text,
    deliveryRural: '',
    seller: seller || 'Your shop',
  };
};

const tmplOf = (link) => ({ subject: link.subject || store.GMAIL_TEMPLATE.subject, body: link.body || store.GMAIL_TEMPLATE.body });

// ---- HTML email ----------------------------------------------------------------------------------
// Email-safe markup only: nested tables, inline styles, no images, no external assets.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const FONT = "-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Helvetica, Arial, sans-serif";
const MONO = 'ui-monospace, Menlo, Consolas, monospace';
const validHex = (c, fallback) => (/^#[0-9a-f]{6}$/i.test(String(c ?? '')) ? String(c) : fallback);

// Black or white text, whichever reads better on the colour (relative luminance above 0.55 → black).
function contrastText(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(String(hex || ''))) return '#FFFFFF';
  const lin = (i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
  // Whichever of near-black (#111111, L ≈ 0.0056) or white reads better (WCAG contrast ratio).
  return (L + 0.05) / 0.0556 >= 1.05 / (L + 0.05) ? '#111111' : '#FFFFFF';
}

// Escaped text with bare http(s) links turned into links. Escapes first, so nothing in the text can inject markup.
const URL_RE = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)]/g;
function inline(text) {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    out += esc(text.slice(last, m.index)) + `<a href="${esc(m[0])}" style="color:#111111;text-decoration:underline;">${esc(m[0])}</a>`;
    last = m.index + m[0].length;
  }
  return out + esc(text.slice(last));
}

// Paragraphs on blank lines; single newlines become line breaks.
function messageHtml(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 16px;">${p.split('\n').map((l) => inline(l.trim())).join('<br>')}</p>`)
    .join('');
}

// One label/value row of the details panel. Rows after the first get a hairline above them.
function detailRow(label, value, { first = false, mono = false } = {}) {
  return `<tr><td${first ? '' : ' style="border-top:1px solid #F0F0F0;"'}>
<div style="font-size:12px;line-height:16px;letter-spacing:0.6px;text-transform:uppercase;color:#6B6B6B;padding-top:14px;">${label}</div>
<div style="font-size:15px;line-height:21px;color:#111111;padding-bottom:14px;word-break:break-word;${mono ? `font-family:${MONO};` : ''}">${value}</div>
</td></tr>`;
}

// The email. vars are the {token} values (sample() for previews); subject and body are the templates.
function emailHtml({ brand, vars, subject, body, listingsUrl: shopUrl }) {
  const color = validHex(brand?.color, '#111111');
  const bg = validHex(brand?.bg, '#F4F4F2');
  const ct = contrastText(color);
  const name = esc(String(brand?.name || '').trim() || 'Your shop');
  const title = esc(render(subject, vars));
  const preheader = esc(render('Arriving {delivery} · Tracking {tracking}', vars));
  const pickup = String(vars.pickup || '');
  const rural = vars.deliveryRural ? ` <span style="font-size:12px;color:#6B6B6B;">· ${esc(vars.deliveryRural)}</span>` : '';
  const panel = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px;border:1px solid #E6E6E6;border-radius:8px;">
<tr><td style="padding:4px 20px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${detailRow('Item', esc(vars.item), { first: true })}
${detailRow('Courier', esc(vars.courier))}
${detailRow('Pickup', esc(vars.pickupLabel || pickup.charAt(0).toUpperCase() + pickup.slice(1)))}
${detailRow('Estimated delivery', esc(vars.delivery || '') + rural)}
${detailRow('Tracking number', esc(vars.tracking), { mono: true })}
</table>
</td></tr>
</table>`;
  const button = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;">
<tr><td style="border-radius:6px;background:${color};">
<a href="${esc(vars.trackingUrl)}" style="display:inline-block;padding:14px 24px;border-radius:6px;background:${color};color:${ct};font-family:${FONT};font-size:15px;font-weight:600;line-height:20px;text-decoration:none;">Track parcel</a>
</td></tr>
</table>`;
  const words = lineWords(brand, vars);
  const feedback = brand?.feedback
    ? `<p style="margin:24px 0 0;font-size:14px;line-height:1.6;color:#444444;">${esc(words.feedback)}</p>`
    : '';
  const shop = brand?.shop && shopUrl
    ? `<p style="margin:16px 0 0;font-size:14px;line-height:1.6;"><a href="${esc(shopUrl)}" style="color:#111111;text-decoration:underline;">${esc(words.shop)}</a></p>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${title}</title>
</head>
<body style="margin:0;padding:0;background:${bg};">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${bg};">
<tr><td align="center" style="padding:24px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;">
<tr><td style="background:${color};padding:28px 32px;border-radius:12px 12px 0 0;font-family:${FONT};font-size:22px;font-weight:700;letter-spacing:-0.5px;line-height:28px;color:${ct};">${name}</td></tr>
<tr><td style="background:#FFFFFF;padding:32px;border-radius:0 0 12px 12px;font-family:${FONT};font-size:15px;line-height:1.6;color:#111111;">
${messageHtml(render(body, vars))}
${panel}
${button}
${feedback}
${shop}
</td></tr>
<tr><td align="center" style="padding:20px;font-family:${FONT};font-size:12px;line-height:18px;color:#8A8A8A;">${name} · Sold on Trade Me</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

// The wording of the two optional lines (feedback note, Shop more link). Tokens render with the email vars, and
// {seller} is the brand name here, as the shop line always showed it. An empty brand text uses the default.
// Plain text: the caller escapes for HTML where needed.
function lineWords(brand, vars) {
  const v = { ...vars, seller: String(brand?.name || '').trim() || vars.seller };
  const d = store.GMAIL_BRAND_TEXT;
  const words = (custom, fallback) => render(custom || fallback, v).trim() || render(fallback, v).trim();
  return { feedback: words(brand?.feedbackText, d.feedbackText), shop: words(brand?.shopText, d.shopText) };
}

// The plain-text part: the same message for mail clients that don't show HTML.
function emailText({ brand, vars, body, listingsUrl: shopUrl }) {
  const lines = [
    render(body, vars).replace(/\r\n?/g, '\n').trim(),
    '',
    `Tracking number: ${vars.tracking}`,
    `Track it: ${vars.trackingUrl}`,
    `Estimated delivery: ${vars.delivery || ''}`,
  ];
  const words = lineWords(brand, vars);
  if (brand?.feedback) lines.push('', words.feedback);
  if (brand?.shop && shopUrl) lines.push('', words.shop, shopUrl);
  return lines.join('\n') + '\n';
}

// Both parts of one email for an account: subject, plain text and HTML, using the account's brand.
function compose({ acc, t, vars }) {
  const brand = store.gmailBrand(acc.id, acc.nickname);
  const shopUrl = listingsUrl(acc.memberId);
  return {
    subject: render(t.subject, vars),
    body: emailText({ brand, vars, body: t.body, listingsUrl: shopUrl }),
    html: emailHtml({ brand, vars, subject: t.subject, body: t.body, listingsUrl: shopUrl }),
  };
}

// The Gmail link an account can send buyer email from: production only, and connected. Throws otherwise.
function linkFor(acc) {
  if (acc.env !== 'production') throw new Error('Buyer emails are for production accounts only.');
  const link = store.gmailAccount(acc.id);
  if (!link) throw new Error('Connect Gmail for this account first.');
  return link;
}

// One sold item's buyer email, built the same way for the background run and the manual "Send email…" preview:
// same {token} values, brand, wording and delivery estimate. `link` carries the account's wording (defaults to
// the stored one). Throws when no parcel is booked yet.
function buildForItem({ acc, item, link = store.gmailAccount(acc.id), now = new Date() }) {
  const p = (item.TrackedParcels || []).find((x) => x.TrackingReference);
  if (!p) throw new Error('No tracking number booked for this sale yet.');
  const est = deliveryEstimate({ now, rural: isRural(item) });
  const vars = {
    buyer: item.Buyer?.Nickname || item.DeliveryAddress?.Name || 'there',
    item: item.Title,
    tracking: p.TrackingReference,
    trackingUrl: trackingUrl(p.TrackingReference),
    courier: p.CourierCompanyName || 'the courier',
    pickup: pickupPhrase(now),
    pickupLabel: pickupDay(now).label,
    delivery: est.text,
    deliveryRural: est.rural ? 'Rural' : '',
    seller: acc.nickname,
  };
  const built = compose({ acc, t: tmplOf(link || {}), vars });
  const first = String(item.Buyer?.FirstName || '').trim();
  const nick = String(item.Buyer?.Nickname || '').trim();
  return {
    subject: built.subject,
    html: built.html,
    text: built.body,
    to: String(item.Buyer?.Email || '').trim(),
    toName: first && nick ? `${first} (${nick})` : first || nick || 'the buyer',
    firstName: first || nick || 'buyer',
    purchaseId: String(item.PurchaseId || ''),
    title: item.Title,
    vars,
  };
}

// The sale's row from Trade Me's last 45 days, fetched fresh. Pages like soldList does (200 rows a page, up to 10).
// Throws when it isn't there.
async function findSold({ tm, acc, purchaseId }) {
  const want = String(purchaseId || '');
  for (let page = 1; page <= 10; page++) {
    const r = await tm.api(acc, 'GET', `/v1/MyTradeMe/SoldItems/Last45Days.json?page=${page}&rows=200&photo_size=List`);
    const item = (r?.List || []).find((i) => String(i.PurchaseId || '') === want);
    if (item) return item;
    if (!r?.List?.length || page * (r.PageSize || 200) >= r.TotalCount) break;
  }
  throw new Error("Couldn't find that sale on Trade Me.");
}

// Manual send from the Sold menu, for one sale, now. Ignores the "since" date and the picked-up check on purpose.
// Record protocol as in run(): a pending record first, then ok or the failure. The log keeps one record per
// purchase, so the ok record replaces an earlier skipped one. Manual records get tries = MAX_TRIES, so the
// background run never retries a failed manual send by itself (the Sold menu offers it again).
async function sendSale({ tm, acc, purchaseId }) {
  const g = store.gmailConfig();
  const link = linkFor(acc);
  if (!g.clientId || !g.clientSecret) throw new Error("Google sign-in isn't set up in this build of Tagline.");
  const id = String(purchaseId || '');
  const rec = store.gmailLog().find((e) => String(e.purchaseId) === id);
  if (rec?.ok) throw new Error('Already emailed.');
  // A pending record means a send was started and never finished: it may have gone out, so don't send again.
  if (rec?.pending) throw new Error('An email for this sale is already being sent, or may have gone out. Check the Gmail Sent folder first.');
  const item = await findSold({ tm, acc, purchaseId: id });
  const msg = buildForItem({ acc, item, link });
  if (!msg.to) throw new Error("Trade Me didn't give a buyer email for this sale.");
  const token = await gmail.accessToken({ clientId: g.clientId, clientSecret: g.clientSecret, refreshToken: link.refreshToken });
  // Look again after the waits above: the auto-send may have emailed this buyer meanwhile. No await between this
  // check and the 'pending' write, so nothing can slip in.
  const now = recordOf(id);
  if (now?.ok) throw new Error('Already emailed.');
  if (now?.pending) throw new Error('An email for this sale is already being sent, or may have gone out. Check the Gmail Sent folder first.');
  const base = { purchaseId: id, accountId: acc.id, title: msg.title, to: msg.to, reason: '', tries: MAX_TRIES };
  const at = () => new Date().toISOString();
  store.gmailRecord({ ...base, ok: false, pending: true, skipped: false, error: '', at: at() });
  let ok = false;
  let error = '';
  let unsure = false;
  try {
    await gmail.send({ accessToken: token, fromName: acc.nickname, fromEmail: link.email, to: msg.to, subject: msg.subject, body: msg.text, html: msg.html });
    ok = true;
  } catch (e) {
    unsure = !e.rejected;
    error = unsure ? UNSURE : e.message;
  }
  store.gmailRecord({ ...base, ok, unsure, pending: false, skipped: false, error, at: at() });
  if (!ok) throw new Error(error || 'The email could not be sent.');
  return { firstName: msg.firstName };
}

// NZ Post logs these as soon as a courier is booked, before anyone has touched the parcel.
const BOOKING_EVENT = /tracking number allocated|pickup request/i;
// Picked up once NZ Post shows any event other than the booking ones (e.g. "Collected from sender").
const pickedUp = (events) => (events || []).some((e) => !BOOKING_EVENT.test(String(e.status || '')));

// Background run: called from the sales/questions timer. track is main.js's NZ Post lookup.
async function run({ tm, accounts, track }) {
  const g = store.gmailConfig();
  if (!g.auto || !g.since || !g.clientId || !g.clientSecret) return;
  const since = Date.parse(g.since);
  const recs = new Map(store.gmailLog().map((e) => [String(e.purchaseId), e]));
  let attempts = 0;
  for (const acc of accounts) {
    if (acc.env !== 'production') continue;
    const link = store.gmailAccount(acc.id);
    if (!link) continue; // no Gmail connected for this Trade Me account
    const sold = await tm.api(acc, 'GET', '/v1/MyTradeMe/SoldItems/Last45Days.json?rows=200&photo_size=List').catch(() => null);
    let token = null; // the Gmail access token, fetched on the first send for this account
    for (const i of sold?.List || []) {
      if (attempts >= PER_RUN) return;
      const id = String(i.PurchaseId || '');
      const rec = recs.get(id);
      // Handled (sent, skipped, or a send still in flight): never touched again. Failed sends retry, up to MAX_TRIES.
      if (!id || settled(rec)) continue;
      if (msOf(i.SoldDate) < since) continue;
      // No parcel booked yet: not ready, so look again next run (nothing is logged).
      const parcels = (i.TrackedParcels || []).filter((p) => p.TrackingReference);
      if (!parcels.length) continue;
      const title = i.Title;
      const at = () => new Date().toISOString();
      const skip = (reason) => store.gmailRecord({ purchaseId: id, accountId: acc.id, title, to: i.Buyer?.Email || '', ok: false, skipped: true, reason, error: '', at: at() });

      // Tracking guard. A courier scan (or delivered) means it's already been picked up: skip and remember it.
      // Booking events (tracking number allocated, pickup request received/allocated to driver) are not scans.
      // A lookup that errors means we can't tell, so the sale is left for next run. Never send blind.
      let scanned = false;
      let unknown = false;
      for (const p of parcels) {
        const t = await track(p.TrackingReference).catch(() => null);
        if (!t) {
          unknown = true;
          break;
        }
        if (t.delivered || pickedUp(t.events)) {
          scanned = true;
          break;
        }
      }
      if (unknown) continue;
      if (scanned) {
        skip('already scanned by the courier');
        continue;
      }

      const to = String(i.Buyer?.Email || '').trim();
      if (!to) {
        skip('no buyer email');
        continue;
      }

      attempts++;
      if (!token) {
        try {
          token = await gmail.accessToken({ clientId: g.clientId, clientSecret: g.clientSecret, refreshToken: link.refreshToken });
        } catch (e) {
          // Connection problem, not this sale's fault: stop this account for the run and say why.
          console.warn('[buyer email]', acc.nickname, e.message);
          break;
        }
      }

      // Look again now: while this run waited on NZ Post and Google, Send email… may have emailed this buyer.
      // The check and the 'pending' write below run with no await between them, so nothing can slip in.
      if (settled(recordOf(id))) continue;
      const tries = (rec?.tries || 0) + 1;
      // Written before sending: if the app stops mid-send, this stays as 'pending' and is never retried (no double email).
      store.gmailRecord({ purchaseId: id, accountId: acc.id, title, to, ok: false, pending: true, skipped: false, reason: '', error: '', tries, at: at() });
      let ok = false;
      let error = '';
      let unsure = false;
      try {
        const msg = buildForItem({ acc, item: i, link });
        await gmail.send({ accessToken: token, fromName: acc.nickname, fromEmail: link.email, to, subject: msg.subject, body: msg.text, html: msg.html });
        ok = true;
      } catch (e) {
        unsure = !e.rejected;
        error = unsure ? UNSURE : e.message;
      }
      store.gmailRecord({ purchaseId: id, accountId: acc.id, title, to, ok, unsure, skipped: false, reason: '', error, tries: unsure ? MAX_TRIES : tries, at: at() });
      if (!ok) console.warn('[buyer email]', title, error);
    }
  }
}

// Settings → Buyer emails → "Send test": the saved wording with sample data, to the connected address.
async function test({ acc }) {
  const g = store.gmailConfig();
  const link = store.gmailAccount(acc.id);
  if (!link) throw new Error('Connect Gmail for this account first.');
  const token = await gmail.accessToken({ clientId: g.clientId, clientSecret: g.clientSecret, refreshToken: link.refreshToken });
  const t = tmplOf(link);
  const vars = sample(acc.nickname);
  await gmail.send({ accessToken: token, fromName: acc.nickname, fromEmail: link.email, to: link.email, ...compose({ acc, t, vars }) });
  return { to: link.email };
}

module.exports = { pickedUp, run, test, sendSale, findSold, buildForItem, linkFor, render, pickupPhrase, pickupDay, isRural, deliveryEstimate, sample, trackingUrl, listingsUrl, contrastText, emailHtml, emailText };
