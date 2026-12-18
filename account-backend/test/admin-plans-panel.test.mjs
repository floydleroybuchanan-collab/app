// Runs the real admin panel scripts (panel.js + plans.js) against a tiny fake
// page and fake account-service answers, opening every Plans & Lines tab and
// dialog. Catches broken references and rendering errors without a browser.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

class Node {
  constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.hidden = false; this.value = ""; this.checked = false; this.dataset = {}; this._text = ""; this.parentElement = null; this.style = {}; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join(""); }
  get className() { return this._class || ""; } set className(v) { this._class = v; }
  get classList() { const self = this; return { add: (c) => { self._class = ((self._class || "") + " " + c).trim(); }, toggle: (c, on) => { const set = new Set((self._class || "").split(" ").filter(Boolean)); if (on) set.add(c); else set.delete(c); self._class = [...set].join(" "); }, remove() {} }; }
  append(...nodes) { for (const n of nodes) { if (n && typeof n === "object") n.parentElement = this; this.children.push(n); } }
  replaceChildren(...nodes) { this.children = []; this._text = ""; this.append(...nodes); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((c) => c !== this); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  setAttribute(k, v) { this.attributes[k] = v; }
  querySelector() { return null; } querySelectorAll() { return []; }
  closest() { return null; } focus() {} showModal() { this.open = true; } close() { this.open = false; (this.listeners.close || []).forEach((f) => f()); }
  all() { return [this, ...this.children.flatMap((c) => (typeof c === "object" ? c.all() : []))]; }
}

function harness(responses) {
  const ids = {};
  const byId = (id) => (ids[id] ||= new Node("div"));
  const document = {
    getElementById: byId, createElement: (t) => new Node(t), createTextNode: (t) => t,
    querySelector: (q) => (q.includes('meta[name="api"]') ? { content: "https://api.test" } : null),
    querySelectorAll: () => [],
  };
  const calls = [];
  const fetch = async (url, options = {}) => {
    const path = url.replace("https://api.test", "").split("?")[0];
    calls.push([options.method || "GET", path]);
    const answer = typeof responses[path] === "function" ? responses[path](options) : responses[path] || { success: true };
    return { ok: true, status: 200, json: async () => answer, blob: async () => ({ type: "image/png" }) };
  };
  const storage = { getItem: () => "tok", setItem() {}, removeItem() {} };
  const context = vm.createContext({ Node, document, fetch, sessionStorage: storage, localStorage: storage, navigator: {}, console, confirm: () => true,
    setTimeout, clearTimeout, URLSearchParams, location: { hash: "" }, URL: { createObjectURL: () => "blob:proof", revokeObjectURL() {} }, Intl, Date, Math, Number, String, Object, JSON, Promise, encodeURIComponent });
  for (const file of ["panel.client.js", "plans.client.js", "payments.client.js"]) vm.runInContext(readFileSync(new URL(`../../admin-panel/${file}`, import.meta.url), "utf8"), context, { filename: file });
  return { context, byId, calls };
}

const PLANS = [
  { id: "free", name: "Breadcrumbs", tier: 0, months: 0, price_cents: 0, currency: "USD", connections: 1, profiles: 1, features: ["free_channels"], public: true, active: true },
  { id: "tier1", name: "Just Friends", tier: 1, months: 3, price_cents: 2100, currency: "USD", connections: 1, profiles: 2, features: ["supplied_channels", "vod"], public: true, active: true },
  { id: "legacy", name: "Member", tier: 99, months: 0, price_cents: 0, currency: "USD", connections: 5, profiles: 5, features: ["vod"], public: false, active: true },
];
const RESPONSES = {
  "/admin/subscription-summary": { success: true, settings: { subscriptions: false, open_signup: false, line_key: true, trial_days: 7, trial_plan: "tier1", shared_sources: true, payment_methods: [] },
    accounts: { free: 3, legacy: 10, not_checked_in: 2 }, lines: [{ role: "free", status: "active", count: 1, connections: 10 }], open_tasks: 1, unused_codes: 4, expiring7: 0 },
  "/admin/subscription-lines": { success: true, lines: [
    { id: "l1", role: "free", hint: "free.example · fre•••", kind: "xtream", status: "active", connections: 10, label: "Free A", expires_at: null, username: null },
    { id: "l2", role: "customer", hint: "m3u.example", kind: "m3u", status: "disabled", connections: 1, label: null, expires_at: 1900000000, username: "jake" }] },
  "/admin/subscription-tasks": { success: true, tasks: [{ id: "t1", user_id: "u1", username: "jake", action: "create", plan_id: "tier1", until_at: 1900000000, note: "Free trial", created_at: 1800000000 }] },
  "/admin/subscriptions": { success: true, subscriptions: [{ id: "u1", username: "jake", email: "j@x.test", status: "trial", plan_id: "tier1", plan_name: "Just Friends", paid_until: 1900000000, max_sessions: 1, active_lines: 0, on_telegram: false, last_reminder: { sent_at: 1800000000, delivered: false } }] },
  "/admin/subscription-plans": { success: true, plans: PLANS, features: [] },
  "/admin/subscription-invite-packages": { success: true, packages: [{ id: "t4-6m", plan_id: "tier4", plan_name: "Netflix & Chill", months: 6, price_cents: 1500, currency: "USD", active: true }] },
  "/admin/subscription-codes": { success: true, codes: [{ code_hash: "a".repeat(64), hint: "ABCD", plan_id: "tier1", months: 3, status: "unused", note: "x", created_at: 1800000000 }] },
  "/admin/subscription-money": { success: true, since: 1790000000, rows: [{ month: "2026-12", method: "Skrill", currency: "USD", status: "paid", count: 2, cents: 7700 }, { month: "2026-12", method: "Revolut", currency: "USD", status: "refunded", count: 1, cents: 2100 }] },
  "/admin/subscriptions/u1/remind": { success: true, delivered: false },
  "/admin/subscription-reminders": { success: true, plan_note: "Renew this week!", trial_note: "", discount_code: "SPRING20", offered: { code: "SPRING20", percent: 20, plans: [], ends_at: 1900000000 }, codes: [{ code: "SPRING20", percent: 20, ends_at: 1900000000 }] },
  "/admin/subscription-discounts": { success: true, discounts: [{ code: "SPRING20", percent: 20, plan_ids: [], ends_at: 1900000000, uses: 2, max_uses: 50, active: true }] },
  "/admin/subscription-broadcasts": { success: true, segments: { free: "Free plan", paid: "Paid plans" }, buttons: { none: "No button", plans: "See plans" }, counts: { free: 12, paid: 3 }, opted_out: 1,
    broadcasts: [{ id: "00000000-0000-4000-8000-000000000001", segment: "free", text: "Spring offer", button: "plans", created_at: 1800000000, total: 12, sent: 5, failed: 1, status: "sending" }] },
  "/admin/subscription-payments": { success: true, page: 1, pages: 2, total: 33, page_size: 30, payments: [{ date: 1800000000, customer: "jake", email: "j@x.test", plan: "Just Friends", paid_with: "Skrill", reference: "CM-JK7Q-4F2XAB", amount_cents: 2100, currency: "USD", status: "paid" }] },
  "/admin/subscription-recent": { success: true, days: 60, accounts: [{ id: "u1", username: "jake", email: "j@x.test", created_at: 1800000000, created_by: "owner", old_end: 1900000000, account_status: "active", on_telegram: true, plan: { status: "free", name: "Breadcrumbs", paid_until: null } }] },
  "/admin/subscription-bulk": { success: true, results: [{ id: "u1", username: "jake", ok: true, paid_until: 1900000000 }] },
  "/admin/subscriptions/u1": { success: true, account: { status: "trial" }, entitlements: { plan: { name: "Just Friends" } }, lines: [], payments: [], events: [{ action: "trial_started", created_at: 1800000000 }] },
};

test("every Plans & Lines tab renders and its buttons open working dialogs", async () => {
  const h = harness(RESPONSES);
  const { context, byId } = h;
  for (const tab of ["overview", "lines", "tasks", "subscriptions", "plans", "codes", "discounts", "messages", "recent", "money"]) {
    vm.runInContext(`plansTab=${JSON.stringify(tab)}`, context);
    await vm.runInContext("loadPlans()", context);
    const text = byId("content").textContent;
    assert.ok(text.includes("Plans & Lines"), tab);
    // Click every button on the page (except tab switches, re-render, deletes and plan endings); each must work.
    const buttons = byId("content").all().filter((n) => n.tagName === "button" && !["Overview", "Lines", "To-do", "Subscriptions", "Plans", "Gift codes", "Discounts", "Messages", "Recent accounts", "Money", "Refresh", "Show", "Give a tier to the ticked accounts", "Next page", "Previous page"].includes(n._text));
    for (const b of buttons) {
      byId("dialog").open = false;
      for (const fn of b.listeners.click || []) await fn();
      await new Promise((r) => setTimeout(r, 0));
      for (const id of ["notice", "dialogError"])
        assert.equal(byId(id).className.includes("error"), false, `${tab}: ${b._text} → ${byId(id)._text}`);
    }
  }
  const text = (tab) => { vm.runInContext(`plansTab=${JSON.stringify(tab)}`, context); return vm.runInContext("loadPlans()", context).then(() => byId("content").textContent); };
  assert.match(await text("overview"), /Paid plans are OFF/);
  assert.match(await text("lines"), /All free accounts/);
  assert.match(await text("codes"), /••••-ABCD/);
  const moneyPage = await text("money");
  assert.match(moneyPage, /By month/); assert.match(moneyPage, /33 payments · page 1 of 2/); assert.match(moneyPage, /PDF of this page/); assert.match(moneyPage, /PDF of every paid account/); assert.match(moneyPage, /Skrill/); assert.match(moneyPage, /refunded/);
  assert.match(await text("subscriptions"), /App only/);
  assert.match(await text("discounts"), /SPRING20/); assert.match(await text("messages"), /Free plan \(12\)/); assert.match(await text("messages"), /Reminder messages \(automatic\)/); assert.match(await text("messages"), /SPRING20 · 20% off/); assert.match(await text("messages"), /5 sent · 1 not reachable · of 12 \(sending\)/);
  assert.match(await text("plans"), /Add a plan/);
  const recent = await text("recent");
  assert.match(recent, /jake/); assert.match(recent, /by owner/); assert.match(recent, /1 accounts · 0 ticked/);
});

test("saving a free-tier line sends the right request", async () => {
  let sent = null;
  const h = harness({ ...RESPONSES, "/admin/subscription-lines": (o) => { if (o.method === "POST") sent = JSON.parse(o.body); return RESPONSES["/admin/subscription-lines"]; } });
  vm.runInContext("view='plans';plansTab='lines'", h.context);
  await vm.runInContext("addLineDialog({ free: true })", h.context);
  const dialog = h.byId("dialogBody").all();
  const input = (name) => dialog.find((n) => n.name === name);
  input("server_url").value = "http://free.example:8080"; input("username").value = "freeone"; input("password").value = "pw"; input("connections").value = "10";
  const formNode = dialog.find((n) => n.tagName === "form");
  for (const fn of formNode.listeners.submit) await fn({ preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(sent.free_tier, true); assert.equal(sent.kind, "xtream"); assert.equal(sent.username, "freeone"); assert.equal(sent.connections, 10);
});

const ORDER = { reference: "CM-JK7Q-4F2XAB", plan_id: "tier1", plan_name: "Just Friends", months: 3, amount_cents: 2100, currency: "USD", method_id: "m1", method_name: "Skrill",
  status: "submitted", txn_id: "7F3K29QX", download_path: "/invoice/CM-JK7Q-4F2XAB/" + "ab".repeat(16), created_at: 1800000000, expires_at: 1800172800, submitted_at: 1800001000, decided_at: null, decision_note: "", customer_note: "" };
const PAYMENTS = {
  "/admin/orders": { success: true, counts: { submitted: 1 }, alerts: { telegram: true, email: false },
    orders: [{ ...ORDER, username: "jake", user_id: "u1", proofs: 2, proof_ids: [4, 5], duplicate_txn: true }] },
  "/admin/orders/CM-JK7Q-4F2XAB": { success: true, order: { ...ORDER, decided_by: null }, user: { id: "u1", username: "jake", email: "j@x.test", created_at: 1800000000 },
    warnings: [{ code: "duplicate_txn", text: "This transaction ID was also used on CM-AAAA-BBBBBB (approved)." }], history: [],
    proofs: [{ id: 4, source: "telegram", caption: "", created_at: 1800001000, has_image: true, deleted: false }, { id: 5, source: "telegram", caption: "txn 7F3K29QX", created_at: 1800001000, has_image: false, deleted: false }] },
  "/admin/payment-methods": { success: true, kinds: ["manual", "crypto", "card", "bank", "wallet"], methods: [{ id: "m1", name: "Skrill", kind: "wallet", details: "pay@x.test", instructions: "", active: true, sort: 0 }] },
};

test("Payment proofs: every tab renders, thumbnails load, and approving sends the money confirmation", async () => {
  let approved = null;
  const h = harness({ ...PAYMENTS, "/admin/me": { success: true, admin: { id: "o", username: "owner", is_owner: true, permissions: {} } }, "/admin/creators": { success: true, creators: [] }, "/admin/orders/CM-JK7Q-4F2XAB/approve": (o) => { approved = JSON.parse(o.body); return { success: true }; } });
  const { context, byId } = h;
  // Let the panel finish its own start-up sign-in first, then open Payment proofs.
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
  vm.runInContext("admin={id:'o',username:'owner',is_owner:true,permissions:{}};view='payments'", context);
  for (const tab of ["submitted", "open", "approved", "rejected", "expired", "all", "methods"]) {
    vm.runInContext(`payTab=${JSON.stringify(tab)}`, context);
    await vm.runInContext("loadPayments()", context);
    await new Promise((r) => setTimeout(r, 0));
    const text = byId("content").textContent;
    assert.ok(text.includes("Payment proofs"), tab);
    const buttons = byId("content").all().filter((n) => n.tagName === "button" && !["Needs checking", "Waiting for payment", "Approved", "Rejected", "Expired", "All", "Ways to pay", "Search"].includes(n._text));
    for (const b of buttons) {
      byId("dialog").open = false;
      for (const fn of b.listeners.click || []) await fn();
      await new Promise((r) => setTimeout(r, 0));
      for (const id of ["notice", "dialogError"]) assert.equal(byId(id).className.includes("error"), false, `${tab}: ${b._text || b.title} → ${byId(id)._text}`);
    }
  }
  vm.runInContext("payTab='submitted'", context);
  await vm.runInContext("loadPayments()", context);
  await new Promise((r) => setTimeout(r, 0));
  const thumbs = byId("content").all().filter((n) => n.className === "proof-thumb");
  assert.equal(thumbs.length, 2); assert.equal(thumbs[0].children[0].src, "blob:proof");
  assert.ok(h.calls.some(([m, p]) => p === "/admin/orders/CM-JK7Q-4F2XAB/proofs/4/image"));

  await vm.runInContext("orderDetails('CM-JK7Q-4F2XAB')", context);
  const dialog = byId("dialogBody");
  assert.match(dialog.textContent, /Warning: This transaction ID was also used/);
  const copies = dialog.all().filter((n) => n.tagName === "a").map((n) => n.href);
  assert.ok(copies.includes("https://api.test/invoice/CM-JK7Q-4F2XAB/" + "ab".repeat(16) + ".pdf"));
  assert.equal(copies.length, 6);
  assert.match(dialog.textContent, /saw \$21\.00 arrive|saw US\$21\.00 arrive|saw 21/);
  const forms = dialog.all().filter((n) => n.tagName === "form");
  const confirm = forms[0].all().find((n) => n.name === "confirmed");
  assert.equal(confirm.required, true);
  confirm.checked = true;
  forms[0].elements = { confirmed: confirm, note: forms[0].all().find((n) => n.name === "note") };
  for (const fn of forms[0].listeners.submit) await fn({ preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(approved, { confirmed: true, note: "" });
});

test("Recent accounts: tick, give a tier until the old end date, and it sends the right request", async () => {
  let sent = null;
  const h = harness({ ...RESPONSES, "/admin/subscription-recent": { success: true, days: 60, accounts: [{ id: "u1", username: "jake", email: "j@x.test", created_at: 1800000000, created_by: "owner", old_end: 1900000000, account_status: "active", on_telegram: true, plan: { status: "free", name: "Breadcrumbs", paid_until: null } }] },
    "/admin/subscription-bulk": (o) => { sent = JSON.parse(o.body); return { success: true, results: [{ id: "u1", ok: true, paid_until: 1900000000 }] }; } });
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
  vm.runInContext("view = 'plans'; plansTab = 'recent'", h.context);
  await vm.runInContext("loadPlans()", h.context);
  const content = h.byId("content").all();
  const click = async (label) => { for (const fn of content.find((n) => n.tagName === "button" && n._text === label).listeners.click) await fn(); };
  await click("Tick all");
  assert.match(h.byId("content").textContent, /1 accounts · 1 ticked/);
  await click("Give a tier to the ticked accounts");
  const dialog = h.byId("dialogBody").all();
  const input = (name) => dialog.find((n) => n.name === name);
  input("plan_id").value = "tier1"; input("mode").value = "old_end";
  const formNode = dialog.find((n) => n.tagName === "form");
  for (const fn of formNode.listeners.submit) await fn({ preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent.user_ids, ["u1"]); assert.equal(sent.plan_id, "tier1"); assert.equal(sent.mode, "old_end");
});
