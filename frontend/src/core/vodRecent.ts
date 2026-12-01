import { NativeModules, Platform } from "react-native";

/** One VOD title, as shown on the Live TV and Search screens. */
export type VodRecentItem = {
  id: string;
  kind: "movie" | "tv_show";
  title: string;
  image: string | null;
  playedAt: number;
  progress: number;
  /** The episode to resume ("S2 · E5 · Title"), or a search result's year. */
  detail: string | null;
};

const MAX_ITEMS = 10;
const MAX_SEARCH_ITEMS = 24;

type NativeVodHistory = {
  recent(limit: number): Promise<unknown>;
  continueWatching?(limit: number): Promise<unknown>;
  search?(query: string, limit: number): Promise<unknown>;
};

function nativeModule(): NativeVodHistory | null {
  if (Platform.OS !== "android") return null;
  return (NativeModules.CharmVodHistory as NativeVodHistory | undefined) ?? null;
}

function clean(raw: unknown, max = MAX_ITEMS): VodRecentItem[] {
  if (!Array.isArray(raw)) return [];
  const out: VodRecentItem[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const item = row as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id : "";
    const kind = item.kind === "movie" || item.kind === "tv_show" ? item.kind : null;
    if (!id || !kind) continue;
    out.push({
      id,
      kind,
      title: typeof item.title === "string" && item.title ? item.title : "Untitled",
      image: typeof item.image === "string" && /^https?:\/\//i.test(item.image) ? item.image : null,
      playedAt: Number(item.playedAt) || 0,
      progress: Math.max(0, Math.min(100, Number(item.progress) || 0)),
      detail: typeof item.detail === "string" && item.detail ? item.detail : null,
    });
    if (out.length >= max) break;
  }
  return out;
}

/** Recently watched movies and shows from VOD, newest first. Never throws. */
export async function loadVodRecent(): Promise<VodRecentItem[]> {
  const module = nativeModule();
  if (!module) return [];
  try {
    return clean(await module.recent(MAX_ITEMS));
  } catch {
    return [];
  }
}

/**
 * Movies and episodes stopped part way, newest first (one card per show, its
 * latest episode in `detail`). Never throws; empty when there are none.
 */
export async function loadVodContinue(): Promise<VodRecentItem[]> {
  const module = nativeModule();
  if (!module?.continueWatching) return [];
  try {
    return clean(await module.continueWatching(MAX_ITEMS)).filter(canOpenVodTitle);
  } catch {
    return [];
  }
}

/**
 * Movies and series matching `query` from the VOD provider chosen in VOD.
 * Never throws; empty when VOD has no provider yet or the search fails.
 */
export async function searchVod(query: string): Promise<VodRecentItem[]> {
  const module = nativeModule();
  const text = query.trim();
  if (!module?.search || text.length < 2) return [];
  try {
    return clean(await module.search(text, MAX_SEARCH_ITEMS), MAX_SEARCH_ITEMS).filter(canOpenVodTitle);
  } catch {
    return [];
  }
}

/** Same rule VOD uses for a title link, so every card shown can open. */
const VOD_TITLE_ID = /^[^\s]{1,300}$/;
export function canOpenVodTitle(item: Pick<VodRecentItem, "id">): boolean {
  return VOD_TITLE_ID.test(item.id);
}

/** VOD `section` param that opens this title's page ("movie:<id>"). */
export function vodTitleSection(item: Pick<VodRecentItem, "id" | "kind">): string {
  return `${item.kind}:${item.id}`;
}

/** Same-content check so a refresh with no change does not re-render the row. */
export function sameVodRecent(a: VodRecentItem[], b: VodRecentItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.id !== y.id || x.kind !== y.kind || x.playedAt !== y.playedAt || x.progress !== y.progress || x.image !== y.image || x.title !== y.title || x.detail !== y.detail) return false;
  }
  return true;
}
