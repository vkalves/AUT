import { useEffect, useRef } from "react";
import { useSendProgress } from "./send-progress";

/** O ritmo entre um pronto e o seguinte: contar desde o início incluiria o aquecimento. Com poucos, a conta engana. */
function timeLeft(finished: number, left: number, firstAt: number) {
  if (finished < 5) return "";
  const minutes = Math.ceil((Date.now() - firstAt) / (finished - 1) * left / 60000);
  return minutes <= 1 ? " · falta cerca de 1 min" : ` · faltam cerca de ${minutes} min`;
}

/** O que está chegando da extensão ou de Baixar mídias, mesmo que o envio aconteça em outra aba. */
export function SendProgress({ userId, onFinish }: { userId?: string; onFinish: () => void }) {
  const progress = useSendProgress(userId);
  const finished = progress ? progress.saved + progress.failed : 0;
  const left = progress ? progress.total - finished : 0;
  const working = useRef(false);
  const finish = useRef(onFinish);
  finish.current = onFinish;
  useEffect(() => {
    if (working.current && !left) finish.current();
    working.current = left > 0;
  }, [left]);

  if (!progress) return null;
  const { total, saved, failed, smaller, firstAt } = progress;
  return (
    <section aria-label="Mídias chegando" className="ig-upload-queue">
      <p role="status" className="text-xs font-medium text-foreground">
        {left ? `Recebendo mídias: ${saved} de ${total}${timeLeft(finished, left, firstAt)}` : `${saved} de ${total} mídias recebidas`}
        {failed > 0 && ` · ${failed} com erro`}
      </p>
      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10" role="progressbar" aria-label="Mídias recebidas"
        aria-valuemin={0} aria-valuemax={total} aria-valuenow={finished}>
        <div className="h-full rounded-full bg-emerald-400 transition-all duration-300" style={{ width: `${finished / total * 100}%` }} />
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        {left ? "Não feche a aba da Avança que a extensão abriu: é ela que envia."
          : failed ? "Os que falharam estão na aba da Avança que enviou, em Vários de uma vez, com a opção de tentar de novo." : "Tudo salvo na biblioteca."}
        {smaller > 0 && ` ${smaller} em qualidade menor que 1080p, a maior disponível.`}
      </p>
    </section>
  );
}
