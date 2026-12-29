import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { judgeVideos, JUDGED_POSTS, type Verdict, type VideoGrade } from "../../../supabase/functions/instagram-publisher/flow-favor";
import { flowMoment } from "./flow-health";
import { count } from "./flow-summary";
import { loadFlowResults, type Flow, type Media } from "./flows-api";
import { mediaLabel } from "./media-label";
import { MediaPreview } from "./MediaPreview";
import { selectField } from "./RhythmFields";

export type FavorChoice = { on: boolean; rules: Record<string, VideoGrade> };
type Props = {
  flow: Flow;
  library: Media[];
  value: FavorChoice;
  /** Whether the flow repeats, as it is in the window now. */
  loop: boolean;
  disabled: boolean;
  onChange: (value: FavorChoice) => void;
};

const names: Record<VideoGrade, string> = { more: "Campeão", normal: "Normal", stop: "Fraco" };
const PAGE = 40;
const times = (ratio: number) => `${ratio.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}x o normal`;

function detail(verdict: Verdict | undefined, ready: boolean) {
  if (!ready) return "";
  if (!verdict?.posts || verdict.average === null) return "sem números ainda";
  const average = `${verdict.average.toLocaleString("pt-BR")} por post`;
  if (verdict.ratio !== null) return `${average} · ${times(verdict.ratio)}`;
  return verdict.posts < JUDGED_POSTS ? `${average} · em teste, ${verdict.posts} de ${JUDGED_POSTS} posts` : average;
}

/** What each video of the flow did, and which of them go on. */
export function FlowVideos({ flow, library, value, loop, disabled, onChange }: Props) {
  const [limit, setLimit] = useState(PAGE);
  const query = useQuery({ queryKey: ["ig-flow-results", flow.id], queryFn: () => loadFlowResults(flow.id), staleTime: 60_000, retry: 1 });
  const { mediaIds } = flow.settings;
  const verdicts = useMemo(() => judgeVideos(mediaIds, query.data?.results ?? [], value.rules), [mediaIds, query.data, value.rules]);
  // The order comes from the numbers alone: choosing for a video does not move it on the screen.
  const videos = useMemo(() => {
    const known = new Map(library.map((item) => [item.id, item]));
    const results = new Map(query.data?.results.map((result) => [result.id, result]));
    return mediaIds.flatMap((id) => known.get(id) ?? [])
      .sort((a, b) => (results.get(b.id)?.score ?? -1) - (results.get(a.id)?.score ?? -1));
  }, [library, mediaIds, query.data]);
  const total = (grade: VideoGrade) => videos.filter((video) => verdicts.get(video.id)?.grade === grade).length;
  const on = loop && value.on;
  const choose = (id: string, grade: string) => {
    const { [id]: _previous, ...rules } = value.rules;
    onChange({ ...value, rules: grade === "auto" ? rules : { ...rules, [id]: grade as VideoGrade } });
  };

  return (
    <div className="ef-section">
      <fieldset disabled={disabled || !loop} className="ig-check-list border-0 p-0 m-0">
        <legend className="sr-only">Repetição por resultado</legend>
        <label className="ig-check-row">
          <input type="checkbox" checked={on} aria-describedby="edit-favor-help" onChange={(event) => onChange({ ...value, on: event.target.checked })} />
          <span>Repetir mais os que dão resultado</span>
        </label>
      </fieldset>
      <p id="edit-favor-help" className="fa-note">
        {loop
          ? "Os campeões saem em todo ciclo, os normais em um ciclo sim e outro não, e os fracos param. Vale a partir do próximo ciclo de cada conta."
          : "Este fluxo posta cada vídeo uma vez só. Para usar, marque “Repetir campanha em loop” em Horários."}
      </p>
      {query.isError
        ? <p role="alert" className="fa-note">{query.error instanceof Error ? query.error.message : "Não foi possível ver os resultados agora."}{" "}
          <button type="button" className="ig-ghost-action" onClick={() => void query.refetch()}>Tentar de novo</button></p>
        : <div className="fa-toolbar" role="status">
          <span>{query.isPending ? "Buscando os resultados…"
            : on ? `${count(total("more"), "campeão", "campeões")} · ${count(total("normal"), "normal", "normais")} · ${count(total("stop"), "parado", "parados")}`
              : count(videos.length, "mídia", "mídias")}</span>
          {query.data?.read_at && <small>Números de {flowMoment(query.data.read_at)}</small>}
        </div>}
      <ul className="fa-list ef-videos">
        {videos.slice(0, limit).map((video) => {
          const verdict = verdicts.get(video.id), label = mediaLabel(video);
          const grade = verdict?.grade ?? "normal";
          return (
            <li key={video.id} className={on && grade === "stop" ? "is-stopped" : undefined}>
              <span className="ef-thumb"><MediaPreview url={video.url} label={label} minimal /></span>
              <span className="ef-video">
                <b>{label}</b>
                <small>{detail(verdict, !!query.data)}</small>
              </span>
              {on && <select className={selectField} disabled={disabled} aria-label={`O que fazer com ${label}`}
                value={value.rules[video.id] ?? "auto"} onChange={(event) => choose(video.id, event.target.value)}>
                <option value="auto">{verdict?.auto ? `${names[grade]} (auto)` : "Automático"}</option>
                <option value="more">Sair mais</option>
                <option value="normal">Normal</option>
                <option value="stop">Não repetir</option>
              </select>}
            </li>
          );
        })}
      </ul>
      {videos.length > limit && <button type="button" className="ig-ghost-action" onClick={() => setLimit(limit + PAGE)}>Mostrar mais {Math.min(PAGE, videos.length - limit)}</button>}
      {on && videos.length > 0 && total("stop") === videos.length && <p role="alert" className="text-sm text-destructive">Deixe pelo menos um vídeo repetindo.</p>}
    </div>
  );
}
