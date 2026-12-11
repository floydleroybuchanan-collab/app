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
    return { ok: true, status: 200, json: async () => answer };
  };
  const storage = { getItem: () => "tok", setItem() {}, removeItem() {} };
  const context = vm.createContext({ Node, document, fetch, sessionStorage: storage, localStorage: storage, navigator: {}, console, confirm: () => true,
    setTimeout, clearTimeout, URLSearchParams, Intl, Date, Math, Number, String, Object, JSON, Promise, encodeURIComponent });
  for (const file of ["panel.client.js", "plans.client.js"]) vm.runInContext(readFileSync(new URL(`../../admin-panel/${file}`, import.meta.url), "utf8"), context, { filename: file });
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
  "/admin/subscriptions": { success: true, subscriptions: [{ id: "u1", username: "jake", email: "j@x.test", status: "trial", plan_name: "Just Friends", paid_until: 1900000000, max_sessions: 1, active_lines: 0 }] },
  "/admin/subscription-plans": { success: true, plans: PLANS, features: [] },
  "/admin/subscription-codes": { success: true, codes: [{ code_hash: "a".repeat(64), hint: "ABCD", plan_id: "tier1", months: 3, status: "unused", note: "x", created_at: 1800000000 }] },
  "/admin/subscriptions/u1": { success: true, account: { status: "trial" }, entitlements: { plan: { name: "Just Friends" } }, lines: [], payments: [], events: [{ action: "trial_started", created_at: 1800000000 }] },
};

test("every Plans & Lines tab renders and its buttons open working dialogs", async () => {
  const h = harness(RESPONSES);
  const { context, byId } = h;
  for (const tab of ["overview", "lines", "tasks", "subscriptions", "plans", "codes"]) {
    vm.runInContext(`plansTab=${JSON.stringify(tab)}`, context);
    await vm.runInContext("loadPlans()", context);
    const text = byId("content").textContent;
    assert.ok(text.includes("Plans & Lines"), tab);
    // Click every button on the page (except tab switches, re-render, deletes and plan endings); each must work.
    const buttons = byId("content").all().filter((n) => n.tagName === "button" && !["Overview", "Lines", "To-do", "Subscriptions", "Plans", "Gift codes", "Refresh"].includes(n._text));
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
