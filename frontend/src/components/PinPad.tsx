import React, { useCallback, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { fonts, glass, glassFocus, tvColors, ph } from "@/src/theme";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "back", "0", "ok"] as const;

/**
 * A number pad for the parent PIN that works with a TV remote and by touch.
 * It takes exactly `length` numbers (4 for every new PIN) and checks them as
 * soon as the last one is typed. `onSubmit` returns an error message to show,
 * or null when the PIN was accepted.
 */
export function PinPad({
  title,
  hint,
  submitLabel = "OK",
  onSubmit,
  onCancel,
  testID,
  length = 4,
}: {
  title: string;
  hint?: string;
  submitLabel?: string;
  onSubmit: (pin: string) => string | null | Promise<string | null>;
  onCancel?: () => void;
  testID?: string;
  length?: number;
}) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = useCallback(async (value: string) => {
    setBusy(true);
    try {
      const problem = await onSubmit(value);
      if (problem) { setError(problem); setPin(""); }
    } finally {
      setBusy(false);
    }
  }, [onSubmit]);

  const press = useCallback((key: (typeof KEYS)[number]) => {
    if (busy) return;
    if (key === "back") { setPin((value) => value.slice(0, -1)); setError(null); return; }
    if (key === "ok") {
      if (pin.length !== length) { setError(`The PIN has ${length} numbers.`); return; }
      void submit(pin);
      return;
    }
    if (pin.length >= length) return;
    const next = pin + key;
    setPin(next);
    setError(null);
    // The last number checks the PIN straight away.
    if (next.length === length) void submit(next);
  }, [busy, length, pin, submit]);

  return (
    <View style={styles.wrap} testID={testID}>
      <Text style={styles.title}>{title}</Text>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      <View style={styles.dots} accessibilityLabel={`${pin.length} numbers entered`}>
        {Array.from({ length }).map((_, index) => (
          <View key={index} style={[styles.dot, index < pin.length && styles.dotOn]} />
        ))}
      </View>
      <Text style={styles.error} accessibilityLiveRegion="polite">{error || " "}</Text>
      <View style={styles.grid}>
        {KEYS.map((key, index) => (
          <Pressable
            key={key}
            hasTVPreferredFocus={index === 0}
            onPress={() => press(key)}
            accessibilityLabel={key === "back" ? "Delete" : key === "ok" ? submitLabel : key}
            style={({ focused }: any) => [styles.key, key === "ok" && styles.okKey, focused && styles.focused]}
            testID={testID ? `${testID}-${key}` : undefined}
          >
            {key === "back" ? <Ionicons name="backspace-outline" size={18} color="#fff" />
              : key === "ok" ? <Text style={styles.okText}>{busy ? "…" : submitLabel}</Text>
              : <Text style={styles.keyText}>{key}</Text>}
          </Pressable>
        ))}
      </View>
      {onCancel ? (
        <Pressable onPress={onCancel} style={({ focused }: any) => [styles.cancel, focused && styles.focused]} testID={testID ? `${testID}-cancel` : undefined}>
          <Text style={styles.cancelText}>Cancel</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", gap: 6 },
  title: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(15), textAlign: "center" },
  hint: { color: tvColors.textMuted, fontFamily: fonts.regular, fontSize: ph(9.5), textAlign: "center", maxWidth: 360 },
  dots: { flexDirection: "row", gap: 10, marginTop: 8 },
  dot: { width: 14, height: 14, borderRadius: 7, borderWidth: 2, borderColor: glass.buttonEdge },
  dotOn: { backgroundColor: "#fff", borderColor: "#fff" },
  error: { color: "#FCA5A5", fontFamily: fonts.medium, fontSize: ph(9), minHeight: ph(14), textAlign: "center" },
  grid: { width: 3 * 64 + 2 * 8, flexDirection: "row", flexWrap: "wrap", gap: 8 },
  key: { width: 64, height: ph(42), borderRadius: 12, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: glass.edgeSoft, backgroundColor: glass.button },
  okKey: { backgroundColor: "rgba(140,70,240,0.85)", borderColor: glass.selectedEdge },
  keyText: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(15) },
  okText: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(10) },
  cancel: { marginTop: 6, paddingHorizontal: 18, paddingVertical: 8, borderRadius: 10, borderWidth: 2, borderColor: glass.edgeSoft },
  cancelText: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(10) },
  focused: glassFocus,
});
