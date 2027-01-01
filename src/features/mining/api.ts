/** Lê e grava o que a mineração encontrou. Cada um só vê o que é seu. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { DAY, type FollowerDay, type Kind, type MinedPost, type MinedProfile, type Niche } from "./analysis";

const db = supabase as unknown as SupabaseClient;

export type Board = { niche: Niche | null; profiles: MinedProfile[]; posts: MinedPost[]; history: FollowerDay[] };
export type Cover = { code: string; thumb: string; caption: string };
export const boardKey = (userId: string) => ["mining", userId];

const MESSAGES: [string, string][] = [
  ["word_not_allowed", "Uma dessas palavras remete a menores de idade. Aqui só entra conteúdo de pessoas adultas."],
  ["adults_only", "Confirme que você procura só conteúdo de pessoas adultas."],
  ["invalid_words", "Use de 1 a 12 palavras ou @perfis, com até 40 letras cada."],
  ["account_not_approved", "Sua conta ainda não foi liberada para usar esta tela."],
  ["profile_not_followed", "Este criador não está mais na sua lista."],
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
  username: string; full_name: string; avatar: string; verified: boolean; followers: unknown; hidden: boolean;
  problem: MinedProfile["problem"]; checked_at: string | null; followers_at: string | null;
};
type PostRow = {
  code: string; username: string; kind: Kind; taken_at: string; views: unknown; likes: unknown; comments: unknown; seconds: unknown;
  slides: unknown; music_id: string; music: string; artist: string; partners: string[] | null; sent_at: string | null; found_at: string;
};

export async function loadBoard(userId: string): Promise<Board> {
  const since = new Date(Date.now() - 90 * DAY).toISOString();
  const [niche, profiles, posts, history] = await Promise.all([
    db.from("mined_niches").select("words,explore,run_at").eq("user_id", userId).limit(1),
    db.from("mined_profiles").select("username,full_name,avatar,verified,followers,hidden,problem,checked_at,followers_at")
      .eq("user_id", userId).order("created_at").limit(5000),
    // Capas e legendas pesam: são pedidas só para os posts que estão à vista.
    db.from("mined_posts").select("code,username,kind,taken_at,views,likes,comments,seconds,slides,music_id,music,artist,partners,sent_at,found_at")
      .eq("user_id", userId).is("dismissed_at", null).gte("taken_at", since).order("taken_at", { ascending: false }).limit(10000),
    db.from("mined_followers").select("username,day,followers").eq("user_id", userId).gte("day", since.slice(0, 10)).order("day", { ascending: false }).limit(10000),
  ]);
  fail(niche.error); fail(profiles.error); fail(posts.error); fail(history.error);
  const [mine] = niche.data as { words: string[]; explore: boolean; run_at: string | null }[];
  return {
    niche: mine ? { words: mine.words, explore: mine.explore, runAt: time(mine.run_at) } : null,
    profiles: (profiles.data as ProfileRow[]).map(row => ({
      username: row.username, name: row.full_name, avatar: row.avatar, verified: row.verified, followers: number(row.followers),
      hidden: row.hidden, problem: row.problem, checkedAt: time(row.checked_at), followersAt: time(row.followers_at),
    })),
    posts: (posts.data as PostRow[]).map(row => ({
      code: row.code, username: row.username, kind: row.kind, at: Date.parse(row.taken_at), views: number(row.views), likes: number(row.likes),
      comments: number(row.comments), seconds: number(row.seconds), slides: number(row.slides), musicId: row.music_id, music: row.music,
      artist: row.artist, partners: row.partners ?? [], sentAt: time(row.sent_at), foundAt: Date.parse(row.found_at),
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

export async function saveNiche(words: string[], explore: boolean, adults: boolean) {
  const { error } = await db.rpc("mine_niche", { p_words: words, p_explore: explore, p_adults: adults });
  fail(error);
}
/** A partir daqui, o que chegar é novo. */
export async function startRun() {
  const { error } = await db.rpc("mine_start", {});
  fail(error);
}
/** Devolve quantos posts ainda não estavam guardados. */
export async function saveFound(people: unknown[], posts: unknown[]): Promise<number> {
  const { data, error } = await db.rpc("mine_found", { p_people: people, p_posts: posts });
  fail(error);
  return Number(data);
}
export async function hideProfile(username: string) {
  const { error } = await db.rpc("mine_hide", { p_username: username });
  fail(error);
}
export async function saveReading(username: string, result: unknown): Promise<number> {
  const { data, error } = await db.rpc("mine_save", { p_username: username, p_result: result });
  fail(error);
  return Number(data);
}
async function stamp(userId: string, codes: string[], column: "sent_at" | "dismissed_at") {
  const { error } = await db.from("mined_posts").update({ [column]: new Date().toISOString() }).eq("user_id", userId).in("code", codes);
  fail(error);
}
export const markSent = (userId: string, code: string) => stamp(userId, [code], "sent_at");
export const dismissPosts = (userId: string, codes: string[]) => stamp(userId, codes, "dismissed_at");
