# Paid plans (free tier, trial, paid tiers)

Everything is **off by default**. With the `SUBSCRIPTIONS` setting off, the account
service and the app behave exactly like 2.7.1.

## What is built
- **Plans** (`sub_plans`): Tier 0 *Breadcrumbs* (free) through Tier 5, plus a hidden
  *legacy* plan. Names, prices, length, devices, profiles and features are editable.
- **Free tier**: own playlists, TV Guide and player; 1 device, 1 profile; Video OnDemand
  locked. Free accounts get **only your free-tier line(s)**: a reseller line that you made
  with just the channel packages you chose. They never receive the paid sources. With
  several free lines, free accounts are spread evenly (each keeps the same line). With no
  free line on, free accounts stay signed in and see "Free channels are unavailable".
- **7-day trial**: once per account and once per device (`TRIAL_DAYS`, `TRIAL_PLAN`).
- **Gift codes**: made by the owner, stored only as hashes, time stacks.
- **Customer lines**: each paying customer can get their own reseller line (Xtream or
  M3U + guide). Logins are encrypted with `LINE_SECRET_KEY`. Without a line, paid
  customers use the shared supplied sources (turn that off with `SHARED_SOURCES=off`).
- **Manual reseller adapter**: when a line must be made, extended or disabled, a task
  appears in `/admin/subscription-tasks`. A reseller-API adapter can replace it later.
- **Payments**: `completePayment()` records any provider's payment once and adds the
  plan's time. `/checkout` answers "not set up yet" until a provider is connected.
- **Expiry**: ended trials and plans return to the free tier (accounts are kept). A
  scheduled job sweeps every minute.
- **Existing customers**: at switch-on every customer account starts on the free plan, except
  accounts set to **Unlimited**: they keep full access with no end date, for good. Admin accounts
  also keep everything (until their own end date). Setting a customer to Unlimited in Users →
  Manage later (owner) gives the same permanent full access.

## App (needs the new app version)
- Settings → Account → **Plans & Upgrade**: current plan, free trial, all plans, gift
  codes, payment section.
- Video OnDemand, Multiview and extra profiles lock with a "See plans" screen.
- Free accounts can be made without an invitation code (when `OPEN_SIGNUP=on`).
- A plan without channels keeps the viewer signed in (older apps would sign them out),
  so **release the new app before switching plans on**.

## Switching on (owner)
1. Release the app version that includes this work, and let people update.
2. Apply the database changes **before** deploying this account Worker code:
   `wrangler d1 migrations apply charmiptv-accounts --remote`
   (or run `0009_subscriptions.sql`, then `0010_orders.sql`).
   0010 adds the `can_approve_payments` admin permission column; the new code
   writes it whenever an admin is added or edited, so without 0010 those fail.
3. Set secrets/vars on the account Worker:
   - `LINE_SECRET_KEY` — 32 random bytes, base64 (needed for customer lines).
   - `SUBSCRIPTIONS=on`; optional `OPEN_SIGNUP=on`, `TRIAL_DAYS=7`, `TRIAL_PLAN=tier1`,
     `SIGNUP_PER_IP_DAY=3`, `SHARED_SOURCES=off`, `PAYMENT_METHODS=Card,Crypto`.
   - Pay with a reference (all optional): `ORDER_HOURS=48` (how long an unpaid invoice stays open),
     `ADMIN_PANEL_URL` (link in alerts), `PAYMENT_ALERT_CHAT_ID` (a private Telegram group for
     alerts, besides each approver's private chat), and for email `PROOF_EMAIL_TO` +
     `PROOF_EMAIL_FROM` + a `send_email` binding named `PROOF_MAILER` (Cloudflare Email Routing:
     needs a domain on Cloudflare, and the To address must be a verified destination).
4. Deploy the account Worker, then the admin panel Worker.
5. In the admin panel: Payment proofs → Ways to pay → add each way customers pay.
   Give trusted admins "Check payment proofs" in their permissions. For alerts, each of you
   needs a Telegram ID saved in Admins → Telegram (or a linked Mr. Charm member record), and
   must have pressed Start once in a private chat with Mr. Charm (Telegram blocks bots from
   messaging people who never did).

## Admin panel: Plans & Lines (owner only)
Your admin panel has a new **Plans & Lines** area:
- **Overview** — which settings are on, counts of free / trial / paid / members, open tasks.
- **Lines** — add a free-tier line or a customer line, edit (re-enter details), switch on/off,
  move to or from the free tier, give to an account, delete (once off).
- **To-do** — lines to make, extend or switch off in the reseller panel; "Add their line".
- **Subscriptions** — everyone's plan; add time (cash, Cash App, …), end a plan, details.
- **Plans** — names, prices, length, devices, profiles, what each includes.
- **Gift codes** — make codes (shown once, with Copy all), see which were used, disable.

## Owner routes (owner login only)
| Route | Use |
|---|---|
| `GET/PUT /admin/subscription-plans[/:id]` | See and edit plans |
| `GET /admin/subscriptions?status=` | Everyone's plan (free, trial, active, legacy, expiring7) |
| `GET /admin/subscriptions/:userId` | One account: plan, lines, payments, history |
| `POST /admin/subscriptions/:userId/grant` | Add time `{plan_id, months, note, amount_cents?, provider?}` |
| `POST /admin/subscriptions/:userId/end` | End a plan now (back to free) |
| `POST/GET /admin/subscription-codes` | Make gift codes `{plan_id, months?, count, note}` (shown once) |
| `POST /admin/subscription-codes/:hash/disable` | Disable an unused code |
| `POST/GET /admin/subscription-lines` | Add a line `{user_id?, kind, server_url, username, password}` or `{kind:"m3u", playlist_url, epg_url}` |
| `POST /admin/subscription-lines/:id/assign` / `disable` | Give a spare line to someone / switch one off |
| `POST /admin/subscription-lines` with `free_tier: true` | Add a free-tier line |
| `POST /admin/subscription-lines/:id/free` `{free}`, `/enable`, `/update`, `DELETE …/:id` | Free tier on/off, switch on, replace details, delete |
| `GET /admin/subscription-summary`, `GET /admin/subscription-users?q=` | Overview, find an account |
| `GET /admin/subscription-tasks` and `POST …/:id/done` | Line work for the reseller panel |

## Pay with a reference (manual payments)
1. App → Settings → Plans & Upgrade → **Pay for a plan**: choose a plan and a way to pay. The
   invoice reference is `CM-<account code>-<invoice code>`: the account code is the same on all of
   that customer's invoices; the invoice code is new each time. Invoices stay open `ORDER_HOURS`.
2. The customer pays outside the app with the reference in the payment note, then types the
   transaction ID in the app, and/or sends a screenshot to Mr. Charm (the invoice's QR code opens
   Mr. Charm set up for that invoice; or put the reference in the photo caption).
3. The owner and admins with "Check payment proofs" get a Telegram alert (with the screenshot and
   Approve / Reject buttons); the owner also gets an email if set up. Every alert says to check the
   money arrived in the account: screenshots and transaction IDs can be faked.
4. Approve (panel: tick "I saw the money arrive"; Mr. Charm: "Yes, money received") adds the
   plan's time once and tells the customer. Reject needs a reason, which the customer sees.
5. The panel flags a transaction ID used on another invoice, no proof, an account under a day old,
   and earlier rejected payments. Screenshots are never stored by us: only Telegram's file id,
   fetched through the account service for logged-in approvers, and forgotten 30 days after a decision.

6. Every invoice has a private download link (`/invoice/<reference>/<random key>`): a page with the
   invoice and a button for each format (PDF, PNG, SVG, web page, plain text). On a TV the app shows a QR
   code to that page; on a phone it opens the chosen format. After approval the same link gives a
   RECEIPT. The link needs no login (the 128-bit key is the permission), is never indexed, and stops
   working 180 days after the invoice was made or decided. The payment details on it are the ones
   shown when the invoice was made, so later edits to a payment method never change old invoices.

Mr. Charm commands for approvers (private chat): `/orders`, `/approve REF`, `/reject REF reason`,
`/grant USERNAME PLAN [MONTHS]`. Customers: `/plans`, `/myinvoices`.

| Route | Who | Use |
|---|---|---|
| `GET /orders` | customer | Their invoices, ways to pay, plans, account code, Mr. Charm name |
| `POST /orders` | customer | New invoice `{plan_id, method_id}` (same choice → same open invoice) |
| `POST /orders/:ref/paid` / `cancel` | customer | Send the transaction ID / cancel an unpaid invoice |
| `GET /admin/orders?status=&q=`, `GET /admin/orders/:ref` | approvers | List, details, warnings |
| `GET /admin/orders/:ref/proofs/:id/image` | approvers | A screenshot (through the service) |
| `POST /admin/orders/:ref/approve` `{confirmed:true}` / `reject` `{reason}` | approvers | Decide |
| `GET/POST /admin/payment-methods`, `PUT …/:id` | owner edits | Ways to pay |
| `GET /invoice/:ref/:key[.pdf|.png|.svg|.html|.txt]` | link holder | Invoice / receipt copy |

## Still to do
- Automatic payment providers (Skrill, Revolut Business, card, crypto) that approve by themselves.
- A reseller-API adapter once the reseller is chosen.

## Launch day (paid version)
1. Release the new app (2.8) and note its Android version code.
2. Apply migrations 0009 and 0010, then deploy the account Worker and the admin panel.
3. Admin panel → App controls: set the update notice to the new version code, message and
   download page, and tick **Required**. Apps older than that version now get no channels
   and keep showing the update notice; nobody is signed out, and channels come back as soon
   as they update. Add the WhatsApp (and Telegram) support link here too.
   Choose **Soft** (old apps keep running with no channels; their Video OnDemand still works, because it
   does not come from the account service) or **Strict** (old customer apps are signed out at their next
   account check, within about 5 minutes and even mid-show, and cannot sign in until they update; the
   sign-in screen shows the update message). Admins and the admin panel are never blocked.
4. Set plans, prices, ways to pay and the free-tier line in the panel.
5. Set `SUBSCRIPTIONS=on`. (Right after: Plans & Lines → Recent accounts lists everyone created in the last 60 days, with the end date they had before; tick the ones to keep and give them a tier for some months, until a date, or until their old end date. Spreadsheet download included.) Every customer account (existing ones too) starts on the free
   plan; admin accounts keep full access. New customers still join with an invitation from
   Mr. Charm (`OPEN_SIGNUP` stays off), start free, and have no account end date: with paid
   plans on, time running out drops an account to free instead of deleting it.

## Reminders and messages, both ways
- Plan ending: 7 days, 2 days and the last day before. 7-day free trials: day 3 (4 days left) and the last
  day, the last one listing what to do next (choose a plan, or move to the free plan).
  Mr. Charm sends each once per end date, and the app shows the same reminder once when it
  opens, with a Renew button. Customers who left Telegram still get the in-app one.
- Payment confirmed / not confirmed / reversed: Mr. Charm message and an in-app popup.
- Owner panel: Plans & Lines → Subscriptions → "Ending within 7 days" with **Remind now**
  (at most once an hour per customer) and when each was last reminded (Telegram + app, or app only).

## Who sees money
Only the owner sees amounts (Payment proofs, Money page, invoice copies, Mr. Charm alerts).
Admins with "Check payment proofs" see the customer, tier, length, method, transaction ID,
screenshots and status, and approve only once the owner confirmed the money arrived.
Screenshots themselves may show an amount.

## Undo and adjust (panel)
Reopen a rejected payment · Reverse an approved payment (owner; takes the time back) ·
Change a customer's plan or exact end date · End plan · Add time · Remind now.
Customers can switch the payment method on an unpaid invoice (same reference).

## Fire TV checklist (after the APK is built)
- Settings → Plans & Upgrade → Pay for a plan opens; the remote reaches every plan card.
- Pick a plan and a way to pay; the invoice shows the reference, amount and both QR codes.
- Type a transaction ID with the on-screen keyboard; "I have paid" works and the status changes.
- Change payment method and Cancel invoice work; Back returns step by step.
- Scan the download QR with a phone: the page opens and each format downloads.
- With a test plan ending within 7 days, the reminder popup appears once on Home.
- With App controls → Required set above the installed version, channels disappear and the
  update notice has no "Later" button; after updating, channels come back.

## Also changed with paid plans on
- Mr. Charm's My Account shows the plan and its end date instead of the account end date.
- Users page (every admin): a Plan column and plan line in Manage (tier, status, end date; no amounts).
- Payment alerts reach the owner and admins through their Telegram contact saved in the panel too.
- The app reloads its channel list as soon as an account's supplied channels change.
- Admin invite budgets: free-plan accounts do not count toward an admin's open-account limit
  (with plans on, accounts never get an end date, so they would otherwise count forever).
- Family & Friend invites come with plans (see below); the older 6-month referral system is off.
- Paying during a trial or an active plan adds the new time after the current end.
- Buying a different tier while a plan is running moves the whole remaining time to the new
  tier (an upgrade is generous, a downgrade costs the customer). Use Change plan or end date
  to correct a case by hand.
- Deleting an account removes its screenshots, reminders and Telegram proof links; its
  invoices and payments stay for bookkeeping.

## Before building the paid APK
- Raise the app version (for example 2.8.0, version code 2800) and use that code in App controls
  → Update notice → Required.
- The release build also checks the VOD catalog (needs the TMDB key in GitHub) and the upgrade
  identity; both run only in GitHub Actions.

## Family & Friend invites (paid plans)
- Buying a 12-month plan (Netflix & Chill) gives 1 FREE invite; a 2-year plan (We're Dating Now) gives 2.
  Lower tiers give none. Set per plan in the panel plan editor (invites per purchase, months per invite).
- A friend on a FREE invite uses one of the inviter's devices (Netflix & Chill 4 → 3 while the friend's
  invited plan lasts). The friend watches on 1 device.
- EXTRA invites can be bought, a set number per billing cycle (Netflix & Chill 1, We're Dating Now 2; panel
  plan editor → "Extra invites to buy per cycle"). Packages (Plans & Lines → Plans → Extra Family & Friend
  invite packages): Netflix & Chill $15 = 6 months, $40 = 12 months; We're Dating Now $15 = 6, $40 = 12,
  $65 = 18 months. Bought with a normal invoice (kind "invite"); approving it gives an invite, not plan time.
  Bought invites use none of the buyer's devices. The billing cycle starts at the purchase that gave the
  free invites (renewing starts a new one); waiting invoices for invites count toward the limit.
- EVERY invited plan (free or bought) lasts only while the inviter keeps an active plan at the same tier
  or higher. If the inviter's plan ends, or moves to a lower tier, the friends go to the free plan (at once,
  and the minute job checks again). Unused invites above the inviter's new tier stop working.
- A friend can buy a plan of their own at any time: from then on it is theirs, no longer tied to the
  inviter (the invited time is not carried over), and a free invite's device goes back to the inviter.
- A reversed payment for an extra invite takes it back; a friend already using it goes to the free plan.
- Each invite gives a friend 7 months (12-month plan) or 12 months (2-year plan) of the same tier the invite
  was earned from. Then the friend is on the free plan unless they buy one. A friend's time never earns
  invites (it is not a purchase); if the friend later buys a 12-month or 2-year plan, they earn invites.
- Only real purchases earn invites (approved invoice, provider payment, gift code of the full plan
  length), not time the owner gives by hand. A reversed payment takes back its unused invites.
- Used invites come back only with the next 12-month or 2-year purchase. Unused invites end with the
  plan time that earned them. A code nobody uses within 7 days returns to the customer.
- Friends register with the FRIEND-XXXXX-XXXXX code in the app's Invitation code field. Their account
  counts under the same admin as the customer who invited them.

## IMPORTANT: the live account server is a different codebase
The live charmiptv-account-api Worker is built from `production/account-worker.mjs` (plus hybrid.mjs,
client.mjs, feed-status.mjs), which is not in this repository. It has features this branch's
`account-backend` does not: login security challenges (/auth/challenges, /auth/registration-policy,
/me/security), announcements, AI approvals, /me/password, community and group tools, server status,
website sends and more. Backups: CharmingMediaLabNEWLOOK/Cloudflare-Backup (newest 2026-11-29).
**Do not deploy this branch's account-backend as it is** — it would remove those features. The paid-plans
code (subscriptions, orders, invoices, reminders, referrals, bot payments) must first be moved into the
live code, from a fresh download of the live Worker. The live /auth/registration-policy must also
accept FRIEND- codes (no Telegram approval) once that is done.

## Ways to pay and contact links
- Bitcoin (BTC), Paysend and Cash App come ready in Payment proofs → Ways to pay, with customer
  instructions, switched off. Add what customers pay to (Bitcoin address, Paysend recipient details,
  $Cashtag), then tick "Customers can choose this". A way to pay cannot be switched on without details.
- Every invoice (app screen and the PDF/PNG/... copies) shows "Message us directly" with WhatsApp and
  Telegram. WhatsApp comes from App controls → WhatsApp link (default: Charming Media's WhatsApp Business link https://wa.me/message/STCRVBTJ5BA6E1); Telegram comes from App controls or, if
  empty, the owner's Telegram username saved under Admins → Telegram.

## Required updates from 2.8 on (new app)
The 2.8 app handles a required update itself: while a channel, multiview or a VOD title is playing
nothing interrupts; the moment playback ends (back in VOD menus, the Guide, Home, Search or anywhere)
the update card appears with no Later button, Back cannot close it, and it comes back every time
playback ends, until the new version is installed. This does not apply to 2.7.1 and older apps already
installed (they cannot be changed remotely): for those, choose Soft or Strict in App controls.

## Prices (starting point; edit any time in Plans & Lines → Plans)
| Tier | Name | Length | Price | Family & Friend invites |
|---|---|---|---|---|
| 0 | Breadcrumbs (free) | — | Free: limited Live TV, VOD locked | — |
| 1 | Just Friends | 1 month | $10 · 1 device · 2 profiles | — |
| 2 | We're Talking Now | 3 months | $24 · 2 devices · 4 profiles | — |
| 3 | Fourplay | 9 months | $65 · 2 devices · 4 profiles | — |
| 4 | Netflix & Chill | 12 months | $75 · 4 devices · 6 profiles · priority support | 1 free per cycle (7 months); buy 1 more per cycle ($15 = 6 mo, $40 = 12 mo) |
| 5 | We're Dating Now | 24 months | $115 · 6 devices · 8 profiles · priority support · early access | 2 free per cycle (12 months each); buy up to 2 more ($15 = 6, $40 = 12, $65 = 18 mo) |

## Free tier line
Plans & Lines → Lines → Add a free-tier line → M3U, playlist
`https://dearbulut.github.io/iptv/playlists/country/us.m3u`. The guide address can be left empty: it is
read from the playlist (`https://dearbulut.github.io/iptv/epg/us.xml.gz`). Edit or replace the line any time.

## Growth tools
- **Plans:** Plans & Lines → Plans → Edit changes any plan (name, length, price, devices, profiles, what it
  includes, invites). **Add a plan** makes a new package, hidden and off until you finish it. Changes show at
  once in the app, Mr. Charm and new invoices; existing invoices keep their price.
- **Gift codes** = plan time (no payment step). **Discount codes** = money off an invoice.
- **Discounts tab:** a shared code you name (SPRING20) with an optional total limit, or **one-time codes**
  generated for you (each works once, shown once with Copy all). Every code works once per account; the
  limit counts unpaid and being-checked invoices too; approval checks again so a code is never paid twice.
  Customers enter codes on Pay for a plan, or /discount CODE in Mr. Charm.
- **Messages tab:** send through Mr. Charm to Free, Trial, Paid, Ending within 7 days, Paid before but now
  free, Unlimited, or Everyone linked. Optional button (See plans, Renew, My plan). Sent a few at a time,
  at most 3 messages an hour, can be stopped; customers can send /stopoffers.
- **Owner daily summary** in Mr. Charm every morning (DAILY_SUMMARY_HOUR_UTC, default 13:00 UTC), /summary any time.
- **Invoice nudge:** one Mr. Charm message and one in-app popup in an unpaid invoice's last 6 hours.
- **App:** plan badge on Home, Your receipts on Pay for a plan, and while a payment is being checked the app
  looks every 2 minutes so the result pops up quickly. (True phone push notifications need a Firebase
  account; Mr. Charm's Telegram messages already arrive instantly.)
- **Users page:** a Mr. Charm column (Linked / Not linked).

## Reminder messages (Plans & Lines → Messages)
Add your own words to paid-plan reminders and to free-trial reminders, and pick a discount code to offer
in them. The app popup and the Mr. Charm reminder show your message and "Special offer: code X takes Y% off
(tiers) until (date)", with a "Renew with Y% off" / "Choose a plan with Y% off" button that fills the code in.
Which tiers it works on comes from the code itself (Discounts tab → Plans it works on).

## Encryption of personal data (PII_KEY)
Emails, transaction IDs, customer notes, screenshot captions and rejection/reversal reasons are stored
encrypted (AES-256-GCM). The service decrypts them only when answering someone allowed to see them, so
the panel, Mr. Charm, emails, invoices and the app show normal text; money stays owner-only as before.
Sign-in by email, duplicate checks and searching a full email or transaction ID use keyed fingerprints.
Searching part of an email no longer matches once encrypted: search the username or the full email.

**Switching it on:** make a key the same way as LINE_SECRET_KEY:
`[Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 }) -as [byte[]])`
and add it in Cloudflare (Workers & Pages → charmiptv-account-api → Settings → Variables and Secrets →
Add → Secret) named `PII_KEY`. Save it in your password manager too. **If PII_KEY is lost, encrypted
emails and notes can never be read again.** Never change it once data is encrypted. Existing data is
converted automatically, about 100 records a minute. Telegram IDs and @usernames stay readable (they are
public on Telegram and are the address Mr. Charm sends to).
