import { useCallback, useEffect, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { usePathname, useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import Constants from "expo-constants";
import { useAuth } from "@/src/auth/AuthContext";
import { useAppPolicy } from "@/src/core/useAppPolicy";
import { useSettingsOpen } from "@/src/core/profiles";
import { effectiveEntitlements, renewalDue, renewalStage } from "@/src/core/entitlements";
import { storage } from "@/src/utils/storage";
import { fonts, glass, glassFocus } from "@/src/theme";

const SEEN_KEY = "charm_account_notices_seen_v1";
type Notice = { id: string; kicker: string; title: string; body: string; action: string | null; target: string | null };

const dayText = (at: number) => new Date(at * 1000).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });

/**
 * In-app messages that also go out through Mr. Charm, so a customer who left
 * Telegram still gets them: plan ending (7 days, 2 days, last day) and the
 * result of a payment they sent. Each one shows once; never over the player.
 */
export function AccountNotices() {
  const { entitlements: raw, status } = useAuth();
  const path = usePathname();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const [notice, setNotice] = useState<Notice | null>(null);
  // Never two popups at once: a required update wins. Kids' profiles (no Settings) get no plan or payment popups.
  const { update } = useAppPolicy();
  const updateRequired = update.required && update.version_code > Number(Constants.expoConfig?.android?.versionCode || 0);
  const mayManage = useSettingsOpen();

  useEffect(() => {
    if (status !== "signed_in" || updateRequired || !mayManage || !["/", "/index", "/home", "/settings"].includes(path)) { if (updateRequired) setNotice(null); return; }
    const ent = effectiveEntitlements(raw);
    if (!ent.enabled) return;
    let alive = true;
    void (async () => {
      const seen = await storage.getItem<string[]>(SEEN_KEY, []);
      const list = Array.isArray(seen) ? seen : [];
      const candidates: Notice[] = [];
      const pay = ent.latest_payment;
      if (pay) {
        candidates.push(pay.status === "approved"
          ? { id: `pay:${pay.reference}:approved`, kicker: "PAYMENT CONFIRMED", title: `${pay.plan_name} is active`, body: `Your payment (${pay.reference}) was confirmed. Enjoy ${pay.months} months of ${pay.plan_name}.`, action: null, target: null }
          : { id: `pay:${pay.reference}:${pay.status}`, kicker: pay.status === "reversed" ? "PAYMENT REVERSED" : "PAYMENT NOT CONFIRMED", title: "Your payment could not be confirmed",
            body: `${pay.reference}${pay.note ? `: ${pay.note}` : ""}. Contact an Admin if you think this is a mistake.`, action: "Pay for a plan", target: "/pay" });
      }
      // An unpaid invoice in its last 6 hours.
      const inv = ent.open_invoice;
      if (inv && inv.expires_at - Math.floor(Date.now() / 1000) <= 6 * 3600) {
        const hours = Math.max(1, Math.round((inv.expires_at - Math.floor(Date.now() / 1000)) / 3600));
        candidates.push({ id: `inv:${inv.reference}`, kicker: "INVOICE EXPIRES SOON", title: `Your invoice expires in about ${hours} hour${hours === 1 ? "" : "s"}`,
          body: `${inv.reference} for ${inv.plan_name}. Already paid? Send the transaction ID on the invoice, or the screenshot to Mr. Charm.`, action: "Open invoice", target: "/pay" });
      }
      const stage = renewalStage(ent), due = renewalDue(ent);
      if (stage && due) {
        const what = due.trial ? "Your free trial" : ent.status === "legacy" ? "Your membership" : `Your ${ent.plan?.name || ""} plan`.replace("  ", " ");
        // The owner's own words and discount offer (Plans & Lines → Messages → Reminder messages).
        const offer = ent.reminder_offer;
        const note = (due.trial ? offer?.trial_note : offer?.plan_note) || "";
        const d = offer?.discount;
        const deal = d ? `Special offer: code ${d.code} takes ${d.percent}% off ${d.plans.length ? d.plans.join(", ") : "any plan"} until ${dayText(d.ends_at)}.` : "";
        const next = due.trial && stage === "1d"
          ? "What you can do next: choose a plan to keep everything, or do nothing and move to the free plan (a selection of Live TV, no Video OnDemand). You can upgrade any time."
          : due.trial ? "Enjoying it? Choose a plan to keep everything after the trial." : "Renew now so there is no break. New time is added on top of what you have left.";
        candidates.push({ id: `renew:${due.until}:${stage}`, kicker: stage === "1d" ? "LAST DAY" : due.trial ? "FREE TRIAL ENDING SOON" : "PLAN ENDING SOON",
          title: stage === "1d" ? `${what} ends today` : `${what} ends in ${due.daysLeft} days`,
          body: [`It ends on ${dayText(due.until)}. ${next}`, note, deal].filter(Boolean).join("\n\n"),
          action: d ? `${due.trial ? "Choose a plan" : "Renew"} with ${d.percent}% off` : due.trial ? "See plans" : "Renew now",
          target: d ? `/pay?discount=${encodeURIComponent(d.code)}` : due.trial ? "/upgrade" : "/pay" });
      }
      const next = candidates.find((c) => !list.includes(c.id));
      if (!alive || !next) return;
      await storage.setItem(SEEN_KEY, [...list.slice(-40), next.id]);
      if (alive) setNotice(next);
    })();
    return () => { alive = false; };
  }, [mayManage, path, raw, status, updateRequired]);

  const close = useCallback(() => setNotice(null), []);
  const act = useCallback(() => {
    const target = notice?.target;
    setNotice(null);
    if (target) router.push(target as any);
  }, [notice, router]);

  if (!notice) return null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close} supportedOrientations={["portrait", "landscape"]}>
      <View style={styles.scrim}>
        <View style={[styles.card, { width: Math.min(width - 48, 560) }]} testID="account-notice">
          <LinearGradient colors={["rgba(122,62,214,0.42)", "rgba(26,11,51,0.96)"]} style={StyleSheet.absoluteFill} />
          <Text style={styles.kicker}>{notice.kicker}</Text>
          <Text style={styles.title}>{notice.title}</Text>
          <Text style={styles.body}>{notice.body}</Text>
          <View style={styles.actions}>
            <Pressable hasTVPreferredFocus={!notice.action} onPress={close} style={({ focused }: any) => [styles.button, focused && styles.focused]} testID="account-notice-close">
              <Text style={styles.buttonText}>{notice.action ? "Later" : "OK"}</Text>
            </Pressable>
            {notice.action ? (
              <Pressable hasTVPreferredFocus onPress={act} style={({ focused }: any) => [styles.button, styles.primary, focused && styles.focused]} testID="account-notice-action">
                <Text style={styles.buttonText}>{notice.action}</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: "rgba(7,3,16,0.72)", alignItems: "center", justifyContent: "center" },
  card: { borderRadius: 22, borderWidth: 1, borderColor: glass.edge, overflow: "hidden", padding: 20, gap: 10, backgroundColor: glass.drawer },
  kicker: { color: glass.kicker, fontFamily: fonts.semibold, fontSize: 10, letterSpacing: 1.6 },
  title: { color: "#fff", fontFamily: fonts.bold, fontSize: 20 },
  body: { color: "#EDE3FF", fontFamily: fonts.regular, fontSize: 14, lineHeight: 20 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 10, flexWrap: "wrap", marginTop: 4 },
  button: { minHeight: 44, paddingHorizontal: 16, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: glass.button, borderWidth: 1, borderColor: glass.buttonEdge },
  primary: { backgroundColor: "rgba(140,70,240,0.85)", borderColor: glass.selectedEdge },
  buttonText: { color: "#fff", fontFamily: fonts.semibold, fontSize: 14 },
  focused: glassFocus,
});
