import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const text = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const orders = await import("../src/core/orders.ts");
const NOW = 1_800_000_000;
const ORDER = { reference: "CM-JK7Q-4F2XAB", plan_id: "tier3", plan_name: "Fourplay", months: 9, amount_cents: 5600, currency: "USD", method_id: "m1", method_name: "Skrill",
  status: "open", txn_id: null, created_at: NOW - 60, expires_at: NOW + 47 * 3600, submitted_at: null, decided_at: null, decision_note: "" };

test("invoices from the service are checked before the screen shows them", () => {
  assert.equal(orders.sanitizeOrder(ORDER).reference, "CM-JK7Q-4F2XAB");
  for (const bad of [null, "x", { ...ORDER, reference: "CM-1-2" }, { ...ORDER, status: "paid" }]) assert.equal(orders.sanitizeOrder(bad), null);
  const payload = orders.sanitizeOrdersPayload({
    orders: [ORDER, { nope: true }], methods: [{ id: "m1", name: "Skrill", kind: "wallet", details: "pay@x.test" }, { id: "" }],
    plans: [{ id: "free", name: "Breadcrumbs", months: 0, price_cents: 0 }, { id: "tier3", name: "Fourplay", tier: 3, months: 9, price_cents: 5600, currency: "USD" }],
    account_code: "JK7Q", bot_username: "CharmBot",
  });
  assert.equal(payload.orders.length, 1); assert.equal(payload.methods.length, 1);
  assert.deepEqual(payload.plans.map((p) => p.id), ["tier3"], "the free plan is never offered for payment");
  assert.equal(payload.accountCode, "JK7Q"); assert.equal(payload.botUsername, "CharmBot");
  assert.equal(orders.sanitizeOrdersPayload({ bot_username: "bad name!" }).botUsername, null);
  assert.deepEqual(orders.sanitizeOrdersPayload(undefined).orders, []);
});

test("the QR code opens Mr. Charm already set up for the invoice", () => {
  assert.equal(orders.telegramProofLink("CharmBot", ORDER.reference), "https://t.me/CharmBot?start=CM-JK7Q-4F2XAB");
  assert.equal(orders.telegramProofLink(null, ORDER.reference), null);
  assert.equal(orders.telegramProofLink("CharmBot", "nope"), null);
});

test("status words, time left and which invoices are still in play", () => {
  assert.equal(orders.orderStatusText(ORDER, NOW), "Waiting for your payment");
  assert.equal(orders.orderStatusText({ ...ORDER, expires_at: NOW - 1 }, NOW), "Expired");
  assert.match(orders.orderStatusText({ ...ORDER, status: "submitted" }, NOW), /admin to confirm/);
  assert.match(orders.orderStatusText({ ...ORDER, status: "approved" }, NOW), /plan is on/);
  assert.equal(orders.timeLeftText(NOW + 47 * 3600, NOW), "47 hours left");
  assert.equal(orders.timeLeftText(NOW + 30 * 60, NOW), "30 minutes left");
  assert.equal(orders.timeLeftText(NOW - 5, NOW), "Expired");
  const list = [ORDER, { ...ORDER, reference: "CM-JK7Q-AAAAAA", status: "submitted" }, { ...ORDER, reference: "CM-JK7Q-BBBBBB", status: "approved" }, { ...ORDER, reference: "CM-JK7Q-CCCCCC", expires_at: NOW - 1 }];
  assert.deepEqual(orders.liveOrders(list, NOW).map((o) => o.reference), ["CM-JK7Q-4F2XAB", "CM-JK7Q-AAAAAA"]);
});

test("the Pay for a plan screen is wired to the Upgrade page and the account service", async () => {
  const pay = await text("app/pay.tsx"), upgrade = await text("app/upgrade.tsx"), auth = await text("src/auth/AuthContext.tsx"), api = await text("src/auth/accountApi.ts");
  assert.match(upgrade, /router\.push\("\/pay"\)/); assert.match(upgrade, /pathname: "\/pay", params: \{ plan: plan\.id \}/);
  for (const route of ['"/orders"', "/paid`", "/cancel`"]) assert.ok(api.includes(route), route);
  assert.match(auth, /payments: \(action: PaymentAction\) => Promise<PaymentResult>/);
  assert.match(auth, /await loadEntitlements\(token\); await refreshContent\(token\);/, "an approved payment turns the plan and channels on");
  assert.match(pay, /LocalQrCode value=\{proofLink\}/); assert.match(pay, /useTvBackHandler\(back\)/); assert.match(pay, /setInterval\(\(\) => \{ void load\(\); \}, 60_000\)/);
  assert.match(pay, /PurpleTvShell active="\/settings"/); assert.match(pay, /focused && styles\.focused/);
});

test("the invoice copy link is built only from a valid private path, for each format", () => {
  const path = "/invoice/CM-JK7Q-4F2XAB/" + "a1".repeat(16);
  const order = orders.sanitizeOrder({ ...ORDER, download_path: path });
  assert.equal(order.download_path, path);
  assert.equal(orders.invoiceDownloadUrl("https://api.example/", order), "https://api.example" + path);
  assert.equal(orders.invoiceDownloadUrl("https://api.example", order, "pdf"), "https://api.example" + path + ".pdf");
  assert.equal(orders.invoiceDownloadUrl("http://api.example", order), null, "never over plain http");
  assert.deepEqual(orders.INVOICE_FORMATS.map((f) => f.ext), ["pdf", "png", "svg", "html", "txt"]);
  for (const bad of ["https://evil.example/x", "/invoice/CM-JK7Q-4F2XAB/short", "/invoice/../../x"]) assert.equal(orders.sanitizeOrder({ ...ORDER, download_path: bad }).download_path, null);
});

test("invoices carry direct WhatsApp and Telegram links, and only real WhatsApp/Telegram addresses are used", async () => {
  const p = orders.sanitizeOrdersPayload({ contact: { whatsapp_url: "https://wa.me/message/ABC123", telegram_url: "https://t.me/CharmOwner" } });
  assert.deepEqual(p.contact, { whatsapp_url: "https://wa.me/message/ABC123", telegram_url: "https://t.me/CharmOwner" });
  const bad = orders.sanitizeOrdersPayload({ contact: { whatsapp_url: "https://evil.example/wa", telegram_url: "http://t.me/x" } });
  assert.deepEqual(bad.contact, { whatsapp_url: "", telegram_url: "" });
  const pay = await text("app/pay.tsx");
  assert.match(pay, /Message us directly/); assert.match(pay, /Message us on WhatsApp/); assert.match(pay, /Message us on Telegram/);
  assert.match(pay, /cash-outline/); assert.match(pay, /logo-bitcoin/);
});

test("Settings can link Mr. Charm (QR on TV, a tap on phones) and the Pay screen points to /pay", async () => {
  const settings = await text("app/(tabs)/settings.tsx"), auth = await text("src/auth/AuthContext.tsx"), api = await text("src/auth/accountApi.ts"), pay = await text("app/pay.tsx");
  assert.match(api, /"\/me\/telegram-link"/);
  assert.match(auth, /telegramLink: \(create: boolean\)/); assert.match(auth, /start=link_\[A-Z0-9\]\{12\}/, "only a real Mr. Charm link is accepted");
  assert.match(settings, /Link Mr\. Charm/); assert.match(settings, /<LocalQrCode value=\{tgLink\.url\}/); assert.match(settings, /Mr\. Charm \(Telegram\)/);
  assert.match(pay, /send \/pay to Mr\. Charm/);
});
