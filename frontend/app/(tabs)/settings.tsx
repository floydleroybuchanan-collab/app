import type { PlayerScaleMode } from "@/src/components/StreamPlayer";
import { useMultiviewPreferences, updateMultiviewPreferences } from "@/src/core/multiviewPreferences";
import { GlassBackdrop } from "@/src/components/GlassBackdrop";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FocusedTabMount } from "@/src/components/FocusedTabMount";
import { SettingsLock } from "@/src/components/SettingsLock";
import { profilesNeedingPin, useSettingsOpen } from "@/src/core/profiles";
import { goToTab } from "@/src/utils/goToTab";
import { Alert, Share, DeviceEventEmitter, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View, Image
} from "react-native";
import { supportReport } from "@/src/core/supportReport";
import { useAppPolicy } from "@/src/core/useAppPolicy";
import { DEFAULT_WHATSAPP_URL } from "@/src/core/appPolicy";
import { TvSettingsTextInput as TextInput } from "@/src/components/TvSettingsTextInput";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import Constants from "expo-constants";
import { PurpleTvShell, useIconRailFocusBoundary } from "@/src/components/PurpleTvShell";
import { PurpleDrawerButton } from "@/src/components/PurpleDrawerButton";
import { FocusGuide } from "@/src/components/TVFocusGuideView";
import { TvCalibrationControls } from "@/src/components/TvCalibrationControls";
import {
  useStore,
  type DeviceLayoutMode,
  type GuideDensity,
  type GuideLayout,
  type PlayerControlsTimeoutMs,
  type PowerProfile,
  type SafePreviewMode,
  type SleepTimerMinutes,
  type StartScreen,
} from "@/src/store";
import { sourceDiagnostics } from "@/src/source";
import {
  type LongDownAction,
  type PlayerRemoteAction,
  useRemoteShortcutPreferences,
} from "@/src/core/remoteShortcutPreferences";

import {
  readLatestFavoritesBackup,
  resolveFavoritesBackup,
  serializeFavoritesBackup,
  writeFavoritesBackup,
} from "@/src/utils/favoritesBackup";
import { formatDiagnosticsExport } from "@/src/core/diagnosticsExport";
import { getNativePlaybackHealth } from "@/src/nativePlayback";
import {
  audioDiagnosticsExtras,
  getLastAudioDiagnostics,
} from "@/src/core/audioDiagnostics";
import { POWER_PROFILE_OPTIONS } from "@/src/core/devicePowerProfile";
import { getCacheStorageReport, pruneDiskCaches } from "@/src/utils/tvRemote";
import {
  usePlaybackBufferProfile,
  type PlaybackBufferProfile,
} from "@/src/core/playbackBufferProfile";
import { useChannelCustomize } from "@/src/core/channelCustomize";
import { useUserAgentPreference } from "@/src/core/userAgentPreference";
import { MAX_USER_AGENT_LENGTH, USER_AGENT_PRESETS, cleanUserAgentInput, resolveUserAgent, type UserAgentPreset } from "@/src/core/userAgent";
import { useGuideUiPreferences } from "@/src/core/guideUiPreferences";
import { createParentalPin, removeParentalPin, useParentalPin } from "@/src/core/parentalPin";
import { failedStreamCount, listFailedChannelIds } from "@/src/core/streamFailureRegistry";
import {
  useSubtitlePreferences,
  type SubtitleBg,
  type SubtitleSize,
} from "@/src/core/subtitlePreferences";
import { fonts, glass, tvColors, ph } from "@/src/theme";
import { usePhoneUi } from "@/src/utils/tvLayout";
import { useTvBackHandler } from "@/src/hooks/use-tv-back-to-guide";
import { useAudioTrackPreferences } from "@/src/core/audioTrackPreferences";
import { PREFERRED_AUDIO_LANGUAGE_OPTIONS } from "@/src/core/preferredAudioLanguages";
import {
  getDeviceCodecCapabilities,
  type DeviceCodecCapabilities,
} from "@/src/core/deviceCodecCapabilities";
import * as FileSystem from "expo-file-system/legacy";
import { useAuth } from "@/src/auth/AuthContext";
import type { ReferralSummary, TelegramLink } from "@/src/auth/accountApi";
import { LocalQrCode } from "@/src/components/LocalQrCode";
import { restoreFullBackup, writeFullBackup } from "@/src/utils/fullBackup";
import { useTvRouteEntryFocus } from "@/src/hooks/use-tv-route-entry-focus";
import { IconRailSettings } from "@/src/components/IconRailSettings";

const PLAYER_REMOTE_ACTIONS: { label: string; value: PlayerRemoteAction }[] = [
  { label: "Previous channel", value: "previous" },
  { label: "Channel up", value: "channel_up" },
  { label: "Channel down", value: "channel_down" },
  { label: "Open channel bar", value: "channels" },
  { label: "Show player controls", value: "controls" },
  { label: "Add/remove Favorite", value: "favorite" },
  { label: "Open TV Guide", value: "guide" },
  { label: "No shortcut", value: "none" },
];

type Section =
  | "general"
  | "player"
  | "vod"
  | "remote"
  | "playlists"
  | "epg"
  | "appearance"
  | "health"
  | "channels"
  | "parental"
  | "profiles"
  | "backup"
  | "invites"
  | "account"
  | "donate"
  | "about";

type Tile = {
  id: Section;
  label: string;
  icon: React.ComponentProps<typeof Ionicons>["name"];
};


const TILE_ART: Record<string, number> = {
  general: require("../../assets/glass/nav_platforms.png"),
  player: require("../../assets/glass/settings_playback.png"),
  vod: require("../../assets/glass/nav_movies.png"),
  remote: require("../../assets/glass/genre_animation.png"),
  playlists: require("../../assets/glass/settings_provider.png"),
  epg: require("../../assets/glass/settings_epg.png"),
  appearance: require("../../assets/glass/settings_appearance.png"),
  health: require("../../assets/glass/settings_notifications.png"),
  channels: require("../../assets/glass/nav_shows.png"),
  parental: require("../../assets/glass/settings_security.png"),
  profiles: require("../../assets/glass/settings_account.png"),
  backup: require("../../assets/glass/settings_storage.png"),
  invites: require("../../assets/glass/genre_romance.png"),
  account: require("../../assets/glass/settings_account.png"),
  donate: require("../../assets/glass/settings_donate.png"),
  about: require("../../assets/glass/settings_about.png"),
};
/** Picks the glass artwork that fits a control's purpose. */
function glassArt(icon: string): number {
  const rule: [RegExp, string][] = [
    [/film|video/, "vod"], [/play|volume|mic|musical|speed/, "player"], [/game|remote|keypad/, "remote"], [/calendar|time|alarm/, "epg"],
    [/lock|shield|key|eye/, "parental"], [/color|brush|contrast|image|moon|sunny/, "appearance"], [/person|people/, "account"],
    [/notif|pulse|help|medkit|bug|warning/, "health"], [/cloud|download|upload|save|archive|trash|folder|share/, "backup"],
    [/information/, "about"], [/gift|heart|star/, "invites"], [/tv|radio|grid/, "channels"], [/list|layers|link/, "playlists"],
  ];
  const match = rule.find(([pattern]) => pattern.test(icon));
  return TILE_ART[match ? match[1] : "general"];
}
/** The native VOD Settings sections, each opened directly from this page. */
const VOD_SECTIONS: { key: string; label: string; art: number }[] = [
  { key: "screen_vod_sources", label: "Sources & Real-Debrid", art: require("../../assets/glass/vod_set_sources.webp") },
  { key: "screen_content", label: "Content & Safety", art: require("../../assets/glass/vod_set_content.webp") },
  { key: "screen_playback", label: "Player", art: require("../../assets/glass/vod_set_playback.webp") },
  { key: "screen_appearance", label: "Appearance", art: require("../../assets/glass/vod_set_appearance.webp") },
  { key: "screen_network", label: "Connection & Services", art: require("../../assets/glass/vod_set_network.webp") },
  { key: "screen_provider", label: "Provider", art: require("../../assets/glass/vod_set_provider.webp") },
  { key: "screen_cloud_sync", label: "Account & Sync", art: require("../../assets/glass/vod_set_cloud.webp") },
  { key: "screen_backup", label: "Backup & Restore", art: require("../../assets/glass/vod_set_backup.webp") },
];
const TILE_ABOUT: Record<string, string> = {
  "general": "Guide layout, channel display and start-up behavior.",
  "player": "Buffering, audio, subtitles and player controls.",
  "vod": "Sources, accounts and playback for Video OnDemand.",
  "remote": "Choose what each remote button does.",
  "playlists": "Manage your M3U and provider playlists.",
  "epg": "Guide sources, refresh timing and matching.",
  "appearance": "Density, motion and the look of the app.",
  "health": "Diagnostics, match counts and help.",
  "channels": "Sort, hide and number your channels.",
  "parental": "Lock groups with a PIN.",
  "profiles": "Who watches: pictures, favorites and what each person can see.",
  "backup": "Save or restore all of your settings.",
  "invites": "Share access with invite codes.",
  "account": "Your subscription and devices.",
  "donate": "Support Charming MediaLab.",
  "about": "Version and build details."
};

const TILES: Tile[] = [
  { id: "general", label: "General", icon: "settings-outline" },
  { id: "player", label: "Player", icon: "play-circle-outline" },
  { id: "vod", label: "VOD Settings", icon: "film-outline" },
  { id: "remote", label: "Remote Control", icon: "game-controller-outline" },
  { id: "playlists", label: "Playlists", icon: "list-outline" },
  { id: "epg", label: "EPG", icon: "calendar-outline" },
  { id: "appearance", label: "Appearance", icon: "color-palette-outline" },
  { id: "health", label: "Help & Health", icon: "pulse-outline" },
  { id: "channels", label: "Channels", icon: "list-circle-outline" },
  { id: "parental", label: "Parental", icon: "lock-closed-outline" },
  { id: "profiles", label: "Profiles", icon: "people-circle-outline" },
  { id: "backup", label: "Backup & Restore", icon: "cloud-download-outline" },
  { id: "invites", label: "Invites", icon: "gift-outline" },
  { id: "account", label: "Account", icon: "person-outline" },
  { id: "about", label: "About", icon: "information-circle-outline" },
  { id: "donate", label: "Donations", icon: "heart-outline" },
];

const ADULT_GROUP_RE = /adult|xxx|porn/i;
const TELEGRAM_COMMUNITY_URL = "https://t.me/+f2Pr2-L3WWI4MDJh";

function formatAccountExpiry(value: number | string | null | undefined): string {
  if (value == null || value === "") return "—";
  const numeric = Number(value);
  const timestamp = Number.isFinite(numeric)
    ? (numeric < 10_000_000_000 ? numeric * 1000 : numeric)
    : Date.parse(String(value));
  if (!Number.isFinite(timestamp)) return "—";
  return new Date(timestamp).toLocaleDateString();
}

function formatAccountDateTime(value: number | string | null | undefined): string {
  if (value == null || value === "") return "—";
  const numeric = Number(value);
  const timestamp = Number.isFinite(numeric)
    ? (numeric < 10_000_000_000 ? numeric * 1000 : numeric)
    : Date.parse(String(value));
  if (!Number.isFinite(timestamp)) return "—";
  return new Date(timestamp).toLocaleString();
}

function formatTimeRemaining(value: number | string | null | undefined): string {
  if (value == null || value === "") return "No expiration";
  const numeric = Number(value);
  const timestamp = Number.isFinite(numeric) ? (numeric < 10_000_000_000 ? numeric * 1000 : numeric) : Date.parse(String(value));
  if (!Number.isFinite(timestamp)) return "—";
  const seconds = Math.max(0, Math.floor((timestamp - Date.now()) / 1000));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  return seconds <= 0 ? "Expired" : `${days}d ${hours}h remaining`;
}

function SettingsScreenContent() {
  const phoneUi = usePhoneUi();
  const router = useRouter();
  const { iconRailEntryTag } = useIconRailFocusBoundary();
  const { user: accountUser, signOut, loadReferrals, createReferral, deleteReferral, cancelAccount, entitlements, telegramLink } = useAuth();
  const {
    channels,
    favorites,
    replaceFavorites,
    pointerMode,
    setPointerMode,
    guideLayout,
    setGuideLayout,
    guideDensity,
    setGuideDensity,
    safePreviewMode,
    setSafePreviewMode,
    channelNumbers,
    setChannelNumbers,
    channelLogos,
    setChannelLogos,
    deviceLayoutMode,
    setDeviceLayoutMode,
    playerControlsTimeoutMs,
    setPlayerControlsTimeoutMs,
    playerAspectMode,
    setPlayerAspectMode,
    preferTvgIdOnly,
    powerProfile,
    setPowerProfile,
    logosOffWhileSurfing,
    setLogosOffWhileSurfing,
    instantGuide,
    setInstantGuide,
    epgGuideFilter,
    guideWindowHours,
    clock24h,
    setClock24h,
    startScreen,
    setStartScreen,
    sleepTimerMinutes,
    setSleepTimerMinutes,
  } = useStore();
  const remoteShortcuts = useRemoteShortcutPreferences();
  const [playbackBufferProfile, setPlaybackBufferProfile] = usePlaybackBufferProfile();
  const [userAgentChoice, setUserAgentChoice] = useUserAgentPreference();
  const channelCustomize = useChannelCustomize();
  const guideUi = useGuideUiPreferences();
  const parental = useParentalPin();
  const subtitles = useSubtitlePreferences();
  const audioPreferences = useAudioTrackPreferences();
  const latestAudio = getLastAudioDiagnostics();
  const [section, setSection] = useState<Section | null>(null);
  const routeParams = useLocalSearchParams<{ section?: string }>();
  // Back from a native VOD Settings section returns to this page's VOD section.
  useEffect(() => { if (routeParams.section === "vod") setSection("vod"); else if (routeParams.section === "account") setSection("account"); }, [routeParams.section]);
  const [busy, setBusy] = useState(false);
  const multiviewPrefs = useMultiviewPreferences();
  const [advancedPlayer, setAdvancedPlayer] = useState(false);
  const [backupPassword, setBackupPassword] = useState("");
  const [settingsOnly, setSettingsOnly] = useState(true);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const [clearFavoritesArmed, setClearFavoritesArmed] = useState(false);
  const [codecCapabilities, setCodecCapabilities] = useState<DeviceCodecCapabilities | null>(null);
  const [pinDraft, setPinDraft] = useState("");
  // Changing or clearing an existing PIN needs the current one.
  const [currentPinDraft, setCurrentPinDraft] = useState("");
  const [focusedCustomizeId, setFocusedCustomizeId] = useState<string | null>(null);
  const [channelEditPage, setChannelEditPage] = useState(0);
  const clearFavoritesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [referral, setReferral] = useState<ReferralSummary | null>(null);
  // Mr. Charm (Telegram) link: status, and a one-time link shown as a QR code on TV.
  const [tgLink, setTgLink] = useState<TelegramLink | null>(null);
  const [tgStatus, setTgStatus] = useState<string | null>(null);
  useEffect(() => {
    if (section !== "account") return;
    void telegramLink(false).then((r) => { if (r.data) setTgLink(r.data); });
  }, [section, telegramLink]);
  const linkMrCharm = useCallback(async () => {
    setTgStatus(null);
    const r = await telegramLink(true);
    if (!r.data?.url) { setTgStatus(r.error || "Mr. Charm is not available right now."); return; }
    setTgLink(r.data);
    if (phoneUi) void Linking.openURL(r.data.url).catch(() => setTgStatus("Could not open Telegram."));
  }, [phoneUi, telegramLink]);
  const [referralBusy, setReferralBusy] = useState(false);
  const [referralStatus, setReferralStatus] = useState<string | null>(null);
  const [cancelArmed, setCancelArmed] = useState(false);
  const [cancelPassword, setCancelPassword] = useState("");
  const [cancelPhrase, setCancelPhrase] = useState("");
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelStatus, setCancelStatus] = useState<string | null>(null);
  const tileEntryFocus = useTvRouteEntryFocus(!section, "settings-tiles");
  const detailEntryFocus = useTvRouteEntryFocus(!!section, section || "settings-none");

  useEffect(() => {
    if (section !== "health" && section !== "about") return;
    void getDeviceCodecCapabilities().then(setCodecCapabilities);
  }, [section]);

  useEffect(() => {
    if (section !== "invites") return;
    let cancelled = false;
    setReferralBusy(true);
    setReferralStatus(null);
    void loadReferrals().then((result) => {
      if (cancelled) return;
      setReferral(result.data);
      setReferralStatus(result.error);
      setReferralBusy(false);
    });
    return () => { cancelled = true; };
  }, [loadReferrals, section]);

  const generateInvite = useCallback(async (kind?: "free" | "bought") => {
    if (referralBusy) return;
    setReferralBusy(true);
    setReferralStatus(null);
    try {
      const result = await createReferral(kind);
      if (result.data) {
        setReferral(result.data);
        const newest = result.data.invitations.find((item) => item.status === "unused");
        setReferralStatus(newest ? `Invitation ${newest.invite_code} is ready. It expires in 3 days if unused.` : "Invitation created.");
      } else {
        setReferralStatus(result.error || "Unable to create an invitation.");
      }
    } finally {
      setReferralBusy(false);
    }
  }, [createReferral, referralBusy]);

  const removeInviteHistory = useCallback(async (invitationId: string) => {
    if (referralBusy) return;
    setReferralBusy(true);
    setReferralStatus(null);
    const result = await deleteReferral(invitationId);
    setReferral(result.data);
    setReferralStatus(result.error || "Inactive invitation removed from your list.");
    setReferralBusy(false);
  }, [deleteReferral, referralBusy]);

  const permanentlyCancel = useCallback(async () => {
    if (!cancelPassword || cancelBusy) {
      setCancelStatus("Enter your current password to permanently cancel this account.");
      return;
    }
    if (cancelPhrase.trim().toLowerCase() !== "please cancel me") {
      setCancelStatus('Type "please cancel me" exactly to confirm permanent deletion.');
      return;
    }
    setCancelBusy(true);
    setCancelStatus(null);
    const error = await cancelAccount(cancelPassword);
    if (error) {
      setCancelStatus(error);
      setCancelBusy(false);
      return;
    }
    setCancelPassword("");
  }, [cancelAccount, cancelBusy, cancelPassword, cancelPhrase]);

  useEffect(() => {
    if (!section) return;
    setClearFavoritesArmed(false);
  }, [section]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener("CharmShowAllSettings", () => {
      setBackupStatus(null);
      setClearFavoritesArmed(false);
      setSection(null);
    });
    return () => sub.remove();
  }, []);

  useEffect(
    () => () => {
      if (clearFavoritesTimer.current) clearTimeout(clearFavoritesTimer.current);
    },
    [],
  );

  useTvBackHandler(
    useCallback(() => {
      if (section) {
        setBackupStatus(null);
        setClearFavoritesArmed(false);
        setSection(null);
        return true;
      }
      return false;
    }, [section]),
  );

  const appVersion = Constants.expoConfig?.version || "2.0.0-purple";
  const appPolicy=useAppPolicy();
  const versionCode = (Constants.expoConfig as any)?.android?.versionCode;
  const selected = useMemo(() => TILES.find((item) => item.id === section), [section]);

  const channelEditPageCount = Math.max(1, Math.ceil(channels.length / 100));
  const channelEditIds = useMemo(
    () => section === "channels" ? channels.map((channel) => channel.id) : [],
    [channels, section],
  );
  const customizeChannels = useMemo(() => channels.slice(channelEditPage * 100, channelEditPage * 100 + 100), [channelEditPage, channels]);
  const hiddenSet = useMemo(() => new Set(channelCustomize.hiddenIds), [channelCustomize.hiddenIds]);

  useEffect(() => {
    if (section !== "channels") return;
    setChannelEditPage((current) => Math.max(0, Math.min(channelEditPageCount - 1, current)));
    setFocusedCustomizeId(null);
  }, [channelEditPageCount, channels, section]);
  const failedChannelRows = useMemo(() => {
    if (section !== "health") return [] as { id: string; name: string }[];
    return listFailedChannelIds()
      .slice(0, 8)
      .map((id) => {
        const channel = channels.find((item) => item.id === id);
        return { id, name: channel?.name || id };
      });
  }, [channels, section]);
  const lockableGroups = useMemo(() => {
    const groups = ["Movies", "Kids"];
    const seen = new Set(groups);
    for (const channel of channels) {
      const name = String(channel.group || "").trim();
      if (!name || seen.has(name) || !ADULT_GROUP_RE.test(name)) continue;
      seen.add(name);
      groups.push(name);
      if (groups.length >= 10) break;
    }
    return groups;
  }, [channels]);

  const choose = useCallback((id: Section) => {
    void Haptics.selectionAsync().catch(() => undefined);
    setBackupStatus(null);
    setClearFavoritesArmed(false);
    if (id === "playlists") { router.push("/playlists" as any); return; }
    if (id === "profiles") { router.push("/profiles" as any); return; }
    if (id === "epg") {
      router.push("/epg-sources" as any);
      return;
    }
    setSection(id);
  }, [router]);

  const exportDiagnostics = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const snap = await sourceDiagnostics();
      const playbackHistory = await getNativePlaybackHealth();
      const body = formatDiagnosticsExport({
        diagnostics: snap,
        appVersion,
        preferTvgIdOnly,
        powerProfile,
        guideFilter: epgGuideFilter,
        extras: {
          guideWindowHours,
          clock24h,
          startScreen,
          sleepTimerMinutes,
          logosOffWhileSurfing,
          favorites: favorites.length,
          ...audioDiagnosticsExtras(),
          playbackHistory,
        },
      });
      const root = FileSystem.documentDirectory || "";
      if (!root || Platform.OS === "web") {
        setBackupStatus("Diagnostics ready (copy unavailable on this platform).");
        return;
      }
      const path = `${root}charming-medialab-diagnostics-${Date.now()}.txt`;
      await FileSystem.writeAsStringAsync(path, body);
      setBackupStatus(`Diagnostics saved to ${path.split("/").pop()}`);
    } catch (error) {
      setBackupStatus(error instanceof Error ? error.message : "Diagnostics export failed.");
    } finally {
      setBusy(false);
    }
  }, [
    appVersion,
    busy,
    clock24h,
    epgGuideFilter,
    favorites.length,
    guideWindowHours,
    logosOffWhileSurfing,
    powerProfile,
    preferTvgIdOnly,
    sleepTimerMinutes,
    startScreen,
  ]);

  const clearFavoritesDangerous = useCallback(async () => {
    if (busy) return;
    if (!clearFavoritesArmed) {
      setClearFavoritesArmed(true);
      setBackupStatus("Press again to confirm clear favorites.");
      if (clearFavoritesTimer.current) clearTimeout(clearFavoritesTimer.current);
      clearFavoritesTimer.current = setTimeout(() => setClearFavoritesArmed(false), 7000);
      return;
    }
    if (clearFavoritesTimer.current) {
      clearTimeout(clearFavoritesTimer.current);
      clearFavoritesTimer.current = null;
    }
    setBusy(true);
    setBackupStatus("Clearing all favorites…");
    try {
      replaceFavorites([]);
      setClearFavoritesArmed(false);
      setBackupStatus("Favorites cleared. This does not clear the guide cache.");
    } finally {
      setBusy(false);
    }
  }, [busy, clearFavoritesArmed, replaceFavorites]);

  const backupFavorites = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setBackupStatus("Saving favorites backup…");
    try {
      const raw = serializeFavoritesBackup(favorites, channels);
      const { fileName, portable } = await writeFavoritesBackup(raw);
      setBackupStatus(
        portable
          ? `Exported ${favorites.length} favorite${favorites.length === 1 ? "" : "s"} to ${fileName} in your chosen folder (and kept a local copy). Stream URLs are not stored.`
          : `Saved ${favorites.length} favorite${favorites.length === 1 ? "" : "s"} to ${fileName} in app storage. Choose a shared folder next time to make the backup portable. Stream URLs are not stored.`,
      );
    } catch (error) {
      setBackupStatus(error instanceof Error ? error.message : "Favorites backup failed.");
    } finally {
      setBusy(false);
    }
  }, [busy, channels, favorites]);

  const restoreFavorites = useCallback(async () => {
    if (busy) return;
    if (!channels.length) {
      setBackupStatus("Channels must be loaded before restoring favorites.");
      return;
    }
    setBusy(true);
    setBackupStatus("Looking for the newest Charming MediaLab favorites backup…");
    try {
      const { fileName, raw } = await readLatestFavoritesBackup();
      const restored = resolveFavoritesBackup(raw, channels);
      replaceFavorites(restored);

      const unavailableCount = restored.unavailable.length;
      const unavailableNames = restored.unavailable
        .map((item) => item.name || item.tvgId || item.id)
        .filter(Boolean)
        .slice(0, 3);
      const skippedSummary = unavailableCount
        ? ` ${unavailableCount} unavailable favorite${unavailableCount === 1 ? " was" : "s were"} skipped${unavailableNames.length ? ` (${unavailableNames.join(", ")}${unavailableCount > unavailableNames.length ? ", …" : ""})` : ""}.`
        : " All favorites matched current playable channels.";

      setBackupStatus(
        `Restored ${restored.length} favorite${restored.length === 1 ? "" : "s"} from ${fileName}.${skippedSummary}`,
      );
    } catch (error) {
      setBackupStatus(error instanceof Error ? error.message : "Favorites restore failed.");
    } finally {
      setBusy(false);
    }
  }, [busy, channels, replaceFavorites]);

  const backupEverything = useCallback(async () => {
    if (busy) return;
    setBusy(true); setBackupStatus("Creating a complete Charming MediaLab backup…");
    try {
      const result = await writeFullBackup(backupPassword, settingsOnly);
      setBackupPassword("");
      setBackupStatus(`${result.portable ? "Exported" : "Saved"} ${result.fileName}. ${settingsOnly ? "Includes basic Live TV settings and favorite channel IDs; no provider credentials." : "Encrypted Live TV backup. Save your password separately; it cannot be recovered."}`);
    } catch (error) { setBackupStatus(error instanceof Error ? error.message : "Full backup failed."); }
    finally { setBusy(false); }
  }, [busy, backupPassword, settingsOnly]);

  const restoreEverything = useCallback(async () => {
    if (busy) return;
    setBusy(true); setBackupStatus("Validating and restoring the newest complete backup…");
    try {
      const name = await restoreFullBackup(backupPassword);
      setBackupPassword("");
      setBackupStatus(`Restored ${name} with integrity checks and rollback protection. Restart Charming MediaLab once so every restored setting is reloaded.`);
    } catch (error) { setBackupStatus(error instanceof Error ? error.message : "Full restore failed; previous settings were kept."); }
    finally { setBusy(false); }
  }, [busy, backupPassword]);

  return (
    <PurpleTvShell active="/settings">
      <View style={styles.page}><GlassBackdrop />
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <PurpleDrawerButton testID="settings-open-drawer" />
            {section ? (
              <Pressable
                ref={detailEntryFocus.targetRef as any}
                hasTVPreferredFocus={detailEntryFocus.preferredFocus}
                nextFocusLeft={iconRailEntryTag}
                onFocus={detailEntryFocus.onFocus}
                onBlur={detailEntryFocus.onBlur}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => undefined);
                  setBackupStatus(null);
                  setClearFavoritesArmed(false);
                  setSection(null);
                }}
                style={({ focused }: any) => [styles.backButton, focused && styles.focused]}
                testID="settings-all-settings"
              >
                <Ionicons name="arrow-back" size={14} color="#fff" />
                <Text style={styles.backText}>All Settings</Text>
              </Pressable>
            ) : null}
            <View>
              <Text style={styles.kicker}>SYSTEM</Text>
              <Text style={styles.title}>{selected ? selected.label : "Settings"}</Text>
            </View>
          </View>
        </View>

        {!section ? (
          <FocusGuide style={styles.tileGridWrap}>
            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.tileGrid}
            >
              {TILES.map((tile, index) => (
                <Pressable
                  key={tile.id}
                  ref={index === 0 ? tileEntryFocus.targetRef as any : undefined}
                  hasTVPreferredFocus={tileEntryFocus.preferredFocus && index === 0}
                  nextFocusLeft={index % 4 === 0 ? iconRailEntryTag : undefined}
                  onFocus={index === 0 ? tileEntryFocus.onFocus : undefined}
                  onBlur={index === 0 ? tileEntryFocus.onBlur : undefined}
                  onPress={() => choose(tile.id)}
                  style={({ focused }: any) => [styles.tile, phoneUi && styles.tilePhone, focused && styles.focused, focused && { transform: [{ scale: 1.055 }], elevation: 0 }]}
                  testID={`settings-tile-${tile.id}`}
                >
                  <Image source={TILE_ART[tile.id]} style={styles.tileArt} resizeMode="contain" />
                  <Text style={styles.tileText}>{tile.label}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </FocusGuide>
        ) : (
          <FocusGuide style={styles.detailsWrap}>
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.details}>
            {selected ? (
              <View style={styles.hero}>
                <Image source={TILE_ART[selected.id]} style={styles.heroArt} resizeMode="contain" />
                <View style={styles.heroCopy}>
                  <Text style={styles.heroTitle}>{selected.label}</Text>
                  <Text style={styles.heroAbout}>{TILE_ABOUT[selected.id]}</Text>
                </View>
              </View>
            ) : null}

            {section === "vod" ? (
              <View style={styles.vodGrid}>
                {VOD_SECTIONS.map((item, index) => (
                  <Pressable
                    key={item.key}
                    nextFocusLeft={index % 4 === 0 ? iconRailEntryTag : undefined}
                    onPress={() => router.push(`/vod?section=settings&pane=${item.key}` as any)}
                    style={({ focused }: any) => [styles.tile, phoneUi && styles.tilePhone, styles.vodTile, focused && styles.focused, focused && { transform: [{ scale: 1.055 }], elevation: 0 }]}
                    testID={`settings-vod-${item.key}`}
                  >
                    <Image source={item.art} style={styles.tileArt} resizeMode="contain" fadeDuration={0} />
                    <Text style={styles.tileText}>{item.label}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {section === "general" ? (
              <SettingsCard title="Guide & channels" icon="list-outline">
                <ChoiceRow<GuideLayout>
                  label="Guide layout"
                  value={guideLayout}
                  options={[{ label: "Timeline", value: "cinematic" }, { label: "Mobile", value: "compact" }]}
                  onChange={setGuideLayout}
                />
                {guideLayout === "cinematic" ? (
                  <ChoiceRow<GuideDensity>
                    label="Guide density"
                    value={guideDensity}
                    options={[{ label: "Comfortable", value: "large" }, { label: "Normal", value: "normal" }, { label: "Compact", value: "compact" }, { label: "Extra compact", value: "extra_compact" }]}
                    onChange={setGuideDensity}
                  />
                ) : (
                  <Text style={styles.help}>Guide density applies to Timeline layout. Mobile uses block cards sized for phones and touch.</Text>
                )}
                <ChoiceRow<SafePreviewMode>
                  label="Live preview"
                  value={safePreviewMode}
                  options={[
                    { label: "Normal", value: "on" },
                    { label: "Delayed", value: "delayed" },
                    { label: "Off while surfing", value: "surf" },
                    { label: "Off", value: "off" },
                  ]}
                  onChange={setSafePreviewMode}
                />
                <Text style={styles.help}>
                  Off while surfing soft-clears preview during D-pad surfing and arms after settle. Preview never shares a decoder with fullscreen.
                </Text>
                <ToggleRow label="Channel numbers" value={channelNumbers} onChange={setChannelNumbers} />
                <ToggleRow label="Channel logos" value={channelLogos} onChange={setChannelLogos} />
                <ToggleRow label="Logos off while surfing" value={logosOffWhileSurfing} onChange={setLogosOffWhileSurfing} />
                <ToggleRow label="Instant Guide / reduce motion" value={instantGuide} onChange={setInstantGuide} />
                <Text style={styles.help}>Snaps Guide movement and avoids repeated transition work during fast remote navigation.</Text>
                <ChoiceRow<PowerProfile>
                  label="Power profile"
                  value={powerProfile}
                  options={POWER_PROFILE_OPTIONS}
                  onChange={setPowerProfile}
                />
                <Text style={styles.help}>
                  Compatibility lengthens preview arm and settle times for older devices. Max preview arms sooner on stronger devices.
                </Text>
                <ToggleRow label="24-hour clock" value={clock24h} onChange={setClock24h} />
                <ChoiceRow<StartScreen>
                  label="Start screen"
                  value={startScreen}
                  options={[
                    { label: "Home", value: "home" },
                    { label: "Guide", value: "guide" },
                    { label: "Last channel", value: "last_channel" },
                  ]}
                  onChange={setStartScreen}
                />
              </SettingsCard>
            ) : null}

            {section === "player" ? (
              <SettingsCard title="Playback" icon="play-circle-outline">
                <Text style={styles.settingLabel}>Live TV player</Text>
                <Text style={styles.help}>
                  Live TV and multiview use Media3/ExoPlayer. VOD also offers optional Nova playback in its settings. Device capabilities determine which formats play smoothly.
                </Text>
                <ChoiceRow<PlayerControlsTimeoutMs>
                  label="Controls timeout"
                  value={playerControlsTimeoutMs}
                  options={[{ label: "8 sec", value: 8000 }, { label: "15 sec", value: 15000 }, { label: "30 sec", value: 30000 }, { label: "60 sec", value: 60000 }]}
                  onChange={setPlayerControlsTimeoutMs}
                />
                <ChoiceRow<PlayerScaleMode>
                  label="Default aspect ratio"
                  value={playerAspectMode}
                  options={[
                    { label: "Fit (source)", value: "fit" },
                    { label: "Fill", value: "fill" },
                    { label: "Zoom", value: "zoom" },
                    { label: "Zoom width", value: "zoomWidth" },
                    { label: "Zoom height", value: "zoomHeight" },
                  ]}
                  onChange={setPlayerAspectMode}
                />
                <Text style={styles.help}>What every Live TV channel starts at. The player&apos;s own Aspect ratio button and Quick Actions also update this.</Text>
                <ChoiceRow<LongDownAction>
                  label="Remote · Long Down"
                  value={remoteShortcuts.longDown}
                  options={[
                    { label: "Open channel bar", value: "channels" },
                    { label: "Open TV Guide", value: "guide" },
                    { label: "No shortcut", value: "none" },
                  ]}
                  onChange={remoteShortcuts.setLongDown}
                />
                <Text style={styles.help}>Long OK/Select is reserved for contextual Quick Actions. Directional D-pad keys remain deterministic; Long Down is the only remappable D-pad hold.</Text>
                <Action label={advancedPlayer ? "Hide Advanced playback" : "Advanced playback"} icon="options-outline" onPress={() => setAdvancedPlayer(!advancedPlayer)} />
                {advancedPlayer && <><ChoiceRow<PlaybackBufferProfile>
                  label="Buffer size"
                  value={playbackBufferProfile}
                  options={[
                    { label: "Small", value: "low_latency" },
                    { label: "Medium", value: "balanced" },
                    { label: "Large", value: "stable" },
                  ]}
                  onChange={setPlaybackBufferProfile}
                />
                <Text style={styles.help}>Small starts sooner; Medium balances startup and jitter; Large targets a 48 MiB buffer, excluding decoder and other app memory.</Text></>}
                <ChoiceRow<SleepTimerMinutes>
                  label="Sleep timer"
                  value={sleepTimerMinutes}
                  options={[
                    { label: "Off", value: 0 },
                    { label: "15m", value: 15 },
                    { label: "30m", value: 30 },
                    { label: "60m", value: 60 },
                    { label: "90m", value: 90 },
                  ]}
                  onChange={setSleepTimerMinutes}
                />
                <View style={styles.divider} />
                <Text style={styles.settingLabel}>User agent</Text>
                <Text style={styles.help}>
                  The name this app gives your provider when it asks for playlists, guide data and streams. Streams that set their own User-Agent keep it.
                  A new choice applies to the next channel you open and the next refresh.
                </Text>
                <ChoiceRow<UserAgentPreset>
                  label="Identity"
                  value={userAgentChoice.preset}
                  options={[...USER_AGENT_PRESETS.map((preset) => ({ label: preset.label, value: preset.id as UserAgentPreset })), { label: "Custom", value: "custom" as UserAgentPreset }]}
                  onChange={(preset) => setUserAgentChoice({ ...userAgentChoice, preset })}
                />
                {userAgentChoice.preset === "custom" ? (
                  <View style={styles.pinInputRow}>
                    <Text style={styles.infoLabel}>Custom</Text>
                    <TextInput
                      value={userAgentChoice.custom}
                      onChangeText={(custom) => setUserAgentChoice({ preset: "custom", custom: cleanUserAgentInput(custom) })}
                      placeholder="MyPlayer/1.0 (Android)"
                      placeholderTextColor={tvColors.textMuted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      maxLength={MAX_USER_AGENT_LENGTH}
                      style={styles.pinInput}
                      testID="settings-user-agent"
                    />
                  </View>
                ) : null}
                <Text style={styles.help}>Sending: {resolveUserAgent(userAgentChoice)}</Text>
                <View style={styles.divider} />
                <Text style={styles.settingLabel}>Audio / CC</Text>
                <Text style={styles.help}>
                  Preferred audio language auto-selects a matching native Media3 track.
                  The last working track is remembered per channel (up to 128). Use Audio/CC in the fullscreen player to pick a track manually.
                </Text>
                <ChoiceRow<string>
                  label="Preferred audio language"
                  value={audioPreferences.defaultLanguage}
                  options={PREFERRED_AUDIO_LANGUAGE_OPTIONS}
                  onChange={audioPreferences.setDefaultLanguage}
                />
                <View style={styles.divider} />
                <Text style={styles.settingLabel}>Subtitles (CC)</Text>
                <Text style={styles.help}>Default language auto-selects when tracks appear. Size/background are stored for Settings (native burn-in styling is not available yet).</Text>
                <View style={styles.pinInputRow}>
                  <Text style={styles.infoLabel}>Default language</Text>
                  <TextInput
                    value={subtitles.defaultLanguage}
                    onChangeText={subtitles.setDefaultLanguage}
                    placeholder="eng"
                    placeholderTextColor={tvColors.textMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    maxLength={16}
                    style={styles.pinInput}
                    testID="settings-subtitle-lang"
                  />
                </View>
                <ChoiceRow<SubtitleSize>
                  label="Subtitle size"
                  value={subtitles.size}
                  options={[
                    { label: "Small", value: "small" },
                    { label: "Normal", value: "normal" },
                    { label: "Large", value: "large" },
                  ]}
                  onChange={subtitles.setSize}
                />
                <ChoiceRow<SubtitleBg>
                  label="Subtitle background"
                  value={subtitles.background}
                  options={[
                    { label: "None", value: "none" },
                    { label: "Dim", value: "dim" },
                    { label: "Solid", value: "solid" },
                  ]}
                  onChange={subtitles.setBackground}
                />
                <View style={styles.divider} />
                <Text style={styles.settingLabel}>Multiview</Text>
                <ToggleRow label="Automatically fit the number of screens" value={multiviewPrefs.automaticLayout} onChange={v => updateMultiviewPreferences({automaticLayout:v})} />
                <ToggleRow label="Audio follows remote focus" value={multiviewPrefs.audioFollowsFocus} onChange={v => updateMultiviewPreferences({audioFollowsFocus:v})} />
                <ToggleRow label="Hide channel labels after 5 seconds" value={multiviewPrefs.hideLabels} onChange={v => updateMultiviewPreferences({hideLabels:v})} />
                <ToggleRow label="Remember last channel arrangement" value={multiviewPrefs.remember} onChange={v => updateMultiviewPreferences({remember:v})} />
                <Text style={styles.help}>Up to four screens, subject to your provider and device limits. OK opens a screen menu. Back closes options or returns from an enlarged screen to the grid.</Text>
                <Text style={styles.settingLabel}>Guide preview</Text>
                <ToggleRow label="Mute preview by default" value={guideUi.mutePreview} onChange={guideUi.setMutePreview} />
                <ToggleRow label="Hide preview by default" value={guideUi.hidePreview} onChange={guideUi.setHidePreview} />
              </SettingsCard>
            ) : null}

            {section === "health" && <SettingsCard title="Help" icon="help-circle-outline">
              <Text style={styles.help}>Missing channels? Enable the source in Playlists, then choose All Playlists → All Channels in the guide. Check the Guide EPG filter is All.</Text>
              <Action label="Check playlists and downloads" icon="list-outline" onPress={() => router.push("/playlists" as any)} />
              <Action label="Check guide sources and filters" icon="calendar-outline" onPress={() => router.push("/epg-sources" as any)} />
              <Text style={styles.help}>Playback: try another channel or source. Multiview uses one provider connection per screen; close other screens if the device reports a decoder or memory limit.</Text>
              <Text style={styles.help}>Real-Debrid: open VOD Settings → Sources & Real-Debrid. Reconnect an expired login. For an expired playback link, select the source again; an unavailable file may require another source.</Text>
              <Action label="Open Video OnDemand" icon="film-outline" onPress={() => router.push("/vod" as any)} />
              <Action label="Account and session details" icon="person-outline" onPress={() => setSection("account")} />
              <Text style={styles.help}>Share the private report below only when you choose. It covers Live TV measurements, not a complete VOD report. Never send provider passwords or Real-Debrid tokens.</Text>
            </SettingsCard>}
            {section === "health" ? (
              <SettingsCard title="Health" icon="pulse-outline">
                <InfoRow
                  label="Native codecs"
                  value={codecCapabilities
                    ? [codecCapabilities.h264 && "H.264", codecCapabilities.hevc && "HEVC", codecCapabilities.vp9 && "VP9", codecCapabilities.av1 && "AV1", codecCapabilities.aac && "AAC", codecCapabilities.ac3 && "AC-3", codecCapabilities.eac3 && "E-AC-3"].filter(Boolean).join(", ")
                    : "Unavailable"}
                />
                <InfoRow
                  label="FFmpeg audio extension"
                  value={codecCapabilities ? (codecCapabilities.ffmpegAudio ? "Available (AC-3 soft decode)" : "Missing — rebuild APK") : "Unavailable"}
                />
                <InfoRow
                  label="Advertised video max"
                  value={codecCapabilities?.maxWidth ? `${codecCapabilities.maxWidth} × ${codecCapabilities.maxHeight}` : "Unavailable"}
                />
                <InfoRow label="Failed streams" value={String(failedStreamCount())} />
                <InfoRow
                  label="Last audio engine"
                  value={latestAudio?.engine ? String(latestAudio.engine).toUpperCase() : "—"}
                />
                <InfoRow
                  label="Last audio mime"
                  value={latestAudio?.mimeType || "—"}
                />
                <InfoRow
                  label="Last audio decoder"
                  value={latestAudio?.decoder || "—"}
                />
                <InfoRow
                  label="Audio tracks seen"
                  value={latestAudio?.trackCount != null ? String(latestAudio.trackCount) : "—"}
                />
                <Action label="Report cache storage" icon="server-outline" onPress={() => void (async () => {
                  const report = await getCacheStorageReport();
                  if (!report) return setBackupStatus("Cache storage report is unavailable.");
                  const mib = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MiB`;
                  setBackupStatus(`Cache ${mib(report.cacheDiskBytes)} · Logos ${mib(report.logoDiskBytes)} · Databases ${mib(report.databaseBytes)}`);
                })()} />
                <Action label="Prune old disk cache" icon="trash-bin-outline" onPress={() => void (async () => {
                  const report = await pruneDiskCaches(14);
                  if (!report) return setBackupStatus("Disk cache pruning is unavailable.");
                  setBackupStatus(`Removed ${report.removedFiles} old cache files (${(report.removedBytes / 1048576).toFixed(1)} MiB).`);
                })()} />
                <Action label={busy ? "Working…" : "Export diagnostics"} icon="document-text-outline" onPress={exportDiagnostics} disabled={busy} />
                <Action label="Share private support report" icon="share-outline" onPress={()=>{
                  Alert.alert('Optional support report','Includes the app version and recent numeric live-player measurements and error codes. Excludes account details, passwords, tokens, channel names and stream URLs. You choose who receives it.',[
                    {text:'Cancel',style:'cancel'},
                    {text:'Preview report',onPress:()=>{void (async()=>{
                      const body=supportReport(appVersion,Number(versionCode||0),await getNativePlaybackHealth());
                      Alert.alert('Support report preview',body,[{text:'Close',style:'cancel'},{text:'Share',onPress:()=>{void Share.share({message:body,title:'Charming MediaLab support report'}).catch(()=>setBackupStatus('Sharing is unavailable on this device.'));}}]);
                    })().catch(()=>setBackupStatus('Support report could not be prepared.'));}}
                  ]);
                }} />
                <Text style={styles.help}>Includes recent playback, decoder, buffer and guide-import activity. Kept locally in a short rolling history; no source addresses or login credentials.</Text>
                {backupStatus && section === "health" ? <Text style={styles.status}>{backupStatus}</Text> : null}
                {failedChannelRows.length ? (
                  <View style={styles.matchBlock}>
                    <Text style={styles.settingLabel}>Recent failed channels</Text>
                    {failedChannelRows.map((row) => (
                      <InfoRow key={row.id} label={row.name} value={row.id.slice(0, 18)} />
                    ))}
                  </View>
                ) : (
                  <Text style={styles.help}>No recent stream failures recorded this session.</Text>
                )}
              </SettingsCard>
            ) : null}

            {section === "channels" ? (
              <SettingsCard title="Channels" icon="list-circle-outline">
                <Text style={styles.help}>
                  All channels are available in 100-row pages so very large playlists stay memory-safe. Focus a channel, then Hide, Move, or set a custom number.
                </Text>
                <Action label="Manage custom channel groups" icon="albums-outline" onPress={() => router.push("/group-settings" as any)} />
                <View style={styles.backupActions}>
                  <Action label="Previous 100" icon="chevron-up-outline" disabled={channelEditPage <= 0} onPress={() => { setFocusedCustomizeId(null); setChannelEditPage((value) => Math.max(0, value - 1)); }} />
                  <InfoRow label="Channel page" value={`${channelEditPage + 1} / ${channelEditPageCount}`} />
                  <Action label="Next 100" icon="chevron-down-outline" disabled={channelEditPage + 1 >= channelEditPageCount} onPress={() => { setFocusedCustomizeId(null); setChannelEditPage((value) => Math.min(channelEditPageCount - 1, value + 1)); }} />
                </View>
                <Action
                  label="Clear custom order"
                  icon="refresh-outline"
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => undefined);
                    channelCustomize.clearCustomOrder();
                    setBackupStatus("Custom channel order cleared.");
                  }}
                />
                {backupStatus && section === "channels" ? <Text style={styles.status}>{backupStatus}</Text> : null}
                {customizeChannels.map((channel, index) => {
                  const hidden = hiddenSet.has(channel.id);
                  const focused = focusedCustomizeId === channel.id;
                  const customNumber = channelCustomize.customNumbers[channel.id];
                  const displayNumber = customNumber || channelEditPage * 100 + index + 1;
                  return (
                    <View key={channel.id} style={styles.channelEditBlock}>
                      <Pressable
                        onFocus={() => setFocusedCustomizeId(channel.id)}
                        onPress={() => setFocusedCustomizeId(channel.id)}
                        style={({ focused: rowFocused }: any) => [
                          styles.settingRow,
                          (focused || rowFocused) && styles.focused,
                        ]}
                      >
                        <Text numberOfLines={1} style={styles.settingLabel}>
                          {displayNumber}. {channel.name}
                        </Text>
                        <Text style={styles.infoValue}>{hidden ? "Hidden" : "Visible"}</Text>
                      </Pressable>
                      {focused ? (
                        <>
                          <View style={styles.channelEditActions}>
                            <Pressable
                              onPress={() => channelCustomize.toggleHidden(channel.id)}
                              style={({ focused: btnFocused }: any) => [styles.miniAction, btnFocused && styles.focused]}
                            >
                              <Text style={styles.miniActionText}>{hidden ? "Show" : "Hide"}</Text>
                            </Pressable>
                            <Pressable
                              onPress={() => channelCustomize.moveInCustomOrder(channel.id, -1, channelEditIds)}
                              style={({ focused: btnFocused }: any) => [styles.miniAction, btnFocused && styles.focused]}
                            >
                              <Text style={styles.miniActionText}>Up</Text>
                            </Pressable>
                            <Pressable
                              onPress={() => channelCustomize.moveInCustomOrder(channel.id, 1, channelEditIds)}
                              style={({ focused: btnFocused }: any) => [styles.miniAction, btnFocused && styles.focused]}
                            >
                              <Text style={styles.miniActionText}>Down</Text>
                            </Pressable>
                          </View>
                          <View style={styles.channelEditActions}>
                            <Pressable
                              onPress={() =>
                                channelCustomize.setCustomNumber(
                                  channel.id,
                                  Math.max(1, (customNumber || displayNumber) - 1),
                                )
                              }
                              style={({ focused: btnFocused }: any) => [styles.miniAction, btnFocused && styles.focused]}
                              testID="settings-channel-number-dec"
                            >
                              <Text style={styles.miniActionText}>Num −</Text>
                            </Pressable>
                            <Text style={styles.infoValue}>#{displayNumber}</Text>
                            <Pressable
                              onPress={() =>
                                channelCustomize.setCustomNumber(
                                  channel.id,
                                  Math.min(99999, (customNumber || displayNumber) + 1),
                                )
                              }
                              style={({ focused: btnFocused }: any) => [styles.miniAction, btnFocused && styles.focused]}
                              testID="settings-channel-number-inc"
                            >
                              <Text style={styles.miniActionText}>Num +</Text>
                            </Pressable>
                            <Pressable
                              onPress={() => channelCustomize.setCustomNumber(channel.id, null)}
                              style={({ focused: btnFocused }: any) => [styles.miniAction, btnFocused && styles.focused]}
                            >
                              <Text style={styles.miniActionText}>Clear #</Text>
                            </Pressable>
                          </View>
                        </>
                      ) : null}
                    </View>
                  );
                })}
              </SettingsCard>
            ) : null}

            {section === "parental" ? (
              <SettingsCard title="Parental" icon="lock-closed-outline">
                <Text style={styles.help}>
                  PIN unlocks locked groups for this app session. Lock session again to re-require the PIN.
                </Text>
                <InfoRow label="PIN" value={parental.hasPin ? "Set" : "Not set"} />
                {parental.hasPin ? (
                  <View style={styles.pinInputRow}>
                    <TextInput
                      value={currentPinDraft}
                      onChangeText={(value) => setCurrentPinDraft(value.replace(/\D/g, "").slice(0, 8))}
                      placeholder="Current PIN"
                      placeholderTextColor={tvColors.textMuted}
                      keyboardType="number-pad"
                      secureTextEntry
                      maxLength={8}
                      style={styles.pinInput}
                      testID="settings-parental-current-pin"
                    />
                  </View>
                ) : null}
                <View style={styles.pinInputRow}>
                  <TextInput
                    value={pinDraft}
                    onChangeText={(value) => setPinDraft(value.replace(/\D/g, "").slice(0, 4))}
                    placeholder="New 4-digit PIN"
                    placeholderTextColor={tvColors.textMuted}
                    keyboardType="number-pad"
                    secureTextEntry
                    maxLength={4}
                    style={styles.pinInput}
                    testID="settings-parental-pin"
                  />
                </View>
                <View style={styles.backupActions}>
                  <Action
                    label="Set PIN"
                    icon="key-outline"
                    onPress={() => {
                      if (parental.hasPin && !parental.verifyPin(currentPinDraft)) {
                        setBackupStatus("Type the current PIN first to change it.");
                        return;
                      }
                      if (!/^\d{4}$/.test(pinDraft)) {
                        setBackupStatus("The PIN must be exactly 4 numbers.");
                        return;
                      }
                      const draft = pinDraft;
                      setPinDraft("");
                      setCurrentPinDraft("");
                      void createParentalPin(draft).then((code) => setBackupStatus(code
                        ? `Parental PIN saved. Recovery code: ${code}. Write it down: it resets a forgotten PIN (“Forgot PIN?” on any PIN screen).`
                        : code === false ? "The PIN must be exactly 4 numbers." : "Parental PIN saved."));
                    }}
                  />
                  <Action
                    label="Clear PIN"
                    icon="trash-outline"
                    onPress={() => {
                      if (!parental.hasPin) return;
                      if (!parental.verifyPin(currentPinDraft)) {
                        setBackupStatus("Type the current PIN first to clear it.");
                        return;
                      }
                      const needing = profilesNeedingPin();
                      if (needing.length) {
                        setBackupStatus(`The PIN is needed by ${needing.map((profile) => profile.name).join(", ")} (Kids or locked Settings). Change or delete those profiles first.`);
                        return;
                      }
                      void removeParentalPin();
                      setPinDraft("");
                      setCurrentPinDraft("");
                      setBackupStatus("Parental PIN cleared.");
                    }}
                  />
                  <Action
                    label="Lock session now"
                    icon="lock-closed-outline"
                    onPress={() => {
                      parental.lockSession();
                      setBackupStatus("Session locked. Locked groups require PIN again.");
                    }}
                  />
                </View>
                {backupStatus && section === "parental" ? <Text style={styles.status}>{backupStatus}</Text> : null}
                <Text style={[styles.settingLabel, { marginTop: 6 }]}>Locked groups</Text>
                {lockableGroups.map((group) => {
                  const locked = parental.lockedGroups.includes(group);
                  return (
                    <ToggleRow
                      key={group}
                      label={group}
                      value={locked}
                      onChange={(next) => {
                        const set = new Set(parental.lockedGroups);
                        if (next) set.add(group);
                        else set.delete(group);
                        parental.setLockedGroups(Array.from(set));
                      }}
                    />
                  );
                })}
              </SettingsCard>
            ) : null}

            {section === "remote" ? (
              <SettingsCard title="Remote Control" icon="game-controller-outline">
                <ChoiceRow<PlayerRemoteAction> label="Channel Up button" value={remoteShortcuts.channelUp} options={PLAYER_REMOTE_ACTIONS} onChange={remoteShortcuts.setChannelUp} />
                <ChoiceRow<PlayerRemoteAction> label="Channel Down button" value={remoteShortcuts.channelDown} options={PLAYER_REMOTE_ACTIONS} onChange={remoteShortcuts.setChannelDown} />
                <ChoiceRow<PlayerRemoteAction> label="Play/Pause media button" value={remoteShortcuts.mediaPlayPause} options={PLAYER_REMOTE_ACTIONS} onChange={remoteShortcuts.setMediaPlayPause} />
                <ChoiceRow<LongDownAction>
                  label="Long Down"
                  value={remoteShortcuts.longDown}
                  options={[{ label: "Open channel bar", value: "channels" }, { label: "Open TV Guide", value: "guide" }, { label: "No shortcut", value: "none" }]}
                  onChange={remoteShortcuts.setLongDown}
                />
                <Text style={styles.help}>Long OK/Select always opens contextual Quick Actions. Other hardware mappings apply only while fullscreen playback owns the remote.</Text>
                <Action label="Restore remote defaults" icon="refresh-outline" onPress={remoteShortcuts.reset} />
                <View style={styles.divider} />
                <ToggleRow label="Pointer mode" value={pointerMode} onChange={setPointerMode} />
                <Text style={styles.help}>D-pad remains the primary TV navigation method. Pointer mode is a fallback for devices with unreliable native focus.</Text>
              </SettingsCard>
            ) : null}

            {section === "appearance" ? (
              <SettingsCard title="Appearance" icon="color-palette-outline">
                <IconRailSettings />
                <ChoiceRow<DeviceLayoutMode>
                  label="Device layout"
                  value={deviceLayoutMode}
                  options={[{ label: "Auto", value: "auto" }, { label: "TV", value: "tv" }, { label: "Mobile", value: "mobile" }]}
                  onChange={setDeviceLayoutMode}
                />
                <Text style={styles.help}>Auto picks touch on phones and tablets and the remote layout on TVs and boxes. Mobile makes everything work by touch; TV keeps remote navigation. Restart the app after changing this.</Text>
                <ChoiceRow<GuideDensity>
                  label="Guide density"
                  value={guideDensity}
                  options={[{ label: "Comfortable", value: "large" }, { label: "Normal", value: "normal" }, { label: "Compact", value: "compact" }, { label: "Extra compact", value: "extra_compact" }]}
                  onChange={setGuideDensity}
                />
                <ToggleRow
                  label="Instant Guide / reduce motion"
                  value={instantGuide}
                  onChange={setInstantGuide}
                />
                <Text style={styles.help}>
                  Snaps Guide panning and drawer motion so focus borders and metadata keep pace with rapid remote input. Enabled by default.
                </Text>
                <ToggleRow label="Mute guide preview" value={guideUi.mutePreview} onChange={guideUi.setMutePreview} />
                <ToggleRow label="Hide guide preview" value={guideUi.hidePreview} onChange={guideUi.setHidePreview} />
                <View style={styles.calibrationWrap}><TvCalibrationControls /></View>
              </SettingsCard>
            ) : null}

            {section === "backup" ? (
              <SettingsCard title="Backup & Restore" icon="cloud-download-outline">
                <Text style={styles.help}>Settings-only exports include basic Live TV preferences and favorite channel IDs. Encrypted Live TV backups also include playlists, provider credentials, guide assignments, channel customizations and other Live TV preferences. Neither option includes VOD history, VOD preferences, app sign-in, or Real-Debrid login. Keep the backup password separately; it cannot be recovered. Older unencrypted backups remain readable. Restore uses the newest local backup, or asks for a folder if none exists.</Text>
                <ToggleRow label="Settings and favorites only (no credentials)" value={settingsOnly} onChange={setSettingsOnly} />
                <TextInput accessibilityLabel="Backup password" secureTextEntry value={backupPassword} onChangeText={setBackupPassword} maxLength={256} autoCorrect={false} autoCapitalize="none" placeholder="Password for encrypted backup / restore (10+ characters)" placeholderTextColor={tvColors.textMuted} style={styles.pinInput} />
                <View style={styles.backupActions}>
                  <Action label={busy ? "Working…" : settingsOnly ? "Export settings and favorites" : "Create encrypted Live TV backup"} icon="archive-outline" onPress={backupEverything} disabled={busy} />
                  <Action label={busy ? "Working…" : "Restore backup"} icon="reload-outline" onPress={restoreEverything} disabled={busy} />
                </View>
                <View style={styles.divider} />
                <Text style={styles.help}>Favorites backups are portable JSON files. Back Up writes a local copy and offers a shared folder (Downloads / USB) via the system picker so you can move the file off this device. They contain channel identity only—never stream URLs. Restore matches the current playlist and uses the current build&apos;s stream, logo and EPG data.</Text>
                <View style={styles.backupActions}>
                  <Action label={busy ? "Working…" : "Back Up Favorites"} icon="save-outline" onPress={backupFavorites} disabled={busy} />
                  <Action label={busy ? "Working…" : "Restore Favorites"} icon="download-outline" onPress={restoreFavorites} disabled={busy} />
                </View>
                {backupStatus ? <Text style={styles.status}>{backupStatus}</Text> : null}
                <View style={styles.divider} />
                <Text style={styles.help}>
                  Clear favorites is destructive and separate from guide cache. Export a backup first if you may need them later.
                </Text>
                <Action
                  label={
                    busy
                      ? "Working…"
                      : clearFavoritesArmed
                        ? "Confirm clear all favorites"
                        : "Clear all favorites"
                  }
                  icon="warning-outline"
                  onPress={clearFavoritesDangerous}
                  disabled={busy || favorites.length === 0}
                />
              </SettingsCard>
            ) : null}

            {section === "account" ? (
              <SettingsCard title="Account" icon="person-outline">
                <InfoRow label="Username" value={accountUser?.username || "—"} />
                {accountUser?.email ? <InfoRow label="Email" value={accountUser.email} /> : null}
                <InfoRow label="Status" value={accountUser?.status || "Active"} />
                {entitlements.enabled ? (
                  // With paid plans the plan decides, not the account's own date.
                  <InfoRow label={entitlements.status === "trial" ? "Trial ends" : "Plan ends"} value={entitlements.paid_until ? `${formatAccountExpiry(entitlements.paid_until)} · ${formatTimeRemaining(entitlements.paid_until)}` : entitlements.status === "free" ? "Free plan (no end date)" : "No end date"} />
                ) : (
                  <>
                    <InfoRow label="Account expires" value={formatAccountExpiry(accountUser?.expires_at)} />
                    <InfoRow label="Account time remaining" value={formatTimeRemaining(accountUser?.expires_at)} />
                  </>
                )}
                <InfoRow label="Simultaneous sessions" value={accountUser?.max_sessions != null ? String(accountUser.max_sessions) : "Managed by account"} />
                <Text style={styles.help}>Session limits and expired or revoked access are enforced by the Charming MediaLab account service.</Text>
                {entitlements.enabled ? (
                  <>
                    <InfoRow label="Plan" value={entitlements.plan?.name || "Free"} />
                    {entitlements.via_invite ? <Text style={styles.help}>Your plan comes from a Family & Friend invite. It lasts while the person who invited you keeps their plan at the same tier or higher. Buy a plan of your own any time to keep watching no matter what.</Text> : null}
                    <Action label="Plans & Upgrade" icon="sparkles-outline" onPress={() => router.push("/upgrade" as any)} />
                  </>
                ) : null}
                <InfoRow label="Mr. Charm (Telegram)" value={tgLink?.linked ? `Linked${tgLink.telegram_username ? " · @" + tgLink.telegram_username : ""}` : "Not linked"} />
                <Text style={styles.help}>Link Mr. Charm to get plan reminders and payment updates in Telegram, and to pay, check your plan or make friend codes from your phone.</Text>
                <Action label={tgLink?.linked ? "Link a different Telegram" : "Link Mr. Charm"} icon="paper-plane-outline" onPress={() => void linkMrCharm()} />
                {tgLink?.url && !phoneUi ? (
                  <View style={{ flexDirection: "row", gap: 14, alignItems: "center", marginVertical: 6 }}>
                    <LocalQrCode value={tgLink.url} size={ph(112)} />
                    <Text style={[styles.help, { flex: 1 }]}>Scan with your phone and press Start in Telegram. This code works once, for 15 minutes.</Text>
                  </View>
                ) : null}
                {tgStatus ? <Text style={styles.status}>{tgStatus}</Text> : null}
                <Action label="Sign Out" icon="log-out-outline" onPress={() => void signOut()} />
                <View style={styles.divider} />
                <Text style={styles.dangerTitle}>Permanently cancel account</Text>
                <Text style={styles.help}>This immediately deletes your account, sessions, personal information, and server-side preferences. It cannot be undone. If this account used a friend&apos;s invitation, their available capacity is returned automatically.</Text>
                {!cancelArmed ? (
                  <Action label="Cancel Account" icon="trash-outline" onPress={() => setCancelArmed(true)} />
                ) : (
                  <View style={styles.cancelBlock}>
                    <View style={styles.cancelNotice}>
                      <Text style={styles.dangerTitle}>Are you absolutely sure?</Text>
                      <Text style={styles.help}>Your sign-in, account timer, sessions, and personal account data will be permanently erased. You will need a new invitation to return. Enter your password, then type &quot;please cancel me&quot; to unlock the final cancellation.</Text>
                    </View>
                    <TextInput
                      value={cancelPassword}
                      onChangeText={setCancelPassword}
                      editable={!cancelBusy}
                      secureTextEntry
                      placeholder="Enter current password"
                      placeholderTextColor="#777184"
                      style={styles.pinInput}
                      testID="cancel-account-password"
                    />
                    <TextInput
                      value={cancelPhrase}
                      onChangeText={setCancelPhrase}
                      editable={!cancelBusy}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder='Type "please cancel me"'
                      placeholderTextColor="#777184"
                      style={styles.pinInput}
                      testID="cancel-account-confirmation"
                    />
                    <View style={styles.backupActions}>
                      <Action label={cancelBusy ? "Deleting…" : "Cancel My Account Forever"} icon="warning-outline" onPress={() => void permanentlyCancel()} disabled={cancelBusy || !cancelPassword || cancelPhrase.trim().toLowerCase() !== "please cancel me"} />
                      <Action label="Keep Account" icon="close-outline" onPress={() => { setCancelArmed(false); setCancelPassword(""); setCancelPhrase(""); setCancelStatus(null); }} disabled={cancelBusy} />
                    </View>
                  </View>
                )}
                {cancelStatus ? <Text style={styles.errorStatus}>{cancelStatus}</Text> : null}
              </SettingsCard>
            ) : null}

            {section === "invites" ? (
              <SettingsCard title="Family & Friend Invites" icon="gift-outline">
                {referral?.mode === "plan" ? (
                  <>
                    <InfoRow label="Free invites ready" value={String(referral.available_free ?? referral.available)} />
                    <InfoRow label="Bought invites ready" value={String(referral.available_bought ?? 0)} />
                    <InfoRow label="Friends using an invite now" value={String(referral.active_accounts)} />
                    {referral.devices_shared ? <InfoRow label="Your devices used by free invites" value={String(referral.devices_shared)} /> : null}
                    {referral.reward_months ? <InfoRow label="A free invite gives a friend" value={`${referral.reward_months} months${referral.friend_plan ? ` of ${referral.friend_plan}` : ""}`} /> : null}
                    {referral.extra_invites?.per_cycle ? <InfoRow label="Extra invites you can buy this cycle" value={`${referral.extra_invites.remaining} of ${referral.extra_invites.per_cycle}`} /> : null}
                    {referral.renews_at ? <InfoRow label="Use your invites by" value={formatAccountDateTime(referral.renews_at)} /> : null}
                    <Text style={styles.help}>{"Netflix & Chill comes with 1 free invite every billing cycle (7 months for your friend) and We're Dating Now with 2 (12 months each), on the same plan as yours. Each friend on a free invite uses one of your devices. You can also buy extra invites (they use none of your devices). Invited friends keep their plan while you keep yours at the same tier or higher; if you don't renew or you move to a lower plan, they go to the free plan. A friend can buy a plan of their own any time. A code nobody uses within 7 days returns to you."}</Text>
                    {referral.generation_disabled_reason ? <Text style={styles.help}>{referral.generation_disabled_reason}</Text> : null}
                    {referral.available_bought ? (
                      <Action label={referralBusy ? "Working…" : "Use a bought invite"} icon="gift-outline" onPress={() => void generateInvite("bought")} disabled={referralBusy} />
                    ) : null}
                    {referral.extra_invites?.packages?.length ? (
                      <Action label="Buy an extra invite" icon="cart-outline" onPress={() => router.push("/pay" as any)} />
                    ) : null}
                  </>
                ) : (
                  <>
                <InfoRow label="Code opportunities available" value={referral ? `${referral.available} of ${referral.limit}` : referralBusy ? "Loading…" : "—"} />
                <InfoRow label="Active invited accounts" value={referral ? `${referral.active_accounts} of ${referral.active_limit}` : "—"} />
                <InfoRow label="Family positions available" value={referral ? `${referral.network_available} of ${referral.active_limit}` : "—"} />
                <InfoRow label="Used this 6-month period" value={referral ? String(referral.used) : "—"} />
                <InfoRow label="Active unused codes" value={referral ? String(referral.active) : "—"} />
                <InfoRow label="Renews" value={formatAccountDateTime(referral?.renews_at)} />
                <Text style={styles.help}>You can keep up to two code opportunities and six active invited accounts. Each generated code expires after three days if unused and returns automatically. When an invited account is canceled or expires, its family position and one code opportunity return, without ever stacking above two.</Text>
                  </>
                )}
                <Action
                  label={referralBusy ? "Working…" : referral?.mode === "plan" ? "Use a free invite" : "Generate Invite"}
                  icon="add-circle-outline"
                  onPress={() => void generateInvite(referral?.mode === "plan" ? "free" : undefined)}
                  disabled={referralBusy || !referral || (referral.mode === "plan" ? (referral.available_free ?? referral.available) < 1 : referral.available < 1)}
                />
                {referralStatus ? <Text style={styles.status}>{referralStatus}</Text> : null}
                {referral?.invitations.length ? (
                  <View style={styles.inviteList}>
                    {referral.invitations.map((invite) => (
                      <View key={invite.id} style={styles.inviteRow}>
                        <View style={styles.inviteMain}>
                          <Text style={styles.inviteLabel}>Invite {invite.network_slot_number || "—"}</Text>
                          <Text style={styles.inviteCode}>{invite.invite_code}</Text>
                          <Text style={styles.help}>
                            {invite.status === "unused"
                              ? `Sent ${formatAccountDateTime(invite.created_at)} · Code expires ${formatAccountDateTime(invite.expires_at)}`
                              : invite.status === "active"
                                ? `Activated ${formatAccountDateTime(invite.redeemed_at)} · ${formatTimeRemaining(invite.account_expires_at)}`
                                : `Ended ${formatAccountDateTime(invite.ended_at)} · Capacity returned`}
                          </Text>
                        </View>
                        <View style={styles.inviteStatusBlock}>
                          <View style={styles.statusLine}>
                            <View style={[styles.statusDot, invite.status === "active" || invite.status === "unused" ? styles.statusDotActive : styles.statusDotEnded]} />
                            <Text style={styles.inviteStatus}>
                              {invite.status === "active" ? "ACTIVE" : invite.status === "unused" ? "PENDING" : invite.status.replace("_", " ").toUpperCase()}
                            </Text>
                          </View>
                          {["code_expired", "account_expired", "canceled", "disabled"].includes(invite.status) ? (
                            <Action label="Delete" icon="trash-outline" onPress={() => void removeInviteHistory(invite.id)} disabled={referralBusy} />
                          ) : null}
                        </View>
                      </View>
                    ))}
                  </View>
                ) : referral && !referralBusy ? <Text style={styles.help}>You have not generated any invitation codes yet.</Text> : null}
              </SettingsCard>
            ) : null}

            {section === "donate" ? (
              <SettingsCard title="Donations" icon="heart-outline">
                <Text style={styles.help}>Thank you for thinking about supporting Charming MediaLab. Donation options are being set up and are not available yet. Nothing on this page takes a payment.</Text>
              </SettingsCard>
            ) : null}
            {section === "about" ? (
              <SettingsCard title="About Charming MediaLab" icon="information-circle-outline">
                <InfoRow label="Version" value={appVersion} />
                <InfoRow label="Android build" value={versionCode ? String(versionCode) : "—"} />
                {appPolicy.update.version_code>Number(versionCode||0)&&appPolicy.update.url ? <>
                  <Text style={styles.help}>{appPolicy.update.message}</Text>
                  <Action label="Open update download page" icon="download-outline" onPress={()=>{void Linking.openURL(appPolicy.update.url).catch(()=>setBackupStatus('Could not open the update page.'));}} />
                </>:null}
                <InfoRow label="Interface" value="Purple TV experiment" />
                <InfoRow label="Install package" value="Purple / side-by-side" />
                <InfoRow label="Core" value="perf/opt-fix performance grade" />
                <Text style={styles.help}>This branch changes presentation and navigation while preserving the optimized playback, guide, cache, and source architecture underneath.</Text>
                {/* Required credit for the built-in profile pictures (MIT License). */}
                <Text style={styles.help}>Built-in profile pictures: Fluent Emoji 3D, Copyright (c) Microsoft Corporation, used under the MIT License (github.com/microsoft/fluentui-emoji).</Text>
                <View style={styles.divider} />
                <Text style={styles.help}>Questions, announcements, and community help:</Text>
                <Action label="Open Charming MediaLab Telegram" icon="paper-plane-outline" onPress={() => void Linking.openURL(TELEGRAM_COMMUNITY_URL)} />
                <Action label="Message us on WhatsApp" icon="logo-whatsapp" onPress={() => void Linking.openURL(appPolicy.support.whatsapp_url || DEFAULT_WHATSAPP_URL).catch(() => setBackupStatus("Could not open WhatsApp."))} />
                <View style={styles.divider} />
                <Text style={styles.settingLabel}>Privacy Policy</Text>
                <Text style={styles.help}>Account data. Charming MediaLab keeps the username, email, password hash, account timer, and session records needed to operate your account. Canceling the account, or reaching its expiration time, permanently removes that data. A referring user may retain only an anonymous Invite number, status, and dates—never your username, email, or password.</Text>
                <Text style={styles.help}>Your streaming source. The IPTV/VOD provider login you enter (host, username, password) is stored only on this device and sent directly to that provider&apos;s own server when loading channels or content. The Charming MediaLab servers never see or store it.</Text>
                <Text style={styles.help}>On-device storage. A saved remember-login credential is kept in the device&apos;s secure, encrypted keystore. The backup/restore feature writes a file only to storage you choose on this device—nothing is uploaded anywhere.</Text>
                <Text style={styles.help}>No ads, no analytics. This app contains no advertising, analytics, or third-party tracking of any kind.</Text>
                <Text style={styles.help}>Questions about this policy can be sent through the Telegram community above.</Text>
              </SettingsCard>
            ) : null}
          </ScrollView>
          </FocusGuide>
        )}
      </View>
    </PurpleTvShell>
  );
}

function SettingsCard({ title, icon, children }: { title: string; icon: React.ComponentProps<typeof Ionicons>["name"]; children: React.ReactNode }) {
  const phoneUi = usePhoneUi();
  return (
    <View style={[styles.card, phoneUi && styles.cardPhone]}>
      <View style={styles.cardHeader}>
        <Image source={glassArt(icon)} style={styles.cardArt} resizeMode="contain" />
        <Text style={styles.cardTitle}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

function ToggleRow({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) {
  return (
    <Pressable onPress={() => onChange(!value)} style={({ focused }: any) => [styles.settingRow, focused && styles.focused]}>
      <Text style={styles.settingLabel}>{label}</Text>
      <View style={[styles.toggle, value && styles.toggleOn]}><View style={[styles.knob, value && styles.knobOn]} /></View>
    </Pressable>
  );
}

function ChoiceRow<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { label: string; value: T }[]; onChange: (value: T) => void }) {
  return (
    <View style={styles.choiceBlock}>
      <Text style={styles.settingLabel}>{label}</Text>
      <View style={styles.choices}>
        {options.map((option) => (
          <Pressable
            key={String(option.value)}
            onPress={() => onChange(option.value)}
            style={({ focused }: any) => [styles.choice, option.value === value && styles.choiceActive, focused && styles.focused]}
          >
            <Text style={[styles.choiceText, option.value === value && styles.choiceTextActive]}>{option.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function Action({ label, icon, onPress, disabled }: { label: string; icon: React.ComponentProps<typeof Ionicons>["name"]; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable disabled={disabled} onPress={onPress} style={({ focused }: any) => [styles.action, disabled && styles.disabled, focused && styles.focused]}>
      <Image source={glassArt(icon)} style={styles.actionArt} resizeMode="contain" />
      <Text style={styles.actionText}>{label}</Text>
    </Pressable>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, minWidth: 0, padding: 14, overflow: "hidden", backgroundColor: "transparent" },
  // Was a solid black bar; now the rail's deep purple glass (content scrolls under it).
  header: { minHeight: ph(52), flexShrink: 0, zIndex: 2, flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderBottomWidth: 1, borderBottomColor: glass.edgeSoft, backgroundColor: "rgba(26,11,51,0.94)", borderRadius: 14 },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 12 },
  kicker: { color: tvColors.purpleSoft, fontFamily: fonts.semibold, fontSize: ph(7.5), letterSpacing: 1 },
  title: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(18), marginTop: 2 },
  backButton: { minHeight: ph(34), flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  backText: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(8.5) },
  tileArt: { width: 58, height: 58 },
  vodGrid: { flexDirection: "row", flexWrap: "wrap", gap: 9, paddingTop: 4 },
  vodTile: { minHeight: ph(112) },
  cardArt: { width: 34, height: 34 },
  actionArt: { width: 20, height: 20 },
  hero: { flexDirection: "row", alignItems: "center", gap: 18, padding: 16, marginBottom: 12, borderRadius: 18, borderWidth: 1, borderColor: "rgba(216,178,255,0.34)", backgroundColor: "rgba(150,70,235,0.20)" },
  heroArt: { width: 72, height: 72 },
  heroCopy: { flex: 1, minWidth: 0, gap: 3 },
  heroTitle: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(19) },
  heroAbout: { color: "#E0D2EE", fontFamily: fonts.regular, fontSize: ph(10.5) },
  // No window behind the tiles: the crown background shows through the glass buttons.
  tileGridWrap: { flex: 1, minHeight: 0, overflow: "hidden" },
  tileGrid: { flexDirection: "row", flexWrap: "wrap", alignContent: "flex-start", gap: 9, paddingHorizontal: 18, paddingTop: 18, paddingBottom: 24 },
  detailsWrap: { flex: 1 },
  tile: { width: "23.8%", minHeight: 118, alignItems: "center", justifyContent: "center", gap: 10, backgroundColor: "rgba(130,72,212,0.50)", borderColor: glass.edge, borderWidth: 1, borderRadius: 16 },
  // Live overrides for a phone, applied conditionally at each use site so a Device Layout change
  // (no restart needed) does not leave these two sized for the other device.
  tilePhone: { width: "31.5%", minHeight: 128, borderColor: glass.buttonEdge, borderWidth: 2, borderRadius: 20 },
  tileIcon: { width: 48, height: 48, alignItems: "center", justifyContent: "center", backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  tileText: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(9.5), textAlign: "center" },
  details: { paddingTop: 10, paddingHorizontal: 24, paddingBottom: 24 },
  card: { padding: 14, gap: 9, backgroundColor: glass.panel, borderColor: glass.edge, borderWidth: 1, borderRadius: 16 },
  cardPhone: { borderWidth: 2, borderRadius: 20 },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 9, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: tvColors.line },
  cardIcon: { width: 32, height: 32, alignItems: "center", justifyContent: "center", backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  cardTitle: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(12) },
  settingRow: { minHeight: ph(42), flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderRadius: 5, borderWidth: 2, borderColor: "transparent", paddingHorizontal: 8 },
  settingLabel: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(9.5) },
  toggle: { width: 34, height: 19, padding: 2, backgroundColor: "rgba(255,255,255,0.13)", borderColor: "rgba(226,190,255,0.5)", borderWidth: 1, borderRadius: 11 },
  toggleOn: { backgroundColor: "rgba(205,70,255,0.72)", borderColor: "#F4B8FF", borderWidth: 1, shadowColor: "#E04DFF", elevation: 0 },
  knob: { width: 15, height: 15, borderRadius: 8, backgroundColor: "rgba(255,255,255,0.70)", borderColor: "rgba(255,255,255,0.9)", borderWidth: 1 },
  knobOn: { alignSelf: "flex-end", backgroundColor: "#FFFFFF", borderColor: "#39E6FF", borderWidth: 1, shadowColor: "#39E6FF", elevation: 0 },
  choiceBlock: { gap: 7, paddingVertical: 4 },
  choices: { flexDirection: "row", gap: 6, flexWrap: "wrap" },
  choice: { minHeight: ph(29), justifyContent: "center", paddingHorizontal: 10, backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  choiceActive: { backgroundColor: "rgba(205,70,255,0.46)", borderColor: "#F09BFF", borderWidth: 2, shadowColor: "#E04DFF", elevation: 0 },
  choiceText: { color: tvColors.textMuted, fontFamily: fonts.medium, fontSize: ph(8) },
  choiceTextActive: { color: "#fff" },
  action: { alignSelf: "flex-start", minHeight: ph(32), flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 12, backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  actionText: { color: "#fff", fontFamily: fonts.semibold, fontSize: ph(8.5) },
  disabled: { opacity: 0.55 },
  backupActions: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  status: { color: tvColors.purpleSoft, fontFamily: fonts.medium, fontSize: ph(8.5), lineHeight: 12.5 },
  inviteList: { gap: 6, paddingTop: 4, borderTopWidth: 1, borderTopColor: tvColors.line },
  inviteRow: { minHeight: ph(68), flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 9, paddingVertical: 7, backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  inviteMain: { flex: 1, gap: 2 },
  inviteLabel: { color: tvColors.purpleSoft, fontFamily: fonts.semibold, fontSize: ph(8.5) },
  inviteCode: { color: "#fff", fontFamily: fonts.bold, fontSize: ph(11), letterSpacing: 1 },
  inviteStatusBlock: { alignItems: "flex-end", gap: 6 },
  statusLine: { flexDirection: "row", alignItems: "center", gap: 5 },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  statusDotActive: { backgroundColor: "#55D889" },
  statusDotEnded: { backgroundColor: "#FF6868" },
  inviteStatus: { color: tvColors.purpleSoft, fontFamily: fonts.semibold, fontSize: ph(8) },
  dangerTitle: { color: "#FF9191", fontFamily: fonts.semibold, fontSize: ph(10) },
  cancelBlock: { gap: 8 },
  cancelNotice: { gap: 5, padding: 9, borderRadius: 5, borderWidth: 1, borderColor: "#A74755", backgroundColor: "rgba(93, 24, 34, 0.4)" },
  errorStatus: { color: "#FF9191", fontFamily: fonts.medium, fontSize: ph(8.5), lineHeight: 12.5 },
  divider: { height: 1, backgroundColor: tvColors.line, marginVertical: 2 },
  infoRow: { minHeight: ph(34), flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderBottomWidth: 1, borderBottomColor: tvColors.line },
  infoLabel: { color: tvColors.textMuted, fontFamily: fonts.medium, fontSize: ph(8.5) },
  infoValue: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(8.5) },
  help: { color: tvColors.textMuted, fontFamily: fonts.regular, fontSize: ph(8.5), lineHeight: 12.5 },
  matchBlock: { gap: 2, paddingTop: 4, borderTopWidth: 1, borderTopColor: tvColors.line },
  matchGroups: { gap: 1, paddingTop: 4 },
  calibrationWrap: { borderTopWidth: 1, borderTopColor: tvColors.line, marginTop: 4, paddingTop: 8 },
  pinInputRow: { gap: 6 },
  pinInput: { minHeight: ph(36), paddingHorizontal: 10, color: "#fff", fontFamily: fonts.medium, fontSize: ph(11), backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  channelEditBlock: { gap: 3 },
  channelEditActions: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingLeft: 8, paddingBottom: 4 },
  miniAction: { minHeight: ph(28), paddingHorizontal: 10, alignItems: "center", justifyContent: "center", backgroundColor: glass.button, borderColor: glass.buttonEdge, borderWidth: 1, borderRadius: 12 },
  miniActionText: { color: "#fff", fontFamily: fonts.medium, fontSize: ph(8) },
  focused: { backgroundColor: "rgba(178,70,255,0.62)", borderColor: "#FFFFFF", borderWidth: 2, shadowColor: "#39E6FF", elevation: 0 },
});

/** Profiles that may not open Settings see the parent PIN pad first. */
function SettingsGate() {
  const open = useSettingsOpen();
  const router = useRouter();
  if (open) return <SettingsScreenContent />;
  return (
    <PurpleTvShell active="/settings">
      <SettingsLock onCancel={() => goToTab(router, "/")}>{null}</SettingsLock>
    </PurpleTvShell>
  );
}

export default function SettingsScreen() {
  return (
    <FocusedTabMount>
      <SettingsGate />
    </FocusedTabMount>
  );
}
