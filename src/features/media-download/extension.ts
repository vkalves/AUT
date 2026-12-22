/** O que a página e a extensão "TikTok para o Modo Fluxo" (extensions/tiktok-para-fluxo) combinam entre si. */
export const EXTENSION_VERSION = "1.1.0";

export type Destination = { kind: "posts" | "stories"; folder: string };

const storageKey = (userId: string) => `avanca:extensao-destino:${userId}`;

export function readDestination(userId: string): Destination {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(userId)) ?? "{}");
    return {
      kind: saved.kind === "stories" ? "stories" : "posts",
      folder: typeof saved.folder === "string" ? saved.folder : "",
    };
  } catch {
    return { kind: "posts", folder: "" };
  }
}

export function writeDestination(userId: string, destination: Destination) {
  try { localStorage.setItem(storageKey(userId), JSON.stringify(destination)); } catch { /* sem armazenamento */ }
}

/** A versão 1.0 não mandava identificador: a resposta então vai sem ele. */
export function reportToExtension(ok: boolean, message: string, id?: string) {
  window.postMessage({ source: "avanca-site", type: "resultado", ok, message, ...(id ? { id } : {}) }, window.location.origin);
}
