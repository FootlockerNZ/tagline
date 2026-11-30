// Settings + accounts persisted as JSON in the app's userData folder.
// Token secrets are encrypted with the OS keychain (safeStorage) when available.
const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');

const file = () => path.join(app.getPath('userData'), 'settings.json');

const DEFAULTS = {
  env: 'production', // 'production' | 'sandbox'
  consumer: {
    production: { key: '', secret: '' },
    sandbox: { key: '', secret: '' },
  },
  accounts: [], // { id, env, nickname, memberId, token, secret (encrypted), addedAt }
  defaultAccountId: null,
  payment: { ping: true, afterpay: true, cash: false },
  shipping: [
    { method: 'Nationwide courier', price: 8 },
    { method: 'Rural delivery', price: 13 },
  ],
  pickup: 1, // 1 Allow, 2 Demand, 3 Forbid
  duration: 7,
  listingType: 'buynow', // 'buynow' | 'auction'
  isBrandNew: true,
  allowOffers: false, // Trade Me "Make an Offer"
  category: { number: '', path: '' },
  titleTemplate: '',
  descriptionTemplate:
    '',
  history: [], // { listingId, title, sku, accountNickname, env, price, at }
  // Listing sections: each has its own category + defaults. Seeded from the fields above on first run.
  profiles: [],
  accountProfiles: {}, // accountId → its own sections (falls back to `profiles`)
  lastProfileId: null,
  // Listings archived from the Relist page: never relisted through the app.
  // listingId → { env, memberId, title, price, picture, endDate, archivedAt }
  relistArchive: {},
  trace: { token: '' }, // Trace (jointrace.co) bearer token for product lookup, encrypted
  courierCost: 0, // what you pay the courier per parcel; comes off payouts
  openai: { key: '' }, // OpenAI API key for AI photos, encrypted
  ai: { model: 'gpt-image-2.6-sunburst', quality: 'high', prompt: '' }, // AI photo settings; '' prompt = built-in default
  // Discord webhook (URL encrypted). events: which kinds of message to send.
  // seen: sale/question ids already announced, so each is only posted once.
  discord: { url: '', events: { activity: true, sales: true, questions: true }, seen: { sales: [], questions: [] }, primed: false },
  // Auto feedback for buyers (Positive only, once delivered). since = when it was switched on: older sales are left alone.
  // log: one entry per purchase we tried, newest first, so nothing is posted twice.
  feedback: { auto: false, style: '', since: null, log: [] },
  // Settings → General.
  general: {
    startTab: 'new', // page Tagline opens on
    startOnLogin: false,
    checkUpdates: true, // look for a new version when Tagline opens
    notify: { sales: true, questions: true }, // desktop notifications
    pollMins: 3, // how often new sales/questions are checked (desktop + Discord)
    refreshMins: 10, // how often Live, Sold and Questions reload in the background
    usdNzd: 1.7, // for showing AI costs in NZ$
    lowestOldDays: 3, // 🔎 Lowest results fade after this many days
    lowestKeepDays: 30, // …and are forgotten after this many
  },
};

const PROFILE_KEYS = ['category', 'listingType', 'duration', 'isBrandNew', 'allowOffers', 'pickup', 'payment', 'shipping', 'titleTemplate', 'descriptionTemplate'];

function seedProfiles(s) {
  const base = Object.fromEntries(PROFILE_KEYS.map((k) => [k, structuredClone(s[k])]));
  return [
    { ...base, id: 'mens', name: "Men's sneakers", category: s.category.number ? s.category : { number: '0153-0438-0168-', path: 'Clothing & Fashion › Men › Shoes' } },
    { ...base, id: 'womens', name: "Women's sneakers", category: { number: '0153-0439-0762-', path: 'Clothing & Fashion › Women › Shoes' } },
    {
      ...base,
      id: 'collectables',
      name: 'Collectables',
      category: { number: '', path: '' },
      titleTemplate: '',
      descriptionTemplate: '',
    },
  ];
}

function deepMerge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over ?? base;
  const out = { ...base };
  for (const k of Object.keys(over || {})) out[k] = deepMerge(base[k], over[k]);
  return out;
}

let cache;
function load() {
  if (cache) return cache;
  try {
    cache = deepMerge(DEFAULTS, JSON.parse(fs.readFileSync(file(), 'utf8')));
  } catch {
    cache = structuredClone(DEFAULTS);
  }
  if (!cache.profiles?.length) cache.profiles = seedProfiles(cache);
  if (moveAfterpayBrackets(cache)) save(cache);
  return cache;
}

// One-off: "[{afterpay}]" in title templates becomes "{afterpay}", with the brackets moved into
// the section's own Afterpay text ("[AfterPay Available]"), so they can be edited there.
function moveAfterpayBrackets(s) {
  let changed = false;
  const sections = [...(s.profiles || []), ...Object.values(s.accountProfiles || {}).flat()];
  for (const p of sections) {
    if (!p || !/\[\{afterpay\}\]/.test(p.titleTemplate || '')) continue;
    p.titleTemplate = p.titleTemplate.replace(/\[\{afterpay\}\]/g, '{afterpay}');
    const text = (p.afterpayText ?? '').trim() || 'AfterPay Available';
    p.afterpayText = /^\[.*\]$/.test(text) ? text : `[${text}]`;
    changed = true;
  }
  return changed;
}

function save(next) {
  cache = next;
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(next, null, 2));
  return next;
}

const enc = (s) =>
  safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(s).toString('base64') : s;
const dec = (s) =>
  s?.startsWith('enc:') ? safeStorage.decryptString(Buffer.from(s.slice(4), 'base64')) : s;

// What the renderer sees: no secrets.
function publicSettings() {
  const s = load();
  return {
    ...s,
    consumer: {
      production: { key: s.consumer.production.key, hasSecret: !!s.consumer.production.secret },
      sandbox: { key: s.consumer.sandbox.key, hasSecret: !!s.consumer.sandbox.secret },
    },
    accounts: s.accounts.map(({ token, secret, ...a }) => a),
    trace: { hasToken: !!s.trace.token, viaLogin: !!s.trace.viaLogin, email: s.trace.viaLogin ? s.trace.email || '' : '' },
    discord: { hasUrl: !!s.discord.url, events: s.discord.events },
    openai: { hasKey: !!s.openai?.key },
    feedback: feedbackSummary(),
  };
}

// The Settings card's view of auto feedback: no log, just the last comment and 7-day counts.
function feedbackSummary() {
  const f = load().feedback || {};
  const log = f.log || [];
  const week = Date.now() - 7 * 24 * 3600 * 1000;
  const recent = log.filter((e) => Date.parse(e.at) >= week);
  const last = log.find((e) => e.ok);
  return {
    auto: !!f.auto,
    style: f.style || '',
    since: f.since || null,
    last: last ? { text: last.text, title: last.title, at: last.at } : null,
    week: recent.filter((e) => e.ok).length,
    weekFailed: recent.filter((e) => !e.ok).length,
  };
}

function updateSettings(patch) {
  const s = load();
  const next = deepMerge(s, patch);
  // Arrays are replaced wholesale; never let the renderer overwrite accounts/history.
  next.accounts = s.accounts;
  next.history = s.history;
  next.relistArchive = s.relistArchive;
  // Only overwrite consumer secrets when a new one is supplied.
  for (const env of ['production', 'sandbox']) {
    const c = patch.consumer?.[env];
    next.consumer[env] = {
      key: c?.key ?? s.consumer[env].key,
      secret: c?.secret ? enc(c.secret) : s.consumer[env].secret,
    };
  }
  // Trace token: '' clears it, undefined leaves it alone.
  const t = patch.trace?.token;
  // Signing in saves email + password (encrypted) so an expired token can be renewed; clearing or
  // pasting a token by hand forgets them.
  const keepLogin = t === undefined || !!(t && patch.trace.viaLogin);
  next.trace = {
    token: t === undefined ? s.trace.token : t ? enc(t.replace(/^Bearer\s+/i, '').trim()) : '',
    viaLogin: t === undefined ? !!s.trace.viaLogin : !!(t && patch.trace.viaLogin),
    email: keepLogin ? (patch.trace?.email ?? s.trace.email ?? '') : '',
    password: keepLogin ? (patch.trace?.password ? enc(patch.trace.password) : s.trace.password ?? '') : '',
  };
  // Auto feedback: switching it on starts a fresh 'since' (only later sales); the log is only written
  // by the feedback check, never by the window.
  const fb = patch.feedback || {};
  next.feedback = {
    auto: fb.auto === undefined ? !!s.feedback?.auto : !!fb.auto,
    style: fb.style === undefined ? s.feedback?.style || '' : String(fb.style).slice(0, 200).trim(),
    since: fb.auto && !s.feedback?.auto ? new Date().toISOString() : s.feedback?.since || null,
    log: s.feedback?.log || [],
  };
  // Resetting AI spend clears the per-photo cost averages (objects merge, so this needs doing here).
  if (patch.aiUsageReset) {
    next.aiUsage = {};
    delete next.aiUsageReset;
  }
  // OpenAI key: '' clears it, undefined leaves it alone.
  const ok = patch.openai?.key;
  next.openai = { key: ok === undefined ? s.openai?.key || '' : ok ? enc(ok.trim()) : '' };
  // Discord webhook URL: '' clears it, undefined leaves it alone. A new URL starts fresh, so old
  // sales/questions aren't all announced to it at once.
  const u = patch.discord?.url;
  next.discord = {
    url: u === undefined ? s.discord.url : u ? enc(u.trim()) : '',
    events: { ...s.discord.events, ...(patch.discord?.events || {}) },
    seen: u === undefined ? s.discord.seen : { sales: [], questions: [] },
    primed: u === undefined ? s.discord.primed : false,
  };
  return save(next);
}

const openaiKey = () => dec(load().openai?.key) || '';
const discordConfig = () => {
  const d = load().discord;
  return { url: dec(d.url) || '', events: d.events, seen: d.seen, primed: d.primed };
};
// Remember sale/question ids already posted (capped so the file doesn't grow forever).
function discordSeen(seen, primed = true) {
  const s = load();
  const cap = (a) => [...new Set(a)].slice(-2000);
  save({ ...s, discord: { ...s.discord, seen: { sales: cap(seen.sales), questions: cap(seen.questions) }, primed } });
}

// One auto-feedback record per purchase (replaces an earlier try for the same purchase), capped.
// Whether this app has already left feedback on a purchase (manual or automatic).
const feedbackOk = (purchaseId) => !!(load().feedback?.log || []).find((e) => e.ok && String(e.purchaseId) === String(purchaseId));
function feedbackRecord(e) {
  const s = load();
  const log = [e, ...(s.feedback?.log || []).filter((x) => String(x.purchaseId) !== String(e.purchaseId))].slice(0, 2000);
  save({ ...s, feedback: { ...s.feedback, log } });
}

const traceToken = () => dec(load().trace.token) || '';
// Saved Trace email + password, or null when the token was pasted by hand.
const traceLogin = () => {
  const t = load().trace;
  const password = t.viaLogin && t.email ? dec(t.password) : '';
  return password ? { email: t.email, password } : null;
};

const consumer = (env) => {
  const c = load().consumer[env];
  return { key: c.key, secret: dec(c.secret) || '' };
};

function addAccount(acc) {
  const s = load();
  const old = s.accounts.find((a) => a.env === acc.env && a.memberId === acc.memberId);
  const accounts = s.accounts.filter((a) => a !== old);
  // addedAt: Discord and desktop alerts skip sales/questions from before the account was added
  // (signing in again keeps the first date).
  accounts.push({ ...acc, secret: enc(acc.secret), addedAt: old?.addedAt || new Date().toISOString() });
  save({ ...s, accounts, defaultAccountId: s.defaultAccountId || acc.id });
}

function removeAccount(id) {
  const s = load();
  const accounts = s.accounts.filter((a) => a.id !== id);
  save({ ...s, accounts, defaultAccountId: s.defaultAccountId === id ? accounts[0]?.id || null : s.defaultAccountId });
}

function getAccount(id) {
  const a = load().accounts.find((x) => x.id === id);
  return a && { ...a, secret: dec(a.secret) };
}

// Activity log: every action taken from the app. entry.action is one of
// listed | edited | price | withdrawn | sold-elsewhere | relisted | relist-failed | archived | unarchived | answered | account-added | account-removed.
function addHistory(entry) {
  const s = load();
  save({ ...s, history: [{ at: new Date().toISOString(), ...entry }, ...s.history].slice(0, 3000) });
}

// Archive (entries = [{ listingId, ...snapshot }]) or unarchive (entries = [{ listingId }]).
function setArchived(entries, archived) {
  const s = load();
  const relistArchive = { ...s.relistArchive };
  for (const e of entries) {
    if (archived) relistArchive[e.listingId] = { ...e, archivedAt: new Date().toISOString() };
    else delete relistArchive[e.listingId];
  }
  save({ ...s, relistArchive });
}
const isArchived = (listingId) => !!load().relistArchive[listingId];

const clearHistory = () => save({ ...load(), history: [] });

// Backup: everything except secrets (API secrets, account logins, Trace login, OpenAI key, Discord
// webhook). Accounts go in by name and member number only, so sections can be matched back to them.
function backup() {
  // Auto feedback stays on this computer: a backup restored elsewhere must not start posting.
  const { consumer: c, accounts, trace, openai, discord: d, feedback, ...rest } = structuredClone(load());
  return {
    tagline: 'backup',
    version: 1,
    at: new Date().toISOString(),
    settings: { ...rest, consumer: { production: { key: c.production.key }, sandbox: { key: c.sandbox.key } }, discord: { events: d.events } },
    accounts: accounts.map(({ id, env, nickname, memberId }) => ({ id, env, nickname, memberId })),
  };
}

// Restore a backup over this computer's settings. Keys, logins and connected accounts here are kept;
// sections for an account are matched to the same Trade Me member logged in here. History is merged.
function restore(b) {
  if (b?.tagline !== 'backup' || !b.settings) throw new Error("That file isn't a Tagline backup.");
  const s = load();
  const r = b.settings;
  const idMap = {};
  const missing = [];
  for (const a of b.accounts || []) {
    const here = s.accounts.find((x) => x.env === a.env && String(x.memberId) === String(a.memberId));
    if (here) idMap[a.id] = here.id;
    else if (r.accountProfiles?.[a.id]) missing.push(a.nickname);
  }
  const accountProfiles = { ...s.accountProfiles };
  for (const [id, secs] of Object.entries(r.accountProfiles || {})) if (idMap[id]) accountProfiles[idMap[id]] = secs;
  const key = (h) => `${h.at}|${h.action || ''}|${h.listingId || ''}`;
  const seen = new Set();
  const history = [...(r.history || []), ...s.history]
    .filter((h) => h && !seen.has(key(h)) && seen.add(key(h)))
    .sort((a, b2) => String(b2.at).localeCompare(String(a.at)))
    .slice(0, 3000);
  const keyFor = (env) => (s.consumer[env].key ? s.consumer[env] : { key: r.consumer?.[env]?.key || '', secret: '' });
  save(
    deepMerge(DEFAULTS, {
      ...r,
      consumer: { production: keyFor('production'), sandbox: keyFor('sandbox') },
      accounts: s.accounts,
      defaultAccountId: idMap[r.defaultAccountId] || s.defaultAccountId,
      accountProfiles,
      history,
      relistArchive: { ...r.relistArchive, ...s.relistArchive },
      trace: s.trace,
      openai: s.openai,
      feedback: s.feedback,
      discord: { ...s.discord, events: r.discord?.events || s.discord.events },
    }),
  );
  return { missing };
}

module.exports = { load, publicSettings, updateSettings, consumer, traceToken, traceLogin, addAccount, removeAccount, getAccount, addHistory, setArchived, isArchived, discordConfig, discordSeen, feedbackOk, feedbackRecord, openaiKey, clearHistory, backup, restore };
