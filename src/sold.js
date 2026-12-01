// "Latest sold": what similar products actually sold for recently, not just what is listed now.
//
// The official Trade Me API can't search closed listings, so this uses two of Trade Me's own website
// endpoints that need no login:
//   1. The legacy search results page (HTML). It only returns the old page, instead of redirecting to
//      the new site (which drops closed listings), when it carries the full set of "advanced" params and
//      a desktop browser User-Agent. Closed listings link as listing-<id>.htm?archive=1.
//   2. api.trademe.co.nz/v1/listings/<id>.json for each closed listing, to read whether it sold, for how
//      much and when (Buy Now sold-out, or an auction with bids that met its reserve).
const titlematch = require('./titlematch');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const TTL = 30 * 60 * 1000; // results are cached per query for 30 minutes
const MAX_IDS = 25; // newest closed listings to look at
const WANT = 8; // stop once this many sales are found
const BATCH = 5; // listing lookups in flight at once

const cache = new Map(); // key → { at, result }

// Trade Me dates look like "/Date(1795466198530)/".
const msOf = (s) => {
  const m = String(s || '').match(/-?\d+/);
  return m ? +m[0] : 0;
};

async function closedIds(query) {
  const q = encodeURIComponent(query).replace(/%20/g, '+');
  const url = `https://www.trademe.co.nz/Browse/SearchResults.aspx?sort_order=expiry_desc&from=advanced&advanced=true&searchstring=${q}&current=0&cid=0&rptpath=all&searchregion=100`;
  const res = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': UA, Accept: 'text/html' } });
  if (res.status >= 300) return null; // redirected: the closed-listings page isn't served any more
  const html = await res.text();
  const ids = [...new Set([...html.matchAll(/\/listing-(\d{9,})\.htm\?archive=1/g)].map((m) => m[1]))];
  return ids.length ? ids : null;
}

async function listingJson(id) {
  const res = await fetch(`https://api.trademe.co.nz/v1/listings/${id}.json?increment_view_count=false`, {
    headers: { Referer: 'https://www.trademe.co.nz/', 'User-Agent': UA, Accept: 'application/json' },
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

// The sale behind a closed listing, or null when it didn't sell (or we can't tell how many sold).
function saleOf(d) {
  const soldAt = msOf(d.EndDate);
  // Buy Now sold out (single item, or the last of a multi-quantity listing).
  if (d.AvailableToBuy === '0' && d.BuyNowPrice > 0) return { price: d.BuyNowPrice, soldAt, auction: !d.IsBuyNowOnly };
  // Buy Now only and still has stock: unsold.
  if (d.IsBuyNowOnly) return null;
  // Auction: sold when it had bids and the reserve was met (or there was no reserve).
  if (d.BidCount > 0 && d.MaxBidAmount > 0 && d.IsReserveMet !== false) return { price: d.MaxBidAmount, soldAt, auction: true };
  return null;
}

function pictureOf(d) {
  const p = (d.Photos || [])[0]?.Value || {};
  return p.List || p.Medium || p.Thumbnail || '';
}

// Recently sold listings of the same product. Returns { sold, checked, error? }, newest sale first.
async function findSold({ sku, name, brand, isNew, ownMemberIds = [] }) {
  const code = String(sku || '').trim().toUpperCase().replace(/\s+/g, '');
  const tokens = titlematch.queryTokens(name, brand);
  const query = code || (tokens.length >= 2 ? `${brand || ''} ${tokens.join(' ')}`.trim() : '');
  if (!query) return { sold: [], checked: 0, error: 'Add a SKU or a model name to check sales.' };

  const key = [query, !!isNew, [...ownMemberIds].sort().join(',')].join('|');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.result;

  const result = await collect({ code, tokens, brand, name, isNew, ownMemberIds: new Set(ownMemberIds.map(Number)), query }).catch((err) => ({
    sold: [],
    checked: 0,
    error: `Couldn't check sales: ${err.message}`,
  }));
  if (!result.error) cache.set(key, { at: Date.now(), result });
  return result;
}

async function collect({ code, tokens, brand, name, isNew, ownMemberIds, query }) {
  const ids = await closedIds(query);
  if (!ids) return { sold: [], checked: 0, error: "Trade Me's closed search isn't available right now." };
  const wantKids = titlematch.KIDS.test(String(name || ''));
  const sold = [];
  let checked = 0;
  for (let i = 0; i < Math.min(ids.length, MAX_IDS) && sold.length < WANT; i += BATCH) {
    const batch = ids.slice(i, i + BATCH);
    const docs = await Promise.all(batch.map((id) => listingJson(id).catch(() => null)));
    for (let j = 0; j < batch.length; j++) {
      const d = docs[j];
      if (!d) continue;
      checked++;
      const title = String(d.Title || '');
      if (!wantKids && titlematch.KIDS.test(title)) continue;
      if (isNew && !d.IsNew) continue;
      if (ownMemberIds.has(Number(d.Member?.MemberId))) continue;
      if (!titlematch.titleTest(title, code, tokens).ok) continue;
      const sale = saleOf(d);
      if (!sale) continue;
      sold.push({ id: batch[j], title, price: sale.price, soldAt: sale.soldAt, url: `https://www.trademe.co.nz/Browse/Listing.aspx?id=${batch[j]}`, picture: pictureOf(d), auction: sale.auction });
    }
  }
  sold.sort((a, b) => b.soldAt - a.soldAt);
  return { sold: sold.slice(0, WANT), checked };
}

module.exports = { findSold, saleOf };
