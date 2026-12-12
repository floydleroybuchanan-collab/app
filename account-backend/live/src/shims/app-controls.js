// App controls from the live server, plus the required-update and support-link helpers.
import { appControls } from "../account-worker.js";
export { appControls };
/** Charming Media's WhatsApp Business chat link (public); App controls can replace it. */
export const DEFAULT_WHATSAPP_URL = "https://wa.me/message/STCRVBTJ5BA6E1";
/** The app version a request came from (0 = an app from before 2.8, which does not say). */
export function requestAppVersion(request) {
  const value = Number(request.headers.get("X-Charm-App-Version") || 0);
  return Number.isInteger(value) && value > 0 ? value : 0;
}
/** True when the owner requires a newer app than the one making this request. */
export function appIsOutdated(policy, request) {
  return !!policy?.update?.required && requestAppVersion(request) < policy.update.version_code;
}
/** What an outdated app is told (shown on its sign-in screen in strict mode). */
export function updateRequiredText(policy) {
  return ("This version of Charming MediaLab is out of date. " + (policy.update.message || "Install the new version to keep watching.") + (policy.update.url ? " Download: " + policy.update.url : "")).slice(0, 700);
}
/**
 * How customers reach the owner directly: the WhatsApp and Telegram links set in App controls.
 * With no Telegram link set, the owner's own Telegram username (Admins → Telegram) is used.
 */
export async function contactLinks(env) {
  let support = {};
  try { support = (await appControls(env)).support || {}; } catch {}
  let telegram = support.telegram_url || "";
  if (!telegram) {
    try {
      const row = await env.DB.prepare("SELECT c.username FROM account_telegram_contacts c JOIN admin_owner o ON o.user_id=c.user_id WHERE c.username<>'' LIMIT 1").first();
      if (row?.username && /^[A-Za-z0-9_]{1,32}$/.test(row.username)) telegram = "https://t.me/" + row.username;
    } catch {}
  }
  return { whatsapp_url: support.whatsapp_url || DEFAULT_WHATSAPP_URL, telegram_url: telegram };
}
