import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { parseProfiles, parseTags } from "./analysis";
import { addProfiles, boardKey, loadBoard, MAX_PROFILES } from "./api";
import { useMining } from "./context";
import { plural } from "./format";

export function AddProfiles({ names, onClose }: { names: string; onClose: () => void }) {
  const { userId, tags: used, refresh, profiles } = useMining();
  const cache = useQueryClient();
  const [text, setText] = useState(names);
  const [tags, setTags] = useState("");
  const [adults, setAdults] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const parsed = parseProfiles(text);
  const fresh = parsed.names.filter(name => !profiles.some(profile => profile.username === name));
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await addProfiles(fresh, parseTags(tags));
      const board = await cache.fetchQuery({ queryKey: boardKey(userId), queryFn: () => loadBoard(userId), staleTime: 0 });
      refresh(board.profiles.filter(profile => fresh.includes(profile.username)));
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível adicionar. Tente de novo.");
      setBusy(false);
    }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-w-lg">
      <div><DialogTitle>Adicionar perfis</DialogTitle>
        <DialogDescription>Nomes ou links do Instagram, um por linha. Você acompanha {profiles.length} de {MAX_PROFILES}.</DialogDescription></div>
      <form className="mn-add" onSubmit={save}>
        <label>Perfis<Textarea rows={5} value={text} autoFocus placeholder={"@perfil\nhttps://www.instagram.com/outro/"} onChange={event => setText(event.target.value)} /></label>
        {parsed.refused.length > 0 && <p className="mn-hint">Não são perfis: {parsed.refused.slice(0, 5).join(", ")}</p>}
        {parsed.names.length > fresh.length && <p className="mn-hint">{plural(parsed.names.length - fresh.length, "perfil já está", "perfis já estão")} na sua lista.</p>}
        <label>Tags (opcional)<Input value={tags} maxLength={300} placeholder="praia, academia" onChange={event => setTags(event.target.value)} /></label>
        {used.length > 0 && <div className="mn-used">{used.slice(0, 12).map(tag => <button key={tag} type="button"
          onClick={() => setTags(parseTags(`${tags},${tag}`).join(", "))}>{tag}</button>)}</div>}
        <label className="mn-confirm"><input type="checkbox" checked={adults} onChange={event => setAdults(event.target.checked)} />
          <span>Confirmo que são perfis públicos de pessoas adultas (18 anos ou mais).</span></label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" disabled={busy || !adults || !fresh.length || fresh.length > MAX_PROFILES}>
          {busy ? "Adicionando…" : fresh.length > 1 ? `Acompanhar ${fresh.length} perfis` : "Acompanhar"}</Button>
      </form>
    </DialogContent>
  </Dialog>;
}
