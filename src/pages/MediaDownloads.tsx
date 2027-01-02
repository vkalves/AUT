import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Clipboard, Download, FolderInput, Link2, Loader2, Video, X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getTikTokVideo } from "@/features/media-download/client";
import { getInstagramMedia } from "@/features/media-download/instagram-client";
import { isInstagramLink } from "@/features/media-download/links";
import { HD_MESSAGE } from "@/features/media-download/tiktok";
import { ExtensionCard } from "@/features/media-download/ExtensionCard";
import { SendQueue } from "@/features/media-download/SendQueue";
import { connectExtension, warmUpCleaner } from "@/features/media-download/send-queue";
import { ContentFeedDiscovery } from "@/features/media-download/ContentFeedDiscovery";
import { VideoPreview } from "@/features/instagram-publisher/VideoPreview";
import { addMedia, loadFlowFolders } from "@/features/instagram-publisher/flows-api";

const mb = (bytes: number) => (bytes / (1024 * 1024)).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + " MB";
type Found = { file: File; url: string };
const isPhoto = (file: File) => file.type.startsWith("image/");

function Preview({ file, url, number, className }: Found & { number?: number; className: string }) {
  if (isPhoto(file)) return <img src={url} alt={number ? `Prévia do arquivo ${number}` : "Prévia da foto"} className={className} />;
  return <VideoPreview label={number ? `Prévia do arquivo ${number}` : "Prévia do vídeo"} src={url} className={className}
    visible eager={!number} muted={false} />;
}

export default function MediaDownloads() {
  const { user } = useAuth();
  return user ? <Downloader key={user.id} userId={user.id} /> : null;
}

function Downloader({ userId }: { userId: string }) {
  const cache = useQueryClient();
  const [input, setInput] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  /** Itens de um carrossel já salvos: numa nova tentativa não entram outra vez. */
  const sent = useRef(new Set<number>());
  const [kind, setKind] = useState<"posts" | "stories">("posts");
  const [folder, setFolder] = useState("");
  const [stage, setStage] = useState<"fetch" | "save" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  /** Lado menor da imagem, como 576, quando o vídeo tem menos que 1080p. */
  const [pixels, setPixels] = useState(0);
  const controller = useRef<AbortController>();
  const saving = useRef(false);
  const preview = useRef<HTMLDivElement>(null);
  const folders = useQuery({
    queryKey: ["download-folders", userId], queryFn: () => loadFlowFolders(userId),
    enabled: found.length > 0, retry: 1,
  });

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    // Na aba de envio, o motor de limpeza começa a carregar antes de o link chegar.
    if (window.location.hash === "#extensao") warmUpCleaner();
    connectExtension(userId, cache);
  }, [userId, cache]);
  useEffect(() => () => found.forEach(item => URL.revokeObjectURL(item.url)), [found]);

  useEffect(() => {
    if (found.length && window.innerWidth < 640) preview.current?.scrollIntoView?.({ block: "nearest" });
  }, [found]);

  function changeLink(value: string) {
    setInput(value);
    setFound([]);
    sent.current.clear();
    setFolder("");
    setError("");
    setMessage("");
    setSaved(false);
  }

  async function prepare(smaller = false) {
    if (found.length || stage || controller.current || saving.current || !input.trim()) return;
    const job = new AbortController();
    controller.current = job;
    const timer = window.setTimeout(() => job.abort("timeout"), 130000);
    setStage("fetch");
    setError("");
    setPixels(0);
    const instagram = isInstagramLink(input);
    setMessage(instagram ? "Buscando no Instagram…" : "Buscando vídeo pelo TikWM…");
    try {
      const files = instagram
        ? await getInstagramMedia(input.trim(), job.signal)
        : [await getTikTokVideo(input.trim(), userId, job.signal, (bytes, total) => {
          setMessage(total ? `Recebendo ${mb(bytes)} de ${mb(total)}` : `Recebendo ${mb(bytes)}`);
        }, { smaller, onSmaller: setPixels })];
      if (!job.signal.aborted) setFound(files.map(file => ({ file, url: URL.createObjectURL(file) })));
    } catch (e) {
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
    if (!found.length || saving.current || saved || controller.current) return;
    saving.current = true;
    setStage("save");
    setError("");
    setMessage("Preparando…");
    try {
      const pending = found.flatMap(({ file }, part) => sent.current.has(part) ? [] : [{ file, part }]);
      const result = await addMedia(pending.map(entry => entry.file), userId, kind, folder, setMessage,
        { onItem: state => { if (state.status === "done") sent.current.add(pending[state.index].part); } });
      void cache.invalidateQueries({ queryKey: ["ig-flows", userId] });
      void cache.invalidateQueries({ queryKey: ["avanca-access", userId] });
      if (result.errors.length || result.ids.length !== pending.length) {
        const reason = result.errors[0]?.message || "Confira a biblioteca antes de tentar novamente.";
        throw new Error(found.length > 1 ? `${sent.current.size} de ${found.length} salvos. ${reason}` : reason);
      }
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível salvar. Confira a biblioteca.");
    } finally {
      setMessage("");
      setStage(null);
      saving.current = false;
    }
  }

  /** Um de cada vez: cliques no mesmo instante fazem o navegador guardar só o primeiro. */
  function downloadAll() {
    found.forEach((item, index) => window.setTimeout(() => {
      Object.assign(document.createElement("a"), { href: item.url, download: item.file.name }).click();
    }, index * 300));
  }

  const single = found.length === 1 ? found[0] : undefined;
  /** A aba aberta pela extensão mostra a fila de envios primeiro. */
  const fromExtension = window.location.hash === "#extensao";
  const queue = <div className="ws-stack"><SendQueue userId={userId} /></div>;

  return (
    <section className="ws-page" aria-label="Baixar mídias">
      <header className="ws-head">
        <h1>Baixar mídias</h1>
      </header>
      <div className="ws-even ws-fill">
      {fromExtension && queue}
      <div className="ws-stack">
      <form className="ws-card space-y-4" onSubmit={event => { event.preventDefault(); void prepare(); }}>
        <label htmlFor="tiktok-link" className="text-sm font-medium">Link do TikTok ou do Instagram</label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input id="tiktok-link" value={input} inputMode="url" autoComplete="off" maxLength={4096}
            placeholder="Cole o link do vídeo, foto ou carrossel" disabled={!!stage}
            onChange={event => changeLink(event.target.value)} />
          {found.length ? <Button type="button" variant="outline" disabled={!!stage} onClick={() => changeLink("")}>
            <X className="mr-2 h-4 w-4"/>Novo link
          </Button> : stage === "fetch" ?
            <Button type="button" variant="outline" onClick={() => controller.current?.abort()}>Cancelar</Button> :
            <Button type="submit" disabled={!!stage || !input.trim()}><Video className="mr-2 h-4 w-4"/>
              {isInstagramLink(input) ? "Buscar no Instagram" : "Buscar pelo TikWM"}
            </Button>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>Só o que você tem autorização para baixar · até 100 MB.</span>
          {!found.length && !stage && navigator.clipboard?.readText && <button type="button" className="flex items-center gap-1 text-foreground hover:underline"
            onClick={async () => {
              try {
                const text = await navigator.clipboard.readText();
                if (!controller.current && !saving.current) changeLink(text.trim());
              } catch { setError("Cole o link diretamente no campo acima."); }
            }}><Clipboard size={14}/>Colar link</button>}
        </div>
      </form>

      {!found.length && error && <p role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">{error}
        {error === HD_MESSAGE && <button type="button" className="mt-2 block text-foreground underline" onClick={() => void prepare(true)}>Buscar a versão menor</button>}
      </p>}
      {found.length > 0 && <div ref={preview} className="ws-card grid scroll-mb-24 gap-5 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        {single ? <Preview file={single.file} url={single.url} className="max-h-56 sm:max-h-96 w-full self-center rounded-lg bg-black object-contain" />
          : <ul aria-label="Arquivos da publicação" className="grid max-h-96 grid-cols-3 content-start gap-2 overflow-y-auto sm:grid-cols-2">
            {found.map((item, index) => <li key={item.url} className="relative">
              <Preview file={item.file} url={item.url} number={index + 1} className="aspect-square w-full rounded-md bg-black object-cover" />
              <a href={item.url} download={item.file.name} aria-label={`Baixar arquivo ${index + 1}`}
                className="absolute right-1 top-1 rounded-md bg-black/70 p-1.5 text-white"><Download size={14}/></a>
            </li>)}
          </ul>}
        <div className="flex min-w-0 flex-col justify-center gap-4">
          <div className="text-sm">
            <h2 className="break-all font-medium">{single ? single.file.name : `${found.length} arquivos`}</h2>
            <p className="text-muted-foreground">{mb(found.reduce((total, item) => total + item.file.size, 0))}</p>
            {pixels > 0 && <p className="text-muted-foreground">Qualidade {pixels}p, menor que 1080p.</p>}
          </div>
          {single ? <Button asChild><a href={single.url} download={single.file.name}>
            <Download className="mr-2 h-4 w-4"/>Baixar no computador
          </a></Button> : <Button type="button" onClick={downloadAll}>
            <Download className="mr-2 h-4 w-4"/>Baixar tudo no computador
          </Button>}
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
              <p className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-500"/>
                {!single ? `${found.length} arquivos salvos na biblioteca.` : isPhoto(single.file) ? "Foto salva na biblioteca." : "Vídeo salvo na biblioteca."}
              </p>
              <Link to="/avanca/fluxos" className="underline underline-offset-4">Abrir Modo Fluxo</Link>
            </div> : <>
              <Button className="w-full" variant="outline" onClick={saveToFlow} disabled={!!stage || folders.isPending}>
                <FolderInput className="mr-2 h-4 w-4"/>Enviar ao Fluxo
              </Button>
              <p className="text-xs text-muted-foreground">Só salva na biblioteca, sem agendar.</p>
            </>}
          </div>
        </div>
      </div>}
      {found.length > 0 && error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {message && <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin"/>{message}</p>}
      <ExtensionCard />
      </div>
      {!fromExtension && queue}
      </div>
      <ContentFeedDiscovery userId={userId} onPickTikTokUrl={(picked) => changeLink(picked)} />
    </section>
  );
}
