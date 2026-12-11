// Downloadable copies of a customer's invoice: PDF, PNG, SVG, a web page
// (HTML) and plain text. No libraries: the PDF is written by hand with the
// standard Helvetica fonts, and the PNG is drawn with a small built-in pixel
// font and compressed with the platform's own deflate. Every format comes
// from the same layout, so they all show the same thing.
//
// Once a payment is approved the same link gives a RECEIPT instead.

export const FORMATS = {
  pdf: { type: "application/pdf", label: "PDF", note: "To print or keep" },
  png: { type: "image/png", label: "PNG image", note: "For your phone's photos" },
  svg: { type: "image/svg+xml", label: "SVG image", note: "Sharp at any size" },
  html: { type: "text/html; charset=utf-8", label: "Web page", note: "Opens in any browser, prints well" },
  txt: { type: "text/plain; charset=utf-8", label: "Plain text", note: "Easy to copy from" },
};

const W = 720, M = 40;
const COLORS = {
  white: "#ffffff", band: "#2b1437", ink: "#1d162a", muted: "#6b5a80", accent: "#8143b0", rule: "#d8c8ec",
  green: "#16a34a", amber: "#b45309", red: "#e11d48", gray: "#6b7280", panel: "#f3ecfb", lavender: "#e5d8fa",
};
const STATUS = {
  open: ["UNPAID", "amber"], submitted: ["PAYMENT BEING CHECKED", "amber"], approved: ["PAID", "green"],
  rejected: ["PAYMENT NOT CONFIRMED", "red"], expired: ["EXPIRED", "gray"], canceled: ["CANCELED", "gray"], reversed: ["PAYMENT REVERSED", "red"],
};

/* ---------------- The invoice, in words ---------------- */

const when = (at) => at ? new Date(Number(at) * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "";
export const moneyText = (cents, currency = "USD") => (currency === "USD" ? "$" : currency + " ") + (Number(cents) / 100).toFixed(2);

/** Everything an invoice copy says. */
export function invoiceModel(order, extra = {}) {
  const paid = order.status === "approved";
  const [statusText, statusColor] = STATUS[order.status] || STATUS.open;
  const facts = [["Reference", order.reference], ["Issued", when(order.created_at)]];
  if (order.status === "open") facts.push(["Pay by", when(order.expires_at)]);
  if (paid) facts.push(["Paid on", when(order.decided_at)]);
  facts.push(["Billed to", extra.username || "Charming MediaLab customer"]);
  if (extra.accountCode) facts.push(["Account code", extra.accountCode]);
  if (order.txn_id) facts.push(["Transaction ID", order.txn_id]);
  if (order.discount_code) facts.push(["Discount", `${order.discount_code}, was ${moneyText(order.original_cents, order.currency)}`]);
  const proofLink = extra.botUsername ? `t.me/${extra.botUsername}?start=${order.reference}` : null;
  const sections = [];
  if (!paid && ["open", "submitted"].includes(order.status)) {
    sections.push({ title: "How to pay", lines: [
      `Pay with: ${order.method_name}`,
      ...(order.method_details ? [{ strong: order.method_details }] : []),
      ...(order.method_instructions ? [order.method_instructions] : []),
      `Put your reference ${order.reference} in the payment note.`,
    ] });
    sections.push({ title: "After you pay", lines: [
      "1. In the app, open this invoice and type the transaction ID.",
      proofLink ? `2. Or send a screenshot of the payment to Mr. Charm: ${proofLink}` : "2. Or send a screenshot of the payment to Mr. Charm on Telegram, with this reference.",
      "An admin checks that the money arrived, then your plan starts.",
    ] });
  } else if (paid) {
    sections.push({ title: "Thank you", lines: [`Your payment by ${order.method_name} was received and your plan is active. Keep this receipt for your records.`] });
  } else if (order.status === "reversed") {
    sections.push({ title: "Payment reversed", lines: ["This payment was reversed or refunded, so the plan time it added was removed.", "Contact an Admin in the Charming MediaLab group if you have questions."] });
  } else if (order.status === "rejected") {
    sections.push({ title: "Payment not confirmed", lines: [order.decision_note ? "Reason: " + order.decision_note : "Contact an Admin for details.", "Contact an Admin in the Charming MediaLab group if you think this is a mistake."] });
  } else {
    sections.push({ title: "This invoice is closed", lines: ["Make a new invoice in the app (Settings, Plans & Upgrade, Pay for a plan) if you still want to pay."] });
  }
  return {
    kind: paid ? "RECEIPT" : "INVOICE", reference: order.reference, statusText, statusColor, facts,
    item: `${order.plan_name} plan, ${order.months} months`, amount: moneyText(order.amount_cents, order.currency),
    sections: [...sections, ...(extra.contact && (extra.contact.whatsapp_url || extra.contact.telegram_url) ? [{ title: "Questions? Message us directly", lines: [
      ...(extra.contact.whatsapp_url ? ["WhatsApp: " + extra.contact.whatsapp_url.replace(/^https:\/\//, "")] : []),
      ...(extra.contact.telegram_url ? ["Telegram: " + extra.contact.telegram_url.replace(/^https:\/\//, "")] : []),
    ] }] : [])],
    footer: "Charming MediaLab. Payments are checked by a person before a plan starts.",
  };
}

/* ---------------- Text helpers ---------------- */

/** Plain ASCII for the PDF fonts and the pixel font. */
export function ascii(text) {
  return String(text ?? "").replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-")
    .replace(/…/g, "...").replace(/·/g, "-").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\x20-\x7E]/g, "?");
}
export function wrap(text, width) {
  const out = [];
  for (const para of String(text).split("\n")) {
    let line = "";
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (word.length > width) { if (line) { out.push(line); line = ""; } out.push(word.slice(0, width)); word = word.slice(width); }
      if (!line) line = word; else if ((line + " " + word).length <= width) line += " " + word; else { out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}
const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/* ---------------- One layout for PNG, SVG and PDF ---------------- */

// Text sizes are pixel-font scales: a character is 6*scale wide and 7*scale tall.
// PDF and SVG use real fonts, so their lines can hold more characters (about 7.4px each at body size).
let charW = 12;
const CHARS = (scale) => Math.floor((W - 2 * M) / (scale === 2 ? charW : 6 * scale));
const VALUE_X = 240;

/** Shapes to draw, top to bottom, plus the page height. */
export function layout(model, opts = {}) {
  charW = opts.vector ? 7.4 : 12;
  const ops = [];
  const text = (x, y, str, scale, color, opts = {}) => ops.push({ t: "text", x, y, str: ascii(str), scale, color, bold: !!opts.bold, align: opts.align || "left" });
  ops.push({ t: "rect", x: 0, y: 0, w: W, h: 112, color: "band" });
  text(M, 28, "Charming MediaLab", 3, "white", { bold: true });
  text(W - M, 26, model.kind, 4, "white", { bold: true, align: "right" });
  text(M, 76, model.kind === "RECEIPT" ? "Thank you for your payment" : "Live TV, Video OnDemand and more", 2, "lavender");
  let y = 136;
  const stampW = model.statusText.length * 12 + 28;
  ops.push({ t: "rect", x: W - M - stampW, y: y - 6, w: stampW, h: 28, color: model.statusColor });
  text(W - M - stampW / 2, y, model.statusText, 2, "white", { bold: true, align: "center" });
  for (const [label, value] of model.facts) {
    text(M, y, label, 2, "muted");
    const lines = wrap(ascii(value), Math.floor((W - M - VALUE_X - (y < 170 ? stampW + 12 : 0)) / charW));
    for (const line of lines) { text(VALUE_X, y, line, 2, "ink", { bold: label === "Reference" }); y += 24; }
  }
  y += 8; ops.push({ t: "line", x1: M, y1: y, x2: W - M, y2: y, color: "rule" }); y += 16;
  text(M, y, "Item", 2, "muted"); text(W - M, y, "Amount", 2, "muted", { align: "right" }); y += 28;
  for (const line of wrap(ascii(model.item), CHARS(2) - 12)) { text(M, y, line, 2, "ink"); y += 24; }
  text(W - M, y - 24, model.amount, 2, "ink", { align: "right" });
  y += 4; ops.push({ t: "line", x1: M, y1: y, x2: W - M, y2: y, color: "rule" }); y += 16;
  ops.push({ t: "rect", x: M, y: y - 8, w: W - 2 * M, h: 40, color: "panel" });
  text(M + 14, y + 2, "Total", 3, "ink", { bold: true }); text(W - M - 14, y + 2, model.amount, 3, "accent", { bold: true, align: "right" }); y += 56;
  for (const section of model.sections) {
    text(M, y, section.title, 2, "accent", { bold: true }); y += 28;
    for (const entry of section.lines) {
      const strong = typeof entry === "object";
      for (const line of wrap(ascii(strong ? entry.strong : entry), CHARS(2))) { text(M, y, line, 2, "ink", { bold: strong }); y += 22; }
      y += 4;
    }
    y += 12;
  }
  ops.push({ t: "line", x1: M, y1: y, x2: W - M, y2: y, color: "rule" }); y += 14;
  for (const line of wrap(ascii(model.footer), CHARS(2))) { text(M, y, line, 2, "muted"); y += 22; }
  return { ops, height: y + M - 10 };
}

/* ---------------- Plain text ---------------- */

export function renderText(model) {
  const rule = "-".repeat(44);
  const out = ["CHARMING MEDIALAB " + model.kind, rule, "Status: " + model.statusText, ...model.facts.map(([k, v]) => `${k}: ${v}`), rule,
    `${model.item}`, `Total: ${model.amount}`, rule];
  for (const s of model.sections) { out.push(s.title.toUpperCase()); for (const l of s.lines) out.push(...wrap(typeof l === "object" ? l.strong : l, 70)); out.push(""); }
  out.push(rule, model.footer, "");
  return out.join("\r\n");
}

/* ---------------- Web page ---------------- */

export function renderHtml(model, page = null) {
  const facts = model.facts.map(([k, v]) => `<tr><th>${xml(k)}</th><td>${xml(v)}</td></tr>`).join("");
  const sections = model.sections.map((s) => `<h2>${xml(s.title)}</h2>${s.lines.map((l) => typeof l === "object" ? `<p class="strong">${xml(l.strong)}</p>` : `<p>${xml(l)}</p>`).join("")}`).join("");
  const downloads = page ? `<nav class="downloads" aria-label="Download a copy"><p>Download a copy of this ${model.kind.toLowerCase()}:</p>${
    page.links.map((l) => `<a href="${xml(l.href)}" download><strong>${xml(l.label)}</strong><span>${xml(l.note)}</span></a>`).join("")}</nav>` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Charming MediaLab ${xml(model.kind.toLowerCase())} ${xml(model.reference)}</title>
<style>
body{margin:0;background:#160634;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Helvetica,Arial,sans-serif;color:${COLORS.ink}}
main{max-width:720px;margin:24px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 20px 60px #0007}
header{background:${COLORS.band};color:#fff;padding:24px 32px;display:flex;justify-content:space-between;align-items:flex-start;gap:16px}
header h1{margin:0;font-size:22px}header .kind{font-size:26px;font-weight:800;letter-spacing:.06em}header p{margin:6px 0 0;color:${COLORS.lavender}}
.body{padding:24px 32px}.stamp{display:inline-block;color:#fff;font-weight:700;border-radius:8px;padding:4px 12px;background:${COLORS[model.statusColor]}}
table{border-collapse:collapse;margin:14px 0;width:100%}th{text-align:left;color:${COLORS.muted};font-weight:500;padding:4px 16px 4px 0;width:150px;vertical-align:top}td{padding:4px 0;overflow-wrap:anywhere}
.item{display:flex;justify-content:space-between;border-top:1px solid ${COLORS.rule};border-bottom:1px solid ${COLORS.rule};padding:12px 0;margin-top:8px}
.total{display:flex;justify-content:space-between;background:${COLORS.panel};border-radius:10px;padding:12px 14px;margin:14px 0;font-size:20px;font-weight:800}.total span:last-child{color:${COLORS.accent}}
h2{color:${COLORS.accent};font-size:16px;margin:22px 0 6px}p{margin:4px 0}.strong{font-weight:700;overflow-wrap:anywhere}footer{color:${COLORS.muted};border-top:1px solid ${COLORS.rule};margin-top:22px;padding-top:12px;font-size:13px}
.downloads{max-width:720px;margin:24px auto 0;color:#fff;padding:0 8px}.downloads p{margin:0 0 10px;font-weight:600}
.downloads a{display:inline-flex;flex-direction:column;margin:0 8px 8px 0;padding:10px 14px;border-radius:12px;border:2px solid rgba(226,190,255,.4);background:rgba(150,90,235,.25);color:#fff;text-decoration:none;min-width:130px}
.downloads a span{font-size:12px;color:${COLORS.lavender}}.downloads a:focus,.downloads a:hover{background:rgba(178,70,255,.62);border-color:#fff}
@media print{body{background:#fff}main{box-shadow:none;margin:0;max-width:none}.downloads{display:none}}
</style></head><body>${downloads}<main><header><div><h1>Charming MediaLab</h1><p>${model.kind === "RECEIPT" ? "Thank you for your payment" : "Live TV, Video OnDemand and more"}</p></div><div class="kind">${xml(model.kind)}</div></header>
<div class="body"><span class="stamp">${xml(model.statusText)}</span><table>${facts}</table>
<div class="item"><span>${xml(model.item)}</span><span>${xml(model.amount)}</span></div><div class="total"><span>Total</span><span>${xml(model.amount)}</span></div>
${sections}<footer>${xml(model.footer)}</footer></div></main></body></html>`;
}

/* ---------------- SVG ---------------- */

const fontPx = (scale) => ({ 2: 14, 3: 21, 4: 28 }[scale] || 7 * scale);

export function renderSvg(model) {
  const { ops, height } = layout(model, { vector: true });
  const body = ops.map((o) => {
    if (o.t === "rect") return `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="${o.y === 0 ? 0 : 8}" fill="${COLORS[o.color]}"/>`;
    if (o.t === "line") return `<line x1="${o.x1}" y1="${o.y1}" x2="${o.x2}" y2="${o.y2}" stroke="${COLORS[o.color]}" stroke-width="1.5"/>`;
    const anchor = o.align === "right" ? "end" : o.align === "center" ? "middle" : "start";
    return `<text x="${o.x}" y="${o.y + 7 * o.scale}" font-size="${fontPx(o.scale)}" fill="${COLORS[o.color]}"${o.bold ? ' font-weight="bold"' : ""} text-anchor="${anchor}">${xml(o.str)}</text>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" font-family="Helvetica, Arial, sans-serif">\n<title>Charming MediaLab ${xml(model.kind.toLowerCase())} ${xml(model.reference)}</title>\n<rect width="100%" height="100%" fill="#ffffff"/>\n${body}\n</svg>\n`;
}

/* ---------------- PDF ---------------- */

// Helvetica widths (per 1000) for the characters that get right-aligned or centred.
const HELV = { " ": 278, "$": 556, ".": 278, ",": 278, "-": 333, ":": 278, A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, Y: 667, Z: 611 };
const HELV_BOLD = { ...HELV, " ": 278, ".": 278, "$": 556, A: 722, B: 722, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, K: 722, L: 611, M: 833, N: 722, O: 778, P: 667, R: 722, S: 667, T: 611, U: 722, Y: 667 };
const width = (str, size, bold) => [...str].reduce((n, c) => n + ((bold ? HELV_BOLD : HELV)[c] ?? 556), 0) * size / 1000;
const rgb = (hex) => [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).join(" ");
const pdfString = (s) => "(" + s.replace(/[\\()]/g, (c) => "\\" + c) + ")";

export function renderPdf(model) {
  const { ops, height } = layout(model, { vector: true });
  const PW = 595, PH = 842, k = Math.min(PW / W, PH / height);
  const X = (x) => (x * k).toFixed(2), Y = (y) => (PH - y * k).toFixed(2);
  const out = [];
  for (const o of ops) {
    if (o.t === "rect") out.push(`${rgb(COLORS[o.color])} rg ${X(o.x)} ${Y(o.y + o.h)} ${(o.w * k).toFixed(2)} ${(o.h * k).toFixed(2)} re f`);
    else if (o.t === "line") out.push(`${rgb(COLORS[o.color])} RG 0.8 w ${X(o.x1)} ${Y(o.y1)} m ${X(o.x2)} ${Y(o.y2)} l S`);
    else {
      const size = fontPx(o.scale) * k, w = width(o.str, size, o.bold);
      const x = o.align === "right" ? o.x * k - w : o.align === "center" ? o.x * k - w / 2 : o.x * k;
      out.push(`BT /${o.bold ? "F2" : "F1"} ${size.toFixed(2)} Tf ${rgb(COLORS[o.color])} rg ${x.toFixed(2)} ${Y(o.y + 7 * o.scale)} Td ${pdfString(o.str)} Tj ET`);
    }
  }
  const content = out.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    `<< /Title ${pdfString(ascii("Charming MediaLab " + model.kind.toLowerCase() + " " + model.reference))} /Producer (Charming MediaLab) >>`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf); // all ASCII, so one byte per character
}

/* ---------------- PNG ---------------- */

// A 5x7 pixel font for printable ASCII (space to ~), 7 rows of 5 pixels each.
const GLYPHS = [
  "..... ..... ..... ..... ..... ..... .....", "..#.. ..#.. ..#.. ..#.. ..... ..... ..#..", ".#.#. .#.#. .#.#. ..... ..... ..... .....",
  ".#.#. .#.#. ##### .#.#. ##### .#.#. .#.#.", "..#.. .#### #.#.. .###. ..#.# ####. ..#..", "##... ##..# ...#. ..#.. .#... #..## ...##",
  ".##.. #..#. #.#.. .#... #.#.# #..#. .##.#", "..#.. ..#.. .#... ..... ..... ..... .....", "...#. ..#.. .#... .#... .#... ..#.. ...#.",
  ".#... ..#.. ...#. ...#. ...#. ..#.. .#...", "..... ..#.. #.#.# .###. #.#.# ..#.. .....", "..... ..#.. ..#.. ##### ..#.. ..#.. .....",
  "..... ..... ..... ..... .##.. ..#.. .#...", "..... ..... ..... ##### ..... ..... .....", "..... ..... ..... ..... ..... .##.. .##..",
  "..... ....# ...#. ..#.. .#... #.... .....", ".###. #...# #..## #.#.# ##..# #...# .###.", "..#.. .##.. ..#.. ..#.. ..#.. ..#.. .###.",
  ".###. #...# ....# ...#. ..#.. .#... #####", "##### ...#. ..#.. ...#. ....# #...# .###.", "...#. ..##. .#.#. #..#. ##### ...#. ...#.",
  "##### #.... ####. ....# ....# #...# .###.", "..##. .#... #.... ####. #...# #...# .###.", "##### ....# ...#. ..#.. .#... .#... .#...",
  ".###. #...# #...# .###. #...# #...# .###.", ".###. #...# #...# .#### ....# ...#. .##..", "..... .##.. .##.. ..... .##.. .##.. .....",
  "..... .##.. .##.. ..... .##.. ..#.. .#...", "...#. ..#.. .#... #.... .#... ..#.. ...#.", "..... ..... ##### ..... ##### ..... .....",
  ".#... ..#.. ...#. ....# ...#. ..#.. .#...", ".###. #...# ....# ...#. ..#.. ..... ..#..", ".###. #...# ....# .##.# #.#.# #.#.# .###.",
  ".###. #...# #...# #...# ##### #...# #...#", "####. #...# #...# ####. #...# #...# ####.", ".###. #...# #.... #.... #.... #...# .###.",
  "###.. #..#. #...# #...# #...# #..#. ###..", "##### #.... #.... ####. #.... #.... #####", "##### #.... #.... ####. #.... #.... #....",
  ".###. #...# #.... #.### #...# #...# .####", "#...# #...# #...# ##### #...# #...# #...#", ".###. ..#.. ..#.. ..#.. ..#.. ..#.. .###.",
  "..### ...#. ...#. ...#. ...#. #..#. .##..", "#...# #..#. #.#.. ##... #.#.. #..#. #...#", "#.... #.... #.... #.... #.... #.... #####",
  "#...# ##.## #.#.# #.#.# #...# #...# #...#", "#...# #...# ##..# #.#.# #..## #...# #...#", ".###. #...# #...# #...# #...# #...# .###.",
  "####. #...# #...# ####. #.... #.... #....", ".###. #...# #...# #...# #.#.# #..#. .##.#", "####. #...# #...# ####. #.#.. #..#. #...#",
  ".#### #.... #.... .###. ....# ....# ####.", "##### ..#.. ..#.. ..#.. ..#.. ..#.. ..#..", "#...# #...# #...# #...# #...# #...# .###.",
  "#...# #...# #...# #...# #...# .#.#. ..#..", "#...# #...# #...# #.#.# #.#.# #.#.# .#.#.", "#...# #...# .#.#. ..#.. .#.#. #...# #...#",
  "#...# #...# #...# .#.#. ..#.. ..#.. ..#..", "##### ....# ...#. ..#.. .#... #.... #####", ".###. .#... .#... .#... .#... .#... .###.",
  "..... #.... .#... ..#.. ...#. ....# .....", ".###. ...#. ...#. ...#. ...#. ...#. .###.", "..#.. .#.#. #...# ..... ..... ..... .....",
  "..... ..... ..... ..... ..... ..... #####", ".#... ..#.. ...#. ..... ..... ..... .....", "..... ..... .###. ....# .#### #...# .####",
  "#.... #.... #.##. ##..# #...# #...# ####.", "..... ..... .###. #.... #.... #...# .###.", "....# ....# .##.# #..## #...# #...# .####",
  "..... ..... .###. #...# ##### #.... .###.", "..##. .#..# .#... ###.. .#... .#... .#...", "..... .#### #...# #...# .#### ....# .###.",
  "#.... #.... #.##. ##..# #...# #...# #...#", "..#.. ..... .##.. ..#.. ..#.. ..#.. .###.", "...#. ..... ..##. ...#. ...#. #..#. .##..",
  ".#... .#... .#..# .#.#. .##.. .#.#. .#..#", ".##.. ..#.. ..#.. ..#.. ..#.. ..#.. .###.", "..... ..... ##.#. #.#.# #.#.# #...# #...#",
  "..... ..... #.##. ##..# #...# #...# #...#", "..... ..... .###. #...# #...# #...# .###.", "..... ..... ####. #...# ####. #.... #....",
  "..... ..... .##.# #..## .#### ....# ....#", "..... ..... #.##. ##..# #.... #.... #....", "..... ..... .###. #.... .###. ....# ####.",
  ".#... .#... ###.. .#... .#... .#..# ..##.", "..... ..... #...# #...# #...# #..## .##.#", "..... ..... #...# #...# #...# .#.#. ..#..",
  "..... ..... #...# #...# #.#.# #.#.# .#.#.", "..... ..... #...# .#.#. ..#.. .#.#. #...#", "..... ..... #...# #...# .#### ....# .###.",
  "..... ..... ##### ...#. ..#.. .#... #####", "...#. ..#.. ..#.. .#... ..#.. ..#.. ...#.", "..#.. ..#.. ..#.. ..#.. ..#.. ..#.. ..#..",
  ".#... ..#.. ..#.. ...#. ..#.. ..#.. .#...", "..... ..... .#... #.#.# ...#. ..... .....",
].map((g) => g.split(" "));
// Letters that drop below the line get two extra rows (9 rows tall).
const DESCENDERS = {
  g: "..... ..... .#### #...# #...# #...# .#### ....# .###.", j: "...#. ..... ..##. ...#. ...#. ...#. ...#. #..#. .##..",
  p: "..... ..... ####. #...# #...# #...# ####. #.... #....", q: "..... ..... .#### #...# #...# #...# .#### ....# ....#",
  y: "..... ..... #...# #...# #...# #...# .#### ....# .###.",
};
for (const [ch, rows] of Object.entries(DESCENDERS)) GLYPHS[ch.charCodeAt(0) - 32] = rows.split(" ");
export const glyph = (ch) => GLYPHS[ch.charCodeAt(0) - 32] || GLYPHS[31];

const PALETTE = Object.keys(COLORS);
let crcTable = null;
function crc32(bytes) {
  if (!crcTable) crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Draws the layout into palette pixels (one byte per pixel). */
export function rasterize(model) {
  const { ops, height } = layout(model);
  const H = Math.ceil(height), px = new Uint8Array(W * H); // 0 = white
  const fill = (x, y, w, h, c) => { for (let r = Math.max(0, y); r < Math.min(H, y + h); r++) px.fill(c, r * W + Math.max(0, x), r * W + Math.min(W, x + w)); };
  for (const o of ops) {
    const c = PALETTE.indexOf(o.color);
    if (o.t === "rect") fill(Math.round(o.x), Math.round(o.y), Math.round(o.w), Math.round(o.h), c);
    else if (o.t === "line") fill(o.x1, Math.round(o.y1), o.x2 - o.x1, 2, c);
    else {
      const s = o.scale, w = o.str.length * 6 * s - s;
      let x = Math.round(o.align === "right" ? o.x - w : o.align === "center" ? o.x - w / 2 : o.x);
      for (const ch of o.str) {
        const g = glyph(ch);
        for (let r = 0; r < g.length; r++) for (let col = 0; col < 5; col++) if (g[r][col] === "#") fill(x + col * s, o.y + r * s, s + (o.bold ? 1 : 0), s, c);
        x += 6 * s;
      }
    }
  }
  return { pixels: px, width: W, height: H };
}

export async function renderPng(model) {
  const { pixels, width: w, height: h } = rasterize(model);
  const raw = new Uint8Array((w + 1) * h);
  for (let y = 0; y < h; y++) raw.set(pixels.subarray(y * w, (y + 1) * w), y * (w + 1) + 1); // filter byte 0 = none
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0, w); view.setUint32(4, h); header[8] = 8; header[9] = 3; // 8-bit, palette
  const palette = new Uint8Array(PALETTE.flatMap((name) => [1, 3, 5].map((i) => parseInt(COLORS[name].slice(i, i + 2), 16))));
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("PLTE", palette), chunk("IDAT", await deflate(raw)), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** The file for one format, ready to send. */
export async function renderInvoice(format, model, page) {
  if (format === "pdf") return renderPdf(model);
  if (format === "png") return renderPng(model);
  if (format === "svg") return renderSvg(model);
  if (format === "txt") return renderText(model);
  return renderHtml(model, page);
}
