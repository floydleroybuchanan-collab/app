import React, { useCallback, useEffect, useRef, useState } from "react";
import { DeviceEventEmitter, Platform, Pressable, requireNativeComponent, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { PurpleTvShell, usePurpleTvDrawer } from "@/src/components/PurpleTvShell";
import { stopAllPlaybackSessions } from "@/src/core/playbackSession";
import { usePhoneUi } from "@/src/utils/tvLayout";
import { useActiveProfile } from "@/src/core/profiles";
import { canUse, useEntitlements } from "@/src/core/entitlements";
import { PlanLock } from "@/src/components/PlanLock";
import { requestNativeFocusWithRetry } from "@/src/utils/tvFocus";

const NativeVod = requireNativeComponent<{ style?: any; startSection?: string; phone?: boolean }>("CharmVodSurface");

/** Native start section: Home, a Settings pane, or a title page from Live TV. */
function startSectionFor(section?: string, pane?: string): string {
  if (section && VOD_TITLE_LINK.test(section)) return section;
  if (section !== "settings") return "home";
  return pane && /^screen_[a-z_]+$/.test(pane) ? `settings:${pane}` : "settings";
}
const VOD_TITLE_LINK = /^(movie|tv_show):[^\s]{1,300}$/;

/**
 * VOD is a built-in screen of ONE MainActivity, not a second app or splash.
 * Mount the native NavHost immediately instead of gating it on Live TV cleanup.
 * Native navigation must never remount the route or cover it with a black overlay.
 */
export default function VideoOnDemandScreen() {
  const phoneUi = usePhoneUi();
  const profile = useActiveProfile();
  const planAllowsVod = canUse(useEntitlements(), "vod");
  // "pane", not "screen": React Navigation strips params.screen as a nested-route key.
  const { section, pane } = useLocalSearchParams<{ section?: string; pane?: string }>();
  const { closeDrawer, openDrawer, focusIconRail } = usePurpleTvDrawer();
  const router = useRouter();
  const sectionRef = useRef(section);
  sectionRef.current = section;
  const [immersive, setImmersive] = useState(false);
  const [mountError, setMountError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const enteredAt = useRef(0);
  const retryRef = useRef<any>(null);
  const retryFocusedRef = useRef(false);
  const focusedRef = useRef(false);
  const autoRetriedRef = useRef(false);

  // The error replaces the native page, so the remote needs a new home on Retry.
  useEffect(() => {
    if (!mountError) return;
    retryFocusedRef.current = false;
    return requestNativeFocusWithRetry(() => retryRef.current, [0, 60, 160, 320, 640], () => retryFocusedRef.current);
  }, [mountError]);

  useEffect(() => {
    const openDrawerOrReturnToSettings = () => {
      if (!focusedRef.current) return;
      // VOD Settings was opened from the Settings page, so Back returns there.
      if (sectionRef.current === "settings") {
        router.setParams({ section: undefined, pane: undefined } as any);
        router.replace("/settings?section=vod" as any);
        return;
      }
      // A phone has no side drawer: Back from a main VOD page goes to Live TV.
      if (phoneUi) {
        router.replace("/" as any);
        return;
      }
      openDrawer({ force: true });
    };
    // Native events are global; only the focused VOD screen may act on them.
    const back = DeviceEventEmitter.addListener("CharmVodRootBack", () => openDrawerOrReturnToSettings());
    const rail = DeviceEventEmitter.addListener("CharmVodFocusHostRail", () => { if (focusedRef.current) focusIconRail(); });
    const guide = DeviceEventEmitter.addListener("CharmVodOpenGuide", () => { if (focusedRef.current) router.replace("/guide" as any); });
    const mode = DeviceEventEmitter.addListener("CharmVodImmersiveChanged", (value: string) =>
      setImmersive(value === "true")
    );
    const failure = DeviceEventEmitter.addListener("CharmVodMountError", (message: string) => {
      if (!focusedRef.current) return;
      // A surface stuck at 0x0 recovers on a fresh native view (what Retry did
      // by hand), so try that once silently before showing an error.
      if (!autoRetriedRef.current) {
        autoRetriedRef.current = true;
        console.warn("[CharmVodStartup] remounting VOD after", message);
        setAttempt((n) => n + 1);
        return;
      }
      console.error("[CharmVodStartup] native mount failed", message);
      setMountError(message || "Unable to open the VOD screen.");
    });
    const mounted = DeviceEventEmitter.addListener("CharmVodRootReady", (elapsed: string) => {
      console.info("[CharmVodStartup] embedded VOD is ready", {
        routeMs: Date.now() - enteredAt.current, nativeMs: elapsed,
      });
      setMountError(null);
      // A title link is one-shot: the next rail visit to VOD opens Home.
      // (The native view reads startSection only when it is created.)
      if (sectionRef.current && VOD_TITLE_LINK.test(sectionRef.current)) {
        router.setParams({ section: undefined } as any);
      }
    });
    return () => { back.remove(); rail.remove(); guide.remove(); mode.remove(); failure.remove(); mounted.remove(); };
  }, [focusIconRail, openDrawer, phoneUi, router]);

  useFocusEffect(useCallback(() => {
    enteredAt.current = Date.now();
    focusedRef.current = true;
    autoRetriedRef.current = false;
    closeDrawer({ force: true });
    // Let the native VOD UI appear immediately. Releasing a Live TV player
    // happens alongside it; catalog navigation does not require a decoder.
    void stopAllPlaybackSessions("superseded").catch((error) => {
      console.warn("[CharmVodStartup] Live TV cleanup failed", error);
    });
    return () => { focusedRef.current = false; setImmersive(false); };
  }, [closeDrawer]));

  return (
    <PurpleTvShell active="/vod" immersiveContent={immersive}>
      <View style={styles.page}>
        {!profile.rules.vod ? (
          // Video OnDemand is off on this profile: the native surface never mounts.
          <View style={styles.errorBox} testID="vod-profile-off">
            <Text style={styles.message}>Video OnDemand is turned off on {profile.name}&apos;s profile.</Text>
            <Text style={styles.hint}>A parent can change this in Settings, Profiles.</Text>
          </View>
        ) : !planAllowsVod ? (
          // Not in this account's plan: the native surface never mounts.
          <PlanLock feature="Video OnDemand" testID="vod-plan-lock" />
        ) : Platform.OS === "android" && !mountError ? (
          // Expo Tabs detach inactive screens, so the native view mounts on attach
          // and tears down on detach without waiting for another JS render.
          <NativeVod
            // phoneUi is part of the key: a Device Layout change must remount this native
            // surface right away with the correct host, not wait for the tab to be left and reopened.
            key={`${attempt}-${phoneUi}`}
            style={styles.surface}
            startSection={startSectionFor(section, pane)}
            phone={phoneUi}
          />
        ) : (
          <View style={styles.errorBox}>
            <Text style={styles.message}>{mountError || "Video OnDemand is available in the Android TV app."}</Text>
            {Platform.OS === "android" ? (
              <Pressable
                ref={retryRef}
                focusable
                accessibilityLabel="Retry Video OnDemand"
                onFocus={() => { retryFocusedRef.current = true; }}
                onBlur={() => { retryFocusedRef.current = false; }}
                onPress={() => { setMountError(null); setAttempt((n) => n + 1); }}
                style={({ focused }: any) => [styles.button, focused && styles.buttonFocused]}
              ><Text style={styles.buttonText}>Retry VOD</Text></Pressable>
            ) : null}
          </View>
        )}
      </View>
    </PurpleTvShell>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, minWidth: 0, minHeight: 0, backgroundColor: "#10091D" },
  surface: { flex: 1, width: "100%", height: "100%" },
  errorBox: { flex: 1, justifyContent: "center", alignItems: "center", gap: 16, padding: 30 },
  message: { color: "#FFE7F5", fontSize: 17, textAlign: "center" },
  hint: { color: "#CDB8EE", fontSize: 13, textAlign: "center" },
  button: { backgroundColor: "rgba(150,90,235,0.30)", borderWidth: 1, borderColor: "rgba(226,190,255,0.5)", paddingVertical: 14, paddingHorizontal: 22, borderRadius: 13 },
  buttonFocused: { backgroundColor: "rgba(178,70,255,0.62)", borderColor: "#fff", borderWidth: 2, shadowColor: "#D14DFF", elevation: 0 },
  buttonText: { color: "#FFFFFF", fontSize: 16, fontWeight: "700" },
});
