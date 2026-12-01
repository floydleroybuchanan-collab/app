import { useCallback, useEffect, useState } from "react";
import { storage } from "@/src/utils/storage";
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
