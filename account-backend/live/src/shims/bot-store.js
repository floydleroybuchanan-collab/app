// The live Mr. Charm store, under the names the paid-plans modules use.
import { q2, now2, rows, settings } from "../account-worker.js";
export { q2 as q, now2 as now, rows, settings };
/** Mr. Charm is switched on in the panel (reminders, alerts and messages respect this). */
export async function botEnabled(env) {
  try {
    const r = await q2(env, "SELECT json FROM bot_settings WHERE id=1").first();
    return !!env.TELEGRAM_BOT_TOKEN && JSON.parse(r?.json || "{}").enabled === true;
  } catch {
    return false;
  }
}
