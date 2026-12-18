import type { ManagedContentAccess } from "@/src/auth/managedContentAccess";
import type { Entitlements } from "@/src/core/entitlements";

export type { ManagedContentAccess } from "@/src/auth/managedContentAccess";

export const ACCOUNT_API_BASE_URL = "https://charmiptv-account-api.agentleakage.workers.dev";

const ACCOUNT_REQUEST_TIMEOUT_MS = 15_000;

export type AccountUser = {
  id: string;
  username: string;
  email?: string | null;
  role?: string | null;
  status?: string | null;
  expires_at?: number | string | null;
  max_sessions?: number | null;
  active_sessions?: number | null;
};

export type ReferralInvitation = {
  id: string;
  invite_code: string;
  status: "unused" | "active" | "code_expired" | "account_expired" | "canceled" | "disabled";
  network_slot_number?: number | null;
  created_at: number;
  expires_at: number;
  redeemed_at?: number | null;
  ended_at?: number | null;
  end_reason?: string | null;
  account_expires_at?: number | null;
};

export type ReferralSummary = {
  /** "plan" while paid plans are on: invites come from 12-month and 2-year plans. */
  mode?: "plan";
  reward_months?: number | null;
  friend_plan?: string | null;
  /** Friends on FREE invites each use one of this account's devices. */
  devices_shared?: number;
  available_free?: number;
  available_bought?: number;
  /** Extra invites this customer can buy this billing cycle. */
  extra_invites?: { per_cycle: number; used: number; remaining: number; packages: { id: string; months: number; price_cents: number; currency: string }[]; reason: string };
  generation_disabled_reason?: string;
  limit: number;
  active_limit: number;
  available: number;
  used: number;
  active: number;
  active_accounts: number;
  occupied: number;
  network_available: number;
  cycle_started_at: number;
  renews_at: number;
  invitations: ReferralInvitation[];
};

type AccountEnvelope = {
  success?: boolean;
  error?: string;
  /** Machine-readable reason, e.g. "plan_required", "line_pending", "trial_used". */
  code?: string;
  entitlements?: Entitlements;
  token?: string;
  user?: AccountUser;
  referral?: ReferralSummary;
  invitation?: ReferralInvitation;
  content?: ManagedContentAccess;
  /** Pay for a plan (checked with sanitizeOrder / sanitizeOrdersPayload before use). */
  order?: unknown;
  orders?: unknown;
  methods?: unknown;
  plans?: unknown;
  account_code?: string;
  bot_username?: string | null;
  /** Mr. Charm link status, or a one-time link to connect this account. */
  link?: TelegramLink;
};

export type TelegramLink = { linked: boolean; telegram_username: string | null; telegram_name: string | null; bot_username: string | null; url?: string; expires_at?: number };

export type AccountApiResult = {
  response: Response | null;
  data: AccountEnvelope;
};

/** This app's Android version code, sent with every request so the service can require an update. */
let appVersionCode = 0;
export function accountAppVersion(): number { return appVersionCode; }
export function setAccountAppVersion(code: number): void {
  appVersionCode = Number.isInteger(code) && code > 0 ? code : 0;
}

async function accountRequest(
  path: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<AccountApiResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ACCOUNT_REQUEST_TIMEOUT_MS);
  const headers = new Headers(options.headers);
  headers.set("Accept", "application/json");
  if (options.body != null) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (appVersionCode) headers.set("X-Charm-App-Version", String(appVersionCode));

  try {
    const response = await fetch(`${ACCOUNT_API_BASE_URL}${path}`, {
      ...options,
      headers,
      signal: controller.signal,
    });
    let data: AccountEnvelope;
    try {
      data = await response.json() as AccountEnvelope;
    } catch {
      data = { success: false, error: "The account service returned an invalid response." };
    }
    return { response, data };
  } catch {
    const timedOut = controller.signal.aborted;
    return {
      response: null,
      data: {
        success: false,
        error: timedOut
          ? "The account service took too long to respond."
          : "Unable to reach the Charming MediaLab account service.",
      },
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function loginToAccount(login: string, password: string): Promise<AccountApiResult> {
  // Session limits and oldest-session revocation are enforced by the backend.
  // The app intentionally sends no device name, identifier, or location data.
  return accountRequest("/auth/login", {
    method: "POST",
    body: JSON.stringify({ login, password }),
  });
}

export function registerAccountWithInvite(
  inviteCode: string,
  username: string,
  email: string,
  password: string,
  challengeToken?: string,
): Promise<AccountApiResult> {
  return accountRequest("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      invite_code: inviteCode.trim().toUpperCase(),
      username: username.trim(),
      email: email.trim().toLowerCase(),
      password,
      challenge_token: challengeToken,
    }),
  });
}

export function getCurrentAccount(token: string): Promise<AccountApiResult> {
  return accountRequest("/me", { method: "GET" }, token);
}

export function getManagedContentAccess(token: string): Promise<AccountApiResult> {
  return accountRequest("/content/access", { method: "GET" }, token);
}

export function logoutAccount(token: string): Promise<AccountApiResult> {
  return accountRequest("/auth/logout", { method: "POST" }, token);
}

export function getReferralSummary(token: string): Promise<AccountApiResult> {
  return accountRequest("/referrals", { method: "GET" }, token);
}

/** kind: "free" (included with the plan) or "bought" (an extra invite); free first when not given. */
export function generateReferralInvite(token: string, kind?: "free" | "bought"): Promise<AccountApiResult> {
  return accountRequest("/referrals/invites", { method: "POST", ...(kind ? { body: JSON.stringify({ kind }) } : {}) }, token);
}

export function deleteReferralInviteHistory(token: string, invitationId: string): Promise<AccountApiResult> {
  return accountRequest(`/referrals/invites/${encodeURIComponent(invitationId)}`, { method: "DELETE" }, token);
}

export function permanentlyCancelAccount(token: string, password: string): Promise<AccountApiResult> {
  return accountRequest("/me", {
    method: "DELETE",
    body: JSON.stringify({ password, confirmation: "please cancel me" }),
  }, token);
}

/* ---------------- Paid plans (inactive until the account service switches them on) ---------------- */

export function getEntitlements(token: string): Promise<AccountApiResult> {
  return accountRequest("/me/entitlements", { method: "GET" }, token);
}

export function startTrialRequest(token: string, deviceId?: string | null): Promise<AccountApiResult> {
  return accountRequest("/trial/start", { method: "POST", body: JSON.stringify(deviceId ? { device_id: deviceId } : {}) }, token);
}

export function redeemCodeRequest(token: string, code: string): Promise<AccountApiResult> {
  return accountRequest("/redeem", { method: "POST", body: JSON.stringify({ code: code.trim() }) }, token);
}

/** Mr. Charm (Telegram): link status, or a new one-time link (15 minutes). */
export function telegramLinkRequest(token: string, create: boolean): Promise<AccountApiResult> {
  return accountRequest("/me/telegram-link", { method: create ? "POST" : "GET", ...(create ? { body: "{}" } : {}) }, token);
}

/** Pay for a plan: invoices with a reference unique to this account. */
export function listOrdersRequest(token: string): Promise<AccountApiResult> {
  return accountRequest("/orders", { method: "GET" }, token);
}
export function createOrderRequest(token: string, planId: string | null, methodId: string, discountCode?: string, packageId?: string): Promise<AccountApiResult> {
  // An extra Family & Friend invite is bought by its package; a plan by its id (with an optional discount code).
  const body = packageId ? { package_id: packageId, method_id: methodId } : { plan_id: planId, method_id: methodId, ...(discountCode ? { discount_code: discountCode } : {}) };
  return accountRequest("/orders", { method: "POST", body: JSON.stringify(body) }, token);
}
export function markOrderPaidRequest(token: string, reference: string, txnId: string): Promise<AccountApiResult> {
  return accountRequest(`/orders/${encodeURIComponent(reference)}/paid`, { method: "POST", body: JSON.stringify({ txn_id: txnId.trim() }) }, token);
}
export function changeOrderMethodRequest(token: string, reference: string, methodId: string): Promise<AccountApiResult> {
  return accountRequest(`/orders/${encodeURIComponent(reference)}/method`, { method: "POST", body: JSON.stringify({ method_id: methodId }) }, token);
}
export function cancelOrderRequest(token: string, reference: string): Promise<AccountApiResult> {
  return accountRequest(`/orders/${encodeURIComponent(reference)}/cancel`, { method: "POST", body: "{}" }, token);
}

/** Free-tier sign-up without an invitation (only where the service allows it). */
export function signUpAccount(username: string, email: string, password: string): Promise<AccountApiResult> {
  return accountRequest("/auth/signup", {
    method: "POST",
    body: JSON.stringify({ username: username.trim(), email: email.trim().toLowerCase(), password }),
  });
}
