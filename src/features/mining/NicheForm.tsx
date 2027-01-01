import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { MAX_WORDS, parseNiche } from "./analysis";
import { boardKey, saveNiche } from "./api";
import { useMining } from "./context";

/** O que procurar. Depois de salvar, a mineração começa sozinha. */
function NicheForm({ text: start, onSaved }: { text: string; onSaved: () => void }) {
  const { userId, niche } = useMining();
  const cache = useQueryClient();
  const [text, setText] = useState(start);
  const [explore, setExplore] = useState(niche?.explore ?? false);
  const [adults, setAdults] = useState(!!niche);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const words = parseNiche(text);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await saveNiche(words, explore, adults);
      await cache.invalidateQueries({ queryKey: boardKey(userId) });
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível salvar. Tente de novo.");
    }
    setBusy(false);
  }
  return <form className="mn-add" onSubmit={save}>
    <label>Palavras do nicho<Textarea rows={3} value={text} placeholder="modelo biquíni, ensaio sensual, @perfil.de.exemplo" onChange={event => { setText(event.target.value); setError(""); }} /></label>
    {words.length > 0 ? <ul className="mn-words" aria-label="O que será procurado">{words.map(word => <li key={word}>{word}</li>)}</ul>
      : <p className="mn-hint">Separe por vírgula, até {MAX_WORDS}. Um @perfil do nicho serve de exemplo: a Avança procura outros parecidos com ele.</p>}
    <label className="mn-confirm"><input type="checkbox" checked={explore} onChange={event => setExplore(event.target.checked)} />
      <span>Incluir o meu Explorar do Instagram. Use se ele já mostra vídeos do nicho.</span></label>
    <label className="mn-confirm"><input type="checkbox" checked={adults} onChange={event => setAdults(event.target.checked)} />
      <span>Procuro só conteúdo de pessoas adultas (18 anos ou mais).</span></label>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <Button type="submit" disabled={busy || !adults || !words.length}>{busy ? "Salvando…" : "Salvar e minerar"}</Button>
  </form>;
}

export function NicheDialog({ text, onSaved, onClose }: { text: string; onSaved: () => void; onClose: () => void }) {
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-w-lg">
      <div><DialogTitle>Meu nicho</DialogTitle><DialogDescription>O que a Avança procura no Instagram cada vez que você minera.</DialogDescription></div>
      <NicheForm text={text} onSaved={onSaved} />
    </DialogContent>
  </Dialog>;
}

export function FirstNiche({ text, onSaved }: { text: string; onSaved: () => void }) {
  return <section className="ws-card mn-first" aria-labelledby="mn-first">
    <div><h2 id="mn-first">Qual é o seu nicho?</h2>
      <p className="mn-hint">Diga uma vez. A Avança procura no Instagram, descobre quem posta sobre isso e traz os vídeos que estão subindo agora.</p></div>
    <NicheForm text={text} onSaved={onSaved} />
    <p className="mn-hint">A busca usa o Instagram aberto neste navegador. Entre com um login que não seja de uma conta em que você publica.</p>
  </section>;
}
