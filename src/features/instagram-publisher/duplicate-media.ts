import { storage } from "@/lib/storage";
import { loadLibraryMedia, mediaInUse, type Media } from "./flows-api";
import {
  computeVisualHash,
  DEFAULT_MAX_VISUAL_DISTANCE,
  groupByVisualSimilarity,
  type VisualFingerprint,
} from "./perceptual-hash";

export type DuplicateScan = {
  total: number;
  groups: number;
  protected: number;
  duplicates: Media[];
  visualDuplicateIds?: string[];
  /** For each duplicate id, the copy that stays. */
  keepers?: Record<string, Media>;
  failures: { id: string; message: string }[];
};

export async function scanDuplicateMedia(userId: string, options: {
  signal: AbortSignal;
  onProgress: (completed: number, total: number) => void;
  includeVisual?: boolean;
  maxVisualDistance?: number;
  visualHasher?: (blob: Blob, item: Media) => Promise<string | VisualFingerprint | null>;
}): Promise<DuplicateScan> {
  const checkCancelled = () => options.signal.throwIfAborted();
  const media = await loadLibraryMedia(userId);
  checkCancelled();
  const groups = new Map<string, Media[]>();
  const visualEntriesByKind = new Map<Media["kind"], Array<{ item: Media; hash: string | VisualFingerprint }>>();
  const failures: DuplicateScan["failures"] = [];
  const includeVisual = Boolean(options.includeVisual);
  const hashVisual = options.visualHasher ?? ((blob: Blob, item: Media) => computeVisualHash(blob, item.url));

  options.onProgress(0, media.length);
  for (const [index, item] of media.entries()) {
    checkCancelled();
    try {
      if (item.user_id !== userId || !item.url.startsWith(`storage://${userId}/`) || item.url.includes(".."))
        throw new Error("Não foi possível validar o arquivo desta mídia.");
      const { data, error } = await storage.from("instagram-publisher").download(item.url.slice(10));
      if (error || !data) throw new Error("Não foi possível ler este arquivo. Ele será preservado.");
      // Hash actual bytes, never names, URLs, or captions.
      // Download sequentially to keep only one file in memory at a time.
      const digest = await crypto.subtle.digest("SHA-256", await data.arrayBuffer());
      const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const group = groups.get(hash) ?? [];
      group.push(item);
      groups.set(hash, group);

      if (includeVisual) {
        const visualHash = await hashVisual(data, item).catch(() => null);
        if (visualHash) {
          const list = visualEntriesByKind.get(item.kind) ?? [];
          list.push({ item, hash: visualHash });
          visualEntriesByKind.set(item.kind, list);
        }
      }
    } catch (error) {
      failures.push({ id: item.id, message: error instanceof Error ? error.message : "Não foi possível analisar este arquivo." });
    }
    checkCancelled();
    options.onProgress(index + 1, media.length);
  }

  const keepers: Record<string, Media> = {};
  const result: DuplicateScan = { total: media.length, groups: 0, protected: 0, duplicates: [], keepers, failures };
  const exactDuplicateIds = new Set<string>();
  const exactKeeperIds = new Set<string>();

  async function processGroup(group: Media[], isVisual: boolean) {
    result.groups++;
    try {
      const used = new Set<string>();
      for (const item of group) {
        checkCancelled();
        if (await mediaInUse(item.id, item.url, userId)) used.add(item.id);
      }
      // Prefer an in-use copy as keeper. If several are referenced, keep all
      // of them; deleting those would break existing flows or queued work.
      const keeper = group.find((item) => used.has(item.id)) ?? group[0];
      result.protected += Math.max(0, used.size - 1);
      const candidates = group.filter((item) => item.id !== keeper.id && !used.has(item.id));
      result.duplicates.push(...candidates);
      for (const candidate of candidates) keepers[candidate.id] = keeper;
      if (isVisual) {
        result.visualDuplicateIds = [
          ...(result.visualDuplicateIds ?? []),
          ...candidates.map((item) => item.id),
        ];
      } else {
        exactKeeperIds.add(keeper.id);
        for (const dup of candidates) exactDuplicateIds.add(dup.id);
      }
    } catch (error) {
      checkCancelled();
      // If usage cannot be established, preserve the entire group.
      failures.push({ id: group[0].id, message: error instanceof Error ? error.message : "Não foi possível verificar o uso destas mídias." });
    }
  }

  for (const group of groups.values()) {
    checkCancelled();
    if (group.length < 2) continue;
    await processGroup(group, false);
  }

  if (includeVisual) {
    const maxDistance = options.maxVisualDistance ?? DEFAULT_MAX_VISUAL_DISTANCE;
    for (const entries of visualEntriesByKind.values()) {
      checkCancelled();
      // Skip copies already scheduled for exact deletion; keep keepers and unique items.
      const remaining = entries.filter(({ item }) => !exactDuplicateIds.has(item.id));
      const visualGroups = groupByVisualSimilarity(remaining, maxDistance);
      for (const group of visualGroups) {
        checkCancelled();
        // Avoid re-grouping items that already share only exact keepers unless 2+ distinct files match visually.
        const distinct = group.filter((item, idx, arr) => arr.findIndex((other) => other.id === item.id) === idx);
        if (distinct.length < 2) continue;
        // Prefer an exact keeper if one is present so we never discard the already-chosen keeper.
        const ordered = [...distinct].sort((a, b) => Number(exactKeeperIds.has(b.id)) - Number(exactKeeperIds.has(a.id)));
        await processGroup(ordered, true);
      }
    }
  }

  return result;
}
