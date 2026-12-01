import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { BackHandler, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { useAuth } from "@/src/auth/AuthContext";
import { stopAllPlaybackSessions } from "@/src/core/playbackSession";
import { loadParentalPin, parentalPinLength, useParentalPin, verifyParentalPin } from "@/src/core/parentalPin";
import {
  activateProfile,
  getActiveProfile,
  loadProfiles,
  useActiveProfile,
  useProfileList,
  type Profile,
} from "@/src/core/profiles";
import { ProfileAvatar } from "@/src/components/ProfileAvatar";
import { PinPad } from "@/src/components/PinPad";
import { fonts, glass, glassFocus, tvColors, ph } from "@/src/theme";

type Phase = "loading" | "choosing" | "ready";

type ProfileGateValue = {
  /** Shows "Who's watching?" (playback stops and the app reopens on the chosen profile). */
  openSwitcher: () => void;
};

const ProfileGateContext = createContext<ProfileGateValue>({ openSwitcher: () => undefined });

export function useProfileSwitcher(): ProfileGateValue {
  return useContext(ProfileGateContext);
}

/* "Manage profiles" chosen on the picker: the app opens, then shows the Profiles page (PIN already checked). */
let profilesPageRequest: { unlocked: boolean } | null = null;

export function takeProfilesPageRequest(): { unlocked: boolean } | null {
  const request = profilesPageRequest;
  profilesPageRequest = null;
  return request;
}

export function profilesPageRequested(): boolean {
  return profilesPageRequest !== null;
}

/** Inside the app: opens the Profiles page once when the picker asked for it. */
export function ProfilesPageOpener() {
  const router = useRouter();
  useEffect(() => {
    if (!profilesPageRequest) return;
    // Give the navigator one moment to mount after the profile switch.
    const timer = setTimeout(() => router.push("/profiles" as any), 200);
    return () => clearTimeout(timer);
  }, [router]);
  return null;
}

/**
 * Sits between the account login and the app. Loads the profiles, asks
 * "Who's watching?" when there is more than one, and mounts the app for the
 * chosen profile. Switching unmounts the whole app (stopping playback first),
 * so nothing from the previous person stays in memory, then mounts it fresh.
 */
export function ProfileGate({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [phase, setPhase] = useState<Phase>("loading");
  const [mountKey, setMountKey] = useState("main:0");
  const [fromApp, setFromApp] = useState(false);
  const counter = useRef(0);
  const usernameRef = useRef(user?.username);
  usernameRef.current = user?.username;

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [{ profiles, activeId }] = await Promise.all([loadProfiles(usernameRef.current), loadParentalPin()]);
      if (!alive) return;
      if (profiles.length > 1) {
        setPhase("choosing");
        return;
      }
      await activateProfile(activeId);
      if (!alive) return;
      counter.current += 1;
      setMountKey(`${activeId}:${counter.current}`);
      setPhase("ready");
    })();
    return () => { alive = false; };
  }, []);

  const enter = useCallback(async (id: string, openProfilesPage = false) => {
    await activateProfile(id);
    if (openProfilesPage) profilesPageRequest = { unlocked: true };
    counter.current += 1;
    setMountKey(`${id}:${counter.current}`);
    setFromApp(false);
    setPhase("ready");
  }, []);

  const openSwitcher = useCallback(() => {
    void (async () => {
      // Decoders are released before the app unmounts, as for crash recovery.
      await stopAllPlaybackSessions("user-stop").catch(() => undefined);
      setFromApp(true);
      setPhase("choosing");
    })();
  }, []);

  return (
    <ProfileGateContext.Provider value={{ openSwitcher }}>
      {phase === "ready" ? (
        <React.Fragment key={mountKey}>{children}</React.Fragment>
      ) : phase === "choosing" ? (
        <WhoIsWatching fromApp={fromApp} onEnter={enter} />
      ) : (
        <View style={styles.screen} />
      )}
    </ProfileGateContext.Provider>
  );
}

function WhoIsWatching({ fromApp, onEnter }: { fromApp: boolean; onEnter: (id: string, openProfilesPage?: boolean) => Promise<void> }) {
  const profiles = useProfileList();
  const active = useActiveProfile();
  // Which action is waiting for the parent PIN: a profile to switch to, or the Profiles page.
  const [pinFor, setPinFor] = useState<{ id: string; manage: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const { hasPin } = useParentalPin();

  const go = useCallback(async (id: string, manage = false) => {
    if (busy) return;
    setBusy(true);
    try { await onEnter(id, manage); } finally { setBusy(false); }
  }, [busy, onEnter]);

  const choose = useCallback((profile: Profile) => {
    const current = getActiveProfile();
    // Leaving a Kids profile (also after restarting the app) needs the parent PIN.
    if (hasPin && current.kids && profile.id !== current.id) { setPinFor({ id: profile.id, manage: false }); return; }
    void go(profile.id);
  }, [go, hasPin]);

  const manage = useCallback(() => {
    // The Profiles page always needs the parent PIN once one is set.
    if (!hasPin) { void go(getActiveProfile().id, true); return; }
    setPinFor({ id: getActiveProfile().id, manage: true });
  }, [go, hasPin]);

  useEffect(() => {
    if (Platform.OS === "web") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (pinFor) { setPinFor(null); return true; }
      // Opened from the app: Back returns to the same profile.
      if (fromApp) { void go(getActiveProfile().id); return true; }
      return false;
    });
    return () => sub.remove();
  }, [fromApp, go, pinFor]);

  const pinTarget = pinFor ? profiles.find((profile) => profile.id === pinFor.id) : undefined;

  return (
    <View style={styles.screen}>
      <LinearGradient colors={["#2A0E5C", "#0B0420"]} style={StyleSheet.absoluteFill} />
      {pinFor ? (
        <View style={styles.center}>
          <PinPad
            title={pinFor.manage ? "Parent PIN" : `Leave ${active.name}'s profile?`}
            hint={pinFor.manage
              ? "Enter the parent PIN to add, change or delete profiles."
              : `Enter the parent PIN to switch to ${pinTarget?.name || "another profile"}.`}
            onSubmit={async (pin) => {
              if (!verifyParentalPin(pin)) return "That PIN is not right. Try again.";
              await go(pinFor.id, pinFor.manage);
              return null;
            }}
            onCancel={() => setPinFor(null)}
            length={parentalPinLength()}
            testID="profile-gate-pin"
          />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.center} showsVerticalScrollIndicator={false}>
          <Text style={styles.title}>Who&apos;s watching?</Text>
          <View style={styles.cards}>
            {profiles.map((profile, index) => (
              <Pressable
                key={profile.id}
                hasTVPreferredFocus={fromApp ? profile.id === active.id : index === 0}
                disabled={busy}
                onPress={() => choose(profile)}
                style={({ focused }: any) => [styles.card, focused && styles.cardFocused]}
                testID={`profile-choose-${profile.id}`}
              >
                <ProfileAvatar avatar={profile.avatar} name={profile.name} size={ph(86)} />
                <Text numberOfLines={1} style={styles.name}>{profile.name}</Text>
                <View style={styles.tags}>
                  {profile.kids ? <Text style={[styles.tag, styles.kidsTag]}>KIDS</Text> : null}
                  {fromApp && profile.id === active.id ? <Text style={styles.tag}>WATCHING NOW</Text> : null}
                </View>
              </Pressable>
            ))}
          </View>
          <View style={styles.actions}>
            <Pressable onPress={manage} disabled={busy} style={({ focused }: any) => [styles.action, focused && styles.focused]} testID="profile-gate-manage">
              <Text style={styles.actionText}>Manage profiles</Text>
            </Pressable>
            {fromApp ? (
              <Pressable onPress={() => void go(active.id)} disabled={busy} style={({ focused }: any) => [styles.action, focused && styles.focused]} testID="profile-gate-back">
                <Text style={styles.actionText}>Back to {active.name}</Text>
              </Pressable>
            ) : null}
          </View>
          {busy ? <Text style={styles.hint}>Opening…</Text> : null}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#0B0420" },
  center: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 16 },
  title: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(26) },
  cards: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 18, maxWidth: 900 },
  card: { width: ph(132), alignItems: "center", gap: 8, paddingVertical: 14, paddingHorizontal: 8, borderRadius: 18, borderWidth: 2, borderColor: "transparent" },
  cardFocused: { backgroundColor: glass.focus, borderColor: glass.focusEdge },
  name: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(12), maxWidth: ph(120) },
  tags: { flexDirection: "row", gap: 4, minHeight: ph(14) },
  tag: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(7), paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: "hidden", backgroundColor: "rgba(255,255,255,0.18)" },
  kidsTag: { backgroundColor: "#16A34A" },
  actions: { flexDirection: "row", gap: 12, marginTop: 6 },
  action: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 12, borderWidth: 2, borderColor: glass.buttonEdge, backgroundColor: glass.button },
  actionText: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(10.5) },
  hint: { color: tvColors.textMuted, fontFamily: fonts.regular, fontSize: ph(9) },
  focused: glassFocus,
});
