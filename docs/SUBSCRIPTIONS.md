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
- **Existing customers**: accounts from before the switch become *legacy* members with
  every feature until their own account expiry.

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
   Give trusted admins "Check payment proofs" in their permissions, and have each of them
   link Telegram to their admin account so Mr. Charm can alert them.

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
