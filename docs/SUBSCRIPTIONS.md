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
2. Apply the database change: `wrangler d1 migrations apply charmiptv-accounts --remote`
   (or run `account-backend/migrations/0009_subscriptions.sql`).
3. Set secrets/vars on the account Worker:
   - `LINE_SECRET_KEY` — 32 random bytes, base64 (needed for customer lines).
   - `SUBSCRIPTIONS=on`; optional `OPEN_SIGNUP=on`, `TRIAL_DAYS=7`, `TRIAL_PLAN=tier1`,
     `SIGNUP_PER_IP_DAY=3`, `SHARED_SOURCES=off`, `PAYMENT_METHODS=Card,Crypto`.
4. Deploy the account Worker.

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

## Still to do
- Payment providers (card, crypto, others) and the phone checkout QR code.
- A reseller-API adapter once the reseller is chosen.
