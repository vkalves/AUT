import { useEffect, useRef, useState } from "react";
import { videoPoster } from "./video-poster";

export function VideoPreview({
  src,
  visible,
  label,
  className,
  controls = true,
  muted = true,
  poster,
  posterKey,
  onError,
}: {
  src: string;
  visible: boolean;
  label: string;
  className: string;
  controls?: boolean;
  muted?: boolean;
  poster?: string;
  posterKey?: string;
  onError?: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [undecodable, setUndecodable] = useState<string | null>(null);
  useEffect(() => {
    if (!visible && ref.current) {
      ref.current.pause();
      ref.current.load();
    }
  }, [visible]);
  if (undecodable === src) {
    return <ConvertedPreview key={src} src={src} label={label} className={className} controls={controls}
      muted={muted} poster={poster} posterKey={posterKey} />;
  }
  return (
    <video
      ref={ref}
      src={visible ? src : undefined}
      poster={poster}
      controls={controls}
      muted={muted}
      playsInline
      preload={visible ? "auto" : "none"}
      aria-label={label}
      onError={onError}
      onLoadedMetadata={(event) => {
        const video = event.currentTarget;
        // Sem decodificador para a imagem (HEVC), o navegador toca só o som e não avisa.
        if (!video.videoWidth) return setUndecodable(src);
        if (video.duration > 0.1) video.currentTime = 0.1;
      }}
      className={className}
    />
  );
}

/** Mostra a capa e, a pedido, uma cópia leve só para assistir. O arquivo da biblioteca não muda. */
function ConvertedPreview({ src, label, className, controls, muted, poster, posterKey }: {
  src: string; label: string; className: string; controls: boolean; muted: boolean; poster?: string; posterKey?: string;
}) {
  const [cover, setCover] = useState(poster);
  const [copy, setCopy] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const active = useRef(true);

  useEffect(() => {
    active.current = true;
    const job = new AbortController();
    if (!poster) void videoPoster(src, job.signal, posterKey).then(setCover).catch(() => {});
    return () => {
      active.current = false;
      job.abort();
    };
  }, [src, poster, posterKey]);
  useEffect(() => () => { if (copy) URL.revokeObjectURL(copy); }, [copy]);

  async function convert() {
    setFailed(false);
    setProgress(0);
    try {
      const response = await fetch(src, { credentials: "omit" });
      if (!response.ok) throw new Error("unavailable");
      const bytes = new Uint8Array(await response.arrayBuffer());
      const { previewCopy } = await import("@/features/x/clean-video");
      if (!active.current) return;
      const light = await previewCopy(bytes, (percent) => { if (active.current) setProgress(percent); });
      if (active.current) setCopy(URL.createObjectURL(new Blob([light], { type: "video/mp4" })));
    } catch {
      if (active.current) setFailed(true);
    } finally {
      if (active.current) setProgress(null);
    }
  }

  if (copy) return <video src={copy} poster={cover} controls={controls} muted={muted} playsInline autoPlay aria-label={label} className={className} />;
  return (
    <div className={`relative flex items-center justify-center overflow-hidden ${className}`}>
      {cover ? <img src={cover} alt={label} className="h-full max-h-[inherit] w-full object-contain" /> : <div className="min-h-40" />}
      {controls && (
        <button type="button" disabled={progress !== null} onClick={() => void convert()}
          title="Este navegador não reproduz HEVC. A cópia leve é só para assistir aqui; o arquivo postado não muda."
          className="absolute bottom-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/80 px-4 py-2 text-xs text-white">
          {progress !== null ? `Preparando prévia… ${progress}%` : failed ? "Não foi possível. Tentar de novo" : "Assistir prévia"}
        </button>
      )}
    </div>
  );
}
