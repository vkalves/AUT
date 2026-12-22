import { importReelFile } from "@/features/instagram-publisher/reel-import";
import { validateMP4 } from "./client";
import { instagramLinkErrors, parseInstagramLink } from "./instagram";

export const ONLY_VIDEOS = "Do Instagram só dá para baixar vídeos; fotos e carrosséis ainda não.";

/** O vídeo de um Reel público, pela mesma importação do Modo Fluxo (servidor, sem a conta de ninguém). */
export async function getInstagramVideo(input: string, signal: AbortSignal): Promise<File> {
  let link;
  try { link = parseInstagramLink(input); }
  catch (error) { throw new Error(instagramLinkErrors[(error as Error).message] ?? instagramLinkErrors.invalid_link); }
  // A importação não aceita cancelamento: quem desiste só deixa de esperar.
  const cancelled = new Promise<never>((_, reject) => {
    const stop = () => reject(new Error("cancelado"));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  try {
    const file = await Promise.race([cancelled, importReelFile(`https://www.instagram.com/reel/${link.code}/`)]);
    await validateMP4(file);
    return file;
  } catch (error) {
    // Um link /p/ pode ser uma foto: dizer isso em vez de só "indisponível".
    if (!signal.aborted && link.url.includes("/p/") && error instanceof Error) {
      throw new Error(`${error.message} ${ONLY_VIDEOS}`);
    }
    throw error;
  }
}
