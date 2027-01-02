/** O que a página e a extensão do Modo Fluxo (extensions/tiktok-para-fluxo) combinam entre si. */
export const EXTENSION_VERSION = "1.7.0";

export type Destination = { kind: "posts" | "stories"; folder: string };

const storageKey = (userId: string) => `avanca:extensao-destino:${userId}`;

/** O destino como está guardado: igual enquanto ninguém o muda. */
export function savedDestination(userId: string) {
  try { return localStorage.getItem(storageKey(userId)); } catch { return null; }
}

export function parseDestination(text: string | null): Destination {
  try {
    const saved = JSON.parse(text ?? "{}");
    return {
      kind: saved.kind === "stories" ? "stories" : "posts",
      folder: typeof saved.folder === "string" ? saved.folder : "",
    };
  } catch {
    return { kind: "posts", folder: "" };
  }
}

export const readDestination = (userId: string) => parseDestination(savedDestination(userId));

const CHANGED = "avanca-destino";
export function writeDestination(userId: string, destination: Destination) {
  try { localStorage.setItem(storageKey(userId), JSON.stringify(destination)); } catch { /* sem armazenamento */ }
  window.dispatchEvent(new Event(CHANGED));
}
/** Avisa quando o destino muda nesta aba ou em outra. */
export function subscribeDestination(listener: () => void) {
  window.addEventListener(CHANGED, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(CHANGED, listener);
    window.removeEventListener("storage", listener);
  };
}

/** A versão 1.0 não mandava identificador: a resposta então vai sem ele. */
export function reportToExtension(ok: boolean, message: string, id?: string) {
  window.postMessage({ source: "avanca-site", type: "resultado", ok, message, ...(id ? { id } : {}) }, window.location.origin);
}
