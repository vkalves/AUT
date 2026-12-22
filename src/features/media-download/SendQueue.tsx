import { useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, Clock, ListPlus, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { loadFlowFolders } from "@/features/instagram-publisher/flows-api";
import { readDestination, writeDestination, type Destination } from "./extension";
import { clearFinished, enqueue, retrySend, sendQueue, subscribeSendQueue, type SendItem } from "./send-queue";
import { extractMediaLinks } from "./links";

/** "@perfil · …123456" para um link comum; o endereço curto para os outros. */
function shortName(link: string) {
  const video = link.match(/\/@([\w.-]+)\/video\/(\d+)/);
  return video ? `@${video[1]} · …${video[2].slice(-6)}` : link.replace(/^https:\/\/(www\.)?/, "").replace(/\/$/, "");
}

const icons: Record<SendItem["status"], JSX.Element> = {
  waiting: <Clock aria-label="Na fila" className="h-4 w-4 shrink-0 text-muted-foreground"/>,
  working: <Loader2 aria-label="Enviando" className="h-4 w-4 shrink-0 animate-spin"/>,
  done: <CheckCircle2 aria-label="Salvo" className="h-4 w-4 shrink-0 text-emerald-500"/>,
  error: <AlertCircle aria-label="Falhou" className="h-4 w-4 shrink-0 text-destructive"/>,
};

export function SendQueue({ userId }: { userId: string }) {
  const cache = useQueryClient();
  const items = useSyncExternalStore(subscribeSendQueue, sendQueue);
  const [text, setText] = useState("");
  const [destination, setDestination] = useState(() => readDestination(userId));
  const folders = useQuery({
    queryKey: ["download-folders", userId], queryFn: () => loadFlowFolders(userId), retry: 1,
  });
  const change = (next: Destination) => {
    setDestination(next);
    writeDestination(userId, next);
  };
  const names = folders.data?.filter(Boolean) ?? [];
  const links = extractMediaLinks(text);
  const done = items.filter(item => item.status === "done").length;
  const failed = items.filter(item => item.status === "error").length;
  const select = "mt-1 h-10 w-full rounded-md border bg-background px-2 text-sm";

  return (
    <section aria-labelledby="batch-title" className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
      <div className="space-y-1">
        <h2 id="batch-title" className="flex items-center gap-2 text-sm font-medium"><ListPlus size={16}/>Vários de uma vez</h2>
        <p className="text-xs text-muted-foreground">Os vídeos vão direto para a biblioteca do Modo Fluxo, com os metadados limpos. A categoria e a pasta valem também para a extensão.</p>
      </div>
      <div className="grid grid-cols-2 gap-3 text-xs">
        <label className="min-w-0">Categoria dos envios
          <select className={select} value={destination.kind}
            onChange={event => change({ ...destination, kind: event.target.value === "stories" ? "stories" : "posts" })}>
            <option value="posts">Posts e Reels</option><option value="stories">Stories</option>
          </select>
        </label>
        <label className="min-w-0">Pasta dos envios
          <select className={select} disabled={folders.isPending}
            value={names.includes(destination.folder) ? destination.folder : ""}
            onChange={event => change({ ...destination, folder: event.target.value })}>
            <option value="">Sem pasta</option>
            {names.map(name => <option key={name}>{name}</option>)}
          </select>
        </label>
      </div>
      <form className="space-y-2" onSubmit={event => {
        event.preventDefault();
        enqueue(userId, cache, links.map(link => ({ link })));
        setText("");
      }}>
        <Textarea aria-label="Vários links" rows={3} value={text} placeholder="Cole vários links do TikTok ou Reels do Instagram, um por linha"
          onChange={event => setText(event.target.value)} />
        <Button type="submit" variant="outline" className="w-full sm:w-auto" disabled={!links.length}>
          {links.length > 1 ? `Enviar ${links.length} links` : links.length ? "Enviar 1 link" : "Enviar links"}
        </Button>
      </form>
      {items.length > 0 && <div className="space-y-2 border-t pt-3">
        <div className="flex items-center justify-between gap-2 text-xs">
          <p role="status">{done} de {items.length} salvos{failed > 0 && ` · ${failed} com erro`}</p>
          {done + failed > 0 && <button type="button" className="hover:underline" onClick={clearFinished}>Limpar concluídos</button>}
        </div>
        <ul aria-label="Fila de envio" className="max-h-72 divide-y overflow-y-auto">
          {items.map(item => <li key={item.key} className="flex items-center gap-3 py-2 text-xs">
            {icons[item.status]}
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{shortName(item.link)}</p>
              <p className={item.status === "error" ? "text-destructive" : "text-muted-foreground"}>{item.detail}</p>
            </div>
            {item.status === "error" && <button type="button" className="shrink-0 underline" onClick={() => retrySend(item.key)}>Tentar de novo</button>}
          </li>)}
        </ul>
      </div>}
    </section>
  );
}
