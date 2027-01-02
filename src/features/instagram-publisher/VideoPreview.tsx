import { useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";
import { videoPoster } from "./video-poster";

export function VideoPreview({
  src,
  visible,
  label,
  className,
  controls = true,
  muted = true,
  eager = false,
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
  /** Em destaque na tela: já vai preparando o vídeo, sem esperar o clique. */
  eager?: boolean;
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
    return <StreamedPreview key={src} src={src} label={label} className={className} controls={controls} muted={muted}
      eager={eager} poster={poster} posterKey={posterKey} />;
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

/** O vídeo que o navegador não reproduz toca numa cópia leve, feita enquanto toca. O arquivo da biblioteca não muda. */
function StreamedPreview({ src, label, className, controls, muted, eager, poster, posterKey }: {
  src: string; label: string; className: string; controls: boolean; muted: boolean; eager: boolean; poster?: string; posterKey?: string;
}) {
  const [cover, setCover] = useState(poster);
  const [started, setStarted] = useState(eager);
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const job = new AbortController();
    if (!poster) void videoPoster(src, job.signal, posterKey).then(setCover).catch(() => {});
    return () => job.abort();
  }, [src, poster, posterKey]);
  useEffect(() => {
    const video = ref.current;
    if (!started || failed || !video) return;
    const job = new AbortController();
    void import("@/features/x/preview-stream")
      .then(({ streamPreview }) => job.signal.aborted ? undefined : streamPreview(video, src, job.signal))
      .catch(() => { if (!job.signal.aborted) setFailed(true); });
    return () => job.abort();
  }, [src, started, failed]);

  if (started && !failed) {
    return <video ref={ref} poster={cover} controls={controls} muted={muted} autoPlay={!eager} playsInline
      aria-label={label} className={className} onError={() => setFailed(true)} />;
  }
  return (
    <div className={`relative flex items-center justify-center overflow-hidden ${className}`}
      title={failed ? "Este navegador não conseguiu tocar o vídeo. O arquivo postado não muda." : undefined}>
      {cover ? <img src={cover} alt={label} className="h-full max-h-[inherit] w-full object-contain" /> : <div className="min-h-40" />}
      {controls && !failed && <button type="button" aria-label="Reproduzir prévia" onClick={() => setStarted(true)}
        className="absolute inset-0 m-auto flex h-12 w-12 items-center justify-center rounded-full bg-black/70 text-white">
        <Play className="h-5 w-5 fill-current" />
      </button>}
    </div>
  );
}
