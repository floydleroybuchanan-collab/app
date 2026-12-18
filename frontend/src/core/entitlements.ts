import { useSyncExternalStore } from "react";

/**
 * What the signed-in account may use, as the account service says.
 *
 * The service is the judge: this only decides what to show or lock. While the
 * service has paid plans switched off (or an older service has no such route)
 * `enabled` is false and everything stays unlocked, exactly as in 2.7.1.
 */

export type PlanFeature = "supplied_channels" | "free_channels" | "vod" | "multiview" | "priority_support" | "early_access";
export const PLAN_FEATURES: readonly PlanFeature[] = ["supplied_channels", "free_channels", "vod", "multiview", "priority_support", "early_access"];

export type PlanSummary = {
  id: string;
  name: string;
  tier: number;
  months: number;
  price_cents: number;
  currency: string;
  connections: number;
  profiles: number;
  features: PlanFeature[];
};

export type Entitlements = {
  enabled: boolean;
  status?: "free" | "trial" | "active" | "legacy";
  plan?: { id: string; name: string; tier: number };
  paid_until?: number | null;
  connections?: number;
  profiles?: number;
  features?: PlanFeature[];
  /** The plan comes from a Family & Friend invite: it follows the inviter's plan until the customer buys their own. */
  via_invite?: boolean;
  trial?: { available: boolean; days: number; plan: string | null };
  plans?: PlanSummary[];
  payment_methods?: string[];
  /** The newest payment decision (last 14 days), so the app can tell the customer too. */
  latest_payment?: LatestPayment | null;
  /** The unpaid invoice that expires first (for the "expires soon" reminder). */
  open_invoice?: { reference: string; plan_name: string; expires_at: number } | null;
  /** A payment is waiting to be checked: the app looks more often until it is decided. */
  pending_payment?: boolean;
  /** The owner's words and discount offer for reminders. */
  reminder_offer?: ReminderOffer | null;
  checked_at?: number;
};

export type ReminderOffer = { plan_note: string; trial_note: string; discount: { code: string; percent: number; plans: string[]; ends_at: number } | null };
function cleanOffer(raw: any): ReminderOffer | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw.discount;
  const discount = d && /^[A-Z0-9_-]{1,24}$/.test(String(d.code)) && Number.isInteger(d.percent) && d.percent >= 1 && d.percent <= 90
    ? { code: d.code, percent: d.percent, plans: Array.isArray(d.plans) ? d.plans.filter((p: unknown) => typeof p === "string").map((p: string) => p.slice(0, 40)).slice(0, 10) : [], ends_at: num(d.ends_at) } : null;
  return { plan_note: String(raw.plan_note || "").slice(0, 400), trial_note: String(raw.trial_note || "").slice(0, 400), discount };
}

export type LatestPayment = { reference: string; status: "approved" | "rejected" | "reversed"; plan_name: string; months: number; decided_at: number; note: string };

function cleanLatestPayment(raw: any): LatestPayment | null {
  if (!raw || typeof raw !== "object" || !/^CM-[A-Z0-9]{4}-[A-Z0-9]{6}$/.test(String(raw.reference)) || !["approved", "rejected", "reversed"].includes(raw.status)) return null;
  return { reference: raw.reference, status: raw.status, plan_name: String(raw.plan_name || "").slice(0, 80), months: num(raw.months), decided_at: num(raw.decided_at), note: String(raw.note || "").slice(0, 300) };
}

/** Paid features stay usable this long without reaching the service (a short outage never locks anyone out). */
export const OFFLINE_GRACE_SECONDS = 48 * 3600;
export const UNRESTRICTED: Entitlements = { enabled: false };

const num = (value: unknown, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const features = (value: unknown): PlanFeature[] =>
  Array.isArray(value) ? value.filter((item): item is PlanFeature => PLAN_FEATURES.includes(item as PlanFeature)) : [];

function cleanPlan(raw: any): PlanSummary | null {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || typeof raw.name !== "string") return null;
  return {
    id: raw.id.slice(0, 32), name: raw.name.slice(0, 40), tier: num(raw.tier), months: num(raw.months),
    price_cents: Math.max(0, num(raw.price_cents)), currency: /^[A-Z]{3}$/.test(String(raw.currency)) ? raw.currency : "USD",
    connections: Math.max(1, num(raw.connections, 1)), profiles: Math.max(1, num(raw.profiles, 1)), features: features(raw.features),
  };
}

/** Validates whatever the service (or the cache) returned. */
export function sanitizeEntitlements(raw: unknown): Entitlements | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, any>;
  if (value.enabled !== true) return UNRESTRICTED;
  const status = ["free", "trial", "active", "legacy"].includes(value.status) ? value.status : "free";
  return {
    enabled: true,
    status,
    plan: value.plan && typeof value.plan.id === "string" ? { id: value.plan.id, name: String(value.plan.name || ""), tier: num(value.plan.tier) } : { id: "free", name: "Free", tier: 0 },
    paid_until: value.paid_until === null || value.paid_until === undefined ? null : num(value.paid_until),
    connections: Math.max(1, num(value.connections, 1)),
    profiles: Math.max(1, num(value.profiles, 1)),
    features: features(value.features),
    via_invite: value.via_invite === true,
    trial: { available: value.trial?.available === true, days: num(value.trial?.days, 7), plan: typeof value.trial?.plan === "string" ? value.trial.plan : null },
    plans: Array.isArray(value.plans) ? value.plans.map(cleanPlan).filter((plan): plan is PlanSummary => !!plan) : [],
    payment_methods: Array.isArray(value.payment_methods) ? value.payment_methods.filter((m: unknown) => typeof m === "string").slice(0, 12) : [],
    latest_payment: cleanLatestPayment(value.latest_payment),
    open_invoice: value.open_invoice && /^CM-[A-Z0-9]{4}-[A-Z0-9]{6}$/.test(String(value.open_invoice.reference))
      ? { reference: value.open_invoice.reference, plan_name: String(value.open_invoice.plan_name || "").slice(0, 80), expires_at: num(value.open_invoice.expires_at) } : null,
    pending_payment: value.pending_payment === true,
    reminder_offer: cleanOffer(value.reminder_offer),
    checked_at: num(value.checked_at, Math.floor(Date.now() / 1000)),
  };
}

/**
 * The entitlements to use now from a cached copy: a paid plan that ended while
 * offline drops to the free tier, and a cache older than the grace period
 * keeps only what the free tier has.
 */
export function effectiveEntitlements(value: Entitlements | null, nowSeconds = Math.floor(Date.now() / 1000)): Entitlements {
  if (!value || !value.enabled) return UNRESTRICTED;
  const ended = (value.status === "trial" || value.status === "active") && value.paid_until != null && value.paid_until <= nowSeconds;
  const stale = value.checked_at != null && nowSeconds - value.checked_at > OFFLINE_GRACE_SECONDS;
  if (!ended && !stale) return value;
  return { ...value, status: ended ? "free" : value.status, features: [], profiles: 1, connections: 1 };
}

/** A plan or trial ending within 7 days: what the renewal banner shows. */
export function renewalDue(value: Entitlements | null, nowSeconds = Math.floor(Date.now() / 1000)): { daysLeft: number; trial: boolean; until: number } | null {
  // Admin and unlimited ("legacy") accounts have nothing to renew.
  if (!value?.enabled || !value.paid_until || !["trial", "active"].includes(String(value.status))) return null;
  const left = value.paid_until - nowSeconds;
  if (left <= 0 || left > 7 * 86400) return null;
  return { daysLeft: Math.max(1, Math.ceil(left / 86400)), trial: value.status === "trial", until: value.paid_until };
}

/** Short plan text for the Home badge: "Fourplay · 23 days", "Free plan", "Unlimited". */
export function planBadge(value: Entitlements | null, nowSeconds = Math.floor(Date.now() / 1000)): string | null {
  const e = effectiveEntitlements(value, nowSeconds);
  if (!e.enabled) return null;
  if (e.status === "legacy") return e.paid_until ? "Full access" : "Unlimited";
  if (e.status === "free") return "Free plan · Upgrade";
  const name = e.status === "trial" ? "Free trial" : e.plan?.name || "Plan";
  if (!e.paid_until) return name;
  const days = Math.max(0, Math.ceil((e.paid_until - nowSeconds) / 86400));
  return `${name} · ${days} day${days === 1 ? "" : "s"} left`;
}

/** Which reminder is due now: the same moments Mr. Charm uses (7 days, 2 days, last day; trials skip 7). */
export function renewalStage(value: Entitlements | null, nowSeconds = Math.floor(Date.now() / 1000)): "7d" | "2d" | "1d" | "t3" | null {
  const due = renewalDue(value, nowSeconds);
  if (!due) return null;
  const left = due.until - nowSeconds;
  if (left <= 86400) return "1d";
  // A 7-day trial: day 3 (4 days left), then the last day.
  if (due.trial) return left <= 4 * 86400 ? "t3" : null;
  return left <= 2 * 86400 ? "2d" : "7d";
}

export function canUse(value: Entitlements | null, feature: PlanFeature): boolean {
  const effective = effectiveEntitlements(value);
  return !effective.enabled || !!effective.features?.includes(feature);
}

/** Most profiles this account may have (Settings > Profiles). */
export function profileLimit(value: Entitlements | null, max: number): number {
  const effective = effectiveEntitlements(value);
  // With paid plans off, the 2.7.1 limit of 5 profiles stays.
  return effective.enabled ? Math.max(1, Math.min(max, effective.profiles || 1)) : Math.min(max, 5);
}

export function formatPrice(plan: Pick<PlanSummary, "price_cents" | "currency">): string {
  if (!plan.price_cents) return "Free";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: plan.currency }).format(plan.price_cents / 100);
  } catch {
    return `${(plan.price_cents / 100).toFixed(2)} ${plan.currency}`;
  }
}

/* ---------- Shared state (set by AuthContext, read anywhere) ---------- */

let current: Entitlements = UNRESTRICTED;
const listeners = new Set<() => void>();

export function setEntitlements(value: Entitlements | null): void {
  current = value || UNRESTRICTED;
  for (const listener of Array.from(listeners)) { try { listener(); } catch {} }
}

export function getEntitlementsSnapshot(): Entitlements {
  return current;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useEntitlements(): Entitlements {
  return useSyncExternalStore(subscribe, getEntitlementsSnapshot, getEntitlementsSnapshot);
}
