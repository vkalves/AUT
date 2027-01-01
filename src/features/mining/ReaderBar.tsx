import { useState } from "react";
import { Download, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EXTENSION_VERSION } from "@/features/media-download/extension";
import type { MinedProfile } from "./analysis";
import { age, plural } from "./format";
import { readAuto, stopReading, writeAuto, type ReaderState } from "./reader";

/** Situação da leitura: andamento, o que impede e quando foi a última. */
export function ReaderBar({ userId, profiles, state, onRefresh }: { userId: string; profiles: MinedProfile[]; state: ReaderState; onRefresh: () => void }) {
  const [auto, setAuto] = useState(() => readAuto(userId));
  const last = Math.max(0, ...profiles.map(profile => profile.checkedAt ?? 0));
  const broken = profiles.filter(profile => profile.problem).length;

  if (state.extension === "missing" || state.extension === "old") return <div className="ws-card mn-reader">
    <p className="md:hidden">A leitura dos perfis acontece no Chrome do computador. Aqui você vê o que já foi lido{last > 0 && `, ${age(last)}`}.</p>
    <div className="hidden md:block">
      <p><strong>{state.extension === "old" ? "Atualize a extensão da Avança" : "Instale a extensão da Avança"}</strong></p>
      <p className="mn-hint">{state.extension === "old"
        ? "Extraia o ZIP por cima da pasta antiga, recarregue a extensão em chrome://extensions e depois esta página."
        : "É ela que lê os perfis, no Chrome ou no Edge. Extraia o ZIP, abra chrome://extensions, ative o Modo do desenvolvedor, clique em Carregar sem compactação e escolha a pasta."}</p>
    </div>
    <div className="mn-actions hidden md:flex">
      <Button asChild size="sm"><a href={`/extensions/tiktok-para-fluxo.zip?v=${EXTENSION_VERSION}`} download="tiktok-para-fluxo.zip"><Download />Baixar extensão</a></Button>
      <Button type="button" size="sm" variant="outline" onClick={() => window.location.reload()}>Já fiz, recarregar</Button>
    </div>
  </div>;

  return <div className="ws-card mn-reader">
    {state.running ? <div role="status"><p><Loader2 className="animate-spin" aria-hidden="true" />
      {state.stopping ? "Parando…" : state.current ? `Lendo @${state.current}` : "Preparando…"} · {state.done} de {state.total}</p>
      <progress max={state.total} value={state.done} aria-label="Perfis lidos" /></div>
      : <div>{state.notice ? <p role="alert" className="mn-warning">{state.notice}</p>
        : <p>{plural(profiles.length, "perfil acompanhado", "perfis acompanhados")}{last > 0 && ` · última leitura ${age(last)}`}</p>}
        {broken > 0 && <p className="mn-hint">{plural(broken, "perfil não pôde ser lido", "perfis não puderam ser lidos")}. Veja em Perfis.</p>}</div>}
    <div className="mn-actions">
      <label className="mn-toggle"><input type="checkbox" checked={auto} onChange={event => { setAuto(event.target.checked); writeAuto(userId, event.target.checked); }} />Atualizar ao abrir</label>
      {state.running ? <Button type="button" size="sm" variant="outline" disabled={state.stopping} onClick={stopReading}>Parar</Button>
        : <Button type="button" size="sm" variant="outline" disabled={state.extension !== "ready"} onClick={onRefresh}><RefreshCw />Atualizar</Button>}
    </div>
  </div>;
}
