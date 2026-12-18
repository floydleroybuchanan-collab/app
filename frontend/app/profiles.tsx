import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { PurpleTvShell, useIconRailFocusBoundary } from "@/src/components/PurpleTvShell";
import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { TvSettingsTextInput as TextInput } from "@/src/components/TvSettingsTextInput";
import { ProfileAvatar } from "@/src/components/ProfileAvatar";
import { PinPad } from "@/src/components/PinPad";
import { takeProfilesPageRequest, useProfileSwitcher } from "@/src/components/ProfileGate";
import { useTvBackHandler } from "@/src/hooks/use-tv-back-to-guide";
import { useTvRouteEntryFocus } from "@/src/hooks/use-tv-route-entry-focus";
import { goToTab } from "@/src/utils/goToTab";
import { useStore } from "@/src/store";
import { createParentalPin, readRecoveryCode, removeParentalPin, useParentalPin } from "@/src/core/parentalPin";
import { ParentPinPrompt } from "@/src/components/ParentPinPrompt";
import {
  AVATAR_GROUPS,
  BUILTIN_AVATARS,
  LIVE_CATEGORIES,
  MAIN_PROFILE_ID,
  MAX_PROFILES,
  PROFILE_NAME_MAX,
  VOD_GENRES,
  defaultRules,
  deleteProfile,
  discardProfilePhoto,
  newProfileId,
  pickProfilePhoto,
  profileNameProblem,
  profilesNeedingPin,
  saveProfile,
  useActiveProfile,
  useProfileList,
  type AvatarGroup,
  type Profile,
  type ProfileAvatar as Avatar,
  type ProfileRules,
  type VodGenre,
} from "@/src/core/profiles";
import { fonts, glass, glassFocus, tvColors, ph } from "@/src/theme";
import { profileLimit, useEntitlements } from "@/src/core/entitlements";

type Draft = { id: string; isNew: boolean; name: string; kids: boolean; avatar: Avatar; rules: ProfileRules };
type PinStep = null | { mode: "change" | "create" | "remove"; stage: "current" | "new" | "confirm"; first?: string; retry?: boolean; then?: () => void };

const GROUP_PAGE = 40;

function draftOf(profile: Profile): Draft {
  return { id: profile.id, isNew: false, name: profile.name, kids: profile.kids, avatar: profile.avatar, rules: { ...profile.rules, hiddenGroups: [...profile.rules.hiddenGroups], genres: [...profile.rules.genres] } };
}

function sameDraft(a: Draft, b: Draft): boolean {
  return JSON.stringify({ ...a, rules: { ...a.rules, hiddenGroups: [...a.rules.hiddenGroups].sort() } }) ===
    JSON.stringify({ ...b, rules: { ...b.rules, hiddenGroups: [...b.rules.hiddenGroups].sort() } });
}

export default function ProfilesScreen() {
  const router = useRouter();
  const parental = useParentalPin();
  const profiles = useProfileList();
  const active = useActiveProfile();
  const { openSwitcher } = useProfileSwitcher();
  const { iconRailEntryTag } = useIconRailFocusBoundary();
  const requestRef = useRef<ReturnType<typeof takeProfilesPageRequest> | undefined>(undefined);
  if (requestRef.current === undefined) requestRef.current = takeProfilesPageRequest();
  const [unlocked, setUnlocked] = useState(!!requestRef.current?.unlocked);
  const [draft, setDraft] = useState<Draft | null>(null);
  const originalRef = useRef<Draft | null>(null);
  const pickedRef = useRef<string[]>([]);
  const [pinStep, setPinStep] = useState<PinStep>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const scrollRef = useRef<ScrollView>(null);

  const discardPicked = useCallback((keep?: string) => {
    for (const uri of pickedRef.current) if (uri !== keep) discardProfilePhoto(uri);
    pickedRef.current = [];
  }, []);

  // Leaving the page any way (menu, rail) throws away a picture that was never saved.
  useEffect(() => () => discardPicked(), [discardPicked]);

  const closeEditor = useCallback(() => {
    discardPicked();
    setDraft(null);
    originalRef.current = null;
    setMessage(null);
  }, [discardPicked]);

  const leaveEditor = useCallback(() => {
    if (!draft || !originalRef.current || sameDraft(draft, originalRef.current)) { closeEditor(); return; }
    Alert.alert("Discard changes?", "Your changes to this profile have not been saved.", [
      { text: "Keep editing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: closeEditor },
    ]);
  }, [closeEditor, draft]);

  const back = useCallback(() => {
    if (pinStep) { setPinStep(null); return true; }
    if (draft) { leaveEditor(); return true; }
    goToTab(router, "/settings");
    return true;
  }, [draft, leaveEditor, pinStep, router]);
  useTvBackHandler(back);

  const allowedProfiles = profileLimit(useEntitlements(), MAX_PROFILES);
  const startNew = useCallback(() => {
    if (profiles.length >= allowedProfiles) {
      setMessage(allowedProfiles < MAX_PROFILES
        ? `Your plan includes ${allowedProfiles} profile${allowedProfiles === 1 ? "" : "s"}. Choose a bigger plan in Settings → Account → Plans & Upgrade to add more.`
        : `You can have up to ${MAX_PROFILES} profiles. Delete one to add another.`);
      return;
    }
    const next: Draft = { id: newProfileId(profiles), isNew: true, name: "", kids: false, avatar: { kind: "builtin", id: "woman_1" }, rules: defaultRules(false) };
    originalRef.current = next;
    setDraft(next);
    setMessage(null);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [allowedProfiles, profiles]);

  const edit = useCallback((profile: Profile) => {
    const next = draftOf(profile);
    originalRef.current = next;
    setDraft(next);
    setMessage(null);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, []);

  const commit = useCallback(async (value: Draft) => {
    setSaving(true);
    try {
      const existing = profiles.find((profile) => profile.id === value.id);
      const problem = await saveProfile({
        id: value.id,
        name: value.name,
        kids: value.kids,
        avatar: value.avatar,
        rules: value.rules,
        createdAt: existing?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
      });
      if (problem) { setMessage(problem); return; }
      // saveProfile kept only the saved picture; forget the others.
      pickedRef.current = [];
      setDraft(null);
      originalRef.current = null;
      setMessage(value.isNew ? `${value.name.trim()}'s profile was created.` : `Changes to ${value.name.trim()}'s profile were saved.`);
    } finally {
      setSaving(false);
    }
  }, [profiles]);

  const save = useCallback(() => {
    if (!draft || saving) return;
    const problem = profileNameProblem(draft.name, draft.id, profiles);
    if (problem) { setMessage(problem); scrollRef.current?.scrollTo({ y: 0, animated: true }); return; }
    if (draft.rules.vod && draft.rules.genreMode === "only" && !draft.rules.genres.length) {
      setMessage("“Only show the genres I tick” needs at least one genre ticked, or turn Video OnDemand off for this profile.");
      return;
    }
    // Kids profiles and locked Settings rely on the parent PIN: create it first.
    if ((draft.kids || !draft.rules.settings) && !parental.hasPin) {
      const value = draft;
      setPinStep({ mode: "create", stage: "new", then: () => void commit(value) });
      return;
    }
    void commit(draft);
  }, [commit, draft, parental.hasPin, profiles, saving]);

  const remove = useCallback((profile: Profile) => {
    if (profile.id === MAIN_PROFILE_ID) return;
    if (profile.id === active.id) {
      setMessage(`You are using ${profile.name}'s profile now. Switch to another profile, then delete this one.`);
      return;
    }
    Alert.alert(
      `Delete ${profile.name}?`,
      `${profile.name}'s favorites, recently watched, reminders, Video OnDemand history and picture are removed from this device. This cannot be undone.`,
      [
        { text: "Keep profile", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void (async () => {
              const problem = await deleteProfile(profile.id);
              if (problem) { setMessage(problem); return; }
              pickedRef.current = [];
              setDraft(null);
              originalRef.current = null;
              setMessage(`${profile.name}'s profile was deleted.`);
            })();
          },
        },
      ],
    );
  }, [active.id]);

  const needPin = parental.ready && parental.hasPin && !unlocked;
  const pinRequiredBy = profilesNeedingPin(profiles);
  // Each view starts on the header button, as on Playlists; a PIN pad starts on its own keys.
  const entryFocus = useTvRouteEntryFocus(!needPin && !pinStep, draft ? `edit:${draft.id}` : "list");

  let body: React.ReactNode;
  if (!parental.ready) {
    body = <Text style={styles.help}>Loading…</Text>;
  } else if (needPin) {
    body = (
      <ParentPinPrompt
        title="Parent PIN"
        hint="Enter the parent PIN to add, change or delete profiles."
        onVerified={(reset) => { setUnlocked(true); if (reset) setMessage("The new parent PIN is saved."); }}
        onCancel={() => goToTab(router, "/settings")}
        testID="profiles-pin"
      />
    );
  } else if (pinStep) {
    body = <PinFlow step={pinStep} setStep={setPinStep} onDone={(text) => { setUnlocked(true); setMessage(text); }} />;
  } else if (draft) {
    body = (
      <ProfileEditor
        draft={draft}
        setDraft={setDraft}
        isActive={draft.id === active.id}
        saving={saving}
        onSave={save}
        onCancel={leaveEditor}
        onDelete={draft.isNew || draft.id === MAIN_PROFILE_ID ? undefined : () => {
          const profile = profiles.find((item) => item.id === draft.id);
          if (profile) remove(profile);
        }}
        onPicked={(uri) => { pickedRef.current.push(uri); }}
        setMessage={setMessage}
      />
    );
  } else {
    body = (
      <View style={styles.listWrap}>
        <Text style={styles.help}>
          Each profile has its own favorites, recently watched channels, reminders and Video OnDemand history, and can hide
          channel groups and Video OnDemand genres. Playlists, the TV guide, Real-Debrid and screen settings are shared.
          Profiles are saved on this device only (up to {allowedProfiles} on your plan).
        </Text>
        <View style={styles.cards}>
          {profiles.map((profile) => (
            <Pressable
              key={profile.id}
              onPress={() => edit(profile)}
              style={({ focused }: any) => [styles.card, focused && styles.focused]}
              testID={`profiles-edit-${profile.id}`}
            >
              <ProfileAvatar avatar={profile.avatar} name={profile.name} size={ph(64)} />
              <Text numberOfLines={1} style={styles.cardName}>{profile.name}</Text>
              <View style={styles.tags}>
                {profile.id === MAIN_PROFILE_ID ? <Text style={styles.tag}>MAIN</Text> : null}
                {profile.kids ? <Text style={[styles.tag, styles.kidsTag]}>KIDS</Text> : null}
                {profile.id === active.id ? <Text style={styles.tag}>IN USE</Text> : null}
              </View>
              <Text numberOfLines={2} style={styles.cardSummary}>{summary(profile)}</Text>
              <Text style={styles.cardEdit}>Edit</Text>
            </Pressable>
          ))}
          {profiles.length < allowedProfiles ? (
            <Pressable onPress={startNew} style={({ focused }: any) => [styles.card, styles.addCard, focused && styles.focused]} testID="profiles-add">
              <View style={styles.addCircle}><Ionicons name="add" size={ph(34)} color="#fff" /></View>
              <Text style={styles.cardName}>Add a profile</Text>
              <Text style={styles.cardSummary}>{allowedProfiles - profiles.length} more allowed</Text>
            </Pressable>
          ) : null}
        </View>

        <Section title="Parent PIN" icon="key-outline">
          <Text style={styles.help}>
            {parental.hasPin
              ? "The parent PIN protects this page, Kids profiles, locked Settings and locked channel groups."
              : "No parent PIN yet. It is created when you make a Kids profile or lock Settings on a profile."}
          </Text>
          <View style={styles.row}>
            <Button
              label={parental.hasPin ? "Change parent PIN" : "Create parent PIN"}
              icon="key-outline"
              onPress={() => setPinStep(parental.hasPin ? { mode: "change", stage: "current" } : { mode: "create", stage: "new" })}
              testID="profiles-pin-change"
            />
            {parental.hasPin ? (
              <Button
                label="Show recovery code"
                icon="document-lock-outline"
                onPress={() => {
                  void readRecoveryCode().then((code) => setMessage(code
                    ? `Recovery code: ${code}. Choose “Forgot PIN?” on any PIN screen and type it to set a new PIN.`
                    : "This PIN has no recovery code yet (it was made before 2.7.0). Change the PIN to get one."));
                }}
                testID="profiles-pin-code"
              />
            ) : null}
            {parental.hasPin ? (
              <Button
                label="Remove parent PIN"
                icon="trash-outline"
                onPress={() => {
                  if (pinRequiredBy.length) {
                    setMessage(`The PIN is needed by ${pinRequiredBy.map((profile) => profile.name).join(", ")}. Make them Adult profiles with Settings open, or delete them, first.`);
                    return;
                  }
                  setPinStep({ mode: "remove", stage: "current" });
                }}
                testID="profiles-pin-remove"
              />
            ) : null}
          </View>
        </Section>
        <Section title="Switching profiles" icon="swap-horizontal-outline">
          <Text style={styles.help}>
            Open the menu (drawer) and choose the profile name at the bottom, or restart the app. Leaving a Kids profile needs the parent PIN.
          </Text>
          <View style={styles.row}>
            <Button label="Switch profile now" icon="people-outline" onPress={openSwitcher} testID="profiles-switch" />
          </View>
        </Section>
      </View>
    );
  }

  return (
    <PurpleTvShell active="/settings">
      <View style={styles.page}>
        <GlassBackdrop />
        <View style={styles.header}>
          <View>
            <Text style={styles.kicker}>WHO WATCHES</Text>
            <Text style={styles.title}>{draft ? (draft.isNew ? "New profile" : `Edit ${originalRef.current?.name || "profile"}`) : "Profiles"}</Text>
          </View>
          <Pressable
            ref={entryFocus.targetRef as any}
            hasTVPreferredFocus={entryFocus.preferredFocus}
            nextFocusLeft={iconRailEntryTag}
            onFocus={entryFocus.onFocus}
            onBlur={entryFocus.onBlur}
            onPress={() => back()}
            style={({ focused }: any) => [styles.back, focused && styles.focused]}
            testID="profiles-back"
          >
            <Ionicons name="arrow-back" size={14} color="#fff" />
            <Text style={styles.backText}>{pinStep ? "Cancel" : draft ? "Cancel edit" : "All Settings"}</Text>
          </Pressable>
        </View>
        {message ? <Text accessibilityLiveRegion="polite" style={styles.message}>{message}</Text> : null}
        <ScrollView ref={scrollRef} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {body}
        </ScrollView>
      </View>
    </PurpleTvShell>
  );
}

function summary(profile: Profile): string {
  const parts: string[] = [];
  const hidden = profile.rules.hiddenGroups.length;
  parts.push(hidden ? `${hidden} channel group${hidden === 1 ? "" : "s"} hidden` : "All channel groups");
  if (!profile.rules.vod) parts.push("Video OnDemand off");
  else if (profile.rules.genres.length) parts.push(profile.rules.genreMode === "only" ? `Only ${profile.rules.genres.length} genres` : `${profile.rules.genres.length} genres hidden`);
  if (!profile.rules.settings) parts.push("Settings locked");
  return parts.join(" · ");
}

/* ---------------- Editor ---------------- */

function ProfileEditor({
  draft, setDraft, isActive, saving, onSave, onCancel, onDelete, onPicked, setMessage,
}: {
  draft: Draft;
  setDraft: React.Dispatch<React.SetStateAction<Draft | null>>;
  isActive: boolean;
  saving: boolean;
  onSave: () => void;
  onCancel: () => void;
  onDelete?: () => void;
  onPicked: (uri: string) => void;
  setMessage: (text: string | null) => void;
}) {
  const { catalogChannels } = useStore();
  const main = draft.id === MAIN_PROFILE_ID;
  const update = useCallback((change: Partial<Draft>) => setDraft((prev) => (prev ? { ...prev, ...change } : prev)), [setDraft]);
  const updateRules = useCallback((change: Partial<ProfileRules>) => setDraft((prev) => (prev ? { ...prev, rules: { ...prev.rules, ...change } } : prev)), [setDraft]);

  // Every Live TV group with its channel count, A to Z.
  const groups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const channel of catalogChannels) {
      const group = channel.group || "";
      if (group) counts.set(group, (counts.get(group) || 0) + 1);
    }
    return Array.from(counts, ([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  }, [catalogChannels]);
  const hidden = useMemo(() => new Set(draft.rules.hiddenGroups), [draft.rules.hiddenGroups]);

  const setKids = useCallback((kids: boolean) => {
    if (main || kids === draft.kids) return;
    if (kids) {
      // Kids defaults: adult groups hidden, Video OnDemand limited to family genres, Settings locked.
      const adult = LIVE_CATEGORIES.find((category) => category.id === "adult")!;
      const adultGroups = groups.filter((group) => adult.pattern.test(group.name)).map((group) => group.name);
      updateRules({ ...defaultRules(true), hiddenGroups: Array.from(new Set([...draft.rules.hiddenGroups, ...adultGroups])) });
      setMessage("Kids settings were applied below. You can change any of them before saving.");
    } else {
      updateRules({ ...defaultRules(false), hiddenGroups: draft.rules.hiddenGroups });
      setMessage(null);
    }
    update({ kids, avatar: draft.avatar.kind === "builtin" ? { kind: "builtin", id: kids ? "girl_1" : "woman_1" } : draft.avatar });
  }, [draft.avatar, draft.kids, draft.rules.hiddenGroups, groups, main, setMessage, update, updateRules]);

  const [avatarTab, setAvatarTab] = useState<AvatarGroup>(() => {
    if (draft.avatar.kind === "builtin") {
      const id = draft.avatar.id;
      return BUILTIN_AVATARS.find((avatar) => avatar.id === id)?.group ?? "men";
    }
    return draft.kids ? "boys" : "men";
  });
  const [picking, setPicking] = useState(false);
  const pickPhoto = useCallback(async () => {
    if (picking) return;
    setPicking(true);
    try {
      const result = await pickProfilePhoto(draft.id);
      if ("error" in result) { if (result.error) setMessage(result.error); return; }
      onPicked(result.uri);
      update({ avatar: { kind: "photo", uri: result.uri } });
      setMessage(`Picture added (${Math.max(1, Math.round(result.bytes / 1024))} KB). Save to keep it.`);
    } finally {
      setPicking(false);
    }
  }, [draft.id, onPicked, picking, setMessage, update]);

  const toggleGroups = useCallback((names: string[], hide: boolean) => {
    const next = new Set(draft.rules.hiddenGroups);
    for (const name of names) { if (hide) next.add(name); else next.delete(name); }
    updateRules({ hiddenGroups: Array.from(next) });
  }, [draft.rules.hiddenGroups, updateRules]);

  const [groupsOpen, setGroupsOpen] = useState(false);
  const [groupLimit, setGroupLimit] = useState(GROUP_PAGE);
  const hiddenCount = groups.filter((group) => hidden.has(group.name)).length;

  const toggleGenre = useCallback((genre: VodGenre) => {
    const set = new Set(draft.rules.genres);
    if (set.has(genre)) set.delete(genre); else set.add(genre);
    updateRules({ genres: VOD_GENRES.filter((item) => set.has(item)) });
  }, [draft.rules.genres, updateRules]);

  return (
    <View style={styles.editor}>
      <Section title="Name" icon="person-outline">
        <TextInput
          value={draft.name}
          onChangeText={(value) => update({ name: value.slice(0, PROFILE_NAME_MAX) })}
          placeholder="For example: Mom, Dad, Emma"
          maxLength={PROFILE_NAME_MAX}
          style={styles.input}
          testID="profile-name"
        />
        <Text style={styles.note}>{draft.name.trim().length}/{PROFILE_NAME_MAX} letters. Shown on “Who&apos;s watching?” and in the menu.</Text>
      </Section>

      <Section title="Who is this profile for?" icon="people-outline">
        <View style={styles.row}>
          <Choice label="Adult" selected={!draft.kids} disabled={main} onPress={() => setKids(false)} testID="profile-type-adult" />
          <Choice label="Kids" selected={draft.kids} disabled={main} onPress={() => setKids(true)} testID="profile-type-kids" />
        </View>
        <Text style={styles.note}>
          {main
            ? "The Main profile is the parent's profile: it is always an Adult profile with Settings open."
            : draft.kids
              ? "Kids profiles need the parent PIN to switch away from them, open Settings or change profiles."
              : "Adult profiles can still hide channel groups, genres or Settings below."}
        </Text>
      </Section>

      <Section title="Picture" icon="image-outline">
        <View style={styles.pictureRow}>
          <ProfileAvatar avatar={draft.avatar} name={draft.name || "?"} size={ph(84)} />
          <View style={{ flex: 1, gap: 6 }}>
            <View style={styles.row}>
              {AVATAR_GROUPS.map((group) => (
                <Choice key={group.id} label={group.label} selected={avatarTab === group.id} onPress={() => setAvatarTab(group.id)} testID={`profile-avatar-tab-${group.id}`} />
              ))}
            </View>
            <View style={styles.row}>
              {BUILTIN_AVATARS.filter((avatar) => avatar.group === avatarTab).map((avatar) => {
                const selected = draft.avatar.kind === "builtin" && draft.avatar.id === avatar.id;
                return (
                  <Pressable
                    key={avatar.id}
                    onPress={() => update({ avatar: { kind: "builtin", id: avatar.id } })}
                    accessibilityLabel={`Picture ${avatar.id.replace("_", " ")}`}
                    accessibilityState={{ selected }}
                    style={({ focused }: any) => [styles.avatarChoice, selected && styles.avatarSelected, focused && styles.focused]}
                    testID={`profile-avatar-${avatar.id}`}
                  >
                    <ProfileAvatar avatar={{ kind: "builtin", id: avatar.id }} name="" size={ph(52)} />
                    {selected ? <View style={styles.check}><Ionicons name="checkmark" size={12} color="#fff" /></View> : null}
                  </Pressable>
                );
              })}
            </View>
          </View>
        </View>
        <View style={styles.row}>
          <Button label={picking ? "Opening pictures…" : "Use a picture from this device"} icon="folder-open-outline" onPress={() => void pickPhoto()} testID="profile-photo-pick" />
          {draft.avatar.kind === "photo" ? (
            <Button label="Use a built-in picture" icon="happy-outline" onPress={() => update({ avatar: { kind: "builtin", id: draft.kids ? "girl_1" : "woman_1" } })} testID="profile-photo-remove" />
          ) : null}
        </View>
        <Text style={styles.note}>Pictures from the device are cropped square and saved at no more than 100 KB. Pictures over 20 MB are not accepted.</Text>
      </Section>

      <Section title="Live TV channel groups" icon="tv-outline">
        <Text style={styles.help}>Hidden groups never show on this profile: not in the TV Guide, Channels, Favorites, Search or when changing channels.</Text>
        {groups.length ? (
          <>
            <Text style={styles.note}>Quick picks: press one to hide every group of that kind. Press again to show them.</Text>
            <View style={styles.row}>
              {LIVE_CATEGORIES.map((category) => {
                const names = groups.filter((group) => category.pattern.test(group.name)).map((group) => group.name);
                const allHidden = names.length > 0 && names.every((name) => hidden.has(name));
                return (
                  <Choice
                    key={category.id}
                    label={`${category.label} (${names.length})`}
                    selected={allHidden}
                    disabled={!names.length}
                    icon={allHidden ? "eye-off-outline" : "eye-outline"}
                    onPress={() => toggleGroups(names, !allHidden)}
                    testID={`profile-category-${category.id}`}
                  />
                );
              })}
            </View>
            <Text style={styles.status}>{hiddenCount} of {groups.length} groups hidden on this profile.</Text>
            <View style={styles.row}>
              <Button label={groupsOpen ? "Hide the group list" : "Choose groups one by one"} icon="list-outline" onPress={() => setGroupsOpen((open) => !open)} testID="profile-groups-toggle" />
              <Button label="Show every group" icon="eye-outline" onPress={() => toggleGroups(groups.map((group) => group.name), false)} testID="profile-groups-show-all" />
              <Button label="Hide every group" icon="eye-off-outline" onPress={() => toggleGroups(groups.map((group) => group.name), true)} testID="profile-groups-hide-all" />
            </View>
            {groupsOpen ? (
              <View style={styles.groupList}>
                <Text style={styles.note}>A tick means the group is hidden on this profile.</Text>
                {groups.slice(0, groupLimit).map((group) => (
                  <Check
                    key={group.name}
                    label={group.name}
                    detail={`${group.count} channel${group.count === 1 ? "" : "s"}`}
                    checked={hidden.has(group.name)}
                    checkedText="Hidden"
                    uncheckedText="Shown"
                    onPress={() => toggleGroups([group.name], !hidden.has(group.name))}
                  />
                ))}
                {groups.length > groupLimit ? (
                  <Button label={`Show ${Math.min(GROUP_PAGE, groups.length - groupLimit)} more groups`} icon="chevron-down-outline" onPress={() => setGroupLimit((limit) => limit + GROUP_PAGE)} />
                ) : null}
              </View>
            ) : null}
          </>
        ) : (
          <Text style={styles.note}>Channel groups appear here once your channels have loaded.</Text>
        )}
      </Section>

      <Section title="Video OnDemand" icon="film-outline">
        <Toggle
          label="Allow Video OnDemand on this profile"
          value={draft.rules.vod}
          onChange={(vod) => updateRules({ vod })}
          testID="profile-vod"
        />
        {draft.rules.vod ? (
          <>
            <Text style={styles.settingLabel}>Genres</Text>
            <View style={styles.row}>
              <Choice label="Hide the genres I tick" selected={draft.rules.genreMode === "hide"} onPress={() => updateRules({ genreMode: "hide" })} testID="profile-genre-hide" />
              <Choice label="Only show the genres I tick" selected={draft.rules.genreMode === "only"} onPress={() => updateRules({ genreMode: "only" })} testID="profile-genre-only" />
            </View>
            <View style={styles.genreGrid}>
              {VOD_GENRES.map((genre) => (
                <Check
                  key={genre}
                  compact
                  label={genre}
                  checked={draft.rules.genres.includes(genre)}
                  onPress={() => toggleGenre(genre)}
                  testID={`profile-genre-${genre.replace(/\s/g, "-")}`}
                />
              ))}
            </View>
            <Text style={styles.status}>
              {draft.rules.genres.length === 0
                ? draft.rules.genreMode === "only" ? "No genres ticked: nothing in Video OnDemand will show. Tick at least one." : "Every genre shows."
                : draft.rules.genreMode === "only"
                  ? `Only ${draft.rules.genres.join(", ")} show.`
                  : `${draft.rules.genres.join(", ")} ${draft.rules.genres.length === 1 ? "is" : "are"} hidden.`}
            </Text>
            <Text style={styles.note}>
              Titles are checked by their genres when opened, and hidden genres are left out of the Genres page. Video OnDemand
              providers do not give reliable age ratings, so limits work by genre. With “Only show”, titles that have no genre
              information are not shown.
            </Text>
          </>
        ) : (
          <Text style={styles.note}>Video OnDemand, its rows on Live TV and its Search results are hidden on this profile.</Text>
        )}
      </Section>

      <Section title="Settings" icon="settings-outline">
        <Toggle
          label="Can open Settings without the parent PIN"
          value={draft.rules.settings}
          disabled={main}
          onChange={(settings) => updateRules({ settings })}
          testID="profile-settings"
        />
        <Text style={styles.note}>Covers Settings, Playlists, guide sources, channel management and Video OnDemand settings. Locking them needs the parent PIN.</Text>
      </Section>

      <View style={styles.saveBar}>
        <Button primary label={saving ? "Saving…" : draft.isNew ? "Save profile" : "Save changes"} icon="save-outline" onPress={onSave} testID="profile-save" />
        <Button label="Cancel" icon="close-outline" onPress={onCancel} testID="profile-cancel" />
        {onDelete ? <Button danger label={isActive ? "Delete (switch away first)" : "Delete profile"} icon="trash-outline" onPress={onDelete} testID="profile-delete" /> : null}
      </View>
    </View>
  );
}

/* ---------------- Parent PIN: create, change, remove ---------------- */

function PinFlow({ step, setStep, onDone }: { step: NonNullable<PinStep>; setStep: (step: PinStep) => void; onDone: (text: string) => void }) {
  if (step.stage === "current") {
    return (
      <ParentPinPrompt
        key="current"
        title="Current parent PIN"
        hint={step.mode === "remove" ? "Enter the PIN to remove it." : "Enter the PIN you use now."}
        onVerified={async (reset) => {
          if (step.mode === "remove") {
            await removeParentalPin();
            setStep(null);
            onDone("The parent PIN was removed.");
            return;
          }
          // "Forgot PIN?" already set a new PIN: nothing more to change.
          if (reset) { setStep(null); onDone("The new parent PIN is saved."); return; }
          setStep({ ...step, stage: "new" });
        }}
        onCancel={() => setStep(null)}
        testID="profiles-pin-current"
      />
    );
  }
  if (step.stage === "new") {
    return (
      <PinPad
        key="new"
        title={step.mode === "create" ? "Create the parent PIN" : "New parent PIN"}
        hint={step.retry ? "The two PINs were different. Choose the PIN again." : "Choose 4 numbers. Children should not know it."}
        submitLabel="Next"
        onSubmit={(pin) => { setStep({ ...step, stage: "confirm", first: pin, retry: false }); return null; }}
        onCancel={() => setStep(null)}
        testID="profiles-pin-new"
      />
    );
  }
  return (
    <PinPad
      key="confirm"
      title="Type the PIN again"
      hint="To make sure it is right."
      submitLabel="Save PIN"
      onSubmit={async (pin) => {
        if (pin !== step.first) { setStep({ ...step, stage: "new", first: undefined, retry: true }); return null; }
        const code = await createParentalPin(pin);
        if (code === false) return "The PIN must be 4 numbers.";
        const then = step.then;
        setStep(null);
        onDone(code
          ? `The parent PIN was saved. Recovery code: ${code}. Write it down and keep it from children; it resets a forgotten PIN.`
          : "The parent PIN was saved.");
        then?.();
        return null;
      }}
      onCancel={() => setStep(null)}
      testID="profiles-pin-confirm"
    />
  );
}

/* ---------------- Small building blocks ---------------- */

function Section({ title, icon, children }: { title: string; icon: React.ComponentProps<typeof Ionicons>["name"]; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <Ionicons name={icon} size={15} color={glass.pink} />
        <Text style={styles.sectionTitle}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

function Button({ label, icon, onPress, primary, danger, testID }: {
  label: string; icon: React.ComponentProps<typeof Ionicons>["name"]; onPress: () => void; primary?: boolean; danger?: boolean; testID?: string;
}) {
  return (
    <Pressable onPress={onPress} style={({ focused }: any) => [styles.button, primary && styles.primary, danger && styles.danger, focused && styles.focused]} testID={testID}>
      <Ionicons name={icon} size={14} color="#fff" />
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

function Choice({ label, selected, onPress, disabled, icon, testID }: {
  label: string; selected: boolean; onPress: () => void; disabled?: boolean; icon?: React.ComponentProps<typeof Ionicons>["name"]; testID?: string;
}) {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityState={{ selected, disabled }}
      style={({ focused }: any) => [styles.choice, selected && styles.choiceOn, disabled && styles.disabled, focused && styles.focused]}
      testID={testID}
    >
      {icon ? <Ionicons name={icon} size={12} color="#fff" /> : selected ? <Ionicons name="checkmark" size={12} color="#fff" /> : null}
      <Text style={styles.choiceText}>{label}</Text>
    </Pressable>
  );
}

function Toggle({ label, value, onChange, disabled, testID }: { label: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean; testID?: string }) {
  return (
    <Pressable
      disabled={disabled}
      onPress={() => onChange(!value)}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled }}
      style={({ focused }: any) => [styles.toggleRow, disabled && styles.disabled, focused && styles.focused]}
      testID={testID}
    >
      <Text style={styles.toggleLabel}>{label}</Text>
      <View style={[styles.switch, value && styles.switchOn]}><View style={[styles.knob, value && styles.knobOn]} /></View>
      <Text style={styles.switchText}>{value ? "On" : "Off"}</Text>
    </Pressable>
  );
}

function Check({ label, detail, checked, onPress, compact, checkedText, uncheckedText, testID }: {
  label: string; detail?: string; checked: boolean; onPress: () => void; compact?: boolean; checkedText?: string; uncheckedText?: string; testID?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      style={({ focused }: any) => [compact ? styles.checkCompact : styles.checkRow, checked && styles.checkOn, focused && styles.focused]}
      testID={testID}
    >
      <View style={[styles.box, checked && styles.boxOn]}>{checked ? <Ionicons name="checkmark" size={12} color="#fff" /> : null}</View>
      <Text numberOfLines={1} style={styles.checkLabel}>{label}</Text>
      {detail ? <Text style={styles.checkDetail}>{detail}</Text> : null}
      {checkedText ? <Text style={[styles.checkState, checked && styles.checkStateOn]}>{checked ? checkedText : uncheckedText}</Text> : null}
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
  listWrap: { gap: 12 },
  help: { color: "#E5D8FA", fontFamily: fonts.regular, fontSize: ph(9.5), lineHeight: ph(14) },
  note: { color: tvColors.textMuted, fontFamily: fonts.regular, fontSize: ph(8.5), lineHeight: ph(12) },
  status: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(9.5) },
  cards: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  card: { width: ph(150), minHeight: ph(170), alignItems: "center", gap: 5, padding: 10, borderRadius: 16, borderWidth: 2, borderColor: glass.edgeSoft, backgroundColor: glass.panelStrong },
  addCard: { justifyContent: "center", borderStyle: "dashed" },
  addCircle: { width: ph(64), height: ph(64), borderRadius: ph(32), alignItems: "center", justifyContent: "center", backgroundColor: glass.button, borderWidth: 2, borderColor: glass.buttonEdge },
  cardName: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(11), maxWidth: ph(130) },
  cardSummary: { color: tvColors.textMuted, fontFamily: fonts.regular, fontSize: ph(7.5), textAlign: "center" },
  cardEdit: { color: tvColors.purpleSoft, fontFamily: fonts.semibold, fontSize: ph(8.5), marginTop: 2 },
  tags: { flexDirection: "row", gap: 4, minHeight: ph(13) },
  tag: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(6.5), paddingHorizontal: 5, paddingVertical: 2, borderRadius: 5, overflow: "hidden", backgroundColor: "rgba(255,255,255,0.18)" },
  kidsTag: { backgroundColor: "#16A34A" },
  editor: { gap: 12 },
  section: { gap: 8, padding: 12, borderRadius: 16, borderWidth: 1, borderColor: glass.edge, backgroundColor: glass.panelStrong },
  sectionHead: { flexDirection: "row", alignItems: "center", gap: 7 },
  sectionTitle: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(12) },
  settingLabel: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(10), marginTop: 4 },
  input: { minHeight: ph(38), paddingHorizontal: 12, fontSize: ph(11), maxWidth: 420 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  pictureRow: { flexDirection: "row", gap: 14, alignItems: "center" },
  avatarChoice: { padding: 3, borderRadius: 40, borderWidth: 2, borderColor: "transparent" },
  avatarSelected: { borderColor: "#fff" },
  check: { position: "absolute", right: 0, bottom: 0, width: 18, height: 18, borderRadius: 9, backgroundColor: "#16A34A", alignItems: "center", justifyContent: "center" },
  button: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 12, borderWidth: 2, borderColor: glass.buttonEdge, backgroundColor: glass.button },
  primary: { backgroundColor: "rgba(140,70,240,0.85)", borderColor: glass.selectedEdge },
  danger: { backgroundColor: "rgba(225,29,72,0.35)", borderColor: "rgba(255,140,160,0.7)" },
  buttonText: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(10) },
  choice: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 2, borderColor: glass.edgeSoft, backgroundColor: "rgba(36,16,70,0.55)" },
  choiceOn: { backgroundColor: glass.selected, borderColor: glass.selectedEdge },
  choiceText: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(9.5) },
  disabled: { opacity: 0.45 },
  toggleRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 12, borderWidth: 2, borderColor: glass.edgeSoft, backgroundColor: "rgba(36,16,70,0.55)" },
  toggleLabel: { flex: 1, color: "#fff", fontFamily: fonts.medium, fontSize: ph(10) },
  switch: { width: 38, height: 22, borderRadius: 11, padding: 3, backgroundColor: "rgba(255,255,255,0.2)" },
  switchOn: { backgroundColor: "#16A34A" },
  knob: { width: 16, height: 16, borderRadius: 8, backgroundColor: "#fff" },
  knobOn: { marginLeft: 16 },
  switchText: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(9), width: 26 },
  groupList: { gap: 5 },
  genreGrid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  checkRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 10, borderWidth: 2, borderColor: glass.edgeSoft, backgroundColor: "rgba(36,16,70,0.55)" },
  checkCompact: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, borderWidth: 2, borderColor: glass.edgeSoft, backgroundColor: "rgba(36,16,70,0.55)", minWidth: ph(118) },
  checkOn: { backgroundColor: glass.selected, borderColor: glass.selectedEdge },
  box: { width: 18, height: 18, borderRadius: 5, borderWidth: 2, borderColor: "#fff", alignItems: "center", justifyContent: "center" },
  boxOn: { backgroundColor: "#16A34A", borderColor: "#16A34A" },
  checkLabel: { flexShrink: 1, color: "#fff", fontFamily: fonts.medium, fontSize: ph(9.5) },
  checkDetail: { flex: 1, color: tvColors.textMuted, fontFamily: fonts.regular, fontSize: ph(8) },
  checkState: { color: tvColors.textMuted, fontFamily: fonts.semibold, fontSize: ph(8) },
  checkStateOn: { color: "#FCA5A5" },
  saveBar: { flexDirection: "row", flexWrap: "wrap", gap: 10, paddingTop: 4 },
  focused: glassFocus,
});
