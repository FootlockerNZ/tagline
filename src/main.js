const { app, BrowserWindow, ipcMain, shell, dialog, Notification, session } = require('electron');
const fs = require('fs');
const path = require('path');
// Keep settings/accounts in the same folder whether run from source or installed,
// so switching to the installed app keeps your accounts.
// TAGLINE_DATA_DIR lets testing use a scratch folder instead of the real accounts.
app.setPath('userData', process.env.TAGLINE_DATA_DIR || path.join(app.getPath('appData'), 'trademe-lister'));
// One Tagline at a time. Two copies (say the installed app and one run from source) share these settings but
// each keeps its own copy in memory, so both could email the same buyer. The lock lives in the settings
// folder, so it covers both. A second copy just brings the first window forward and quits.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});
const store = require('./store');
const tm = require('./trademe');
const sku = require('./sku');
const trace = require('./trace');
const discord = require('./discord');
const feedback = require('./feedback');
const gmail = require('./gmail');
const mailer = require('./mailer');
const aiphoto = require('./aiphoto');
const titlematch = require('./titlematch');
const marketplace = require('./marketplace');
const macupdate = require('./macupdate');
const { labelHtml } = require('./label');

// Everything logged to History also goes to Discord (when a webhook is set and Activity is on).
const addHistoryOnly = store.addHistory;
store.addHistory = (entry) => {
  addHistoryOnly(entry);
  discord.history(entry);
};

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#0e1014',
    title: 'Tagline',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, webviewTag: true },
  });
  // Embedded Trade Me pages (Questions tab): only trademe.co.nz, never with node access or our preload.
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    // Embedded Facebook Marketplace (Marketplace page): its own partition, no preload, no other host.
    const tmPage = /^https:\/\/([a-z0-9-]+\.)*trademe\.co\.nz\//i.test(params.src) && String(params.partition).startsWith('persist:tm-');
    const fbPage = /^https:\/\/www\.facebook\.com\//i.test(params.src) && params.partition === 'persist:facebook';
    if (!tmPage && !fbPage) e.preventDefault();
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Closing while AI photos are still generating loses them (and their cost), so ask first.
  win.on('close', (e) => {
    if (!aiRunning) return;
    const r = require('electron').dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Keep Tagline open', 'Close anyway'],
      defaultId: 0,
      cancelId: 0,
      message: `${aiRunning} AI photo${aiRunning > 1 ? 's are' : ' is'} still being made.`,
      detail: "Closing now stops them; they'll show as interrupted next time so you can try again. Finished photos waiting for review are kept.",
    });
    if (r === 0) {
      e.preventDefault();
      restartForUpdate = false; // the update still goes in when Tagline is next closed
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

const account = (id) => {
  const a = store.getAccount(id);
  if (!a) throw new Error('Pick a Trade Me account first (Settings → Accounts).');
  return a;
};
// History entry for something done to a listing on this account.
const logAction = (acc, action, fields) =>
  store.addHistory({ action, accountNickname: acc.nickname, env: acc.env, ...(fields.listingId ? { url: tm.listingUrl(acc.env, fields.listingId) } : {}), ...fields });
const priceOf = (l) => l?.BuyNowPrice || l?.StartPrice || null;

// Wrap handlers so errors reach the renderer as { error } instead of an opaque rejection.
const handle = (ch, fn) =>
  ipcMain.handle(ch, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

// Updates come from this repo's GitHub Releases (public, so no token needed).
// Only the installed app can update itself; running from source just reports the version.
let updater = null;
const getUpdater = () => {
  if (updater || !app.isPackaged) return updater;
  updater = require('electron-updater').autoUpdater;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = !isMac; // on a Mac this would start Apple's updater, which refuses unsigned apps
  updater.on('download-progress', (p) => win?.webContents.send('update-progress', Math.round(p.percent)));
  updater.on('update-downloaded', (info) => {
    macZip = info.downloadedFile;
    win?.webContents.send('update-progress', 100);
  });
  return updater;
};
// Mac: the new version is unpacked beside the app once downloaded, then swapped in as Tagline quits.
const isMac = process.platform === 'darwin';
const macBundle = macupdate.bundleOf(app.getPath('exe'));
let macZip = '';
let macStaged = null;
let restartForUpdate = false;
app.on('will-quit', () => {
  if (!macStaged) return;
  try {
    macupdate.swap(macStaged);
  } catch (err) {
    console.error('Update install error:', err);
    dialog.showErrorBox("Tagline couldn't update", `Your current version is unchanged. You can download the new one from ${RELEASES_URL}`);
  }
  if (restartForUpdate) app.relaunch();
});
// electron-updater's errors are raw HTTP dumps; turn the usual ones into something a person can act on.
// The original is still logged for debugging.
const RELEASES_URL = 'https://github.com/FootlockerNZ/tagline/releases/latest';
function friendlyUpdateError(err) {
  const msg = String(err?.message || err || '');
  console.error('Update error:', msg);
  const os = process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows' : 'your computer';
  if (/latest(-mac|-linux)?\.yml/.test(msg) && /\b404\b/.test(msg)) {
    const v = msg.match(/download\/v(\d+\.\d+\.\d+)\//)?.[1];
    return new Error(`Tagline ${v || 'update'} is still being built for ${os}. Try again in a few minutes.`);
  }
  if (/app-update\.yml/.test(msg) && /ENOENT/.test(msg))
    return new Error("This copy of Tagline can't update itself. Download the latest version and replace the one you have.");
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|ERR_NETWORK|net::ERR_/i.test(msg))
    return new Error("Couldn't reach GitHub. Check your internet connection and try again.");
  if (/\b(403|429)\b/.test(msg) && /rate limit/i.test(msg)) return new Error('GitHub is limiting update checks right now. Try again in a little while.');
  return new Error("Couldn't check for updates right now. Try again later, or download the latest version.");
}
handle('update:check', async () => {
  const u = getUpdater();
  if (!u) return { current: app.getVersion(), dev: true };
  const r = await u.checkForUpdates().catch((e) => {
    throw friendlyUpdateError(e);
  });
  const latest = r?.updateInfo?.version;
  return {
    current: app.getVersion(),
    latest,
    available: !!latest && r.isUpdateAvailable !== false && latest !== app.getVersion(),
    // This copy can't be replaced where it is (see canReplace), so the new .dmg has to be installed by hand.
    manual: isMac && !macupdate.canReplace(macBundle),
    url: RELEASES_URL,
  };
});
handle('update:download', async () => {
  await getUpdater()
    .downloadUpdate()
    .catch((e) => {
      throw friendlyUpdateError(e);
    });
  if (isMac) {
    if (macStaged) macupdate.discard(macStaged);
    macStaged = null;
    macStaged = await macupdate.stage(macZip, macBundle, path.basename(app.getPath('exe'))).catch((e) => {
      console.error('Update unpack error:', e);
      throw new Error("The update downloaded but couldn't be unpacked. Check you have at least 1 GB free and try again.");
    });
  }
  return true;
});
handle('update:install', () => {
  if (!isMac) return setImmediate(() => getUpdater().quitAndInstall());
  restartForUpdate = true;
  setImmediate(() => app.quit());
});
handle('app:version', () => app.getVersion());

handle('settings:get', () => store.publicSettings());
handle('settings:update', (patch) => {
  store.updateSettings(patch);
  if (patch.general?.startOnLogin !== undefined) applyLoginItem();
  if (patch.general?.pollMins !== undefined || patch.general?.notify) schedulePoll(5000);
  return store.publicSettings();
});

handle('account:login', async (env) => {
  const r = await tm.login(env, win);
  const added = store.load().accounts.find((a) => a.env === env && String(a.memberId) === String(r?.memberId ?? r?.account?.memberId));
  store.addHistory({ action: 'account-added', accountNickname: added?.nickname || r?.nickname || r?.account?.nickname || '', env });
  return { ...r, settings: store.publicSettings() };
});
handle('account:remove', (id) => {
  const acc = store.getAccount(id);
  store.removeAccount(id);
  if (acc) store.addHistory({ action: 'account-removed', accountNickname: acc.nickname, env: acc.env });
  return store.publicSettings();
});

handle('sku:lookup', (raw, brandOverride) => {
  const s = sku.normalize(raw);
  const brand = brandOverride || sku.detect(s);
  return {
    sku: s,
    brand,
    detected: sku.detect(s),
    candidates: sku.detectAll(s), // >1 = pattern is ambiguous (e.g. Hoka vs Birkenstock)
    label: sku.BRANDS[brand]?.label || '',
  };
});

// Trace product lookup. Results come back in Trace's order; the first is the default pick.
// Sign in with your Trace email + password (saved encrypted on this computer) and keep the token.
// When it expires, trace:search signs in again with the saved details. A blank password reuses the saved one.
handle('trace:login', async ({ email, password } = {}) => {
  email = String(email || '').trim();
  password = password || store.traceLogin()?.password;
  if (!email || !password) throw new Error('Enter your Trace email and password.');
  const token = await trace.signIn(email, password);
  // Check the token actually works for lookups before saving, so problems show in the login popup.
  const check = await traceFetch('DD1391-100', token).catch(() => null);
  if (check?.status === 401 || check?.status === 403)
    throw new Error(`Trace accepted your login but refused product lookups (${check.status}).`);
  store.updateSettings({ trace: { token, viaLogin: true, email, password } });
  return store.publicSettings();
});
let traceRefreshing = null;
const traceFetch = (q, token) =>
  // Works for SKUs and product names alike; Trace expects spaces as "+".
  fetch(`https://fulltrace-server.onrender.com/api/products?search=${encodeURIComponent(String(q).trim()).replace(/%20/g, '+')}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
handle('trace:search', async (q) => {
  let token = store.traceToken();
  if (!token) return null; // not configured → caller falls back to image templates
  let res = await traceFetch(q, token);
  // Expired: if your Trace email and password are saved, sign in again quietly and try once more.
  const creds = store.traceLogin();
  let signInError = null;
  if (res.status === 401 && creds) {
    try {
      traceRefreshing ||= trace.signIn(creds.email, creds.password).finally(() => (traceRefreshing = null));
      token = await traceRefreshing;
      store.updateSettings({ trace: { token, viaLogin: true } });
      res = await traceFetch(q, token);
    } catch (err) {
      signInError = err;
    }
  }
  const j = await res.json().catch(() => null);
  if (res.status === 401) {
    if (signInError) throw new Error(`Trace wouldn't sign you in again: ${signInError.message} Check Settings → Product lookup.`);
    throw new Error(creds ? 'Trace signed you in but refused the product lookup (401). Try Change login.' : 'Trace token expired. Log in under Settings → Product lookup.');
  }
  if (!res.ok || !j) throw new Error(`Trace lookup failed (${res.status})`);
  // StockX thumbnails are 140×100; ask the same CDN for a large version for the listing photo.
  const big = (u) => (/images\.stockx\.com/.test(u) ? u.replace(/([?&])w=\d+/, '$1w=1200').replace(/([?&])h=\d+/, '$1h=1200') : u);
  return (j.data?.products || []).map((p) => ({
    title: p.title,
    sku: p.sku,
    handle: p.stockXHandle || '',
    brand: p.brand,
    colour: p.color || '',
    gender: p.gender || '',
    thumb: p.image,
    image: p.image && !/Placeholder/i.test(p.image) ? big(p.image) : '',
  }));
});

handle('image:fetch', async (url) => {
  const { buffer, mime } = await sku.fetchImage(url);
  return `data:${mime};base64,${buffer.toString('base64')}`;
});

handle('category:search', (env, q) => tm.searchCategories(env, q));
handle('category:details', async (env, number) => {
  const d = await tm.categoryDetails(env, number);
  return {
    name: d.Name,
    path: d.Path,
    // Promotion packages (Basic is free), unit fees and allowed durations for the cost UI.
    promotions: (d.Promotions || []).map((p) => ({ id: p.Id, name: p.Name, price: p.Price || 0, recommended: !!p.Recommended, description: p.Description || '' })),
    fees: d.Fees || {},
    durations: d.AllowedDurations || [],
    attributes: (d.Attributes || []).map((a) => ({
      name: a.Name,
      label: a.DisplayName || a.Name,
      type: a.Type,
      required: !!a.IsRequiredForSell,
      options: (a.Options || []).map((o) => ({ value: o.Value, label: o.Display || o.Value })),
      group: a.GroupName,
    })),
  };
});

const validationMessage = (r) =>
  [r.Description, ...(r.ValidationErrors || []).map((v) => v.Message)].filter(Boolean).join('\n') || 'Trade Me rejected the listing.';

// What Trade Me will charge to list this, plus the success fee if it sells at salePrice.
// Uses placeholder title/description so it works on a half-filled form.
handle('listing:fees', async ({ accountId, listing, salePrice }) => {
  const acc = account(accountId);
  const body = {
    ...listing,
    Title: listing.Title?.trim() || 'Fee estimate',
    Description: listing.Description?.[0]?.trim() ? listing.Description : ['Fee estimate'],
    Attributes: [],
  };
  const [f, s] = await Promise.all([
    tm.api(acc, 'POST', '/v1/Selling/Fees.json', body),
    salePrice > 0 ? tm.api(acc, 'POST', `/v1/Selling/SuccessFees.json?sale_price=${salePrice}`, body).catch(() => null) : null,
  ]);
  if (!f.Success) throw new Error(validationMessage(f));
  return {
    total: f.TotalCost || 0,
    items: (f.FeeItems?.List || []).map((i) => ({ label: i.Description, amount: (i.Debit || 0) - (i.Credit || 0) })).filter((i) => i.amount),
    insufficient: !!f.InsufficientBalance,
    successFee: s?.Success ? s.SuccessFee : null,
  };
});

handle('listing:validate', async ({ accountId, listing }) => {
  const r = await tm.validate(account(accountId), listing);
  if (!r.Success) throw new Error(validationMessage(r));
  return true;
});

// photos: [{ base64, fileName }] already converted to JPEG by the renderer.
handle('listing:submit', async ({ accountId, listing, photos, meta }) => {
  const acc = account(accountId);
  const photoIds = [];
  for (const [i, p] of photos.entries()) {
    win?.webContents.send('progress', `Uploading photo ${i + 1} of ${photos.length}…`);
    photoIds.push(await tm.uploadPhoto(acc, { buffer: Buffer.from(p.base64, 'base64'), fileType: 'JPG', fileName: p.fileName }));
  }
  win?.webContents.send('progress', 'Creating listing…');
  const r = await tm.list(acc, { ...listing, PhotoIds: photoIds });
  if (!r.Success) throw new Error(validationMessage(r));
  const url = tm.listingUrl(acc.env, r.ListingId);
  store.addHistory({
    action: 'listed',
    listingId: r.ListingId,
    url,
    title: listing.Title,
    sku: listing.SKU,
    price: listing.BuyNowPrice || listing.StartPrice,
    accountNickname: acc.nickname,
    env: acc.env,
    thumb: meta?.thumb,
    at: new Date().toISOString(),
  });
  return { listingId: r.ListingId, url };
});

// Unsold listings that can still be relisted and haven't been yet.
// Trade Me only keeps unsold items for 45 days, so that's the furthest back this can see.
const tmDate = (d) => {
  const m = /Date\((\d+)/.exec(d || '');
  return m ? new Date(+m[1]).toISOString() : d || null;
};
handle('relist:list', async (accountId) => {
  const acc = account(accountId);
  // Listings withdrawn from Tagline (not sold elsewhere) go on Relist's Withdrawn tab.
  const withdrawn = new Map();
  for (const h of store.load().history || []) if (h.action === 'withdrawn' && h.env === acc.env && !withdrawn.has(+h.listingId)) withdrawn.set(+h.listingId, h);
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const r = await tm.api(acc, 'GET', `/v1/MyTradeMe/UnsoldItems/ItemsICanRelist.json?page=${page}&rows=200&photo_size=List`);
    for (const i of r.List || []) {
      if (i.RelistedItemId || i.CanRelist === false) continue;
      out.push({
        listingId: i.ListingId,
        title: i.Title,
        price: i.BuyNowPrice || i.StartPrice,
        isBuyNow: !!i.BuyNowPrice,
        endDate: tmDate(i.EndDate),
        categoryNumber: i.Category || '',
        picture: i.PictureHref || '',
        url: tm.listingUrl(acc.env, i.ListingId),
        ...(withdrawn.has(+i.ListingId) ? { withdrawnAt: withdrawn.get(+i.ListingId).at, withdrawnReason: withdrawn.get(+i.ListingId).detail || '' } : {}),
      });
    }
    if (!r.List?.length || page * (r.PageSize || 200) >= r.TotalCount) break;
  }
  return out.sort((a, b) => (b.endDate || '').localeCompare(a.endDate || ''));
});

// Archive/unarchive relistable listings. `items` are the rows from relist:list (or just { listingId } to unarchive).
handle('relist:archive', ({ accountId, items, archived }) => {
  const acc = account(accountId);
  const pick = ({ listingId, title, price, isBuyNow, endDate, picture, url, categoryNumber }) => ({ listingId: +listingId, env: acc.env, memberId: acc.memberId, title, price, isBuyNow, endDate, picture, url, categoryNumber });
  store.setArchived(items.map(pick), archived);
  for (const i of items) logAction(acc, archived ? 'archived' : 'unarchived', { listingId: +i.listingId, title: i.title || store.load().relistArchive[i.listingId]?.title, price: i.price, thumb: i.picture });
  return store.publicSettings();
});

// Relists one at a time so a single failure doesn't stop the rest.
handle('relist:run', async ({ accountId, ids, meta = {} }) => {
  const acc = account(accountId);
  const results = [];
  for (const [n, id] of ids.entries()) {
    win?.webContents.send('relist-progress', { id, n: n + 1, total: ids.length });
    try {
      if (store.isArchived(id)) throw new Error('Archived: unarchive it to relist.');
      const r = await tm.api(acc, 'POST', '/v1/Selling/Relist.json', { ListingId: id });
      if (r.Success) store.marketplaceMove(id, r.ListingId); // a Marketplace entry follows the new listing number
      results.push(r.Success ? { id, ok: true, newId: r.ListingId, url: tm.listingUrl(acc.env, r.ListingId) } : { id, ok: false, error: r.Description || 'Relist failed' });
    } catch (err) {
      results.push({ id, ok: false, error: err.message });
    }
    const res = results.at(-1), m = meta[id] || {};
    logAction(acc, res.ok ? 'relisted' : 'relist-failed', { listingId: res.ok ? res.newId : id, oldListingId: id, title: m.title, price: m.price, thumb: m.picture, detail: res.ok ? `Was #${id}` : res.error });
    win?.webContents.send('relist-progress', { id, n: n + 1, total: ids.length, result: res });
  }
  return results;
});

// Suggested price from comparable live listings (Trade Me doesn't expose past sale prices).
// Searches by SKU and by model name, keeps listings that carry the same SKU or the same model name
// with no other style code, ignores size and your own listings, and only uses Buy Now prices.
handle('price:comps', async ({ accountId, sku: rawSku, name, brand, isNew }) => {
  const acc = account(accountId);
  const code = sku.normalize(rawSku);
  const own = new Set(store.load().accounts.map((a) => a.memberId));
  const tokens = titlematch.queryTokens(name, brand);
  const queries = [code, tokens.length >= 2 ? `${brand || ''} ${tokens.join(' ')}`.trim() : ''].filter(Boolean);

  const seen = new Map();
  for (const q of queries) {
    const r = await tm.api(acc, 'GET', `/v1/Search/General.json?search_string=${encodeURIComponent(q)}&rows=100&photo_size=List`).catch(() => null);
    for (const i of r?.List || []) if (!seen.has(i.ListingId)) seen.set(i.ListingId, i);
  }

  // Kids/infant pairs sell for far less; skip them unless the item itself is a kids' version.
  const wantKids = titlematch.KIDS.test(String(name || ''));
  const comps = [];
  for (const i of seen.values()) {
    if (!wantKids && titlematch.KIDS.test(String(i.Title || ''))) continue;
    if (own.has(i.MemberId) || !(i.BuyNowPrice > 0)) continue;
    if (!i.IsNew) continue; // brand-new listings only
    const title = String(i.Title || '');
    const test = titlematch.titleTest(title, code, tokens);
    if (!test.ok) continue;
    comps.push({ id: i.ListingId, title, price: i.BuyNowPrice, url: tm.listingUrl(acc.env, i.ListingId), picture: i.PictureHref || '', exact: test.exact, afterpay: !!i.HasAfterpay });
  }
  comps.sort((a, b) => b.exact - a.exact || a.price - b.price);

  // Size for each comp (display only): from the title, else the listing's description or Size field.
  const SIZE_RE = /\b(?:(US|UK|EU)\s?(?:men'?s\s|mens\s|M\s)?(\d{1,2}(?:\.5)?)|size\s?:?\s?(?:US\s?)?(\d{1,2}(?:\.5)?))\b/i;
  const sizeFrom = (text) => {
    const m = String(text || '').match(SIZE_RE);
    return m ? (m[1] ? `${m[1].toUpperCase()} ${m[2]}` : `US ${m[3]}`) : '';
  };
  const shown = comps.slice(0, 15);
  for (let i = 0; i < shown.length; i += 5) {
    await Promise.all(
      shown.slice(i, i + 5).map(async (c) => {
        c.size = sizeFrom(c.title);
        if (c.size) return;
        const d = await tm.api(acc, 'GET', `/v1/Listings/${c.id}.json?increment_view_count=false`).catch(() => null);
        const attr = (d?.Attributes || []).find((a) => /size/i.test(a.Name))?.DisplayValue || '';
        c.size = sizeFrom(attr) || sizeFrom(d?.Body) || attr;
      }),
    );
  }

  // Suggestion: undercut the cheapest exact-SKU listing by $10; with no exact match, the average of similar ones.
  const exact = comps.filter((c) => c.exact);
  const basis = exact.length ? 'exact' : 'similar';
  const suggested = exact.length
    ? Math.max(1, Math.round(exact[0].price - 10))
    : comps.length
      ? Math.round(comps.reduce((s, c) => s + c.price, 0) / comps.length)
      : null;
  const prices = comps.map((c) => c.price);
  return { comps, count: comps.length, exactCount: exact.length, basis, suggested, low: prices.length ? Math.min(...prices) : null, high: prices.length ? Math.max(...prices) : null, exactLow: exact[0]?.price ?? null };
});

// Trade Me account balance (pays listing fees) and Ping balance (money from sales).
handle('account:balance', async (accountId) => {
  const r = await tm.api(account(accountId), 'GET', '/v1/MyTradeMe/Summary.json');
  return { balance: r.Balance ?? null, ping: r.PayNowBalance ?? null };
});

// Which payment methods the account has set up (from its Trade Me selling preferences).
handle('account:payments', async (accountId) => {
  const r = await tm.api(account(accountId), 'GET', '/v1/Selling/Preferences.json');
  const m = r.DefaultEnabledSellingMethods || [];
  return { ping: m.includes(32), afterpay: m.includes(64), cash: m.includes(4) };
});

// Everything currently for sale on one account, whether listed from this app or not.
// Shared by live:list and templates:fromListings.
const liveFor = async (id) => {
  const acc = account(id);
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const r = await tm.api(acc, 'GET', `/v1/MyTradeMe/SellingItems/All.json?page=${page}&rows=200&photo_size=List`);
    for (const i of r.List || []) {
      out.push({
        accountId: id,
        nickname: acc.nickname,
        listingId: i.ListingId,
        title: i.Title,
        picture: i.PictureHref || '',
        url: tm.listingUrl(acc.env, i.ListingId),
        categoryNumber: i.Category || '',
        buyNow: i.BuyNowPrice || 0,
        start: i.StartPrice || 0,
        maxBid: i.MaxBidAmount || 0,
        bids: i.BidCount || 0,
        // Trade Me leaves these out when they're 0.
        views: i.ViewCount ?? 0,
        watchers: i.BidderAndWatchers ?? 0,
        quantity: i.Quantity ?? i.RemainingQuantity ?? null,
        remaining: i.RemainingQuantity ?? null,
        sku: i.SKU || '',
        startDate: tmDate(i.StartDate),
        endDate: tmDate(i.EndDate),
      });
    }
    if (!r.List?.length || page * (r.PageSize || 200) >= r.TotalCount) break;
  }
  await attachOffers(acc, out);
  return out;
};
// Buyers' Make an Offer offers aren't in SellingItems: each listing's /Offers holds them (undocumented,
// but it's what the Trade Me site uses). Only offers still waiting on you (CREATED, from the buyer, not
// expired) count. A few at a time to stay inside the rate limit; a failed lookup just shows no offer.
async function attachOffers(acc, items) {
  const queue = [...items];
  const worker = async () => {
    for (let i; (i = queue.shift()); ) {
      try {
        const r = await tm.api(acc, 'GET', `/v1/Listings/${i.listingId}/Offers.json`);
        const open = (r.List || []).filter((o) => o.Status === 'CREATED' && !o.IsCounterOffer && !(tmDate(o.ExpireDate) < new Date().toISOString()));
        if (!open.length) continue;
        const best = open.reduce((a, b) => (b.OfferPrice > a.OfferPrice ? b : a));
        i.offers = open.length;
        i.offer = best.OfferPrice;
        i.offerExpires = tmDate(best.ExpireDate);
      } catch {}
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
}
handle('live:list', async (accountIds) => {
  const out = [];
  for (const id of accountIds) out.push(...(await liveFor(id)));
  return out.sort((a, b) => (a.endDate || '').localeCompare(b.endDate || ''));
});

// A live listing in Trade Me's edit format (the full sell form as it stands now).
handle('listing:get', async ({ accountId, listingId }) => tm.api(account(accountId), 'GET', `/v1/Selling/Listings/${listingId}.json`));

// Edit sends the whole form back: anything left out is reset, so `listing` is the fetched form with changes applied.
// Import a listing (live, ended or unsold; one made outside the app or on Trade Me's older system)
// so it can be listed again through the app. ref: a listing number or any Trade Me listing link.
// Shared by listing:import and the Marketplace prepare step, so both read a listing the same way.
async function importListing(acc, ref) {
  const id = (String(ref).match(/(?:listing\/|[?&]id=|auction-|^\s*)(\d{8,12})/i) || [])[1];
  if (!id) throw new Error('Paste a Trade Me listing number or link, e.g. 6217932906 or trademe.co.nz/a/listing/6217932906');
  const d = await tm.api(acc, 'GET', `/v1/Listings/${id}.json?increment_view_count=false`).catch((e) => {
    throw new Error(/404/.test(e.message) ? `Listing #${id} wasn't found on Trade Me (it may be too old).` : e.message);
  });
  const photos = (d.Photos || []).map((p) => p.Value?.FullSize || p.Value?.Large).filter(Boolean);
  return {
    listingId: +id,
    mine: !!acc.memberId && +d.Member?.MemberId === +acc.memberId,
    title: d.Title || '',
    subtitle: d.Subtitle || '',
    body: d.Body || '',
    category: { number: d.Category || '', path: (await tm.categoryPath(acc.env, d.Category).catch(() => '')) || String(d.CategoryPath || '').split('/').filter(Boolean).join(' › ').replace(/-/g, ' ') },
    buyNowOnly: !!d.IsBuyNowOnly || (!d.StartPrice && !!d.BuyNowPrice),
    buyNow: d.BuyNowPrice || 0,
    start: d.StartPrice || 0,
    reserve: d.ReservePrice || 0,
    quantity: d.Quantity || 1,
    isNew: d.IsNew !== false,
    sku: d.SKU || d.ExternalReferenceId || '',
    attributes: (d.Attributes || []).filter((a) => a.Name && a.Value != null).map((a) => ({ name: a.Name, value: String(a.Value) })),
    photos,
  };
}
handle('listing:import', ({ accountId, ref }) => importListing(account(accountId), ref));

// Photos on a live listing. photos: in order, each { id } (an existing Trade Me photo) or
// { base64 } (a new JPEG to upload). Re-reads the live form so nothing else changes.
handle('listing:photos', async ({ accountId, listingId, photos }) => {
  const acc = account(accountId);
  if (!photos?.length) throw new Error('A listing needs at least one photo.');
  if (photos.length > 20) throw new Error('Trade Me allows up to 20 photos.');
  const L = await tm.api(acc, 'GET', `/v1/Selling/Listings/${listingId}.json`);
  const before = (L.PhotoIds || []).join(',');
  const ids = [];
  let n = 0;
  const adding = photos.filter((p) => !p.id).length;
  for (const p of photos) {
    if (p.id) ids.push(+p.id);
    else {
      win?.webContents.send('progress', `Uploading photo ${++n} of ${adding}…`);
      ids.push(await tm.uploadPhoto(acc, { buffer: Buffer.from(p.base64, 'base64'), fileType: 'JPG', fileName: `${listingId}-${ids.length + 1}.jpg` }));
    }
  }
  if (ids.join(',') === before) return true;
  const { ImmutableFields, AvailablePromotions, AvailablePaymentMethodsForEdit, Photos, StartDate, IsSafePaymentsCompliant, ...body } = L;
  body.PhotoIds = ids;
  const r = await tm.api(acc, 'POST', '/v1/Selling/Edit.json', body);
  if (!r.Success) throw new Error(validationMessage(r));
  logAction(acc, 'edited', { listingId, title: L.Title, price: priceOf(L), thumb: `https://trademe.tmcdn.co.nz/photoserver/thumb/${ids[0]}.jpg`, detail: `Changed photos (${ids.length})` });
  return true;
});

handle('listing:edit', async ({ accountId, listing, before, thumb }) => {
  // Drop the read-only extras the retrieve call adds; everything else goes back as it was.
  const { ImmutableFields, AvailablePromotions, AvailablePaymentMethodsForEdit, Photos, StartDate, IsSafePaymentsCompliant, ...body } = listing;
  const acc = account(accountId);
  const r = await tm.api(acc, 'POST', '/v1/Selling/Edit.json', body);
  if (!r.Success) throw new Error(validationMessage(r));
  // Log what changed. Only a price change is logged as 'price'; anything else is 'edited' with the field names.
  const FIELDS = { Title: 'title', Description: 'description', SKU: 'SKU', BuyNowPrice: 'Buy Now price', StartPrice: 'start price', ReservePrice: 'reserve', Quantity: 'quantity', IsCounterOffersAllowed: 'offers' };
  const changed = before ? Object.keys(FIELDS).filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(listing[k] ?? null)) : [];
  const onlyPrice = changed.length && changed.every((k) => /Price$/.test(k));
  const from = priceOf(before), to = priceOf(listing);
  logAction(acc, onlyPrice ? 'price' : 'edited', {
    listingId: listing.ListingId, title: listing.Title, price: to, thumb,
    ...(from !== to ? { from, to } : {}),
    detail: onlyPrice ? '' : changed.length ? 'Changed ' + changed.map((k) => FIELDS[k]).join(', ') : '',
  });
  return true;
});

// Take a live listing down. sold: true = sold elsewhere (optional salePrice), false = just withdrawn (optional reason).
handle('listing:withdraw', async ({ accountId, listingId, sold, salePrice, reason, meta = {} }) => {
  const body = { ListingId: listingId, Type: sold ? 1 : 2 };
  if (sold && salePrice > 0) body.SalePrice = salePrice;
  if (!sold && reason) body.Reason = String(reason).slice(0, 255);
  const acc = account(accountId);
  const r = await tm.api(acc, 'POST', '/v1/Selling/Withdraw.json', body);
  if (!r.Success) throw new Error(r.Description || 'Trade Me would not withdraw the listing.');
  logAction(acc, sold ? 'sold-elsewhere' : 'withdrawn', {
    listingId, title: meta.title, price: sold && salePrice > 0 ? salePrice : meta.price, thumb: meta.picture,
    detail: sold ? (salePrice > 0 ? `Sold elsewhere for ${salePrice}` : 'Sold elsewhere') : reason || '',
  });
  return true;
});

// Sold items (Trade Me keeps 45 days) for one or more accounts, with the real fees and payout.
const SOLD_STATUS = { 0: 'Unknown', 10: 'Awaiting payment', 20: 'Paid', 30: 'Shipped', 40: 'Completed' };
// Sales archive for Analytics: Trade Me only gives the last 45 days of sales, so every sale seen is
// kept in userData/sales.json (no buyer addresses, just what the stats need).
const salesFile = () => path.join(app.getPath('userData'), 'sales.json');
const loadSales = () => {
  try {
    return JSON.parse(fs.readFileSync(salesFile(), 'utf8'));
  } catch {
    return {};
  }
};
function keepSales(list) {
  const all = loadSales();
  for (const s of list) {
    const { parcels, pending, status, booked, address, emailed, gmailReady, ...rest } = s; // address: buyer's personal data, never saved; emailed/gmailReady come from the log each time
    all[String(s.purchaseId || `${s.listingId}-${s.soldDate}`)] = rest;
  }
  fs.writeFileSync(salesFile(), JSON.stringify(all));
}
handle('analytics:sales', async (accountIds) => {
  let fresh = true;
  try {
    keepSales(await soldList(accountIds));
  } catch {
    fresh = false; // offline or a login problem: show what's saved
  }
  const ids = new Set(accountIds);
  return { fresh, sales: Object.values(loadSales()).filter((s) => ids.has(s.accountId)) };
});

handle('sold:list', async (accountIds) => {
  const out = await soldList(accountIds);
  try {
    keepSales(out);
  } catch {}
  return out;
});
// Buyer's delivery address as label lines. Field names come from Trade Me's DeliveryAddress; anything
// missing is skipped rather than failing the whole list.
function buyerAddress(a) {
  if (!a || typeof a !== 'object') return null;
  const t = (v) => String(v ?? '').trim();
  const country = t(a.Country);
  const lines = [t(a.Address1), t(a.Address2), t(a.Suburb), [t(a.City), t(a.Postcode)].filter(Boolean).join(' ')];
  if (country && !/^(new zealand|nz)$/i.test(country)) lines.push(country);
  const out = lines.filter(Boolean);
  const name = t(a.Name);
  return name || out.length ? { name, lines: out } : null;
}
async function soldList(accountIds) {
  const out = [];
  // Buyer emails, looked up once per call: purchases already emailed (ok in the log), and accounts with Gmail connected.
  const emailed = new Set(store.gmailLog().filter((e) => e.ok).map((e) => String(e.purchaseId)));
  const linked = store.load().gmail?.accounts || {};
  for (const id of accountIds) {
    const acc = account(id);
    // Listings still live: a sale whose listing isn't among them took the last one (sold out).
    // If this lookup fails, nothing is marked sold out.
    const live = await liveFor(id).then((l) => new Set(l.map((x) => x.listingId))).catch(() => null);
    for (let page = 1; page <= 10; page++) {
      const r = await tm.api(acc, 'GET', `/v1/MyTradeMe/SoldItems/Last45Days.json?page=${page}&rows=200&photo_size=List`);
      for (const i of r.List || []) {
        const qty = i.QuantitySold || 1;
        const subtotal = i.SubtotalPrice ?? (i.SalePrice ?? i.Price ?? 0);
        const shipping = i.TotalShippingPrice ?? i.ShippingPrice ?? 0;
        const method = i.PaymentDetails?.PaymentType || i.PaymentMethod || 0;
        const processing = i.PaymentDetails?.PaymentMethodFee || 0;
        const success = i.SuccessFees || 0;
        out.push({
          accountId: id,
          nickname: acc.nickname,
          listingId: i.ListingId,
          purchaseId: i.PurchaseId,
          title: i.Title,
          picture: i.PictureHref || '',
          url: tm.listingUrl(acc.env, i.ListingId),
          soldDate: tmDate(i.SoldDate),
          buyer: i.Buyer?.Nickname || '',
          qty,
          soldOut: !!live && !live.has(i.ListingId),
          subtotal,
          shipping,
          total: i.TotalSalePrice ?? subtotal + shipping,
          method, // 32 Ping, 64 Afterpay, 4 Cash, 0 not paid yet
          processing,
          success,
          payout: Math.round((subtotal + shipping - processing - success) * 100) / 100,
          pending: !!(i.IsPaymentPending || i.PaymentDetails?.IsPaymentPending),
          // Feedback from the seller's side: on Trade Me already, or left from this app.
          feedbackLeft: !!i.HasSellerPlaceFeedback || store.feedbackOk(i.PurchaseId),
          // Buyer email: already emailed from the log, and a production account with Gmail connected can send one (Sold ⋯ → Send email…).
          emailed: emailed.has(String(i.PurchaseId)),
          gmailReady: !!linked[id] && acc.env === 'production',
          status: SOLD_STATUS[i.Status] || '',
          // Courier booked through Trade Me: its tracking numbers come back here.
          pickup: i.ShippingType === 2,
          booked: !!i.TradeMeShippingBookingId,
          parcels: (i.TrackedParcels || []).map((p) => ({ ref: p.TrackingReference, courier: p.CourierCompanyName || '', url: p.TrackingUrl || '' })).filter((p) => p.ref),
          address: buyerAddress(i.DeliveryAddress), // for the parcel label only; keepSales strips it
          // For Analytics
          listedDate: tmDate(i.StartDate),
          buyNow: i.BuyNowPrice || null,
          sku: i.SKU || '',
          category: i.CategoryName || '',
          categoryNumber: i.Category || '',
          views: i.ViewCount ?? null,
          offer: !!i.OfferId,
        });
      }
      if (!r.List?.length || page * (r.PageSize || 200) >= r.TotalCount) break;
    }
  }
  return out.sort((a, b) => (b.soldDate || '').localeCompare(a.soldDate || ''));
}

// Questions: every unanswered question, plus full Q&A threads for your current listings.
const mapQuestion = (q) => ({
  id: q.ListingQuestionId,
  listingId: q.ListingId,
  comment: q.Comment || '',
  commentDate: tmDate(q.CommentDate),
  answer: q.Answer || '',
  answerDate: q.Answer ? tmDate(q.AnswerDate) : null,
  isSellerComment: !!q.IsSellerComment,
  asker: q.AskingMember ? { nickname: q.AskingMember.Nickname || 'Member', feedback: q.AskingMember.FeedbackCount ?? null, photo: q.AskingMember.Photo || '' } : null,
});
handle('questions:list', async (accountId) => {
  const acc = account(accountId);
  const listings = new Map(); // listingId → { listingId, title, picture, url, questions: Map }
  const ensure = (id, info = {}) => {
    if (!listings.has(id)) listings.set(id, { listingId: id, title: '', picture: '', url: tm.listingUrl(acc.env, id), endDate: null, questions: new Map() });
    return Object.assign(listings.get(id), Object.fromEntries(Object.entries(info).filter(([, v]) => v)));
  };

  // Current listings (titles, photos) — capped so a big store doesn't hammer the API.
  for (let page = 1; page <= 5; page++) {
    const r = await tm.api(acc, 'GET', `/v1/MyTradeMe/SellingItems/All.json?page=${page}&rows=100&photo_size=List`);
    for (const i of r.List || []) ensure(i.ListingId, { title: i.Title, picture: i.PictureHref, endDate: tmDate(i.EndDate), categoryNumber: i.Category || '' });
    if (!r.List?.length || page * (r.PageSize || 100) >= r.TotalCount) break;
  }

  const unanswered = await tm.api(acc, 'GET', '/v1/Listings/Questions/UnansweredQuestions.json');
  for (const q of unanswered.List || []) ensure(q.ListingId).questions.set(q.ListingQuestionId, mapQuestion(q));

  // Full threads (answered + unanswered) for current listings, 5 at a time.
  const ids = [...listings.keys()].slice(0, 150);
  for (let i = 0; i < ids.length; i += 5) {
    await Promise.all(
      ids.slice(i, i + 5).map(async (id) => {
        const r = await tm.api(acc, 'GET', `/v1/Listings/${id}/Questions.json?rows=100`).catch(() => null);
        for (const q of r?.List || []) listings.get(id).questions.set(q.ListingQuestionId, mapQuestion(q));
      }),
    );
  }

  // Every API-visible listing, including ones with no questions yet (the "All" filter shows them).
  const withQuestions = [...listings.values()].map((l) => ({
    ...l,
    questions: [...l.questions.values()].sort((a, b) => (a.commentDate || '').localeCompare(b.commentDate || '')),
  }));

  // Listings on Trade Me's newer "Koru" platform (ListingPlatform 2) don't show up in the selling or
  // questions APIs at all. Find them through public search by seller; the app shows their Q&A by
  // embedding Trade Me's own listing page.
  const koru = [];
  for (let page = 1; page <= 5; page++) {
    const r = await tm.api(acc, 'GET', `/v1/Search/General.json?member_listing=${acc.memberId}&page=${page}&rows=100&photo_size=List`).catch(() => null);
    for (const i of r?.List || []) {
      if (i.ListingPlatform !== 2 || listings.has(i.ListingId)) continue;
      koru.push({ listingId: i.ListingId, title: i.Title, picture: i.PictureHref || '', url: tm.listingUrl(acc.env, i.ListingId), endDate: tmDate(i.EndDate), koru: true, questions: [] });
    }
    if (!r?.List?.length || page * (r.PageSize || 100) >= r.TotalCount) break;
  }
  return [...withQuestions, ...koru];
});
handle('questions:answer', async ({ accountId, listingId, questionId, answer, meta = {} }) => {
  const acc = account(accountId);
  const r = await tm.api(acc, 'POST', `/v1/Listings/${listingId}/Questions/${questionId}/AnswerQuestion.json`, { answer: String(answer).slice(0, 500) });
  logAction(acc, 'answered', { listingId, title: meta.title, thumb: meta.picture, detail: String(answer).slice(0, 140) });
  return mapQuestion({ ...r, ListingId: r.ListingId || listingId });
});

handle('open:external', (url) => /^https:\/\//.test(url) && shell.openExternal(url));

// Links that open a new window from an embedded Trade Me page go to the real browser instead.
app.on('web-contents-created', (_e, wc) => {
  if (wc.getType() !== 'webview') return;
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
});

// Own taskbar identity on Windows so the taskbar shows our icon, not Electron's.
if (process.platform === 'win32') app.setAppUserModelId('nz.lister.trademe');
handle('discord:test', (url) => discord.test(url));

// AI hero photos.
handle('ai:defaults', () => ({ prompt: aiphoto.DEFAULT_PROMPT, models: aiphoto.MODELS, qualities: aiphoto.QUALITIES }));
handle('ai:saveRef', ({ key, dataUrl }) => aiphoto.saveRef(key, dataUrl));
handle('ai:ref', (file) => aiphoto.refDataUrl(file));
handle('ai:generate', (payload) => aiphoto.generate(payload));
handle('price:match', (payload) => require('./match').findMatches(payload));
// Latest sold: recently closed listings of the same product that actually sold (free, no AI).
handle('price:sold', ({ sku: rawSku, name, brand, isNew }) =>
  require('./sold').findSold({ sku: sku.normalize(rawSku), name, brand, isNew, ownMemberIds: store.load().accounts.map((a) => a.memberId).filter(Boolean) }),
);
handle('ai:jobs:save', (job) => aiphoto.saveJob(job));
handle('ai:jobs:load', () => aiphoto.loadJobs());
handle('ai:jobs:delete', (id) => aiphoto.deleteJob(id));
// The renderer reports how many AI photos are still generating, so closing can warn first.
let aiRunning = 0;
handle('ai:running', (n) => (aiRunning = +n || 0));

// Checks the saved OpenAI key works and can see the image model.
const IMAGE_MODEL = 'gpt-image-2.6-sunburst';
handle('openai:test', async () => {
  const key = store.openaiKey();
  if (!key) throw new Error('No OpenAI key saved.');
  const res = await fetch(`https://api.openai.com/v1/models/${IMAGE_MODEL}`, { headers: { Authorization: `Bearer ${key}` } });
  if (res.status === 401) throw new Error('OpenAI rejected the key (401). Check it or make a new one.');
  if (res.status === 404) return `Key works, but this account can't see ${IMAGE_MODEL} yet (it may need organisation verification).`;
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 160)}`);
  return `Working — ${IMAGE_MODEL} is available.`;
});

// Drafts the title and description templates from this account's own live listings. OpenAI keeps the
// seller's wording and swaps each product detail for a placeholder, so the templates fit any product.
const TEMPLATE_MODEL = 'gpt-5-mini';
const TEMPLATE_RULES = `You write listing templates for a sneaker seller on Trade Me (New Zealand). You get some of their live listings.
Make one title template and one description template from them, which the app fills in for each product.

- Keep the seller's wording, tone, emoji, line breaks and fixed text exactly as written.
- Replace product details with these placeholders: {brand} brand, {name} product name and colourway, {sku} style code, {size} size, {eu} EU size, {colour} colour, {condition} condition.
- Afterpay: where a listing mentions Afterpay, put {afterpay} in its place and keep the rest of that line as written.
- Shipping: where a listing names a shipping option or its price, use the matching {shippingName#} or {shippingValue#} from the numbered list you are given.
- Only use a placeholder for a detail that is really in the listings. Don't invent placeholders or turn general text into one.
- The filled title must fit in 80 characters, so keep it as short as the seller's own titles.
- Reply with JSON only: {"title": "...", "description": "..."}`;
handle('templates:fromListings', async ({ accountId, categoryNumber, shipping = [] }) => {
  const key = store.openaiKey();
  if (!key) throw new Error('No OpenAI key saved. Add one in Settings → AI.');
  const acc = account(accountId);
  const live = (await liveFor(accountId)).sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));
  if (!live.length) throw new Error(`${acc.nickname} has no live listings to learn from. List something first.`);
  // Full details (category, description, attributes) only come from the listing itself, so fetch the newest few.
  const details = (await Promise.all(live.slice(0, 15).map((l) => tm.api(acc, 'GET', `/v1/Listings/${l.listingId}.json?increment_view_count=false`).catch(() => null)))).filter(Boolean);
  // Prefer listings in this section's category; fall back to any if none match.
  const matching = details.filter((d) => String(d.Category) === String(categoryNumber));
  const picked = (matching.length ? matching : details).slice(0, 5);
  if (!picked.length) throw new Error("Couldn't read your listings from Trade Me. Try again.");

  const listings = picked.map((d, i) =>
    [
      `Listing ${i + 1}`,
      `Title: ${d.Title || ''}`,
      `SKU: ${d.SKU || d.ExternalReferenceId || ''}`,
      `Attributes: ${(d.Attributes || []).filter((a) => a.Name && a.Value != null).map((a) => `${a.Name}: ${a.Value}`).join('; ')}`,
      `Description:\n${String(d.Body || '').replace(/<[^>]+>/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 3000)}`,
    ].join('\n'),
  ).join('\n\n');
  const ship = shipping.length ? shipping.map((s, i) => `${i + 1}. {shippingName${i + 1}} = "${s.method}", {shippingValue${i + 1}} = $${s.price}`).join('\n') : 'None set.';

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: TEMPLATE_MODEL,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: TEMPLATE_RULES },
        { role: 'user', content: `Shipping options for this section:\n${ship}\n\n${listings}` },
      ],
    }),
  });
  if (res.status === 401) throw new Error('OpenAI rejected the key (401). Check it in Settings → AI.');
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(j.error?.message || 'request failed').slice(0, 160)}`);
  let out = {};
  try { out = JSON.parse(j.choices?.[0]?.message?.content || '{}'); } catch { /* handled below */ }
  if (typeof out.title !== 'string' || typeof out.description !== 'string' || !out.title.trim()) throw new Error("OpenAI didn't return a title and description. Try again.");
  return { title: out.title.trim(), description: out.description.trim(), count: picked.length };
});

// Trade Me's Book a courier wizard for one sale, in its own window, logged in as the selling account
// (same saved login as the embedded Trade Me pages). You choose and confirm the booking there.
const courierWins = new Map();
handle('courier:open', ({ accountId, purchaseId, listingId, title }) => {
  // No purchase: Trade Me's general Book a courier wizard (pick the sale, or send anything).
  const general = purchaseId == null;
  if (!general && !/^\d+$/.test(String(purchaseId))) throw new Error('This sale has no purchase id.');
  if (general) purchaseId = `general-${accountId}`;
  const open = courierWins.get(purchaseId);
  if (open && !open.isDestroyed()) return open.focus(), true;
  const a = store.load().accounts.find((x) => x.id === accountId);
  const partition = a?.webPartition || `persist:tm-${accountId}`;
  const w = new BrowserWindow({
    width: 1100,
    height: 880,
    parent: win,
    title: general ? `Book a courier · ${a?.nickname || ''}` : `Book a courier · ${title || '#' + listingId}`,
    autoHideMenuBar: true,
    webPreferences: { partition, contextIsolation: true, sandbox: true },
  });
  courierWins.set(purchaseId, w);
  // Stay on Trade Me; anything else opens in your normal browser.
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e, url) => {
    if (!/^https:\/\/([a-z0-9-]+\.)*trademe\.co\.nz\//i.test(url)) (e.preventDefault(), shell.openExternal(url));
  });
  w.on('closed', () => {
    courierWins.delete(purchaseId);
    win?.webContents.send('courier-closed', { purchaseId });
  });
  w.loadURL(general ? 'https://www.trademe.co.nz/a/marketplace/book-courier/wizard/start' : `https://www.trademe.co.nz/a/marketplace/purchase/${purchaseId}/book-courier/wizard/start?isRebooking=false`);
  return true;
});

// NZ Post / CourierPost delivery status for tracking numbers (the public tracking page's own API).
// Cached for 10 minutes per number.
const trackCache = new Map();
async function nzpostTrack(ref) {
  const hit = trackCache.get(ref);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
  const res = await fetch(`https://tools.nzpost.co.nz/tracking/api/parceltrack/parcels?tracking_reference=${encodeURIComponent(ref)}`, {
    headers: { Accept: 'application/json', Origin: 'https://www.nzpost.co.nz', Referer: 'https://www.nzpost.co.nz/tools/tracking' },
  });
  if (!res.ok) throw new Error(`NZ Post ${res.status}`);
  const j = await res.json();
  const seen = new Set();
  const events = (j.results?.[0]?.tracking_events || [])
    .filter((e) => !seen.has(e.seqref + e.status) && seen.add(e.seqref + e.status))
    .map((e) => ({ at: e.date_time, status: String(e.status || '').trim(), description: e.description || '' }))
    .sort((a, b) => b.at.localeCompare(a.at));
  const latest = events[0] || null;
  const data = {
    ref,
    status: latest?.status || 'No tracking events yet',
    at: latest?.at || null,
    delivered: events.some((e) => /deliver(ed)?\b/i.test(e.status) && !/attempt|out for/i.test(e.status)),
    events,
    url: `https://www.nzpost.co.nz/tools/tracking/item/${ref}`,
  };
  trackCache.set(ref, { at: Date.now(), data });
  return data;
}
handle('track:status', async (refs) => {
  const out = {};
  for (const ref of [...new Set(refs || [])].filter((r) => /^[A-Za-z0-9]{8,40}$/.test(r))) {
    out[ref] = await nzpostTrack(ref).catch((e) => ({ ref, error: e.message, url: `https://www.nzpost.co.nz/tools/tracking/item/${ref}` }));
  }
  return out;
});

// Printers installed on this computer, for Settings → General → Label printer.
handle('printers:list', async () => (await win.webContents.getPrintersAsync()).map((p) => ({ name: p.name, isDefault: !!p.isDefault })));

// Courier label for one parcel. With a printer chosen it prints there. With none, a test label is saved
// as a PDF and opened; a real sale is shown in a preview window instead, so the buyer's address is
// never written to disk.
const LABEL_SAMPLE = { ref: '00794210393023352342', courier: 'NZ Post', address: { name: 'Sam Example', lines: ['12 Example Street', 'Suburb', 'Wellington 6011'] } };
handle('label:print', async ({ ref, courier, address, test } = {}) => {
  const job = test ? LABEL_SAMPLE : { ref, courier, address };
  if (!/^[A-Za-z0-9]{8,40}$/.test(String(job.ref || ''))) throw new Error("This parcel's tracking number doesn't look right.");
  const L = store.load().label;
  const size = { width: Math.min(150, Math.max(20, +L.width || 50)), length: Math.min(300, Math.max(20, +L.length || 80)), rotate: !!L.rotate };
  const printer = L.printer;
  const url = 'data:text/html;charset=utf-8,' + encodeURIComponent(labelHtml(job, size));
  const pageSize = { width: size.width * 1000, height: size.length * 1000 }; // microns
  const locked = { sandbox: true, contextIsolation: true, javascript: false }; // no scripts, no preload
  if (!printer && !test) {
    const pv = new BrowserWindow({ width: Math.round(size.width * 3.78) + 24, height: Math.round(size.length * 3.78) + 24, title: 'Label preview', autoHideMenuBar: true, webPreferences: locked });
    pv.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await pv.loadURL(url);
    return { preview: true };
  }
  const w = new BrowserWindow({ show: false, webPreferences: locked });
  try {
    await w.loadURL(url);
    if (printer) {
      await new Promise((resolve, reject) =>
        w.webContents.print({ silent: true, deviceName: printer, printBackground: true, margins: { marginType: 'none' }, pageSize }, (ok, reason) =>
          ok ? resolve() : reject(new Error(`${printer} didn't print the label: ${reason || 'unknown error'}`)),
        ),
      );
      return { printer };
    }
    const pdf = await w.webContents.printToPDF({ pageSize, printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } });
    const file = path.join(app.getPath('temp'), 'tagline-test-label.pdf');
    fs.writeFileSync(file, pdf);
    const err = await shell.openPath(file);
    if (err) throw new Error(err);
    return { pdf: file };
  } finally {
    w.destroy();
  }
});

// New sales and questions → Discord, checked in the background every 3 minutes.
let polling = false;
const pollDiscord = async () => {
  if (polling) return;
  polling = true;
  try {
    const accounts = store.load().accounts.map((a) => store.getAccount(a.id)).filter(Boolean);
    // The window reloads Sold/Live/Questions as soon as a new sale or question is found.
    await discord.poll({ tm, accounts, notify: desktopNotify, activity: (kinds) => win?.webContents.send('activity', kinds) });
  } catch (e) {
    console.warn('[discord poll]', e.message);
  }
  // Auto feedback runs on the same timer; it does nothing unless it's switched on.
  try {
    await feedback.run({ tm, accounts: store.load().accounts.map((a) => store.getAccount(a.id)).filter(Boolean), track: nzpostTrack });
  } catch (e) {
    console.warn('[feedback]', e.message);
  }
  // Buyer emails on the same timer; nothing happens unless it's switched on and an account has Gmail connected.
  try {
    await mailer.run({ tm, accounts: store.load().accounts.map((a) => store.getAccount(a.id)).filter(Boolean), track: nzpostTrack });
  } catch (e) {
    console.warn('[buyer email]', e.message);
  }
  polling = false;
};
handle('discord:poll', () => pollDiscord());

// Manual feedback from the Sold page: a draft from OpenAI (same style hint), then the seller's text is posted.
handle('feedback:generate', () => feedback.generate());
handle('feedback:leave', ({ accountId, purchaseId, listingId, title, picture, text } = {}) =>
  feedback.leave({ tm, acc: account(accountId), item: { PurchaseId: purchaseId, ListingId: listingId, Title: title, picture }, text }),
);

// Buyer emails: Google's consent page in a popup, for one Trade Me account. Same shape as tm.login().
// The redirect to localhost is caught before anything loads there, and its code is swapped for a refresh token.
const GMAIL_REDIRECT = 'http://localhost'; // the bundled Google OAuth client redirects to this (Google sends ?code= to http://localhost/)
function gmailPopup(clientId) {
  const partition = 'persist:gmail-' + require('crypto').randomUUID(); // fresh session per connect: any Google account can be picked
  return new Promise((resolve, reject) => {
    const popup = new BrowserWindow({ width: 520, height: 720, parent: win, modal: true, title: 'Connect Gmail', autoHideMenuBar: true, webPreferences: { partition } });
    // Google refuses sign-in from embedded browsers, and Electron's user agent says so. Drop that part.
    popup.webContents.setUserAgent(popup.webContents.getUserAgent().replace(/\s*Electron\/\S+/, ''));
    let done = false;
    const check = (url) => {
      if (!url.startsWith(GMAIL_REDIRECT)) return false;
      const q = new URL(url).searchParams;
      done = true;
      popup.destroy();
      if (q.get('code')) resolve(q.get('code'));
      else reject(new Error(q.get('error') === 'access_denied' ? 'Gmail connection was cancelled.' : `Google sign-in failed (${q.get('error') || 'no code'}).`));
      return true;
    };
    popup.webContents.session.webRequest.onBeforeRequest({ urls: ['http://localhost/*'] }, (d, cb) => {
      cb({ cancel: true });
      check(d.url);
    });
    popup.webContents.on('will-redirect', (e, url) => check(url) && e.preventDefault());
    popup.webContents.on('will-navigate', (e, url) => check(url) && e.preventDefault());
    popup.on('closed', () => !done && reject(new Error('Gmail connection was cancelled.')));
    popup.loadURL(gmail.authUrl({ clientId, redirectUri: GMAIL_REDIRECT }));
  });
}
// Connect: the popup, then the code becomes a refresh token for this account. Returns the Settings view.
handle('gmail:connect', async (accountId) => {
  const acc = account(accountId);
  if (acc.env !== 'production') throw new Error('Buyer emails are for production accounts only.');
  const g = store.gmailConfig();
  if (!g.clientId || !g.clientSecret) throw new Error("Google sign-in isn't set up in this build of Tagline.");
  const code = await gmailPopup(g.clientId);
  const r = await gmail.exchangeCode({ clientId: g.clientId, clientSecret: g.clientSecret, code, redirectUri: GMAIL_REDIRECT });
  store.gmailConnect(acc.id, { refreshToken: r.refreshToken, email: r.email });
  return store.publicSettings();
});
// Disconnect: forget the link here and ask Google to revoke it.
handle('gmail:disconnect', async (accountId) => {
  const link = store.gmailAccount(accountId);
  store.gmailDisconnect(accountId);
  if (link) await gmail.revoke(link.refreshToken);
  return store.publicSettings();
});
// Send a test to the connected address with the saved wording and sample data.
handle('gmail:test', (accountId) => mailer.test({ acc: account(accountId) }));
// Settings preview: the email as it would look, from the wording and brand on screen (unsaved edits included),
// with sample data. Anything not sent falls back to the saved value.
handle('gmail:preview', ({ accountId, subject, body, brand } = {}) => {
  const acc = account(accountId);
  const link = store.gmailAccount(acc.id) || {};
  const vars = mailer.sample(acc.nickname);
  return {
    html: mailer.emailHtml({
      brand: store.gmailBrand(acc.id, acc.nickname, brand),
      vars,
      subject: subject ?? link.subject ?? store.GMAIL_TEMPLATE.subject,
      body: body ?? link.body ?? store.GMAIL_TEMPLATE.body,
      listingsUrl: mailer.listingsUrl(acc.memberId),
    }),
  };
});

// Sold ⋯ → Send email…: the preview before anything is sent. The buyer's address stays in this process; the
// renderer gets the subject, the HTML, the buyer's name and the NZ Post state, never the address.
handle('gmail:salePreview', async ({ accountId, purchaseId } = {}) => {
  const acc = account(accountId);
  const link = mailer.linkFor(acc);
  const item = await mailer.findSold({ tm, acc, purchaseId });
  const msg = mailer.buildForItem({ acc, item, link });
  // Has NZ Post already seen the parcel collected? Then the email's "will be picked up" is out of date. Shown as a note, not a block.
  let collected = false;
  try {
    const t = await nzpostTrack(item.TrackedParcels.find((p) => p.TrackingReference).TrackingReference);
    collected = mailer.pickedUp(t.events) || !!t.delivered;
  } catch {
    // Can't reach NZ Post: say nothing about collection.
  }
  return {
    subject: msg.subject,
    html: msg.html,
    toName: msg.toName,
    collected,
    pickup: msg.vars.pickup,
    alreadySent: store.gmailLog().some((e) => e.ok && String(e.purchaseId) === String(purchaseId)),
    // The last try got no clear answer from Gmail, so it may already be in the buyer's inbox.
    maybeSent: store.gmailLog().some((e) => e.unsure && String(e.purchaseId) === String(purchaseId)),
  };
});
// Sold ⋯ → Send email… → Send. A deliberate manual send: ignores the "since" date and the picked-up check.
handle('gmail:sendSale', ({ accountId, purchaseId } = {}) => mailer.sendSale({ tm, acc: account(accountId), purchaseId }));

// Desktop notifications for new sales and questions. More than 3 of a kind at once become one summary.
// Clicking one opens Tagline on Sold or Questions.
const shown = new Set(); // keeps notifications alive so their click handlers still fire
function desktopNotify(fresh) {
  if (!fresh.length || !Notification.isSupported()) return;
  for (const kind of ['sales', 'questions']) {
    const list = fresh.filter(([k]) => k === kind).map(([, p]) => p);
    if (!list.length) continue;
    const one = list.length === 1 ? list[0] : null;
    const word = kind === 'sales' ? 'sale' : 'question';
    const body = one
      ? kind === 'sales'
        ? [...one.fields.map((f) => f.value).filter(Boolean), one.account].join(' · ')
        : `${one.description || ''}${one.fields?.[0]?.value ? `\n— ${one.fields[0].value}` : ''}`
      : list.slice(0, 3).map((p) => p.title).join('\n') + (list.length > 3 ? `\n+${list.length - 3} more` : '');
    const n = new Notification({ title: one ? one.title : `${list.length} new ${word}s`, body: String(body).slice(0, 250) });
    shown.add(n);
    n.on('click', () => {
      shown.delete(n);
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send('goto', kind === 'sales' ? 'sold' : 'questions');
    });
    n.on('close', () => shown.delete(n));
    n.show();
  }
}

// Sales/questions check: every N minutes (Settings → General), re-read each time so changes apply.
let pollTimer = null;
const schedulePoll = (delay) => {
  clearTimeout(pollTimer);
  const mins = Math.min(60, Math.max(1, +store.load().general?.pollMins || 3));
  pollTimer = setTimeout(async () => {
    await pollDiscord();
    schedulePoll();
  }, delay ?? mins * 60 * 1000);
};

// Start with the computer (installed app only; from source it would register Electron itself).
const applyLoginItem = () => {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!store.load().general?.startOnLogin });
};

// Is a Trade Me listing still for sale, and at what Buy Now price? (for 🔎 Lowest fallbacks)
handle('listing:alive', async ({ accountId, ids }) => {
  const acc = account(accountId);
  const out = {};
  for (const id of ids || []) {
    try {
      const d = await tm.api(acc, 'GET', `/v1/Listings/${+id}.json?increment_view_count=false`);
      const end = tmDate(d.EndDate);
      out[id] = { alive: !(end && new Date(end) < new Date()) && !d.IsClosed, price: d.BuyNowPrice || null };
    } catch (e) {
      // Withdrawn or gone: Trade Me says it can't be found. Anything else (offline…) = don't know.
      out[id] = /\b(404|400)\b|not found|does not exist|no longer/i.test(e.message) ? { alive: false } : { error: e.message };
    }
  }
  return out;
});

handle('backup:export', async () => {
  const data = store.backup();
  data.sales = loadSales(); // Analytics' sales archive
  const secs = [...(data.settings.profiles || []), ...Object.values(data.settings.accountProfiles || {}).flat()];
  data.aiRefs = {};
  for (const f of new Set(secs.map((s) => s?.aiRef).filter(Boolean))) {
    const u = aiphoto.refDataUrl(f);
    if (u) data.aiRefs[f] = u;
  }
  const r = await dialog.showSaveDialog(win, {
    title: 'Export Tagline backup',
    defaultPath: path.join(app.getPath('documents'), `Tagline backup ${new Date().toISOString().slice(0, 10)}.json`),
    filters: [{ name: 'Tagline backup', extensions: ['json'] }],
  });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, JSON.stringify(data, null, 1));
  return r.filePath;
});
handle('backup:import', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Restore Tagline backup', properties: ['openFile'], filters: [{ name: 'Tagline backup', extensions: ['json'] }] });
  if (r.canceled || !r.filePaths?.[0]) return null;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
  } catch {
    throw new Error("That file isn't a Tagline backup.");
  }
  const res = store.restore(data);
  if (data.sales && typeof data.sales === 'object') {
    // Account ids differ between computers: point sales at this computer's account for the same nickname.
    const here = Object.fromEntries(store.load().accounts.map((a) => [`${a.env}|${a.nickname}`, a.id]));
    const env = Object.fromEntries((data.accounts || []).map((a) => [a.id, a.env]));
    const mine = loadSales();
    for (const [k, s] of Object.entries(data.sales)) {
      const id = here[`${env[s.accountId] || 'production'}|${s.nickname}`];
      if (!mine[k] && id) mine[k] = { ...s, accountId: id };
    }
    fs.writeFileSync(salesFile(), JSON.stringify(mine));
  }
  for (const [f, u] of Object.entries(data.aiRefs || {})) {
    try {
      aiphoto.writeRef(f, u);
    } catch {}
  }
  applyLoginItem();
  schedulePoll();
  return { ...res, settings: store.publicSettings() };
});
// Facebook Marketplace. Tagline only prepares the listing and its photos; posting is done by the seller
// (through Muse, or on Facebook's own page). Nothing here reads or writes Facebook's pages.
const photoDir = (listingId) => path.join(app.getPath('userData'), 'marketplace-photos', String(+listingId));
const mpId = (v) => {
  const id = +v;
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("That listing number doesn't look right.");
  return id;
};
handle('mp:prepare', async ({ accountId, listingId } = {}) => {
  const L = await importListing(account(accountId), mpId(listingId));
  const d = marketplace.draft({ title: L.title, body: L.body, price: L.buyNow || L.start, isNew: L.isNew, footer: store.load().marketplace?.footer });
  return { ...d, photos: L.photos, hasKey: !!store.openaiKey() };
});
// Saves the listing's photos to a folder the seller can attach from: 1.jpg, 2.jpg... (max 10, https only).
handle('mp:photos', async ({ listingId, photos = [] } = {}) => {
  const id = mpId(listingId);
  const urls = (photos || []).filter((u) => /^https:\/\//.test(u)).slice(0, 10);
  if (!urls.length) throw new Error('This listing has no photos to save.');
  const dir = photoDir(id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const [i, url] of urls.entries()) {
    const { buffer, mime } = await sku.fetchImage(url);
    const ext = /png/i.test(mime) ? 'png' : /webp/i.test(mime) ? 'webp' : 'jpg';
    fs.writeFileSync(path.join(dir, `${i + 1}.${ext}`), buffer);
  }
  return { dir, count: urls.length };
});
handle('mp:openPhotos', async (listingId) => {
  const dir = photoDir(mpId(listingId));
  fs.mkdirSync(dir, { recursive: true });
  const err = await shell.openPath(dir);
  if (err) throw new Error(err);
  return true;
});
handle('mp:rewrite', (payload) => marketplace.rewrite(payload));
handle('mp:prompt', (payload) => marketplace.musePrompt(payload));
// Saving an item. A change to posted, sold or removed goes to History.
handle('mp:set', ({ listingId, patch = {} } = {}) => {
  const id = mpId(listingId);
  const before = store.load().marketplace?.items?.[String(id)];
  // Preparing again must not undo "posted", or a Trade Me sale would no longer flag it to take down.
  if (patch.status === 'prepared' && before?.status === 'posted') patch = { ...patch, status: 'posted' };
  const item = store.marketplaceSet(id, patch);
  const action = { posted: 'mp-posted', sold: 'mp-sold', removed: 'mp-removed' }[patch.status];
  const acc = action && patch.status !== before?.status ? store.getAccount(item.accountId) : null;
  if (acc) logAction(acc, action, { listingId: id, title: item.title, price: item.salePrice || item.price, thumb: item.picture, detail: patch.status === 'sold' && item.salePrice ? `Sold on Facebook for ${item.salePrice}` : 'Facebook Marketplace' });
  return item;
});
handle('mp:remove', (listingId) => {
  store.marketplaceRemove(mpId(listingId));
  return true;
});
// Each stored item for these accounts, with its state from what Trade Me shows. A failed lookup for an
// account leaves that account's items with liveIds null (so they never claim to be sold).
handle('mp:list', async (accountIds = []) => {
  const all = Object.values(store.load().marketplace?.items || {});
  const errors = [];
  const items = [];
  for (const accountId of accountIds) {
    const mine = all.filter((i) => i.accountId === accountId);
    if (!mine.length) continue;
    let live = null, soldOut = null;
    const left = new Map(); // how many are still for sale, for the withdraw warning
    try {
      const list = await liveFor(accountId);
      for (const l of list) left.set(+l.listingId, l.remaining ?? l.quantity ?? 1);
      live = list.map((l) => l.listingId);
      soldOut = (await soldList([accountId])).filter((s) => s.soldOut).map((s) => s.listingId);
    } catch (err) {
      live = soldOut = null;
      errors.push({ accountId, error: err.message });
    }
    for (const item of mine) items.push({ ...item, quantity: left.get(+item.listingId) ?? null, state: marketplace.statusOf(item, { liveIds: live, soldOutIds: soldOut }) });
  }
  return { items, errors };
});

handle('app:openData', () => shell.openPath(app.getPath('userData')));
handle('history:clear', () => (store.clearHistory(), store.publicSettings()));

app.whenReady().then(() => {
  // Run from source (npm start), the Dock shows Electron's icon unless we set ours.
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(path.join(__dirname, '..', 'build', 'icon.png'));
  createWindow();
  if (isMac && app.isPackaged) macupdate.cleanup(macBundle);
  applyLoginItem();
  schedulePoll(15000);
  // The Facebook Marketplace webview: no permissions (camera, location, notifications...) and the
  // Electron part of the user agent removed, as for the Gmail sign-in.
  const fb = session.fromPartition('persist:facebook');
  fb.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  fb.setUserAgent(fb.getUserAgent().replace(/\s*Electron\/\S+/, ''));
});
app.on('window-all-closed', () => app.quit());
// macOS: clicking the Dock icon with no window open brings the window back.
app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
