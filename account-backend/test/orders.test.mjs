import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture, OWNER, PASSWORD, NOW, DAY } from "./fixture.mjs";
import { accountCode, addProof, findReference, sweepOrders } from "../orders.js";

function setup(extra = {}) {
  const f = fixture(), sent = [], mails = [];
  f.db.prepare("UPDATE bot_settings SET json=json_set(json,'$.enabled',json('true'),'$.bot_username','MrCharmBot') WHERE id=1").run(); // Mr. Charm switched on
  Object.assign(f.env, { SUBSCRIPTIONS: "on", OPEN_SIGNUP: "on", LINE_SECRET_KEY: randomBytes(32).toString("base64"), TELEGRAM_BOT_TOKEN: "fake",
    PROOF_EMAIL_TO: "owner@example.test", PROOF_EMAIL_FROM: "alerts@example.test", PROOF_MAIL_SEND: async (m) => { mails.push(m); }, ...extra });
  f.env.TELEGRAM_FETCH = async (url, opt) => {
    if (url.includes("/file/bot")) return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
    const method = url.split("/").pop(), body = JSON.parse(opt.body);
    sent.push({ method, body });
    const result = method === "getFile" ? { file_path: "photos/file_1.png", file_size: 4 } : { message_id: sent.length };
    return Response.json({ ok: true, result });
  };
  // The owner has a private chat with Mr. Charm and is linked to their account.
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES('555','Owner','owner','member',?,?,1)").run(NOW(), OWNER);
  return { ...f, sent, mails };
}
async function customer(f, name = "buyer") {
  const r = await f.request("/auth/signup", { method: "POST", body: { username: name, email: name + "@example.test", password: PASSWORD } });
  assert.equal(r.status, 201);
  return { token: r.body.token, id: r.body.user.id };
}
async function method(f, body = { name: "Skrill", kind: "wallet", details: "pay@example.test", instructions: "Put the reference in the note." }) {
  const r = await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body });
  assert.equal(r.status, 201);
  return r.body.id;
}

test("with the switch off there are no invoices", async () => {
  const f = fixture(); f.user("viewer");
  assert.equal((await f.request("/orders", { token: f.token("viewer") })).status, 404);
  assert.equal((await f.request("/orders", { method: "POST", token: f.token("viewer"), body: {} })).status, 404);
});

test("an invoice carries the customer's own code, repeats for the same choice, and alerts staff when paid", async () => {
  const f = setup(); const skrill = await method(f); const c = await customer(f);
  const start = await f.request("/orders", { token: c.token });
  assert.equal(start.status, 200);
  assert.equal(start.body.methods[0].name, "Skrill"); assert.ok(start.body.plans.every((p) => p.id !== "free"));
  assert.equal(start.body.account_code, await accountCode(c.id));
  const ent = (await f.request("/me/entitlements", { token: c.token })).body.entitlements;
  assert.deepEqual(ent.payment_methods, ["Skrill"]);

  const made = await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier3", method_id: skrill } });
  assert.equal(made.status, 201);
  const o = made.body.order;
  assert.match(o.reference, new RegExp("^CM-" + start.body.account_code + "-[A-Z0-9]{6}$"));
  assert.equal(o.amount_cents, 6500); assert.equal(o.months, 9); assert.equal(o.status, "open");
  assert.ok(o.expires_at - NOW() > 47 * 3600);
  const again = await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier3", method_id: skrill } });
  assert.equal(again.body.order.reference, o.reference, "same plan and method gives the same invoice");
  const other = await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: skrill } });
  assert.notEqual(other.body.order.reference, o.reference);
  assert.equal(other.body.order.reference.slice(0, 7), o.reference.slice(0, 7), "the account code is the same on every invoice");
  assert.equal(findReference("paid for cm " + o.reference.slice(3).replace("-", " ").toLowerCase()), o.reference);

  assert.equal((await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "free", method_id: skrill } })).status, 400);
  assert.equal((await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: "nope" } })).status, 400);
  assert.equal((await f.request("/orders/" + o.reference + "/paid", { method: "POST", token: c.token, body: { txn_id: "x" } })).status, 400);

  f.sent.length = 0;
  const paid = await f.request("/orders/" + o.reference + "/paid", { method: "POST", token: c.token, body: { txn_id: "7F3K-29QX" } });
  assert.equal(paid.status, 200); assert.equal(paid.body.order.status, "submitted");
  const alert = f.sent.find((s) => s.method === "sendMessage" && s.body.chat_id === "555");
  assert.ok(alert, "the owner is alerted on Telegram");
  assert.match(alert.body.text, /needs verifying/); assert.match(alert.body.text, /really arrived/); assert.match(alert.body.text, new RegExp(o.reference));
  assert.equal(alert.body.reply_markup.inline_keyboard[0][0].callback_data, "pay:ok:" + o.reference);
  assert.equal(f.mails.length, 1); assert.equal(f.mails[0].to, "owner@example.test"); assert.match(f.mails[0].raw, /7F3K-29QX/);

  // Someone else's invoice is invisible; an open invoice can be canceled, a submitted one cannot.
  const stranger = await customer(f, "stranger");
  assert.equal((await f.request("/orders/" + o.reference + "/paid", { method: "POST", token: stranger.token, body: { txn_id: "ABCD1234" } })).status, 404);
  assert.equal((await f.request("/orders/" + o.reference + "/cancel", { method: "POST", token: c.token })).status, 409);
  const canceled = await f.request("/orders/" + other.body.order.reference + "/cancel", { method: "POST", token: c.token });
  assert.equal(canceled.body.order.status, "canceled");
});

test("approval needs the funds confirmation, adds the plan's time once, and tells the customer", async () => {
  const f = setup(); const skrill = await method(f); const c = await customer(f);
  f.db.prepare("INSERT INTO bot_members(telegram_id,name,username,status,updated_at,account_id,dm_started) VALUES('777','Buyer','buyer','member',?,?,1)").run(NOW(), c.id);
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: skrill } })).body.order;
  await f.request("/orders/" + o.reference + "/paid", { method: "POST", token: c.token, body: { txn_id: "TXN-0001" } });

  const listed = await f.request("/admin/orders", { token: f.ownerToken });
  assert.equal(listed.status, 200); assert.equal(listed.body.orders[0].reference, o.reference); assert.equal(listed.body.orders[0].username, "buyer");
  assert.equal(listed.body.alerts.email, true);
  const details = await f.request("/admin/orders/" + o.reference, { token: f.ownerToken });
  assert.equal(details.status, 200); assert.ok(details.body.warnings.some((w) => w.code === "new_account"));

  const unconfirmed = await f.request("/admin/orders/" + o.reference + "/approve", { method: "POST", token: f.ownerToken, body: {} });
  assert.equal(unconfirmed.status, 400); assert.equal(unconfirmed.body.code, "confirm_funds");
  f.sent.length = 0;
  const approved = await f.request("/admin/orders/" + o.reference + "/approve", { method: "POST", token: f.ownerToken, body: { confirmed: true, note: "Seen in Skrill" } });
  assert.equal(approved.status, 200); assert.equal(approved.body.order.status, "approved");
  const ent = (await f.request("/me/entitlements", { token: c.token })).body.entitlements;
  assert.equal(ent.status, "active"); assert.equal(ent.plan.id, "tier1"); assert.ok(ent.features.includes("vod"));
  assert.ok(f.sent.some((s) => s.body.chat_id === "777" && /was confirmed/.test(s.body.text)), "the customer hears on Telegram");
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM sub_payments WHERE provider_ref=?").get(o.reference).n, 1);
  const twice = await f.request("/admin/orders/" + o.reference + "/approve", { method: "POST", token: f.ownerToken, body: { confirmed: true } });
  assert.equal(twice.status, 409);
  assert.equal(f.db.prepare("SELECT paid_until FROM sub_accounts WHERE user_id=?").get(c.id).paid_until, approved.body.paid_until, "time added once");
});

test("rejecting needs a reason; repeated transaction IDs are flagged; only permitted admins check payments", async () => {
  const f = setup(); const skrill = await method(f);
  const a = await customer(f, "alpha"), b = await customer(f, "bravo");
  const oa = (await f.request("/orders", { method: "POST", token: a.token, body: { plan_id: "tier1", method_id: skrill } })).body.order;
  const ob = (await f.request("/orders", { method: "POST", token: b.token, body: { plan_id: "tier1", method_id: skrill } })).body.order;
  await f.request("/orders/" + oa.reference + "/paid", { method: "POST", token: a.token, body: { txn_id: "SAME-1234" } });
  await f.request("/orders/" + ob.reference + "/paid", { method: "POST", token: b.token, body: { txn_id: "same 1234" } });
  const warn = await f.request("/admin/orders/" + ob.reference, { token: f.ownerToken });
  assert.ok(warn.body.warnings.some((w) => w.code === "duplicate_txn" && w.text.includes(oa.reference)));
  assert.equal((await f.request("/admin/orders", { token: f.ownerToken })).body.orders.every((o) => o.duplicate_txn), true);

  const plain = await f.staff("plainstaff");
  assert.equal((await f.request("/admin/orders", { token: plain.token })).status, 403);
  const checker = await f.staff("checker", { can_approve_payments: 1 });
  assert.equal((await f.request("/admin/orders", { token: checker.token })).status, 200);
  assert.equal((await f.request("/admin/payment-methods", { method: "POST", token: checker.token, body: { name: "Mine" } })).status, 403);
  assert.equal((await f.request("/admin/orders/" + ob.reference + "/reject", { method: "POST", token: checker.token, body: { reason: "" } })).status, 400);
  const rejected = await f.request("/admin/orders/" + ob.reference + "/reject", { method: "POST", token: checker.token, body: { reason: "No payment arrived." } });
  assert.equal(rejected.status, 200); assert.equal(rejected.body.order.status, "rejected");
  const mine = (await f.request("/orders", { token: b.token })).body.orders[0];
  assert.equal(mine.status, "rejected"); assert.equal(mine.decision_note, "No payment arrived.");
  assert.equal((await f.request("/me/entitlements", { token: b.token })).body.entitlements.status, "free");
});

test("screenshots attach by reference, are shown to admins through the service, then expire", async () => {
  const f = setup(); const skrill = await method(f); const c = await customer(f);
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier2", method_id: skrill } })).body.order;
  f.sent.length = 0;
  const added = await addProof(f.env, o.reference.toLowerCase(), { telegram_id: "999", file_id: "FILE-1", caption: "paid " + o.reference, txn_id: "TX-77" });
  assert.equal(added.order.status, "submitted"); assert.equal(added.order.txn_id, "TX-77");
  const photo = f.sent.find((s) => s.method === "sendPhoto");
  assert.equal(photo.body.photo, "FILE-1"); assert.equal(photo.body.chat_id, "555"); assert.match(photo.body.caption, /proof posted/);
  assert.equal((await addProof(f.env, "CM-AAAA-BBBBBB", { file_id: "x" })).error, "not_found");

  const details = (await f.request("/admin/orders/" + o.reference, { token: f.ownerToken })).body;
  assert.equal(details.proofs.length, 1); assert.equal(details.proofs[0].has_image, true);
  const image = await (await import("../worker.js")).default.fetch(new Request("https://test.example/admin/orders/" + o.reference + "/proofs/" + details.proofs[0].id + "/image",
    { headers: { Authorization: "Bearer " + f.ownerToken } }), f.env);
  assert.equal(image.status, 200); assert.equal(image.headers.get("Content-Type"), "image/png"); assert.equal(image.headers.get("Cache-Control"), "private, no-store");
  assert.equal((await f.request("/admin/orders/" + o.reference + "/proofs/" + details.proofs[0].id + "/image")).status, 401);

  await f.request("/admin/orders/" + o.reference + "/reject", { method: "POST", token: f.ownerToken, body: { reason: "Fake screenshot." } });
  f.db.prepare("UPDATE sub_orders SET decided_at=? WHERE reference=?").run(NOW() - 31 * DAY, o.reference);
  await sweepOrders(f.env);
  assert.equal(f.db.prepare("SELECT file_id FROM sub_order_proofs").get().file_id, null, "screenshots are forgotten 30 days after a decision");

  const late = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: skrill } })).body.order;
  f.db.prepare("UPDATE sub_orders SET expires_at=? WHERE reference=?").run(NOW() - 1, late.reference);
  assert.equal(await sweepOrders(f.env), 1);
  assert.equal((await addProof(f.env, late.reference, { file_id: "y" })).error, "closed");
});

test("payment methods are owner-managed and inactive ones cannot be used", async () => {
  const f = setup(); const id = await method(f);
  assert.equal((await f.request("/admin/payment-methods", { method: "POST", token: f.ownerToken, body: { name: "" } })).status, 400);
  assert.equal((await f.request("/admin/payment-methods/" + id, { method: "PUT", token: f.ownerToken, body: { active: false } })).status, 200);
  const c = await customer(f);
  assert.equal((await f.request("/orders", { token: c.token })).body.methods.length, 0);
  assert.equal((await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: id } })).status, 400);
  const list = await f.request("/admin/payment-methods", { token: f.ownerToken });
  assert.equal(list.body.methods[0].active, false);
});

test("each invoice has a private download link in five formats that turns into a receipt once paid", async () => {
  const f = setup(); const skrill = await method(f, { name: "Skrill", kind: "wallet", details: "pay@example.test", instructions: "Exact amount please." }); const c = await customer(f);
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier3", method_id: skrill } })).body.order;
  assert.match(o.download_path, new RegExp("^/invoice/" + o.reference + "/[0-9a-f]{32}$"));
  const get = (path) => (async () => { const { default: worker } = await import("../worker.js"); return worker.fetch(new Request("https://test.example" + path), f.env); })();

  const page = await get(o.download_path);
  assert.equal(page.status, 200); assert.match(page.headers.get("Content-Type"), /text\/html/);
  assert.equal(page.headers.get("Content-Disposition"), null, "the page opens in the browser");
  assert.match(page.headers.get("X-Robots-Tag"), /noindex/); assert.match(page.headers.get("Content-Security-Policy"), /default-src 'none'/);
  const html = await page.text();
  assert.match(html, /INVOICE/); assert.match(html, /UNPAID/); assert.match(html, /pay@example\.test/); assert.match(html, /Exact amount please\./);
  for (const ext of ["pdf", "png", "svg", "html", "txt"]) assert.ok(html.includes(o.download_path + "." + ext), ext);

  const pdf = await get(o.download_path + ".pdf");
  assert.equal(pdf.headers.get("Content-Type"), "application/pdf");
  assert.match(pdf.headers.get("Content-Disposition"), new RegExp(`attachment; filename="Charming-MediaLab-Invoice-${o.reference}\\.pdf"`));
  const pdfText = Buffer.from(await pdf.arrayBuffer()).toString("latin1");
  assert.ok(pdfText.startsWith("%PDF-1.4") && pdfText.trimEnd().endsWith("%%EOF")); assert.match(pdfText, /\(\$65\.00\) Tj/);
  const xref = Number(pdfText.match(/startxref\n(\d+)/)[1]); assert.equal(pdfText.slice(xref, xref + 4), "xref", "the PDF index points to the right place");

  const png = new Uint8Array(await (await get(o.download_path + ".png")).arrayBuffer());
  assert.deepEqual([...png.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const { inflateSync } = await import("node:zlib");
  const view = new DataView(png.buffer); const width = view.getUint32(16), height = view.getUint32(20);
  let at = 8, idat = []; while (at < png.length) { const len = view.getUint32(at), type = String.fromCharCode(...png.slice(at + 4, at + 8)); if (type === "IDAT") idat.push(png.slice(at + 8, at + 8 + len)); at += 12 + len; }
  assert.equal(inflateSync(Buffer.concat(idat)).length, (width + 1) * height, "the picture data is complete");

  const svg = await (await get(o.download_path + ".svg")).text(); assert.match(svg, /^<\?xml/); assert.match(svg, /<svg[^>]+viewBox/);
  const txt = await (await get(o.download_path + ".txt")).text(); assert.match(txt, /CHARMING MEDIALAB INVOICE/); assert.match(txt, new RegExp(o.reference));

  // A wrong key, someone else's reference or an unknown format finds nothing.
  assert.equal((await get(o.download_path.replace(/.$/, (ch) => ch === "0" ? "1" : "0"))).status, 404);
  assert.equal((await get(o.download_path + ".exe")).status, 404);

  await f.request("/orders/" + o.reference + "/paid", { method: "POST", token: c.token, body: { txn_id: "TX-5555" } });
  await f.request("/admin/orders/" + o.reference + "/approve", { method: "POST", token: f.ownerToken, body: { confirmed: true } });
  const receipt = await (await get(o.download_path + ".txt")).text();
  assert.match(receipt, /CHARMING MEDIALAB RECEIPT/); assert.match(receipt, /Status: PAID/); assert.match(receipt, /TX-5555/);
  assert.match((await get(o.download_path + ".pdf")).headers.get("Content-Disposition"), /Receipt/);

  f.db.prepare("UPDATE sub_orders SET created_at=?, decided_at=? WHERE reference=?").run(NOW() - 400 * DAY, NOW() - 200 * DAY, o.reference);
  assert.equal((await get(o.download_path)).status, 410, "old links stop working");
  // Later edits to the payment method do not change old invoices.
  await f.request("/admin/payment-methods/" + skrill, { method: "PUT", token: f.ownerToken, body: { details: "new@example.test" } });
  assert.equal(f.db.prepare("SELECT method_details FROM sub_orders WHERE reference=?").get(o.reference).method_details, "pay@example.test");
});

test("the pixel font covers every printable character and odd text never breaks a file", async () => {
  const docs = await import("../invoice-docs.js");
  for (let c = 32; c < 127; c++) { const g = docs.glyph(String.fromCharCode(c)); assert.ok(g.length === 7 || g.length === 9); assert.ok(g.every((row) => /^[.#]{5}$/.test(row)), String.fromCharCode(c)); }
  const model = docs.invoiceModel({ reference: "CM-AAAA-BBBBBB", plan_name: "Netflix & Chill “Café” 🎬", months: 12, amount_cents: 7000, currency: "USD", method_name: "Revolut <b>",
    method_details: "x".repeat(300), method_instructions: "(brackets) \\ back", status: "open", created_at: 1, expires_at: 2, txn_id: null }, { username: "<script>" });
  assert.equal(docs.ascii("Café “ok” 🎬"), "Cafe \"ok\" ??");
  assert.doesNotMatch(docs.renderHtml(model), /<script>|<b>/); assert.doesNotMatch(docs.renderSvg(model), /<script>|<b>/);
  const pdf = Buffer.from(docs.renderPdf(model)).toString("latin1"); assert.match(pdf, /\\\(brackets\\\) \\\\ back/);
  assert.ok((await docs.renderPng(model)).length > 1000);
});

test("Bitcoin, Paysend and Cash App are ready but off until their details are added; invoices carry direct contact links", async () => {
  const f = setup();
  const list = (await f.request("/admin/payment-methods", { token: f.ownerToken })).body.methods;
  assert.deepEqual(list.map((m) => m.name), ["Bitcoin (BTC)", "Paysend", "Cash App"]);
  assert.ok(list.every((m) => !m.active && m.instructions.length > 20));
  const btc = list[0].id;
  const off = await f.request("/admin/payment-methods/" + btc, { method: "PUT", token: f.ownerToken, body: { active: true } });
  assert.equal(off.status, 400); assert.match(off.body.error, /Add the details/);
  assert.equal((await f.request("/admin/payment-methods/" + btc, { method: "PUT", token: f.ownerToken, body: { details: "bc1qexampleaddress0000000000000000000000", active: true } })).status, 200);

  // The owner's saved Telegram username becomes the Telegram link; WhatsApp comes from App controls.
  f.db.prepare("INSERT INTO account_telegram_contacts(user_id,username,telegram_id,updated_at) VALUES(?,?,NULL,?)").run(OWNER, "CharmOwner", NOW());
  const rev = (await f.request("/admin/app-settings", { token: f.ownerToken })).body.settings.revision;
  await f.request("/admin/app-settings", { method: "PUT", token: f.ownerToken, body: { revision: rev, multiview_max: 4, provider_limits: { primary: 0, secondary: 0, tertiary: 0, quaternary: 0 },
    update: { version_code: 0, message: "", url: "" }, support: { whatsapp_url: "https://wa.me/message/EXAMPLE123" } } });
  const c = await customer(f);
  const start = (await f.request("/orders", { token: c.token })).body;
  assert.deepEqual(start.methods.map((m) => m.name), ["Bitcoin (BTC)"]);
  assert.deepEqual(start.contact, { whatsapp_url: "https://wa.me/message/EXAMPLE123", telegram_url: "https://t.me/CharmOwner" });
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: btc } })).body.order;
  const txt = await (await (await import("../worker.js")).default.fetch(new Request("https://t.example" + o.download_path + ".txt"), f.env)).text();
  assert.match(txt, /QUESTIONS\? MESSAGE US DIRECTLY/); assert.match(txt, /WhatsApp: wa\.me\/message\/EXAMPLE123/); assert.match(txt, /Telegram: t\.me\/CharmOwner/);
  assert.match(txt, /bc1qexampleaddress/); assert.match(txt, /Bitcoin on the Bitcoin network/);
});

test("with no WhatsApp link set, invoices use Charming Media's WhatsApp Business link", async () => {
  const f = setup(); const m = await method(f); const c = await customer(f);
  const start = (await f.request("/orders", { token: c.token })).body;
  assert.equal(start.contact.whatsapp_url, "https://wa.me/message/STCRVBTJ5BA6E1");
  const o = (await f.request("/orders", { method: "POST", token: c.token, body: { plan_id: "tier1", method_id: m } })).body.order;
  const txt = await (await (await import("../worker.js")).default.fetch(new Request("https://t.example" + o.download_path + ".txt"), f.env)).text();
  assert.match(txt, /WhatsApp: wa\.me\/message\/STCRVBTJ5BA6E1/);
});
