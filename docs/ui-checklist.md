# What the redesign had to keep

Written from the code of the version before the redesign (`53e9f71`). Every line was checked in the new version, run with made-up listings and no network.

## Checked by script
- [x] All 76 `api.*` calls are still there, each with the same arguments in the source
- [x] No function was removed from `app.js`, and no element id was dropped
- [x] The same clicks in the old and new versions sent the same 39 commands, in the same order: list, edit price, edit listing, withdraw, edit photos, post to Marketplace, relist, archive, feedback, buyer email, label, courier, answer, defaults and settings
- [x] Every button and field has a name for screen readers; text meets WCAG AA contrast; nothing overflows at 980, 1280 or 1920 wide
- [x] No raw browser dropdown, checkbox, date, time or colour picker, `alert` or `confirm` is shown

## App frame
- [x] Ten pages, badges on Questions and Marketplace, connected-accounts line, AI photos tab
- [x] Dialogs: Esc and clicking outside close them, never while something is sending; focus stays inside and goes back after
- [x] Any listing photo opens the full-size viewer: zoom, drag to pan, arrows, Esc
- [x] Pages refresh by themselves, and not while you type
- [x] New: quick menu (⌘K or Ctrl+K) to jump to any page or setting

## New listing
- [x] Section picker, List as account, Import listing (button, or paste a link or number in the SKU box)
- [x] SKU box with brand badge, Trace lookup and product list, name, size with EU hint, brand, brand name, condition
- [x] Photos: add, drop files, paste a URL, drag to reorder, remove, main and AI tags, count, Make AI photo
- [x] Buy Now or auction, price, quantity, start, reserve, duration, suggested price and Use button
- [x] Lowest exact match (size and Afterpay filters), latest sold, compared listings
- [x] Extras: promotion, subtitle, custom closing time, each with its fee
- [x] Title and description with counters and over-limit warning, Reset to template
- [x] Category search, category details
- [x] Payment, offers, shipping for this listing only, reset and edit defaults
- [x] Costs, payout per payment type with breakdown, success fee, low-balance warning
- [x] Clear, Check listing, List on Trade Me, confirm with summary and fees, upload progress, listed message, list when the AI photo is ready

## Live
- [x] Account, category, search, refresh, five totals
- [x] Per listing: photo, title, number, SKU, account, App or Trade Me source, Facebook tag, price, quantity and how many are left, lowest match with age, offers or highest bid, views, watching, time left, progress of changes
- [x] Tick one or all; Lowest match, AI hero photos, Edit price
- [x] ⋯: Edit listing, Sell similar, Edit photos, AI hero photo, Open on Trade Me, Post to Marketplace, Withdraw
- [x] Edit price: % or $, quick amounts, rounding, match lowest, type your own, change shown per row

## Relist, Sold, Marketplace, Questions
- [x] Relist: account, category, days, Unsold / Withdrawn / Archived, search, tick, relist, archive, unarchive, result per row
- [x] Sold: account, category, days, search, Sales list or Trade Me page, totals, buyer, status, Sold out tag, date, quantity, payment type, fees with breakdown, payout, tracking, Book courier
- [x] Sold ⋯: Book courier, Print label, Leave feedback, Send email, Sell similar, Relist; tracking history with label printing
- [x] Marketplace: items with status and actions, Facebook page inside the app, fields to copy, photo folder, Muse steps, rewrite and undo
- [x] Questions: account, category, Unanswered or All, newer-platform listings on Trade Me's page, reply, Ctrl+Enter, Mark answered

## Analytics, History, Defaults, Settings
- [x] Analytics: account, category, period, eight figures, payout chart, time to sell, price drops, activity, by account, by category, sales, slowest live listings, saved-sales warning
- [x] History: eleven filters, search, days, action tags, Open
- [x] Defaults: account, sections (add, rename, delete), General, Templates (preview, fill from my listings), Shipping, Payment, AI photo, cost line, shipping placeholder warning
- [x] Settings: every card under Trade Me, AI, Integrations and General

## Moved
- Live and Sold: account, source, quantity and payment type sit under the title, price and total instead of in their own columns
- New listing: product, photos, price, then text and category on the left; costs, payment and shipping on the right; fees and payout also in the bottom bar
- Refresh, Import listing and Book a courier are at the top right of their page
