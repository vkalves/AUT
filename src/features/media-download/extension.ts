/** Conversa com a extensão "TikTok para o Modo Fluxo" (extensions/tiktok-para-fluxo). */
export const EXTENSION_VERSION = "1.0.0";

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

/**
 * Recebe os links enviados pela extensão. Só aceita mensagens desta janela e desta origem,
 * por isso um endereço montado por terceiros não consegue mandar salvar nada.
 */
export function listenToExtension(onLink: (link: string) => void) {
  const listener = (event: MessageEvent) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (data?.source === "avanca-extensao" && data.type === "tiktok" && typeof data.link === "string") onLink(data.link);
  };
  window.addEventListener("message", listener);
  window.postMessage({ source: "avanca-site", type: "pronto" }, window.location.origin);
  return () => window.removeEventListener("message", listener);
}

export function reportToExtension(ok: boolean, message: string) {
  window.postMessage({ source: "avanca-site", type: "resultado", ok, message }, window.location.origin);
}
