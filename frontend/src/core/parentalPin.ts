import { useCallback, useEffect, useState } from "react";
import { NativeModules, Platform } from "react-native";
import { storage } from "@/src/utils/storage";
import { readRememberedLogin } from "@/src/auth/rememberedLogin";
import {
  isNewParentalPin,
  normalizeParentalPin,
  setParentalPinMemory,
  verifyParentalPin as verifyParentalPinCore,
} from "./parentalPinCore";

const PIN_KEY = "gs_parental_pin";
const LOCKED_GROUPS_KEY = "gs_parental_locked_groups";

/** Session unlocks — cleared when app process dies. */
const sessionUnlocked = new Set<string>();

type Snapshot = {
  pin: string | null;
  lockedGroups: string[];
};

let cached: Snapshot = { pin: null, lockedGroups: [] };
let loaded = false;
let loadPromise: Promise<Snapshot> | null = null;
let mutationEpoch = 0;
const listeners = new Set<(value: Snapshot) => void>();

function emit() {
  for (const listener of Array.from(listeners)) {
    try {
      listener(cached);
    } catch {}
  }
}

async function load(): Promise<Snapshot> {
  if (loaded) return cached;
  if (loadPromise) return loadPromise;
  const loadEpoch = mutationEpoch;
  loadPromise = (async () => {
    const securePin = normalizeParentalPin(await storage.secureGet<string>(PIN_KEY, ""));
    const plainPin = normalizeParentalPin(await storage.getItem<string>(PIN_KEY, ""));
    const locked = await storage.getItem<string[]>(LOCKED_GROUPS_KEY, []);
    const pin = securePin || plainPin;
    const next: Snapshot = {
      pin,
      lockedGroups: Array.isArray(locked) ? locked.filter((item) => typeof item === "string").slice(0, 40) : [],
    };
    if (loaded || loadEpoch !== mutationEpoch) return cached;
    setParentalPinMemory(pin);
    cached = next;
    loaded = true;
    return cached;
  })();
  try {
    return await loadPromise;
  } finally {
    loadPromise = null;
  }
}

/** Loads the saved PIN; resolves true when one is set. */
export async function loadParentalPin(): Promise<boolean> {
  return !!(await load()).pin;
}

/** Re-locks every group unlocked this session (used when the profile changes). */
export function lockParentalSession(): void {
  sessionUnlocked.clear();
  emit();
}

export function verifyParentalPin(candidate: string): boolean {
  return verifyParentalPinCore(candidate);
}

export { PARENTAL_PIN_LENGTH, isNewParentalPin, parentalPinLength } from "./parentalPinCore";

/** Saves a new 4-number PIN (null removes it). Anything else is refused and returns false. */
export async function setParentalPin(pin: string | null): Promise<boolean> {
  if (pin !== null && !isNewParentalPin(pin)) return false;
  mutationEpoch += 1;
  const next = setParentalPinMemory(pin);
  cached = { ...cached, pin: next };
  loaded = true;
  if (!next) sessionUnlocked.clear();
  emit();
  if (next) {
    await storage.secureSet(PIN_KEY, next);
    await storage.removeItem(PIN_KEY);
  } else {
    await storage.secureRemove(PIN_KEY);
    await storage.removeItem(PIN_KEY);
  }
  return true;
}

export async function setLockedGroups(groups: string[]): Promise<void> {
  mutationEpoch += 1;
  cached = { ...cached, lockedGroups: groups.slice(0, 40) };
  loaded = true;
  emit();
  await storage.setItem(LOCKED_GROUPS_KEY, cached.lockedGroups);
}

export function useParentalPin() {
  const [value, setValue] = useState(cached);
  const [, setTick] = useState(0);
  useEffect(() => {
    let mounted = true;
    void load().then((next) => {
      if (mounted) setValue(next);
    });
    const listener = (next: Snapshot) => {
      if (mounted) {
        setValue(next);
        setTick((n) => n + 1);
      }
    };
    listeners.add(listener);
    return () => {
      mounted = false;
      listeners.delete(listener);
    };
  }, []);

  return {
    ready: loaded,
    hasPin: !!value.pin,
    lockedGroups: value.lockedGroups,
    isGroupLocked: useCallback(
      (group: string) => {
        if (!value.pin) return false;
        if (!value.lockedGroups.includes(group)) return false;
        return !sessionUnlocked.has(group);
      },
      [value.lockedGroups, value.pin],
    ),
    setPin: useCallback((pin: string | null) => {
      void setParentalPin(pin);
    }, []),
    setLockedGroups: useCallback((groups: string[]) => {
      setValue((prev) => ({ ...prev, lockedGroups: groups.slice(0, 40) }));
      void setLockedGroups(groups);
    }, []),
    unlockGroup: useCallback((group: string) => {
      sessionUnlocked.add(group);
      setTick((n) => n + 1);
      emit();
    }, []),
    verifyPin: verifyParentalPin,
    lockSession: useCallback(() => {
      sessionUnlocked.clear();
      setTick((n) => n + 1);
      emit();
    }, []),
  };
}

/** Used by alternate playback entry points before opening a channel. */
export async function isPlaybackGroupLocked(groups: string[]): Promise<boolean> {
  const state = await load();
  return !!state.pin && groups.some(group => state.lockedGroups.includes(group) && !sessionUnlocked.has(group));
}

/* ---------- Forgotten PIN: recovery code, remembered account password ---------- */

const RECOVERY_KEY = "gs_parental_recovery_code";
const RESET_LOCK_KEY = "gs_parental_reset_lock";
const RESET_MAX_TRIES = 5;
const RESET_LOCK_MS = 5 * 60 * 1000;

function cleanCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** A new one-time recovery code for the current PIN, kept in the device's secure storage. */
async function newRecoveryCode(): Promise<string | null> {
  const native = (NativeModules.CharmProfile as { recoveryCode?: () => Promise<string> } | undefined)?.recoveryCode;
  if (Platform.OS !== "android" || !native) return null;
  try {
    const code = await native();
    if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) return null;
    return (await storage.secureSet(RECOVERY_KEY, code)) ? code : null;
  } catch {
    return null;
  }
}

/**
 * Saves a new 4-number parent PIN and returns its recovery code to show once
 * (null if the code could not be made; the PIN is still saved). Returns false
 * when the PIN is not 4 numbers.
 */
export async function createParentalPin(pin: string): Promise<string | null | false> {
  if (!(await setParentalPin(pin))) return false;
  return newRecoveryCode();
}

/** The current recovery code (shown again on the Profiles page, behind the PIN). */
export async function readRecoveryCode(): Promise<string | null> {
  const code = await storage.secureGet<string>(RECOVERY_KEY, "");
  return typeof code === "string" && code ? code : null;
}

/** Removing the PIN removes its recovery code too. */
export async function removeParentalPin(): Promise<void> {
  await setParentalPin(null);
  await storage.secureRemove(RECOVERY_KEY);
}

/** Milliseconds to wait before another reset try (0 = may try now). */
export async function resetWaitMs(): Promise<number> {
  const lock = await storage.getItem<{ tries: number; until: number }>(RESET_LOCK_KEY, { tries: 0, until: 0 });
  return Math.max(0, (lock?.until || 0) - Date.now());
}

async function noteResetTry(ok: boolean): Promise<void> {
  if (ok) { await storage.removeItem(RESET_LOCK_KEY); return; }
  const lock = (await storage.getItem<{ tries: number; until: number }>(RESET_LOCK_KEY, { tries: 0, until: 0 })) || { tries: 0, until: 0 };
  const tries = (lock.until > Date.now() ? 0 : lock.tries) + 1;
  await storage.setItem(RESET_LOCK_KEY, tries >= RESET_MAX_TRIES ? { tries: 0, until: Date.now() + RESET_LOCK_MS } : { tries, until: 0 });
}

export type ResetCheck = "ok" | "wrong" | "locked";

/** Checks a recovery code. Five wrong tries lock resetting for five minutes. */
export async function checkRecoveryCode(input: string): Promise<ResetCheck> {
  if (await resetWaitMs()) return "locked";
  const saved = await readRecoveryCode();
  const ok = !!saved && cleanCode(saved) === cleanCode(input) && cleanCode(input).length === 8;
  await noteResetTry(ok);
  return ok ? "ok" : "wrong";
}

/** True when this device remembers the account login, so its password can unlock a reset. */
export async function canResetWithPassword(): Promise<boolean> {
  return !!(await readRememberedLogin());
}

/** Checks the account password against the login remembered on this device (no network, no sign-out). */
export async function checkAccountPassword(input: string): Promise<ResetCheck> {
  if (await resetWaitMs()) return "locked";
  const saved = await readRememberedLogin();
  const ok = !!saved && input.length > 0 && saved.password === input;
  await noteResetTry(ok);
  return ok ? "ok" : "wrong";
}
