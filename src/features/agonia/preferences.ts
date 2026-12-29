import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase, type SupabaseClient } from "@/integrations/supabase/client";
import {
  localPreferences,
  loadSettings,
  saveAgoniaProfile,
  saveSettings,
  type AgoniaSettings,
} from "./schedule";

/** Null: never saved on the server. An empty text is a choice, like a removed photo. */
export type Preferences = {
  display_name: string | null;
  avatar: string | null;
  settings: AgoniaSettings | null;
};

const table = () => (supabase as unknown as SupabaseClient).from("avanca_user_preferences");
const queryKey = (userId: string | undefined) => ["avanca-preferences", userId];

export async function loadPreferences(userId: string): Promise<Preferences> {
  const { data, error } = await table().select("display_name,avatar,settings").eq("user_id", userId).maybeSingle();
  if (error) throw new Error("Não foi possível carregar suas preferências.");
  return { display_name: null, avatar: null, settings: null, ...(data as Partial<Preferences> | null) };
}

export async function savePreferences(userId: string, values: Partial<Preferences>): Promise<void> {
  const { error } = await table().upsert({ user_id: userId, ...values }, { onConflict: "user_id" });
  if (error) throw new Error("Não foi possível salvar. Nada mudou; tente de novo em instantes.");
}

/** Writes the server's values in this browser and returns what only this browser has. */
export function applyPreferences(userId: string, remote: Preferences): Partial<Preferences> {
  const local = localPreferences(userId);
  const name = remote.display_name ?? local.display_name ?? "";
  const avatar = remote.avatar ?? local.avatar ?? "";
  if (name !== (local.display_name ?? "") || avatar !== (local.avatar ?? "")) {
    saveAgoniaProfile(userId, { username: name, avatarDataUrl: avatar });
  }
  if (remote.settings && JSON.stringify({ ...loadSettings(userId), ...remote.settings }) !== JSON.stringify(local.settings)) {
    saveSettings(userId, { ...loadSettings(userId), ...remote.settings });
  }
  return {
    ...(remote.display_name === null && local.display_name ? { display_name: local.display_name } : {}),
    ...(remote.avatar === null && local.avatar ? { avatar: local.avatar } : {}),
    ...(remote.settings === null && local.settings ? { settings: local.settings } : {}),
  };
}

/** The photo is shown at 96 px: a small copy is enough and opens fast on any device. */
export async function shrinkPhoto(dataUrl: string, side = 256): Promise<string> {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  const scale = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  // Only JPEG has no transparency to lose.
  return dataUrl.startsWith("data:image/jpeg") ? canvas.toDataURL("image/jpeg", 0.88) : canvas.toDataURL("image/png");
}

/**
 * Keeps this browser equal to the server. The browser copy stays only so that the
 * screens open without waiting; what was typed here before is sent once.
 */
export function usePreferencesSync(userId: string | undefined) {
  const queryClient = useQueryClient();
  const sending = useRef<string>();
  const { data } = useQuery({
    queryKey: queryKey(userId),
    queryFn: () => loadPreferences(userId!),
    enabled: !!userId,
    staleTime: 60_000,
    retry: false,
  });
  useEffect(() => {
    if (!userId || !data) return;
    const missing = applyPreferences(userId, data);
    if (!Object.keys(missing).length || sending.current === userId) return;
    sending.current = userId;
    void (async () => {
      if (missing.avatar) missing.avatar = await shrinkPhoto(missing.avatar);
      await savePreferences(userId, missing);
      queryClient.setQueryData<Preferences>(queryKey(userId), (current) => current && { ...current, ...missing });
    })().catch(() => {
      // Nothing is lost: it stays in this browser and the next visit tries again.
    });
  }, [userId, data, queryClient]);
}

/** Saves on the server first: a change that did not get there must not look saved. */
export function useSavePreferences(userId: string | undefined) {
  const queryClient = useQueryClient();
  return useCallback(async (values: Partial<Preferences>) => {
    if (!userId) return;
    await savePreferences(userId, values);
    const known = queryClient.getQueryData<Preferences>(queryKey(userId));
    const next: Preferences = { display_name: null, avatar: null, settings: null, ...known, ...values };
    applyPreferences(userId, next);
    queryClient.setQueryData(queryKey(userId), next);
  }, [userId, queryClient]);
}

/** Settings of this person, also when they arrive from another device. */
export function useSavedSettings(userId: string | undefined): AgoniaSettings {
  const [settings, setSettings] = useState(() => loadSettings(userId));
  useEffect(() => {
    const sync = () => setSettings(loadSettings(userId));
    sync();
    window.addEventListener("agonia-settings-updated", sync);
    return () => window.removeEventListener("agonia-settings-updated", sync);
  }, [userId]);
  return settings;
}
