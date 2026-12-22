# Facebook Marketplace in Tagline: build plan

## Goal

Put a live Trade Me listing on Facebook Marketplace quickly, know what is on both sites, and never
leave an item up on one after it sold on the other.

There are two ways to post, both from the same prepared listing:

1. **With Muse** (Meta's AI agent, in New Zealand since 10 Dec 2026). Tagline copies a ready-made
   instruction, saves the photos to a folder and opens Muse. The seller pastes and attaches.
   Muse's own Facebook and Messenger connectors do the posting and the buyer chats.
2. **By hand.** Facebook's "create item" page inside Tagline (or the real browser), with copy buttons
   for each field and the photo folder one click away. The seller presses Publish.

### Why Muse is a handoff, not an API call

- Meta says the Facebook, Instagram, Threads and Messenger connectors are only available to Muse.
  We found no documented way for another app to call them.
- Muse connectors run the other way: Muse calls *your* service, at a public https address. Tagline is
  a desktop app with no server, so that would be a separate, later project.
- Meta's paid model API (Muse Spark) gives you the model only, not Messenger or Marketplace.

### Out of scope

- The negotiation helper, floor prices, and reading or replying to Messenger from Tagline.
- Any script or automation inside Facebook's pages. **Never** call `executeJavaScript`, `insertCSS`,
  `sendInputEvent` or a preload on the Facebook webview, and never read its cookies or content.
- A Muse connector or hosted server.
- Changing the version number, releasing, or adding npm dependencies.

## Ground rules

- Match the existing style: plain JS, no framework, single quotes, 2 spaces, `esc()` on everything put
  into HTML, short "why" comments, plain-English UI text with no em dashes.
- **Never run the app against the real data folder.** `src/main.js:6` hard-codes it to the installed
  app's folder, which holds live accounts and can email buyers. First change: make that line
  `app.setPath('userData', process.env.TAGLINE_DATA_DIR || path.join(app.getPath('appData'), 'trademe-lister'));`
  and always set `TAGLINE_DATA_DIR` to a scratch folder when running it.
- Never withdraw, list, edit or post anything on real accounts while testing.

## 1. Storage: `src/store.js`

Add to `DEFAULTS`:

```js
// Facebook Marketplace. items: Trade Me listing id -> what was posted there (written only by
// marketplaceSet/marketplaceRemove/marketplaceMove). footer: added under every description.
marketplace: { footer: '', items: {} },
```

Item shape: `{ listingId, accountId, env, title, price, picture, status, preparedAt, postedAt, soldAt, removedAt, salePrice }`

- `status` is `'prepared' | 'posted' | 'sold' | 'removed'`. `sold` means sold on Facebook.
- `marketplaceSet(listingId, patch)` merges, keeping only the fields above. Validate `status`.
- `marketplaceRemove(listingId)` deletes the entry.
- `marketplaceMove(oldId, newId)` re-keys an entry after a Trade Me relist, updating `listingId`.
- `updateSettings`: like `relistArchive`, the window must not overwrite items. Set
  `next.marketplace = { footer: <patch value as a string, max 1000 chars, else stored>, items: s.marketplace.items }`.
- `deepMerge` cannot delete keys, so the functions above use `save({ ...load(), marketplace: ... })`.
- `restore()`: remap each backup item's `accountId` through `idMap`, drop items whose account is not
  here, and let items already on this computer win. The footer comes from the backup.
- Export the new functions.

## 2. Pure logic: new `src/marketplace.js`

No Electron imports at the top level, so it can be tested with plain Node.

- `cleanBody(text)`: Trade Me description to Marketplace text. Drop lines that are only about Trade Me
  mechanics (match Afterpay, Ping, "Buy Now", "Trade Me", "TradeMe", "watchlist", "feedback").
  Collapse 3 or more newlines to 2. Never drop any other line.
- `draft({ title, body, price, isNew, footer })` returns `{ title, price, condition, description }`.
  Title: strip `[...]` groups that mention Afterpay or Ping, collapse spaces, 100 characters at most.
  Condition: `New` or `Used - Good`. Price is a whole number, rounded. The footer goes after a blank line.
- `musePrompt({ title, price, condition, description, photoCount })`: the text to paste into Muse. It must say:
  - List this item on Facebook Marketplace from my account using your Facebook connector, not a browser.
  - The exact title, price in NZ$, condition and description, and that the attached photos go in order.
  - Show me the finished listing and wait for my OK before publishing.
  - Do not change the facts or add claims.
  - When buyers message, show me each reply before sending it. Do not agree to a lower price, share my
    address or phone number, or arrange a pickup or payment without asking me first.
- `statusOf(item, { liveIds, soldOutIds })` returns one of:
  - `'take-down'`: item is `posted` and its id is in `soldOutIds`. Sold on Trade Me, still on Facebook.
  - `'check'`: item is `posted`, not live and not sold out. Ended or withdrawn on Trade Me. Newer-platform
    listings also land here, because the API does not return them, so the wording must not claim it sold.
  - `'withdraw'`: item is `sold` (on Facebook) and still in `liveIds`.
  - `'both'`: item is `posted` and live.
  - otherwise the item's own status.
  - If `liveIds` is null (the lookup failed), never return `take-down`, `check` or `withdraw`.
- `rewrite({ title, description, condition })`: an OpenAI rewrite, following the fetch and error
  handling in `src/match.js`, using the model constant `gpt-5-mini` as `src/main.js` does for templates.
  JSON reply `{ title, description }`. The system prompt: a friendly, plain Facebook Marketplace listing
  for New Zealand, only facts given, no emoji unless the original has them, no invented condition or
  authenticity claims, no home address, phone or email. Require `store` inside the function.

Add `test/marketplace.test.js` using `node:test`, and `"test": "node --test"` to `package.json` scripts.
Cover `cleanBody`, `draft`, `musePrompt` (contains the ask-first lines) and every `statusOf` branch.

## 3. Main process: `src/main.js` and `src/preload.js`

Webview gate (`will-attach-webview`). Keep the Trade Me rule exactly as it is and add one exact pair:

```js
const tmPage = /^https:\/\/([a-z0-9-]+\.)*trademe\.co\.nz\//i.test(params.src) && String(params.partition).startsWith('persist:tm-');
const fbPage = /^https:\/\/www\.facebook\.com\//i.test(params.src) && params.partition === 'persist:facebook';
if (!tmPage && !fbPage) e.preventDefault();
```

- The Facebook partition must never be usable with a Trade Me page, or the other way round.
- In `src/renderer/index.html` add `https://*.facebook.com` to `frame-src`.
- For `persist:facebook`, deny every permission request (`setPermissionRequestHandler`) and set the user
  agent with the `Electron/x` part removed, the same way `gmailPopup` does.
- Existing `web-contents-created` handling already sends new windows to the real browser. Leave it.

Handlers (use the existing `handle` wrapper and `account()`):

| Channel | Does |
| --- | --- |
| `mp:prepare` `{ accountId, listingId }` | Reads the listing the way `listing:import` does (share the code, do not copy it). Returns the `draft()` result, `photos` (urls) and `hasKey` (an OpenAI key is saved). Uses Buy Now, else the start price. |
| `mp:photos` `{ listingId, photos }` | Downloads the photos with `sku.fetchImage` to `userData/marketplace-photos/<numeric id>/` as `1.jpg`, `2.jpg` and so on, max 10, clearing that folder first. Only accept https urls and coerce the id with `+id`. If the image is not a JPEG use the matching extension. Returns `{ dir, count }`. |
| `mp:openPhotos` `(listingId)` | Opens that folder. Build the path from the numeric id, never from a path sent by the window. |
| `mp:rewrite` | `marketplace.rewrite`. |
| `mp:prompt` | `marketplace.musePrompt`. |
| `mp:set` `{ listingId, patch }`, `mp:remove` `(listingId)` | The store functions. On a change to `posted`, `sold` or `removed`, add a history entry (below). |
| `mp:list` `(accountIds)` | Every stored item for those accounts, with `state` from `statusOf`. Call `liveFor` and `soldList` once per account that has items. A failed account gives `liveIds: null` for its own items only, and is returned in `errors`. |

- `relist:run`: after a success call `store.marketplaceMove(id, r.ListingId)`.
- History: actions `mp-posted`, `mp-sold`, `mp-removed`, via `logAction`.
- Add matching methods to `preload.js`.

## 4. Window: `src/renderer/app.js`, `index.html`, `styles.css`

**Nav.** A `marketplace` button named **Marketplace**, after Sold, with a badge like Questions' showing how
many items need action (`take-down`, `withdraw` and `check`). Hide it at 0. Wire the view into `go`,
`LOADED`, `LOADERS` and `RENDERS`, and add it to the "start tab" choices in Settings. Do not add it to
`POLLED`: reload it when it opens if stale, and through `dataChanged('marketplace')` when sales arrive,
after a withdrawal and after a relist. When a sale arrives refresh the badge even if the page was never opened.

**Live tab.** Add **Post to Marketplace** to the row's ⋯ menu, above Withdraw. Show a small `Facebook` tag by
the title of listings whose Marketplace status is `posted` (from `S.marketplace.items`).

**Prepare dialog** (`postToMarketplace(item)`): loads `mp:prepare`, then shows:

- The photo strip, and editable Title (100 max), Price, Condition (New, Used - Like New, Used - Good,
  Used - Fair) and Description, each with a Copy button.
- **✨ Rewrite** when there is an OpenAI key. It replaces title and description, with Undo.
- **Sell with Muse** (primary): saves the photos, copies the prompt, opens the photo folder and
  `https://muse.ai/`, and marks the item `prepared`. The dialog then shows the steps: paste, attach the
  photos from the folder, approve the listing in Muse. One line of hint: "Keep Muse set to ask before it
  sends anything. Connect Messenger in Muse's Settings if you want it to help with buyers."
- **Post it myself**: saves the photos, marks the item `prepared`, and goes to the Marketplace page's Facebook view with this item open.
- **I've posted it**: marks it `posted`.
- Use `navigator.clipboard.writeText`, or whatever the app already uses to copy.

**Marketplace page.** A segmented control with two views, **Items** and **Facebook**:

- *Items*: a table reusing the `sold-table` styles, with picture, title, price, state and one main action. Items that need action come first.
  - `prepared`: "Not posted yet". Actions: Continue, I've posted it, Remove.
  - `both`: "On both sites". Actions: Sold on Facebook, Taken down.
  - `take-down`: "Sold on Trade Me. Take it down on Facebook" (red). Actions: Open Facebook, Taken down.
  - `check`: "No longer live on Trade Me". Actions: Open Facebook, Taken down.
  - `withdraw`: "Sold on Facebook. Still on Trade Me" (red). Action: Withdraw from Trade Me.
  - `sold` and `removed`: muted, below the others.
  - Empty state: explain to use ⋯ on a Live listing.
- *Sold on Facebook* asks for the sale price, marks the item `sold`, then opens the existing
  `withdrawListing` dialog with "Sold elsewhere" already chosen and the price filled in. The seller still
  has to press Withdraw. Extend `withdrawListing(item, { sold, price } = {})`. Do not write a second one.
  If the listing's quantity is above 1, say so in the dialog, because withdrawing ends all of them.
- *Facebook*: the webview on `https://www.facebook.com/marketplace/create/item`, partition
  `persist:facebook`, with buttons Your listings (`https://www.facebook.com/marketplace/you/selling`),
  Reload and Open in browser. When an item is being posted, a panel beside it has the copy buttons, Open
  photo folder and I've posted it. Hint: "Log in once. If Facebook won't let you log in here, use Open in browser."
  Re-rendering the page must not reload the webview while the seller is filling in the form.

**Settings.** A "Facebook Marketplace" card in the Integrations tab with the footer text (pickup area,
payment, for example) and the two ways to post explained in a sentence each. Add it to `SET_CARDS`.

**History.** Labels for the three new actions and a "Marketplace" filter.

## 5. Docs

Add a short "Facebook Marketplace (optional)" section to `README.md`, after Buyer emails: what it does, both
ways to post, that Tagline never posts or reads messages on Facebook itself, and where photos are saved. Credit
[marketplace-skill](https://github.com/maverickmaltin/marketplace-skill) (MIT) as the inspiration. Do not copy its text or code.

## Done when

- `npm test` passes, and `node --check` passes on every changed JS file.
- The app starts with an empty `TAGLINE_DATA_DIR`, and with a made-up `settings.json` there holding a
  fake account and one Marketplace item in each stored status. No console errors. A network failure
  from the fake account shows a message, not a blank page or a false "Sold on Trade Me".
- The Facebook view loads Facebook's own login or create page. Do not log in.
- A webview with any other host, or with a Facebook url on a `persist:tm-` partition, is still blocked.
- Existing Live, Sold and Questions pages still render.
- Work is committed on the branch, not pushed, with no version bump. The report says what could not be
  checked without a real account.
