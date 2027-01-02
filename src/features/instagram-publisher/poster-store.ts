/** Library covers kept in this browser, so each video is decoded only once. */
const STORE = "avanca-capas-v1";
const address = (key: string) => `/__capas/${encodeURIComponent(key)}`;
// Only library files: signed and local addresses change on every visit.
const lasting = (key: string) => typeof caches !== "undefined" && key.includes("storage://");

export async function storedPoster(key: string): Promise<string | null> {
  if (!lasting(key)) return null;
  try {
    const hit = await (await caches.open(STORE)).match(address(key));
    return hit ? await hit.text() : null;
  } catch {
    return null;
  }
}

export function storePoster(key: string, dataUrl: string) {
  if (!lasting(key)) return;
  void caches.open(STORE)
    .then((store) => store.put(address(key), new Response(dataUrl)))
    .catch(() => { /* Private window or no space: the cover is made again. */ });
}
