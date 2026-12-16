import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Clipboard, Download, FolderInput, Link2, Loader2, Video, X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_VIDEO_BYTES } from "@/features/media-download/tiktok";
import { getTikTokVideo, validateMP4 } from "@/features/media-download/client";
import { addMedia, loadFlowFolders } from "@/features/instagram-publisher/flows-api";

const mb = (bytes: number) => (bytes / (1024 * 1024)).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + " MB";

export default function MediaDownloads() {
  const { user } = useAuth();
  return user ? <Downloader key={user.id} userId={user.id} /> : null;
}

function Downloader({ userId }: { userId: string }) {
  const cache = useQueryClient();
  const [input, setInput] = useState("");
  const [video, setVideo] = useState<{ file: File; url: string }>();
  const [kind, setKind] = useState<"posts" | "stories">("posts");
  const [folder, setFolder] = useState("");
  const [stage, setStage] = useState<"fetch" | "save" | "open" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [alternate, setAlternate] = useState(false);
  const [saved, setSaved] = useState(false);
  const controller = useRef<AbortController>();
  const saving = useRef(false);
  const preview = useRef<HTMLDivElement>(null);
  const folders = useQuery({
    queryKey: ["download-folders", userId], queryFn: () => loadFlowFolders(userId),
    enabled: !!video, retry: 1,
  });

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => () => { if (video) URL.revokeObjectURL(video.url); }, [video]);

  useEffect(() => {
    if (video && window.innerWidth < 640) preview.current?.scrollIntoView?.({ block: "nearest" });
  }, [video]);

  function changeLink(value: string) {
    setInput(value);
    setVideo(undefined);
    setFolder("");
    setAlternate(false);
    setError("");
    setMessage("");
    setSaved(false);
  }

  async function openMP4(file: File) {
    if (controller.current || saving.current || stage || video) return;
    if (!/\.mp4$/i.test(file.name)) return setError("Escolha um arquivo com extensão .mp4.");
    changeLink("");
    if (file.size > MAX_VIDEO_BYTES) return setError("O vídeo ultrapassa o limite de 100 MB.");
    setStage("open");
    try {
      await validateMP4(file);
      setVideo({file, url: URL.createObjectURL(file)});
    } catch { setError("Escolha um arquivo MP4 válido e completo."); }
    finally { setStage(null); }
  }

  async function prepare(provider = false) {
    if (video || stage || controller.current || saving.current || !input.trim()) return;
    const job = new AbortController();
    controller.current = job;
    const timer = window.setTimeout(() => job.abort("timeout"), 130000);
    setStage("fetch");
    setError("");
    setAlternate(false);
    setMessage(provider ? "Buscando vídeo pelo TikWM…" : "Buscando vídeo no TikTok…");
    try {
      const file = await getTikTokVideo(input.trim(), userId, job.signal, (bytes, total) => {
        setMessage(total ? `Recebendo ${mb(bytes)} de ${mb(total)}` : `Recebendo ${mb(bytes)}`);
      }, provider);
      if (!job.signal.aborted) setVideo({ file, url: URL.createObjectURL(file) });
    } catch (e) {
      if (e instanceof Error && "retryProvider" in e && e.retryProvider && !job.signal.aborted) setAlternate(true);
      if (job.signal.reason === "timeout") setError("O download demorou demais. Tente novamente.");
      else if (!job.signal.aborted) setError(e instanceof Error && !(e instanceof TypeError)
        ? e.message : "A transferência foi interrompida. Verifique a conexão e tente novamente.");
    } finally {
      clearTimeout(timer);
      controller.current = undefined;
      setMessage("");
      setStage(null);
    }
  }

  async function saveToFlow() {
    if (!video || saving.current || saved || controller.current) return;
    saving.current = true;
    setStage("save");
    setError("");
    setMessage("Preparando o vídeo…");
    try {
      const result = await addMedia([video.file], userId, kind, folder, setMessage);
      if (result.errors.length || result.ids.length !== 1) {
        throw new Error(result.errors[0]?.message || "Confira a biblioteca antes de tentar novamente.");
      }
      setSaved(true);
      void cache.invalidateQueries({ queryKey: ["ig-flows", userId] });
      void cache.invalidateQueries({ queryKey: ["avanca-access", userId] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível salvar. Confira a biblioteca.");
    } finally {
      setMessage("");
      setStage(null);
      saving.current = false;
    }
  }

  return (
    <section className="mx-auto w-full max-w-3xl space-y-6 py-6 sm:py-10" aria-label="Baixar mídias">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Baixar mídias</h1>
        <p className="text-sm text-muted-foreground">Baixe um vídeo público do TikTok ou salve na biblioteca do Modo Fluxo.</p>
      </header>
      <form className="space-y-4 rounded-xl border bg-card p-4 sm:p-6" onSubmit={event => { event.preventDefault(); void prepare(); }}>
        <label htmlFor="tiktok-link" className="flex items-center gap-2 text-sm font-medium"><Link2 size={16}/>Link do TikTok</label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input id="tiktok-link" value={input} inputMode="url" autoComplete="off" maxLength={4096}
            placeholder="https://www.tiktok.com/@perfil/video/…" disabled={!!stage}
            onChange={event => changeLink(event.target.value)} />
          {video ? <Button type="button" variant="outline" disabled={!!stage} onClick={() => changeLink("")}>
            <X className="mr-2 h-4 w-4"/>Novo vídeo
          </Button> : stage === "fetch" ?
            <Button type="button" variant="outline" onClick={() => controller.current?.abort()}>Cancelar</Button> :
            <Button type="submit" disabled={!!stage || !input.trim()}><Video className="mr-2 h-4 w-4"/>Buscar vídeo</Button>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>MP4 de até 100 MB · Use apenas vídeos que você tem autorização para baixar.</span>
          {!video && !stage && navigator.clipboard?.readText && <button type="button" className="flex items-center gap-1 text-foreground hover:underline"
            onClick={async () => {
              try {
                const text = await navigator.clipboard.readText();
                if (!controller.current && !saving.current) changeLink(text.trim());
              } catch { setError("Cole o link diretamente no campo acima."); }
            }}><Clipboard size={14}/>Colar link</button>}
        </div>
      </form>

      {!video && error && <p role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}
      {!video && !stage && <div className="space-y-4">
        {alternate && <div className="rounded-xl border bg-card p-4 space-y-3">
          <p className="text-sm">Você pode buscar o vídeo pelo TikWM. Ao continuar, seu navegador envia o link público ao serviço externo, sem credenciais da Avança.</p>
          <Button type="button" onClick={() => void prepare(true)}>Tentar pelo TikWM</Button>
        </div>}
        <label className="block space-y-2 text-sm">
          <span>Já baixou o vídeo? Abra o MP4 para enviar ao Fluxo.</span>
          <Input type="file" accept="video/mp4,.mp4" aria-label="Abrir MP4" onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void openMP4(file);
          }}/>
        </label>
      </div>}

      {video && <div ref={preview} className="grid scroll-mb-24 gap-5 rounded-xl border bg-card p-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:p-6">
        <video aria-label="Prévia do vídeo" src={video.url} className="max-h-56 sm:max-h-96 w-full self-center rounded-lg bg-black object-contain"
          controls playsInline preload="metadata" />
        <div className="flex min-w-0 flex-col justify-center gap-4">
          <div className="text-sm">
            <h2 className="break-all font-medium">{video.file.name}</h2>
            <p className="text-muted-foreground">{mb(video.file.size)}</p>
          </div>
          <Button asChild><a href={video.url} download={video.file.name}>
            <Download className="mr-2 h-4 w-4"/>Baixar no computador
          </a></Button>
          <div className="space-y-3 border-t pt-4">
            <h2 className="text-sm font-medium">Biblioteca do Modo Fluxo</h2>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="min-w-0">Categoria
                <select disabled={!!stage || saved} value={kind} className="mt-1 h-10 w-full rounded-md border bg-background px-2 text-sm"
                  onChange={event => setKind(event.target.value === "stories" ? "stories" : "posts")}>
                  <option value="posts">Posts e Reels</option><option value="stories">Stories</option>
                </select>
              </label>
              <label className="min-w-0">Pasta
                <select disabled={!!stage || saved || folders.isPending} value={folder}
                  className="mt-1 h-10 w-full rounded-md border bg-background px-2 text-sm" onChange={event => setFolder(event.target.value)}>
                  <option value="">Sem pasta</option>
                  {folders.data?.filter(Boolean).map(name => <option key={name}>{name}</option>)}
                </select>
              </label>
            </div>
            {folders.isError && <p className="text-xs">Pastas indisponíveis. <button className="underline" onClick={() => void folders.refetch()}>Tentar novamente</button></p>}
            {saved ? <div role="status" className="space-y-2 text-sm">
              <p className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-500"/>Vídeo salvo na biblioteca.</p>
              <Link to="/avanca/fluxos" className="underline underline-offset-4">Abrir Modo Fluxo</Link>
            </div> : <>
              <Button className="w-full" variant="outline" onClick={saveToFlow} disabled={!!stage || folders.isPending}>
                <FolderInput className="mr-2 h-4 w-4"/>Enviar ao Fluxo
              </Button>
              <p className="text-xs text-muted-foreground">O envio salva a mídia na biblioteca sem agendar uma publicação.</p>
            </>}
          </div>
        </div>
      </div>}
      {video && error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {message && <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin"/>{message}</p>}
    </section>
  );
}
