"use strict";
// Plans & Lines (owner only): free tier, trial, paid plans, reseller lines,
// the line to-do list and gift codes. Uses the shared helpers in panel.js.
let plansTab = "overview", subStatus = "all", plansCache = null, recentDays = 60, recentPicked = new Set(), moneyPage = 1, recentUnlimited = false;

/** Downloads a file the account service makes (spreadsheet or PDF) with the owner's login. */
async function downloadReport(path, filename, done) {
  const response = await fetch(API + path, { headers: { Authorization: "Bearer " + token } });
  if (response.status === 401) clearSession();
  if (!response.ok) throw new Error("The file could not be made. Try again.");
  const url = URL.createObjectURL(await response.blob()), a = el("a");
  a.href = url; a.download = filename; if (a.click) a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  message(done || "Downloaded.");
}
const FEATURE_LABELS = {
  supplied_channels: "All Live TV channels (paid)",
  free_channels: "Free-tier channels (your free line)",
  vod: "Video OnDemand",
  multiview: "Multiview",
  priority_support: "Priority support",
  early_access: "Early access",
};
const STATUS_TEXT = { free: "Free", trial: "Trial", active: "Paid", legacy: "Unlimited (full access)" };
const money = (cents, currency = "USD") => { try { return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(cents / 100); } catch { return (cents / 100).toFixed(2) + " " + currency; } };
function table(section, headers, rowsData, render) {
  const wrap = el("div", undefined, "table-wrap"), t = el("table"), head = el("thead"), tr = el("tr");
  headers.forEach((h) => tr.append(el("th", h))); head.append(tr); t.append(head);
  const body = el("tbody"); t.append(body); wrap.append(t); section.append(wrap);
  for (const row of rowsData) {
    const r = el("tr");
    render(row).forEach((value) => { const td = el("td"); td.append(value instanceof Node ? value : document.createTextNode(String(value ?? "—"))); r.append(td); });
    body.append(r);
  }
  if (!rowsData.length) section.append(el("div", "Nothing here yet.", "empty"));
}
async function plansList() {
  if (!plansCache) plansCache = (await api("/admin/subscription-plans")).plans;
  return plansCache;
}
function planOptions(plans, includeFree = false) {
  return plans.filter((p) => p.active && (includeFree || p.id !== "free") && p.id !== "legacy").map((p) => [p.id, `${p.name} · ${p.months ? p.months + " months" : "no end"} · ${money(p.price_cents, p.currency)}`]);
}

async function loadPlans() {
  const ticket = generation;
  const section = heading("Plans & Lines", "Free tier, 7-day trial, paid plans, reseller lines and gift codes. Owner only.");
  const tabs = el("div", undefined, "bot-tabs");
  for (const [id, label] of [["overview", "Overview"], ["lines", "Lines"], ["tasks", "To-do"], ["subscriptions", "Subscriptions"], ["plans", "Plans"], ["codes", "Gift codes"], ["discounts", "Discounts"], ["messages", "Messages"], ["recent", "Recent accounts"], ["money", "Money"]]) {
    const b = button(label, async () => { plansTab = id; await loadPlans(); });
    b.setAttribute("aria-current", plansTab === id ? "page" : "false");
    if (plansTab === id) b.classList.add("primary");
    tabs.append(b);
  }
  section.append(tabs);
  const body = el("div"); section.append(body);
  const views = { overview: plansOverview, lines: plansLines, tasks: plansTasks, subscriptions: plansSubscriptions, plans: plansEdit, codes: plansCodes, discounts: plansDiscounts, messages: plansMessages, recent: plansRecent, money: plansMoney };
  await views[plansTab](body, ticket);
}

async function plansOverview(body, ticket) {
  const data = await api("/admin/subscription-summary"); if (ticket !== generation) return;
  const s = data.settings;
  const box = el("div", undefined, "callout");
  box.append(el("p", s.subscriptions
    ? "Paid plans are ON. Free accounts get only your free-tier line; trials and paid plans unlock everything their plan includes."
    : "Paid plans are OFF. Everyone keeps full access exactly as before. You can still set up plans, lines and codes here before switching on."));
  for (const [label, ok, text] of [
    ["Paid plans", s.subscriptions, s.subscriptions ? "On" : "Off (SUBSCRIPTIONS setting)"],
    ["Free sign-up without invitation", s.open_signup, s.open_signup ? "On" : "Off (OPEN_SIGNUP setting)"],
    ["Line encryption key", s.line_key, s.line_key ? "Set" : "Missing: lines cannot be saved (LINE_SECRET_KEY setting)"],
    ["Free trial", true, `${s.trial_days} days on ${s.trial_plan}`],
    ["Shared supplied sources for paid accounts without their own line", s.shared_sources, s.shared_sources ? "Used" : "Off (SHARED_SOURCES=off)"],
    ["Payment methods shown in the app", s.payment_methods.length > 0, s.payment_methods.join(", ") || "None yet (gift codes and manual grants only)"],
  ]) { const p = el("p"); p.append(badge(ok ? "active" : "disabled"), document.createTextNode(` ${label}: ${text}`)); box.append(p); }
  body.append(box);
  const stats = el("div", undefined, "stats");
  const tiles = [["free", "Free accounts"], ["trial", "On a trial"], ["active", "Paid"], ["legacy", "Unlimited and admins (full access)"], ["not_checked_in", "Not signed in since switch-on"]];
  for (const [key, label] of tiles) { const tile = el("div", undefined, "card stat"); tile.append(el("strong", String(data.accounts[key] || 0)), el("span", label)); stats.append(tile); }
  for (const [value, label] of [[data.expiring7, "Trials and plans ending within 7 days"], [data.open_tasks, "Open line tasks (To-do)"], [data.unused_codes, "Unused gift codes"]]) {
    const tile = el("div", undefined, "card stat"); tile.append(el("strong", String(value)), el("span", label)); stats.append(tile);
  }
  if (data.expiring7) body.append(stats, button("See who is ending this week and remind them", async () => { subStatus = "expiring7"; plansTab = "subscriptions"; await loadPlans(); }, "primary"));
  body.append(button("Update Mr. Charm's command menu", async () => {
    const r = await api("/admin/subscription-bot-commands", "POST", {});
    message(`Mr. Charm's command menu is updated: customers everywhere, plus ${r.staff} owner/admin chat(s) with their extra commands.`);
  }));
  body.append(stats, el("h2", "Lines"));
  table(body, ["Kind", "Status", "Lines", "Connections"], data.lines, (r) => [r.role === "free" ? "Free tier" : "Customer", badge(r.status), r.count, r.connections]);
  body.append(button("Refresh", () => loadPlans()));
}

function lineForm(parent, existing = {}) {
  const grid = el("div", undefined, "form-grid"); parent.append(grid);
  const kind = select(grid, "Type", "kind", [["xtream", "Xtream Codes (server + username + password)"], ["m3u", "M3U link + guide (EPG) link"]], existing.kind || "xtream");
  const server = field(grid, "Server address (Xtream)", "server_url", "", "url", { placeholder: "http://provider.example:8080" });
  const user = field(grid, "Username (Xtream)", "username", "", "text", { autocomplete: "off" });
  const pass = field(grid, "Password (Xtream)", "password", "", "password", { autocomplete: "new-password" });
  const playlist = field(grid, "M3U playlist link", "playlist_url", "", "url");
  const epg = field(grid, "Guide (EPG) link — optional for Xtream", "epg_url", existing.epg_url || "", "url");
  const connections = field(grid, "Connections", "connections", existing.connections || 1, "number", { min: 1, max: 10 });
  const label = field(grid, "Name (for you)", "label", existing.label || "", "text", { maxLength: 80 });
  const ref = field(grid, "Reseller reference (optional)", "reseller_ref", existing.reseller_ref || "", "text", { maxLength: 120 });
  const expires = field(grid, "Line ends on (optional)", "expires", existing.expires_at ? new Date(existing.expires_at * 1000).toISOString().slice(0, 10) : "", "date");
  const sync = () => {
    const x = kind.value === "xtream";
    for (const input of [server, user, pass]) input.parentElement.hidden = !x;
    playlist.parentElement.hidden = x;
  };
  kind.addEventListener("change", sync); sync();
  parent.append(el("p", "Logins are encrypted on the server and never shown again here. Editing a line means typing its details again.", "help"));
  return () => ({
    kind: kind.value, server_url: server.value, username: user.value, password: pass.value, playlist_url: playlist.value,
    epg_url: epg.value || undefined, connections: Number(connections.value), label: label.value, reseller_ref: ref.value,
    expires_at: expires.value ? Math.floor(new Date(expires.value + "T23:59:59").getTime() / 1000) : null,
  });
}

function addLineDialog(preset = {}) {
  const body = openDialog(preset.free ? "Add a free-tier line" : "Add a line",
    preset.username ? `For ${preset.username}.` : "Paste the line details from your reseller panel.");
  const f = form(body, async () => {
    const payload = values();
    if (freeBox && freeBox.checked) payload.free_tier = true;
    if (preset.user_id) payload.user_id = preset.user_id;
    await api("/admin/subscription-lines", "POST", payload);
    await saved(payload.free_tier ? "Free-tier line saved. Free accounts get it at their next check-in." : "Line saved.");
  });
  const values = lineForm(f);
  const freeBox = preset.user_id ? null : check(f, "Use for the free tier (free accounts get only this line's channels)", "free_tier", !!preset.free);
  submit(f, "Save line");
}

async function plansLines(body, ticket) {
  const data = await api("/admin/subscription-lines"); if (ticket !== generation) return;
  const bar = el("div", undefined, "toolbar");
  bar.append(button("Add free-tier line", () => addLineDialog({ free: true }), "primary"), button("Add line", () => addLineDialog()), button("Refresh", () => loadPlans()));
  body.append(bar, el("p", "Free-tier lines: make a line in your reseller panel with only the channel packages you want free users to see, then add it here with “Use for the free tier”. Several free lines share free accounts evenly.", "help"));
  table(body, ["Line", "Kind", "Status", "Account", "Connections", "Ends", ""], data.lines, (line) => {
    const actions = el("div", undefined, "actions");
    actions.append(button("Edit", () => editLineDialog(line)));
    actions.append(line.status === "active" ? button("Switch off", async () => { await api(`/admin/subscription-lines/${line.id}/disable`, "POST"); message("Line switched off."); await loadPlans(); })
      : button("Switch on", async () => { await api(`/admin/subscription-lines/${line.id}/enable`, "POST"); message("Line switched on."); await loadPlans(); }));
    actions.append(line.role === "free"
      ? button("Remove from free tier", async () => { await api(`/admin/subscription-lines/${line.id}/free`, "POST", { free: false }); message("No longer a free-tier line."); await loadPlans(); })
      : button("Use for free tier", async () => { if (!confirm("Use this line for the free tier? It will be taken away from any account it belongs to.")) return; await api(`/admin/subscription-lines/${line.id}/free`, "POST", { free: true }); message("Now a free-tier line."); await loadPlans(); }));
    if (line.role !== "free") actions.append(button("Give to account", () => assignLineDialog(line)));
    if (line.status !== "active") actions.append(button("Delete", async () => { if (!confirm("Delete this line for good?")) return; await api(`/admin/subscription-lines/${line.id}`, "DELETE"); message("Line deleted."); await loadPlans(); }, "danger"));
    return [cell(line.label || "(no name)", line.hint || ""), line.role === "free" ? "Free tier" : line.kind === "xtream" ? "Customer · Xtream" : "Customer · M3U",
      badge(line.status), line.role === "free" ? "All free accounts" : line.username || "—", line.connections, line.expires_at ? date(line.expires_at) : "—", actions];
  });
}

function editLineDialog(line) {
  const body = openDialog("Edit line", (line.label || "This line") + (line.hint ? " · " + line.hint : ""));
  const f = form(body, async () => { await api(`/admin/subscription-lines/${line.id}/update`, "POST", values()); await saved("Line updated."); });
  const values = lineForm(f, line);
  submit(f, "Save changes");
}

async function accountPicker(body, onPick) {
  const input = field(body, "Find an account (username or email)", "q", "", "search");
  const results = el("div"); body.append(results);
  let debounce;
  input.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => run(async () => {
      const data = await api("/admin/subscription-users?q=" + encodeURIComponent(input.value));
      results.replaceChildren();
      for (const u of data.users) {
        const row = el("div", undefined, "actions");
        row.append(el("span", `${u.username} · ${u.email} · ${STATUS_TEXT[u.status] || "not signed in since switch-on"}`), button("Choose", () => onPick(u)));
        results.append(row);
      }
      if (!data.users.length && input.value.trim().length >= 2) results.append(el("p", "No account found.", "muted"));
    }), 300);
  });
  input.focus();
}

function assignLineDialog(line) {
  const body = openDialog("Give this line to an account", (line.label || "Line") + (line.hint ? " · " + line.hint : ""));
  accountPicker(body, async (u) => { await api(`/admin/subscription-lines/${line.id}/assign`, "POST", { user_id: u.id }); await saved(`Line given to ${u.username}.`); });
}

async function plansTasks(body, ticket) {
  const data = await api("/admin/subscription-tasks?status=open"); if (ticket !== generation) return;
  body.append(el("p", "Work for your reseller panel. When someone starts a trial or pays, a task appears here. Make or extend their line in the reseller panel, then add it here (or mark the task done).", "help"));
  const what = { create: "Make a new line", extend: "Extend their line", disable: "Switch their line off" };
  table(body, ["When", "Account", "Task", "Plan", "Until", "Note", ""], data.tasks, (t) => {
    const actions = el("div", undefined, "actions");
    if (t.action === "create" && t.user_id) actions.append(button("Add their line", () => addLineDialog({ user_id: t.user_id, username: t.username }), "primary"));
    actions.append(button("Done", async () => { await api(`/admin/subscription-tasks/${t.id}/done`, "POST"); message("Task done."); await loadPlans(); }),
      button("Cancel", async () => { await api(`/admin/subscription-tasks/${t.id}/cancel`, "POST"); message("Task canceled."); await loadPlans(); }));
    return [date(t.created_at), t.username || "(deleted account)", what[t.action] || t.action, t.plan_id || "—", t.until_at ? date(t.until_at) : "—", t.note || "", actions];
  });
}

function addTimeDialog(u, plans) {
  const body = openDialog("Add time", `${u.username} · now: ${STATUS_TEXT[u.status] || "not signed in since switch-on"}`);
  const f = form(body, async () => {
    const payload = { plan_id: plan.value, months: Number(months.value), note: note.value };
    if (Number(paid.value) > 0) Object.assign(payload, { amount_cents: Math.round(Number(paid.value) * 100), provider: method.value, currency: "USD" });
    await api(`/admin/subscriptions/${u.id}/grant`, "POST", payload);
    await saved(`Time added for ${u.username}.`);
  });
  const plan = select(f, "Plan", "plan_id", planOptions(plans));
  const months = field(f, "Months", "months", plans.find((p) => p.id === plan.value)?.months || 1, "number", { min: 1, max: 60 });
  plan.addEventListener("change", () => { months.value = plans.find((p) => p.id === plan.value)?.months || 1; });
  const paid = field(f, "Amount they paid (optional, for your records)", "paid", "", "number", { min: 0, step: "0.01" });
  const method = select(f, "Paid with", "provider", [["cash", "Cash"], ["cashapp", "Cash App"], ["zelle", "Zelle"], ["paypal", "PayPal"], ["crypto", "Crypto"], ["card", "Card"], ["other", "Other"]]);
  const note = field(f, "Note (optional)", "note", "", "text", { maxLength: 200 });
  f.append(el("p", "Time is added on top of any paid time left. A line task is created when the plan includes channels.", "help"));
  submit(f, "Add time");
}

async function plansSubscriptions(body, ticket) {
  const [data, plans] = await Promise.all([api("/admin/subscriptions?status=" + subStatus), plansList()]); if (ticket !== generation) return;
  const bar = el("div", undefined, "toolbar");
  const status = select(bar, "Show", "status", [["all", "Everyone"], ["free", "Free"], ["trial", "On a trial"], ["active", "Paid"], ["legacy", "Unlimited and admins (full access)"], ["expiring7", "Ending within 7 days"]], subStatus);
  status.addEventListener("change", () => { subStatus = status.value; run(() => loadPlans()); });
  bar.append(button("Add time to an account", () => { const b = openDialog("Add time", "Find the account first."); accountPicker(b, (u) => addTimeDialog(u, plans)); }, "primary"), button("Refresh", () => loadPlans()));
  body.append(bar);
  table(body, ["Account", "Plan", "Status", "Ends", "Devices", "Reminded", ""], data.subscriptions, (s) => {
    const actions = el("div", undefined, "actions");
    actions.append(button("Add time", () => addTimeDialog(s, plans)), button("Change plan or end", () => changePlanDialog(s, plans)), button("Details", () => subscriptionDetails(s)));
    if (s.paid_until && ["trial", "active", "legacy"].includes(s.status)) actions.append(button("Remind now", async () => {
      const r = await api(`/admin/subscriptions/${s.id}/remind`, "POST", {});
      message(r.delivered ? `Reminder sent to ${s.username} on Telegram. They also see it in the app.` : `${s.username} is not on Mr. Charm, so no Telegram message went out. They still see the reminder in the app.`);
      await loadPlans();
    }));
    if (["trial", "active"].includes(s.status)) actions.append(button("End plan", async () => {
      if (!confirm(`End ${s.username}'s plan now? They go back to the free plan.`)) return;
      await api(`/admin/subscriptions/${s.id}/end`, "POST"); message("Plan ended."); await loadPlans();
    }, "danger"));
    const reminded = s.last_reminder ? cell(date(s.last_reminder.sent_at), s.last_reminder.delivered ? "Telegram + app" : "App only") : cell("—", s.on_telegram ? "On Telegram" : "Not on Telegram");
    return [cell(s.username, s.email), s.plan_name, badge(s.status), s.paid_until ? cell(remaining(s.paid_until), date(s.paid_until)) : "No end", s.max_sessions, reminded, actions];
  });
}

async function subscriptionDetails(s) {
  const data = await api(`/admin/subscriptions/${s.id}`);
  const body = openDialog(s.username, `${STATUS_TEXT[data.account.status] || data.account.status} · ${data.entitlements.plan?.name || ""}`);
  body.append(el("h3", "Lines"));
  if (!data.lines.length) body.append(el("p", "No own line.", "muted"));
  for (const l of data.lines) body.append(el("p", `${l.label || "Line"} · ${l.hint || ""} · ${l.status}`));
  body.append(el("h3", "Payments"));
  if (!data.payments.length) body.append(el("p", "None recorded.", "muted"));
  for (const p of data.payments) body.append(el("p", `${date(p.created_at)} · ${p.provider} · ${money(p.amount_cents, p.currency)} · ${p.status}`));
  body.append(el("h3", "History"));
  for (const e of data.events) body.append(el("p", `${date(e.created_at)} · ${e.action.replaceAll("_", " ")}`));
}

async function plansEdit(body, ticket) {
  plansCache = null;
  const plans = await plansList(); if (ticket !== generation) return;
  body.append(el("p", "Change any plan's name, length, price, devices, what it includes and its Family & Friend invites with Edit. Changes show right away in the app (Plans & Upgrade, Pay for a plan), in Mr. Charm (/plans, /pay) and on new invoices; invoices already made keep their price.", "help"));
  body.append(button("Add a plan", () => {
    const b = openDialog("Add a plan", "It starts hidden and switched off. After adding it, use Edit to set its length, price and what it includes, then tick Shown and On.");
    const f = form(b, async () => { const r = await api("/admin/subscription-plans", "POST", { name: name.value }); plansCache = null; await saved(r.plan.name + " added. Now press Edit on it to finish it."); });
    const name = field(f, "Plan name", "name", "", "text", { required: true, maxLength: 40 });
    submit(f, "Add plan");
  }, "primary"));
  table(body, ["Tier", "Name", "Length", "Price", "Devices", "Profiles", "Invites", "Includes", "Shown", ""], plans, (p) => [
    p.tier, p.name, p.months ? p.months + " months" : "No end", money(p.price_cents, p.currency), p.connections, p.profiles,
    p.referral_invites || p.extra_invites ? cell(`${p.referral_invites || 0} free`, `${p.referral_months || 0} months each · ${p.extra_invites || 0} to buy per cycle`) : "—",
    p.features.map((f) => FEATURE_LABELS[f] || f).join(", ") || "—", p.public && p.active ? "Yes" : "No", button("Edit", () => editPlanDialog(p)),
  ]);
  // Extra Family & Friend invites customers can buy (a bought invite uses none of the buyer's devices).
  const pk = (await api("/admin/subscription-invite-packages")).packages; if (ticket !== generation) return;
  body.append(el("h2", "Extra Family & Friend invite packages"),
    el("p", "What a customer pays for one extra invite and how many months their friend gets (on the customer's plan). How many they may buy per billing cycle is set on each plan (Edit → Extra invites to buy per cycle). Free invites use one of the inviter's devices; bought ones use none. Every invited plan ends if the inviter's plan ends or drops below it.", "help"));
  body.append(button("Add a package", () => editPackageDialog(null, plans), "primary"));
  table(body, ["Plan", "Friend gets", "Price", "On", ""], pk, (k) => [k.plan_name || k.plan_id, k.months + " months", money(k.price_cents, k.currency), k.active ? "Yes" : "No", button("Edit", () => editPackageDialog(k, plans))]);
}

function editPackageDialog(k, plans) {
  const body = openDialog(k ? "Edit invite package" : "Add an invite package", k ? (k.plan_name || k.plan_id) : "One extra invite, bought by customers on the plan you pick.");
  const f = form(body, async () => {
    const payload = { months: Number(months.value), price_cents: Math.round(Number(price.value) * 100), active: active.checked };
    if (k) await api(`/admin/subscription-invite-packages/${k.id}`, "PUT", payload);
    else await api("/admin/subscription-invite-packages", "POST", { ...payload, plan_id: plan.value });
    await saved(k ? "Package saved." : "Package added.");
  });
  const plan = k ? null : select(f, "Plan", "plan_id", plans.filter((p) => !["free", "legacy"].includes(p.id)).map((p) => [p.id, p.name]), "tier4");
  const months = field(f, "Months the friend gets", "months", k ? k.months : 6, "number", { min: 1, max: 60 });
  const price = field(f, "Price", "price", k ? (k.price_cents / 100).toFixed(2) : "15.00", "number", { min: 0, step: "0.01" });
  const active = check(f, "On (customers can buy it)", "active", k ? k.active : true);
  submit(f, k ? "Save package" : "Add package");
}

function editPlanDialog(p) {
  const body = openDialog("Edit plan", p.id === "free" ? "The free tier: no price or length." : p.id === "legacy" ? "Members from before plans (not shown in the app)." : "Tier " + p.tier);
  const f = form(body, async () => {
    const features = Object.entries(boxes).filter(([, b]) => b.checked).map(([k]) => k);
    await api(`/admin/subscription-plans/${p.id}`, "PUT", {
      name: name.value, months: Number(months.value), price_cents: Math.round(Number(price.value) * 100), currency: currency.value.toUpperCase(),
      connections: Number(devices.value), profiles: Number(profiles.value), features, public: shown.checked, active: active.checked,
      referral_invites: Number(invites.value || 0), referral_months: Number(inviteMonths.value || 0), extra_invites: Number(extra.value || 0),
    });
    plansCache = null;
    await saved("Plan saved.");
  });
  const grid = el("div", undefined, "form-grid"); f.append(grid);
  const name = field(grid, "Name", "name", p.name, "text", { maxLength: 40 });
  const months = field(grid, "Length in months (0 = no end)", "months", p.months, "number", { min: 0, max: 60 });
  const price = field(grid, "Price", "price", (p.price_cents / 100).toFixed(2), "number", { min: 0, step: "0.01" });
  const currency = field(grid, "Currency", "currency", p.currency, "text", { maxLength: 3 });
  const devices = field(grid, "Devices at once", "connections", p.connections, "number", { min: 1, max: 10 });
  const profiles = field(grid, "Profiles", "profiles", p.profiles, "number", { min: 1, max: 8 });
  const invites = field(grid, "Family & Friend invites per purchase (0 = none)", "referral_invites", p.referral_invites || 0, "number", { min: 0, max: 10 });
  const inviteMonths = field(grid, "Months each invite gives a friend (same tier)", "referral_months", p.referral_months || 0, "number", { min: 0, max: 60 });
  const extra = field(grid, "Extra invites to buy per cycle (0 = none)", "extra_invites", p.extra_invites || 0, "number", { min: 0, max: 10 });
  if (["free", "legacy"].includes(p.id)) { invites.disabled = true; inviteMonths.disabled = true; extra.disabled = true; }
  if (p.id === "free") { months.disabled = true; price.disabled = true; }
  f.append(el("h3", "Includes"));
  const boxes = {};
  for (const [key, label] of Object.entries(FEATURE_LABELS)) boxes[key] = check(f, label, key, p.features.includes(key));
  f.append(el("p", "Video OnDemand stays locked on any plan without it (the free tier normally has only “Free-tier channels”).", "help"));
  const shown = check(f, "Show on the app's Plans & Upgrade page", "public", p.public);
  const active = check(f, "Available", "active", p.active);
  submit(f, "Save plan");
}

async function plansCodes(body, ticket) {
  const [data, plans] = await Promise.all([api("/admin/subscription-codes"), plansList()]); if (ticket !== generation) return;
  const card = el("div", undefined, "card");
  card.append(el("h2", "Make gift codes"), el("p", "Sell or give these codes. Customers enter them in the app (Settings → Account → Plans & Upgrade). Each code works once, and time stacks.", "help"));
  const f = form(card, async () => {
    const result = await api("/admin/subscription-codes", "POST", { plan_id: plan.value, months: Number(months.value), count: Number(count.value), note: note.value });
    const out = openDialog(`${result.codes.length} gift code${result.codes.length === 1 ? "" : "s"}`, `${plans.find((p) => p.id === result.plan_id)?.name} · ${result.months} months. Copy them now: they are shown only once.`);
    const text = result.codes.join("\n");
    out.append(el("pre", text, "code"), button("Copy all", async () => { try { await navigator.clipboard.writeText(text); message("Codes copied."); } catch { message("Select the codes and copy them manually."); } }, "primary"));
    $("dialog").addEventListener("close", () => run(() => loadPlans()), { once: true });
  });
  const grid = el("div", undefined, "form-grid"); f.append(grid);
  const plan = select(grid, "Plan", "plan_id", planOptions(plans));
  const months = field(grid, "Months", "months", plans.find((p) => p.id === plan.value)?.months || 1, "number", { min: 1, max: 60 });
  plan.addEventListener("change", () => { months.value = plans.find((p) => p.id === plan.value)?.months || 1; });
  const count = field(grid, "How many codes", "count", 1, "number", { min: 1, max: 100 });
  const note = field(grid, "Note (for you, e.g. who they're for)", "note", "", "text", { maxLength: 200 });
  submit(f, "Make codes");
  body.append(card, el("h2", "Codes"));
  table(body, ["Code ends in", "Plan", "Months", "Status", "Note", "Made", "Used", ""], data.codes, (c) => [
    "••••-" + c.hint, c.plan_id, c.months, badge(c.status), c.note || "", date(c.created_at), c.used_at ? date(c.used_at) : "—",
    c.status === "unused" ? button("Disable", async () => { await api(`/admin/subscription-codes/${c.code_hash}/disable`, "POST"); message("Code disabled."); await loadPlans(); }, "danger") : "",
  ]);
}

/** Fix a mistake or a special case: another plan and/or an exact end date, with no payment recorded. */
function changePlanDialog(s, plans) {
  const body = openDialog("Change plan or end date: " + s.username, "Nothing is charged or recorded as paid. To take a customer back to free, use End plan.");
  const f = form(body, async () => {
    const payload = { plan_id: plan.value, note: note.value };
    if (end.value) payload.paid_until = Math.floor(new Date(end.value + "T23:59:00Z").getTime() / 1000);
    await api(`/admin/subscriptions/${s.id}/change`, "POST", payload);
    await saved(`${s.username} updated.`);
  });
  const plan = select(f, "Plan", "plan_id", planOptions(plans), s.plan_id && s.plan_id !== "free" && s.plan_id !== "legacy" ? s.plan_id : undefined);
  const end = field(f, "End date (leave empty to keep the current one)", "paid_until", s.paid_until ? new Date(s.paid_until * 1000).toISOString().slice(0, 10) : "", "date");
  const note = field(f, "Note (kept in the history)", "note", "", "text", { maxLength: 200 });
  submit(f, "Save change");
}

/** Owner only: money in by month and way of paying, and a spreadsheet of every payment. */
async function plansMoney(body, ticket) {
  const data = await api("/admin/subscription-money?months=12"); if (ticket !== generation) return;
  body.append(el("p", "Payments recorded in the last 12 months. Refunded or reversed payments are listed separately and not counted in the total.", "muted"));
  body.append(button("Download spreadsheet (CSV)", async () => {
    const response = await fetch(API + "/admin/subscription-money.csv", { headers: { Authorization: "Bearer " + token } });
    if (response.status === 401) clearSession();
    if (!response.ok) throw new Error("The spreadsheet could not be made. Try again.");
    const url = URL.createObjectURL(await response.blob()), a = el("a");
    a.href = url; a.download = "Charming-MediaLab-payments-" + new Date().toISOString().slice(0, 10) + ".csv";
    if (a.click) a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    message("Spreadsheet downloaded. It opens in Excel, Google Sheets or Numbers.");
  }, "primary"));
  const months = {};
  for (const r of data.rows) {
    const m = (months[r.month] ||= { paid: {}, refunded: {} });
    const bucket = r.status === "paid" ? m.paid : m.refunded;
    bucket[r.currency] = (bucket[r.currency] || 0) + r.cents;
  }
  const sum = (b) => Object.entries(b).map(([c, cents]) => money(cents, c)).join(" + ") || "—";
  body.append(el("h2", "By month"));
  table(body, ["Month", "Taken in", "Refunded or reversed"], Object.entries(months), ([month, m]) => [month, sum(m.paid), sum(m.refunded)]);
  body.append(el("h2", "By month and way of paying"));
  table(body, ["Month", "Paid with", "Payments", "Amount", "Status"], data.rows, (r) => [r.month, r.method, r.count, money(r.cents, r.currency), r.status === "paid" ? "Paid" : r.status]);
  await moneyPayments(body, ticket);
}

/** Every payment, 30 per page, with a PDF of the page and a PDF of every paid account. */
async function moneyPayments(body, ticket) {
  const data = await api("/admin/subscription-payments?page=" + moneyPage); if (ticket !== generation) return;
  moneyPage = data.page;
  body.append(el("h2", "Payments"), el("p", `${data.total} payments · page ${data.page} of ${data.pages} · 30 per page, newest first`, "muted"));
  table(body, ["Date", "Customer", "Plan", "Paid with", "Reference", "Amount", "Status"], data.payments, (p) =>
    [date(p.date), cell(p.customer, p.email), p.plan || "—", p.paid_with, p.reference || "—", money(p.amount_cents, p.currency), p.status === "paid" ? "Paid" : p.status]);
  const pager = el("div", undefined, "form-actions");
  if (data.page > 1) pager.append(button("Previous page", async () => { moneyPage = data.page - 1; await loadPlans(); }));
  if (data.page < data.pages) pager.append(button("Next page", async () => { moneyPage = data.page + 1; await loadPlans(); }));
  pager.append(
    button("PDF of this page", () => downloadReport("/admin/subscription-payments.pdf?page=" + data.page, "Charming-MediaLab-payments-page-" + data.page + ".pdf", "PDF of page " + data.page + " downloaded."), "primary"),
    button("PDF of every paid account", () => downloadReport("/admin/subscription-paid-accounts.pdf", "Charming-MediaLab-paid-accounts.pdf", "PDF of every paid account downloaded.")));
  body.append(pager);
}

/**
 * Recent accounts: everyone created in the last N days, who made them, the end
 * date they had before paid plans, and their plan now. Tick the ones to give a
 * tier, or download the list as a spreadsheet.
 */
async function plansRecent(body, ticket) {
  const data = await api("/admin/subscription-recent?days=" + recentDays + (recentUnlimited ? "&unlimited=1" : "")); if (ticket !== generation) return;
  const plans = await plansList(); if (ticket !== generation) return;
  body.append(el("p", "At launch everyone starts on the free plan. Tick the accounts you want to give a tier to. \"Old end date\" is the date each account had before paid plans.", "muted"));
  const bar = el("div", undefined, "toolbar");
  const days = field(bar, "Created in the last (days)", "days", recentDays, "number", { min: 1, max: 3650 });
  const unlimited = check(bar, "Unlimited accounts only", "unlimited", recentUnlimited);
  const query = () => "?days=" + recentDays + (recentUnlimited ? "&unlimited=1" : "");
  bar.append(button("Show", async () => { recentDays = Math.max(1, Math.min(3650, Number(days.value) || 60)); recentUnlimited = unlimited.checked; recentPicked.clear(); await loadPlans(); }),
    button("Download PDF", () => downloadReport("/admin/subscription-recent.pdf" + query(), "Charming-MediaLab-" + (recentUnlimited ? "unlimited-" : "") + "accounts-last-" + recentDays + "-days.pdf", "PDF downloaded.")),
    button("Download spreadsheet (CSV)", async () => {
      const response = await fetch(API + "/admin/subscription-recent.csv" + query(), { headers: { Authorization: "Bearer " + token } });
      if (response.status === 401) clearSession();
      if (!response.ok) throw new Error("The spreadsheet could not be made. Try again.");
      const url = URL.createObjectURL(await response.blob()), a = el("a");
      a.href = url; a.download = "Charming-MediaLab-accounts-last-" + recentDays + "-days.csv"; if (a.click) a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      message("Spreadsheet downloaded.");
    }));
  body.append(bar);
  const count = el("p", "", "muted");
  const refreshCount = () => { count.textContent = data.accounts.length + " accounts · " + recentPicked.size + " ticked"; };
  const boxes = [];
  body.append(count, button("Tick all", () => { for (const a of data.accounts) recentPicked.add(a.id); boxes.forEach((b) => { b.checked = true; }); refreshCount(); }),
    button("Untick all", () => { recentPicked.clear(); boxes.forEach((b) => { b.checked = false; }); refreshCount(); }),
    button("Give a tier to the ticked accounts", () => bulkPlanDialog(data.accounts.filter((a) => recentPicked.has(a.id)), plans), "primary"));
  table(body, ["", "Account", "Created", "Old end date", "Plan now", "Mr. Charm"], data.accounts, (a) => {
    const box = el("input"); box.type = "checkbox"; box.checked = recentPicked.has(a.id); box.setAttribute("aria-label", "Tick " + a.username);
    box.addEventListener("change", () => { if (box.checked) recentPicked.add(a.id); else recentPicked.delete(a.id); refreshCount(); });
    boxes.push(box);
    return [box, cell(a.username, a.email), cell(date(a.created_at), "by " + a.created_by), a.old_end ? cell(date(a.old_end), remaining(a.old_end)) : "No end date",
      cell(a.plan.status === "active" ? a.plan.name : STATUS_TEXT[a.plan.status] || a.plan.status, a.plan.paid_until ? "until " + date(a.plan.paid_until) : ""), a.on_telegram ? "Linked" : "Not linked"];
  });
  refreshCount();
}

function bulkPlanDialog(accounts, plans) {
  if (!accounts.length) throw new Error("Tick at least one account first.");
  const body = openDialog("Give a tier to " + accounts.length + " account" + (accounts.length === 1 ? "" : "s"), accounts.map((a) => a.username).join(", ").slice(0, 400) + ". Nothing is recorded as paid.");
  const f = form(body, async () => {
    const payload = { user_ids: accounts.map((a) => a.id), plan_id: plan.value, mode: mode.value, note: note.value };
    if (mode.value === "months") payload.months = Number(months.value);
    if (mode.value === "until") { if (!until.value) throw new Error("Pick the end date."); payload.paid_until = Math.floor(new Date(until.value + "T23:59:00Z").getTime() / 1000); }
    const result = await api("/admin/subscription-bulk", "POST", payload);
    const failed = result.results.filter((r) => !r.ok);
    recentPicked.clear();
    await saved((result.results.length - failed.length) + " account(s) updated." + (failed.length ? " Not changed: " + failed.map((r) => (accounts.find((a) => a.id === r.id)?.username || r.id) + " (" + r.error + ")").join("; ") : ""));
  });
  const plan = select(f, "Tier", "plan_id", planOptions(plans));
  const mode = select(f, "For how long", "mode", [["months", "A number of months from now (added to any plan they have)"], ["until", "Until a date I pick"], ["old_end", "Until the end date they had before paid plans"]], "months");
  const months = field(f, "Months", "months", 3, "number", { min: 1, max: 60 });
  const until = field(f, "End date", "until", "", "date");
  const note = field(f, "Note (kept in each account's history)", "note", "Kept from before paid plans", "text", { maxLength: 200 });
  submit(f, "Give tier");
}

/** Discount codes: percent off for a while, for some or all plans, with an optional limit. */
async function plansDiscounts(body, ticket) {
  const [data, plans] = await Promise.all([api("/admin/subscription-discounts"), plansList()]); if (ticket !== generation) return;
  body.append(el("p", "Customers type the code on the Pay for a plan screen, or send /discount CODE to Mr. Charm. Every code works once per account. The use limit counts unpaid invoices too, and approving checks again, so a code is never paid out twice.", "help"));
  body.append(button("Make one-time codes", () => {
    const b = openDialog("One-time discount codes", "Each code works for one payment only. They are shown once: copy them before closing.");
    const f = form(b, async () => {
      const picked = plans.filter((p) => boxes[p.id]?.checked).map((p) => p.id);
      const r = await api("/admin/subscription-discounts", "POST", { one_time: true, count: Number(count.value), prefix: prefix.value, percent: Number(percent.value), days: Number(days.value), plan_ids: picked, note: note.value });
      const text = r.codes.join("\n");
      const out = openDialog(r.codes.length + " one-time codes: " + r.percent + "% off until " + date(r.ends_at), "Each works once. Shown only now.");
      out.append(el("pre", text, "code"), button("Copy all", async () => { try { await navigator.clipboard.writeText(text); message("Codes copied."); } catch { message("Select the codes and copy them manually."); } }, "primary"));
    });
    const count = field(f, "How many codes (1 to 200)", "count", 10, "number", { min: 1, max: 200 });
    const prefix = field(f, "Start of each code (optional, letters)", "prefix", "SAVE", "text", { maxLength: 8 });
    const percent = field(f, "Percent off (1 to 90)", "percent", 20, "number", { min: 1, max: 90 });
    const days = field(f, "Lasts how many days", "days", 30, "number", { min: 1, max: 365 });
    f.append(el("p", "Plans they work on (none ticked = all plans):", "help"));
    const boxes = {};
    for (const p of plans.filter((x) => !["free", "legacy"].includes(x.id))) boxes[p.id] = check(f, p.name, "plan_" + p.id, false);
    const note = field(f, "Note (only you see it)", "note", "", "text", { maxLength: 200 });
    submit(f, "Make codes");
  }));
  body.append(button("New discount code", () => {
    const b = openDialog("New discount code", "For example SPRING20 for 20% off for 7 days.");
    const f = form(b, async () => {
      const picked = plans.filter((p) => boxes[p.id]?.checked).map((p) => p.id);
      const r = await api("/admin/subscription-discounts", "POST", { code: code.value, percent: Number(percent.value), days: Number(days.value), max_uses: Number(uses.value || 0), plan_ids: picked, note: note.value });
      await saved(`${r.code} made: ${r.percent}% off until ${date(r.ends_at)}.`);
    });
    const code = field(f, "Code", "code", "", "text", { required: true, maxLength: 24, placeholder: "SPRING20" });
    const percent = field(f, "Percent off (1 to 90)", "percent", 20, "number", { min: 1, max: 90 });
    const days = field(f, "Lasts how many days", "days", 7, "number", { min: 1, max: 365 });
    const uses = field(f, "Most paid uses (0 = no limit)", "max_uses", 0, "number", { min: 0, max: 100000 });
    f.append(el("p", "Plans it works on (none ticked = all plans):", "help"));
    const boxes = {};
    for (const p of plans.filter((x) => !["free", "legacy"].includes(x.id))) boxes[p.id] = check(f, p.name, "plan_" + p.id, false);
    const note = field(f, "Note (only you see it)", "note", "", "text", { maxLength: 200 });
    submit(f, "Make code");
  }, "primary"));
  table(body, ["Code", "Off", "Plans", "Ends", "Used", "Status", ""], data.discounts, (d) => [d.code, d.percent + "%",
    d.plan_ids.length ? d.plan_ids.map((id) => plans.find((p) => p.id === id)?.name || id).join(", ") : "All plans", date(d.ends_at),
    d.max_uses ? d.uses + " of " + d.max_uses : String(d.uses), badge(d.active && d.ends_at * 1000 > Date.now() ? "active" : "disabled"),
    d.active ? button("Switch off", async () => { await api(`/admin/subscription-discounts/${d.code}/disable`, "POST", {}); message(d.code + " switched off."); await loadPlans(); }) : "—"]);
}

/** Messages to groups of customers through Mr. Charm (owner). Sent a few at a time; customers can send /stopoffers. */
async function plansMessages(body, ticket) {
  const [data, rem] = await Promise.all([api("/admin/subscription-broadcasts"), api("/admin/subscription-reminders")]); if (ticket !== generation) return;
  // Automatic reminders: plans 7 days, 2 days and the last day; free trials day 3 and the last day.
  body.append(el("h2", "Reminder messages (automatic)"), el("p", "Paid plans are reminded 7 days, 2 days and on the last day before they end; 7-day free trials on day 3 and on their last day. Each shows as a popup in the app and a Mr. Charm message. Add your own words and a discount code to offer in them (the code's own plan list decides which tiers it works on).", "help"));
  const rf = form(body, async () => {
    const r = await api("/admin/subscription-reminders", "PUT", { plan_note: planNote.value, trial_note: trialNote.value, discount_code: offerCode.value });
    message(r.offered ? `Saved. Reminders now offer ${r.offered.code} (${r.offered.percent}% off).` : "Saved. Reminders offer no discount.");
  });
  const area = (labelText, value, placeholder) => { const l = el("label", labelText), t = el("textarea"); t.rows = 3; t.maxLength = 400; t.value = value || ""; t.placeholder = placeholder; l.append(t); rf.append(l); return t; };
  const planNote = area("Your message in paid-plan reminders (optional, up to 400 characters)", rem.plan_note, "Thanks for being with us! Renew this week and keep all your channels.");
  const trialNote = area("Your message in free-trial reminders (optional)", rem.trial_note, "Hope you're enjoying Charming MediaLab! Pick a plan to keep Video OnDemand and every channel.");
  const offerCode = select(rf, "Discount code to offer in reminders", "discount_code", [["", "No discount"], ...rem.codes.map((c) => [c.code, `${c.code} · ${c.percent}% off · ends ${date(c.ends_at)}`])], rem.discount_code || "");
  rf.append(el("p", "Make codes in the Discounts tab first. Tip: a shared code with \"Plans it works on\" ticked limits the offer to those tiers; each customer can still use it only once.", "help"));
  submit(rf, "Save reminder messages");
  body.append(el("h2", "Send a message now"));
  body.append(el("p", "Send a message through Mr. Charm to a group of customers, for example an upgrade offer to free users or \"renew today\" to plans ending this week. Only customers linked to Mr. Charm get it; " + data.opted_out + " opted out with /stopoffers. At most 3 messages an hour.", "help"));
  const f = form(body, async () => {
    const who = data.segments[segment.value], count = data.counts[segment.value];
    if (!confirm(`Send this to ${count} customer(s) (${who})?`)) return;
    const r = await api("/admin/subscription-broadcasts", "POST", { segment: segment.value, text: text.value, button: buttonChoice.value });
    message(`Sending to ${r.total} customer(s). It goes out a few at a time over the next minutes.`); await loadPlans();
  });
  const segment = select(f, "Who gets it", "segment", Object.entries(data.segments).map(([k, label]) => [k, label + " (" + (data.counts[k] || 0) + ")"]), "free");
  const label = el("label", "Message (5 to 1500 characters)"), text = el("textarea"); text.rows = 6; text.maxLength = 1500; text.required = true;
  text.placeholder = "This week only: 20% off any plan with code SPRING20. Tap below to pick a plan."; label.append(text); f.append(label);
  const buttonChoice = select(f, "Button under the message", "button", Object.entries(data.buttons), "plans");
  submit(f, "Send message");
  body.append(el("h2", "Sent messages"));
  table(body, ["When", "To", "Message", "Progress", ""], data.broadcasts, (b) => [date(b.created_at), data.segments[b.segment] || b.segment, cell(b.text.slice(0, 80) + (b.text.length > 80 ? "…" : ""), data.buttons[b.button] || ""),
    `${b.sent} sent · ${b.failed} not reachable · of ${b.total}` + (b.status === "sending" ? " (sending)" : b.status === "canceled" ? " (stopped)" : ""),
    b.status === "sending" ? button("Stop", async () => { await api(`/admin/subscription-broadcasts/${b.id}/cancel`, "POST", {}); message("Stopped."); await loadPlans(); }, "danger") : "—"]);
}
