/**
 * Pure parental PIN helpers (no React / storage). Used by parentalPin.ts and node tests.
 */

export function normalizeParentalPin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const pin = value.replace(/\D/g, "").slice(0, 8);
  return pin.length >= 4 ? pin : null;
}

/** Every new or changed parent PIN has exactly this many numbers. */
export const PARENTAL_PIN_LENGTH = 4;

/** A PIN that may be saved now: exactly 4 numbers. (A longer PIN saved before 2.7.0 keeps working until it is changed.) */
export function isNewParentalPin(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}$/.test(value);
}

/** In-memory PIN mirror — storage layer keeps this in sync. */
let memoryPin: string | null = null;

export function getParentalPinMemory(): string | null {
  return memoryPin;
}

export function setParentalPinMemory(pin: string | null): string | null {
  memoryPin = normalizeParentalPin(pin);
  return memoryPin;
}

/** How many numbers the saved PIN has (4, or more for a PIN saved before 2.7.0). */
export function parentalPinLength(): number {
  return memoryPin?.length ?? PARENTAL_PIN_LENGTH;
}

export function verifyParentalPin(candidate: string): boolean {
  const pin = normalizeParentalPin(candidate);
  return !!pin && pin === memoryPin;
}
