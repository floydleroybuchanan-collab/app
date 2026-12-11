# Mr. Charm v2 — commands for paid plans

Everything about an account or money works **only in a private chat** with Mr. Charm.
If someone types one of these commands in the group, Mr. Charm answers only that person
(a private-to-them message) with a button to open a private chat, and does nothing in the group.

## Linking an app account
Customers made through a Mr. Charm invitation are linked automatically. Everyone else links in
the app: **Settings → Account → Link Mr. Charm** (a QR code on TV, a tap on phones). The link
works once, for 15 minutes. An account is linked to one Telegram user at a time.

## Anyone (private chat)
| Command | What it does |
|---|---|
| /help | The help menu (also has My plan & paying, Family & Friend invites, Message the owner) |
| /plans | Plans and prices (and which ones earn Family & Friend invites) |
| /contact | Buttons to message the owner on WhatsApp and Telegram |
| /link | How to link the app account |

## Linked customers (private chat)
| Command | What it does |
|---|---|
| /plan (or /myplan) | Plan, end date, days left, devices, what's included; Renew/upgrade and My invoices buttons |
| /pay | Pick a plan → pick a way to pay → the invoice (reference, amount, pay-to details, instructions, download link, WhatsApp/Telegram buttons) |
| /renew | Same, starting with the current plan |
| /myinvoices | Last invoices and their status; Show / Receipt buttons |
| /cancelinvoice REF | Cancel an unpaid invoice |
| /redeem CODE | Use a gift code |
| /friends | Family & Friend invites: available, months each, use-by date, friends using one |
| /friendcode | Make a FRIEND- code for one friend |
| /discount CODE (or /pay CODE) | Use a discount code on the next invoice |
| /stopoffers, /startoffers | Stop or restart offers and announcements (plan reminders still come) |
| a photo (screenshot) | Payment proof (reference in the caption, or after "I've paid") |
| `CM-XXXX-XXXXXX TXN123` | The transaction ID as text |

Buttons on invoices: I've paid (send proof), Pay another way, Cancel, Download invoice, WhatsApp, Telegram.
Renewal reminders (7 days, 2 days, last day) have **Renew now** and **My plan** buttons. An unpaid invoice gets one reminder in its last 6 hours.
A confirmed payment has **Download receipt** and **My plan**; a rejected one has **Pay again** and **Message us**.

## Admins who check payments (private chat; owner too)
| Command | What it does |
|---|---|
| /orders | Payments waiting to be checked, with Approve / Reject buttons |
| /approve REF | Asks "has the owner confirmed the money arrived?" first, then turns the plan on |
| /reject REF reason | Rejects; the customer sees the reason |
| /reopen REF | Puts a rejected payment back to "needs checking" |
| /lookup USER | Account, plan, end date, devices, Mr. Charm link, recent invoices (amounts: owner only) |
| /expiring | Plans ending in the next 7 days (owner gets Remind buttons) |
| /stats | Paid, trial, unlimited, free; payments waiting; unpaid invoices; ending this week |
| /history USER | The last 20 things that happened on an account (amounts: owner only) |
| /grant USER PLAN [MONTHS] | Adds plan time (no payment recorded, earns no invites) |
| /adminhelp | This list for your role |

## Owner only (private chat)
| Command | What it does |
|---|---|
| /reverse REF reason | Undo an approved payment (chargeback/refund/mistake); its time and unused invites are taken back |
| /setplan USER PLAN YYYY-MM-DD | Put an account on a plan until a date |
| /endplan USER | Back to the free plan now |
| /unlimited USER | Unlimited full access, no end date |
| /remind USER | Send a renewal reminder now (once an hour at most) |
| /money | Money this month and last month, by way of paying |
| /methods | Ways to pay and whether they are on / have details |
| /giftcode PLAN [MONTHS] [COUNT] | Make up to 10 gift codes (more in the panel); shown once |
| /summary | The daily summary now (it also arrives every morning, at DAILY_SUMMARY_HOUR_UTC, default 13:00 UTC) |

Only the owner ever sees money amounts (in Telegram and in the panel).

## Command menus in Telegram
Admin panel → Plans & Lines → Overview → **Update Mr. Charm's command menu** puts the customer
commands in everyone's private-chat menu, the admin (and owner) commands in each admin's own chat,
and only /help in the group. Press it again after adding an admin.

## Before it is live
This is on the `feature/subscriptions` branch. The live account server (and its Mr. Charm) is
different code (see SUBSCRIPTIONS.md): all of this has to be moved into it before launch.
