import { useState } from "react";
import { Download, Loader2, Pencil, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EXTENSION_VERSION } from "@/features/media-download/extension";
import type { Niche } from "./analysis";
import { age, plural } from "./format";
import { readAuto, stopMining, writeAuto, type MinerState } from "./miner";

/** O que falta para minerar neste navegador. */
export function ExtensionNeeded({ old }: { old: boolean }) {
  return <div className="ws-card mn-bar-card">
    <p className="md:hidden">A mineração roda no Chrome do computador. Aqui você vê o que ela já encontrou.</p>
    <div className="hidden md:block">
      <p><strong>{old ? "Atualize a extensão da Avança" : "Instale a extensão da Avança"}</strong></p>
      <p className="mn-hint">{old
        ? "Extraia o ZIP por cima da pasta antiga, recarregue a extensão em chrome://extensions e depois esta página."
        : "É ela que procura os vídeos, no Chrome ou no Edge. Extraia o ZIP, abra chrome://extensions, ative o Modo do desenvolvedor, clique em Carregar sem compactação e escolha a pasta."}</p>
    </div>
    <div className="mn-actions hidden md:flex">
      <Button asChild size="sm"><a href={`/extensions/tiktok-para-fluxo.zip?v=${EXTENSION_VERSION}`} download="tiktok-para-fluxo.zip"><Download />Baixar extensão</a></Button>
      <Button type="button" size="sm" variant="outline" onClick={() => window.location.reload()}>Já fiz, recarregar</Button>
    </div>
  </div>;
}

/** O nicho, o andamento da busca e o botão de minerar. */
export function MinerBar({ userId, niche, state, onEdit, onMine, onShow }: {
  userId: string; niche: Niche; state: MinerState; onEdit: () => void; onMine: () => void; onShow: () => void;
}) {
  const [auto, setAuto] = useState(() => readAuto(userId));
  const ready = state.extension === "ready";
  return <div className="ws-card mn-bar-card">
    <div>
      <div className="mn-niche">
        <ul className="mn-words" aria-label="Meu nicho">{niche.words.map(word => <li key={word}>{word}</li>)}{niche.explore && <li>Explorar</li>}</ul>
        <button type="button" onClick={onEdit} disabled={state.running}><Pencil />Editar nicho</button>
      </div>
      {state.running ? <div role="status">
        <p><Loader2 className="animate-spin" aria-hidden="true" />{state.stopping ? "Parando…" : state.step}{state.found > 0 && ` · ${plural(state.found, "vídeo ou post novo", "vídeos e posts novos")}`}</p>
        <progress max={state.total || 1} value={state.done} aria-label="Andamento da mineração" />
      </div> : state.notice ? <div role="alert"><p className="mn-warning">{state.notice}</p>{state.detail && <p className="mn-hint">Resposta do Instagram: {state.detail}</p>}</div>
        : niche.runAt !== null && <p className="mn-hint">Última busca {age(niche.runAt)}{state.total > 0 && !state.found && ", sem nada novo. Outras palavras podem trazer mais"}</p>}
    </div>
    <div className="mn-actions">
      {state.pending > 0 && <Button type="button" size="sm" variant={state.running ? "default" : "outline"} onClick={onShow}>Mostrar {plural(state.pending, "novo", "novos")}</Button>}
      {ready && <label className="mn-toggle"><input type="checkbox" checked={auto} onChange={event => { setAuto(event.target.checked); writeAuto(userId, event.target.checked); }} />Minerar ao abrir</label>}
      {state.running ? <Button type="button" size="sm" variant="outline" disabled={state.stopping} onClick={stopMining}>Parar</Button>
        : ready && <Button type="button" size="sm" onClick={onMine}><Search />Minerar agora</Button>}
    </div>
  </div>;
}
