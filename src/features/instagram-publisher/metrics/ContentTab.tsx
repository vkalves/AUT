import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import type { VideoMetric } from "../../../../supabase/functions/instagram-publisher/analytics";
import { Button } from "@/components/ui/button";
import { MediaPreview } from "../MediaPreview";
import { aggregateMediaMetrics, loadPublishedMediaLookup } from "../top-media-metrics";
import { compareKnown, engagementRate, validCount } from "./calc";
import { downloadCsv } from "./export";
import { number, orDash, percent, safeLink } from "./format";
import { Panel, SortHeader, type SortState } from "./ui";

type Column = "date" | "views" | "likes" | "comments" | "shares" | "saves" | "reach" | "engagement";

const COLUMNS: { key: Column; label: string }[] = [
  { key: "views", label: "Visualizações" },
  { key: "likes", label: "Curtidas" },
  { key: "comments", label: "Coment." },
  { key: "shares", label: "Compart." },
  { key: "saves", label: "Salvos" },
  { key: "reach", label: "Alcance" },
  { key: "engagement", label: "Engaj." },
];

const PAGE = 20;

function read(video: VideoMetric, column: Column): number | null {
  if (column === "date") return Date.parse(video.timestamp) || null;
  if (column === "engagement") return engagementRate([video]);
  const value = video[column];
  return validCount(value) ? value : null;
}

const dateLabel = (timestamp: string, timezone: string) => {
  const time = Date.parse(timestamp);
  if (!Number.isFinite(time)) return "Sem data";
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: timezone }).format(time);
};

export function ContentTab({ userId, videos, allVideoIds, timezone, username }: {
  userId: string | undefined;
  videos: VideoMetric[];
  allVideoIds: string[];
  timezone: string;
  username: (accountId: string) => string;
}) {
  const [showAllTopMedia, setShowAllTopMedia] = useState(false);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SortState<Column>>({ key: "views", ascending: false });
  const [visibleCount, setVisibleCount] = useState(PAGE);

  const mediaLookup = useQuery({
    queryKey: ["ig-published-media-lookup", userId, allVideoIds.join(",")],
    queryFn: () => loadPublishedMediaLookup(userId!, allVideoIds),
    enabled: !!userId && allVideoIds.length > 0,
    staleTime: 120_000,
    retry: false,
  });
  const topMedia = aggregateMediaMetrics(
    videos,
    mediaLookup.data?.jobsByMediaId ?? {},
    mediaLookup.data?.libraryByUrl ?? {},
  );

  const term = search.trim().toLocaleLowerCase("pt-BR");
  const rows = videos
    .filter((video) => !term || `${video.caption} ${username(video.account_id)}`.toLocaleLowerCase("pt-BR").includes(term))
    .sort((a, b) =>
      compareKnown(read(a, sort.key), read(b, sort.key), sort.ascending) ||
      compareKnown(read(a, "date"), read(b, "date"), false) ||
      a.id.localeCompare(b.id)
    );

  function exportRows() {
    downloadCsv("metricas-videos.csv", [
      ["Conta", "Publicado em", "Legenda", "Visualizações", "Curtidas", "Comentários", "Compartilhamentos", "Salvamentos", "Alcance", "Engajamento (%)", "Link"],
      ...rows.map((video) => {
        const engagement = engagementRate([video]);
        return [
          username(video.account_id),
          dateLabel(video.timestamp, timezone),
          video.caption,
          video.views,
          video.likes,
          video.comments,
          video.shares,
          video.saves,
          video.reach,
          engagement === null ? null : Math.round(engagement * 10_000) / 100,
          video.permalink,
        ];
      }),
    ]);
  }

  return (
    <>
      <Panel
        title="Vídeos"
        label="Vídeos publicados no período"
        description={`${number(rows.length)} ${rows.length === 1 ? "vídeo" : "vídeos"}. Clique no título de uma coluna para ordenar.`}
        actions={
          <>
            <input
              type="search"
              className="mx-input"
              placeholder="Buscar legenda ou conta"
              aria-label="Buscar legenda ou conta"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setVisibleCount(PAGE);
              }}
            />
            <Button type="button" size="sm" variant="outline" disabled={!rows.length} onClick={exportRows}>
              <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />Exportar CSV
            </Button>
          </>
        }
      >
        {!rows.length ? <p className="mx-empty">Nenhum vídeo encontrado.</p> : (
          <>
            <div className="mx-scroll">
              <table className="mx-table mx-videos">
                <thead>
                  <tr>
                    <SortHeader column="date" sort={sort} onSort={setSort}>Vídeo</SortHeader>
                    {COLUMNS.map((column) => (
                      <SortHeader key={column.key} column={column.key} sort={sort} onSort={setSort} numeric>{column.label}</SortHeader>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, visibleCount).map((video) => {
                    const link = safeLink(video.permalink);
                    const thumb = safeLink(video.thumbnail_url);
                    return (
                      <tr key={video.id} data-testid="video-row">
                        <td>
                          <div className="mx-video">
                            {thumb
                              ? <img src={thumb} alt="" aria-hidden="true" loading="lazy" referrerPolicy="no-referrer" />
                              : <span aria-hidden="true" />}
                            <div>
                              {link
                                ? <a href={link} target="_blank" rel="noreferrer" title={video.caption}>{video.caption || "Sem legenda"}</a>
                                : <strong title={video.caption}>{video.caption || "Sem legenda"}</strong>}
                              <small>{username(video.account_id)} · {dateLabel(video.timestamp, timezone)}</small>
                            </div>
                          </div>
                        </td>
                        {COLUMNS.map((column) => (
                          <td key={column.key} className="is-number" data-label={column.label}>
                            {column.key === "engagement" ? percent(read(video, column.key)) : orDash(read(video, column.key))}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {rows.length > visibleCount && (
              <button type="button" className="mx-link" onClick={() => setVisibleCount((count) => count + PAGE)}>
                Mostrar mais ({number(rows.length - visibleCount)} restantes)
              </button>
            )}
          </>
        )}
      </Panel>

      <Panel
        testId="top-media-ranking"
        title="Mídias com mais visualizações"
        description="Total de visualizações, curtidas e postagens da mesma mídia somadas em todas as contas filtradas."
        actions={topMedia.length > 10 && (
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setShowAllTopMedia((value) => !value)}>
            {showAllTopMedia ? "Mostrar top 10" : `Ver todas (${topMedia.length})`}
          </Button>
        )}
      >
        {mediaLookup.isLoading ? (
          <p className="mx-empty">Agrupando métricas por mídia…</p>
        ) : mediaLookup.isError ? (
          <p role="alert" className="mx-empty">Não foi possível cruzar as mídias publicadas agora. Tente atualizar as métricas.</p>
        ) : !topMedia.length ? (
          <p className="mx-empty">Nenhuma mídia publicada pela plataforma encontrada neste período/filtro.</p>
        ) : (
          <ol className="mx-ranking">
            {(showAllTopMedia ? topMedia : topMedia.slice(0, 10)).map((item, index) => {
              const max = Math.max(1, topMedia[0].totalViews);
              return (
                <li key={item.mediaUrl} data-testid="top-media-row">
                  <span className="mx-position">{index + 1}º</span>
                  {item.thumbnailUrl
                    ? <img className="mx-cover" src={item.thumbnailUrl} alt="" aria-hidden="true" loading="lazy" referrerPolicy="no-referrer" />
                    : <span className="mx-cover"><MediaPreview url={item.coverUrl || item.mediaUrl} label={item.label} minimal /></span>}
                  <div>
                    <strong title={item.label}>{item.label}</strong>
                    <small>
                      {item.folder ? `${item.folder} · ` : ""}
                      {item.postCount} {item.postCount === 1 ? "publicação" : "publicações"} em {item.accountCount}{" "}
                      {item.accountCount === 1 ? "conta" : "contas"}
                      {item.avgViewsPerPost !== null ? ` · Média ${number(item.avgViewsPerPost)}/post` : ""}
                    </small>
                    <div className="mx-meter" aria-hidden="true">
                      <i style={{ width: `${item.totalViews > 0 ? Math.max(4, (item.totalViews / max) * 100) : 0}%` }} />
                    </div>
                  </div>
                  <b>
                    {number(item.totalViews)} vis.
                    <small>
                      {number(item.totalLikes)} curt.{item.totalComments > 0 ? ` · ${number(item.totalComments)} com.` : ""}
                    </small>
                  </b>
                </li>
              );
            })}
          </ol>
        )}
      </Panel>
    </>
  );
}
