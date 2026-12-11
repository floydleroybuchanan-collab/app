import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useEntitlements } from "@/src/core/entitlements";
import { fonts, glass, glassFocus, tvColors, ph } from "@/src/theme";

/**
 * Shown in place of a feature the account's plan does not include, with a way
 * to see the plans (and the free trial when it is still available).
 */
export function PlanLock({ feature, onBack, testID }: { feature: string; onBack?: () => void; testID?: string }) {
  const router = useRouter();
  const ent = useEntitlements();
  const trial = ent.trial?.available ? ent.trial.days : 0;
  return (
    <View style={styles.wrap} testID={testID}>
      <Ionicons name="lock-closed" size={34} color={tvColors.purpleSoft} />
      <Text style={styles.title}>{feature} is part of the paid plans</Text>
      <Text style={styles.text}>
        {trial ? `Start a free ${trial}-day trial to try it, or choose a plan.` : "Choose a plan to unlock it."}
      </Text>
      <View style={styles.row}>
        <Pressable hasTVPreferredFocus onPress={() => router.push("/upgrade" as any)} style={({ focused }: any) => [styles.button, styles.primary, focused && styles.focused]} testID={testID ? `${testID}-plans` : undefined}>
          <Ionicons name="sparkles-outline" size={14} color="#fff" />
          <Text style={styles.buttonText}>{trial ? "Start free trial" : "See plans"}</Text>
        </Pressable>
        {onBack ? (
          <Pressable onPress={onBack} style={({ focused }: any) => [styles.button, focused && styles.focused]}>
            <Text style={styles.buttonText}>Back</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 24 },
  title: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(15), textAlign: "center" },
  text: { color: "#E5D8FA", fontFamily: fonts.regular, fontSize: ph(10), textAlign: "center", maxWidth: 460 },
  row: { flexDirection: "row", gap: 10, marginTop: 6 },
  button: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 16, paddingVertical: 9, borderRadius: 12, borderWidth: 2, borderColor: glass.buttonEdge, backgroundColor: glass.button },
  primary: { backgroundColor: "rgba(140,70,240,0.85)", borderColor: glass.selectedEdge },
  buttonText: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(10) },
  focused: glassFocus,
});
