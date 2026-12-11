// Table reports as PDF (A4 landscape, several pages), for the admin panel:
// payments lists, all paid accounts, recent or unlimited accounts. Written by
// hand with the standard Helvetica fonts, like the invoice PDF; no libraries.

import { ascii } from "./invoice-docs.js";

const PW = 842, PH = 595, M = 36; // A4 landscape, points
// Rows are measured from the top of the page: a row runs from y to y + ROW and
// its text sits on a baseline near the bottom, with the divider line under it.
const ROW = 14.5, HEAD = 90, FOOT = 26, SIZE = 8;
const HELV = { " ": 278, "!": 278, "\"": 355, "#": 556, "$": 556, "%": 889, "&": 667, "'": 191, "(": 333, ")": 333, "*": 389, "+": 584, ",": 278, "-": 333, ".": 278, "/": 278,
  ":": 278, ";": 278, "<": 584, "=": 584, ">": 584, "?": 556, "@": 1015, "I": 278, "J": 500, "M": 833, "W": 944, "f": 278, "i": 222, "j": 222, "l": 222, "m": 833, "r": 333, "t": 278, "w": 722 };
const charWidth = (c) => HELV[c] ?? (/[A-Z]/.test(c) ? 667 : /[0-9]/.test(c) ? 556 : 500);
const textWidth = (s, size, bold) => [...s].reduce((n, c) => n + charWidth(c), 0) * size / 1000 * (bold ? 1.05 : 1);
const pdfString = (s) => "(" + s.replace(/[\\()]/g, (c) => "\\" + c) + ")";

/** Shortens text with "..." so it fits a column. */
function fit(text, width, size, bold) {
  let s = ascii(text);
  if (textWidth(s, size, bold) <= width) return s;
  while (s.length > 1 && textWidth(s + "...", size, bold) > width) s = s.slice(0, -1);
  return s + "...";
}

/**
 * columns: [{ label, width (share of the page width), align: "left"|"right" }]
 * rows: arrays of text, one per column. totals: optional last row in bold.
 */
export function renderTablePdf({ title, subtitle = "", columns, rows, totals = null, generated = new Date() }) {
  const usable = PW - 2 * M, share = columns.reduce((n, c) => n + c.width, 0);
  const cols = columns.map((c, i, all) => ({ ...c, w: usable * c.width / share, x: M + all.slice(0, i).reduce((n, p) => n + usable * p.width / share, 0) }));
  const perPage = Math.max(1, Math.floor((PH - HEAD - ROW - FOOT) / ROW));
  const body = [...rows, ...(totals ? [totals] : [])];
  const pageCount = Math.max(1, Math.ceil(body.length / perPage));
  const pages = [];
  const when = generated.toISOString().slice(0, 16).replace("T", " ") + " UTC";
  for (let p = 0; p < pageCount; p++) {
    const ops = [];
    const text = (x, y, s, size, bold, color = "0.114 0.086 0.165") => ops.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${color} rg ${x.toFixed(2)} ${(PH - y).toFixed(2)} Td ${pdfString(s)} Tj ET`);
    ops.push(`0.169 0.078 0.216 rg 0 ${PH - 64} ${PW} 64 re f`);
    text(M, 30, "Charming MediaLab", 16, true, "1 1 1");
    text(M, 50, fit(title, 520, 11, false), 11, false, "0.898 0.847 0.980");
    const right = `Page ${p + 1} of ${pageCount}`;
    text(PW - M - textWidth(right, 10, false), 30, right, 10, false, "1 1 1");
    text(PW - M - textWidth(when, 9, false), 48, when, 9, false, "0.898 0.847 0.980");
    if (subtitle) text(M, 80, fit(subtitle, usable, 9, false), 9, false, "0.420 0.353 0.502");
    // Column headings.
    let y = HEAD;
    const band = (top) => ops.push(`0.953 0.925 0.984 rg ${M} ${(PH - top - ROW).toFixed(2)} ${usable} ${ROW} re f`);
    const baseline = (top) => top + ROW - 4.2;
    band(y);
    for (const c of cols) {
      const s = fit(c.label, c.w - 8, SIZE, true);
      text(c.align === "right" ? c.x + c.w - 4 - textWidth(s, SIZE, true) : c.x + 4, baseline(y), s, SIZE, true, "0.420 0.353 0.502");
    }
    y += ROW;
    const slice = body.slice(p * perPage, (p + 1) * perPage);
    slice.forEach((row, i) => {
      const isTotal = totals && p * perPage + i === body.length - 1;
      if (isTotal) band(y);
      ops.push(`0.847 0.784 0.925 RG 0.4 w ${M} ${(PH - y - ROW).toFixed(2)} m ${PW - M} ${(PH - y - ROW).toFixed(2)} l S`);
      cols.forEach((c, k) => {
        const s = fit(String(row[k] ?? ""), c.w - 8, SIZE, isTotal);
        text(c.align === "right" ? c.x + c.w - 4 - textWidth(s, SIZE, isTotal) : c.x + 4, baseline(y), s, SIZE, isTotal);
      });
      y += ROW;
    });
    if (!body.length) text(M, y + 14, "Nothing to show.", 10, false, "0.420 0.353 0.502");
    text(M, PH - 14, "Private: contains customer details. Keep it safe.", 8, false, "0.420 0.353 0.502");
    pages.push(ops.join("\n"));
  }
  // Objects: 1 catalog, 2 pages, 3 F1, 4 F2, 5 info, then (page, content) pairs.
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", null,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    `<< /Title ${pdfString(ascii("Charming MediaLab - " + title))} /Producer (Charming MediaLab) >>`];
  const kids = [];
  pages.forEach((content) => {
    const pageNo = objects.length + 1;
    kids.push(`${pageNo} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageNo + 1} 0 R >>`);
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`;
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

export function pdfResponse(bytes, filename) {
  return new Response(bytes, { headers: { "Content-Type": "application/pdf", "Cache-Control": "private, no-store", "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff", "Content-Disposition": `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "-")}"` } });
}
