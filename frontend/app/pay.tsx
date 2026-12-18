import React, { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Pressable, ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { PurpleTvShell, useIconRailFocusBoundary } from "@/src/components/PurpleTvShell";
import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { LocalQrCode } from "@/src/components/LocalQrCode";
import { TvSettingsTextInput as TextInput } from "@/src/components/TvSettingsTextInput";
import { useTvBackHandler } from "@/src/hooks/use-tv-back-to-guide";
import { useTvRouteEntryFocus } from "@/src/hooks/use-tv-route-entry-focus";
import { useAuth } from "@/src/auth/AuthContext";
import { useSettingsOpen } from "@/src/core/profiles";
import { ACCOUNT_API_BASE_URL } from "@/src/auth/accountApi";
import { useAppPolicy } from "@/src/core/useAppPolicy";
import { DEFAULT_WHATSAPP_URL } from "@/src/core/appPolicy";
import { effectiveEntitlements, formatPrice } from "@/src/core/entitlements";
import { INVOICE_FORMATS, invoiceDownloadUrl, liveOrders, orderStatusText, telegramProofLink, timeLeftText, type Order, type OrdersPayload } from "@/src/core/orders";
import { fonts, glass, glassFocus, tvColors, ph, phoneUi } from "@/src/theme";

type Step = "plan" | "method" | "invoice";
const money = (cents: number, currency: string) => formatPrice({ price_cents: cents, currency });

/**
 * Pay for a plan: choose a plan, choose a way to pay, get an invoice with a
 * reference unique to this account, pay, then send the transaction ID here or
 * a screenshot to Mr. Charm. An admin checks the money arrived, then the plan
 * turns on (this screen checks every minute while it waits).
 */
export default function PayScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ plan?: string; discount?: string }>();
  const { iconRailEntryTag } = useIconRailFocusBoundary();
  const { entitlements: raw, payments } = useAuth();
  const ent = effectiveEntitlements(raw);
  // Kids' profiles (Settings locked by the parent PIN) can't pay.
  const mayManage = useSettingsOpen();
  const entryFocus = useTvRouteEntryFocus(true, "pay");
  const [data, setData] = useState<OrdersPayload | null>(null);
  const [step, setStep] = useState<Step>("plan");
  const [planId, setPlanId] = useState<string | null>(null);
  // An extra Family & Friend invite package being bought instead of a plan.
  const [packageId, setPackageId] = useState<string | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [txn, setTxn] = useState("");
  // A code from a reminder ("Renew with 20% off") arrives already filled in.
  const [discountCode, setDiscountCode] = useState(() => String(params.discount || "").toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // Picking another way to pay for an invoice that is not paid yet (same reference).
  const [changing, setChanging] = useState(false);
  const { support } = useAppPolicy();
  const started = useRef(false);

  const load = useCallback(async () => {
    const result = await payments({ kind: "list" });
    if (result.error) { setMessage(result.error); return null; }
    setData(result.payload);
    // Keep the open invoice up to date (an admin may have approved or rejected it).
    setOrder((current) => (current ? result.payload?.orders.find((o) => o.reference === current.reference) || current : current));
    return result.payload;
  }, [payments]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void load().then((payload) => {
      if (payload && params.plan && payload.plans.some((p) => p.id === params.plan)) { setPlanId(params.plan); setStep("method"); }
    });
  }, [load, params.plan]);

  // While an invoice waits for an admin, look again every minute.
  useEffect(() => {
    if (order?.status !== "submitted") return;
    const timer = setInterval(() => { void load(); }, 60_000);
    return () => clearInterval(timer);
  }, [load, order?.status]);

  const back = useCallback(() => {
    if (step === "invoice") { setOrder(null); setStep("plan"); setMessage(null); return true; }
    if (step === "method" && changing) { setChanging(false); setStep("invoice"); return true; }
    if (step === "method") { setStep("plan"); return true; }
    router.replace("/upgrade");
    return true;
  }, [changing, router, step]);
  useTvBackHandler(back);

  const act = useCallback(async (work: () => Promise<string | null>) => {
    if (busy) return;
    setBusy(true); setMessage(null);
    try { const problem = await work(); if (problem) setMessage(problem); } finally { setBusy(false); }
  }, [busy]);

  const choosePlan = (id: string) => { setPlanId(id); setPackageId(null); setStep("method"); setMessage(null); };
  const choosePackage = (id: string) => { setPackageId(id); setPlanId(null); setStep("method"); setMessage(null); };
  const chooseMethod = (methodId: string) => act(async () => {
    if (changing && order) {
      const result = await payments({ kind: "method", reference: order.reference, methodId });
      if (result.error || !result.order) return result.error || "Could not change the payment method. Try again.";
      setOrder(result.order); setChanging(false); setStep("invoice"); void load();
      setMessage(`Now paying with ${result.order.method_name}. Your reference stays the same.`);
      return null;
    }
    if (packageId) {
      const bought = await payments({ kind: "create", planId: null, packageId, methodId });
      if (bought.error || !bought.order) return bought.error || "Could not make the invoice. Try again.";
      setOrder(bought.order); setTxn(""); setStep("invoice"); void load();
      return null;
    }
    if (!planId) return "Choose a plan first.";
    const result = await payments({ kind: "create", planId, methodId, discountCode: discountCode.trim() || undefined });
    if (result.error || !result.order) return result.error || "Could not make the invoice. Try again.";
    setOrder(result.order); setTxn(""); setStep("invoice"); void load();
    return null;
  });
  const markPaid = () => act(async () => {
    if (!order) return null;
    if (txn.trim().length < 4) return "Enter the transaction ID from your payment first.";
    const result = await payments({ kind: "paid", reference: order.reference, txnId: txn });
    if (result.error || !result.order) return result.error || "That didn't work. Try again.";
    setOrder(result.order); void load();
    setMessage("Sent. An admin will check the payment arrived, then turn your plan on.");
    return null;
  });
  const cancel = () => act(async () => {
    if (!order) return null;
    const result = await payments({ kind: "cancel", reference: order.reference });
    if (result.error) return result.error;
    setOrder(null); setStep("plan"); void load();
    setMessage("Invoice canceled.");
    return null;
  });
  const openOrder = (o: Order) => { setOrder(o); setTxn(o.txn_id || ""); setStep("invoice"); setMessage(null); };

  const plan = data?.plans.find((p) => p.id === planId) || null;
  const invitePkg = data?.invitePackages.packages.find((p) => p.id === packageId) || null;
  const waiting = data ? liveOrders(data.orders) : [];
  const method = order && data ? data.methods.find((m) => m.id === order.method_id) : null;
  const proofLink = order ? telegramProofLink(data?.botUsername || null, order.reference) : null;
  const copyPage = order ? invoiceDownloadUrl(ACCOUNT_API_BASE_URL, order) : null;
  const download = (url: string | null) => { if (url) void Linking.openURL(url).catch(() => setMessage("Could not open the download. Try again.")); };
  const share = () => {
    if (!order || !copyPage) return;
    void Share.share({ message: `Charming MediaLab ${order.status === "approved" ? "receipt" : "invoice"} ${order.reference}: ${order.plan_name}, ${order.months} months, ${money(order.amount_cents, order.currency)}. ${copyPage}` })
      .catch(() => setMessage("Could not open sharing. Try again."));
  };
  // Direct links to the owner: from the service (WhatsApp from App controls, Telegram falls back to the owner's username).
  const whatsapp = data?.contact.whatsapp_url || support.whatsapp_url || DEFAULT_WHATSAPP_URL;
  const telegramLink = data?.contact.telegram_url || support.telegram_url;
  const openLink = (url: string, name: string) => { if (url) void Linking.openURL(url).catch(() => setMessage(`Could not open ${name}.`)); };

  return (
    <PurpleTvShell active="/settings">
      <View style={styles.page}>
        <GlassBackdrop />
        <View style={styles.header}>
          <View>
            <Text style={styles.kicker}>PLANS & UPGRADE</Text>
            <Text style={styles.title}>Pay for a plan</Text>
          </View>
          <Pressable
            ref={entryFocus.targetRef as any}
            hasTVPreferredFocus={entryFocus.preferredFocus}
            nextFocusLeft={iconRailEntryTag}
            onFocus={entryFocus.onFocus}
            onBlur={entryFocus.onBlur}
            onPress={back}
            style={({ focused }: any) => [styles.back, focused && styles.focused]}
            testID="pay-back"
          >
            <Ionicons name="arrow-back" size={14} color="#fff" />
            <Text style={styles.backText}>{step === "plan" ? "Plans & Upgrade" : "Back"}</Text>
          </Pressable>
        </View>
        <View style={styles.steps}>
          {(["plan", "method", "invoice"] as Step[]).map((s, i) => (
            <Text key={s} style={[styles.step, step === s && styles.stepOn]}>{`${i + 1} ${s === "plan" ? "Plan" : s === "method" ? "Payment" : "Invoice"}`}</Text>
          ))}
        </View>
        {message ? <Text accessibilityLiveRegion="polite" style={styles.message}>{message}</Text> : null}
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {!mayManage ? (
            <View style={styles.card} testID="pay-locked"><Text style={styles.cardTitle}>Ask the account owner</Text><Text style={styles.help}>{"Plans and payments are managed from the main profile. Ask a parent to unlock Settings with the PIN."}</Text></View>
          ) : !ent.enabled ? (
            <View style={styles.card}><Text style={styles.cardTitle}>Everything is included</Text><Text style={styles.help}>Your account has full access. There is nothing to pay for.</Text></View>
          ) : !data ? (
            <View style={styles.card}><Text style={styles.help}>{message ? "Try again in a moment." : "Loading your plans…"}</Text></View>
          ) : !data.methods.length ? (
            <View style={styles.card}><Text style={styles.cardTitle}>{"Paying here isn't set up yet"}</Text><Text style={styles.help}>Use a gift code on the Plans & Upgrade page, or contact support.</Text></View>
          ) : step === "invoice" && order ? (
            <>
              <Text style={styles.section}>Your invoice</Text>
              <View style={styles.card} testID="pay-invoice">
                <View style={styles.invoiceRow}>
                  <View style={styles.invoiceMain}>
                    <Text style={styles.label}>Reference: put this in the payment note</Text>
                    <Text style={styles.reference} selectable testID="pay-reference">{order.reference}</Text>
                    <View style={styles.facts}>
                      <Fact label="Amount" value={money(order.amount_cents, order.currency)} />
                      {order.discount_code && order.original_cents != null ? <Fact label="Discount" value={`${order.discount_code} · was ${money(order.original_cents, order.currency)}`} /> : null}
                      <Fact label="Plan" value={`${order.plan_name}, ${order.months} months`} />
                      {order.status === "open" ? <Fact label="Pay within" value={timeLeftText(order.expires_at)} /> : null}
                    </View>
                    <Text style={styles.label}>Pay with {order.method_name}</Text>
                    {method?.details ? <Text style={styles.payTo} selectable>{method.details}</Text> : null}
                    {method?.instructions ? <Text style={styles.help}>{method.instructions}</Text> : null}
                    <Text style={[styles.status, order.status === "approved" ? styles.good : order.status === "rejected" ? styles.bad : null]}>{orderStatusText(order)}</Text>
                    {order.status === "rejected" && order.decision_note ? <Text style={styles.help}>Reason: {order.decision_note}</Text> : null}
                  </View>
                  {proofLink && ["open", "submitted"].includes(order.status) ? (
                    <View style={styles.qrBox}>
                      <LocalQrCode value={proofLink} size={ph(112)} />
                      <Text style={styles.qrText}>Scan with your phone to send your screenshot to Mr. Charm</Text>
                    </View>
                  ) : null}
                </View>
              </View>
              {copyPage ? (
                <>
                  <Text style={styles.section}>{order.status === "approved" ? "Download your receipt" : "Download a copy"}</Text>
                  <View style={styles.card} testID="pay-download">
                    {phoneUi ? (
                      <>
                        <Text style={styles.help}>Choose a format. Once your payment is approved, the same link gives you a receipt.</Text>
                        <View style={styles.buttons}>
                          {INVOICE_FORMATS.map((f) => <Button key={f.ext} icon={f.ext === "pdf" ? "document-text-outline" : f.ext === "png" || f.ext === "svg" ? "image-outline" : f.ext === "html" ? "globe-outline" : "reader-outline"}
                            label={f.label} onPress={() => download(invoiceDownloadUrl(ACCOUNT_API_BASE_URL, order, f.ext))} testID={`pay-download-${f.ext}`} />)}
                          <Button primary icon="share-social-outline" label="Share" onPress={share} testID="pay-share" />
                        </View>
                      </>
                    ) : (
                      <View style={styles.invoiceRow}>
                        <LocalQrCode value={copyPage} size={ph(112)} />
                        <View style={styles.invoiceMain}>
                          <Text style={styles.help}>Scan with your phone to download this {order.status === "approved" ? "receipt" : "invoice"}.</Text>
                          <Text style={styles.note}>{INVOICE_FORMATS.map((f) => f.label).join(" · ")}</Text>
                          <Text style={styles.note}>The link is private to you. Once your payment is approved it gives you a receipt.</Text>
                        </View>
                      </View>
                    )}
                  </View>
                </>
              ) : null}
              {["open", "submitted"].includes(order.status) ? (
                <>
                  <Text style={styles.section}>{order.status === "open" ? "After you pay" : "Change the transaction ID"}</Text>
                  <View style={styles.card}>
                    <Text style={styles.help}>Type the transaction ID from your payment. An admin checks the money arrived before your plan turns on.</Text>
                    <TextInput value={txn} onChangeText={(v) => setTxn(v.slice(0, 100))} placeholder="Transaction ID, like 7F3K29QX" autoCapitalize="characters" autoCorrect={false}
                      style={styles.input} onSubmitEditing={() => void markPaid()} testID="pay-txn" />
                    <View style={styles.buttons}>
                      <Button primary icon="checkmark-circle-outline" label={busy ? "Sending…" : "I have paid"} onPress={() => void markPaid()} testID="pay-paid" />
                      {order.status === "open" ? <Button icon="swap-horizontal-outline" label="Change payment method" onPress={() => { setChanging(true); setStep("method"); setMessage(null); }} testID="pay-change-method" /> : null}
                    {order.status === "open" ? <Button icon="close-circle-outline" label="Cancel invoice" onPress={() => void cancel()} testID="pay-cancel" /> : null}
                    </View>
                  </View>
                </>
              ) : (
                <View style={styles.buttons}>
                  <Button primary icon="sparkles-outline" label={order.status === "approved" ? "Back to Plans & Upgrade" : "Make a new invoice"}
                    onPress={() => { if (order.status === "approved") router.replace("/upgrade"); else { setOrder(null); setStep("plan"); } }} testID="pay-done" />
                </View>
              )}
              {whatsapp || telegramLink ? (
                <>
                  <Text style={styles.section}>Message us directly</Text>
                  <View style={styles.card} testID="pay-support">
                    <Text style={styles.help}>Questions about paying, or want to send your proof to a person? Reach us here{order ? ` and mention ${order.reference}` : ""}.</Text>
                    {phoneUi ? (
                      <View style={styles.buttons}>
                        {whatsapp ? <Button primary icon="logo-whatsapp" label="Message us on WhatsApp" onPress={() => openLink(whatsapp, "WhatsApp")} testID="pay-whatsapp" /> : null}
                        {telegramLink ? <Button icon="paper-plane-outline" label="Message us on Telegram" onPress={() => openLink(telegramLink, "Telegram")} testID="pay-telegram" /> : null}
                      </View>
                    ) : (
                      <View style={styles.contactRow}>
                        {whatsapp ? <View style={styles.qrBox}><LocalQrCode value={whatsapp} size={ph(84)} /><Text style={styles.qrText}>WhatsApp</Text></View> : null}
                        {telegramLink ? <View style={styles.qrBox}><LocalQrCode value={telegramLink} size={ph(84)} /><Text style={styles.qrText}>Telegram</Text></View> : null}
                        <View style={styles.invoiceMain}><Text style={styles.note}>Scan with your phone to open a chat with us.</Text></View>
                      </View>
                    )}
                  </View>
                </>
              ) : null}
            </>
          ) : step === "method" && (plan || invitePkg || (changing && order)) ? (
            <>
              <Text style={styles.section}>{changing && order ? `Pay another way for ${order.reference}` : invitePkg ? "How will you pay for an extra invite?" : `How will you pay for ${plan?.name}?`}</Text>
              <Text style={styles.note}>{changing && order ? "Your reference and amount stay the same; only the payment details change."
                : invitePkg ? `${money(invitePkg.price_cents, invitePkg.currency)}: your friend gets ${invitePkg.months} months of ${invitePkg.plan_name}. It doesn't use any of your devices. Your friend keeps it while you keep your plan at the same tier or higher.`
                : plan ? `${money(plan.price_cents, plan.currency)} for ${plan.months} months. You'll pay outside the app, then an admin confirms it.` : ""}</Text>
              {changing || invitePkg ? null : (
                <TextInput value={discountCode} onChangeText={(v) => setDiscountCode(v.toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24))} placeholder="Discount code (optional)"
                  autoCapitalize="characters" autoCorrect={false} style={styles.input} testID="pay-discount" />
              )}
              <View style={styles.grid}>
                {data.methods.map((m) => (
                  <Option key={m.id} title={m.name} sub={m.kind === "crypto" ? "Crypto transfer" : "Manual transfer, checked by an admin"} icon={m.kind === "crypto" ? "logo-bitcoin" : /cash ?app/i.test(m.name) ? "cash-outline" : /paysend/i.test(m.name) ? "send-outline" : m.kind === "bank" ? "business-outline" : m.kind === "card" ? "card-outline" : "wallet-outline"}
                    onPress={() => void chooseMethod(m.id)} testID={`pay-method-${m.id}`} />
                ))}
              </View>
            </>
          ) : (
            <>
              {waiting.length ? (
                <>
                  <Text style={styles.section}>Your invoices</Text>
                  <View style={styles.grid}>
                    {waiting.map((o) => <Option key={o.reference} title={o.reference} sub={`${o.plan_name} · ${money(o.amount_cents, o.currency)} · ${orderStatusText(o)}`} icon="receipt-outline" onPress={() => openOrder(o)} testID={`pay-order-${o.reference}`} />)}
                  </View>
                </>
              ) : null}
              {data.orders.some((o) => o.status === "approved") ? (
                <>
                  <Text style={styles.section}>Your receipts</Text>
                  <View style={styles.grid}>
                    {data.orders.filter((o) => o.status === "approved").slice(0, 6).map((o) => (
                      <Option key={o.reference} title={o.reference} sub={`${o.plan_name} · ${money(o.amount_cents, o.currency)} · paid${o.decided_at ? " " + new Date(o.decided_at * 1000).toLocaleDateString() : ""}`}
                        icon="document-text-outline" onPress={() => openOrder(o)} testID={`pay-receipt-${o.reference}`} />
                    ))}
                  </View>
                </>
              ) : null}
              <Text style={styles.section}>Choose your plan</Text>
              <View style={styles.grid}>
                {data.plans.map((p) => (
                  <Option key={p.id} title={p.name} price={money(p.price_cents, p.currency)} sub={`${p.months} months · ${money(Math.round(p.price_cents / p.months), p.currency)}/month`}
                    current={ent.plan?.id === p.id} onPress={() => choosePlan(p.id)} testID={`pay-plan-${p.id}`} />
                ))}
              </View>
              <Text style={styles.note}>{ent.via_invite
                ? "Your plan now comes from a Family & Friend invite. A plan you buy is your own from today (the invited time isn't carried over) and no longer depends on the person who invited you."
                : "Every paid plan includes all Live TV channels, Video OnDemand and Multiview. Time is added to any plan you already have."}</Text>
              {data.invitePackages.packages.length ? (
                <>
                  <Text style={styles.section}>Extra Family & Friend invites</Text>
                  <Text style={styles.note}>{`You can buy ${data.invitePackages.remaining} more this billing cycle. Your friend gets your plan, and it doesn't use any of your devices.`}</Text>
                  <View style={styles.grid}>
                    {data.invitePackages.packages.map((p) => (
                      <Option key={p.id} title={`${p.months} months for a friend`} price={money(p.price_cents, p.currency)} sub={`Extra invite · ${p.plan_name}`} icon="gift-outline"
                        onPress={() => choosePackage(p.id)} testID={`pay-invite-${p.id}`} />
                    ))}
                  </View>
                </>
              ) : null}
              <Text style={styles.note}>{"Prefer your phone? Link Mr. Charm in Settings → Account, then send /pay to Mr. Charm in Telegram to get the same invoice there."}</Text>
            </>
          )}
        </ScrollView>
      </View>
    </PurpleTvShell>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return <View><Text style={styles.label}>{label}</Text><Text style={styles.value}>{value}</Text></View>;
}

function Option({ title, sub, price, icon, current, onPress, testID }: { title: string; sub: string; price?: string; icon?: React.ComponentProps<typeof Ionicons>["name"]; current?: boolean; onPress: () => void; testID?: string }) {
  return (
    <Pressable onPress={onPress} style={({ focused }: any) => [styles.option, current && styles.optionCurrent, focused && styles.focused]} testID={testID}>
      <View style={styles.optionTop}>
        {icon ? <Ionicons name={icon} size={14} color="#fff" /> : null}
        <Text style={styles.optionTitle}>{title}</Text>
      </View>
      {price ? <Text style={styles.optionPrice}>{price}</Text> : null}
      <Text style={styles.optionSub}>{sub}</Text>
      {current ? <Text style={styles.badge}>YOUR PLAN</Text> : null}
    </Pressable>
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
  steps: { flexDirection: "row", gap: 6, marginTop: 6 },
  step: { color: glass.kicker, fontFamily: fonts.medium, fontSize: ph(8), paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, borderWidth: 1, borderColor: glass.edgeSoft },
  stepOn: { color: "#fff", backgroundColor: glass.selected, borderColor: glass.selectedEdge },
  message: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(10), backgroundColor: glass.selected, borderColor: glass.selectedEdge, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7, marginTop: 6 },
  content: { paddingTop: 10, paddingBottom: 40, gap: 12 },
  card: { gap: 8, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: glass.edge, backgroundColor: glass.panelStrong },
  cardTitle: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(15) },
  section: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(12), marginTop: 4, borderLeftWidth: 3, borderLeftColor: glass.pink, paddingLeft: 7 },
  help: { color: "#E5D8FA", fontFamily: fonts.regular, fontSize: ph(10), lineHeight: ph(14) },
  note: { color: tvColors.textMuted, fontFamily: fonts.regular, fontSize: ph(8.5), lineHeight: ph(12) },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  option: { width: ph(190), gap: 3, padding: 12, borderRadius: 16, borderWidth: 1, borderColor: glass.edgeSoft, backgroundColor: glass.panelStrong },
  optionCurrent: { borderColor: glass.selectedEdge, borderWidth: 2 },
  optionTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  optionTitle: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(12), flexShrink: 1 },
  optionPrice: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(18) },
  optionSub: { color: "#E5D8FA", fontFamily: fonts.regular, fontSize: ph(9) },
  badge: { alignSelf: "flex-start", color: "#fff", fontFamily: fonts.bold, fontSize: ph(6.5), paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: "hidden", backgroundColor: "#16A34A", marginTop: 4 },
  invoiceRow: { flexDirection: "row", gap: 16, alignItems: "flex-start" },
  invoiceMain: { flex: 1, gap: 6 },
  label: { color: glass.kicker, fontFamily: fonts.medium, fontSize: ph(8.5) },
  value: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(11) },
  reference: { alignSelf: "flex-start", color: "#fff", fontFamily: fonts.bold, fontSize: ph(20), letterSpacing: 1, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10, borderWidth: 1, borderColor: glass.selectedEdge, backgroundColor: glass.selected },
  facts: { flexDirection: "row", flexWrap: "wrap", gap: 18, marginVertical: 2 },
  payTo: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(12) },
  status: { alignSelf: "flex-start", color: "#fff", fontFamily: fonts.bold, fontSize: ph(9), paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, overflow: "hidden", backgroundColor: "#B45309", marginTop: 4 },
  good: { backgroundColor: "#16A34A" },
  bad: { backgroundColor: glass.live },
  qrBox: { alignItems: "center", gap: 6, width: ph(130) },
  qrText: { color: "#E5D8FA", fontFamily: fonts.regular, fontSize: ph(8), textAlign: "center" },
  contactRow: { flexDirection: "row", gap: 16, alignItems: "center" },
  input: { minHeight: ph(38), paddingHorizontal: 12, fontSize: ph(12), maxWidth: 360 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  button: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 12, borderWidth: 2, borderColor: glass.buttonEdge, backgroundColor: glass.button },
  primary: { backgroundColor: "rgba(140,70,240,0.85)", borderColor: glass.selectedEdge },
  buttonText: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(10) },
  focused: glassFocus,
});
