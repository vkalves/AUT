/** Rules for the folders of the media library. */
import type { DragEvent } from "react";
import { folderNameError } from "./account-organization";
import type { Media } from "./flows-api";

/** Every video, whatever its folder. */
export const ALL_FOLDERS = "*";
/** Names with another meaning in the stored preferences or in the screen. */
const RESERVED = new Set([ALL_FOLDERS, "__deleted_flows__"]);

/**
 * The saved list plus the folders that only exist on the videos: a video imported
 * from a shared library brings its folder name and nothing else.
 */
export function mediaFolderNames(saved: readonly string[], media: readonly Pick<Media, "folder">[]): string[] {
  return [...new Set([...saved, ...media.map((item) => item.folder)])].filter(Boolean)
    .sort((a, b) => a.localeCompare(b, "pt-BR", { numeric: true, sensitivity: "base" }));
}

export type FolderSummary = {
  name: string;
  /** Videos the screen shows when this folder is open. */
  count: number;
  /** Videos of this folder that the current screen does not list, such as Stories. */
  hidden: number;
  /** Newest video listed, used as the cover. */
  cover: string | null;
};

export function summarizeFolders(
  names: readonly string[],
  media: readonly Media[],
  listed: (item: Media) => boolean,
): { all: FolderSummary; none: FolderSummary; folders: FolderSummary[] } {
  const empty = (name: string): FolderSummary => ({ name, count: 0, hidden: 0, cover: null });
  const all = empty(ALL_FOLDERS), none = empty("");
  const byName = new Map(names.map((name) => [name, empty(name)]));
  // The library arrives oldest first, so the last one listed is the newest.
  for (const item of media) {
    if (item.kind === "cover") continue;
    for (const folder of [all, item.folder ? byName.get(item.folder) : none]) {
      if (!folder) continue;
      if (listed(item)) { folder.count += 1; folder.cover = item.url; }
      else folder.hidden += 1;
    }
  }
  return { all, none, folders: [...byName.values()] };
}

/** Why a name cannot be used for a media folder, or null when it can. */
export function mediaFolderNameError(name: string, folders: string[], current?: string): string | null {
  return RESERVED.has(name.trim()) ? "Esse nome é reservado." : folderNameError(name, folders, current);
}

export const countLabel = (count: number) => `${count} mídia${count === 1 ? "" : "s"}`;

/** Marks a drag that carries library videos, not files from the computer. */
const MEDIA_DRAG = "application/x-avanca-media";
const dragTypes = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []);

export function startMediaDrag(event: DragEvent, ids: string[]) {
  event.dataTransfer.setData(MEDIA_DRAG, JSON.stringify(ids));
  event.dataTransfer.effectAllowed = "move";
}
export const dragHasFiles = (event: DragEvent) => dragTypes(event).includes("Files");
export const dragHasMedia = (event: DragEvent) => dragTypes(event).includes(MEDIA_DRAG);
export const draggedMedia = (event: DragEvent) => JSON.parse(event.dataTransfer.getData(MEDIA_DRAG)) as string[];
