import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { PurpleTvShell } from "@/src/components/PurpleTvShell";
import { goToTab } from "@/src/utils/goToTab";
import { parentalPinLength, verifyParentalPin } from "@/src/core/parentalPin";
import { unlockSettingsForSession, useActiveProfile, useSettingsOpen } from "@/src/core/profiles";
import { PinPad } from "@/src/components/PinPad";
import { fonts, tvColors, ph } from "@/src/theme";

/**
 * Settings pages on a profile that may not open Settings: shows the parent
 * PIN pad first. Once the PIN is typed, Settings (and VOD settings) stay open
 * until the profile changes.
 */
export function SettingsLock({ children, onCancel }: { children: React.ReactNode; onCancel?: () => void }) {
  const open = useSettingsOpen();
  const profile = useActiveProfile();
  if (open) return <>{children}</>;
  return (
    <View style={styles.wrap} testID="settings-lock">
      <Text style={styles.kicker}>SETTINGS ARE LOCKED</Text>
      <Text style={styles.text}>Settings are locked on {profile.name}&apos;s profile. A parent can open them with the PIN.</Text>
      <PinPad
        title="Parent PIN"
        onSubmit={(pin) => {
          if (!verifyParentalPin(pin)) return "That PIN is not right. Try again.";
          unlockSettingsForSession();
          return null;
        }}
        onCancel={onCancel}
        length={parentalPinLength()}
        testID="settings-lock-pin"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 20 },
  kicker: { color: tvColors.purpleSoft, fontFamily: fonts.bold, fontSize: ph(9), letterSpacing: 1.4 },
  text: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(11), textAlign: "center", maxWidth: 460 },
});

/**
 * Wraps a settings-type page (channel groups, guide sources): on a profile
 * whose Settings are locked, the parent PIN pad shows instead of the page.
 */
export function withSettingsLock<P extends object>(Page: React.ComponentType<P>) {
  function LockedSettingsPage(props: P) {
    const open = useSettingsOpen();
    const router = useRouter();
    if (open) return <Page {...props} />;
    return (
      <PurpleTvShell active="/settings">
        <SettingsLock onCancel={() => goToTab(router, "/")}>{null}</SettingsLock>
      </PurpleTvShell>
    );
  }
  LockedSettingsPage.displayName = `Locked(${Page.displayName || Page.name || "Page"})`;
  return LockedSettingsPage;
}
