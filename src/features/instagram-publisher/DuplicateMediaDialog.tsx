import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { deleteMedia } from "./flows-api";
import { scanDuplicateMedia, type DuplicateScan } from "./duplicate-media";
import { MediaPreview } from "./MediaPreview";

export function DuplicateMediaDialog({ userId, onClose, onDeleted }: {
  userId: string;
  onClose: () => void;
  onDeleted: (ids: string[]) => void;
}) {
  const [phase, setPhase] = useState<"ready" | "scanning" | "review" | "deleting" | "done">("ready");
  const [includeVisual, setIncludeVisual] = useState(false);
  const [scan, setScan] = useState<DuplicateScan | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState({ completed: 0, total: 0 });
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const controller = useRef<AbortController | null>(null);
  const busy = phase === "scanning" || phase === "deleting";
  const visualIds = new Set(scan?.visualDuplicateIds ?? []);
  const chosen = scan?.duplicates.filter((item) => selected.has(item.id)) ?? [];
  const allVisualChosen = visualIds.size > 0 && [...visualIds].every((id) => selected.has(id));
  const choose = (ids: string[], checked: boolean) => setSelected((previous) => {
    const next = new Set(previous);
    for (const id of ids) { if (checked) next.add(id); else next.delete(id); }
    return next;
  });

  async function analyze() {
    setPhase("scanning"); setError(""); setMessage(""); setScan(null); setProgress({ completed: 0, total: 0 });
    const active = new AbortController(); controller.current = active;
    try {
      const found = await scanDuplicateMedia(userId, {
        signal: active.signal,
        onProgress: (completed, total) => setProgress({ completed, total }),
        ...(includeVisual ? { includeVisual: true } : {}),
      });
      // Identical files start selected. A visual match is an estimate, so it waits
      // for the person to compare the two previews.
      const estimates = new Set(found.visualDuplicateIds ?? []);
      setSelected(new Set(found.duplicates.filter((item) => !estimates.has(item.id)).map((item) => item.id)));
      setScan(found);
      setPhase("review");
    } catch (failure) {
      if (active.signal.aborted) setMessage("Análise cancelada. Nenhum arquivo foi excluído.");
      else setError(failure instanceof Error ? failure.message : "Não foi possível analisar a biblioteca.");
      setPhase("ready");
    } finally { controller.current = null; }
  }

  async function remove() {
    if (!scan || busy || !chosen.length) return;
    setPhase("deleting"); setError(""); setProgress({ completed: 0, total: chosen.length });
    const deleted: string[] = []; const failures: string[] = [];
    for (const [index, item] of chosen.entries()) {
      try {
        // Recheck references immediately before each deletion using the same
        // protection as manual deletion; newly used media must be preserved.
        await deleteMedia(item.id, item.url, userId);
        deleted.push(item.id);
      } catch (failure) { failures.push(failure instanceof Error ? failure.message : "Não foi possível excluir esta mídia."); }
      setProgress({ completed: index + 1, total: chosen.length });
    }
    if (deleted.length) onDeleted(deleted);
    setMessage(`${deleted.length} arquivo(s) repetido(s) removido(s).`);
    if (failures.length) setError(`${failures.length} arquivo(s) não foram removidos. ${failures[0]}`);
    setPhase("done");
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto">
      <DialogHeader><DialogTitle>Remover arquivos repetidos</DialogTitle>
        <DialogDescription>Analisa toda a sua biblioteca, incluindo todas as pastas, posts, stories e capas. Compara o conteúdo exato dos arquivos e, se ativado, também detecta mídias visualmente iguais. Mídias em uso serão preservadas.</DialogDescription>
      </DialogHeader>
      <p className="text-sm text-muted-foreground">A análise baixa um arquivo por vez e pode demorar em bibliotecas grandes.</p>
      <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/80 bg-secondary/30 p-3 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4 shrink-0"
          checked={includeVisual}
          disabled={busy}
          onChange={(e) => setIncludeVisual(e.target.checked)}
        />
        <span className="space-y-0.5">
          <span className="block font-medium text-foreground">Detectar também mídias visualmente iguais (hash perceptual)</span>
          <span className="block text-xs text-muted-foreground">Encontra vídeos e imagens repetidos mesmo quando foram baixados novamente ou recompressados com tamanho diferente. É uma estimativa: compare as prévias e marque o que quer apagar.</span>
        </span>
      </label>
      {phase === "scanning" && <p role="status">{progress.total ? `Analisando arquivos: ${progress.completed} de ${progress.total}. Verificando também o uso nos fluxos…` : "Carregando biblioteca…"}</p>}
      {phase === "deleting" && <p role="status">Removendo repetidos: {progress.completed} de {progress.total}</p>}
      {phase === "review" && scan && <div className="space-y-2 text-sm">
        <p>{scan.total} arquivo(s) analisado(s). {scan.groups} grupo(s) com conteúdo repetido.</p>
        <p>{scan.duplicates.length} cópia(s) repetida(s) podem ser excluídas. {scan.protected} cópia(s) adicional(is) em uso serão preservadas.</p>
        {scan.failures.length > 0 && <p role="alert">{scan.failures.length} arquivo(s) ou grupo(s) não puderam ser verificados e foram preservados. {scan.failures[0].message}</p>}
        {!!scan.duplicates.length && <>
          <p>A exclusão é permanente. As cópias podem estar em pastas diferentes e ter legendas distintas. A cópia em uso será mantida; se nenhuma estiver em uso, será mantida a mais antiga.</p>
          {visualIds.size > 0 && <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={allVisualChosen} disabled={busy} onChange={(e) => choose([...visualIds], e.target.checked)} />
            Marcar todas as visualmente iguais ({visualIds.size})
          </label>}
          <ul aria-label="Cópias repetidas para excluir" className="max-h-80 overflow-y-auto rounded border p-2">
            {scan.duplicates.map((item) => {
              const keeper = scan.keepers?.[item.id];
              const name = `${item.folder || "Sem pasta"} · ${item.kind === "cover" ? "Capa" : item.kind === "stories" ? "Story" : "Post"} · ${item.caption || "Sem legenda"}`;
              return (
                <li key={item.id} className="flex items-start gap-2 border-b py-2 last:border-0">
                  <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" aria-label={`Excluir ${name}`} checked={selected.has(item.id)} disabled={busy} onChange={(e) => choose([item.id], e.target.checked)} />
                  {[{ media: item, role: "Apagar" }, ...(keeper ? [{ media: keeper, role: "Manter" }] : [])].map(({ media, role }) => (
                    <figure key={role} className="w-16 shrink-0 text-center text-[11px] text-muted-foreground">
                      <div className="aspect-square overflow-hidden rounded"><MediaPreview minimal url={media.url} label={`${role}: ${media.caption || "sem legenda"}`} /></div>
                      <figcaption>{role}</figcaption>
                    </figure>
                  ))}
                  <span className="min-w-0 flex-1 break-words">
                    {name}
                    {visualIds.has(item.id) && (
                      <span className="mt-1 block w-fit rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-400">
                        Visualmente igual
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </>}
      </div>}
      {message && <p role="status">{message}</p>}{error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {phase === "scanning" && <Button variant="outline" onClick={() => controller.current?.abort()}>Cancelar análise</Button>}
        {!busy && <Button variant="outline" onClick={onClose}>Fechar</Button>}
        {!busy && <Button onClick={() => void analyze()}>{phase === "ready" ? "Analisar biblioteca" : "Analisar novamente"}</Button>}
        {phase === "review" && !!scan?.duplicates.length && <Button variant="destructive" disabled={!chosen.length} onClick={() => void remove()}>Excluir {chosen.length} cópia(s) repetida(s)</Button>}
      </div>
    </DialogContent>
  </Dialog>;
}
