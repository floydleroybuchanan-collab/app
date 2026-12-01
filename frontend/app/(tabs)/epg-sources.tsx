import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { withSettingsLock } from "@/src/components/SettingsLock";
import { GlassIcon } from "@/src/components/GlassIcon";
import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import { FocusedTabMount } from "@/src/components/FocusedTabMount";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import dayjs from "dayjs";
import { PurpleTvShell, useIconRailFocusBoundary } from "@/src/components/PurpleTvShell";
import { clearChannelLogoCache } from "@/src/components/ChannelLogo";
import { useStore, type EpgGuideFilter, type GuideWindowHours } from "@/src/store";
import { clearGuideCache, refreshSource, sourceDiagnostics, sourceStatus, subscribeSource, type SourceDiagnostics } from "@/src/source";
import type { SourceStatus } from "@/src/api";
import { type SourceRefreshIntervalHours, useSourceRefreshPreferences } from "@/src/core/sourceRefreshPreferences";
import { type LogoPriority, useLogoPriority } from "@/src/core/logoPreferences";
import { chooseLocalLogoFolder, clearLocalLogoFolder } from "@/src/core/localLogoFolder";
import { channelHasOwnedEpgMatch } from "@/src/core/epgUserOverrides";
import { useEpgSourcePreferences } from "@/src/core/epgSourcePreferences";
import { useCustomGuideGroups } from "@/src/core/customGuideGroups";
import { GUIDE_START_LAST_USED, useGuideUiPreferences } from "@/src/core/guideUiPreferences";
import { formatRelativeAge } from "@/src/utils/time";
import { createCustomEpgSourceId, useMultiEpgSources } from "@/src/core/multiEpgSources";
import { LinearGradient } from "expo-linear-gradient";
import { fonts, glass, glassFocus, tvColors, ph } from "@/src/theme";
import { useTvBackHandler } from "@/src/hooks/use-tv-back-to-guide";
import { readPlaylistGuideHealth, refreshEveryGuide, refreshEveryPlaylistAndGuide, refreshEveryPlaylistOnly, type PlaylistGuideHealth } from "@/src/core/playlistGuideOperations";
import { nativeEpgAvailable, readNativeUpdateDiagnostics, type NativeUpdateDiagnostics } from "@/src/nativeEpg";
import { useGuideTimingPreferences } from "@/src/core/guideTimingPreferences";
import { useTvRouteEntryFocus } from "@/src/hooks/use-tv-route-entry-focus";

const REFRESH_OPTIONS: { label: string; value: SourceRefreshIntervalHours }[] = [
  { label: "Manual only", value: 0 }, { label: "2h", value: 2 }, { label: "4h", value: 4 },
  { label: "6h", value: 6 }, { label: "12h", value: 12 }, { label: "24h", value: 24 },
];

type ActiveAction = "refresh-all" | "refresh-playlist" | "refresh-epg" | "rebuild" | "logo" | null;

function EpgSourcesScreenContent() {
  const router = useRouter();
  const [advanced, setAdvanced] = useState(false);
  const { iconRailEntryTag } = useIconRailFocusBoundary();
  const { refresh, channels, clock24h, epgGuideFilter, setEpgGuideFilter, guideWindowHours, setGuideWindowHours, preferTvgIdOnly, setPreferTvgIdOnly } = useStore();
  const sourceRefresh = useSourceRefreshPreferences();
  const guideTiming = useGuideTimingPreferences("default");
  const guideUi = useGuideUiPreferences();
  const epgOwnership = useEpgSourcePreferences();
  const multiEpg = useMultiEpgSources();
  const customGuideGroups = useCustomGuideGroups();
  const [logoPriority, setLogoPriority] = useLogoPriority();
  const [status, setStatus] = useState<SourceStatus>(() => sourceStatus());
  const [diagnostics, setDiagnostics] = useState<SourceDiagnostics | null>(null);
  const [activeAction, setActiveAction] = useState<ActiveAction>(null);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [playlistHealth, setPlaylistHealth] = useState<PlaylistGuideHealth[]>([]);
  const [updateDiagnostics, setUpdateDiagnostics] = useState<NativeUpdateDiagnostics>({ states: [], history: [] });
  const operationInFlight = useRef(false);
  const scrollRef = useRef<ScrollView | null>(null);
  const busy = activeAction !== null;
  const entryFocus = useTvRouteEntryFocus(true, "epg-sources");

  useFocusEffect(
    useCallback(() => {
      const topTimer = setTimeout(() => scrollRef.current?.scrollTo({ y: 0, animated: false }), 0);
      return () => {
        clearTimeout(topTimer);
      };
    }, []),
  );

  useTvBackHandler(useCallback(() => {
    router.replace("/settings" as any);
    return true;
  }, [router]));

  const load = useCallback(() => {
    setStatus(sourceStatus());
    void sourceDiagnostics().then(setDiagnostics).catch(() => undefined);
  }, []);
  useEffect(() => {
    load();
    return subscribeSource(load);
  }, [load]);
  useEffect(() => {
    let alive = true;
    let reading = false;
    const readHealth = async () => {
      if (reading) return;
      reading = true;
      try {
        const [health, updates] = await Promise.all([readPlaylistGuideHealth(channels), readNativeUpdateDiagnostics()]);
        if (alive) { setPlaylistHealth(health); setUpdateDiagnostics(updates); }
      } catch { /* Keep the last observed health while a query is unavailable. */ }
      finally { reading = false; }
    };
    void readHealth();
    const timer = status.refreshing ? setInterval(() => void readHealth(), 5_000) : null;
    return () => { alive = false; if (timer) clearInterval(timer); };
  }, [channels, status.last_refresh, status.refreshing, status.error, multiEpg.sources]);

  const runAction = useCallback(async (kind: Exclude<ActiveAction, null>, message: string, action: () => Promise<string>) => {
    if (operationInFlight.current) return;
    operationInFlight.current = true;
    setActiveAction(kind);
    setActionStatus(message);
    void Haptics.selectionAsync().catch(() => undefined);
    try {
      setActionStatus(await action());
      load();
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : "The EPG operation failed.");
    } finally {
      operationInFlight.current = false;
      setActiveAction(null);
    }
  }, [load]);

  const refreshAll = useCallback(() => void runAction("refresh-all", "Refreshing playlist and EPG…", async () => {
    setStatus(await refreshEveryPlaylistAndGuide());
    await refresh(true);
    return "Playlist and EPG refreshed.";
  }), [refresh, runAction]);
  const refreshPlaylist = useCallback(() => void runAction("refresh-playlist", "Refreshing playlists only…", async () => {
    await refreshEveryPlaylistOnly();
    await refresh(true);
    return "Playlists refreshed. Existing EPG data was kept.";
  }), [refresh, runAction]);
  const refreshGuide = useCallback(() => void runAction("refresh-epg", "Refreshing EPG only…", async () => {
    setStatus(await refreshEveryGuide());
    await refresh(true);
    return "Every associated EPG refreshed. Playlists were left unchanged.";
  }), [refresh, runAction]);
  const rebuildGuide = useCallback(() => void runAction("rebuild", "Clearing and rebuilding guide cache…", async () => {
    await clearGuideCache();
    setStatus(await refreshSource(true));
    await refresh(true);
    return "Guide cache rebuilt. Favorites were not changed.";
  }), [refresh, runAction]);
  const logoAction = useCallback((message: string, done: string, action: () => Promise<unknown>) => {
    void runAction("logo", message, async () => {
      await action();
      return done;
    });
  }, [runAction]);

  const epgMatchOwnership = useMemo(() => ({
    primaryEnabled: epgOwnership.primaryEnabled,
    userEnabled: epgOwnership.userEnabled,
    userOverrides: epgOwnership.userOverrides,
  }), [epgOwnership.primaryEnabled, epgOwnership.userEnabled, epgOwnership.userOverrides]);

  const groupMatches = useMemo(() => {
    const groups = new Map<string, { matched: number; unmatched: number; total: number }>();
    for (const channel of channels) {
      const name = (channel.group || "Ungrouped").trim() || "Ungrouped";
      const item = groups.get(name) || { matched: 0, unmatched: 0, total: 0 };
      item.total += 1;
      if (channelHasOwnedEpgMatch(channel, epgMatchOwnership)) item.matched += 1;
      else item.unmatched += 1;
      groups.set(name, item);
    }
    return Array.from(groups.entries()).map(([name, counts]) => ({ name, ...counts }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)).slice(0, 6);
  }, [channels, epgMatchOwnership]);

  const guideStartOptions = [
    { label: "Last used", value: GUIDE_START_LAST_USED },
    { label: "All Channels", value: "All" },
    { label: "Favorites", value: "Favorites" },
    ...customGuideGroups.groups.map((item) => ({ label: item.name, value: item.name })),
  ];

  const timeFormat = clock24h ? "MMM D, HH:mm" : "MMM D, h:mm A";
  const indexedChannelCount = playlistHealth.length ? playlistHealth.reduce((sum, item) => sum + item.indexedChannels, 0) : status.channels_with_epg || 0;
  const matchedChannelCount = playlistHealth.length ? playlistHealth.reduce((sum, item) => sum + item.matched, 0) : diagnostics?.matchQuality?.matched;
  const unmatchedChannelCount = playlistHealth.length ? playlistHealth.reduce((sum, item) => sum + item.unmatched, 0) : diagnostics?.matchQuality?.unmatched;

  const totalChannels = channels.length;
  const coverage = totalChannels && typeof matchedChannelCount === "number" ? Math.min(100, Math.round((matchedChannelCount / totalChannels) * 100)) : 0;
  const heroTone = status.refreshing ? "busy" : status.error ? "bad" : "good";
  const heroHeadline = status.refreshing ? "Updating your guide…" : status.error ? "The last guide update failed" : totalChannels ? `${coverage}% of channels have guide data` : "No channels loaded yet";
  const heroSub = diagnostics?.guideRefreshedAt ? `EPG refreshed ${formatRelativeAge(diagnostics.guideRefreshedAt)} · ${dayjs(diagnostics.guideRefreshedAt).format(timeFormat)}` : "The guide has not been refreshed yet.";

  return (
    <PurpleTvShell active="/settings">
      <View style={styles.page}><GlassBackdrop />
        <View style={styles.header}>
          <View><Text style={styles.kicker}>GUIDE CONFIGURATION</Text><View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}><GlassIcon name="epg" size={34} /><Text style={styles.title}>EPG & Playlist</Text></View></View>
          <Pressable ref={entryFocus.targetRef as any} hasTVPreferredFocus={entryFocus.preferredFocus} nextFocusLeft={iconRailEntryTag} onFocus={entryFocus.onFocus} onBlur={entryFocus.onBlur} onPress={() => router.replace("/settings" as any)} style={({ focused }: any) => [styles.back, focused && styles.focused]}>
            <Ionicons name="arrow-back" size={14} color="#fff" /><Text style={styles.backText}>All Settings</Text>
          </Pressable>
        </View>
        {/* The shell owns the page-wide focus boundary, including All Settings.
            A nested upward trap here prevents returning to the fixed header. */}
        <View style={styles.scrollWrap}>
          <ScrollView
            ref={scrollRef}
            removeClippedSubviews={false}
            focusable={false}
            scrollEnabled
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
            contentInsetAdjustmentBehavior="never"
            contentContainerStyle={styles.content}
          >
            <View style={styles.hero} testID="epg-hero">
              <LinearGradient colors={["rgba(122,62,214,0.45)", "rgba(26,11,51,0.94)"]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
              <View style={styles.heroTop}>
                <View style={styles.heroCopy}>
                  <Text style={styles.heroKicker}>GUIDE HEALTH</Text>
                  <Text style={styles.heroTitle}>{heroHeadline}</Text>
                  <Text style={styles.heroSub}>{heroSub}</Text>
                </View>
                <View style={[styles.heroPill, heroTone === "busy" && styles.pillBusy, heroTone === "bad" && styles.pillBad, heroTone === "good" && styles.pillGood]}>
                  <View style={[styles.heroDot, heroTone === "busy" && styles.dotBusy, heroTone === "bad" && styles.dotBad, heroTone === "good" && styles.dotGood]} />
                  <Text style={styles.heroPillText}>{heroTone === "busy" ? "Updating" : heroTone === "bad" ? "Needs attention" : "Up to date"}</Text>
                </View>
              </View>
              <View style={styles.meter}><View style={[styles.meterFill, { width: `${coverage}%` }]} /></View>
              <View style={styles.stats}>
                <Stat label="Channels" value={String(totalChannels)} />
                <Stat label="With guide data" value={String(indexedChannelCount)} />
                <Stat label="Matched" value={String(matchedChannelCount ?? "…")} />
                <Stat label="Unmatched" value={String(unmatchedChannelCount ?? "…")} />
              </View>
              <View style={styles.quick}>
                <QuickAction icon="refresh" label="Refresh everything" note="Playlists and guide" busy={activeAction === "refresh-all"} disabled={busy} onPress={refreshAll} testID="epg-refresh-all" />
                <QuickAction icon="list-outline" label="Playlists only" note="Keeps the guide data" busy={activeAction === "refresh-playlist"} disabled={busy} onPress={refreshPlaylist} testID="epg-refresh-playlists" />
                <QuickAction icon="calendar-outline" label="Guide only" note="Keeps the playlists" busy={activeAction === "refresh-epg"} disabled={busy} onPress={refreshGuide} testID="epg-refresh-guide" />
              </View>
            </View>
            <Card title="Sources" icon="server-outline">
              <SourceRow title="Primary XMLTV Guide" subtitle="Managed by Charming MediaLab · locked source" status={!epgOwnership.primaryEnabled ? "Disabled" : status.refreshing ? "Updating…" : status.error ? "Last update failed — see below" : "Active"} />
              <SourceRow title={epgOwnership.userName} subtitle="Saved custom XMLTV source · select for settings" status={!epgOwnership.userEnabled ? "Disabled" : epgOwnership.userUrl ? `${Object.keys(epgOwnership.userOverrides).length} assigned channels` : "Enabled · URL required"} onPress={() => router.push("/epg-custom" as any)} />
              {multiEpg.sources.map((source) => (
                <SourceRow key={source.id} title={source.name} subtitle="Independent custom XMLTV source · select for settings" status={!source.enabled ? "Disabled" : source.url ? `${Object.keys(source.overrides).length} assigned channels` : "Enabled · URL required"} onPress={() => router.push({ pathname: "/epg-source" as any, params: { sourceId: source.id } })} />
              ))}
              {multiEpg.canAdd ? <Action label="Add another EPG source" icon="add-circle-outline" onPress={() => router.push({ pathname: "/epg-source" as any, params: { sourceId: createCustomEpgSourceId(), create: "1" } })} /> : null}
              <SourceRow title="Playlist Channel Map" subtitle="Managed by Charming MediaLab · locked source" status={`${status.channel_count || 0} channels`} />
              <SourceRow title="Native EPG Cache" subtitle="Saved guide statistics · per-playlist coverage shown under Source Health" status={!nativeEpgAvailable ? "Engine unavailable" : `${diagnostics?.programs || 0} last-reported programs`} />
            </Card>
            <Card title="Guide Data" icon="calendar-outline">
              <ChoiceRow<string>
                label="Guide opens on"
                value={guideUi.startGroup}
                options={guideStartOptions}
                onChange={guideUi.setStartGroup}
              />
              <Text style={styles.help}>Choose which Guide group opens first on a normal Guide entry. Last used keeps your previous Guide tab. Search and returning from fullscreen always open on the requested/current channel instead.</Text>

              <Action label="Manage custom channel groups" icon="albums-outline" onPress={() => router.push("/group-settings" as any)} />
              <Action label="Custom EPG & channel assignments" icon="git-compare-outline" onPress={() => router.push("/epg-custom" as any)} />
              <ChoiceRow<EpgGuideFilter> label="Guide EPG filter" value={epgGuideFilter} options={[{ label: "All", value: "all" }, { label: "Matched", value: "matched" }, { label: "Unmatched", value: "unmatched" }]} onChange={setEpgGuideFilter} />
              <ChoiceRow<GuideWindowHours> label="Guide window" value={guideWindowHours} options={[{ label: "6h", value: 6 }, { label: "8h", value: 8 }, { label: "12h", value: 12 }, { label: "24h", value: 24 }]} onChange={setGuideWindowHours} />
              <Action label={advanced ? "Hide Advanced guide settings" : "Advanced guide settings"} icon="options-outline" onPress={() => setAdvanced(!advanced)} />
              {advanced && <><ToggleRow label="Prefer tvg-id matching only" value={preferTvgIdOnly} onChange={setPreferTvgIdOnly} />
              <Text style={styles.help}>Use strict IDs for messy providers. Turn this off to allow conservative display-name matching; ambiguous names never invent a match.</Text></>}
            </Card>
            {advanced && <><Card title="Refresh Schedule" icon="time-outline">
              <ChoiceRow<SourceRefreshIntervalHours> label="Playlist auto refresh" value={sourceRefresh.playlistHours} options={REFRESH_OPTIONS} onChange={sourceRefresh.setPlaylistHours} />
              <ChoiceRow<SourceRefreshIntervalHours> label="EPG auto refresh" value={sourceRefresh.epgHours} options={REFRESH_OPTIONS} onChange={sourceRefresh.setEpgHours} />
              <ChoiceRow<1 | 3 | 7 | 14>
                label="Past days to keep EPG"
                value={sourceRefresh.epgPastDays}
                options={[{ label: "1 day", value: 1 }, { label: "3 days", value: 3 }, { label: "7 days", value: 7 }, { label: "14 days", value: 14 }]}
                onChange={sourceRefresh.setEpgPastDays}
              />
              <ToggleRow label="Update EPG on app start" value={sourceRefresh.updateEpgOnAppStart} onChange={sourceRefresh.setUpdateEpgOnAppStart} />
              <ToggleRow label="Update EPG when playlist changes" value={sourceRefresh.updateEpgOnPlaylistChange} onChange={sourceRefresh.setUpdateEpgOnPlaylistChange} />
              <ToggleRow label="Background updates require unmetered network" value={sourceRefresh.backgroundUnmeteredOnly} onChange={sourceRefresh.setBackgroundUnmeteredOnly} />
              <ToggleRow label="Background updates require charging" value={sourceRefresh.backgroundChargingOnly} onChange={sourceRefresh.setBackgroundChargingOnly} />
              <ToggleRow label="Background updates require device idle" value={sourceRefresh.backgroundIdleOnly} onChange={sourceRefresh.setBackgroundIdleOnly} />
              <Text style={styles.help}>Android schedules each enabled guide source durably. Failed downloads keep last-good data and retry later with increasing delays, even after the app closes or the TV restarts.</Text>
              <Text style={styles.help}>Playlist and EPG refresh independently. Only the operation you start runs; repeat OK presses are ignored until it finishes.</Text>
            </Card>
            <Card title="Guide Time Correction" icon="time-outline">
              <ChoiceRow<number> label="Global offset" value={guideTiming.globalOffsetMinutes} options={[-120, -60, -30, 0, 30, 60, 120].map((value) => ({ label: value === 0 ? "0" : `${value > 0 ? "+" : ""}${value}m`, value }))} onChange={guideTiming.setGlobalOffsetMinutes} />
              <ChoiceRow<number> label="Primary source / server offset" value={guideTiming.source.serverOffsetMinutes} options={[-120, -60, -30, 0, 30, 60, 120].map((value) => ({ label: value === 0 ? "0" : `${value > 0 ? "+" : ""}${value}m`, value }))} onChange={guideTiming.setServerOffsetMinutes} />
              <ChoiceRow<number> label="Primary playlist offset" value={guideTiming.source.playlistOffsetMinutes} options={[-120, -60, -30, 0, 30, 60, 120].map((value) => ({ label: value === 0 ? "0" : `${value > 0 ? "+" : ""}${value}m`, value }))} onChange={guideTiming.setPlaylistOffsetMinutes} />
              <Text style={styles.help}>Programme time is corrected in four layers: global, source/server, playlist, then any per-channel override. Corrections apply on the next EPG update.</Text>
            </Card>
            </>}
            <Card title="Channel Logo Sources" icon="image-outline">
              <ChoiceRow<LogoPriority> label="Channel logos priority" value={logoPriority} options={[{ label: "Prefer playlist", value: "playlist" }, { label: "Prefer EPG", value: "epg" }, { label: "Prefer local folder", value: "local" }]} onChange={setLogoPriority} />
              <Text style={styles.help}>The preferred source wins; the other URL remains available as fallback.</Text>
              <Action label={activeAction === "logo" ? "Working…" : "Choose local / USB / network logo folder"} icon="folder-open-outline" onPress={() => logoAction("Opening logo folder picker…", "Logo folder selection finished.", chooseLocalLogoFolder)} disabled={busy} />
              <Action label="Stop using local logo folder" icon="folder-outline" onPress={() => logoAction("Removing local logo folder…", "Local logo folder removed.", clearLocalLogoFolder)} disabled={busy} />
              <Action label="Clear channel logo cache" icon="image-outline" onPress={() => logoAction("Clearing channel logo cache…", "Channel logo cache cleared.", () => clearChannelLogoCache(true))} disabled={busy} />
            </Card>
            <Card title="Source Health" icon="pulse-outline">
              <Info label="Channels" value={String(channels.length)} />
              <Info label="Channels with EPG" value={String(indexedChannelCount)} />
              <Info label="Matched" value={String(matchedChannelCount ?? "Checking…")} />
              <Info label="Ambiguous" value={String(diagnostics?.matchQuality?.ambiguous ?? "—")} />
              <Info label="Unmatched" value={String(unmatchedChannelCount ?? "Checking…")} />
              <Info label="Refresh in progress" value={status.refreshing ? "Yes" : "No"} />
              <Info label="Playlist refreshed" value={diagnostics?.playlistRefreshedAt ? `${formatRelativeAge(diagnostics.playlistRefreshedAt)} · ${dayjs(diagnostics.playlistRefreshedAt).format(timeFormat)}` : "—"} />
              <Info label="EPG refreshed" value={diagnostics?.guideRefreshedAt ? `${formatRelativeAge(diagnostics.guideRefreshedAt)} · ${dayjs(diagnostics.guideRefreshedAt).format(timeFormat)}` : "—"} />
              <Info label="Cache age" value={diagnostics?.cacheAgeMinutes != null ? `${diagnostics.cacheAgeMinutes} min` : "—"} />
              {playlistHealth.map((item) => <View key={item.playlistId} style={styles.playlistHealth}>
                <Text style={styles.sourceTitle}>{item.name}</Text>
                <Info label="Channels" value={String(item.channels)} />
                <Info label="Matched" value={String(item.matched)} />
                <Info label="Unmatched" value={String(item.unmatched)} />
                <Info label="Built-in guide matches" value={String(item.primaryMatched)} />
                <Info label="Independent guide matches" value={String(item.customMatched)} />
                <Info label="Matched channels with indexed programmes" value={String(item.indexedChannels)} />
                <Info label="Active guide sources" value={item.sourceIds.length ? item.sourceIds.join(", ") : "None"} />
                <Info label="How channels matched" value={Object.entries(item.matchMethods || {}).map(([reason, count]) => `${reason.replace(/_/g, " ")} ${count}`).join(" · ") || "No matches"} />
                {!!item.unmatchedChannelIds?.length && <Info label="Unmatched sample" value={item.unmatchedChannelIds.slice(0, 8).map((id) => channels.find((channel) => channel.id === id)?.name || id).join(" · ")} />}
              </View>)}
              {updateDiagnostics.states.map((item) => <View key={`job-${item.sourceId}`} style={styles.playlistHealth}>
                <Text style={styles.sourceTitle}>Update job · {item.sourceId === "default" ? "Primary guide" : item.sourceId}</Text>
                <Info label="State" value={item.state || "idle"} />
                <Info label="Last indexed programmes" value={Math.max(0, Number(item.lastProgrammeCount || 0)).toLocaleString()} />
                <Info label="Attempts" value={String(item.attemptCount || 0)} />
                <Info label="Last trigger" value={item.lastTrigger || "—"} />
                <Info label="Next retry" value={item.nextRetrySeconds ? new Date(item.nextRetrySeconds * 1000).toLocaleString() : "—"} />
                {item.lastError ? <Text style={styles.error}>{item.lastError}</Text> : null}
              </View>)}
              {updateDiagnostics.history.slice(0, 6).map((item) => <Info key={`history-${item.id}`} label={`${item.sourceId} · ${item.state}`} value={`${item.rowCount.toLocaleString()} rows · attempt ${item.attempt}`} />)}
              {groupMatches.map((item) => <Info key={item.name} label={item.name} value={`${item.matched} matched / ${item.unmatched} unmatched`} />)}
              {diagnostics?.epgError || status.error ? <Text style={styles.error} testID="epg-sources-error">{diagnostics?.epgError || status.error}</Text> : null}
            </Card>
            <Card title="Maintenance" icon="construct-outline">
              <Text style={styles.help}>Rebuilding clears playlist/EPG metadata and the native guide database, then downloads fresh data. Favorites remain intact.</Text>
              <Action label={activeAction === "rebuild" ? "Working…" : "Clear & rebuild guide cache"} icon="trash-outline" onPress={rebuildGuide} disabled={busy} />
            </Card>
            {actionStatus ? <Text style={styles.actionStatus} accessibilityLiveRegion="polite">{actionStatus}</Text> : null}
          </ScrollView>
        </View>
      </View>
    </PurpleTvShell>
  );
}

function Card({ title, icon, children }: { title: string; icon: React.ComponentProps<typeof Ionicons>["name"]; children: React.ReactNode }) {
  return <View style={styles.card}><View style={styles.cardHeader}><GlassIcon name={icon} size={22} /><Text style={styles.cardTitle}>{title}</Text></View>{children}</View>;
}
function SourceRow({ title, subtitle, status, onPress }: { title: string; subtitle: string; status: string; onPress?: () => void }) {
  const content = <><View style={styles.sourceCopy}><Text style={styles.sourceTitle}>{title}</Text><Text style={styles.sourceSub}>{subtitle}</Text></View><View style={styles.statusPill}><View style={[styles.statusDot, { backgroundColor: sourceTone(status) }]} /><Text style={styles.sourceStatus}>{status}</Text></View><Ionicons name={onPress ? "chevron-forward" : "lock-closed"} size={12} color={tvColors.textMuted} /></>;
  return onPress
    ? <Pressable onPress={onPress} style={({ focused }: any) => [styles.sourceRow, focused && styles.focused]}>{content}</Pressable>
    : <View style={styles.sourceRow}>{content}</View>;
}
function ToggleRow({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) {
  return <Pressable onPress={() => onChange(!value)} style={({ focused }: any) => [styles.settingRow, focused && styles.focused]}><Text style={styles.settingLabel}>{label}</Text><View style={[styles.toggle, value && styles.toggleOn]}><View style={[styles.knob, value && styles.knobOn]} /></View></Pressable>;
}
function ChoiceRow<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { label: string; value: T }[]; onChange: (value: T) => void }) {
  return <View style={styles.choiceBlock}><Text style={styles.settingLabel}>{label}</Text><View style={styles.choices}>{options.map((option) => <Pressable key={String(option.value)} onPress={() => onChange(option.value)} style={({ focused }: any) => [styles.choice, option.value === value && styles.choiceActive, focused && styles.focused]}><Text style={[styles.choiceText, option.value === value && styles.choiceTextActive]}>{option.label}</Text></Pressable>)}</View></View>;
}
function Action({ label, icon, onPress, disabled }: { label: string; icon: React.ComponentProps<typeof Ionicons>["name"]; onPress: () => void; disabled?: boolean }) {
  return <Pressable accessibilityState={{ busy: Boolean(disabled) }} onPress={onPress} style={({ focused }: any) => [styles.action, disabled && styles.disabled, focused && styles.focused]}><GlassIcon name={icon} size={22} /><Text style={styles.actionText}>{label}</Text></Pressable>;
}
function sourceTone(status: string): string {
  if (/disabled|failed|unavailable|attention/i.test(status)) return "#FF7A8C";
  if (/updating|checking|enable/i.test(status)) return "#FFC45C";
  return "#5FE3A1";
}
function Stat({ label, value }: { label: string; value: string }) {
  return <View style={styles.stat}><Text style={styles.statValue}>{value}</Text><Text style={styles.statLabel}>{label}</Text></View>;
}
function QuickAction({ icon, label, note, busy, disabled, onPress, testID }: { icon: React.ComponentProps<typeof Ionicons>["name"]; label: string; note: string; busy: boolean; disabled: boolean; onPress: () => void; testID: string }) {
  return (
    <Pressable accessibilityState={{ busy }} disabled={disabled} onPress={onPress} testID={testID}
      style={({ focused }: any) => [styles.quickTile, disabled && !busy && styles.quickDisabled, focused && styles.quickFocused]}>
      <GlassIcon name={icon} size={26} />
      <View style={styles.quickCopy}><Text style={styles.quickLabel}>{busy ? "Working…" : label}</Text><Text style={styles.quickNote}>{note}</Text></View>
    </Pressable>
  );
}
function Info({ label, value }: { label: string; value: string }) {
  return <View style={styles.infoRow}><Text style={styles.infoLabel}>{label}</Text><Text style={styles.infoValue}>{value}</Text></View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: 14, paddingTop: 8, backgroundColor: "transparent" },
  header: { minHeight: ph(52), flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderBottomWidth: 1, borderBottomColor: tvColors.line },
  kicker: { color: tvColors.purpleSoft, fontFamily: fonts.semibold, fontSize: ph(7.5), letterSpacing: 1 },
  title: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(18), marginTop: 2 },
  back: { minHeight: ph(30), flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  backText: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(8.5) },
  scrollWrap: { flex: 1 }, content: { paddingVertical: 12, gap: 10, paddingBottom: 28 },
  hero: { padding: 16, gap: 12, borderRadius: 20, borderWidth: 1, borderColor: glass.edge, overflow: "hidden", backgroundColor: glass.drawer },
  heroTop: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  heroCopy: { flex: 1, gap: 3 },
  heroKicker: { color: glass.kicker, fontFamily: fonts.semibold, fontSize: ph(8), letterSpacing: 1.6 },
  heroTitle: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(19) },
  heroSub: { color: "rgba(237,227,255,0.72)", fontFamily: fonts.regular, fontSize: ph(9.5) },
  heroPill: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999, borderWidth: 1 },
  pillGood: { borderColor: "rgba(95,227,161,0.7)", backgroundColor: "rgba(95,227,161,0.14)" },
  pillBusy: { borderColor: "rgba(255,196,92,0.7)", backgroundColor: "rgba(255,196,92,0.14)" },
  pillBad: { borderColor: "rgba(255,122,140,0.75)", backgroundColor: "rgba(255,122,140,0.14)" },
  heroDot: { width: 8, height: 8, borderRadius: 4 },
  dotGood: { backgroundColor: "#5FE3A1" }, dotBusy: { backgroundColor: "#FFC45C" }, dotBad: { backgroundColor: "#FF7A8C" },
  heroPillText: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(9.5) },
  meter: { height: 6, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.14)", overflow: "hidden" },
  meterFill: { height: 6, borderRadius: 3, backgroundColor: glass.glow },
  stats: { flexDirection: "row", gap: 8 },
  stat: { flex: 1, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 14, backgroundColor: "rgba(0,0,0,0.26)", borderWidth: 1, borderColor: glass.edgeSoft },
  statValue: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(16) },
  statLabel: { color: glass.kicker, fontFamily: fonts.medium, fontSize: ph(8.5), marginTop: 1 },
  quick: { flexDirection: "row", gap: 8 },
  quickTile: { flex: 1, minHeight: ph(54), flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, borderRadius: 16, backgroundColor: glass.button, borderWidth: 1, borderColor: glass.buttonEdge },
  quickDisabled: { opacity: 0.5 },
  quickFocused: { ...glassFocus },
  quickCopy: { flex: 1, minWidth: 0 },
  quickLabel: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(10.5) },
  quickNote: { color: "rgba(237,227,255,0.65)", fontFamily: fonts.regular, fontSize: ph(8.5), marginTop: 1 },
  statusPill: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: "rgba(0,0,0,0.26)", borderWidth: 1, borderColor: glass.edgeSoft },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  card: { padding: 13, gap: 8, backgroundColor: glass.panel, borderColor: glass.edge, borderWidth: 1, borderRadius: 18 },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 7, marginBottom: 2 },
  cardTitle: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(10.5) },
  sourceRow: { minHeight: ph(48), flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 10, backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  sourceCopy: { flex: 1, minWidth: 0 }, sourceTitle: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(9) },
  sourceSub: { color: tvColors.textMuted, fontFamily: fonts.regular, fontSize: ph(7.5), marginTop: 2 },
  sourceStatus: { color: tvColors.purpleSoft, fontFamily: fonts.medium, fontSize: ph(7.5), maxWidth: 150, textAlign: "right" },
  settingRow: { minHeight: ph(38), flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 9, borderWidth: 2, borderColor: "transparent", borderRadius: 5, backgroundColor: tvColors.panel },
  settingLabel: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(8.5) },
  toggle: { width: 34, height: 19, padding: 2, backgroundColor: "rgba(255,255,255,0.13)", borderColor: "rgba(226,190,255,0.5)", borderWidth: 1, borderRadius: 11 }, toggleOn: { backgroundColor: "rgba(205,70,255,0.72)", borderColor: "#F4B8FF", borderWidth: 1, shadowColor: "#E04DFF", elevation: 0 },
  knob: { width: 15, height: 15, borderRadius: 8, backgroundColor: "rgba(255,255,255,0.70)", borderColor: "rgba(255,255,255,0.9)", borderWidth: 1 }, knobOn: { alignSelf: "flex-end", backgroundColor: "#FFFFFF", borderColor: "#39E6FF", borderWidth: 1, shadowColor: "#39E6FF", elevation: 0 },
  choiceBlock: { gap: 5 }, choices: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  choice: { minHeight: ph(30), justifyContent: "center", paddingHorizontal: 10, backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  choiceActive: { backgroundColor: "rgba(205,70,255,0.46)", borderColor: "#F09BFF", borderWidth: 2, shadowColor: "#E04DFF", elevation: 0 },
  choiceText: { color: tvColors.textMuted, fontFamily: fonts.medium, fontSize: ph(8) }, choiceTextActive: { color: "#fff" },
  help: { color: tvColors.textMuted, fontFamily: fonts.regular, fontSize: ph(7.5), lineHeight: 11 },
  action: { minHeight: ph(34), flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, paddingHorizontal: 12, backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  actionText: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(8.5) },
  infoRow: { minHeight: ph(28), flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, borderBottomWidth: 1, borderBottomColor: tvColors.line },
  infoLabel: { flex: 1, color: tvColors.textMuted, fontFamily: fonts.medium, fontSize: ph(8) },
  infoValue: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(8), textAlign: "right" },
  error: { color: "#FCA5A5", fontFamily: fonts.regular, fontSize: ph(7.5), marginTop: 4 },
  actionStatus: { color: tvColors.purpleSoft, fontFamily: fonts.medium, fontSize: ph(8.5), textAlign: "center" },
  playlistHealth: { gap: 3, padding: 8, backgroundColor: glass.panel, borderColor: glass.edge, borderWidth: 1, borderRadius: 16 },
  disabled: { opacity: 0.55 }, focused: { backgroundColor: "rgba(178,70,255,0.62)", borderColor: "#FFFFFF", borderWidth: 2, shadowColor: "#39E6FF", elevation: 0 },
});

function EpgSourcesScreen() {
  return (
    <FocusedTabMount>
      <EpgSourcesScreenContent />
    </FocusedTabMount>
  );
}

// Locked on profiles that may not open Settings (parent PIN first).
export default withSettingsLock(EpgSourcesScreen);
