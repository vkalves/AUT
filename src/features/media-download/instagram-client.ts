import { importPostFiles, importReelFile } from "@/features/instagram-publisher/reel-import";
import { validateMP4 } from "./client";
import { instagramLinkErrors, parseInstagramLink } from "./instagram";

/**
 * Os ficheiros de uma publicação pública (um Reel, uma foto ou os itens de um carrossel),
 * pelo mesmo pedido do servidor que o Modo Fluxo já fazia, sem a conta de ninguém.
 */
export async function getInstagramMedia(input: string, signal: AbortSignal): Promise<File[]> {
  let link;
  try { link = parseInstagramLink(input); }
  catch (error) { throw new Error(instagramLinkErrors[(error as Error).message] ?? instagramLinkErrors.invalid_link); }
  // A consulta não aceita cancelamento: quem desiste só deixa de esperar.
  const cancelled = new Promise<never>((_, reject) => {
    const stop = () => reject(new Error("cancelado"));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  const files = await Promise.race([cancelled, link.url.includes("/reel/")
    ? importReelFile(link.url).then(file => [file])
    : importPostFiles(link.url, signal)]);
  for (const file of files) if (file.type === "video/mp4") await validateMP4(file);
  return files;
}
