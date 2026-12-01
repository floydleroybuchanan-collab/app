import { providerGroupDisabled } from "@/src/core/groupVisibility";
import { withSettingsLock } from "@/src/components/SettingsLock";
import { GlassIcon } from "@/src/components/GlassIcon";
import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { providerGroupKey } from "@/src/core/playlistGuideMenu";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { TvSettingsTextInput as TextInput } from "@/src/components/TvSettingsTextInput";
import { useLocalSearchParams, useRouter } from "expo-router";
import { goToTab } from "@/src/utils/goToTab";
import { Ionicons } from "@expo/vector-icons";
import { PurpleTvShell, useIconRailFocusBoundary } from "@/src/components/PurpleTvShell";
import { useStore } from "@/src/store";
import { useCustomGuideGroups } from "@/src/core/customGuideGroups";
import { CURATED_GROUPS, SMART_GROUPS } from "@/src/core/guideGroups";
import { GUIDE_START_LAST_USED, useGuideUiPreferences } from "@/src/core/guideUiPreferences";
import { applyGuideGroupOrder, getGuideGroupDisplayName } from "@/src/core/guideGroupTabPreferences";
import { useGuideGroupTabPreferences } from "@/src/core/guideGroupTabPersistence";
import { fonts, radius, tvColors, glass, ph } from "@/src/theme";
import { useTvBackHandler } from "@/src/hooks/use-tv-back-to-guide";
import { useTvRouteEntryFocus } from "@/src/hooks/use-tv-route-entry-focus";

const PAGE_SIZE = 100;
const BUILT_INS = ["Favorites", ...SMART_GROUPS, ...CURATED_GROUPS] as string[];

function cleanGroupName(raw: string): string {
  return String(raw || "").replace(/[\r\n\t]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48);
}

function GroupSettingsScreen() {
  const router = useRouter();
  const {playlistId} = useLocalSearchParams<{playlistId?:string}>();
  const { iconRailEntryTag } = useIconRailFocusBoundary();
  const { allChannels: channels } = useStore();
  const guideUi = useGuideUiPreferences();
  const tabPrefs = useGuideGroupTabPreferences();
  const custom = useCustomGuideGroups();
  const [draft, setDraft] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(custom.groups[0]?.id || null);
  const [renameDraft, setRenameDraft] = useState("");
  const [selectedProvider, setSelectedProvider] = useState<string | null>(null);
  const [providerRenameDraft, setProviderRenameDraft] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const scrollRef = useRef<ScrollView | null>(null);
  const entryFocus = useTvRouteEntryFocus(true, "group-settings");

  useEffect(() => {
    const topTimer = setTimeout(() => scrollRef.current?.scrollTo({ y: 0, animated: false }), 0);
    return () => clearTimeout(topTimer);
  }, []);

  const returnToSettings = useCallback(() => {
    goToTab(router, "/settings");
  }, [router]);

  useTvBackHandler(useCallback(() => {
    returnToSettings();
    return true;
  }, [returnToSettings]));

  const selected = custom.groups.find((group) => group.id === selectedId) || null;
  useEffect(() => {
    if (selectedId && !custom.groups.some((group) => group.id === selectedId)) {
      setSelectedId(custom.groups[0]?.id || null);
      setPage(0);
    }
  }, [custom.groups, selectedId]);

  // TiViMate-style migration: custom group identity owns tab metadata. Old Charm
  // builds stored hidden custom groups by mutable display name, so promote those
  // records once to stable group ids while retaining name-based built-in settings.
  useEffect(() => {
    if (!custom.groups.length) return;
    const legacyHidden = new Set(guideUi.hiddenGroups);
    let legacyChanged = false;
    for (const group of custom.groups) {
      if (tabPrefs.aliases[group.id] !== group.name) tabPrefs.rename(group.id, group.name);
      if (legacyHidden.has(group.name)) {
        tabPrefs.setVisible(group.id, false);
        legacyHidden.delete(group.name);
        legacyChanged = true;
      }
    }
    if (legacyChanged) guideUi.setHiddenGroups(Array.from(legacyHidden));
  }, [custom.groups, guideUi, tabPrefs]);

  const providerGroups = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const channel of channels) {
      if (playlistId && (channel.playlist_id || "charm-primary") !== playlistId) continue;
      const raw = String(channel.group || "").trim();
      if (!raw || seen.has(raw)) continue;
      seen.add(raw);
      out.push(raw);
    }
    return out.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  }, [channels, playlistId]);

  const orderedProviderGroups = useMemo(
    () => applyGuideGroupOrder(providerGroups, tabPrefs.order),
    [providerGroups, tabPrefs.order],
  );

  const groupNameCollides = useCallback((rawName: string, options?: { customId?: string; providerId?: string }) => {
    const name = cleanGroupName(rawName);
    if (!name) return true;
    const key = name.toLocaleLowerCase();
    if (["All", ...BUILT_INS].some((item) => item.toLocaleLowerCase() === key)) return true;
    if (providerGroups.some((id) => id !== options?.providerId && id.toLocaleLowerCase() === key)) return true;
    if (custom.groups.some((group) => group.id !== options?.customId && group.name.toLocaleLowerCase() === key)) return true;
    return Object.entries(tabPrefs.aliases).some(
      ([id, label]) => id !== options?.providerId && id !== options?.customId && label.toLocaleLowerCase() === key,
    );
  }, [custom.groups, providerGroups, tabPrefs.aliases]);

  const memberSet = useMemo(() => new Set(selected?.channelIds || []), [selected?.channelIds]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return channels;
    const out = [];
    for (const channel of channels) {
      const text = `${channel.name || ""} ${channel.group || ""} ${channel.tvg_id || ""}`.toLowerCase();
      if (text.includes(q)) out.push(channel);
    }
    return out;
  }, [channels, query]);
  const maxPage = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1);
  useEffect(() => {
    setPage((current) => Math.max(0, Math.min(maxPage, current)));
  }, [maxPage]);
  const pageRows = filtered.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);

  const toggleCustomVisible = (groupId: string) => {
    tabPrefs.setVisible(groupId, tabPrefs.hiddenSet.has(groupId));
  };

  const createCustomGroup = useCallback(() => {
    const name = cleanGroupName(draft);
    if (!name || groupNameCollides(name)) return;
    if (custom.createGroup(name)) setDraft("");
  }, [custom, draft, groupNameCollides]);

  const renameSelectedGroup = useCallback(() => {
    if (!selected) return;
    const oldName = selected.name;
    const nextName = cleanGroupName(renameDraft);
    if (!nextName || groupNameCollides(nextName, { customId: selected.id }) || !custom.renameGroup(selected.id, nextName)) return;
    tabPrefs.rename(selected.id, nextName);
    if (guideUi.startGroup === oldName) guideUi.setStartGroup(nextName);
    if (guideUi.pinnedGroups.includes(oldName)) {
      guideUi.setPinnedGroups(guideUi.pinnedGroups.map((name) => name === oldName ? nextName : name));
    }
    // Remove only a legacy pre-migration hidden-name record. Visibility itself
    // remains attached to selected.id and therefore survives this rename.
    if (guideUi.hiddenGroups.includes(oldName)) {
      guideUi.setHiddenGroups(guideUi.hiddenGroups.filter((name) => name !== oldName));
    }
    setRenameDraft(nextName);
  }, [custom, groupNameCollides, guideUi, renameDraft, selected, tabPrefs]);

  const deleteSelectedGroup = useCallback((groupId: string, groupName: string) => {
    custom.deleteGroup(groupId);
    tabPrefs.remove(groupId);
    if (guideUi.startGroup === groupName) guideUi.setStartGroup(GUIDE_START_LAST_USED);
    if (guideUi.pinnedGroups.includes(groupName)) {
      guideUi.setPinnedGroups(guideUi.pinnedGroups.filter((name) => name !== groupName));
    }
    if (guideUi.hiddenGroups.includes(groupName)) {
      guideUi.setHiddenGroups(guideUi.hiddenGroups.filter((name) => name !== groupName));
    }
    setSelectedId(null);
    setPage(0);
  }, [custom, guideUi, tabPrefs]);

  const commitProviderRename = useCallback(() => {
    if (!selectedProvider) return;
    const next = cleanGroupName(providerRenameDraft);
    if (!next || groupNameCollides(next, { providerId: selectedProvider })) return;
    if (tabPrefs.rename(selectedProvider, next)) setProviderRenameDraft(next);
  }, [groupNameCollides, providerRenameDraft, selectedProvider, tabPrefs]);

  return (
    <PurpleTvShell active="/settings">
      <View style={styles.page}><GlassBackdrop />
        <View style={styles.header}>
          <View>
            <Text style={styles.kicker}>PHASE 9</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}><GlassIcon name="group" size={34} /><Text style={styles.title}>Playlist & Custom Groups</Text></View>
          </View>
          <Pressable ref={entryFocus.targetRef as any} hasTVPreferredFocus={entryFocus.preferredFocus} nextFocusLeft={iconRailEntryTag} onFocus={entryFocus.onFocus} onBlur={entryFocus.onBlur} onPress={returnToSettings} style={({ focused }: any) => [styles.back, focused && styles.focused]}>
            <Ionicons name="arrow-back" size={14} color="#fff" />
            <Text style={styles.backText}>Settings</Text>
          </Pressable>
        </View>

        <View style={styles.scrollWrap}>
          <ScrollView ref={scrollRef} removeClippedSubviews={false} focusable={false} scrollEnabled nestedScrollEnabled showsVerticalScrollIndicator={false} contentInsetAdjustmentBehavior="never" contentContainerStyle={styles.content}>
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Playlist groups</Text>
            <Text style={styles.help}>New groups appear after a successful refresh. Disabling a group removes its channels from All Channels, search, favorites views and multiview. Saved favorites and group data return when enabled. Your saved visibility, display name and order survive refreshes.</Text>
            {orderedProviderGroups.map((groupId) => {
              const visible = !providerGroupDisabled(groupId,tabPrefs.hiddenSet) && !guideUi.hiddenGroups.includes(groupId);
              const display = getGuideGroupDisplayName(groupId, tabPrefs.aliases);
              const selectedProviderRow = selectedProvider === groupId;
              return (
                <View key={groupId} style={styles.groupBlock}>
                  <Pressable onPress={() => { setSelectedProvider(groupId); setProviderRenameDraft(display); }} style={({ focused }: any) => [styles.row, selectedProviderRow && styles.selected, focused && styles.focused]}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowText}>{display}</Text>
                      {display !== groupId ? <Text style={styles.sub}>Provider: {groupId}</Text> : null}
                    </View>
                    <Text style={styles.value}>{visible ? "Visible" : "Hidden"}</Text>
                  </Pressable>
                  {selectedProviderRow ? (
                    <View style={styles.providerEdit}>
                      <View style={styles.inputRow}>
                        <TextInput value={providerRenameDraft} onChangeText={setProviderRenameDraft} placeholder={groupId} placeholderTextColor={tvColors.textMuted} style={styles.input} maxLength={48} />
                        <Pressable onPress={commitProviderRename} style={({ focused }: any) => [styles.action, focused && styles.focused]}><Text style={styles.actionText}>Rename</Text></Pressable>
                      </View>
                      <View style={styles.groupActions}>
                        <Pressable onPress={() => tabPrefs.move(groupId, -1, providerGroups)} style={({ focused }: any) => [styles.mini, focused && styles.focused]}><Text style={styles.actionText}>Up</Text></Pressable>
                        <Pressable onPress={() => tabPrefs.move(groupId, 1, providerGroups)} style={({ focused }: any) => [styles.mini, focused && styles.focused]}><Text style={styles.actionText}>Down</Text></Pressable>
                        <Pressable onPress={() => { if (!visible) { tabPrefs.setVisible(groupId,true); guideUi.setHiddenGroups(guideUi.hiddenGroups.filter(id=>id!==groupId)); } tabPrefs.setVisible(providerGroupKey(groupId),!visible); }} style={({ focused }: any) => [styles.mini, focused && styles.focused]}><Text style={styles.actionText}>{visible ? "Disable group" : "Enable group"}</Text></Pressable>
                        <Pressable onPress={() => tabPrefs.rename(groupId, groupId)} style={({ focused }: any) => [styles.mini, focused && styles.focused]}><Text style={styles.actionText}>Reset name</Text></Pressable>
                      </View>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>Custom tabs</Text>
            <Text style={styles.help}>Custom groups keep stable IDs for visibility and channel membership. Rename and provider rescans change display metadata only, so hidden/order choices remain intact.</Text>
            <View style={styles.inputRow}>
              <TextInput value={draft} onChangeText={setDraft} placeholder="New group name" placeholderTextColor={tvColors.textMuted} style={styles.input} maxLength={48} />
              <Pressable onPress={createCustomGroup} style={({ focused }: any) => [styles.action, focused && styles.focused]}>
                <Text style={styles.actionText}>Add</Text>
              </Pressable>
            </View>
            {custom.groups.map((group) => {
              const visible = !tabPrefs.hiddenSet.has(group.id);
              return (
                <View key={group.id} style={styles.groupBlock}>
                  <Pressable onPress={() => { setSelectedId(group.id); setRenameDraft(group.name); setPage(0); }} style={({ focused }: any) => [styles.row, selectedId === group.id && styles.selected, focused && styles.focused]}>
                    <Text style={styles.rowText}>{group.name}</Text>
                    <Text style={styles.value}>{visible ? `${group.channelIds.length} · Visible` : `${group.channelIds.length} · Hidden`}</Text>
                  </Pressable>
                  {selectedId === group.id ? (
                    <View style={styles.groupActions}>
                      <Pressable onPress={() => custom.moveGroup(group.id, -1)} style={({ focused }: any) => [styles.mini, focused && styles.focused]}><Text style={styles.actionText}>Up</Text></Pressable>
                      <Pressable onPress={() => custom.moveGroup(group.id, 1)} style={({ focused }: any) => [styles.mini, focused && styles.focused]}><Text style={styles.actionText}>Down</Text></Pressable>
                      <Pressable onPress={() => toggleCustomVisible(group.id)} style={({ focused }: any) => [styles.mini, focused && styles.focused]}><Text style={styles.actionText}>{visible ? "Disable group" : "Enable group"}</Text></Pressable>
                      <Pressable onPress={() => deleteSelectedGroup(group.id, group.name)} style={({ focused }: any) => [styles.mini, focused && styles.focused]}><Text style={styles.actionText}>Delete</Text></Pressable>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>

          {selected ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Edit {selected.name}</Text>
              <View style={styles.inputRow}>
                <TextInput value={renameDraft} onChangeText={setRenameDraft} placeholder={selected.name} placeholderTextColor={tvColors.textMuted} style={styles.input} maxLength={48} />
                <Pressable onPress={renameSelectedGroup} style={({ focused }: any) => [styles.action, focused && styles.focused]}><Text style={styles.actionText}>Rename</Text></Pressable>
              </View>
              <TextInput value={query} onChangeText={(value) => { setQuery(value); setPage(0); }} placeholder="Search channels" placeholderTextColor={tvColors.textMuted} style={styles.input} />
              {custom.groups.filter((group) => group.id !== selected.id && group.channelIds.length > 0).map((group) => <View key={`transfer-${group.id}`} style={styles.groupActions}>
                <Text style={[styles.value, { flex: 1 }]}>{group.name} · {group.channelIds.length} channels</Text>
                <Pressable onPress={() => custom.copyGroupMembers(group.id, selected.id)} style={({ focused }: any) => [styles.mini, focused && styles.focused]}><Text style={styles.actionText}>Copy here</Text></Pressable>
                <Pressable onPress={() => custom.moveGroupMembers(group.id, selected.id)} style={({ focused }: any) => [styles.mini, focused && styles.focused]}><Text style={styles.actionText}>Move here</Text></Pressable>
              </View>)}
              <View style={styles.pager}>
                <Pressable disabled={page <= 0} onPress={() => setPage((value) => Math.max(0, value - 1))} style={({ focused }: any) => [styles.mini, page <= 0 && styles.disabled, focused && styles.focused]}><Text style={styles.actionText}>Previous 100</Text></Pressable>
                <Text style={styles.value}>Page {page + 1} / {maxPage + 1} · {filtered.length} channels</Text>
                <Pressable disabled={page >= maxPage} onPress={() => setPage((value) => Math.min(maxPage, value + 1))} style={({ focused }: any) => [styles.mini, page >= maxPage && styles.disabled, focused && styles.focused]}><Text style={styles.actionText}>Next 100</Text></Pressable>
              </View>
              {pageRows.map((channel) => {
                const included = memberSet.has(channel.id);
                return (
                  <Pressable key={channel.id} onPress={() => custom.setChannelMembership(selected.id, channel.id, !included)} style={({ focused }: any) => [styles.row, included && styles.selected, focused && styles.focused]}>
                    <View style={{ flex: 1 }}>
                      <Text numberOfLines={1} style={styles.rowText}>{channel.name}</Text>
                      <Text numberOfLines={1} style={styles.sub}>{channel.group || "Unsorted provider group"}</Text>
                    </View>
                    <Text style={styles.value}>{included ? "Added" : "Add"}</Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          </ScrollView>
        </View>
      </View>
    </PurpleTvShell>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, padding: 18, backgroundColor: "transparent" },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 },
  kicker: { color: tvColors.purpleSoft, fontFamily: fonts.bold, fontSize: ph(10), letterSpacing: 1.2 },
  title: { color: tvColors.text, fontFamily: fonts.bold, fontSize: ph(24) },
  back: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, minHeight: ph(36), backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  backText: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(11) },
  scrollWrap: { flex: 1 },
  content: { gap: 12, paddingBottom: 40 },
  card: { padding: 12, gap: 6, backgroundColor: glass.panel, borderColor: glass.edge, borderWidth: 1, borderRadius: 16 },
  cardTitle: { color: tvColors.text, fontFamily: fonts.bold, fontSize: ph(14) },
  help: { color: tvColors.textMuted, fontFamily: fonts.regular, fontSize: ph(10), lineHeight: 15, marginBottom: 4 },
  row: { minHeight: ph(40), paddingHorizontal: 10, borderRadius: radius.sm, borderWidth: 1, borderColor: "transparent", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  selected: { backgroundColor: "rgba(205,70,255,0.46)", borderColor: "#F09BFF", borderWidth: 2, shadowColor: "#E04DFF", elevation: 0 },
  focused: { backgroundColor: "rgba(178,70,255,0.62)", borderColor: "#FFFFFF", borderWidth: 2, shadowColor: "#39E6FF", elevation: 0 },
  rowText: { color: tvColors.text, fontFamily: fonts.medium, fontSize: ph(11) },
  sub: { color: tvColors.textMuted, fontFamily: fonts.regular, fontSize: ph(9), marginTop: 2 },
  value: { color: tvColors.purpleSoft, fontFamily: fonts.medium, fontSize: ph(10) },
  inputRow: { flexDirection: "row", gap: 8, alignItems: "center" },
  input: { flex: 1, minHeight: ph(38), color: tvColors.text, paddingHorizontal: 10, fontFamily: fonts.regular, fontSize: ph(11), backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  action: { minHeight: ph(38), paddingHorizontal: 14, alignItems: "center", justifyContent: "center", backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  actionText: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(10) },
  groupBlock: { gap: 4 },
  providerEdit: { gap: 6, paddingHorizontal: 10, paddingBottom: 4 },
  groupActions: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingLeft: 10 },
  mini: { minHeight: ph(32), paddingHorizontal: 10, alignItems: "center", justifyContent: "center", backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  pager: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, marginVertical: 4 },
  disabled: { opacity: 0.35 },
});

// Locked on profiles that may not open Settings (parent PIN first).
export default withSettingsLock(GroupSettingsScreen);
