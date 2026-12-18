/**
 * Pay with a reference: invoices made on the Pay for a plan screen. The
 * account service gives each invoice a reference unique to the customer
 * (CM-<account code>-<invoice code>); the customer pays outside the app, then
 * sends the transaction ID here or a screenshot to Mr. Charm. A person checks
 * the money arrived before the plan turns on.
 */
import { sanitizeEntitlements, type PlanSummary } from "./entitlements.ts";

export type OrderStatus = "open" | "submitted" | "approved" | "rejected" | "expired" | "canceled" | "reversed";
const STATUSES: OrderStatus[] = ["open", "submitted", "approved", "rejected", "expired", "canceled", "reversed"];

export type PayMethod = { id: string; name: string; kind: string; details: string; instructions: string };
export type Order = {
  reference: string;
  /** plan, or invite: an extra Family & Friend invite (package_id). */
  kind: "plan" | "invite";
  package_id: string | null;
  plan_id: string;
  plan_name: string;
  months: number;
  amount_cents: number;
  currency: string;
  method_id: string;
  method_name: string;
  status: OrderStatus;
  txn_id: string | null;
  created_at: number;
  expires_at: number;
  submitted_at: number | null;
  decided_at: number | null;
  decision_note: string;
  /** Private link to the invoice copy page (no extension) on the account service. */
  download_path: string | null;
  /** A discount code used on this invoice, and the price before it. */
  discount_code: string | null;
  original_cents: number | null;
};

/** Formats offered for the downloadable copy, in the order shown. */
export const INVOICE_FORMATS = [
  { ext: "pdf", label: "PDF", note: "To print or keep" },
  { ext: "png", label: "PNG image", note: "For your photos" },
  { ext: "svg", label: "SVG image", note: "Sharp at any size" },
  { ext: "html", label: "Web page", note: "Opens in any browser" },
  { ext: "txt", label: "Plain text", note: "Easy to copy from" },
] as const;
export type InvoiceFormat = (typeof INVOICE_FORMATS)[number]["ext"];

/** Full address of the copy: the page with every format, or one file. */
export function invoiceDownloadUrl(base: string, order: Order, format?: InvoiceFormat): string | null {
  if (!order.download_path || !/^https:\/\//.test(base)) return null;
  return base.replace(/\/$/, "") + order.download_path + (format ? "." + format : "");
}
/** Direct links to the owner (WhatsApp, Telegram), shown on every invoice. */
export type ContactLinks = { whatsapp_url: string; telegram_url: string };
export type InvitePackage = { id: string; months: number; price_cents: number; currency: string; plan_name: string };
/** Extra Family & Friend invites this customer can buy now (a set number per billing cycle). */
export type InviteOffer = { per_cycle: number; remaining: number; packages: InvitePackage[]; reason: string };
export type OrdersPayload = { orders: Order[]; methods: PayMethod[]; plans: PlanSummary[]; accountCode: string; botUsername: string | null; contact: ContactLinks; invitePackages: InviteOffer };

/** Only HTTPS links on WhatsApp's or Telegram's own address are used. */
export function contactLink(value: unknown, kind: "whatsapp" | "telegram"): string {
  if (typeof value !== "string" || value.length > 300) return "";
  const hosts = kind === "whatsapp" ? ["wa.me", "api.whatsapp.com", "whatsapp.com", "www.whatsapp.com"] : ["t.me", "telegram.me"];
  try { const u = new URL(value.trim()); return u.protocol === "https:" && !u.username && !u.password && hosts.includes(u.hostname) ? u.toString() : ""; } catch { return ""; }
}

const REFERENCE = /^CM-[A-Z0-9]{4}-[A-Z0-9]{6}$/;
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const optNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function sanitizeOrder(raw: unknown): Order | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const reference = str(o.reference, 20);
  const status = STATUSES.includes(o.status as OrderStatus) ? (o.status as OrderStatus) : null;
  if (!REFERENCE.test(reference) || !status) return null;
  return {
    reference, status,
    kind: o.kind === "invite" ? "invite" : "plan",
    package_id: typeof o.package_id === "string" && /^[a-z0-9_-]{1,32}$/.test(o.package_id) ? o.package_id : null,
    plan_id: str(o.plan_id, 32), plan_name: str(o.plan_name, 80), months: num(o.months),
    amount_cents: Math.max(0, Math.round(num(o.amount_cents))), currency: str(o.currency, 3) || "USD",
    method_id: str(o.method_id, 64), method_name: str(o.method_name, 60),
    txn_id: typeof o.txn_id === "string" ? o.txn_id.slice(0, 100) : null,
    created_at: num(o.created_at), expires_at: num(o.expires_at), submitted_at: optNum(o.submitted_at), decided_at: optNum(o.decided_at),
    decision_note: str(o.decision_note, 300),
    discount_code: typeof o.discount_code === "string" && /^[A-Z0-9_-]{1,24}$/.test(o.discount_code) ? o.discount_code : null,
    original_cents: typeof o.original_cents === "number" && Number.isFinite(o.original_cents) ? Math.max(0, Math.round(o.original_cents)) : null,
    download_path: typeof o.download_path === "string" && /^\/invoice\/CM-[A-Z0-9]{4}-[A-Z0-9]{6}\/[0-9a-f]{32}$/.test(o.download_path) ? o.download_path : null,
  };
}

export function sanitizeMethod(raw: unknown): PayMethod | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const id = str(m.id, 64), name = str(m.name, 60);
  if (!id || !name) return null;
  return { id, name, kind: str(m.kind, 20) || "manual", details: str(m.details, 500), instructions: str(m.instructions, 1000) };
}

export function sanitizeOrdersPayload(raw: unknown): OrdersPayload {
  const d = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const list = <T,>(v: unknown, fn: (x: unknown) => T | null, max: number): T[] => (Array.isArray(v) ? v.map(fn).filter((x): x is T => !!x).slice(0, max) : []);
  // Reuse the plan checks from entitlements so both screens read plans the same way.
  const plans = sanitizeEntitlements({ enabled: true, status: "free", features: [], plans: d.plans, checked_at: 1 })?.plans || [];
  const bot = str(d.bot_username, 64);
  return {
    orders: list(d.orders, sanitizeOrder, 20),
    methods: list(d.methods, sanitizeMethod, 12),
    plans: plans.filter((p) => p.id !== "free" && p.months > 0),
    accountCode: /^[A-Z0-9]{4}$/.test(str(d.account_code, 4)) ? str(d.account_code, 4) : "",
    botUsername: /^[A-Za-z0-9_]{3,64}$/.test(bot) ? bot : null,
    contact: { whatsapp_url: contactLink((d.contact as any)?.whatsapp_url, "whatsapp"), telegram_url: contactLink((d.contact as any)?.telegram_url, "telegram") },
    invitePackages: sanitizeInviteOffer(d.invite_packages),
  };
}

export function sanitizeInviteOffer(raw: unknown): InviteOffer {
  const v = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const packages = (Array.isArray(v.packages) ? v.packages : []).map((p: any): InvitePackage | null => {
    if (!p || typeof p !== "object" || !/^[a-z0-9_-]{1,32}$/.test(String(p.id))) return null;
    const months = Math.floor(num(p.months)), price = Math.round(num(p.price_cents));
    return months >= 1 && months <= 60 && price >= 0 ? { id: String(p.id), months, price_cents: price, currency: str(p.currency, 3) || "USD", plan_name: str(p.plan_name, 40) } : null;
  }).filter((p): p is InvitePackage => !!p).slice(0, 8);
  return { per_cycle: Math.max(0, Math.floor(num(v.per_cycle))), remaining: Math.max(0, Math.floor(num(v.remaining))), packages, reason: str(v.reason, 200) };
}

/** Opens Mr. Charm already set up for this invoice (used for the QR code). */
export function telegramProofLink(botUsername: string | null, reference: string): string | null {
  return botUsername && REFERENCE.test(reference) ? `https://t.me/${botUsername}?start=${reference}` : null;
}

export function orderStatusText(order: Order, at = Math.floor(Date.now() / 1000)): string {
  switch (order.status) {
    case "open": return order.expires_at > at ? "Waiting for your payment" : "Expired";
    case "submitted": return "Waiting for an admin to confirm your payment";
    case "approved": return "Paid: your plan is on";
    case "rejected": return "Payment not confirmed";
    case "expired": return "Expired";
    case "reversed": return "Payment reversed: the time was removed";
    default: return "Canceled";
  }
}

/** "47 hours left", "35 minutes left". */
export function timeLeftText(expiresAt: number, at = Math.floor(Date.now() / 1000)): string {
  const s = expiresAt - at;
  if (s <= 0) return "Expired";
  if (s >= 2 * 3600) return `${Math.floor(s / 3600)} hours left`;
  return `${Math.max(1, Math.floor(s / 60))} minutes left`;
}

/** Invoices still in play come first; the newest closed ones follow. */
export function liveOrders(orders: Order[], at = Math.floor(Date.now() / 1000)): Order[] {
  return orders.filter((o) => o.status === "submitted" || (o.status === "open" && o.expires_at > at));
}
