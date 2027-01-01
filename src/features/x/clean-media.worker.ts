import { canStripImageWithoutReencode } from "./image-fast-path";
import { encodePhoto } from "./photo-quality";
import { readBlobBytes } from "./read-blob";
import { stripImageMetadata, stripVideoMetadata } from "./strip-metadata";

type WorkerRequest = {
  blob: Blob;
  outputType: string;
  inputType?: string;
  image: boolean;
};

self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  try {
    if (data.image) {
      const inputType = data.inputType || data.blob.type;
      // The fast path only applies when the output format is unchanged. Avoid
      // reading the whole file before a PNG-to-JPEG decode/encode.
      if (inputType === data.outputType) {
        const bytes = await readBlobBytes(data.blob);
        if (canStripImageWithoutReencode(bytes, inputType, data.outputType)) {
          try {
            const verified = stripImageMetadata(bytes, data.outputType);
            self.postMessage({
              blob: new Blob([verified], { type: data.outputType }),
            });
            return;
          } catch {
            // Unusual but decodable image: rebuild the pixels below.
          }
        }
      }

      const image = await createImageBitmap(data.blob, {
        imageOrientation: "from-image",
      });
      try {
        if (
          !image.width ||
          !image.height ||
          image.width * image.height > 40_000_000
        )
          throw new Error("Esta foto é grande demais. Use até 40 megapixels.");
        const canvas = new OffscreenCanvas(image.width, image.height);
        try {
          const ctx = canvas.getContext("2d", { colorSpace: "srgb" });
          if (!ctx)
            throw new Error("Não foi possível preparar a foto neste navegador.");
          ctx.drawImage(image, 0, 0);
          const encoded = await encodePhoto((quality) =>
            canvas.convertToBlob({ type: data.outputType, quality }),
          );
          const verified = stripImageMetadata(
            await readBlobBytes(encoded),
            data.outputType,
          );
          self.postMessage({
            blob: new Blob([verified], { type: data.outputType }),
          });
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      } finally {
        image.close();
      }
      return;
    }

    const bytes = await readBlobBytes(data.blob);
    self.postMessage({
      blob: new Blob([stripVideoMetadata(bytes, { inPlace: true })], {
        type: data.outputType,
      }),
    });
  } catch (error) {
    self.postMessage({
      error:
        error instanceof Error
          ? error.message
          : "Não foi possível verificar a mídia limpa. Nada foi enviado.",
    });
  }
};
