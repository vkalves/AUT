import type { Kind, MinedProfile } from "./analysis";

export const KINDS: Record<Kind, string> = { reel: "Reel", carousel: "Carrossel", photo: "Foto" };
export const PROBLEMS: Record<MinedProfile["problem"], string> = {
  "": "", private: "Perfil privado: não é lido", missing: "Perfil não encontrado", changed: "Não foi possível ler",
};
export const short = (value: number | null) => value === null ? "—"
  : new Intl.NumberFormat("pt-BR", { notation: value >= 10000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(value);
export const decimal = (value: number, digits = 1) => value.toLocaleString("pt-BR", { maximumFractionDigits: digits });
/** Para baixo: um post de 2,96x não pode aparecer como 3x e ficar fora do filtro de virais. */
export const timesText = (times: number) => `${decimal(times >= 10 ? Math.floor(times) : Math.floor(times * 10) / 10)}x`;
export const signed = (value: number) => `${value > 0 ? "+" : ""}${decimal(value)}%`;
export const plural = (value: number, one: string, many: string) => `${value.toLocaleString("pt-BR")} ${value === 1 ? one : many}`;
export function age(at: number, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 60) return minutes < 2 ? "agora" : `há ${minutes} min`;
  if (minutes < 1440) return `há ${plural(Math.floor(minutes / 60), "hora", "horas")}`;
  return `há ${plural(Math.floor(minutes / 1440), "dia", "dias")}`;
}
export const postLink = (post: { code: string; kind: string }) => `https://www.instagram.com/${post.kind === "reel" ? "reel" : "p"}/${post.code}/`;
export const profileLink = (username: string) => `https://www.instagram.com/${username}/`;
