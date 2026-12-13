// Buyer emails. Once a sale has a courier tracking number, the buyer is emailed that the parcel will be
// picked up today or tomorrow. Automatic, production only, sales from after the setting was switched on.
// The guard: an email goes out only while NZ Post shows NO scans for the parcel. A parcel already
// collected (e.g. booked through the Trade Me app) never gets one. Every send and skip goes in the log,
// so nothing is emailed twice. Same shape as feedback.js.
const store = require('./store');
const gmail = require('./gmail');

const PER_RUN = 10; // emails (or attempts) per background check
const MAX_TRIES = 3; // a failed send is retried this many times, then left alone

// Trade Me dates come back as "/Date(ms)/" in JSON.
const msOf = (d) => {
  const m = /Date\((\d+)/.exec(d || '');
  return m ? +m[1] : Date.parse(d || '') || 0;
};

// NZ local time (the computer's clock): before noon "today or tomorrow", after that "tomorrow".
const pickupPhrase = (d = new Date()) => (d.getHours() < 12 ? 'today or tomorrow' : 'tomorrow');

// NZ Post's public tracking page takes the number with no spaces or dashes.
const trackingUrl = (ref) => `https://www.nzpost.co.nz/tracking/${String(ref || '').replace(/[^A-Za-z0-9]/g, '')}`;

// {token} → its value. A token with no value (or not in the list) comes out as nothing.
const render = (tpl, vars) =>
  String(tpl || '').replace(/\{(\w+)\}/g, (_, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : ''));

// Sample values for the Settings preview and the test email.
const sample = (seller) => ({
  buyer: 'Sam',
  item: 'Example sneakers',
  tracking: '00794210393023352342',
  trackingUrl: trackingUrl('00794210393023352342'),
  courier: 'NZ Post',
  pickup: pickupPhrase(),
  seller: seller || 'Your shop',
});

const tmplOf = (link) => ({ subject: link.subject || store.GMAIL_TEMPLATE.subject, body: link.body || store.GMAIL_TEMPLATE.body });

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
      if (!id || rec?.ok || rec?.skipped || rec?.pending || (rec?.tries || 0) >= MAX_TRIES) continue;
      if (msOf(i.SoldDate) < since) continue;
      // No parcel booked yet: not ready, so look again next run (nothing is logged).
      const parcels = (i.TrackedParcels || []).filter((p) => p.TrackingReference);
      if (!parcels.length) continue;
      const title = i.Title;
      const at = () => new Date().toISOString();
      const skip = (reason) => store.gmailRecord({ purchaseId: id, accountId: acc.id, title, to: i.Buyer?.Email || '', ok: false, skipped: true, reason, error: '', at: at() });

      // Tracking guard. Any scan (or delivered) means it's already been picked up: skip and remember it.
      // A lookup that errors means we can't tell, so the sale is left for next run. Never send blind.
      let scanned = false;
      let unknown = false;
      for (const p of parcels) {
        const t = await track(p.TrackingReference).catch(() => null);
        if (!t) {
          unknown = true;
          break;
        }
        if (t.delivered || t.events?.length) {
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

      const p = parcels[0];
      const vars = {
        buyer: i.Buyer?.Nickname || i.DeliveryAddress?.Name || 'there',
        item: title,
        tracking: p.TrackingReference,
        trackingUrl: trackingUrl(p.TrackingReference),
        courier: p.CourierCompanyName || 'the courier',
        pickup: pickupPhrase(),
        seller: acc.nickname,
      };
      const t = tmplOf(link);
      const tries = (rec?.tries || 0) + 1;
      // Written before sending: if the app stops mid-send, this stays as 'pending' and is never retried (no double email).
      store.gmailRecord({ purchaseId: id, accountId: acc.id, title, to, ok: false, pending: true, skipped: false, reason: '', error: '', tries, at: at() });
      let ok = false;
      let error = '';
      try {
        await gmail.send({ accessToken: token, fromName: acc.nickname, fromEmail: link.email, to, subject: render(t.subject, vars), body: render(t.body, vars) });
        ok = true;
      } catch (e) {
        error = e.message;
      }
      store.gmailRecord({ purchaseId: id, accountId: acc.id, title, to, ok, skipped: false, reason: '', error, tries, at: at() });
      if (!ok) console.warn('[buyer email]', title, error);
    }
  }
}

// Settings → Buyer emails → "Send test": the saved wording with sample data, to the connected address.
async function test({ acc }) {
  const g = store.gmailConfig();
  if (!g.clientId || !g.clientSecret) throw new Error('Add the Google client ID and secret first.');
  const link = store.gmailAccount(acc.id);
  if (!link) throw new Error('Connect Gmail for this account first.');
  const token = await gmail.accessToken({ clientId: g.clientId, clientSecret: g.clientSecret, refreshToken: link.refreshToken });
  const t = tmplOf(link);
  const vars = sample(acc.nickname);
  await gmail.send({ accessToken: token, fromName: acc.nickname, fromEmail: link.email, to: link.email, subject: render(t.subject, vars), body: render(t.body, vars) });
  return { to: link.email };
}

module.exports = { run, test, render, pickupPhrase, sample, trackingUrl };
