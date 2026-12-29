import { useMemo, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { addFlowMedia, addMedia, type Flow, type Media } from "./flows-api";
import { MediaPreview } from "./MediaPreview";
import { mediaFolderNames } from "./media-folders";
import { mediaLabel } from "./media-label";

type Props = {
  flow: Flow;
  userId: string;
  library: Media[];
  onClose: () => void;
  onUploaded: (items: Media[]) => void;
  onChanged: () => void;
};

export function AppendFlowMediaDialog({ flow, userId, library, onClose, onUploaded, onChanged }: Props) {
  const [selected, setSelected] = useState<string[]>([]);
  const [folder, setFolder] = useState("*");
  const [showSelected, setShowSelected] = useState(false);
  const [limit, setLimit] = useState(36);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const lock = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const cfg = flow.settings;
  const videoOnly = cfg.kind === "posts" && (cfg.trialReels || cfg.format === "Reel");
  const photoOnly = !videoOnly && cfg.kind === "posts" && cfg.format === "Feed";
  const available = useMemo(() => {
    const existing = new Set(cfg.mediaIds);
    return library.filter(item => !item.retired && item.kind === cfg.kind && !existing.has(item.id)
      && (videoOnly ? /\.mp4$/i : photoOnly ? /\.jpe?g$/i : /\.(mp4|jpe?g)$/i).test(item.url));
  }, [library, cfg, videoOnly, photoOnly]);
  const folders = [...(available.some(m => !m.folder) ? [""] : []), ...mediaFolderNames([], available)];
  const byId = new Map(available.map(item => [item.id, item]));
  const filtered = folder === "*" ? available : available.filter(m => m.folder === folder);
  const visible = showSelected
    ? selected.flatMap(id => byId.get(id) ?? [])
    : filtered;
  const positions = new Map(selected.map((id,i) => [id, i+1]));
  const busy = !!progress;
  const active = flow.state === "active";

  async function upload(files: File[]) {
    if (!files.length || lock.current || !active) return;
    if (files.some(file => videoOnly ? !/\.mp4$/i.test(file.name)
      : photoOnly ? !/\.(jpe?g|png)$/i.test(file.name) : !/\.(mp4|jpe?g|png)$/i.test(file.name))) {
      setError("Selecione apenas arquivos compatíveis com o formato do fluxo.");
      return;
    }
    lock.current = true;
    setError("");
    setProgress("Enviando arquivos…");
    try {
      const items: Media[] = [];
      const result = await addMedia(files, userId, cfg.kind, folder === "*" ? "" : folder,
        setProgress, { onSaved: item => items.push(item) });
      onUploaded(items);
      if (result.ids.length) {
        setLimit(36);
        setShowSelected(true);
      }
      setSelected(previous => [...new Set([...previous, ...result.ids])]);
      if (result.errors.length) {
        const first = result.errors[0];
        setError(`${result.errors.length} arquivo(s) com falha. ${first.name} — ${first.message}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha ao enviar os arquivos.");
    } finally {
      lock.current = false;
      setProgress("");
    }
  }

  async function submit() {
    if (lock.current || !selected.length || !active) return;
    if (selected.some(id => !byId.has(id))) {
      setSelected(previous => previous.filter(id => byId.has(id)));
      setError("A biblioteca ou o fluxo mudou. Revise as mídias restantes antes de confirmar.");
      return;
    }
    lock.current = true;
    setProgress("Adicionando à fila…");
    setError("");
    try {
      const result = await addFlowMedia(flow.id, selected);
      if (result.added) {
        toast.success(`${result.added} mídia(s) adicionada(s) · ${result.queued} publicação(ões) agendada(s).` +
          (result.skipped ? ` ${result.skipped} horário(s) de entrada pulado(s).` : ""));
      } else toast.info("Essas mídias já fazem parte do fluxo.");
      onClose();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Confira a fila antes de tentar novamente.");
      onChanged();
    } finally {
      lock.current = false;
      setProgress("");
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !lock.current) onClose(); }}>
    <DialogContent className="max-w-2xl">
      <DialogHeader>
        <DialogTitle>Adicionar mídias ao fluxo</DialogTitle>
        <DialogDescription className="break-words">
          {flow.name || "Campanha sem nome"} · {cfg.accountIds.length} conta(s) · {videoOnly ? "Vídeos MP4" : photoOnly ? "Fotos" : "Fotos e vídeos MP4"}
        </DialogDescription>
      </DialogHeader>
      <p className="text-sm text-muted-foreground">
        As mídias entram no fim da fila, nos próximos horários do fluxo.
        {cfg.distribution === "split" ? " O fluxo divide os arquivos entre as contas." : " Cada conta recebe as mídias elegíveis."}
        {cfg.random ? " A ordem é aleatória." : " A ordem segue a seleção."}
        {cfg.avoidReuse && " O fluxo ignora mídias já usadas ou reservadas na mesma conta."}
        {cfg.repeat === "loop" && " As novas mídias também participam dos próximos ciclos."}
      </p>
      <div className="flex flex-wrap gap-2">
        <select aria-label="Pasta da biblioteca" className="min-w-0 flex-1 rounded-md border bg-background px-2 text-sm"
          value={folder} disabled={busy} onChange={e => { setFolder(e.target.value); setShowSelected(false); setLimit(36); }}>
          <option value="*">Todas as pastas</option>
          {folders.map(name => <option key={name} value={name}>{name || "Sem pasta"} ({available.filter(m => m.folder === name).length})</option>)}
        </select>
        <input ref={fileInput} hidden multiple type="file" aria-label="Novos arquivos para o fluxo"
          accept={videoOnly ? "video/mp4" : photoOnly ? "image/jpeg,image/png" : "image/jpeg,image/png,video/mp4"}
          disabled={busy || !active} onChange={e => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            void upload(files);
          }}/>
        <Button variant="outline" disabled={busy || !active} onClick={() => fileInput.current?.click()}>
          <Upload size={15} className="mr-2"/>Enviar arquivos
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
        <Button size="sm" variant="outline" aria-pressed={showSelected} disabled={busy || (!selected.length && !showSelected)}
          onClick={() => { setShowSelected(!showSelected); setLimit(36); }}>
          {showSelected ? "Ver biblioteca" : `Ver seleção (${selected.length})`}
        </Button>
        {!showSelected && <Button size="sm" variant="ghost" disabled={busy || !visible.length} onClick={() =>
          setSelected(prev => [...new Set([...prev,...visible.map(m => m.id)])])}>
          Selecionar todas ({visible.length})
        </Button>}
        <Button size="sm" variant="ghost" disabled={busy || !selected.length} onClick={() => { setSelected([]); setShowSelected(false); }}>Limpar</Button>
      </div>
      <div className="grid max-h-[38vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-5">
        {!visible.length && <p className="col-span-full py-4 text-center text-sm text-muted-foreground">
          {showSelected ? "Seleção vazia. Volte à biblioteca para escolher arquivos." : "Envie arquivos ou escolha outra pasta para encontrar mídias compatíveis."}
        </p>}
        {visible.slice(0,limit).map(item => {
          const label = mediaLabel(item);
          return <button key={item.id} type="button" disabled={busy || !active} aria-pressed={positions.has(item.id)}
            aria-label={label} title={label} className="relative min-w-0 overflow-hidden rounded-lg border-2 border-transparent aria-pressed:border-primary"
            onClick={() => setSelected(prev => prev.includes(item.id) ? prev.filter(id => id !== item.id) : [...prev,item.id])}>
            <div className="aspect-square"><MediaPreview minimal url={item.url} label={label}/></div>
            <span className="block truncate px-1 py-1 text-xs">{label}</span>
            {positions.has(item.id) && <span className="absolute left-1 top-1 rounded-full bg-primary px-2 text-xs text-primary-foreground">{positions.get(item.id)}</span>}
          </button>;
        })}
        {visible.length > limit && <Button className="col-span-full" variant="ghost" onClick={() => setLimit(n => n+36)}>Ver mais</Button>}
      </div>
      {!active && <p role="alert">Este fluxo deixou de estar ativo.</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {progress && <p role="status" className="text-sm break-words">{progress}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={busy} onClick={onClose}>Cancelar</Button>
        <Button disabled={!selected.length || busy || !active} onClick={submit}>
          {busy ? "Aguarde…" : `Adicionar à fila (${selected.length})`}
        </Button>
      </div>
    </DialogContent>
  </Dialog>;
}
