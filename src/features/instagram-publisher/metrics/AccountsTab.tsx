import { useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AccountFolderGroup, AccountMetaMap } from "@/features/agonia/schedule";
import { compareKnown, formatDay, sumKnown, type AccountSummary } from "./calc";
import { downloadCsv } from "./export";
import { number, orDash, percent, signed } from "./format";
import { Avatar, Panel, SortHeader, type SortState } from "./ui";

type Known = { id: string; username: string };
type Column = "name" | "folder" | "views" | "likes" | "followers" | "reels" | "engagement" | "week";

export type FolderControls = {
  folders: string[];
  groups: AccountFolderGroup<Known>[];
  accountMeta: AccountMetaMap;
  folder: string;
  account: string;
  selectedIds: string[] | null;
  isActive: (id: string) => boolean;
  selectAll: () => void;
  clearSelection: () => void;
  toggleFolder: (folder: string, ids: string[]) => void;
  toggleAccount: (id: string) => void;
  move: (accountId: string, folder: string) => void;
  create: (folder: string) => void;
};

function statusOf(account: AccountSummary) {
  if (account.loading) return "Carregando…";
  if (account.unavailable) return "Conta indisponível";
  return account.complete ? "Concluída" : "Consulta parcial";
}

function viewsText(account: AccountSummary) {
  if (account.cardViews !== null) return number(account.cardViews);
  if (account.loading) return "…";
  return !account.unavailable && account.videoCount > 0 && account.insights_error !== "permission_required"
    ? "Processando…"
    : "Indisponível";
}

function sortValue(account: AccountSummary, column: Column, name: (id: string) => string): number | string | null {
  switch (column) {
    case "name": return name(account.account_id);
    case "folder": return account.folder || null;
    case "views": return account.cardViews;
    case "likes": return account.cardLikes;
    case "followers": return account.followers;
    case "reels": return account.reelsCount;
    case "engagement": return account.engagement;
    case "week": return account.change7d?.delta ?? null;
  }
}

export function AccountsTab({ accounts, allAccounts, known, controls, name, onOpen }: {
  /** Contas que passam pelos filtros. */
  accounts: AccountSummary[];
  /** Todas, para os resumos de pasta e o ranking não zerarem ao filtrar. */
  allAccounts: AccountSummary[];
  known: Known[];
  controls: FolderControls;
  name: (id: string) => string;
  onOpen: (accountId: string) => void;
}) {
  const [sort, setSort] = useState<SortState<Column>>({ key: "views", ascending: false });
  const [newFolderName, setNewFolderName] = useState("");
  const [assignAccountId, setAssignAccountId] = useState("");
  const [assignFolderName, setAssignFolderName] = useState("");
  const { folder, account, selectedIds, groups, accountMeta } = controls;
  const selectedSet = selectedIds === null ? null : new Set(selectedIds);

  const rows = [...accounts].sort((a, b) =>
    compareKnown(sortValue(a, sort.key, name), sortValue(b, sort.key, name), sort.ascending) ||
    compareKnown(a.cardViews, b.cardViews, false) ||
    compareKnown(a.cardLikes, b.cardLikes, false) ||
    compareKnown(a.followers, b.followers, false)
  );

  const byId = new Map(allAccounts.map((item) => [item.account_id, item]));
  const folderSummaries = groups.map((group) => {
    const items = group.accounts
      .map((item) => byId.get(item.id))
      .filter((item): item is AccountSummary => !!item);
    return {
      folder: group.folder,
      label: group.label,
      accountIds: group.accounts.map((item) => item.id),
      views: sumKnown(items, (item) => item.cardViews),
      likes: sumKnown(items, (item) => item.cardLikes),
      followers: sumKnown(items, (item) => item.followers),
      reels: sumKnown(items, (item) => item.reelsCount),
    };
  });

  let rankingFolder: { folder: string; label: string } | null = null;
  if (folder !== "*") rankingFolder = { folder, label: folder || "Sem pasta" };
  else if (selectedSet?.size) {
    const matched = folderSummaries.find((group) =>
      group.accountIds.length === selectedSet.size && group.accountIds.every((id) => selectedSet.has(id))
    );
    if (matched) rankingFolder = { folder: matched.folder, label: matched.label };
  }

  const growth = (item: AccountSummary) => item.newFollowers28d ?? item.change7d?.delta ?? null;
  const ranking = allAccounts
    .filter((item) => !rankingFolder || item.folder === rankingFolder.folder)
    .sort((a, b) =>
      compareKnown(a.followers, b.followers, false) ||
      compareKnown(growth(a), growth(b), false) ||
      a.account_id.localeCompare(b.account_id)
    );
  const rankedFollowers = sumKnown(ranking, (item) => item.followers);
  const leader = Math.max(1, ...ranking.map((item) => item.followers ?? 0));

  function saveFolder() {
    const created = newFolderName.trim();
    const target = created || assignFolderName.trim();
    if (assignAccountId) controls.move(assignAccountId, target);
    else if (target) controls.create(target);
    setNewFolderName("");
  }

  function exportRows() {
    downloadCsv("metricas-contas.csv", [
      ["Conta", "Pasta", "Visualizações", "Curtidas", "Comentários", "Compartilhamentos", "Salvamentos", "Seguidores", "Variação 7 dias", "Variação 30 dias", "Reels", "Engajamento (%)", "Status"],
      ...rows.map((item) => [
        name(item.account_id),
        item.folder,
        item.cardViews,
        item.cardLikes,
        item.comments,
        item.shares,
        item.saves,
        item.followers,
        item.change7d?.delta,
        item.change30d?.delta,
        item.reelsCount,
        item.engagement === null ? null : Math.round(item.engagement * 10_000) / 100,
        statusOf(item),
      ]),
    ]);
  }

  return (
    <>
      {folderSummaries.length > 0 && (
        <Panel
          title="Pastas"
          actions={
            <>
              <Button
                type="button"
                size="sm"
                variant={selectedIds === null && folder === "*" && account === "all" ? "default" : "outline"}
                onClick={controls.selectAll}
              >
                Todas as contas ({known.length})
              </Button>
              {selectedIds !== null && (
                <Button type="button" size="sm" variant="ghost" onClick={controls.clearSelection}>
                  Limpar ({selectedIds.length})
                </Button>
              )}
            </>
          }
        >
          <div className="mx-folders">
            {folderSummaries.map((group) => {
              const focused = (selectedIds === null && account === "all" && folder === group.folder) ||
                (selectedSet !== null && group.accountIds.length > 0 && group.accountIds.every((id) => selectedSet.has(id)));
              return (
                <div key={group.folder || "__unassigned__"} className={focused ? "mx-folder is-selected" : "mx-folder"}>
                  <div className="mx-folder-head">
                    <strong>{group.label}</strong>
                    <Button
                      type="button"
                      size="sm"
                      variant={focused ? "default" : "outline"}
                      className="h-7 px-2.5 text-xs"
                      onClick={() => controls.toggleFolder(group.folder, group.accountIds)}
                    >
                      {focused ? "Selecionada" : `Selecionar (${group.accountIds.length})`}
                    </Button>
                  </div>
                  <p>
                    {group.views !== null ? `${number(group.views)} vis.` : "—"}
                    {" · "}
                    {group.likes !== null ? `${number(group.likes)} curt.` : "—"}
                    {" · "}
                    {group.followers !== null ? `${number(group.followers)} seg.` : "—"}
                    {" · "}
                    {group.reels !== null ? `${number(group.reels)} ${group.reels === 1 ? "reel" : "reels"}` : "—"}
                  </p>
                  <div className="mx-chips">
                    {group.accountIds.map((id) => (
                      <button key={id} type="button" aria-pressed={controls.isActive(id)} onClick={() => controls.toggleAccount(id)}>
                        {name(id)}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          <details className="mx-manage">
            <summary>Gerenciar pastas</summary>
            <div>
              <label>
                Conta para mover
                <select
                  aria-label="Conta para mover de pasta"
                  className="mx-input"
                  value={assignAccountId}
                  onChange={(event) => {
                    setAssignAccountId(event.target.value);
                    setAssignFolderName(accountMeta[event.target.value]?.folder || "");
                  }}
                >
                  <option value="">Selecione</option>
                  {known.map((item) => (
                    <option key={item.id} value={item.id}>
                      {name(item.id)} ({accountMeta[item.id]?.folder?.trim() || "Sem pasta"})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Pasta de destino
                <select aria-label="Pasta existente" className="mx-input" value={assignFolderName} onChange={(event) => setAssignFolderName(event.target.value)}>
                  <option value="">Sem pasta</option>
                  {controls.folders.map((item) => <option key={item} value={item}>{item}</option>)}
                </select>
              </label>
              <label>
                Nova pasta
                <input type="text" className="mx-input" placeholder="Nome da pasta" value={newFolderName} onChange={(event) => setNewFolderName(event.target.value)} />
              </label>
              <Button type="button" size="sm" variant="outline" onClick={saveFolder}>Salvar pasta</Button>
            </div>
          </details>
        </Panel>
      )}

      <Panel
        title="Métricas por conta"
        actions={
          <Button type="button" size="sm" variant="ghost" disabled={!rows.length} onClick={exportRows}>
            <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />Exportar CSV
          </Button>
        }
      >
        <div className="mx-scroll">
          <table className="mx-table">
            <thead>
              <tr>
                <SortHeader column="name" sort={sort} onSort={setSort}>Conta</SortHeader>
                <SortHeader column="folder" sort={sort} onSort={setSort}>Pasta</SortHeader>
                <SortHeader column="views" sort={sort} onSort={setSort} numeric>Visualizações</SortHeader>
                <SortHeader column="likes" sort={sort} onSort={setSort} numeric>Curtidas</SortHeader>
                <SortHeader column="followers" sort={sort} onSort={setSort} numeric>Seguidores</SortHeader>
                <SortHeader column="reels" sort={sort} onSort={setSort} numeric>Reels</SortHeader>
                <SortHeader column="engagement" sort={sort} onSort={setSort} numeric>Engaj.</SortHeader>
                <SortHeader column="week" sort={sort} onSort={setSort} numeric>7 dias</SortHeader>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.account_id}>
                  <td>
                    <div className="mx-account">
                      <Avatar url={item.profile?.profile_picture_url} name={name(item.account_id)} size={26} />
                      <button type="button" aria-label={`Ver detalhes de ${name(item.account_id)}`} onClick={() => onOpen(item.account_id)}>
                        {name(item.account_id)}
                      </button>
                      {item.shared && <span className="mx-tag" title="Conta de outra pessoa que está postando em um fluxo seu">Compartilhada</span>}
                    </div>
                  </td>
                  <td className="is-muted">{item.folder || "Sem pasta"}</td>
                  <td className="is-number">
                    {viewsText(item)}
                    {item.viewsFromOverview && (
                      <span className="mx-tag" title="Total da conta nos últimos 28 dias, informado pela Meta">28d</span>
                    )}
                  </td>
                  <td className="is-number">{orDash(item.cardLikes)}</td>
                  <td className="is-number">{orDash(item.followers)}</td>
                  <td className="is-number">{orDash(item.reelsCount)}</td>
                  <td className="is-number">{percent(item.engagement)}</td>
                  <td
                    className="is-number"
                    title={item.change7d && !item.change7d.fullWindow ? `Desde ${formatDay(item.change7d.since)}` : undefined}
                  >
                    {item.change7d ? signed(item.change7d.delta) : "—"}
                  </td>
                  <td className="is-muted">{statusOf(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel
        testId="followers-ranking"
        label="Ranking de seguidores"
        title={rankingFolder ? `Ranking de seguidores · ${rankingFolder.label}` : "Ranking geral de seguidores"}
        description={
          (rankingFolder ? `${ranking.length} conta(s) nesta pasta` : `Todas as ${ranking.length} conta(s) do site`) +
          (rankedFollowers !== null ? ` · ${number(rankedFollowers)} seg.` : "")
        }
        actions={rankingFolder && (
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={controls.selectAll}>
            Ranking geral
          </Button>
        )}
      >
        {!ranking.length ? <p className="mx-empty">Nenhuma conta conectada nesta pasta.</p> : (
          <ol className="mx-ranking">
            {ranking.map((item, index) => {
              const ranked = item.followers !== null;
              return (
                <li key={item.account_id} data-testid="followers-ranking-row">
                  <span className="mx-position">{ranked ? `${index + 1}º` : "—"}</span>
                  <Avatar url={item.profile?.profile_picture_url} name={name(item.account_id)} />
                  <div>
                    <strong>
                      {name(item.account_id)}
                      {item.shared && <span className="mx-tag" title="Conta de outra pessoa que está postando em um fluxo seu">Compartilhada</span>}
                    </strong>
                    <small>
                      {item.folder || "Sem pasta"}
                      {item.newFollowers28d !== null
                        ? ` · +${number(item.newFollowers28d)} (28d)`
                        : item.change7d
                        ? ` · ${signed(item.change7d.delta)} (7d)`
                        : ""}
                    </small>
                    {ranked && (
                      <div className="mx-meter" aria-hidden="true">
                        <i style={{ width: `${item.followers! > 0 ? Math.max(4, (item.followers! / leader) * 100) : 0}%` }} />
                      </div>
                    )}
                  </div>
                  <b>
                    {ranked
                      ? `${number(item.followers!)} ${item.followers === 1 ? "seguidor" : "seguidores"}`
                      : "Seguidores indisponíveis"}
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
