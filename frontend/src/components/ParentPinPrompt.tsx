import React, { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { TvSettingsTextInput as TextInput } from "@/src/components/TvSettingsTextInput";
import { PinPad } from "@/src/components/PinPad";
import {
  canResetWithPassword,
  checkAccountPassword,
  checkRecoveryCode,
  createParentalPin,
  parentalPinLength,
  verifyParentalPin,
  type ResetCheck,
} from "@/src/core/parentalPin";
import { fonts, glass, glassFocus, tvColors, ph } from "@/src/theme";

type Step = "pin" | "choose" | "code" | "password" | "new" | "confirm" | "show";

const LOCKED = "Too many wrong tries. Wait 5 minutes, then try again.";

/**
 * Asks for the parent PIN, with a "Forgot PIN?" way to set a new one: the
 * recovery code shown when the PIN was made, or the account password when this
 * device remembers the login. `onVerified(reset)` runs once the PIN was typed,
 * or after a new PIN was set (`reset` true).
 */
export function ParentPinPrompt({
  title,
  hint,
  onVerified,
  onCancel,
  testID,
}: {
  title: string;
  hint?: string;
  onVerified: (reset: boolean) => void | Promise<void>;
  onCancel?: () => void;
  testID?: string;
}) {
  const [step, setStep] = useState<Step>("pin");
  const [text, setText] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [first, setFirst] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [passwordOk, setPasswordOk] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (step !== "choose") return;
    let alive = true;
    void canResetWithPassword().then((ok) => { if (alive) setPasswordOk(ok); });
    return () => { alive = false; };
  }, [step]);

  const go = useCallback((next: Step) => { setStep(next); setText(""); setMessage(null); }, []);

  const check = useCallback(async (kind: "code" | "password") => {
    if (busy || !text) return;
    setBusy(true);
    try {
      const result: ResetCheck = kind === "code" ? await checkRecoveryCode(text) : await checkAccountPassword(text);
      if (result === "ok") go("new");
      else setMessage(result === "locked" ? LOCKED : kind === "code" ? "That recovery code is not right." : "That password is not right.");
    } finally {
      setBusy(false);
    }
  }, [busy, go, text]);

  if (step === "pin") {
    return (
      <View style={styles.wrap}>
        <PinPad
          title={title}
          hint={hint}
          length={parentalPinLength()}
          onSubmit={async (pin) => {
            if (!verifyParentalPin(pin)) return "That PIN is not right. Try again.";
            await onVerified(false);
            return null;
          }}
          onCancel={onCancel}
          testID={testID}
        />
        <Pressable onPress={() => go("choose")} style={({ focused }: any) => [styles.link, focused && styles.focused]} testID={testID ? `${testID}-forgot` : undefined}>
          <Text style={styles.linkText}>Forgot PIN?</Text>
        </Pressable>
      </View>
    );
  }

  if (step === "new" || step === "confirm") {
    return (
      <PinPad
        key={step}
        title={step === "new" ? "Choose a new parent PIN" : "Type the new PIN again"}
        hint={step === "new" ? message || "4 numbers. Children should not know it." : "To make sure it is right."}
        submitLabel={step === "new" ? "Next" : "Save PIN"}
        onSubmit={async (pin) => {
          if (step === "new") { setFirst(pin); go("confirm"); return null; }
          if (pin !== first) { setFirst(""); setStep("new"); setMessage("The two PINs were different. Choose the PIN again."); return null; }
          const saved = await createParentalPin(pin);
          if (saved === false) return "The PIN must be 4 numbers.";
          setCode(saved);
          go("show");
          return null;
        }}
        onCancel={onCancel}
        testID={testID ? `${testID}-new` : undefined}
      />
    );
  }

  if (step === "show") {
    return (
      <View style={styles.card}>
        <Text style={styles.title}>New parent PIN saved</Text>
        {code ? (
          <>
            <Text style={styles.text}>Your new recovery code. Write it down and keep it away from children:</Text>
            <Text style={styles.code} selectable>{code}</Text>
            <Text style={styles.note}>If you forget the PIN again, choose “Forgot PIN?” and type this code.</Text>
          </>
        ) : (
          <Text style={styles.text}>The PIN is saved.</Text>
        )}
        <Pressable hasTVPreferredFocus onPress={() => void onVerified(true)} style={({ focused }: any) => [styles.button, styles.primary, focused && styles.focused]} testID={testID ? `${testID}-done` : undefined}>
          <Text style={styles.buttonText}>Done</Text>
        </Pressable>
      </View>
    );
  }

  if (step === "code" || step === "password") {
    const isCode = step === "code";
    return (
      <View style={styles.card}>
        <Text style={styles.title}>{isCode ? "Type your recovery code" : "Type your account password"}</Text>
        <Text style={styles.text}>
          {isCode
            ? "The code looks like K7QF-29XM. It was shown when the parent PIN was made or last changed."
            : "The password you sign in to Charming MediaLab with. It is checked on this device only."}
        </Text>
        <TextInput
          value={text}
          onChangeText={(value) => setText(isCode ? value.toUpperCase().slice(0, 9) : value.slice(0, 200))}
          placeholder={isCode ? "XXXX-XXXX" : "Account password"}
          autoCapitalize={isCode ? "characters" : "none"}
          autoCorrect={false}
          secureTextEntry={!isCode}
          onSubmitEditing={() => void check(isCode ? "code" : "password")}
          style={styles.input}
          testID={testID ? `${testID}-${step}` : undefined}
        />
        {message ? <Text style={styles.error}>{message}</Text> : null}
        <View style={styles.row}>
          <Pressable onPress={() => void check(isCode ? "code" : "password")} style={({ focused }: any) => [styles.button, styles.primary, focused && styles.focused]}>
            <Text style={styles.buttonText}>{busy ? "Checking…" : "Check"}</Text>
          </Pressable>
          <Pressable onPress={() => go("choose")} style={({ focused }: any) => [styles.button, focused && styles.focused]}>
            <Text style={styles.buttonText}>Back</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // "choose": how to prove it is the parent.
  return (
    <View style={styles.card}>
      <Text style={styles.title}>Forgot the parent PIN?</Text>
      <Text style={styles.text}>Prove it is you, then choose a new 4-number PIN.</Text>
      <Pressable hasTVPreferredFocus onPress={() => go("code")} style={({ focused }: any) => [styles.button, styles.wide, focused && styles.focused]} testID={testID ? `${testID}-use-code` : undefined}>
        <Text style={styles.buttonText}>Use my recovery code</Text>
      </Pressable>
      {passwordOk ? (
        <Pressable onPress={() => go("password")} style={({ focused }: any) => [styles.button, styles.wide, focused && styles.focused]} testID={testID ? `${testID}-use-password` : undefined}>
          <Text style={styles.buttonText}>Use my account password</Text>
        </Pressable>
      ) : null}
      <Text style={styles.note}>
        {passwordOk ? "" : "The account password option appears when “Remember login on this device” was on at sign in. "}
        No code and no password? On the TV open Android Settings → Apps → Charming MediaLab → Storage → Clear data, then sign
        in again. This removes profiles, favorites and settings on this TV only; your account and playlists from it are kept.
      </Text>
      <Pressable onPress={() => go("pin")} style={({ focused }: any) => [styles.button, focused && styles.focused]}>
        <Text style={styles.buttonText}>Back to the PIN</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", gap: 8 },
  card: { alignItems: "center", gap: 10, maxWidth: 520, alignSelf: "center", padding: 16, borderRadius: 16, borderWidth: 1, borderColor: glass.edge, backgroundColor: glass.panelStrong },
  title: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(15), textAlign: "center" },
  text: { color: "#E5D8FA", fontFamily: fonts.regular, fontSize: ph(10), textAlign: "center" },
  note: { color: tvColors.textMuted, fontFamily: fonts.regular, fontSize: ph(8.5), textAlign: "center", lineHeight: ph(12) },
  code: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(26), letterSpacing: 4, paddingVertical: 6 },
  error: { color: "#FCA5A5", fontFamily: fonts.medium, fontSize: ph(9) },
  input: { minWidth: 260, minHeight: ph(38), paddingHorizontal: 12, fontSize: ph(12), textAlign: "center" },
  row: { flexDirection: "row", gap: 10 },
  link: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 10, borderWidth: 2, borderColor: "transparent" },
  linkText: { color: tvColors.purpleSoft, fontFamily: fonts.semibold, fontSize: ph(10), textDecorationLine: "underline" },
  button: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 12, borderWidth: 2, borderColor: glass.buttonEdge, backgroundColor: glass.button, alignItems: "center" },
  wide: { minWidth: 280 },
  primary: { backgroundColor: "rgba(140,70,240,0.85)", borderColor: glass.selectedEdge },
  buttonText: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(10) },
  focused: glassFocus,
});
