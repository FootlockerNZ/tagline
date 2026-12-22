const test = require('node:test');
const assert = require('node:assert/strict');
const mp = require('../src/marketplace');
const { cleanBody, draft, musePrompt, statusOf } = mp;

test('cleanBody drops Trade Me mechanics lines and keeps the rest', () => {
  const body = 'Brand new, never worn.\n\nAfterpay available\nPing accepted\nBuy Now only\nSee my other listings on Trade Me\nWatchlist me\nLeave feedback please\nSize 9 US\n\n\n\nBox included';
  assert.equal(cleanBody(body), 'Brand new, never worn.\n\nSize 9 US\n\nBox included');
});

test('cleanBody keeps lines that only share letters with a mechanics word', () => {
  assert.equal(cleanBody('Pinging the price down\nSwapping for cash'), 'Pinging the price down\nSwapping for cash');
});

test('cleanBody tolerates empty input', () => {
  assert.equal(cleanBody(''), '');
  assert.equal(cleanBody(undefined), '');
});

test('draft strips Afterpay and Ping brackets from the title and trims it to 100', () => {
  const d = draft({ title: 'Nike Air Max 90 [AfterPay Available]  [Ping]  Black  ', price: 120.4, isNew: true });
  assert.equal(d.title, 'Nike Air Max 90 Black');
  assert.equal(d.price, 120);
  assert.equal(d.condition, 'New');
});

test('draft keeps other bracket groups and caps the title at 100 characters', () => {
  const d = draft({ title: '[Kids] ' + 'x'.repeat(200) });
  assert.ok(d.title.startsWith('[Kids] '));
  assert.equal(d.title.length, mp.MP_TITLE_MAX);
});

test('draft marks used items and appends the footer after a blank line', () => {
  const d = draft({ title: 'Hoka', body: 'Good condition\nAfterpay', price: 50, isNew: false, footer: 'Pickup Mt Wellington' });
  assert.equal(d.condition, 'Used - Good');
  assert.equal(d.description, 'Good condition\n\nPickup Mt Wellington');
});

test('draft with no footer leaves the description alone', () => {
  assert.equal(draft({ body: 'Hello' }).description, 'Hello');
});

test('musePrompt has the listing and the ask-first rules', () => {
  const p = musePrompt({ title: 'Hoka Clifton 9', price: 180, condition: 'New', description: 'Brand new.', photoCount: 3 });
  assert.match(p, /Facebook Marketplace/);
  assert.match(p, /Title: Hoka Clifton 9/);
  assert.match(p, /Price: NZ\$180/);
  assert.match(p, /Condition: New/);
  assert.match(p, /Brand new\./);
  assert.match(p, /Attach the 3 photos/);
  assert.match(p, /wait for my OK before you publish/);
  assert.match(p, /show me each reply before you send it/);
  assert.match(p, /Do not agree to a lower price, share my address or phone number/);
});

test('musePrompt without a photo count points at the folder', () => {
  assert.match(musePrompt({ title: 't', price: 1, condition: 'New', description: 'd' }), /photo folder/);
});

const posted = { listingId: 100, status: 'posted' };
test('statusOf: posted and still live is both', () => {
  assert.equal(mp.statusOf(posted, { liveIds: [100], soldOutIds: [] }), 'both');
});
test('statusOf: posted, sold out on Trade Me is take-down', () => {
  assert.equal(mp.statusOf(posted, { liveIds: [], soldOutIds: [100] }), 'take-down');
});
test('statusOf: posted, not live and not sold out is check', () => {
  assert.equal(mp.statusOf(posted, { liveIds: [], soldOutIds: [] }), 'check');
});
test('statusOf: sold on Facebook but still live on Trade Me is withdraw', () => {
  assert.equal(mp.statusOf({ listingId: 7, status: 'sold' }, { liveIds: [7], soldOutIds: [] }), 'withdraw');
});
test('statusOf: sold on Facebook and gone from Trade Me is just sold', () => {
  assert.equal(mp.statusOf({ listingId: 7, status: 'sold' }, { liveIds: [], soldOutIds: [] }), 'sold');
});
test('statusOf: a failed lookup never gives take-down, check or withdraw', () => {
  assert.equal(mp.statusOf(posted, { liveIds: null, soldOutIds: [100] }), 'posted');
  assert.equal(mp.statusOf({ listingId: 7, status: 'sold' }, { liveIds: null }), 'sold');
});
test('statusOf: prepared and removed keep their own status', () => {
  assert.equal(mp.statusOf({ listingId: 1, status: 'prepared' }, { liveIds: [1] }), 'prepared');
  assert.equal(mp.statusOf({ listingId: 2, status: 'removed' }, { liveIds: [] }), 'removed');
});
test('statusOf accepts Sets and string ids', () => {
  assert.equal(mp.statusOf({ listingId: '100', status: 'posted' }, { liveIds: new Set([100]) }), 'both');
});
test('statusOf with no item is null', () => {
  assert.equal(mp.statusOf(null, { liveIds: [] }), null);
});

test('cleanBody keeps a long paragraph that mentions Afterpay', () => {
  const body = `${'Worn twice, small scuff on the left toe. '.repeat(5)}Afterpay available.`;
  assert.strictEqual(cleanBody(body), body);
});
