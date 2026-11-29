import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  loadAccountMetricsSnapshot,
  type AccountMetricsSnapshot,
} from "@/features/instagram-publisher/metrics-snapshot";

function number(value: number | string | null | undefined) {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed)
    ? parsed.toLocaleString("pt-BR")
    : "—";
}
function date(value?: string | null) {
  return value && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString("pt-BR")
    : null;
}

/**
 * Shows the last successfully captured views/followers/likes for an account,
 * even when the profile is currently unreachable by the Meta API.
 */
export function AccountMetricsSnapshotCard(
  { accountId }: { accountId: string },
) {
  const [state, setState] = useState<{
    loading: boolean;
    snapshot: AccountMetricsSnapshot | null;
    error: boolean;
  }>({ loading: true, snapshot: null, error: false });

  useEffect(() => {
    let alive = true;
    setState({ loading: true, snapshot: null, error: false });
    void (async () => {
      try {
        let snapshot = await loadAccountMetricsSnapshot(accountId);
        if (!snapshot) {
          snapshot = await loadAccountMetricsSnapshot(accountId, true);
        }
        if (alive) setState({ loading: false, snapshot, error: false });
      } catch {
        if (alive) setState({ loading: false, snapshot: null, error: true });
      }
    })();
    return () => {
      alive = false;
    };
  }, [accountId]);

  const { loading, snapshot, error } = state;
  const insightsAt = date(snapshot?.insights_updated_at);
  const followersAt = date(snapshot?.updated_at);

  return (
    <section
      aria-label="Métricas da conta"
      className="rounded-xl border border-border bg-muted/40 p-4"
    >
      <h3 className="text-sm font-semibold">Última verificação da API</h3>
      {loading
        ? (
          <p
            role="status"
            className="mt-2 flex items-center gap-2 text-sm text-muted-foreground"
          >
            <Loader2 className="h-4 w-4 animate-spin" /> Buscando a última
            verificação…
          </p>
        )
        : (
          <>
            <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">
                  Visualizações (28 dias)
                </dt>
                <dd className="font-medium">{number(snapshot?.views)}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">Seguidores</dt>
                <dd className="font-medium">
                  {number(snapshot?.followers_count)}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">
                  Curtidas (28 dias)
                </dt>
                <dd className="font-medium">{number(snapshot?.likes)}</dd>
              </div>
            </dl>
            <p className="mt-3 text-xs text-muted-foreground">
              {insightsAt
                ? `Visualizações e curtidas verificadas na API em ${insightsAt}.`
                : snapshot
                ? "Visualizações e curtidas ainda não têm uma verificação salva."
                : "Ainda não há verificação salva de visualizações, seguidores e curtidas para esta conta."}
              {followersAt && ` Seguidores verificados em ${followersAt}.`}
              {error && " Não foi possível consultar agora."}
            </p>
          </>
        )}
    </section>
  );
}
