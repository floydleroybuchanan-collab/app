import { useSyncExternalStore } from "react";
import { NativeModules, Platform } from "react-native";
import { storage } from "@/src/utils/storage";
import { lockParentalSession } from "@/src/core/parentalPin";
import { cancelReminder } from "@/src/utils/notifications";

/**
 * Viewer profiles, kept on this device only.
 *
 * The Main profile always exists and keeps the app's original storage keys, so
 * nothing anybody had before profiles moves. Every other profile stores its own
 * copy of the personal Live TV data under "<key>::profile:<id>", and its own VOD
 * history in separate native database files. Shared things (playlists, the TV
 * guide, Real-Debrid, screen and player settings) are never per profile.
 */

export const MAIN_PROFILE_ID = "main";
// The most any plan allows (We're Dating Now: 8). Each plan's own number is in profileLimit().
export const MAX_PROFILES = 8;
export const PROFILE_NAME_MAX = 20;

const REGISTRY_KEY = "gs_profiles_v1";
const ACTIVE_KEY = "gs_active_profile_v1";
const ID_PATTERN = /^[a-z0-9]{1,24}$/;

/** Live TV data that belongs to a person rather than to the device. */
export const PERSONAL_STORAGE_KEYS = [
  "gs_favorites",
  "gs_recent",
  "gs_last_channel",
  "gs_reminders",
  "gs_favorite_folders",
  "gs_favorite_folders_seeded",
] as const;
const PERSONAL = new Set<string>(PERSONAL_STORAGE_KEYS);

export type AvatarGroup = "men" | "women" | "boys" | "girls";
export const AVATAR_GROUPS: { id: AvatarGroup; label: string }[] = [
  { id: "men", label: "Men" },
  { id: "women", label: "Women" },
  { id: "boys", label: "Boys" },
  { id: "girls", label: "Girls" },
];

export const BUILTIN_AVATARS = [
  { id: "man_1", group: "men", source: require("../../assets/avatars/man_1.png") },
  { id: "man_2", group: "men", source: require("../../assets/avatars/man_2.png") },
  { id: "man_3", group: "men", source: require("../../assets/avatars/man_3.png") },
  { id: "man_4", group: "men", source: require("../../assets/avatars/man_4.png") },
  { id: "woman_1", group: "women", source: require("../../assets/avatars/woman_1.png") },
  { id: "woman_2", group: "women", source: require("../../assets/avatars/woman_2.png") },
  { id: "woman_3", group: "women", source: require("../../assets/avatars/woman_3.png") },
  { id: "woman_4", group: "women", source: require("../../assets/avatars/woman_4.png") },
  { id: "boy_1", group: "boys", source: require("../../assets/avatars/boy_1.png") },
  { id: "boy_2", group: "boys", source: require("../../assets/avatars/boy_2.png") },
  { id: "boy_3", group: "boys", source: require("../../assets/avatars/boy_3.png") },
  { id: "boy_4", group: "boys", source: require("../../assets/avatars/boy_4.png") },
  { id: "girl_1", group: "girls", source: require("../../assets/avatars/girl_1.png") },
  { id: "girl_2", group: "girls", source: require("../../assets/avatars/girl_2.png") },
  { id: "girl_3", group: "girls", source: require("../../assets/avatars/girl_3.png") },
  { id: "girl_4", group: "girls", source: require("../../assets/avatars/girl_4.png") },
] as const satisfies readonly { id: string; group: AvatarGroup; source: number }[];

export type BuiltinAvatarId = (typeof BUILTIN_AVATARS)[number]["id"];
const BUILTIN_IDS = new Set<string>(BUILTIN_AVATARS.map((avatar) => avatar.id));

export function builtinAvatarSource(id: string): number | null {
  return BUILTIN_AVATARS.find((avatar) => avatar.id === id)?.source ?? null;
}

export type ProfileAvatar = { kind: "builtin"; id: BuiltinAvatarId } | { kind: "photo"; uri: string };

/**
 * Video OnDemand genres a profile can hide (or, for "only" mode, be limited to).
 * Matching is by keyword so provider spellings such as "Sci-Fi & Fantasy" or
 * "Documentaries" still match; the same table is in native VodProfile.kt.
 */
export const VOD_GENRES = [
  "Action", "Adventure", "Animation", "Comedy", "Crime", "Documentary", "Drama", "Family",
  "Fantasy", "History", "Horror", "Kids", "Music", "Mystery", "News", "Reality", "Romance",
  "Science Fiction", "Soap", "Sport", "Talk", "Thriller", "War", "Western", "Adult",
] as const;
export type VodGenre = (typeof VOD_GENRES)[number];
const VOD_GENRE_SET = new Set<string>(VOD_GENRES);

/** One-tap ways to pick Live TV groups by what they carry. */
export const LIVE_CATEGORIES: { id: string; label: string; pattern: RegExp }[] = [
  { id: "adult", label: "Adult", pattern: /adult|xxx|porn|erotic|18\s?\+|for adults/i },
  { id: "sports", label: "Sports", pattern: /sport|football|soccer|\bnba\b|\bnfl\b|\bnhl\b|\bmlb\b|\bufc\b|boxing|\bwwe\b|racing|\bf1\b|golf|tennis|cricket|rugby|\bppv\b|espn/i },
  { id: "news", label: "News", pattern: /news|\bcnn\b|\bbbc news\b|\bmsnbc\b|\bfox news\b/i },
  { id: "docs", label: "Documentaries", pattern: /documentar|discovery|history|nat\s?geo|national geographic|science|nature|animal planet/i },
  { id: "movies", label: "Movies", pattern: /movie|cinema|film|\bvod\b|hbo|showtime|starz|cinemax/i },
  { id: "kids", label: "Kids", pattern: /kid|child|cartoon|junior|disney|nick|boomerang|baby/i },
  { id: "music", label: "Music", pattern: /music|\bmtv\b|radio|\bvh1\b/i },
  { id: "religion", label: "Religious", pattern: /relig|faith|church|gospel|christian|catholic|islam|quran|bible|\btbn\b/i },
];

export type GenreRuleMode = "hide" | "only";

export type ProfileRules = {
  /** Live TV playlist groups this profile never sees. */
  hiddenGroups: string[];
  /** Video OnDemand is available at all. */
  vod: boolean;
  /** "hide": the genres listed are hidden. "only": only titles in the listed genres show. */
  genreMode: GenreRuleMode;
  genres: VodGenre[];
  /** May open Settings, Playlists, guide sources and VOD settings without the PIN. */
  settings: boolean;
};

export type Profile = {
  id: string;
  name: string;
  kids: boolean;
  avatar: ProfileAvatar;
  rules: ProfileRules;
  createdAt: number;
  updatedAt: number;
};

export function defaultRules(kids: boolean): ProfileRules {
  return kids
    ? { hiddenGroups: [], vod: true, genreMode: "only", genres: ["Animation", "Family", "Kids"], settings: false }
    : { hiddenGroups: [], vod: true, genreMode: "hide", genres: [], settings: true };
}

export function newProfileId(existing: readonly Profile[]): string {
  const taken = new Set(existing.map((profile) => profile.id));
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const id = `p${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`.slice(0, 24);
    if (!taken.has(id) && id !== MAIN_PROFILE_ID) return id;
  }
  return `p${taken.size + 1}${Date.now().toString(36)}`.slice(0, 24);
}

export function cleanProfileName(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, PROFILE_NAME_MAX) : "";
}

/** Why a name cannot be used, or null when it is fine. */
export function profileNameProblem(name: string, id: string, profiles: readonly Profile[]): string | null {
  const clean = cleanProfileName(name);
  if (!clean) return "Type a name for this profile.";
  const lower = clean.toLowerCase();
  if (profiles.some((profile) => profile.id !== id && profile.name.toLowerCase() === lower)) return `There is already a profile called ${clean}.`;
  return null;
}

function sanitizeAvatar(value: unknown, fallback: ProfileAvatar): ProfileAvatar {
  if (!value || typeof value !== "object") return fallback;
  const avatar = value as Record<string, unknown>;
  if (avatar.kind === "builtin" && typeof avatar.id === "string" && BUILTIN_IDS.has(avatar.id)) return { kind: "builtin", id: avatar.id as BuiltinAvatarId };
  // Only this app's own private photo files are accepted.
  if (avatar.kind === "photo" && typeof avatar.uri === "string" && /^file:\/\/\S+\/profile-photos\/[a-z0-9_-]+\.jpg$/i.test(avatar.uri)) return { kind: "photo", uri: avatar.uri };
  return fallback;
}

function sanitizeRules(value: unknown, kids: boolean): ProfileRules {
  const base = defaultRules(kids);
  if (!value || typeof value !== "object") return base;
  const rules = value as Record<string, unknown>;
  const groups = Array.isArray(rules.hiddenGroups)
    ? Array.from(new Set(rules.hiddenGroups.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 200))).slice(0, 2000)
    : base.hiddenGroups;
  const genres = Array.isArray(rules.genres)
    ? Array.from(new Set(rules.genres.filter((item): item is VodGenre => typeof item === "string" && VOD_GENRE_SET.has(item))))
    : base.genres;
  return {
    hiddenGroups: groups,
    vod: typeof rules.vod === "boolean" ? rules.vod : base.vod,
    genreMode: rules.genreMode === "only" || rules.genreMode === "hide" ? rules.genreMode : base.genreMode,
    genres,
    settings: typeof rules.settings === "boolean" ? rules.settings : base.settings,
  };
}

export function sanitizeProfile(value: unknown): Profile | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "string" && ID_PATTERN.test(raw.id) ? raw.id : null;
  if (!id) return null;
  const main = id === MAIN_PROFILE_ID;
  // The Main profile is the parent's: never a Kids profile, never locked out of Settings.
  const kids = !main && raw.kids === true;
  const rules = sanitizeRules(raw.rules, kids);
  if (main) rules.settings = true;
  return {
    id,
    name: cleanProfileName(raw.name) || (main ? "Main" : "Profile"),
    kids,
    avatar: sanitizeAvatar(raw.avatar, { kind: "builtin", id: kids ? "boy_1" : "man_1" }),
    rules,
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now(),
  };
}

function mainProfile(name?: string): Profile {
  const now = Date.now();
  return {
    id: MAIN_PROFILE_ID,
    name: cleanProfileName(name) || "Main",
    kids: false,
    avatar: { kind: "builtin", id: "man_1" },
    rules: defaultRules(false),
    createdAt: now,
    updatedAt: now,
  };
}

function sanitizeRegistry(value: unknown, mainName?: string): Profile[] {
  const list = Array.isArray(value) ? value : [];
  const seen = new Set<string>();
  const out: Profile[] = [];
  for (const item of list) {
    const profile = sanitizeProfile(item);
    if (!profile || seen.has(profile.id)) continue;
    seen.add(profile.id);
    out.push(profile);
  }
  if (!seen.has(MAIN_PROFILE_ID)) out.unshift(mainProfile(mainName));
  // Main first, then in the order they were made; never more than the limit.
  const main = out.find((profile) => profile.id === MAIN_PROFILE_ID)!;
  const others = out.filter((profile) => profile.id !== MAIN_PROFILE_ID).sort((a, b) => a.createdAt - b.createdAt);
  return [main, ...others].slice(0, MAX_PROFILES);
}

/* ---------- Module state: the registry and which profile is on screen ---------- */

let profiles: Profile[] = [mainProfile()];
let activeId: string = MAIN_PROFILE_ID;
let loaded = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of Array.from(listeners)) {
    try { listener(); } catch {}
  }
}

export function subscribeProfiles(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getProfiles(): Profile[] {
  return profiles;
}

export function getActiveProfileId(): string {
  return activeId;
}

export function getActiveProfile(): Profile {
  return profiles.find((profile) => profile.id === activeId) ?? profiles[0];
}

/** The profile on screen; re-renders when it, or any profile, changes. */
export function useActiveProfile(): Profile {
  return useSyncExternalStore(subscribeProfiles, getActiveProfile, getActiveProfile);
}

/** Every profile, Main first. */
export function useProfileList(): Profile[] {
  return useSyncExternalStore(subscribeProfiles, getProfiles, getProfiles);
}

/**
 * The storage key the current profile uses for `key`. Personal keys get a
 * profile suffix for every profile but Main; every other key is shared.
 */
export function personalStorageKey(key: string, profileId: string = activeId): string {
  if (!PERSONAL.has(key) || profileId === MAIN_PROFILE_ID) return key;
  return `${key}::profile:${profileId}`;
}

/** Reads the registry and the last active profile. The Main profile is created on first use. */
export async function loadProfiles(mainName?: string): Promise<{ profiles: Profile[]; activeId: string }> {
  const [stored, storedActive] = await Promise.all([
    storage.getItem<unknown>(REGISTRY_KEY, null),
    storage.getItem<string>(ACTIVE_KEY, MAIN_PROFILE_ID),
  ]);
  profiles = sanitizeRegistry(stored, mainName);
  activeId = profiles.some((profile) => profile.id === storedActive) ? (storedActive as string) : MAIN_PROFILE_ID;
  if (!stored || !Array.isArray(stored)) await storage.setItem(REGISTRY_KEY, profiles);
  loaded = true;
  emit();
  return { profiles, activeId };
}

export function profilesLoaded(): boolean {
  return loaded;
}

async function writeRegistry(next: Profile[]): Promise<boolean> {
  const clean = sanitizeRegistry(next);
  const ok = await storage.setItem(REGISTRY_KEY, clean);
  if (!ok) return false;
  profiles = clean;
  emit();
  return true;
}

/** Adds or updates one profile. Returns a reason when it cannot be saved. */
export async function saveProfile(profile: Profile): Promise<string | null> {
  const clean = sanitizeProfile({ ...profile, name: cleanProfileName(profile.name), updatedAt: Date.now() });
  if (!clean) return "This profile could not be saved.";
  const problem = profileNameProblem(clean.name, clean.id, profiles);
  if (problem) return problem;
  const exists = profiles.some((item) => item.id === clean.id);
  if (!exists && profiles.length >= MAX_PROFILES) return `You can have up to ${MAX_PROFILES} profiles.`;
  const next = exists ? profiles.map((item) => (item.id === clean.id ? clean : item)) : [...profiles, clean];
  if (!(await writeRegistry(next))) return "This profile could not be saved. Try again.";
  if (clean.avatar.kind === "photo") await nativeProfile()?.keepPhoto?.(clean.id, clean.avatar.uri).catch(() => undefined);
  else await nativeProfile()?.keepPhoto?.(clean.id, "").catch(() => undefined);
  if (clean.id === activeId) await applyNativeProfile(clean);
  return null;
}

/**
 * Removes a profile and everything it kept: its Live TV favorites, recents and
 * reminders, its VOD history files and its photo. The Main profile cannot be removed.
 */
export async function deleteProfile(id: string): Promise<string | null> {
  if (id === MAIN_PROFILE_ID) return "The Main profile cannot be deleted.";
  if (id === activeId) return "Switch to another profile before deleting this one.";
  if (!profiles.some((profile) => profile.id === id)) return null;
  // Its reminders were scheduled with the system: cancel them so none fire for a deleted profile.
  const reminders = await storage.getItem<unknown>(personalStorageKey("gs_reminders", id), []);
  if (!(await writeRegistry(profiles.filter((profile) => profile.id !== id)))) return "This profile could not be deleted. Try again.";
  if (Array.isArray(reminders)) {
    for (const reminder of reminders) {
      const notificationId = reminder && typeof reminder === "object" ? (reminder as { notificationId?: unknown }).notificationId : null;
      if (typeof notificationId === "string" && notificationId) await cancelReminder(notificationId).catch(() => undefined);
    }
  }
  for (const key of PERSONAL_STORAGE_KEYS) await storage.removeItem(personalStorageKey(key, id));
  await nativeProfile()?.deleteData?.(id).catch(() => undefined);
  return null;
}

/** Makes `id` the profile on screen (native VOD data included). Call only while the app content is unmounted. */
export async function activateProfile(id: string): Promise<Profile> {
  const profile = profiles.find((item) => item.id === id) ?? profiles[0];
  activeId = profile.id;
  // Nothing a parent unlocked carries over to the next person.
  settingsUnlocked = false;
  void nativeProfile()?.unlockSettings?.(false).catch(() => undefined);
  lockParentalSession();
  await storage.setItem(ACTIVE_KEY, profile.id);
  await applyNativeProfile(profile);
  emit();
  return profile;
}

/* ---------- Settings lock: profiles that may not open Settings without the PIN ---------- */

let settingsUnlocked = false;

/** True when Settings, Playlists, guide sources and VOD settings may open now. */
export function settingsOpen(profile: Profile = getActiveProfile()): boolean {
  return profile.rules.settings || settingsUnlocked;
}

export function useSettingsOpen(): boolean {
  const profile = useActiveProfile();
  useSyncExternalStore(subscribeProfiles, () => settingsUnlocked, () => settingsUnlocked);
  return settingsOpen(profile);
}

/** A parent typed the PIN: Settings stay open until the profile changes. */
export function unlockSettingsForSession(): void {
  settingsUnlocked = true;
  void nativeProfile()?.unlockSettings?.(true).catch(() => undefined);
  emit();
}

/** Profiles whose rules need the parent PIN to exist (Kids, or Settings locked). */
export function profilesNeedingPin(list: readonly Profile[] = profiles): Profile[] {
  return list.filter((profile) => profile.kids || !profile.rules.settings);
}

/* ---------- Native side: VOD database per profile, rules, photos ---------- */

type NativeProfile = {
  activate(id: string, rulesJson: string): Promise<boolean>;
  unlockSettings?(unlocked: boolean): Promise<boolean>;
  deleteData?(id: string): Promise<boolean>;
  pickPhoto?(profileId: string): Promise<{ uri: string; bytes: number }>;
  keepPhoto?(profileId: string, uri: string): Promise<boolean>;
  discardPhoto?(uri: string): Promise<boolean>;
};

function nativeProfile(): NativeProfile | null {
  if (Platform.OS !== "android") return null;
  return (NativeModules.CharmProfile as NativeProfile | undefined) ?? null;
}

function nativeRules(profile: Profile): string {
  return JSON.stringify({
    name: profile.name,
    kids: profile.kids,
    vod: profile.rules.vod,
    genreMode: profile.rules.genreMode,
    genres: profile.rules.genres,
    settings: profile.rules.settings,
  });
}

async function applyNativeProfile(profile: Profile): Promise<void> {
  const module = nativeProfile();
  if (!module) return;
  try {
    // Bounded: a stuck native call must never keep the app on the profile screen.
    await Promise.race([module.activate(profile.id, nativeRules(profile)), new Promise((resolve) => setTimeout(resolve, 4000))]);
  } catch {}
}

export type PhotoPickResult = { uri: string; bytes: number } | { error: string };

/** Opens the device's picture picker; the chosen picture is cropped square and kept under 100 KB. */
export async function pickProfilePhoto(profileId: string): Promise<PhotoPickResult> {
  const module = nativeProfile();
  if (!module?.pickPhoto) return { error: "Pictures from this device are not available here." };
  try {
    return await module.pickPhoto(profileId);
  } catch (error: any) {
    const code = String(error?.code || "");
    if (code === "cancelled") return { error: "" };
    if (code === "no_picker") return { error: "This device has no app for choosing pictures. Use one of the built-in pictures instead." };
    if (code === "too_large") return { error: "That picture is too large (over 20 MB). Choose a smaller one." };
    return { error: "That picture could not be used. Try another one." };
  }
}

/** Throws away a picked photo that was not saved. */
export function discardProfilePhoto(uri: string): void {
  void nativeProfile()?.discardPhoto?.(uri).catch(() => undefined);
}
