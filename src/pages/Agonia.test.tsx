import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { toast } from "sonner";
const mocks = vi.hoisted(() => ({ save: vi.fn(), request: vi.fn(), upload: vi.fn(), analytics: vi.fn(), publishedToday: vi.fn(), counts: vi.fn(), cancelAll: vi.fn(), page: vi.fn(), cancel: vi.fn(), prefs: vi.fn(), retry: vi.fn(), keep: vi.fn(), monitor: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "visual-qa", email: "qa@example.test", user_metadata: { display_name: "Teste" } }, signOut: vi.fn() }) }));
vi.mock("@/features/instagram-publisher/api", async importOriginal => ({
  ...await importOriginal<typeof import("@/features/instagram-publisher/api")>(),
  listAccounts: vi.fn().mockResolvedValue([{ id: "a", user_id: "visual-qa", username: "conta_teste" }]),
  connections: vi.fn().mockResolvedValue([{ account_id: "a", paused: false, reconnect_required: false }]),
  listPosts: vi.fn().mockResolvedValue([]), listQueuePosts: vi.fn().mockResolvedValue([]), savePost: mocks.save, publisherRequest: mocks.request, uploadMedia: mocks.upload,
  queueCounts: mocks.counts, listPostPage: mocks.page, cancelPost: mocks.cancel, retryPost: mocks.retry, cancelAllScheduled: mocks.cancelAll,
}));
vi.mock("@/features/agonia/preferences", () => ({ useSavePreferences: () => mocks.prefs, shrinkPhoto: async (photo: string) => photo }));
vi.mock("@/features/instagram-publisher/flows-api", async importOriginal => ({
  ...await importOriginal<typeof import("@/features/instagram-publisher/flows-api")>(),
  keepInLibrary: mocks.keep,
  loadFlowData: vi.fn().mockResolvedValue({ media: [], flows: [], prefs: { folders: [], captions: [] }, report: { flows: [], usage: [] } }),
}));
vi.mock("@/features/instagram-publisher/monitor", async importOriginal => ({ ...await importOriginal<typeof import("@/features/instagram-publisher/monitor")>(), monitorRequest: mocks.monitor }));
vi.mock("@/features/instagram-publisher/InstagramAlerts", () => ({ useInstagramMonitor: () => ({ data: { alerts: [], health: [] } }), InstagramAlerts: () => null }));
vi.mock("@/features/instagram-publisher/useInstagramAnalytics", () => ({ useInstagramAnalytics: (...args: unknown[]) => mocks.analytics(...args) }));
vi.mock("@/features/instagram-publisher/usePublishedReelsToday", () => ({ usePublishedReelsToday: (...args: unknown[]) => mocks.publishedToday(...args) }));
vi.mock("@/features/instagram-publisher/account-api", () => ({ loadAccountPhotos: vi.fn().mockResolvedValue([]) }));
import Agonia from "./Agonia";
import { saveAccountFolders, saveAccountMeta, saveSettings } from "@/features/agonia/schedule";
import { connections, listAccounts, listQueuePosts, type Connection } from "@/features/instagram-publisher/api";
import type { Post } from "@/features/instagram-publisher/model";
import { loadFlowData } from "@/features/instagram-publisher/flows-api";
import type { FlowInput } from "../../supabase/functions/instagram-publisher/flow";

type FlowData = Awaited<ReturnType<typeof loadFlowData>>;

const clients: QueryClient[] = [];
function show(section: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  clients.push(client);
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[`/avanca/${section}`]}><Routes>
    <Route path="/avanca/:section" element={<Agonia />} />
    <Route path="/avanca" element={<h1>Dashboard</h1>} />
  </Routes></MemoryRouter></QueryClientProvider>);
}
beforeEach(() => { vi.clearAllMocks(); mocks.publishedToday.mockReturnValue({ data: { count: 0, partial: false } }); mocks.analytics.mockReturnValue({ report: { data: { accounts: [] } }, loadingMore: false, loadMore: vi.fn() }); vi.stubGlobal("crypto", webcrypto); localStorage.clear(); mocks.request.mockResolvedValue({}); mocks.upload.mockResolvedValue(["storage://visual-qa/test.mp4"]); mocks.save.mockReset().mockResolvedValue({}); mocks.page.mockReset().mockRejectedValue(new Error("sem servidor")); mocks.cancel.mockReset().mockResolvedValue(undefined); mocks.prefs.mockReset().mockResolvedValue(undefined); mocks.counts.mockRejectedValue(new Error("sem servidor")); mocks.keep.mockReset().mockResolvedValue(true); mocks.monitor.mockReset().mockResolvedValue({ health: [], alerts: [], restricted: [] }); });
afterEach(() => { cleanup(); clients.splice(0).forEach(client => client.clear()); vi.unstubAllGlobals(); });

describe("Avança — controles dos fluxos existentes", () => {
  it("mostra a fila de cada conta com o total do servidor, não com a lista curta", async () => {
    const totals = { scheduled: 209, scheduled_today: 6, queued_accounts: 1, published: 40, published_today: 5, failed: 2, cancelled: 0 };
    mocks.counts.mockResolvedValue({ ...totals, accounts: { a: { scheduled: 209, published_today: 5, published_month: 40, failed: 2, last_published_at: new Date().toISOString() } } });
    const now = new Date().toISOString();
    const job: Post = { id: "j", user_id: "visual-qa", account_id: "a", caption: "", format: "Reel", media_urls: [], scheduled_at: now, status: "scheduled", created_at: now, updated_at: now, source: "job" };
    vi.mocked(listQueuePosts).mockResolvedValueOnce([job, { ...job, id: "d", source: "draft" }]);
    show("instagram");
    // 209 jobs in the server plus the scheduled draft, which is not a job.
    expect(await screen.findByText("210 na fila")).toBeInTheDocument();
  });
  it.each(["active", "paused"] as const)("não mostra no Dashboard um fluxo %s: ele fica só no Modo Fluxo", async (state) => {
    const now = new Date().toISOString();
    vi.mocked(loadFlowData).mockResolvedValueOnce({ media: [], prefs: { user_id: "visual-qa", folders: [], captions: [] }, report: null, followers: {},
      flows: [{ id: "f", name: "Principal", state, cycle: 1, created_at: now, settings: { accountIds: ["a"], gapMinutes: 60, repeat: "loop", schedule: "gap" } as unknown as FlowInput }] });
    show("dashboard");
    await waitFor(() => expect(loadFlowData).toHaveBeenCalled());
    await screen.findByText("Próximas postagens");
    await act(async () => {});
    expect(screen.queryByText("Principal")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Situação dos fluxos" })).not.toBeInTheDocument();
    expect(mocks.request.mock.calls.some(([name]) => name === "flow_health")).toBe(false);
  });
  it("mostra em Agendamentos o total da fila, não o tamanho da lista carregada", async () => {
    mocks.counts.mockResolvedValue({ scheduled: 17350, scheduled_today: 498, queued_accounts: 83, published: 0, published_today: 0, failed: 0, cancelled: 0 });
    show("scheduled");
    expect(await screen.findByText("17.350")).toBeInTheDocument();
  });
  it("conta pela lista enquanto o servidor ainda não informa os totais por conta", async () => {
    mocks.counts.mockResolvedValue({ scheduled: 1, scheduled_today: 1, queued_accounts: 1, published: 0, published_today: 0, failed: 0, cancelled: 0 });
    const now = new Date().toISOString();
    vi.mocked(listQueuePosts).mockResolvedValueOnce([{ id: "j", user_id: "visual-qa", account_id: "a", caption: "", format: "Reel", media_urls: [], scheduled_at: now, status: "scheduled", created_at: now, updated_at: now, source: "job" }]);
    show("instagram");
    expect(await screen.findByText("1 na fila")).toBeInTheDocument();
  });
  it("usa o total de Reels do Instagram, independentemente da lista de publicações do site", async () => {
    mocks.publishedToday.mockReturnValue({ data: { count: 27, partial: false } });
    show("dashboard");
    expect(await screen.findByLabelText("Reels publicados hoje")).toHaveTextContent("27");
    expect(mocks.publishedToday).toHaveBeenCalledWith("visual-qa", true, "America/Sao_Paulo");
  });
  it("não apresenta uma consulta indisponível como zero publicações", () => {
    mocks.publishedToday.mockReturnValue({ isError: true });
    show("dashboard");
    expect(screen.getByLabelText("Reels publicados hoje")).toHaveTextContent("—");
    expect(screen.getByText("Falha ao atualizar")).toBeInTheDocument();
  });
  it("preenche os dois cards existentes somente com métricas de Reels da API", async () => {
    mocks.analytics.mockReturnValue({ report: { data: { accounts: [{ account_id: "a", complete: true, unavailable: false, videos: [
      { id: "r", account_id: "a", media_product_type: "REELS", views: 1234, likes: 56, timestamp: "2026-11-01" },
      { id: "feed", account_id: "a", media_product_type: "FEED", views: 9999, likes: 9999, timestamp: "2026-11-01" },
    ] }] } }, loadingMore: false, loadMore: vi.fn() });
    show("dashboard");
    await waitFor(() => expect(screen.getByLabelText("Visualizações de Reels")).toHaveTextContent("1.234"));
    expect(screen.getByLabelText("Curtidas de Reels")).toHaveTextContent("56");
    expect(document.querySelectorAll(".home-metrics .home-metric")).toHaveLength(6);
    expect(mocks.analytics).toHaveBeenCalledWith("visual-qa", true, 300_000, { progressive: true });
  });
  it("conta as publicações pelo servidor, conforme o período, e não pela lista curta da tela", async () => {
    const day = (by: number) => new Date(Date.now() + by * 86_400_000).toISOString().slice(0, 10);
    const now = new Date().toISOString();
    const post: Post = { id: "p", user_id: "visual-qa", account_id: "a", caption: "", format: "Reel", media_urls: [], scheduled_at: now, status: "published", created_at: now, updated_at: now, published_at: now, source: "job" };
    vi.mocked(listQueuePosts).mockResolvedValueOnce([post]);
    mocks.request.mockImplementation(async (action: string) => action !== "dashboard_activity" ? {} : {
      checked_at: now, today: day(0), hours: [], before: { today: 400, yesterday: 0, "7d": 0 }, next: [],
      days: [{ day: day(-1), published: 1498, stories: 0, failed: 3, scheduled: 0 }, { day: day(0), published: 437, stories: 0, failed: 0, scheduled: 249 }],
    });
    show("dashboard");
    const panel = within((await screen.findByRole("heading", { name: "Publicações pelo site" })).closest("section")!);
    expect(await panel.findByText("437")).toBeInTheDocument();
    expect(panel.getByText("37 a mais que ontem até esta hora")).toBeInTheDocument();
    expect(panel.getByText("249")).toBeInTheDocument();
    fireEvent.click(panel.getByRole("tab", { name: "Ontem" }));
    expect(panel.getByText("1.498")).toBeInTheDocument();
    expect(panel.queryByText(/a mais que/)).not.toBeInTheDocument();
    fireEvent.click(panel.getByRole("tab", { name: "7 dias" }));
    expect(panel.getByText("1.935")).toBeInTheDocument();
  });
  it("mostra a fila mesmo sem os totais do servidor, e não inventa o total", async () => {
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    vi.mocked(listQueuePosts).mockResolvedValueOnce([{ id: "queued", user_id: "visual-qa", account_id: "a", caption: "Reel agendado para amanhã", format: "Reel",
      media_urls: [], scheduled_at: tomorrow, status: "scheduled", created_at: tomorrow, updated_at: tomorrow, source: "job" }]);
    show("dashboard");
    expect(await screen.findByText("Reel agendado para amanhã", {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByText(/Não foi possível contar as publicações agora/)).toBeInTheDocument();
  });
  it("avisa quando nenhum fluxo está ativo, só depois de confirmar", async () => {
    let finish: (data: FlowData) => void = () => {};
    vi.mocked(loadFlowData).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    show("dashboard");
    await screen.findByText("Próximas postagens");
    expect(screen.queryByText("Nenhum fluxo ativo")).not.toBeInTheDocument();
    finish({ media: [], prefs: { user_id: "visual-qa", folders: [], captions: [] }, report: null, followers: {}, flows: [] });
    expect(await screen.findByRole("heading", { name: "Nenhum fluxo ativo" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Criar fluxo" })).toHaveAttribute("href", "/avanca/fluxos");
  });
  it("não diz que falta fluxo quando a consulta dos fluxos falhou", async () => {
    vi.mocked(loadFlowData).mockRejectedValueOnce(new Error("sem rede"));
    show("dashboard");
    await screen.findByText("Próximas postagens");
    await act(async () => {});
    expect(screen.queryByText("Nenhum fluxo ativo")).not.toBeInTheDocument();
  });
  it("mostra as métricas que já chegaram enquanto as outras contas respondem", async () => {
    const reel = { id: "r", account_id: "a", media_product_type: "REELS", views: 1234, likes: 56, timestamp: "2026-11-01" };
    mocks.analytics.mockReturnValue({ report: { data: { accounts: [{ account_id: "a", complete: true, unavailable: false, videos: [reel] },
      { account_id: "b", complete: false, unavailable: false, videos: [], loading: true }] } }, loadingMore: false, loadMore: vi.fn() });
    show("dashboard");
    expect(await screen.findAllByText("Consultando: 1 de 2 contas")).toHaveLength(2);
    expect(screen.getByLabelText("Visualizações de Reels")).toHaveTextContent("1.234");
  });
  it("envia mídia, legenda, conta e horário revisados ao contrato de agendamento", async () => {
    show("reels-new");
    await screen.findByText("@conta_teste");
    const file = new File(["test media"], "teste.mp4", { type: "video/mp4" });
    fireEvent.change(screen.getByLabelText(/^Vídeos/), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText(/Legenda principal/), { target: { value: "Publicação de teste" } });
    fireEvent.change(screen.getByLabelText("Quando publicar"), { target: { value: "schedule" } });
    fireEvent.change(screen.getByLabelText("Fuso horário"), { target: { value: "America/Sao_Paulo" } });
    fireEvent.change(screen.getByLabelText("Data e hora"), { target: { value: "2030-01-10T12:00" } });
    expect(screen.getByRole("checkbox", { name: /conta_teste/ })).toBeChecked();
    expect(screen.getByRole("button", { name: "Agendar Reel" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Agendar Reel" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
      user_id: "visual-qa", account_id: "a", format: "Reel", caption: "Publicação de teste",
      media_urls: ["storage://visual-qa/test.mp4"], scheduled_at: "2030-01-10T15:00:00.000Z", status: "scheduled",
    })));
    expect(mocks.upload).toHaveBeenCalledWith([file], "visual-qa", expect.any(Function));
    // The video stays in the library too.
    expect(mocks.keep.mock.calls).toEqual([[["storage://visual-qa/test.mp4"], "visual-qa", "posts"]]);
    await screen.findByRole("heading", { name: "Agendamentos" });
  });
  it("publica o Story mesmo se a biblioteca não guardar o arquivo", async () => {
    mocks.keep.mockResolvedValue(false);
    const info = vi.spyOn(toast, "info");
    onTestFinished(() => info.mockRestore());
    const { container } = show("stories");
    await screen.findByText("@conta_teste");
    fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [new File(["x"], "s.mp4", { type: "video/mp4" })] } });
    fireEvent.submit(container.querySelector("form")!);
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ format: "Story", media_urls: ["storage://visual-qa/test.mp4"] })));
    expect(mocks.keep).toHaveBeenCalledWith(["storage://visual-qa/test.mp4"], "visual-qa", "stories");
    expect(info).toHaveBeenCalledWith(expect.stringContaining("não ficou guardado na biblioteca"));
  });
  it("diz quais contas têm problema ao verificar todas, e o que fazer em cada uma", async () => {
    vi.mocked(listAccounts).mockResolvedValue(["a", "b", "c", "d"].map((id) => ({ id, user_id: "visual-qa", username: `conta_${id}` })));
    onTestFinished(() => { vi.mocked(listAccounts).mockResolvedValue([{ id: "a", user_id: "visual-qa", username: "conta_teste" }]); });
    mocks.request.mockImplementation(async (action: string, values: { account_id?: string }) => {
      if (action === "verify" && values.account_id === "b") throw Object.assign(new Error("Token expirado ou inválido."), { code: "meta_190" });
      if (action === "verify" && values.account_id === "d") throw Object.assign(new Error("Não foi possível concluir."), { unanswered: true });
      return {};
    });
    // "c" answers, but Instagram refuses its posts.
    mocks.monitor.mockResolvedValue({ health: [], alerts: [], restricted: [{ account_id: "c", username: "conta_c", restricted_at: "" }, { account_id: "x", username: "alheia", restricted_at: "" }] });
    show("instagram");
    const more = await screen.findByRole("button", { name: "Mais ações das contas" });
    await waitFor(() => expect(screen.getAllByText(/conta_d/).length).toBeGreaterThan(0));
    fireEvent.keyDown(more, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Verificar saúde das contas" }));
    const dialog = await screen.findByRole("dialog", { name: "3 contas com problema" }, { timeout: 4000 });
    expect(dialog).toHaveTextContent("A outra está funcionando.");
    expect(dialog).toHaveTextContent(/O acesso venceu\. Reconecte a conta\. 1@conta_b/);
    expect(dialog).toHaveTextContent(/O Instagram está recusando os posts\..*1@conta_c/);
    expect(dialog).toHaveTextContent(/Não deu para verificar agora\..*1@conta_d/);
    expect(dialog).not.toHaveTextContent("alheia");
    expect(within(dialog).getByRole("link", { name: "Reconectar contas" })).toHaveAttribute("href", "/avanca/conectar");
  });
  it("manda o Reel no mesmo horário para as contas conectadas e reenvia só o que faltou", async () => {
    const link = (id: string, off = false) => ({ account_id: id, paused: false, reconnect_required: off }) as Connection;
    vi.mocked(listAccounts).mockResolvedValue(["a", "b", "c", "d"].map((id) => ({ id, user_id: "visual-qa", username: `conta_${id}` })));
    vi.mocked(connections).mockResolvedValue([link("a"), link("b", true)]);
    onTestFinished(() => {
      vi.mocked(listAccounts).mockResolvedValue([{ id: "a", user_id: "visual-qa", username: "conta_teste" }]);
      vi.mocked(connections).mockResolvedValue([link("a")]);
    });
    let down = true;
    mocks.save.mockImplementation(async (post: Post) => { if (down && post.account_id === "c") throw Object.assign(new Error("Reconecte sua conta antes de agendar."), { code: "account_not_connected" }); });
    show("reels-new");
    await screen.findByText("Desconectada");
    expect(screen.getByRole("checkbox", { name: /conta_b/ })).toBeDisabled();
    expect(screen.getByText("3 de 4 conta(s) selecionadas")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Quando publicar"), { target: { value: "now" } });
    fireEvent.change(screen.getByLabelText(/^Vídeos/), { target: { files: [new File(["x"], "teste.mp4", { type: "video/mp4" })] } });
    expect(screen.getByText("1 vídeo em 3 contas: sai agora em todas.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Publicar agora" }));

    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("1 de 3 posts não foi agendado");
    expect(notice).toHaveTextContent("@conta_c");
    const sent = () => mocks.save.mock.calls.map(([post]) => post as Post);
    expect(sent().map((post) => post.account_id).sort()).toEqual(["a", "c", "d"]);
    const times = sent().map((post) => Date.parse(post.scheduled_at!));
    expect(Math.max(...times) - Math.min(...times)).toBeLessThan(2000);

    down = false;
    const refused = sent().find((post) => post.account_id === "c")!.id;
    fireEvent.click(within(notice).getByRole("button", { name: "Tentar de novo" }));
    await screen.findByRole("heading", { name: "Agendamentos" });
    expect(sent().slice(3).map((post) => post.id)).toEqual([refused]);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  });
  it("recusa um horário que já passou antes de enviar a mídia", async () => {
    show("reels-new");
    await screen.findByText("@conta_teste");
    fireEvent.change(screen.getByLabelText(/^Vídeos/), { target: { files: [new File(["x"], "teste.mp4", { type: "video/mp4" })] } });
    fireEvent.change(screen.getByLabelText("Quando publicar"), { target: { value: "schedule" } });
    fireEvent.change(screen.getByLabelText("Data e hora"), { target: { value: "2020-01-10T12:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Agendar Reel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Agendar Reel" })).toBeEnabled());
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("mostra em Falharam as falhas do servidor, com o motivo, e não só as da lista curta", async () => {
    const now = new Date().toISOString();
    mocks.page.mockResolvedValue({ total: 633, posts: [{ id: "f", user_id: "visual-qa", account_id: "a", caption: "", format: "Reel", media_urls: [], scheduled_at: now, status: "failed",
      created_at: now, updated_at: now, source: "job", error_code: "meta_25" }] });
    show("reels");
    fireEvent.click(await screen.findByRole("button", { name: /^Falharam/ }));
    expect(await screen.findByText("O Instagram restringiu esta conta. Abra o app nela e resolva o aviso.")).toBeInTheDocument();
    expect(mocks.page).toHaveBeenCalledWith(expect.objectContaining({ statuses: ["failed", "uncertain"], upcoming: false }), 1, 25);
    expect(screen.getByText("Página 1 de 26")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Próxima" }));
    await waitFor(() => expect(mocks.page).toHaveBeenLastCalledWith(expect.objectContaining({ statuses: ["failed", "uncertain"] }), 2, 25));
  });
  it.each([
    ["scheduled", "Conta", "scheduled", "Nenhum agendamento neste filtro."],
    ["reels", "Filtrar publicações por conta", "published", "Nenhum registro encontrado neste filtro."],
  ] as const)("em %s, filtrar por conta procura no servidor e não só na lista carregada", async (section, label, status, empty) => {
    const now = new Date().toISOString();
    // The loaded list has nothing of this account.
    mocks.page.mockImplementation(async ({ accounts }: { accounts?: string[] }) => accounts?.[0] === "a"
      ? { total: 1, posts: [{ id: "longe", user_id: "visual-qa", account_id: "a", caption: "", format: "Reel", media_urls: ["storage://x/longe.mp4"], scheduled_at: now, published_at: now, status, created_at: now, updated_at: now, source: "job" }] }
      : { total: 0, posts: [] });
    show(section);
    await waitFor(() => expect(within(screen.getByLabelText(label)).getAllByRole("option")).toHaveLength(2));
    fireEvent.change(screen.getByLabelText(label), { target: { value: "a" } });
    expect(await screen.findByText(section === "scheduled" ? "1 no filtro" : /· 1 no filtro/)).toBeInTheDocument();
    expect(screen.queryByText(empty)).not.toBeInTheDocument();
    expect(mocks.page).toHaveBeenLastCalledWith(expect.objectContaining({ accounts: ["a"] }), 1, section === "scheduled" ? 30 : 25);
  });
  it("só diz que não há nada no filtro depois da resposta, e usa a lista carregada se o servidor falhar", async () => {
    let answer: (value: unknown) => void = () => {};
    mocks.page.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    show("scheduled");
    expect(await screen.findByText("Buscando na fila…")).toBeInTheDocument();
    await act(async () => answer({ total: 0, posts: [] }));
    expect(await screen.findByText("Nada na fila.")).toBeInTheDocument();
    cleanup();

    mocks.page.mockReset().mockRejectedValue(new Error("sem servidor"));
    const now = new Date().toISOString();
    vi.mocked(listQueuePosts).mockResolvedValueOnce([{ id: "j", user_id: "visual-qa", account_id: "a", caption: "", format: "Reel", media_urls: [], scheduled_at: now, status: "scheduled", created_at: now, updated_at: now, source: "job" }]);
    show("scheduled");
    expect(await screen.findByRole("button", { name: "Cancelar" })).toBeInTheDocument();
  });
  it.each(["scheduled", "reels"])("em %s, avisa quando o cancelamento é recusado", async (section) => {
    const now = new Date().toISOString();
    vi.mocked(listQueuePosts).mockResolvedValueOnce([{ id: "j", user_id: "visual-qa", account_id: "a", caption: "", format: "Reel", media_urls: [], scheduled_at: now, status: "scheduled", created_at: now, updated_at: now, source: "job" }]);
    mocks.cancel.mockRejectedValue(new Error("A postagem já está em processamento ou foi encerrada."));
    const warn = vi.spyOn(toast, "error");
    onTestFinished(() => warn.mockRestore());
    show(section);
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(warn).toHaveBeenCalledWith("A postagem já está em processamento ou foi encerrada."));
  });
  it("tenta de novo um post que falhou e, na dúvida, pergunta antes de arriscar sair duas vezes", async () => {
    const now = new Date().toISOString();
    const job: Post = { id: "j", user_id: "visual-qa", account_id: "a", caption: "", format: "Reel", media_urls: [], scheduled_at: now, status: "failed", error_code: "container_ERROR", created_at: now, updated_at: now, source: "job" };
    vi.mocked(listQueuePosts).mockResolvedValue([job, { ...job, id: "k", status: "published", error_code: null }, { ...job, id: "z", account_id: "de-outra-pessoa" }]);
    onTestFinished(() => { vi.mocked(listQueuePosts).mockResolvedValue([]); });
    const done = vi.spyOn(toast, "success");
    onTestFinished(() => done.mockRestore());
    mocks.retry.mockReset().mockRejectedValueOnce(Object.assign(new Error("dúvida"), { code: "retry_unconfirmed" })).mockResolvedValueOnce({ status: "scheduled" });
    show("reels");
    // Only the failed post of an own account: not the published one, not the one of somebody else.
    const retry = await screen.findByRole("button", { name: "Tentar de novo" });
    fireEvent.click(retry);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Abra @conta_teste e veja se ele está lá");
    expect(mocks.retry).toHaveBeenCalledWith("j", []);
    fireEvent.click(within(dialog).getByRole("button", { name: "Não está lá, enviar de novo" }));
    await waitFor(() => expect(done).toHaveBeenCalledWith(expect.stringContaining("Post de volta na fila")));
    expect(mocks.retry).toHaveBeenLastCalledWith("j", ["retry_unconfirmed"]);
  });
  it("mantém os quatro modos do Reel, campos condicionais e bloqueio sem mídia", async () => {
    show("reels-new");
    await screen.findByText("@conta_teste");
    const mode = screen.getByLabelText("Quando publicar");
    expect(within(mode).getAllByRole("option").map(option => option.getAttribute("value"))).toEqual(["sequence", "schedule", "now", "repeat"]);
    fireEvent.change(mode, { target: { value: "schedule" } });
    expect(screen.getByLabelText("Data e hora")).toHaveAttribute("type", "datetime-local");
    expect(screen.getByRole("button", { name: "Agendar Reel" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Legenda principal/), { target: { value: "Legenda preservada" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /conta_teste/ }));
    fireEvent.change(mode, { target: { value: "repeat" } });
    expect(screen.getByLabelText("Quantas vezes repetir o vídeo")).toHaveAttribute("max", "20");
    expect(screen.getByLabelText(/Legenda principal/)).toHaveValue("Legenda preservada");
    expect(screen.getByRole("button", { name: "Publicar agora" })).toBeDisabled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("mantém filtros da fila, ações de criação e estado vazio", async () => {
    show("scheduled");
    await waitFor(() => expect(within(screen.getByLabelText("Conta")).getAllByRole("option")).toHaveLength(2));
    fireEvent.change(screen.getByLabelText("Conta"), { target: { value: "a" } });
    expect(screen.getByLabelText("Conta")).toHaveValue("a");
    expect(screen.getByRole("link", { name: "Novo Reel" })).toHaveAttribute("href", "/avanca/reels-new");
    expect(screen.getByRole("link", { name: "Novo Story" })).toHaveAttribute("href", "/avanca/stories");
    fireEvent.keyDown(screen.getByRole("button", { name: "Mais opções da fila" }), { key: "Enter" });
    expect(await screen.findByRole("menuitem", { name: "Apagar registros" })).toHaveAttribute("aria-disabled", "true");
  });
  it("mostra os totais do servidor e só cancela a fila inteira depois de confirmar", async () => {
    mocks.counts.mockResolvedValue({ scheduled: 1840, published: 5200, published_today: 310, failed: 4, cancelled: 2 });
    mocks.cancelAll.mockResolvedValue(1840);
    show("scheduled");
    fireEvent.keyDown(screen.getByRole("button", { name: "Mais opções da fila" }), { key: "Enter" });
    const button = await screen.findByRole("menuitem", { name: "Apagar registros" });
    await waitFor(() => expect(button).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(button);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Cancelar os 1.840 agendamentos da fila?")).toBeInTheDocument();
    expect(mocks.cancelAll).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar agendamentos" }));
    await waitFor(() => expect(mocks.cancelAll).toHaveBeenCalledWith([], "visual-qa"));
  });
  it("salva configurações no servidor e avisa quando não consegue, sem perder o que foi digitado", async () => {
    const warn = vi.spyOn(toast, "error");
    onTestFinished(() => warn.mockRestore());
    show("settings");
    fireEvent.change(screen.getByLabelText("Intervalo padrão entre posts (minutos)"), { target: { value: "30" } });
    fireEvent.change(screen.getByLabelText("Legenda padrão dos Reels"), { target: { value: "Minha legenda" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar configurações" }));
    await waitFor(() => expect(mocks.prefs).toHaveBeenCalledWith({ settings: { timezone: "America/Sao_Paulo", intervalMinutes: 30, defaultCaption: "Minha legenda" } }));
    mocks.prefs.mockRejectedValueOnce(new Error("Não foi possível salvar. Nada mudou; tente de novo em instantes."));
    await waitFor(() => expect(screen.getByRole("button", { name: "Salvar configurações" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Salvar configurações" }));
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(screen.getByLabelText("Legenda padrão dos Reels")).toHaveValue("Minha legenda");
  });
  it("não oferece mais as opções que nunca tiveram efeito", () => {
    show("settings");
    for (const label of [/Limite diário por usuário/, /Tentativas automáticas/, /Pausar contas com falhas/]) expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
  });
  it("recebe as configurações de outro aparelho sem apagar o que está sendo digitado", () => {
    show("settings");
    act(() => saveSettings("visual-qa", { timezone: "UTC", intervalMinutes: 12, defaultCaption: "De outro aparelho" }));
    expect(screen.getByLabelText("Legenda padrão dos Reels")).toHaveValue("De outro aparelho");
    fireEvent.change(screen.getByLabelText("Legenda padrão dos Reels"), { target: { value: "Digitando" } });
    act(() => saveSettings("visual-qa", { timezone: "UTC", intervalMinutes: 20, defaultCaption: "Mais nova" }));
    expect(screen.getByLabelText("Legenda padrão dos Reels")).toHaveValue("Digitando");
  });
  it("salva nome e foto do perfil no servidor", async () => {
    show("profile");
    fireEvent.change(screen.getByLabelText("Nome de usuário"), { target: { value: " Ana " } });
    fireEvent.change(screen.getByLabelText(/Foto de perfil/, { selector: "input" }), { target: { files: [new File(["x"], "eu.png", { type: "image/png" })] } });
    await screen.findByAltText("Sua foto de perfil");
    fireEvent.click(screen.getByRole("button", { name: "Salvar perfil" }));
    await waitFor(() => expect(mocks.prefs).toHaveBeenCalledWith({ display_name: "Ana", avatar: expect.stringMatching(/^data:image\/png;base64,/) }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Remover foto" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Remover foto" }));
    await waitFor(() => expect(mocks.prefs).toHaveBeenLastCalledWith({ avatar: "" }));
  });
  it("não exige pasta obrigatória para contas recém-conectadas sem pasta", async () => {
    show("instagram");
    expect(await screen.findByText("@conta_teste")).toBeInTheDocument();
    expect(screen.queryByText(/Adicionar conta a uma pasta/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("organiza a seleção de contas por pastas e permite selecionar todas, por pasta ou individualmente", async () => {
    vi.mocked(listAccounts).mockResolvedValueOnce([
      { id: "a1", user_id: "visual-qa", username: "fitness_1" },
      { id: "a2", user_id: "visual-qa", username: "fitness_2" },
      { id: "b1", user_id: "visual-qa", username: "moda_1" },
    ]);
    saveAccountFolders("visual-qa", ["Fitness", "Moda"]);
    saveAccountMeta("visual-qa", {
      a1: { folder: "Fitness" },
      a2: { folder: "Fitness" },
      b1: { folder: "Moda" },
    });
    show("reels-new");
    await screen.findByText("@fitness_1");

    // Inicialmente todas as 3 contas estão selecionadas
    expect(screen.getByText("3 de 3 conta(s) selecionadas")).toBeInTheDocument();

    // Desmarcar todas as contas
    fireEvent.click(screen.getByRole("button", { name: "Desmarcar todas" }));
    expect(screen.getByText("0 de 3 conta(s) selecionadas")).toBeInTheDocument();

    // Selecionar todas as contas presentes na pasta Fitness
    fireEvent.click(screen.getByRole("button", { name: "Selecionar pasta Fitness" }));
    expect(screen.getByText("2 de 3 conta(s) selecionadas")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /@fitness_1/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /@fitness_2/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /@moda_1/ })).not.toBeChecked();

    // Adicionar conta individualmente (@moda_1) e remover individualmente (@fitness_2)
    fireEvent.click(screen.getByRole("checkbox", { name: /@moda_1/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /@fitness_2/ }));
    expect(screen.getByText("2 de 3 conta(s) selecionadas")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /@fitness_1/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /@fitness_2/ })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /@moda_1/ })).toBeChecked();
  });
});

it("shows the connection hint only on the first visit without a connected account", async () => {
  vi.mocked(listAccounts).mockResolvedValueOnce([]);
  const first = show("dashboard");
  await screen.findByText("Primeiro acesso? Conecte seu Instagram");
  await waitFor(() => expect(localStorage.getItem("avanca:first-connection-seen:visual-qa")).toBe("1"));
  first.unmount();
  vi.mocked(listAccounts).mockResolvedValueOnce([]);
  show("dashboard");
  await waitFor(() => expect(screen.queryByText("Primeiro acesso? Conecte seu Instagram")).not.toBeInTheDocument());
});
it("does not show first-access guidance for an already connected account", async () => {
  show("dashboard");
  await waitFor(() => expect(localStorage.getItem("avanca:first-connection-seen:visual-qa")).toBe("1"));
  expect(screen.queryByText("Primeiro acesso? Conecte seu Instagram")).not.toBeInTheDocument();
});

it("shows metrics and ranking for shared flow accounts on the dashboard", async () => {
  vi.mocked(listAccounts).mockResolvedValueOnce([]);
  mocks.analytics.mockReturnValue({
    report: {
      data: {
        checked_at: "2026-12-13T20:00:00Z",
        accounts: [
          {
            account_id: "shared-1",
            shared: true,
            complete: true,
            unavailable: false,
            profile: {
              username: "convidada_fluxo",
              name: null,
              followers_count: 500,
              follows_count: null,
              media_count: 1,
              profile_picture_url: null,
            },
            videos: [
              {
                id: "vid-1",
                account_id: "shared-1",
                caption: "Reel compartilhado",
                timestamp: "2026-12-13T18:00:00Z",
                media_product_type: "REELS",
                views: 4200,
                likes: 310,
                comments: 12,
                permalink: null,
                thumbnail_url: null,
              },
            ],
          },
        ],
      },
      isPending: false,
      isFetching: false,
      isError: false,
    },
    loadingMore: false,
    loadMore: vi.fn(),
    refreshMetrics: vi.fn(),
  });
  show("dashboard");
  expect((await screen.findAllByText("@convidada_fluxo")).length).toBeGreaterThan(0);
  expect(screen.getByText("Compartilhada")).toBeInTheDocument();
  expect(screen.getByLabelText("Visualizações de Reels")).toHaveTextContent("4.200");
  expect(screen.getByLabelText("Curtidas de Reels")).toHaveTextContent("310");
});

it("exibe organização rápida de pasta ao voltar de uma conexão recente e move a conta para a pasta escolhida", async () => {
  const { rememberRecentInstagramConnection } = await import("@/features/instagram-publisher/browser-login");
  const { loadAccountMeta } = await import("@/features/agonia/schedule");
  saveAccountFolders("visual-qa", ["Clientes", "Fitness"]);
  rememberRecentInstagramConnection({ username: "conta_teste", accountId: "a" });
  show("instagram");
  const region = await screen.findByRole("region", { name: "Organizar conta recém-conectada" });
  expect(within(region).getByText("@conta_teste conectada!")).toBeInTheDocument();
  fireEvent.change(within(region).getByLabelText("Escolher pasta para a conta recém-conectada"), {
    target: { value: "Clientes" },
  });
  fireEvent.click(within(region).getByRole("button", { name: "Adicionar à pasta" }));
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Organizar conta recém-conectada" })).not.toBeInTheDocument(),
  );
  expect(loadAccountMeta("visual-qa")["a"]?.folder).toBe("Clientes");
});

it("hidrata automaticamente a pasta vinda do banco de dados quando a conta é conectada em outro navegador", async () => {
  const { loadAccountMeta } = await import("@/features/agonia/schedule");
  vi.mocked(listAccounts).mockResolvedValueOnce([
    { id: "a", user_id: "visual-qa", username: "conta_teste", folder: "VIP" },
  ]);
  show("instagram");
  await screen.findByText("@conta_teste");
  await waitFor(() => expect(loadAccountMeta("visual-qa")["a"]?.folder).toBe("VIP"));
});


