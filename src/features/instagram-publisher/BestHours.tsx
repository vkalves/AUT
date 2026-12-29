import { useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import type { RhythmState } from "./flow-rhythm";
import { count } from "./flow-summary";
import { loadBestHours } from "./flows-api";

/** Fills the fixed times with the hours in which these accounts had more views. */
export function BestHours({ rhythm, accountIds }: { rhythm: RhythmState; accountIds: string[] }) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ text: string; for: string } | null>(null);
  const lock = useRef(false);
  const wanted = rhythm.slots.length || 4;

  async function use() {
    if (lock.current) return;
    if (!accountIds.length) return setAnswer({ text: "Escolha as contas primeiro.", for: "" });
    lock.current = true;
    setBusy(true);
    try {
      const { slots, posts } = await loadBestHours(accountIds, rhythm.timeZone, wanted);
      if (!slots.length) {
        setAnswer({ text: "Ainda há poucos posts medidos nessas contas. Abra Métricas para atualizar os números e tente de novo.", for: "" });
        return;
      }
      rhythm.change({ slots, slotTime: "" });
      setAnswer({
        for: slots.join(),
        text: `${slots.length < wanted ? `Só ${count(slots.length, "horário tem", "horários têm")} posts suficientes para comparar. ` : ""}Os que mais renderam em ${count(posts, "post", "posts")} dos últimos 4 meses.`,
      });
    } catch (failure) {
      setAnswer({ text: failure instanceof Error ? failure.message : "Não foi possível ver os horários agora. Tente de novo.", for: "" });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  // A time changed by hand is no longer what the numbers said.
  const note = answer && (!answer.for || answer.for === rhythm.slots.join()) ? answer.text : "";
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">Horários do dia ({rhythm.slots.length})</span>
        <button type="button" disabled={busy} onClick={() => void use()} className="ig-preset-pill h-7 inline-flex items-center gap-1.5">
          <Sparkles size={11} aria-hidden="true" /> {busy ? "Procurando…" : "Usar os melhores horários"}
        </button>
      </div>
      {note && <p role="status" className="text-[11px] text-muted-foreground">{note}</p>}
    </>
  );
}
