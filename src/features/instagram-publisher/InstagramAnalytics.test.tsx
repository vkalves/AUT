import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, afterEach } from "vitest";
import { saveAccountFolders, saveAccountMeta } from "@/features/agonia/schedule";

const request = vi.hoisted(() => vi.fn());
const saved = vi.hoisted(() => {
  const state = { list: [] as string[] };
  return {
    state,
    folders: vi.fn(async (_user: string, next: string[]) => { state.list = next; return true; }),
    accounts: vi.fn(async () => true),
  };
});
vi.mock("./api", () => ({
  publisherRequest: request,
  loadRemoteAccountFolders: async () => ({ exists: true, folders: saved.state.list }),
  saveRemoteAccountFolders: saved.folders,
  saveAccountsFolderBatch: saved.accounts,
  renameFolderOnAccounts: async () => true,
  listAccounts: async () => [
    { id: "a", username: "alfa" },
    { id: "b", username: "beta" },
  ],
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "owner" } }),
}));

import { InstagramAnalytics } from "./InstagramAnalytics";

afterEach(() => {
  cleanup();
  localStorage.clear();
  saved.state.list = [];
  vi.clearAllMocks();
});

const video = (id: string, account_id: string, views: number | null) => ({
  id,
  account_id,
  views,
  caption: `Vídeo ${id}`,
  timestamp: "2026-11-01",
  thumbnail_url: null,
  permalink: null,
});

function renderAnalytics() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <InstagramAnalytics />
    </QueryClientProvider>,
  );
}

it("sums available views across accounts, omits Top 10 videos clutter, and merges additional pages without duplicates", async () => {
  request.mockResolvedValueOnce({
    checked_at: "2026-11-04T12:00:00Z",
    accounts: [
      {
        account_id: "a",
        complete: false,
        nextCursor: "next",
        videos: [video("1", "a", 100), video("missing", "a", null)],
      },
      { account_id: "b", complete: true, videos: [video("2", "b", 300)] },
    ],
  });
  request.mockResolvedValueOnce({
    checked_at: "2026-11-04T12:01:00Z",
    accounts: [
      {
        account_id: "a",
        complete: true,
        videos: [video("1", "a", 100), video("3", "a", 600)],
      },
    ],
  });

  renderAnalytics();

  expect(await screen.findByText("400")).toBeInTheDocument();
  expect(screen.getByText("2/3 vídeos medidos")).toBeInTheDocument();
  expect(screen.queryByText(/Top 10 vídeos/i)).not.toBeInTheDocument();

  const table = screen.getByRole("table");
  const initialRows = within(table).getAllByRole("row");
  expect(initialRows[1]).toHaveTextContent("@beta");
  expect(initialRows[1]).toHaveTextContent("300");

  fireEvent.click(
    screen.getByRole("button", {
      name: "Carregar mais vídeos de todas as contas",
    }),
  );

  await waitFor(() => expect(screen.getByText("1.000")).toBeInTheDocument());
  expect(screen.getByText("3/4 vídeos medidos")).toBeInTheDocument();
  const updatedRows = within(screen.getByRole("table")).getAllByRole("row");
  expect(updatedRows[1]).toHaveTextContent("@alfa");
  expect(updatedRows[1]).toHaveTextContent("700");
  expect(request).toHaveBeenLastCalledWith("analytics", {
    account_id: "a",
    after: "next",
  });
});

it("filters by account and publication date while preserving genuine zero views", async () => {
  const recent = new Date(Date.now() - 86400000).toISOString();
  const older = new Date(Date.now() - 60 * 86400000).toISOString();
  request.mockResolvedValueOnce({
    checked_at: recent,
    accounts: [
      {
        account_id: "a",
        complete: true,
        videos: [
          { ...video("recent", "a", 0), timestamp: recent },
          { ...video("older", "a", 500), timestamp: older },
          { ...video("missing", "a", null), timestamp: recent },
        ],
      },
      {
        account_id: "b",
        complete: true,
        videos: [{ ...video("beta", "b", 300), timestamp: recent }],
      },
    ],
  });
  renderAnalytics();
  await screen.findByText("800");

  fireEvent.change(screen.getByLabelText("Conta"), { target: { value: "a" } });
  fireEvent.change(screen.getByLabelText("Vídeos publicados"), {
    target: { value: "7" },
  });

  expect(screen.getByText("1/2 vídeos medidos")).toBeInTheDocument();
  const rows = within(screen.getByRole("table")).getAllByRole("row");
  expect(rows).toHaveLength(2);
  expect(within(rows[1]).getAllByRole("cell")[2]).toHaveTextContent("0");
});

it("offers a connection link when there are no connected accounts", async () => {
  request.mockResolvedValueOnce({
    accounts: [],
    checked_at: new Date().toISOString(),
  });
  renderAnalytics();
  expect(
    await screen.findByRole("link", { name: "Conectar conta do Instagram" }),
  ).toHaveAttribute("href", "/avanca/conectar");
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});

it("shows a recoverable error instead of fabricated metrics", async () => {
  request.mockRejectedValueOnce(new Error("offline"));
  request.mockResolvedValueOnce({
    accounts: [],
    checked_at: new Date().toISOString(),
  });
  renderAnalytics();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Não foi possível carregar as métricas",
  );
  fireEvent.click(screen.getByRole("button", { name: "Atualizar métricas" }));
  expect(
    await screen.findByRole("link", { name: "Conectar conta do Instagram" }),
  ).toBeInTheDocument();
});

it("marks unavailable accounts without treating missing views as zero", async () => {
  request.mockResolvedValueOnce({
    checked_at: new Date().toISOString(),
    accounts: [
      { account_id: "a", complete: false, unavailable: true, videos: [] },
    ],
  });
  renderAnalytics();
  expect(await screen.findByText("Conta indisponível")).toBeInTheDocument();
  expect(
    within(screen.getByRole("table")).getByText("Indisponível"),
  ).toBeInTheDocument();
  expect(screen.getByText(/Relatório parcial:/)).toBeInTheDocument();
});

describe("Views, likes, followers and folder organization", () => {
  it("displays views, likes, followers, growth and separates accounts by folders", async () => {
    saveAccountFolders("owner", ["Fitness", "Moda"]);
    saveAccountMeta("owner", {
      a: { folder: "Fitness" },
      b: { folder: "Moda" },
    });
    request.mockResolvedValueOnce({
      checked_at: new Date().toISOString(),
      accounts: [
        {
          account_id: "a",
          complete: true,
          unavailable: false,
          profile: {
            username: "alfa",
            name: "Alfa",
            followers_count: 12500,
            follows_count: 200,
            media_count: 45,
            profile_picture_url: null,
          },
          overview: {
            period_days: 28,
            since: "2026-10-15T00:00:00.000Z",
            until: "2026-11-12T00:00:00.000Z",
            views: 50000,
            reach: 30000,
            accounts_engaged: 4000,
            total_interactions: 3500,
            likes: 3000,
            comments: 250,
            shares: 150,
            saves: 100,
            follower_series: [],
            new_followers: 420,
          },
          videos: [
            {
              ...video("v-alfa", "a", 1500),
              likes: 180,
              comments: 20,
            },
          ],
        },
        {
          account_id: "b",
          complete: true,
          unavailable: false,
          profile: {
            username: "beta",
            name: "Beta",
            followers_count: 8300,
            follows_count: 150,
            media_count: 30,
            profile_picture_url: null,
          },
          overview: null,
          videos: [
            {
              ...video("v-beta", "b", 900),
              likes: 640,
              comments: 5,
            },
          ],
        },
      ],
    });
    renderAnalytics();

    expect(await screen.findByText("20.800")).toBeInTheDocument();
    expect(screen.getByText("820")).toBeInTheDocument();
    expect(screen.getByText("+420 nos últimos 28d")).toBeInTheDocument();

    // Filter by folder "Fitness" -> only @alfa remains in table
    fireEvent.change(screen.getByLabelText("Pasta"), {
      target: { value: "Fitness" },
    });
    const filteredRows = within(screen.getByRole("table")).getAllByRole("row");
    expect(filteredRows).toHaveLength(2);
    expect(filteredRows[1]).toHaveTextContent("@alfa");

    // Select all accounts again and toggle individual account chip
    fireEvent.click(screen.getByRole("button", { name: /Todas as contas/ }));
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(3);
    const alfaChip = screen.getByRole("button", { name: "@alfa", pressed: true });
    fireEvent.click(alfaChip);
    const afterToggle = within(screen.getByRole("table")).getAllByRole("row");
    expect(afterToggle).toHaveLength(2);
    expect(afterToggle[1]).toHaveTextContent("@beta");
  });

  it("shows 0 views and 0 likes in the table for healthy accounts with zero videos and Processando while Meta computes views", async () => {
    const slightlyAheadOfClient = new Date(Date.now() + 30_000).toISOString();
    request.mockResolvedValueOnce({
      checked_at: new Date().toISOString(),
      accounts: [
        {
          account_id: "a",
          complete: true,
          unavailable: false,
          profile: {
            username: "alfa",
            name: "Alfa",
            followers_count: 0,
            follows_count: 0,
            media_count: 0,
            profile_picture_url: null,
          },
          overview: null,
          videos: [],
        },
        {
          account_id: "b",
          complete: true,
          unavailable: false,
          profile: {
            username: "beta",
            name: "Beta",
            followers_count: 10,
            follows_count: 5,
            media_count: 1,
            profile_picture_url: null,
          },
          overview: null,
          videos: [
            {
              ...video("fresh-reel", "b", null),
              timestamp: slightlyAheadOfClient,
              likes: 7,
              comments: 2,
            },
          ],
        },
      ],
    });
    renderAnalytics();

    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row");
    // @alfa has 0 videos and complete=true -> views=0, likes=0, reels=0, status=Concluída (not Indisponível!)
    const alfaRow = rows.find((r) => r.textContent?.includes("@alfa"))!;
    expect(within(alfaRow).getAllByRole("cell")[2]).toHaveTextContent("0");
    expect(within(alfaRow).getAllByRole("cell")[3]).toHaveTextContent("0");
    expect(within(alfaRow).getAllByRole("cell")[5]).toHaveTextContent("0");
    expect(within(alfaRow).getAllByRole("cell")[6]).toHaveTextContent("Concluída");

    // @beta has a freshly published Reel with real-time likes=7 and views pending -> Processando…
    const betaRow = rows.find((r) => r.textContent?.includes("@beta"))!;
    expect(within(betaRow).getAllByRole("cell")[2]).toHaveTextContent("Processando…");
    expect(within(betaRow).getAllByRole("cell")[3]).toHaveTextContent("7");
    expect(within(betaRow).getAllByRole("cell")[5]).toHaveTextContent("1");
  });

  it("shows general followers ranking when no folder is selected and scopes ranking to the selected folder", async () => {
    saveAccountFolders("owner", ["Fitness", "Moda"]);
    saveAccountMeta("owner", {
      a: { folder: "Fitness" },
      b: { folder: "Moda" },
      c: { folder: "Fitness" },
    });
    request.mockResolvedValueOnce({
      checked_at: new Date().toISOString(),
      accounts: [
        {
          account_id: "a",
          complete: true,
          unavailable: false,
          profile: {
            username: "alfa",
            name: "Alfa",
            followers_count: 4200,
            follows_count: 100,
            media_count: 10,
            profile_picture_url: null,
          },
          overview: null,
          videos: [],
        },
        {
          account_id: "b",
          complete: true,
          unavailable: false,
          profile: {
            username: "beta",
            name: "Beta",
            followers_count: 19500,
            follows_count: 150,
            media_count: 25,
            profile_picture_url: null,
          },
          overview: null,
          videos: [],
        },
        {
          account_id: "c",
          complete: true,
          unavailable: false,
          profile: {
            username: "gama",
            name: "Gama",
            followers_count: 9100,
            follows_count: 80,
            media_count: 15,
            profile_picture_url: null,
          },
          overview: null,
          videos: [],
        },
      ],
    });
    renderAnalytics();

    const panel = await screen.findByTestId("followers-ranking");
    expect(
      within(panel).getByText("Ranking geral de seguidores"),
    ).toBeInTheDocument();

    let rows = within(panel).getAllByTestId("followers-ranking-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("1º");
    expect(rows[0]).toHaveTextContent("@beta");
    expect(rows[0]).toHaveTextContent("19.500 seguidores");
    expect(rows[1]).toHaveTextContent("2º");
    expect(rows[1]).toHaveTextContent("@gama");
    expect(rows[2]).toHaveTextContent("3º");
    expect(rows[2]).toHaveTextContent("@alfa");

    fireEvent.change(screen.getByLabelText("Pasta"), {
      target: { value: "Fitness" },
    });
    expect(
      within(panel).getByText("Ranking de seguidores · Fitness"),
    ).toBeInTheDocument();
    rows = within(panel).getAllByTestId("followers-ranking-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("1º");
    expect(rows[0]).toHaveTextContent("@gama");
    expect(rows[1]).toHaveTextContent("2º");
    expect(rows[1]).toHaveTextContent("@alfa");
    expect(within(panel).queryByText("@beta")).not.toBeInTheDocument();

    fireEvent.click(within(panel).getByRole("button", { name: "Ranking geral" }));
    expect(
      within(panel).getByText("Ranking geral de seguidores"),
    ).toBeInTheDocument();
    expect(within(panel).getAllByTestId("followers-ranking-row")).toHaveLength(3);
  });

  it("displays total Reels posted in the KPI card, folder summaries, and account table while excluding non-Reel feed videos", async () => {
    const recent = new Date(Date.now() - 2 * 86400000).toISOString();
    const older = new Date(Date.now() - 45 * 86400000).toISOString();
    saveAccountFolders("owner", ["Fitness"]);
    saveAccountMeta("owner", {
      a: { folder: "Fitness" },
      b: { folder: "" },
    });
    request.mockResolvedValueOnce({
      checked_at: new Date().toISOString(),
      accounts: [
        {
          account_id: "a",
          complete: true,
          unavailable: false,
          videos: [
            { ...video("r1", "a", 200), timestamp: recent, media_product_type: "REELS" },
            { ...video("r2", "a", 150), timestamp: older, media_product_type: "REELS" },
            { ...video("feed-vid", "a", 500), timestamp: recent, media_product_type: "FEED" },
          ],
        },
        {
          account_id: "b",
          complete: true,
          unavailable: false,
          videos: [
            { ...video("r3", "b", 300), timestamp: recent, media_product_type: "REELS" },
          ],
        },
      ],
    });
    renderAnalytics();

    const kpi = await screen.findByTestId("kpi-reels-posted");
    expect(kpi).toHaveTextContent("Reels postados");
    expect(kpi).toHaveTextContent("3");
    expect(kpi).toHaveTextContent("No histórico carregado");

    const table = screen.getByRole("table");
    const rows = within(table).getAllByRole("row");
    const alfaRow = rows.find((r) => r.textContent?.includes("@alfa"))!;
    const betaRow = rows.find((r) => r.textContent?.includes("@beta"))!;
    expect(within(alfaRow).getAllByRole("cell")[5]).toHaveTextContent("2");
    expect(within(betaRow).getAllByRole("cell")[5]).toHaveTextContent("1");

    // Filter to last 7 days -> older reel r2 is excluded, leaving 2 reels total
    fireEvent.change(screen.getByLabelText("Vídeos publicados"), {
      target: { value: "7" },
    });
    expect(kpi).toHaveTextContent("2");
    expect(kpi).toHaveTextContent("Nos últimos 7 dias");
  });

  it("displays metrics and Compartilhada badge for accounts participating in shared flows", async () => {
    request.mockResolvedValueOnce({
      checked_at: new Date().toISOString(),
      accounts: [
        {
          account_id: "shared-acc-1",
          shared: true,
          complete: true,
          unavailable: false,
          profile: {
            username: "parceiro_ig",
            name: "Parceiro",
            followers_count: 5400,
            follows_count: 100,
            media_count: 12,
            profile_picture_url: null,
          },
          overview: null,
          videos: [
            {
              ...video("sh-r1", "shared-acc-1", 4200),
              likes: 310,
              media_product_type: "REELS",
            },
          ],
        },
      ],
    });
    renderAnalytics();

    const table = await screen.findByRole("table");
    expect(within(table).getByText("@parceiro_ig")).toBeInTheDocument();
    expect(within(table).getByText("Compartilhada")).toBeInTheDocument();
    expect(within(table).getByText("4.200")).toBeInTheDocument();
    expect(within(table).getByText("5.400")).toBeInTheDocument();
  });

  it("keeps other folder summaries intact when filtering by a folder and lets inactive chips be toggled on", async () => {
    saveAccountFolders("owner", ["Fitness", "Moda"]);
    saveAccountMeta("owner", {
      a: { folder: "Fitness" },
      b: { folder: "Moda" },
    });
    request.mockResolvedValueOnce({
      checked_at: new Date().toISOString(),
      accounts: [
        {
          account_id: "a",
          complete: true,
          unavailable: false,
          videos: [{ ...video("va", "a", 1200), likes: 100, media_product_type: "REELS" }],
        },
        {
          account_id: "b",
          complete: true,
          unavailable: false,
          videos: [{ ...video("vb", "b", 3400), likes: 250, media_product_type: "REELS" }],
        },
      ],
    });
    renderAnalytics();

    expect(await screen.findByText("4.600")).toBeInTheDocument();

    // Select folder "Fitness"
    fireEvent.change(screen.getByLabelText("Pasta"), {
      target: { value: "Fitness" },
    });

    // Moda folder summary MUST still show 3.400 vis. · 250 curt. (not wiped to 0/—)
    expect(screen.getByText(/3\.400 vis\./)).toBeInTheDocument();
    expect(screen.getByText(/250 curt\./)).toBeInTheDocument();

    // Clicking inactive @beta chip adds @beta back alongside @alfa
    const betaChip = screen.getByRole("button", { name: "@beta", pressed: false });
    fireEvent.click(betaChip);
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(3);
  });

  it("aligns executive KPI views/likes with the account table when mixing video-level and overview-level accounts and shows shared handles in permission notice", async () => {
    request.mockResolvedValueOnce({
      checked_at: new Date().toISOString(),
      accounts: [
        {
          account_id: "a",
          complete: true,
          unavailable: false,
          videos: [{ ...video("va", "a", 1000), likes: 50, media_product_type: "REELS" }],
        },
        {
          account_id: "shared-perm",
          shared: true,
          complete: true,
          unavailable: false,
          insights_error: "permission_required",
          profile: {
            username: "conta_compartilhada",
            name: "Conta Compartilhada",
            followers_count: 500,
            follows_count: 10,
            media_count: 5,
            profile_picture_url: null,
          },
          overview: {
            period_days: 28,
            since: "2026-11-01T00:00:00.000Z",
            until: "2026-11-29T00:00:00.000Z",
            views: 5000,
            reach: 3000,
            accounts_engaged: 200,
            total_interactions: 300,
            likes: 200,
            comments: 10,
            shares: 5,
            saves: 5,
            follower_series: [],
            new_followers: null,
          },
          videos: [{ ...video("vs", "shared-perm", null), likes: null, media_product_type: "REELS" }],
        },
      ],
    });
    renderAnalytics();

    // KPI views = 1.000 + 5.000 = 6.000; KPI likes = 50 + 200 = 250
    expect(await screen.findByText("6.000")).toBeInTheDocument();
    expect(screen.getByText("250")).toBeInTheDocument();
    // Shared account handle appears in InsightsPermissionNotice
    const notice = screen.getByText(/Métricas parciais/).closest("details")!;
    expect(within(notice).getByText("@conta_compartilhada")).toBeInTheDocument();
  });
});

describe("folders changed from the analytics screen", () => {
  it("are saved on the server, not only in this browser", async () => {
    request.mockResolvedValue({
      checked_at: new Date().toISOString(),
      accounts: [{ account_id: "a", complete: true, unavailable: false, profile: null, overview: null, videos: [video("v", "a", 10)] }],
    });
    renderAnalytics();
    fireEvent.click(await screen.findByText("Gerenciar pastas"));
    fireEvent.change(screen.getByLabelText("Nova pasta"), { target: { value: "VIP" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar pasta" }));
    await waitFor(() => expect(saved.folders).toHaveBeenCalledWith("owner", ["VIP"]));
    await within(screen.getByLabelText("Conta para mover de pasta")).findByRole("option", { name: /alfa/ });
    fireEvent.change(screen.getByLabelText("Conta para mover de pasta"), { target: { value: "a" } });
    fireEvent.change(screen.getByLabelText("Pasta existente"), { target: { value: "VIP" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar pasta" }));
    await waitFor(() => expect(saved.accounts).toHaveBeenCalledWith("owner", ["a"], "VIP"));
  });
});
