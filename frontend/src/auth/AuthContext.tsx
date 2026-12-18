import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, NativeModules, Platform } from "react-native";
import Constants from "expo-constants";

import {
  cancelOrderRequest,
  changeOrderMethodRequest,
  createOrderRequest,
  generateReferralInvite,
  listOrdersRequest,
  markOrderPaidRequest,
  telegramLinkRequest,
  type TelegramLink,
  deleteReferralInviteHistory,
  getCurrentAccount,
  getEntitlements,
  getManagedContentAccess,
  getReferralSummary,
  loginToAccount,
  logoutAccount,
  permanentlyCancelAccount,
  redeemCodeRequest,
  registerAccountWithInvite,
  signUpAccount,
  startTrialRequest,
  type AccountApiResult,
  type AccountUser,
  type ReferralSummary,
  setAccountAppVersion,
} from "@/src/auth/accountApi";
import { clearManagedContentAccess, configureManagedContentAccess, managedContentSources } from "@/src/auth/managedContentAccess";
import { storage } from "@/src/utils/storage";
import { forgetRememberedLogin, saveRememberedLogin } from "./rememberedLogin";
import { sanitizeEntitlements, setEntitlements, UNRESTRICTED, type Entitlements } from "@/src/core/entitlements";
import { reloadPlaylistCatalog } from "@/src/source.native";
import { sanitizeOrder, sanitizeOrdersPayload, type Order, type OrdersPayload } from "@/src/core/orders";

/** Pay for a plan: one call shape for the screen. */
export type PaymentAction =
  | { kind: "list" }
  | { kind: "create"; planId: string | null; methodId: string; discountCode?: string; packageId?: string }
  | { kind: "paid"; reference: string; txnId: string }
  | { kind: "method"; reference: string; methodId: string }
  | { kind: "cancel"; reference: string };
export type PaymentResult = { payload: OrdersPayload | null; order: Order | null; error: string | null };

setAccountAppVersion(Number((Constants.expoConfig as any)?.android?.versionCode || 0));

export const ACCOUNT_SESSION_TOKEN_KEY = "charm_account_session_token_v1";
/** Shown while the owner requires a newer app: channels pause until the update. */
const UPDATE_NOTICE = "Update Charming MediaLab to keep watching. Your channels come back as soon as you install the new version (Settings → About).";
const SESSION_RECHECK_MS = 5 * 60_000;
const ENTITLEMENTS_CACHE_KEY = "charm_entitlements_v1";
/** The message for a "pending" answer: a customer line being set up, or free channels switched off. */
function pendingNotice(content: AccountApiResult): string {
  return content.data.code === "free_unavailable"
    ? "Free channels are unavailable right now. Your own playlists still work, or start a free trial in Settings → Account."
    : "Your channels are being set up. They will appear soon.";
}

/** Why the app was signed out: the owner's update message when a newer version is required. */
function signedOutMessage(content: AccountApiResult, fallback: string): string {
  return content.data.code === "update_required" && content.data.error ? content.data.error : fallback;
}

type ContentOutcome = "ok" | "update" | "locked" | "pending" | "revoked" | "unavailable";

/**
 * When the supplied channels change (a plan ended, an upgrade, a trial), the
 * channel list must be reloaded, or channels the account no longer has stay
 * watchable until the next scheduled refresh. Only a scrambled fingerprint of
 * the sources is kept on the device, never the addresses or logins.
 */
const SOURCES_SIGNATURE_KEY = "charm_managed_sources_sig_v1";
function sourcesSignature(): string {
  const text = managedContentSources().map((s) => `${s.id}|${s.playlist_url}|${s.epg_url}`).join("\n");
  if (!text) return "none";
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 0x01000193) >>> 0; }
  return hash.toString(16);
}
async function reloadIfSourcesChanged(force = false): Promise<void> {
  const signature = sourcesSignature();
  const last = await storage.getItem<string>(SOURCES_SIGNATURE_KEY, "");
  if (!force && last === signature) return;
  await storage.setItem(SOURCES_SIGNATURE_KEY, signature);
  // The first time ever, the normal start-up load already uses these sources.
  if (!force && !last) return;
  try { await reloadPlaylistCatalog(); } catch { /* the regular refresh picks the channels up */ }
}

/**
 * What a /content/access answer means. A plan without supplied channels
 * ("plan_required") or a line still being made ("line_pending") is not a
 * sign-in problem: the viewer stays signed in with personal playlists only.
 */
function contentOutcome(content: AccountApiResult): ContentOutcome {
  const status = content.response?.status;
  if (status === 403 && content.data.code === "plan_required") return "locked";
  if (status === 503 && (content.data.code === "line_pending" || content.data.code === "free_unavailable")) return "pending";
  if (status === 401 || status === 403) return "revoked";
  if (!content.response?.ok || !content.data.success || !content.data.content || !configureManagedContentAccess(content.data.content)) return "unavailable";
  // An update is required: no channels, but the app settings (the update notice) are applied.
  if ((content.data.content as { update_required?: boolean }).update_required === true) return "update";
  return "ok";
}

/** A per-app device key so one TV gets one free trial (the service keeps only a hash). */
function trialDeviceId(): string | null {
  if (Platform.OS !== "android") return null;
  try {
    const value = (NativeModules.CharmProfile as { trialDeviceIdSync?: () => string } | undefined)?.trialDeviceIdSync?.();
    return typeof value === "string" && value ? value : null;
  } catch { return null; }
}

function trialError(result: AccountApiResult): string {
  switch (result.data.code) {
    case "trial_used": return "The free trial was already used on this account or this device.";
    case "not_free": return "The free trial is only for accounts on the free plan.";
    default: return result.data.error || "The free trial could not be started. Try again.";
  }
}

type AuthStatus = "restoring" | "signed_out" | "signed_in" | "unavailable";

type AuthContextValue = {
  status: AuthStatus;
  user: AccountUser | null;
  notice: string | null;
  signIn: (username: string, password: string, rememberLogin?: boolean) => Promise<string | null>;
  register: (inviteCode: string, username: string, email: string, password: string, challengeToken?: string) => Promise<string | null>;
  loadReferrals: () => Promise<{ data: ReferralSummary | null; error: string | null }>;
  createReferral: (kind?: "free" | "bought") => Promise<{ data: ReferralSummary | null; error: string | null }>;
  deleteReferral: (invitationId: string) => Promise<{ data: ReferralSummary | null; error: string | null }>;
  cancelAccount: (password: string) => Promise<string | null>;
  signOut: () => Promise<void>;
  retryRestore: () => Promise<void>;
  /** Paid plans: unrestricted while the service has them switched off. */
  entitlements: Entitlements;
  refreshEntitlements: () => Promise<void>;
  startTrial: () => Promise<string | null>;
  redeemCode: (code: string) => Promise<string | null>;
  /** Invoices for Pay for a plan. A newly approved payment refreshes the plan and channels. */
  payments: (action: PaymentAction) => Promise<PaymentResult>;
  /** Mr. Charm: whether this account is linked, or a one-time link to connect it. */
  telegramLink: (create: boolean) => Promise<{ data: TelegramLink | null; error: string | null }>;
  /** Free-tier sign-up without an invitation (where the service allows it). */
  signUp: (username: string, email: string, password: string) => Promise<string | null>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("restoring");
  const [user, setUser] = useState<AccountUser | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [entitlements, setEntitlementsState] = useState<Entitlements>(UNRESTRICTED);
  const tokenRef = useRef<string | null>(null);
  const validationRef = useRef<Promise<void> | null>(null);
  const lastValidatedAtRef = useRef(0);

  const applyEntitlements = useCallback((value: Entitlements) => {
    setEntitlementsState(value);
    setEntitlements(value);
  }, []);

  /** Asks the service what this account may use; offline, the last answer is used (with its grace period). */
  const loadEntitlements = useCallback(async (token: string) => {
    const result = await getEntitlements(token);
    if (tokenRef.current !== token) return;
    if (result.response?.status === 404) { applyEntitlements(UNRESTRICTED); return; }
    if (result.response?.ok && result.data.success) {
      const value = sanitizeEntitlements(result.data.entitlements) || UNRESTRICTED;
      applyEntitlements(value);
      await storage.setItem(ENTITLEMENTS_CACHE_KEY, value);
      return;
    }
    const cached = sanitizeEntitlements(await storage.getItem<unknown>(ENTITLEMENTS_CACHE_KEY, null));
    if (cached && tokenRef.current === token) applyEntitlements(cached);
  }, [applyEntitlements]);

  const clearLocalSession = useCallback(async (message?: string) => {
    tokenRef.current = null;
    clearManagedContentAccess();
    applyEntitlements(UNRESTRICTED);
    void storage.removeItem(ENTITLEMENTS_CACHE_KEY);
    lastValidatedAtRef.current = 0;
    setUser(null);
    setNotice(message || null);
    setStatus("signed_out");
    await storage.secureRemove(ACCOUNT_SESSION_TOKEN_KEY);
  }, [applyEntitlements]);

  const validateToken = useCallback(async (token: string, restoring = false) => {
    if (!restoring && tokenRef.current !== token) return;
    const result = await getCurrentAccount(token);
    if (!restoring && tokenRef.current !== token) return;
    if (result.response?.status === 401 || result.response?.status === 403) {
      await clearLocalSession("Your session expired or was revoked. Please sign in again.");
      return;
    }
    if (!result.response || !result.response.ok || !result.data.success || !result.data.user) {
      const message = result.data.error || "Unable to verify your account right now.";
      if (restoring) {
        tokenRef.current = token;
        setUser(null);
        setNotice(message);
        setStatus("unavailable");
      } else {
        // A transient refresh failure must not eject a currently authenticated
        // viewer. Only an authoritative 401 clears the secure session.
        setNotice(message);
      }
      return;
    }
    let sourceNotice: string | null = null;
    {
      const content = await getManagedContentAccess(token);
      if (!restoring && tokenRef.current !== token) return;
      const outcome = contentOutcome(content);
      if (outcome === "revoked") {
        await clearLocalSession(signedOutMessage(content, "Your session expired or was revoked. Please sign in again."));
        return;
      }
      if (outcome === "locked" || outcome === "pending") {
        clearManagedContentAccess();
        if (outcome === "pending") sourceNotice = pendingNotice(content);
      } else if (outcome === "unavailable") {
        sourceNotice = "Supplied sources are temporarily unavailable. Your personal playlists remain available in Settings → Playlists.";
      } else if (outcome === "update") sourceNotice = UPDATE_NOTICE;
    }
    tokenRef.current = token;
    lastValidatedAtRef.current = Date.now();
    setUser(result.data.user);
    setNotice(sourceNotice);
    setStatus("signed_in");
    void reloadIfSourcesChanged();
    void loadEntitlements(token);
  }, [clearLocalSession, loadEntitlements]);

  const restore = useCallback(async () => {
    setStatus("restoring");
    setNotice(null);
    const stored = await storage.secureGet<string | null>(ACCOUNT_SESSION_TOKEN_KEY, null);
    if (!stored) {
      tokenRef.current = null;
      setUser(null);
      setStatus("signed_out");
      return;
    }
    const cached = sanitizeEntitlements(await storage.getItem<unknown>(ENTITLEMENTS_CACHE_KEY, null));
    if (cached) applyEntitlements(cached);
    await validateToken(stored, true);
  }, [applyEntitlements, validateToken]);

  useEffect(() => {
    void restore();
  }, [restore]);

  const revalidate = useCallback(async () => {
    const token = tokenRef.current;
    if (!token || validationRef.current) return validationRef.current || Promise.resolve();
    const run = validateToken(token).finally(() => {
      validationRef.current = null;
    });
    validationRef.current = run;
    return run;
  }, [validateToken]);

  useEffect(() => {
    if (status !== "signed_in") return;
    const interval = setInterval(() => void revalidate(), SESSION_RECHECK_MS);
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") return;
      if (Date.now() - lastValidatedAtRef.current < 30_000) return;
      void revalidate();
    });
    return () => {
      clearInterval(interval);
      subscription.remove();
    };
  }, [revalidate, status]);

  const signIn = useCallback(async (username: string, password: string, rememberLogin = false) => {
    setNotice(null);
    const result = await loginToAccount(username.trim(), password);
    if (!result.response || !result.response.ok || !result.data.success || !result.data.token || !result.data.user) {
      return result.data.error || "Unable to sign in.";
    }
    const content = await getManagedContentAccess(result.data.token);
    const outcome = contentOutcome(content);
    if (outcome === "revoked") {
      void logoutAccount(result.data.token);
      return signedOutMessage(content, "Your session expired. Please sign in again.");
    }
    if (outcome === "update") setNotice(UPDATE_NOTICE);
    else if (outcome !== "ok") {
      clearManagedContentAccess();
      if (outcome === "pending") setNotice(pendingNotice(content));
      else if (outcome === "unavailable") setNotice("Supplied sources are temporarily unavailable. You can use your personal playlists.");
    }
    const saved = await storage.secureSet(ACCOUNT_SESSION_TOKEN_KEY, result.data.token);
    if (!saved) {
      clearManagedContentAccess();
      void logoutAccount(result.data.token);
      return "This device could not securely save the session. Please try again.";
    }
    // "Remember login on this device" keeps the details in the device keystore only.
    if (rememberLogin) await saveRememberedLogin(username, password);
    else await forgetRememberedLogin();
    tokenRef.current = result.data.token;
    lastValidatedAtRef.current = Date.now();
    setUser(result.data.user);
    setStatus("signed_in");
    void loadEntitlements(result.data.token);
    return null;
  }, [loadEntitlements]);

  const acceptAuthenticatedResult = useCallback(async (
    result: Awaited<ReturnType<typeof registerAccountWithInvite>>,
  ): Promise<string | null> => {
    if (!result.response || !result.response.ok || !result.data.success || !result.data.token || !result.data.user) {
      return result.data.error || "Unable to create the account.";
    }
    const content = await getManagedContentAccess(result.data.token);
    const outcome = contentOutcome(content);
    if (outcome === "revoked") {
      void logoutAccount(result.data.token);
      return signedOutMessage(content, "Your session expired. Please sign in again.");
    }
    if (outcome === "update") setNotice(UPDATE_NOTICE);
    else if (outcome !== "ok") {
      clearManagedContentAccess();
      if (outcome === "pending") setNotice(pendingNotice(content));
      else if (outcome === "unavailable") setNotice("Supplied sources are temporarily unavailable. You can use your personal playlists.");
    }
    const saved = await storage.secureSet(ACCOUNT_SESSION_TOKEN_KEY, result.data.token);
    if (!saved) {
      clearManagedContentAccess();
      void logoutAccount(result.data.token);
      return "This device could not securely save the session. Please try again.";
    }
    tokenRef.current = result.data.token;
    lastValidatedAtRef.current = Date.now();
    setUser(result.data.user);
    setStatus("signed_in");
    void loadEntitlements(result.data.token);
    return null;
  }, [loadEntitlements]);

  const register = useCallback(async (inviteCode: string, username: string, email: string, password: string, challengeToken?: string) => {
    setNotice(null);
    return acceptAuthenticatedResult(await registerAccountWithInvite(inviteCode, username, email, password, challengeToken));
  }, [acceptAuthenticatedResult]);

  const signUp = useCallback(async (username: string, email: string, password: string) => {
    setNotice(null);
    const result = await signUpAccount(username, email, password);
    if (result.response?.status === 404) return "An invitation code is needed. Get yours from Mr. Charm in the Charming MediaLab Telegram group.";
    return acceptAuthenticatedResult(result);
  }, [acceptAuthenticatedResult]);

  /** After a trial or a purchase: fetch the now-allowed channels and reload the channel list. */
  const refreshContent = useCallback(async (token: string) => {
    const content = await getManagedContentAccess(token);
    if (tokenRef.current !== token) return;
    const outcome = contentOutcome(content);
    if (outcome === "locked" || outcome === "pending") clearManagedContentAccess();
    setNotice(outcome === "pending" ? pendingNotice(content) : outcome === "update" ? UPDATE_NOTICE : null);
    await reloadIfSourcesChanged(true);
  }, []);

  const startTrial = useCallback(async () => {
    const token = tokenRef.current;
    if (!token) return "Please sign in again.";
    const result = await startTrialRequest(token, trialDeviceId());
    if (!result.response?.ok || !result.data.success) return trialError(result);
    const value = sanitizeEntitlements(result.data.entitlements);
    if (value) { applyEntitlements(value); await storage.setItem(ENTITLEMENTS_CACHE_KEY, value); }
    await refreshContent(token);
    return null;
  }, [applyEntitlements, refreshContent]);

  const redeemCode = useCallback(async (code: string) => {
    const token = tokenRef.current;
    if (!token) return "Please sign in again.";
    if (!code.trim()) return "Type the code first.";
    const result = await redeemCodeRequest(token, code);
    if (!result.response?.ok || !result.data.success) return result.data.error || "That code could not be used.";
    const value = sanitizeEntitlements(result.data.entitlements);
    if (value) { applyEntitlements(value); await storage.setItem(ENTITLEMENTS_CACHE_KEY, value); }
    await refreshContent(token);
    return null;
  }, [applyEntitlements, refreshContent]);

  // While a payment waits to be checked, look every 2 minutes (app open) so the result shows quickly.
  useEffect(() => {
    if (status !== "signed_in" || !entitlements.enabled || !entitlements.pending_payment) return;
    const timer = setInterval(() => {
      const token = tokenRef.current;
      if (token && AppState.currentState === "active") void loadEntitlements(token);
    }, 120_000);
    return () => clearInterval(timer);
  }, [entitlements.enabled, entitlements.pending_payment, loadEntitlements, status]);

  const lastApprovalRef = useRef<number | null>(null);
  const telegramLink = useCallback(async (create: boolean) => {
    const token = tokenRef.current;
    if (!token) return { data: null, error: "Please sign in again." };
    const result = await telegramLinkRequest(token, create);
    if (!result.response?.ok || !result.data.success || !result.data.link) return { data: null, error: result.data.error || "Mr. Charm is not available right now." };
    const link = result.data.link;
    const url = typeof link.url === "string" && /^https:\/\/t\.me\/[A-Za-z0-9_]{3,64}\?start=link_[A-Z0-9]{12}$/.test(link.url) ? link.url : undefined;
    return { data: { linked: link.linked === true, telegram_username: typeof link.telegram_username === "string" ? link.telegram_username.slice(0, 64) : null,
      telegram_name: typeof link.telegram_name === "string" ? link.telegram_name.slice(0, 80) : null, bot_username: typeof link.bot_username === "string" ? link.bot_username.slice(0, 64) : null,
      ...(url ? { url, expires_at: Number(link.expires_at) || undefined } : {}) }, error: null };
  }, []);

  const payments = useCallback(async (action: PaymentAction): Promise<PaymentResult> => {
    const token = tokenRef.current;
    if (!token) return { payload: null, order: null, error: "Please sign in again." };
    const result = action.kind === "list" ? await listOrdersRequest(token)
      : action.kind === "create" ? await createOrderRequest(token, action.planId, action.methodId, action.discountCode, action.packageId)
      : action.kind === "paid" ? await markOrderPaidRequest(token, action.reference, action.txnId)
      : action.kind === "method" ? await changeOrderMethodRequest(token, action.reference, action.methodId)
      : await cancelOrderRequest(token, action.reference);
    if (result.response?.status === 401) {
      await clearLocalSession("Your session expired or was revoked. Please sign in again.");
      return { payload: null, order: null, error: "Your session expired." };
    }
    if (!result.response?.ok || !result.data.success) {
      return { payload: null, order: null, error: result.data.error || (result.response ? "That didn't work. Try again." : "Can't reach the account service. Check your connection.") };
    }
    if (action.kind !== "list") return { payload: null, order: sanitizeOrder(result.data.order), error: null };
    const payload = sanitizeOrdersPayload(result.data);
    // An admin approved a payment since we last looked: turn the new plan on now.
    const newest = Math.max(0, ...payload.orders.filter((o) => o.status === "approved").map((o) => o.decided_at || 0));
    if (newest > (lastApprovalRef.current ?? 0)) {
      const first = lastApprovalRef.current === null;
      lastApprovalRef.current = newest;
      if (!first || Math.floor(Date.now() / 1000) - newest < 3600) { await loadEntitlements(token); await refreshContent(token); }
    } else if (lastApprovalRef.current === null) lastApprovalRef.current = 0;
    return { payload, order: null, error: null };
  }, [clearLocalSession, loadEntitlements, refreshContent]);

  const refreshEntitlements = useCallback(async () => {
    const token = tokenRef.current;
    if (token) await loadEntitlements(token);
  }, [loadEntitlements]);

  const referralRequest = useCallback(async (action: "load" | "create" | "delete", invitationId?: string, kind?: "free" | "bought") => {
    const token = tokenRef.current;
    if (!token) return { data: null, error: "Please sign in again." };
    const result = action === "create"
      ? await generateReferralInvite(token, kind)
      : action === "delete" && invitationId
        ? await deleteReferralInviteHistory(token, invitationId)
        : await getReferralSummary(token);
    if (result.response?.status === 401 || result.response?.status === 403) {
      await clearLocalSession("Your session expired or was revoked. Please sign in again.");
      return { data: null, error: "Your session expired or was revoked." };
    }
    if (!result.response?.ok || !result.data.success || !result.data.referral) {
      return { data: null, error: result.data.error || "Unable to load your invitations." };
    }
    return { data: result.data.referral, error: null };
  }, [clearLocalSession]);

  const cancelAccount = useCallback(async (password: string) => {
    const token = tokenRef.current;
    if (!token) return "Please sign in again.";
    const result = await permanentlyCancelAccount(token, password);
    if (!result.response?.ok || !result.data.success) {
      return result.data.error || "Unable to cancel the account.";
    }
    await clearLocalSession("Your account and personal data were permanently deleted.");
    return null;
  }, [clearLocalSession]);

  const signOut = useCallback(async () => {
    const token = tokenRef.current;
    await clearLocalSession();
    if (token) void logoutAccount(token);
  }, [clearLocalSession]);

  const value = useMemo<AuthContextValue>(() => ({
    status,
    user,
    notice,
    signIn,
    register,
    loadReferrals: () => referralRequest("load"),
    createReferral: (kind) => referralRequest("create", undefined, kind),
    deleteReferral: (invitationId) => referralRequest("delete", invitationId),
    cancelAccount,
    signOut,
    retryRestore: restore,
    entitlements,
    refreshEntitlements,
    startTrial,
    redeemCode,
    payments,
    telegramLink,
    signUp,
  }), [cancelAccount, entitlements, notice, payments, telegramLink, redeemCode, referralRequest, refreshEntitlements, register, restore, signIn, signOut, signUp, startTrial, status, user]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
