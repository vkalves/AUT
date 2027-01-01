/** Lê e grava o que a pessoa acompanha em Minerar. Cada um só vê o que é seu. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { DAY, type FollowerDay, type Kind, type MinedPost, type MinedProfile } from "./analysis";

const db = supabase as unknown as SupabaseClient;

export type Board = { profiles: MinedProfile[]; posts: MinedPost[]; history: FollowerDay[] };
export type Cover = { code: string; thumb: string; caption: string };
export const boardKey = (userId: string) => ["mining", userId];
export const MAX_PROFILES = 100;

const MESSAGES: [string, string][] = [
  ["profile_limit", `São no máximo ${MAX_PROFILES} perfis acompanhados. Remova alguns antes de adicionar outros.`],
  ["invalid_profiles", "Confira os nomes dos perfis e tente de novo."],
  ["account_not_approved", "Sua conta ainda não foi liberada para usar esta tela."],
  ["profile_not_followed", "Este perfil não está mais na sua lista."],
  // Tabela ou função que ainda não existe: o site novo chegou antes do banco.
  ["mined_", "O servidor ainda está recebendo esta novidade. Tente de novo em alguns minutos."],
  ["mine_", "O servidor ainda está recebendo esta novidade. Tente de novo em alguns minutos."],
];
function fail(error: { message?: string } | null): asserts error is null {
  if (!error) return;
  const text = String(error.message ?? "");
  throw new Error(MESSAGES.find(([code]) => text.includes(code))?.[1] ?? "Não foi possível falar com a Avança. Verifique a conexão e tente de novo.");
}

// O banco devolve os números grandes como texto.
const number = (value: unknown) => value === null || value === undefined ? null : Number(value);
const time = (value: unknown) => typeof value === "string" ? Date.parse(value) : null;

type ProfileRow = {
  username: string; full_name: string; avatar: string; verified: boolean; followers: unknown; tags: string[] | null; hidden: boolean;
  problem: MinedProfile["problem"]; checked_at: string | null; followers_at: string | null;
};
type PostRow = {
  code: string; username: string; kind: Kind; taken_at: string; views: unknown; likes: unknown; comments: unknown; seconds: unknown;
  slides: unknown; music_id: string; music: string; artist: string; partners: string[] | null; sent_at: string | null;
};

export async function loadBoard(userId: string): Promise<Board> {
  const since = new Date(Date.now() - 90 * DAY).toISOString();
  const [profiles, posts, history] = await Promise.all([
    db.from("mined_profiles").select("username,full_name,avatar,verified,followers,tags,hidden,problem,checked_at,followers_at")
      .eq("user_id", userId).order("created_at").limit(5000),
    // Capas e legendas pesam: são pedidas só para os posts que estão à vista.
    db.from("mined_posts").select("code,username,kind,taken_at,views,likes,comments,seconds,slides,music_id,music,artist,partners,sent_at")
      .eq("user_id", userId).gte("taken_at", since).order("taken_at", { ascending: false }).limit(10000),
    db.from("mined_followers").select("username,day,followers").eq("user_id", userId).gte("day", since.slice(0, 10)).order("day", { ascending: false }).limit(10000),
  ]);
  fail(profiles.error); fail(posts.error); fail(history.error);
  return {
    profiles: (profiles.data as ProfileRow[]).map(row => ({
      username: row.username, name: row.full_name, avatar: row.avatar, verified: row.verified, followers: number(row.followers), tags: row.tags ?? [],
      hidden: row.hidden, problem: row.problem, checkedAt: time(row.checked_at), followersAt: time(row.followers_at),
    })),
    posts: (posts.data as PostRow[]).map(row => ({
      code: row.code, username: row.username, kind: row.kind, at: Date.parse(row.taken_at), views: number(row.views), likes: number(row.likes),
      comments: number(row.comments), seconds: number(row.seconds), slides: number(row.slides), musicId: row.music_id, music: row.music,
      artist: row.artist, partners: row.partners ?? [], sentAt: time(row.sent_at),
    })),
    history: (history.data as { username: string; day: string; followers: unknown }[])
      .map(row => ({ username: row.username, day: String(row.day).slice(0, 10), followers: Number(row.followers) })),
  };
}

export async function loadCovers(userId: string, codes: string[]): Promise<Cover[]> {
  const { data, error } = await db.from("mined_posts").select("code,thumb,caption").eq("user_id", userId).in("code", codes).limit(codes.length);
  fail(error);
  return data as Cover[];
}

export async function addProfiles(usernames: string[], tags: string[]): Promise<number> {
  const { data, error } = await db.rpc("mine_add", { p_usernames: usernames, p_tags: tags });
  fail(error);
  return Number(data);
}
export async function hideProfile(username: string) {
  const { error } = await db.rpc("mine_hide", { p_username: username });
  fail(error);
}
export async function saveReading(username: string, result: unknown) {
  const { error } = await db.rpc("mine_save", { p_username: username, p_result: result });
  fail(error);
}
export async function saveTags(userId: string, username: string, tags: string[]) {
  const { error } = await db.from("mined_profiles").update({ tags }).eq("user_id", userId).eq("username", username);
  fail(error);
}
export async function markSent(userId: string, code: string) {
  const { error } = await db.from("mined_posts").update({ sent_at: new Date().toISOString() }).eq("user_id", userId).eq("code", code);
  fail(error);
}
