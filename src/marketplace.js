// Facebook Marketplace: turns a Trade Me listing into a Marketplace post, works out what needs doing when
// an item sells on one site, and writes the Muse instruction. No Electron at the top level, so this runs
// under plain Node for the tests. The OpenAI rewrite loads the store only when it is called.

const MP_TITLE_MAX = 100;
const REWRITE_MODEL = 'gpt-5-mini';

// Lines that only describe Trade Me mechanics (Afterpay, Ping, Buy Now...). Anything else is kept, and so are
// long lines: a whole description written as one paragraph may mention Afterpay once.
const TM_LINE_MAX = 140;
const TM_LINE = /afterpay|\bping\b|buy now|trade ?me|watchlist|feedback/i;

// Trade Me description → Marketplace text: drop the mechanics lines, tidy blank runs.
function cleanBody(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .split('\n')
    .filter((line) => line.length > TM_LINE_MAX || !TM_LINE.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// The Marketplace fields for one listing. Title: drop [...] groups that mention Afterpay or Ping.
function draft({ title = '', body = '', price = 0, isNew = true, footer = '' } = {}) {
  const cleanTitle = String(title)
    .replace(/\[[^\]]*\]/g, (group) => (/afterpay|ping/i.test(group) ? ' ' : group))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MP_TITLE_MAX)
    .trim();
  const description = [cleanBody(body), String(footer || '').trim()].filter(Boolean).join('\n\n');
  return {
    title: cleanTitle,
    price: Math.round(+price) || 0,
    condition: isNew ? 'New' : 'Used - Good',
    description,
  };
}

// The text to paste into Muse. Muse acts through the seller's own Facebook connector, so it has to ask first.
function musePrompt({ title, price, condition, description, photoCount = 0 }) {
  const photos = photoCount
    ? `Attach the ${photoCount} photos I'll give you, in the order I've numbered them.`
    : 'Attach the photos from my photo folder, in the order they are numbered.';
  return [
    'Please list this item on Facebook Marketplace from my account. Use your Facebook connector, not a browser.',
    '',
    `Title: ${title}`,
    `Price: NZ$${price}`,
    `Condition: ${condition}`,
    'Description:',
    description,
    '',
    photos,
    '',
    'Rules:',
    '- Show me the finished listing and wait for my OK before you publish it.',
    '- Do not change the facts or add claims that are not written above.',
    '- When buyers message, show me each reply before you send it.',
    '- Do not agree to a lower price, share my address or phone number, or arrange a pickup or payment without asking me first.',
  ].join('\n');
}

// What to do about one stored Marketplace item, given what Trade Me shows.
// liveIds: listing ids still for sale on Trade Me. soldOutIds: ids that sold out there.
// liveIds null means the lookup failed, so only the item's own status is trusted.
function statusOf(item, { liveIds = null, soldOutIds = null } = {}) {
  if (!item) return null;
  const live = liveIds ? new Set([...liveIds].map(Number)) : null;
  const soldOut = soldOutIds ? new Set([...soldOutIds].map(Number)) : new Set();
  const id = Number(item.listingId);
  if (!live) return item.status;
  if (item.status === 'posted') {
    if (live.has(id)) return 'both';
    if (soldOut.has(id)) return 'take-down';
    return 'check';
  }
  if (item.status === 'sold' && live.has(id)) return 'withdraw';
  return item.status;
}

const REWRITE_RULES = `You rewrite a second-hand listing for Facebook Marketplace in New Zealand.
Write a friendly, plain listing. Use only facts that are in the listing you are given. Keep the condition as given.
Do not invent condition, authenticity or delivery claims. Do not include a home address, phone number or email.
Use emoji only if the original has them. Keep the title under 100 characters.
Reply with JSON only: {"title": "...", "description": "..."}`;

// OpenAI rewrite of the title and description for Marketplace. Errors follow src/match.js.
async function rewrite({ title, description, condition }) {
  const store = require('./store');
  const key = store.openaiKey();
  if (!key) throw new Error('Add your OpenAI API key in Settings → AI photos first.');
  const user = `Title: ${title || ''}\nCondition: ${condition || ''}\n\nDescription:\n${description || ''}`;
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: REWRITE_MODEL,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: REWRITE_RULES },
        { role: 'user', content: user },
      ],
    }),
  });
  const j = await res.json().catch(() => ({}));
  if (res.status === 401) throw new Error('OpenAI rejected the API key. Check it in Settings → AI photos.');
  if (!res.ok) throw new Error(j.error?.message || `OpenAI ${res.status}`);
  let out = {};
  try {
    out = JSON.parse(j.choices?.[0]?.message?.content || '{}');
  } catch {
    throw new Error("The AI's answer couldn't be read. Try again.");
  }
  if (typeof out.title !== 'string' || typeof out.description !== 'string' || !out.title.trim()) throw new Error("OpenAI didn't return a title and description. Try again.");
  return { title: out.title.trim().slice(0, MP_TITLE_MAX), description: out.description.trim() };
}

module.exports = { MP_TITLE_MAX, cleanBody, draft, musePrompt, statusOf, rewrite };
