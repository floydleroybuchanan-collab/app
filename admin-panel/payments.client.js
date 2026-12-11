"use strict";
// Payment proofs: invoices customers paid by hand (Skrill, Revolut, crypto ...).
// The owner and admins allowed to approve payments check that the money really
// arrived, then approve (the plan turns on) or reject with a reason. The owner
// also sets up the ways to pay here. Uses the shared helpers in panel.js and
// money()/table() from plans.js.
let payTab = "submitted", paySearch = "", proofUrls = [];
const ORDER_STATUS = { open: "Waiting for payment", submitted: "Needs checking", approved: "Approved", rejected: "Rejected", expired: "Expired", canceled: "Canceled", reversed: "Reversed (time removed)" };
// Only the owner sees amounts; admins see the plan, length, method and status.
const amountText = (o) => (o.amount_hidden ? "Paid with " + o.method_name : money(o.amount_cents, o.currency) + " by " + o.method_name);
const METHOD_KIND_TEXT = { manual: "Other", crypto: "Crypto", card: "Card", bank: "Bank transfer", wallet: "Online wallet" };

function forgetProofImages() { proofUrls.forEach((u) => URL.revokeObjectURL(u)); proofUrls = []; }
/** Screenshots come through the account service with your login; they are never public links. */
async function proofImage(reference, id) {
  const response = await fetch(API + "/admin/orders/" + reference + "/proofs/" + id + "/image", { headers: { Authorization: "Bearer " + token } });
  if (response.status === 401) clearSession();
  if (!response.ok) { let text = "Screenshot unavailable."; try { text = (await response.json()).error || text; } catch {} throw new Error(text); }
  const blob = await response.blob();
  if (!/^image\//.test(blob.type)) throw new Error("This file is not an image.");
  const url = URL.createObjectURL(blob); proofUrls.push(url); return url;
}
/** A small clickable picture; clicking shows it large. */
function proofThumb(reference, id, onOpen) {
  const b = el("button", undefined, "proof-thumb"); b.type = "button"; b.title = "Screenshot " + id + ": click to enlarge"; b.setAttribute("aria-label", b.title);
  const img = el("img"); img.alt = ""; b.append(img);
  proofImage(reference, id).then((url) => { img.src = url; }).catch((e) => { b.textContent = "!"; b.title = e.message; });
  b.addEventListener("click", () => onOpen(img.src, id));
  return b;
}
function showLarge(src, id, reference) {
  if (!src) return;
  const body = openDialog("Screenshot " + id, reference + " · Check the money in your own account too: pictures can be edited.");
  const img = el("img", undefined, "proof-large"); img.src = src; img.alt = "Payment screenshot " + id; body.append(img);
  body.append(button("Back to the invoice", () => orderDetails(reference)));
}

async function loadPayments() {
  const ticket = generation;
  forgetProofImages();
  const section = heading("Payment proofs", "Customers who paid an invoice by hand. Check the money really arrived in your account before approving: screenshots and transaction IDs can be faked.");
  const tabs = el("div", undefined, "bot-tabs");
  for (const [id, label] of [["submitted", "Needs checking"], ["open", "Waiting for payment"], ["approved", "Approved"], ["rejected", "Rejected"], ["expired", "Expired"], ["reversed", "Reversed"], ["all", "All"], ["methods", "Ways to pay"]]) {
    const b = button(label, async () => { payTab = id; await loadPayments(); });
    b.setAttribute("aria-current", payTab === id ? "page" : "false");
    tabs.append(b);
  }
  section.append(tabs);
  const body = el("div"); section.append(body);
  if (payTab === "methods") return paymentMethods(body, ticket);
  const summary = el("p", "", "muted"); body.append(summary);
  const toolbar = el("div", undefined, "toolbar"), search = field(toolbar, "Search reference, username or transaction ID", "q", paySearch, "search"); search.parentElement.classList.add("search");
  toolbar.append(button("Search", async () => { paySearch = search.value.trim(); await loadPayments(); }));
  body.append(toolbar);
  const data = await api("/admin/orders?status=" + payTab + (paySearch ? "&q=" + encodeURIComponent(paySearch) : "")); if (ticket !== generation) return;
  const counts = data.counts || {};
  summary.textContent = (`Needs checking: ${counts.submitted || 0} · Waiting for payment: ${counts.open || 0} · Telegram alerts: ${data.alerts.telegram ? "on" : "off"} · Email alerts: ${data.alerts.email ? "on" : "off (see the setup guide)"}`);
  table(body, ["Reference", "Customer", "Plan and amount", "Proof", "Checks", "Status", ""], data.orders, (o) => {
    const proof = el("div");
    for (const id of o.proof_ids.slice(0, 3)) proof.append(proofThumb(o.reference, id, (src, n) => showLarge(src, n, o.reference)));
    proof.append(el("small", (o.txn_id ? "Txn " + o.txn_id : "No transaction ID") + (o.proofs ? " · " + o.proofs + " screenshot(s)" : "")));
    const checks = o.duplicate_txn ? badge("Txn ID used before") : el("span", o.txn_id ? "Txn ID unique" : "—");
    if (o.duplicate_txn) checks.className = "badge disabled";
    return [cell(o.reference, date(o.submitted_at || o.created_at)), o.username, cell(o.plan_name + " · " + o.months + " months", amountText(o)),
      proof, checks, cell(ORDER_STATUS[o.status] || o.status, o.decision_note || ""), button(["open", "submitted", "expired"].includes(o.status) ? "Check" : "Details", () => orderDetails(o.reference), ["submitted"].includes(o.status) ? "primary" : undefined)];
  });
}

async function orderDetails(reference) {
  const data = await api("/admin/orders/" + reference);
  const o = data.order;
  const body = openDialog(reference, (ORDER_STATUS[o.status] || o.status) + (o.decided_by ? " by " + o.decided_by : ""));
  const facts = el("div", undefined, "callout");
  for (const [k, v] of [["Customer", data.user ? data.user.username + " (" + data.user.email + ")" : "Deleted account"], ["Plan", o.plan_name + ", " + o.months + " months"],
    o.amount_hidden ? ["Paid with", o.method_name] : ["Amount to look for", money(o.amount_cents, o.currency) + " by " + o.method_name], ["Transaction ID", o.txn_id || "Not given"], ["Customer note", o.customer_note || "—"],
    ["Invoice made", date(o.created_at)], ["Customer said paid", date(o.submitted_at)], ["Invoice expires", date(o.expires_at)], ...(o.decision_note ? [["Decision note", o.decision_note]] : [])]) {
    const p = el("p"); p.append(el("strong", k + ": "), document.createTextNode(v)); facts.append(p);
  }
  body.append(facts);
  for (const w of data.warnings) body.append(el("p", "Warning: " + w.text, "error"));
  if (o.download_path) {
    // The same private copy the customer downloads (it becomes a receipt once approved).
    body.append(el("h3", o.status === "approved" ? "Receipt copy" : "Invoice copy"));
    const links = el("p", undefined, "proof-row");
    for (const [ext, label] of [["", "View"], ["pdf", "PDF"], ["png", "PNG"], ["svg", "SVG"], ["html", "Web page"], ["txt", "Text"]]) {
      const a = el("a", label); a.href = API + o.download_path + (ext ? "." + ext : ""); a.target = "_blank"; a.rel = "noopener noreferrer"; links.append(a);
    }
    body.append(links);
  }
  body.append(el("h3", "Screenshots"));
  const shots = el("div", undefined, "proof-row");
  for (const p of data.proofs) {
    if (p.has_image) shots.append(proofThumb(reference, p.id, (src, n) => showLarge(src, n, reference)));
    else shots.append(el("small", p.deleted ? "(screenshot removed after 30 days)" : "Text from Telegram: " + (p.caption || "—")));
  }
  if (!data.proofs.length) shots.append(el("small", "None sent. Customers send screenshots to Mr. Charm with the reference."));
  body.append(shots);
  if (data.history.length) {
    body.append(el("h3", "This customer's other invoices"));
    body.append(el("p", data.history.map((h) => h.reference + " · " + h.plan_name + " · " + (h.amount_hidden ? "" : money(h.amount_cents, h.currency) + " · ") + (ORDER_STATUS[h.status] || h.status)).join("\n"), "muted"));
  }
  // Undo: a payment rejected by mistake goes back to "needs checking"; the owner can reverse an approval.
  if (o.status === "rejected") body.append(el("h3", "Rejected by mistake?"), button("Reopen for checking", async () => { await api("/admin/orders/" + reference + "/reopen", "POST", {}); await saved(reference + " is back in Needs checking."); }));
  if (o.status === "approved" && admin.is_owner) {
    body.append(el("h3", "Reverse this payment"), el("p", "Use this if the money was pulled back (chargeback), refunded, or approved by mistake. The plan time it added is taken back.", "muted"));
    const reverse = form(body, async (f) => {
      await api("/admin/orders/" + reference + "/reverse", "POST", { reason: f.elements.reason.value });
      await saved(reference + " reversed. The time it added was removed.");
    });
    field(reverse, "Reason (kept in the history)", "reason", "", "text", { required: true, minLength: 3, maxLength: 300, placeholder: "Chargeback from the bank" });
    const row = el("div", undefined, "form-actions"), b = el("button", "Reverse payment", "danger"); b.type = "submit"; row.append(b); reverse.append(row);
  }
  if (!["open", "submitted", "expired"].includes(o.status)) return;
  body.append(el("h3", "Approve"));
  const approve = form(body, async (f) => {
    await api("/admin/orders/" + reference + "/approve", "POST", { confirmed: f.elements.confirmed.checked, note: f.elements.note.value });
    forgetProofImages(); await saved(reference + " approved. The plan is on and the customer was told.");
  });
  const confirm = check(approve, o.amount_hidden ? "The owner confirmed this payment arrived in their account. I am not going by the screenshot alone."
    : `I opened my ${o.method_name} account and saw ${money(o.amount_cents, o.currency)} arrive. I am not going by the screenshot alone.`, "confirmed");
  confirm.required = true;
  field(approve, "Note (only admins see it)", "note", "", "text", { maxLength: 300 });
  submit(approve, "Approve and turn the plan on");
  body.append(el("h3", "Reject"));
  const reject = form(body, async (f) => {
    await api("/admin/orders/" + reference + "/reject", "POST", { reason: f.elements.reason.value });
    forgetProofImages(); await saved(reference + " rejected. The customer was told the reason.");
  });
  field(reject, "Reason the customer will see", "reason", "", "text", { required: true, minLength: 3, maxLength: 300, placeholder: "No payment arrived with this reference." });
  const row = el("div", undefined, "form-actions"), rejectButton = el("button", "Reject", "danger"); rejectButton.type = "submit"; row.append(rejectButton); reject.append(row);
}

async function paymentMethods(body, ticket) {
  const data = await api("/admin/payment-methods"); if (ticket !== generation) return;
  body.append(el("p", "These show on the customer's invoice. Put the exact details they pay to (wallet address, Revtag, email). Customers add their invoice reference to the payment note.", "muted"));
  if (admin.is_owner) body.append(button("Add a way to pay", () => methodDialog(null, data.kinds), "primary"));
  table(body, ["Name", "Kind", "Customer sees", "Status", ""], data.methods, (m) => [cell(m.name, m.instructions), METHOD_KIND_TEXT[m.kind] || m.kind, cell(m.details || "—"),
    badge(m.active ? "active" : "disabled"), admin.is_owner ? button("Edit", () => methodDialog(m, data.kinds)) : "—"]);
}

function methodDialog(m, kinds) {
  const body = openDialog(m ? "Edit " + m.name : "Add a way to pay", "Turning one off hides it from new invoices; existing invoices keep it.");
  const f = form(body, async () => {
    const payload = { name: f.elements.name.value, kind: f.elements.kind.value, details: f.elements.details.value, instructions: instructions.value, sort: Number(f.elements.sort.value || 0), active: f.elements.active.checked };
    if (m) await api("/admin/payment-methods/" + m.id, "PUT", payload); else await api("/admin/payment-methods", "POST", payload);
    await saved("Way to pay saved.");
  });
  field(f, "Name customers see", "name", m?.name || "", "text", { required: true, maxLength: 60, placeholder: "Skrill" });
  select(f, "Kind", "kind", kinds.map((k) => [k, METHOD_KIND_TEXT[k] || k]), m?.kind || "manual");
  field(f, "Pay to (shown on the invoice)", "details", m?.details || "", "text", { maxLength: 500, placeholder: "payments@yourbusiness.com" });
  const label = el("label", "Instructions (optional)"), instructions = el("textarea"); instructions.rows = 4; instructions.maxLength = 1000; instructions.value = m?.instructions || "";
  instructions.placeholder = "Send the exact amount. Put your invoice reference in the note."; label.append(instructions); f.append(label);
  field(f, "Order in the list (0 = first)", "sort", m?.sort ?? 0, "number", { min: 0, max: 999 });
  check(f, "Customers can choose this", "active", m ? m.active : true);
  submit(f, "Save");
}
