import { Download, Puzzle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EXTENSION_VERSION } from "./extension";

export function ExtensionCard() {
  // Extensões só funcionam no navegador do computador.
  return (
    <section aria-labelledby="extension-title" className="hidden space-y-3 rounded-xl border bg-card p-4 sm:p-6 md:block">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 id="extension-title" className="flex items-center gap-2 text-sm font-medium"><Puzzle size={16}/>Extensão para computador · v{EXTENSION_VERSION}</h2>
          <p className="text-xs text-muted-foreground">Envie vídeos do TikTok e publicações do Instagram (Reels, fotos e carrosséis), uma de cada vez ou várias marcadas num perfil.</p>
        </div>
        <Button asChild variant="outline" size="sm">
          <a href={`/extensions/tiktok-para-fluxo.zip?v=${EXTENSION_VERSION}`} download="tiktok-para-fluxo.zip">
            <Download className="mr-2 h-4 w-4"/>Baixar extensão
          </a>
        </Button>
      </div>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer text-foreground">Como instalar ou atualizar no Chrome ou Edge</summary>
        <ol className="mt-3 list-decimal space-y-2 pl-5 leading-relaxed">
          <li>Baixe o ZIP e extraia em uma pasta que você não vá apagar. Para atualizar, extraia por cima da pasta antiga.</li>
          <li>Abra chrome://extensions (ou edge://extensions) e ative o Modo do desenvolvedor.</li>
          <li>Na primeira vez, clique em Carregar sem compactação e escolha a pasta. Para atualizar, clique no botão de recarregar da extensão.</li>
          <li>Fixe o ícone na barra. Num vídeo ou publicação, o clique envia; num perfil, abre a marcação de vários.</li>
        </ol>
      </details>
    </section>
  );
}
