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
    return <CoverPreview key={src} src={src} label={label} className={className} poster={poster} posterKey={posterKey} />;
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

/** Só a capa, para o vídeo que este navegador não reproduz. */
function CoverPreview({ src, label, className, poster, posterKey }: {
  src: string; label: string; className: string; poster?: string; posterKey?: string;
}) {
  const [cover, setCover] = useState(poster);
  useEffect(() => {
    const job = new AbortController();
    if (!poster) void videoPoster(src, job.signal, posterKey).then(setCover).catch(() => {});
    return () => job.abort();
  }, [src, poster, posterKey]);

  return (
    <div className={`flex items-center justify-center overflow-hidden ${className}`}
      title="Este navegador não reproduz este formato de vídeo (HEVC). O arquivo postado não muda.">
      {cover ? <img src={cover} alt={label} className="h-full max-h-[inherit] w-full object-contain" /> : <div className="min-h-40" />}
    </div>
  );
}
