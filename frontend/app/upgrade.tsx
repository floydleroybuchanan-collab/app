import React, { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { PurpleTvShell, useIconRailFocusBoundary } from "@/src/components/PurpleTvShell";
import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { TvSettingsTextInput as TextInput } from "@/src/components/TvSettingsTextInput";
import { useTvBackHandler } from "@/src/hooks/use-tv-back-to-guide";
import { useTvRouteEntryFocus } from "@/src/hooks/use-tv-route-entry-focus";
import { goToTab } from "@/src/utils/goToTab";
import { useAuth } from "@/src/auth/AuthContext";
import { useSettingsOpen } from "@/src/core/profiles";
import { effectiveEntitlements, formatPrice, type PlanFeature, type PlanSummary } from "@/src/core/entitlements";
import { fonts, glass, glassFocus, tvColors, ph } from "@/src/theme";

const FEATURE_TEXT: Record<PlanFeature, string> = {
  supplied_channels: "All Live TV channels",
  free_channels: "A selection of free Live TV channels",
  vod: "Video OnDemand",
  multiview: "Multiview (several channels at once)",
  priority_support: "Priority support",
  early_access: "Early access to new versions",
};

function dateText(seconds: number | null | undefined): string {
  if (!seconds) return "";
  return new Date(seconds * 1000).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

function statusText(status: string | undefined): string {
  switch (status) {
    case "trial": return "Free trial";
    case "active": return "Active";
    case "legacy": return "Member";
    default: return "Free plan";
  }
}

/** Plans & Upgrade: current plan, free trial, every tier, gift codes and payment. */
export default function UpgradeScreen() {
  const router = useRouter();
  const { iconRailEntryTag } = useIconRailFocusBoundary();
  const { entitlements: raw, startTrial, redeemCode, refreshEntitlements } = useAuth();
  const ent = effectiveEntitlements(raw);
  // Kids' profiles (Settings locked by the parent PIN) can't buy or start trials.
  const mayManage = useSettingsOpen();
  const entryFocus = useTvRouteEntryFocus(true, "upgrade");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => { void refreshEntitlements(); }, [refreshEntitlements]);

  const back = useCallback(() => { goToTab(router, "/settings"); return true; }, [router]);
  useTvBackHandler(back);

  const run = useCallback(async (action: () => Promise<string | null>, success: string) => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const problem = await action();
      setMessage(problem || success);
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const plans = (ent.plans || []).filter((plan) => plan.id !== "free");
  const free = (ent.plans || []).find((plan) => plan.id === "free");

  return (
    <PurpleTvShell active="/settings">
      <View style={styles.page}>
        <GlassBackdrop />
        <View style={styles.header}>
          <View>
            <Text style={styles.kicker}>YOUR PLAN</Text>
            <Text style={styles.title}>Plans & Upgrade</Text>
          </View>
          <Pressable
            ref={entryFocus.targetRef as any}
            hasTVPreferredFocus={entryFocus.preferredFocus}
            nextFocusLeft={iconRailEntryTag}
            onFocus={entryFocus.onFocus}
            onBlur={entryFocus.onBlur}
            onPress={back}
            style={({ focused }: any) => [styles.back, focused && styles.focused]}
            testID="upgrade-back"
          >
            <Ionicons name="arrow-back" size={14} color="#fff" />
            <Text style={styles.backText}>All Settings</Text>
          </Pressable>
        </View>
        {message ? <Text accessibilityLiveRegion="polite" style={styles.message}>{message}</Text> : null}
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {!mayManage ? (
            <View style={styles.card} testID="upgrade-locked"><Text style={styles.cardTitle}>Ask the account owner</Text><Text style={styles.help}>{"Plans and payments are managed from the main profile. Ask a parent to unlock Settings with the PIN."}</Text></View>
          ) : !ent.enabled ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Everything is included</Text>
              <Text style={styles.help}>Your account has full access. There is nothing to upgrade.</Text>
            </View>
          ) : (
            <>
              <View style={styles.card} testID="upgrade-current">
                <Text style={styles.cardKicker}>{statusText(ent.status)}</Text>
                <Text style={styles.cardTitle}>{ent.plan?.name || "Free"}</Text>
                <Text style={styles.help}>
                  {ent.paid_until ? `${ent.status === "trial" ? "Trial ends" : "Paid until"} ${dateText(ent.paid_until)}. ` : ""}
                  {`${ent.connections} device${ent.connections === 1 ? "" : "s"} at once · ${ent.profiles} profile${ent.profiles === 1 ? "" : "s"}`}
                </Text>
                {ent.features?.length ? (
                  <View style={styles.list}>{ent.features.map((f) => <Line key={f} text={FEATURE_TEXT[f]} />)}</View>
                ) : (
                  <Text style={styles.note}>The free plan has your own playlists, the TV Guide and the player. All Live TV channels and Video OnDemand come with a paid plan.</Text>
                )}
              </View>

              {ent.trial?.available ? (
                <View style={[styles.card, styles.trialCard]}>
                  <Text style={styles.cardTitle}>Try everything free for {ent.trial.days} days</Text>
                  <Text style={styles.help}>No payment needed. When it ends you go back to the free plan; nothing is charged.</Text>
                  <Button primary icon="sparkles-outline" label={busy ? "Starting…" : `Start my ${ent.trial.days}-day free trial`}
                    onPress={() => void run(startTrial, `Your free trial has started. Enjoy!`)} testID="upgrade-start-trial" />
                </View>
              ) : null}

              <Text style={styles.section}>Plans</Text>
              <View style={styles.plans}>
                {free ? <PlanCard plan={free} current={ent.plan?.id === free.id} /> : null}
                {plans.map((plan) => <PlanCard key={plan.id} plan={plan} current={ent.plan?.id === plan.id} best={plan.tier === Math.max(...plans.map((p) => p.tier))}
                  onPay={ent.payment_methods?.length ? () => router.push({ pathname: "/pay", params: { plan: plan.id } }) : undefined} />)}
              </View>

              <Text style={styles.section}>Pay for a plan</Text>
              <View style={styles.card}>
                {ent.payment_methods?.length ? (
                  <>
                    <Text style={styles.help}>Ways to pay: {ent.payment_methods.join(", ")}.</Text>
                    <Text style={styles.note}>You get an invoice with your own reference. Pay, send the transaction ID or a screenshot, and an admin turns your plan on once the payment arrives.</Text>
                    <Button primary icon="receipt-outline" label="Pay for a plan" onPress={() => router.push("/pay")} testID="upgrade-pay" />
                  </>
                ) : (
                  <Text style={styles.help}>Online payment is coming soon. For now, get a gift code from us and enter it below.</Text>
                )}
              </View>

              <Text style={styles.section}>Have a gift code?</Text>
              <View style={styles.card}>
                <TextInput
                  value={code}
                  onChangeText={(value) => setCode(value.toUpperCase().slice(0, 20))}
                  placeholder="XXXX-XXXX-XXXX"
                  autoCapitalize="characters"
                  autoCorrect={false}
                  style={styles.input}
                  onSubmitEditing={() => void run(() => redeemCode(code), "Code accepted. Your plan is updated.")}
                  testID="upgrade-code"
                />
                <Button icon="gift-outline" label={busy ? "Checking…" : "Use code"}
                  onPress={() => void run(async () => { const r = await redeemCode(code); if (!r) setCode(""); return r; }, "Code accepted. Your plan is updated.")}
                  testID="upgrade-redeem" />
              </View>
            </>
          )}
        </ScrollView>
      </View>
    </PurpleTvShell>
  );
}

function PlanCard({ plan, current, best, onPay }: { plan: PlanSummary; current: boolean; best?: boolean; onPay?: () => void }) {
  const perMonth = plan.months > 0 ? formatPrice({ price_cents: Math.round(plan.price_cents / plan.months), currency: plan.currency }) : null;
  return (
    <View style={[styles.planCard, current && styles.planCurrent]} testID={`upgrade-plan-${plan.id}`}>
      {best ? <Text style={styles.badge}>BEST VALUE</Text> : current ? <Text style={styles.badge}>YOUR PLAN</Text> : null}
      <Text style={styles.planName}>{plan.name}</Text>
      <Text style={styles.planPrice}>{formatPrice(plan)}</Text>
      <Text style={styles.note}>{plan.months > 0 ? `${plan.months} months${perMonth ? ` · ${perMonth}/month` : ""}` : "Always free"}</Text>
      <View style={styles.list}>
        <Line text={`${plan.connections} device${plan.connections === 1 ? "" : "s"} at once`} />
        <Line text={`${plan.profiles} profile${plan.profiles === 1 ? "" : "s"}`} />
        {plan.features.map((f) => <Line key={f} text={FEATURE_TEXT[f]} />)}
        {!plan.features.length ? <Line text="Your own playlists, TV Guide and player" /> : null}
      </View>
      {onPay ? <Button icon="card-outline" label={current ? "Add time" : "Choose"} onPress={onPay} testID={`upgrade-pay-${plan.id}`} /> : null}
    </View>
  );
}

function Line({ text }: { text: string }) {
  return (
    <View style={styles.line}>
      <Ionicons name="checkmark-circle" size={13} color="#34D399" />
      <Text style={styles.lineText}>{text}</Text>
    </View>
  );
}

function Button({ label, icon, onPress, primary, testID }: { label: string; icon: React.ComponentProps<typeof Ionicons>["name"]; onPress: () => void; primary?: boolean; testID?: string }) {
  return (
    <Pressable onPress={onPress} style={({ focused }: any) => [styles.button, primary && styles.primary, focused && styles.focused]} testID={testID}>
      <Ionicons name={icon} size={14} color="#fff" />
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, padding: 14, backgroundColor: glass.page },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: ph(44) },
  kicker: { color: glass.kicker, fontFamily: fonts.semibold, fontSize: ph(8), letterSpacing: 1.6 },
  title: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(22) },
  back: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 12, borderWidth: 2, borderColor: glass.buttonEdge, backgroundColor: glass.button },
  backText: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(10) },
  message: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(10), backgroundColor: glass.selected, borderColor: glass.selectedEdge, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7, marginTop: 6 },
  content: { paddingTop: 10, paddingBottom: 40, gap: 12 },
  card: { gap: 8, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: glass.edge, backgroundColor: glass.panelStrong },
  trialCard: { borderColor: "#34D399", borderWidth: 2 },
  cardKicker: { color: tvColors.purpleSoft, fontFamily: fonts.bold, fontSize: ph(8), letterSpacing: 1.4 },
  cardTitle: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(15) },
  section: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(12), marginTop: 4, borderLeftWidth: 3, borderLeftColor: glass.pink, paddingLeft: 7 },
  help: { color: "#E5D8FA", fontFamily: fonts.regular, fontSize: ph(10), lineHeight: ph(14) },
  note: { color: tvColors.textMuted, fontFamily: fonts.regular, fontSize: ph(8.5), lineHeight: ph(12) },
  plans: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  planCard: { width: ph(190), gap: 4, padding: 12, borderRadius: 16, borderWidth: 1, borderColor: glass.edgeSoft, backgroundColor: glass.panelStrong },
  planCurrent: { borderColor: glass.selectedEdge, borderWidth: 2 },
  badge: { alignSelf: "flex-start", color: "#fff", fontFamily: fonts.bold, fontSize: ph(6.5), paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: "hidden", backgroundColor: "#16A34A" },
  planName: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(12) },
  planPrice: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(18) },
  list: { gap: 4, marginTop: 4 },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  lineText: { color: "#E5D8FA", fontFamily: fonts.regular, fontSize: ph(9), flexShrink: 1 },
  input: { minHeight: ph(38), paddingHorizontal: 12, fontSize: ph(12), maxWidth: 360 },
  button: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 12, borderWidth: 2, borderColor: glass.buttonEdge, backgroundColor: glass.button },
  primary: { backgroundColor: "rgba(140,70,240,0.85)", borderColor: glass.selectedEdge },
  buttonText: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(10) },
  focused: glassFocus,
});
