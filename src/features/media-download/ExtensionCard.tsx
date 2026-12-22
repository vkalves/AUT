import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Puzzle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { loadFlowFolders } from "@/features/instagram-publisher/flows-api";
import { EXTENSION_VERSION, readDestination, writeDestination, type Destination } from "./extension";

export function ExtensionCard({ userId }: { userId: string }) {
  const [destination, setDestination] = useState(() => readDestination(userId));
  const folders = useQuery({
    queryKey: ["download-folders", userId], queryFn: () => loadFlowFolders(userId), retry: 1,
  });
  const change = (next: Destination) => {
    setDestination(next);
    writeDestination(userId, next);
  };
  const names = folders.data?.filter(Boolean) ?? [];
  const select = "mt-1 h-10 w-full rounded-md border bg-background px-2 text-sm";

  // Extensões só funcionam no navegador do computador.
  return (
    <section aria-labelledby="extension-title" className="hidden space-y-4 rounded-xl border bg-card p-4 sm:p-6 md:block">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 id="extension-title" className="flex items-center gap-2 text-sm font-medium"><Puzzle size={16}/>Extensão para computador</h2>
          <p className="text-xs text-muted-foreground">No TikTok, um clique salva o vídeo na biblioteca do Modo Fluxo. Nada é agendado.</p>
        </div>
        <Button asChild variant="outline" size="sm">
          <a href={`/extensions/tiktok-para-fluxo.zip?v=${EXTENSION_VERSION}`} download="tiktok-para-fluxo.zip">
            <Download className="mr-2 h-4 w-4"/>Baixar extensão
          </a>
        </Button>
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
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer text-foreground">Como instalar no Chrome ou Edge</summary>
        <ol className="mt-3 list-decimal space-y-2 pl-5 leading-relaxed">
          <li>Baixe o ZIP e extraia em uma pasta que você não vá apagar.</li>
          <li>Abra chrome://extensions (ou edge://extensions) e ative o Modo do desenvolvedor.</li>
          <li>Clique em Carregar sem compactação e escolha a pasta com o manifest.json.</li>
          <li>Fixe o ícone na barra. Com um vídeo do TikTok aberto, clique nele.</li>
        </ol>
      </details>
    </section>
  );
}
