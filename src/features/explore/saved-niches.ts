import { cleanNiche } from "./tiktok-niche";

/** Nichos já pesquisados por esta conta neste navegador; o primeiro é o mais recente. */
const keyOf = (userId: string) => `avanca.nichos.${userId}`;

export function loadNiches(userId: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(keyOf(userId)) ?? "[]");
    return Array.isArray(saved) ? saved.filter((item): item is string => typeof item === "string").map(cleanNiche).filter(Boolean).slice(0, 12) : [];
  } catch { return []; }
}
export function saveNiches(userId: string, niches: string[]) {
  try { localStorage.setItem(keyOf(userId), JSON.stringify(niches)); } catch { /* Navegação privada: só não lembra. */ }
}
