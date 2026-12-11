// Encryption of personal data at rest (emails, transaction IDs, customer notes,
// screenshot captions, rejection/reversal reasons).
//
// - Needs the secret PII_KEY (32 random bytes, base64), kept in Cloudflare and in
//   the owner's password manager. LOSING IT MEANS THOSE FIELDS CAN NEVER BE READ AGAIN.
//   Without PII_KEY nothing is encrypted (everything works as before).
// - Values are AES-256-GCM sealed: "enc1:<iv>.<ciphertext>" (random IV each time).
// - Lookups (sign-in by email, duplicate emails, duplicate transaction IDs, search)
//   use a keyed fingerprint (HMAC-SHA256), never the readable value.
// - The service decrypts only when it answers a request that may see the value
//   (the customer themself, the owner, admins within their permissions), so the
//   panel, Mr. Charm, emails and the app show normal text.
// - Rows written before PII_KEY was set are converted a few at a time by the
//   scheduled job (encryptExisting); readable old values keep working meanwhile.

const PREFIX = "enc1:";
const keys = new Map();
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export const piiEnabled = (env) => typeof env.PII_KEY === "string" && env.PII_KEY.length >= 40;
export const isSealed = (value) => typeof value === "string" && value.startsWith(PREFIX);

async function cryptoKeys(env) {
  if (keys.has(env.PII_KEY)) return keys.get(env.PII_KEY);
  const raw = unb64(env.PII_KEY.trim());
  if (raw.length !== 32) throw Object.assign(new Error("PII_KEY must be 32 random bytes in base64."), { status: 500 });
  const aes = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  // A separate key for fingerprints, derived from the same secret.
  const macRaw = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([...new TextEncoder().encode("charm-blind-index:"), ...raw])));
  const mac = await crypto.subtle.importKey("raw", macRaw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const pair = { aes, mac };
  keys.set(env.PII_KEY, pair);
  return pair;
}

/** Encrypts a text value (empty and missing values stay as they are). */
export async function seal(env, value) {
  if (value === null || value === undefined || value === "" || !piiEnabled(env) || isSealed(value)) return value;
  const { aes } = await cryptoKeys(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, new TextEncoder().encode(String(value))));
  return PREFIX + b64(iv) + "." + b64(ct);
}

/** Decrypts a sealed value; readable (older) values come back unchanged. */
export async function unseal(env, value) {
  if (!isSealed(value)) return value;
  if (!piiEnabled(env)) return "[encrypted]";
  try {
    const [iv, ct] = value.slice(PREFIX.length).split(".");
    const { aes } = await cryptoKeys(env);
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, aes, unb64(ct)));
  } catch { return "[unreadable]"; }
}

/** Decrypts the named fields of each row (in place) and returns the rows. */
export async function unsealRows(env, list, fields) {
  for (const row of list || []) for (const f of fields) if (row && isSealed(row[f])) row[f] = await unseal(env, row[f]);
  return list;
}

/** Keyed fingerprint for exact lookups (null when encryption is off). */
export async function blind(env, value) {
  if (!piiEnabled(env) || value === null || value === undefined || value === "") return null;
  const { mac } = await cryptoKeys(env);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", mac, new TextEncoder().encode(String(value))));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

export const normalEmail = (value) => String(value || "").trim().toLowerCase();
/** What to store for an email: the sealed value and its lookup fingerprint. */
export async function emailFields(env, email) {
  const clean = normalEmail(email);
  return { stored: await seal(env, clean), hash: await blind(env, clean) };
}

/** Converts rows written before PII_KEY was set, a batch at a time. Returns how many it changed. */
export async function encryptExisting(env, limit = 100) {
  if (!piiEnabled(env)) return 0;
  const db = env.DB;
  let changed = 0;
  const users = (await db.prepare("SELECT id,email FROM users WHERE email NOT LIKE 'enc1:%' LIMIT ?1").bind(limit).all()).results || [];
  for (const u of users) {
    const f = await emailFields(env, u.email);
    try { await db.prepare("UPDATE users SET email=?2,email_hash=?3 WHERE id=?1 AND email NOT LIKE 'enc1:%'").bind(u.id, f.stored, f.hash).run(); changed++; }
    catch { /* a duplicate email from before: left readable for the owner to fix */ }
  }
  const txnKey = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const orders = (await db.prepare(`SELECT id,txn_id,customer_note,decision_note FROM sub_orders
    WHERE (txn_id IS NOT NULL AND txn_id<>'' AND txn_id NOT LIKE 'enc1:%') OR (customer_note<>'' AND customer_note NOT LIKE 'enc1:%')
       OR (decision_note<>'' AND decision_note NOT LIKE 'enc1:%') LIMIT ?1`).bind(limit).all().catch(() => ({ results: [] }))).results || [];
  for (const o of orders) {
    await db.prepare("UPDATE sub_orders SET txn_id=?2,txn_key=?3,customer_note=?4,decision_note=?5 WHERE id=?1").bind(o.id, await seal(env, o.txn_id),
      o.txn_id ? await blind(env, txnKey(await unseal(env, o.txn_id))) : null, await seal(env, o.customer_note || ""), await seal(env, o.decision_note || "")).run();
    changed++;
  }
  const proofs = (await db.prepare("SELECT id,caption FROM sub_order_proofs WHERE caption<>'' AND caption NOT LIKE 'enc1:%' LIMIT ?1").bind(limit).all().catch(() => ({ results: [] }))).results || [];
  for (const p of proofs) { await db.prepare("UPDATE sub_order_proofs SET caption=?2 WHERE id=?1").bind(p.id, await seal(env, p.caption)).run(); changed++; }
  return changed;
}

/** Is this email already used by an account (readable older rows included)? */
export async function emailTaken(env, email) {
  const clean = normalEmail(email), hash = await blind(env, clean);
  return !!(await env.DB.prepare("SELECT 1 AS x FROM users WHERE lower(email)=?1 OR (?2 IS NOT NULL AND email_hash=?2) LIMIT 1").bind(clean, hash).first());
}
/** Fields decrypted automatically whenever the service reads them. */
export const PII_FIELDS = ["email", "txn_id", "customer_note", "decision_note", "caption"];
