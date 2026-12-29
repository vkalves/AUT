import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { phoneStatus, phoneSupport, testPhone, turnPhoneOff, turnPhoneOn } from "./phone";

/** Turns the notices on or off in this browser. */
export function PhoneAlerts({ userId }: { userId?: string }) {
  const support = phoneSupport();
  const panel = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const status = useQuery({ queryKey: ["phone-alerts", userId], queryFn: phoneStatus, enabled: !!userId, retry: false });
  const here = status.data?.here ?? false;
  const others = (status.data?.devices ?? 0) - (here ? 1 : 0);

  // Came from the button of the alerts page.
  useEffect(() => {
    if (window.location.hash === "#avisos") panel.current?.scrollIntoView?.({ block: "center" });
  }, []);

  async function run(name: string, action: () => Promise<void>, done: string) {
    setBusy(name);
    setError("");
    try {
      await action();
      toast.success(done);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não deu certo. Tente de novo.");
    } finally {
      setBusy(null);
      void status.refetch();
    }
  }

  return (
    <div className="panel" id="avisos" ref={panel}>
      <div className="panel-header">
        <div>
          <h2 className="panel-title">Avisos no celular</h2>
          <p className="phone-alerts-help">Chega uma notificação quando uma conta para, quando o Instagram restringe uma conta e quando alguém pede para entrar no seu fluxo.</p>
        </div>
      </div>
      {support === "install_first" ? (
        <div className="phone-alerts-steps">
          <strong>No iPhone, primeiro coloque o Avança na tela de início:</strong>
          <ol>
            <li>Toque no botão Compartilhar do navegador.</li>
            <li>Escolha “Adicionar à Tela de Início”.</li>
            <li>Abra o Avança por esse ícone e volte aqui para ligar os avisos.</li>
          </ol>
        </div>
      ) : support === "unsupported" ? (
        <p className="phone-alerts-help">Este navegador não recebe avisos. Abra o site no Chrome, Edge, Firefox ou Safari atualizado.</p>
      ) : (
        <>
          {here && <p role="status" className="phone-alerts-on">Ligado neste aparelho.</p>}
          {status.isError && <p role="alert" className="phone-alerts-error">{status.error.message}</p>}
          <div className="settings-actions">
            {here ? (
              <>
                <button type="button" className="button button-secondary" disabled={!!busy}
                  onClick={() => void run("off", turnPhoneOff, "Avisos desligados neste aparelho.")}>
                  {busy === "off" ? "Desligando…" : "Desligar"}
                </button>
                <button type="button" className="button button-primary" disabled={!!busy}
                  onClick={() => void run("test", testPhone, "Aviso de teste enviado.")}>
                  {busy === "test" ? "Enviando…" : "Enviar um teste"}
                </button>
              </>
            ) : (
              <button type="button" className="button button-primary" disabled={!!busy || status.isPending}
                onClick={() => void run("on", turnPhoneOn, "Avisos ligados neste aparelho.")}>
                {busy === "on" ? "Ligando…" : "Ligar neste aparelho"}
              </button>
            )}
          </div>
        </>
      )}
      {error && <p role="alert" className="phone-alerts-error">{error}</p>}
      {others > 0 && <p className="phone-alerts-help">Também ligado em {others === 1 ? "outro aparelho seu" : `outros ${others} aparelhos seus`}.</p>}
    </div>
  );
}
