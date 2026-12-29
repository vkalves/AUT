import { useQuery } from "@tanstack/react-query";
import { loadFlowHealth, type Flow } from "./flows-api";

export type FlowAccountState =
  | "ready" | "waiting" | "restricted" | "paused" | "reconnect"
  | "permissions" | "unavailable" | "disconnected" | "shared_blocked";
export type FlowAccountHealth = {
  account_id: string;
  shared: boolean;
  /** Only for accounts of other people: the screen already knows the others. */
  username: string | null;
  state: FlowAccountState;
  until: string | null;
  pending: number;
  posted_day: number;
  failed_day: number;
  last_at: string | null;
  /** Planned time of the last post and of the next one, before the random delay. */
  last_base: string | null;
  next_base: string | null;
};
export type FlowHealthReport = { checked_at: string; flows: Record<string, FlowAccountHealth[]> };

export function useFlowHealth(userId: string | undefined, enabled: boolean) {
  return useQuery({
    // Under "ig-flows", so every change to a flow also refreshes its health.
    queryKey: ["ig-flows", userId, "health"],
    queryFn: loadFlowHealth,
    enabled: !!userId && enabled,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
}

type ProblemKind = Exclude<FlowAccountState, "ready"> | "late" | "empty";
export type FlowProblem = {
  kind: ProblemKind;
  accounts: { id: string; name: string }[];
  title: string;
  help: string;
  action?: { label: string; to: string };
  /** Solves itself: shown, but does not turn the flow into "needs attention". */
  automatic?: boolean;
};
export type FlowHealth = {
  tone: "ok" | "attention" | "stopped" | "paused";
  title: string;
  ready: number;
  total: number;
  round: { at: string; posted: number; expected: number; running: boolean } | null;
  next: string | null;
  postedDay: number;
  failedDay: number;
  fresh: number;
  problems: FlowProblem[];
};

const MINUTE = 60_000;
/** The robot draws up to 15 minutes for each account and gives up on a slot after 18. */
const WINDOW = 18 * MINUTE;
const time = (value: string | null) => (value ? Date.parse(value) : NaN);

/** Tolerance after the planned time: the draw, the window and the processing at Meta. */
const TOLERANCE = 45 * MINUTE;

/** When an account that posted last should have posted again. */
export function expectedAgain(settings: Flow["settings"], row: Pick<FlowAccountHealth, "last_at" | "last_base">) {
  const rest = Math.max(0, settings.restMinutes ?? 0) * MINUTE;
  if (settings.schedule !== "slots" || !settings.slots?.length) {
    return time(row.last_at) + Math.max(3, settings.gapMinutes || 0) * MINUTE + rest;
  }
  const minutes = (slot: string) => Number(slot.slice(0, 2)) * 60 + Number(slot.slice(3, 5));
  const base = time(row.last_base ?? row.last_at);
  const from = minutes(new Date(base).toLocaleTimeString("en-GB", { timeZone: settings.timeZone, hour: "2-digit", minute: "2-digit" }));
  const wait = Math.min(...settings.slots.map((slot) => (minutes(slot) - from + 1440) % 1440 || 1440));
  return base + wait * MINUTE + rest;
}

const plural = (count: number, one: string, many: string) => `${count.toLocaleString("pt-BR")} ${count === 1 ? one : many}`;
const explain: Record<ProblemKind, (count: number) => Omit<FlowProblem, "kind" | "accounts">> = {
  reconnect: (n) => ({ title: plural(n, "conta precisa reconectar", "contas precisam reconectar"), help: "O acesso ao Instagram venceu ou foi retirado. Os vídeos continuam na fila.", action: { label: "Reconectar", to: "/avanca/conectar" } }),
  permissions: (n) => ({ title: plural(n, "conta sem permissão para postar", "contas sem permissão para postar"), help: "A Meta recusou a autorização. Reconecte e aceite todas as permissões.", action: { label: "Reconectar", to: "/avanca/conectar" } }),
  unavailable: (n) => ({ title: plural(n, "conta fora do ar no Instagram", "contas fora do ar no Instagram"), help: `O perfil não responde à Meta. Abra o Instagram ${n === 1 ? "nela" : "nelas"} e veja se houve restrição ou desativação.`, action: { label: "Ver alertas", to: "/avanca/alertas" } }),
  restricted: (n) => ({ title: plural(n, "conta com postagens recusadas pela Meta", "contas com postagens recusadas pela Meta"), help: `Abra o Instagram ${n === 1 ? "nela" : "nelas"} e resolva o aviso. O robô tenta de novo a cada hora, sem perder os vídeos.` }),
  paused: (n) => ({ title: plural(n, "conta pausada", "contas pausadas"), help: "Só volta a postar quando você retomar a conta.", action: { label: "Ver contas", to: "/avanca/instagram" } }),
  disconnected: (n) => ({ title: plural(n, "conta desconectada", "contas desconectadas"), help: "A conta saiu do site. Conecte de novo para ela voltar a postar.", action: { label: "Conectar", to: "/avanca/conectar" } }),
  shared_blocked: (n) => ({ title: plural(n, "conta compartilhada parada", "contas compartilhadas paradas"), help: "Quem compartilhou a conta precisa abrir o site e verificar a conexão dela." }),
  late: (n) => ({ title: plural(n, "conta deixou passar o horário", "contas deixaram passar o horário"), help: "Se você retomou o fluxo ou a conta há pouco, é normal. Senão, veja os envios da conta na fila.", action: { label: "Ver fila", to: "/avanca/scheduled" } }),
  empty: (n) => ({ title: plural(n, "conta sem vídeos na fila", "contas sem vídeos na fila"), help: "Adicione mídias novas ao fluxo ou confira se os vídeos dela falharam." }),
  waiting: (n) => ({ title: plural(n, "conta no limite da Meta", "contas no limite da Meta"), help: "Volta sozinha assim que a Meta liberar. Nenhum vídeo é perdido.", automatic: true }),
};
const ORDER: ProblemKind[] = ["reconnect", "permissions", "unavailable", "restricted", "disconnected", "paused", "shared_blocked", "late", "empty", "waiting"];

export function flowHealth(
  flow: Pick<Flow, "state" | "settings" | "last_error" | "created_at">,
  rows: FlowAccountHealth[],
  names: Map<string, string>,
  now = Date.now(),
): FlowHealth {
  const paused = flow.state === "paused";
  const groups = new Map<ProblemKind, FlowProblem["accounts"]>();
  let ready = 0;
  for (const row of rows) {
    const lastSign = time(row.last_at ?? flow.created_at);
    let kind: ProblemKind | null = row.state === "ready" ? null : row.state;
    if (!kind) {
      ready++;
      // A short gap between two cycles is normal: the next one is being prepared.
      if (!row.pending && flow.settings.repeat === "loop" && now - lastSign > 10 * MINUTE) kind = "empty";
      else if (row.pending && row.last_at && now > expectedAgain(flow.settings, row) + TOLERANCE) kind = "late";
      if (paused) kind = null;
    }
    if (!kind) continue;
    const name = (row.username ?? names.get(row.account_id) ?? "").replace(/^@/, "");
    groups.set(kind, [...(groups.get(kind) ?? []), { id: row.account_id, name: name ? `@${name}` : "conta removida" }]);
  }
  const problems = ORDER.flatMap((kind) => {
    const accounts = groups.get(kind);
    return accounts ? [{ kind, accounts, ...explain[kind](accounts.length) }] : [];
  });

  const posted = rows.filter((row) => row.last_base);
  const last = posted.map((row) => row.last_base!).sort((a, b) => time(b) - time(a))[0];
  const round = flow.settings.schedule === "slots" && last
    ? {
      at: last,
      posted: posted.filter((row) => time(row.last_base) === time(last)).length,
      expected: posted.length,
      running: now < time(last) + WINDOW,
    }
    : null;
  const next = paused ? null : rows
    .filter((row) => (row.state === "ready" || row.state === "waiting") && row.next_base)
    .map((row) => row.next_base!).sort((a, b) => time(a) - time(b))[0] ?? null;

  const failedDay = rows.reduce((sum, row) => sum + row.failed_day, 0);
  const blocked = problems.filter((problem) => !problem.automatic);
  const count = new Set(blocked.flatMap((problem) => problem.accounts.map((account) => account.id))).size;
  const canPost = rows.some((row) => row.state === "ready" || row.state === "waiting");
  const [tone, title]: [FlowHealth["tone"], string] = paused
    ? ["paused", flow.last_error === "no_available_media" ? "Parado: acabaram as mídias"
        : flow.last_error === "no_available_accounts" ? "Parado: nenhuma conta consegue postar"
          : flow.last_error === "account_suspended" ? "Parado: o acesso foi suspenso"
          : flow.last_error ? "Parado: precisa de revisão" : "Fluxo pausado: nada é postado até você retomar"]
    : !rows.length
      ? ["stopped", "Parado: nenhuma conta neste fluxo"]
      : !canPost
        ? ["stopped", "Parado: nenhuma conta consegue postar"]
        : flow.last_error
          ? ["attention", "Precisa de atenção"]
          : count
            ? ["attention", `Atenção: ${blocked.length === 1 ? blocked[0].title : `${count.toLocaleString("pt-BR")} contas com problema`}`]
            : failedDay
              ? ["attention", `Contas certas, com ${plural(failedDay, "vídeo não confirmado", "vídeos não confirmados")} em 24 h`]
              : ["ok", "Tudo certo"];
  return {
    tone, title, ready, total: rows.length, round, next,
    postedDay: rows.reduce((sum, row) => sum + row.posted_day, 0),
    failedDay,
    fresh: rows.filter((row) => row.state === "ready" && !row.last_at && row.pending).length,
    problems,
  };
}

/** "hoje, 06:00", in the time zone the flow was configured with. */
export function flowMoment(value: string, timeZone?: string, now = Date.now()) {
  const zone = timeZone || undefined;
  const day = (at: number) => new Date(at).toLocaleDateString("sv-SE", { timeZone: zone });
  const at = time(value);
  const clock = new Date(at).toLocaleTimeString("pt-BR", { timeZone: zone, hour: "2-digit", minute: "2-digit" });
  const label = day(at) === day(now) ? "hoje"
    : day(at) === day(now + 86_400_000) ? "amanhã"
      : day(at) === day(now - 86_400_000) ? "ontem"
        : new Date(at).toLocaleDateString("pt-BR", { timeZone: zone, day: "2-digit", month: "2-digit" });
  return `${label}, ${clock}`;
}
