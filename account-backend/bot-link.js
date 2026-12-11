// Linking an app account to Mr. Charm (Telegram), so renewal reminders, payment
// results and the account commands reach the customer there too.
//
// The app (signed in) asks for a one-time link; it opens Mr. Charm with
// /start link_<code>. The code is random, kept only as a hash, works once and
// expires after 15 minutes. Linking moves the account to this Telegram user
// (an account is linked to one Telegram user at a time).

import { settings } from "./bot-store.js";

const LINK_MINUTES = 15;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const now = () => Math.floor(Date.now() / 1000);
const stmt = (env, sql, values = []) => (values.length ? env.DB.prepare(sql).bind(...values) : env.DB.prepare(sql));
const first = (env, sql, values = []) => stmt(env, sql, values).first();
const run = (env, sql, values = []) => stmt(env, sql, values).run();
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

async function hash(value) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("bot-link:" + value));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function botName(env) {
  try { const s = await settings(env); return s.enabled && s.bot_username ? String(s.bot_username).replace(/^@/, "") : null; } catch { return null; }
}

/** Is this account linked, and to whom (for the app's Settings). */
export async function linkStatus(env, user) {
  const m = await first(env, "SELECT telegram_id,username,name FROM bot_members WHERE account_id=?1 AND blocked=0", [user.id]).catch(() => null);
  return { linked: !!m, telegram_username: m?.username || null, telegram_name: m?.name || null, bot_username: await botName(env) };
}

/** A one-time link that opens Mr. Charm and links this account. */
export async function createLinkCode(env, user) {
  const bot = await botName(env);
  if (!bot) fail("Mr. Charm is not available right now.", 503);
  const code = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => ALPHABET[b % 32]).join("");
  const at = now();
  await run(env, "DELETE FROM bot_link_codes WHERE user_id=?1 OR expires_at<?2", [user.id, at]);
  await run(env, "INSERT INTO bot_link_codes(code_hash,user_id,expires_at) VALUES(?1,?2,?3)", [await hash(code), user.id, at + LINK_MINUTES * 60]);
  return { url: `https://t.me/${bot}?start=link_${code}`, expires_at: at + LINK_MINUTES * 60, ...(await linkStatus(env, user)) };
}

/** /start link_<code> in a private chat. Returns the message for the person. */
export async function redeemLinkCode(env, telegramId, code) {
  const at = now();
  if (!/^[A-Z2-9]{12}$/.test(code)) return "That link is not valid. Open it again from the app: Settings, then Account, then Link Mr. Charm.";
  const row = await first(env, "SELECT * FROM bot_link_codes WHERE code_hash=?1", [await hash(code)]);
  if (!row || row.used_at || Number(row.expires_at) <= at) return "That link has expired or was already used. Open a new one from the app: Settings, then Account, then Link Mr. Charm.";
  const member = await first(env, "SELECT * FROM bot_members WHERE telegram_id=?1", [String(telegramId)]);
  if (!member) return "Please send /start once more.";
  if (member.blocked) return "This Telegram account cannot be linked. Please contact an Admin.";
  if (member.account_id && member.account_id !== row.user_id) return "This Telegram account is already linked to another Charming MediaLab account. Please contact an Admin to change it.";
  const user = await first(env, "SELECT id,username,role FROM users WHERE id=?1", [row.user_id]);
  if (!user) return "That account no longer exists.";
  await env.DB.batch([
    stmt(env, "UPDATE bot_link_codes SET used_at=?2 WHERE code_hash=?1", [row.code_hash, at]),
    // One Telegram user per account: an older link from another Telegram user is replaced.
    stmt(env, "UPDATE bot_members SET account_id=NULL WHERE account_id=?1 AND telegram_id<>?2", [user.id, String(telegramId)]),
    stmt(env, "UPDATE bot_members SET account_id=?1,dm_started=1 WHERE telegram_id=?2", [user.id, String(telegramId)]),
  ]);
  return `Linked. Your Telegram is now connected to the Charming MediaLab account ${user.username}.\n\nI'll send your plan reminders and payment updates here. Try /plan, /pay or /help.`;
}
