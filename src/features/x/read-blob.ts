/** Reads a Blob in workers and browsers that do not implement Blob.arrayBuffer(). */
export async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") {
    return new Uint8Array(await blob.arrayBuffer());
  }
  if (typeof FileReader !== "undefined") {
    return new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (result && typeof result !== "string") resolve(new Uint8Array(result));
        else reject(new Error("Não foi possível ler o arquivo."));
      };
      reader.onerror = () =>
        reject(reader.error ?? new Error("Não foi possível ler o arquivo."));
      reader.readAsArrayBuffer(blob);
    });
  }
  throw new Error("Não foi possível ler o arquivo.");
}
