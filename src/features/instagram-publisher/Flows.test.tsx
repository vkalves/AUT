import { render, screen, fireEvent, waitFor, act, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  usage: vi.fn(),
  health: vi.fn(),
  create: vi.fn(),
  save: vi.fn(),
  add: vi.fn(),
  setMedia: vi.fn(),
  renameFolder: vi.fn(),
  deleteFolder: vi.fn(),
  createFolder: vi.fn(),
  moveMedia: vi.fn(),
  control: vi.fn(),
  cancel: vi.fn(),
  remove: vi.fn(),
  sync: vi.fn(),
  entry: vi.fn(),
  append: vi.fn(),
  edit: vi.fn(),
  removeAccounts: vi.fn(),
  importReel: vi.fn(),
  deleteMedia: vi.fn(),
}));
vi.mock("./reel-import", async () => {
  const { parseReelUrl } = await import("../../../supabase/functions/instagram-reel-import/url");
  return { parseReelUrl, importReelFile: mocks.importReel };
});
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u" } }),
}));
vi.mock("./flows-api", () => ({
  loadFlowData: mocks.load,
  loadMediaUsage: mocks.usage,
  loadFlowHealth: mocks.health,
  createFlow: mocks.create,
  addFlowAccounts: mocks.sync,
  loadFlowEntry: mocks.entry,
  addFlowMedia: mocks.append,
  editFlow: mocks.edit,
  removeFlowAccounts: mocks.removeAccounts,
  savePrefs: mocks.save,
  addMedia: mocks.add,
  setMedia: mocks.setMedia,
  renameFolder: mocks.renameFolder,
  deleteFolder: mocks.deleteFolder,
  createFolder: mocks.createFolder,
  moveMedia: mocks.moveMedia,
  previewMedia: vi.fn().mockResolvedValue(null),
  deleteMediaBatch: async (items: { id: string; url: string }[], userId: string, onProgress?: (completed: number) => void) => {
    const deleted: string[] = []; const failures: { id: string; message: string }[] = [];
    for (const [index, item] of items.entries()) {
      try { await mocks.deleteMedia(item.id, item.url, userId); deleted.push(item.id); }
      catch (error) { failures.push({ id: item.id, message: (error as Error).message }); }
      onProgress?.(index + 1);
    }
    return { deleted, failures };
  },
  cancelFlow: mocks.cancel,
  controlFlow: mocks.control,
  deleteFlow: mocks.remove,
}));
vi.mock("./sound", () => ({
  playConfirmation: vi.fn(),
  unlockAudio: vi.fn(),
}));
vi.mock("./LocalMediaPreviews", () => ({ LocalMediaPreviews: () => null }));
import Flows from "./Flows";
import { toast } from "sonner";
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const media = {
  id: "m",
  url: "storage://u/a.jpg",
  kind: "posts",
  folder: "",
  caption: "",
  created_at: "2026-01-01",
};
function show(accounts = [{ id: "a", username: "perfil" }]) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter>
        <Flows
          accounts={accounts}
          connections={accounts.map(account => ({ account_id: account.id, paused: false, reconnect_required: false }))}
          posts={[]}
          onCreated={vi.fn().mockResolvedValue(undefined)}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const folderCard = (name: RegExp) => within(screen.getByRole("navigation", { name: "Pastas da biblioteca" })).getByRole("button", { name });
async function folderAction(name: string, action: string) {
  fireEvent.keyDown(screen.getByRole("button", { name: `Opções da pasta ${name}` }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: action }));
}
describe("Fluxos interface", () => {
  it("mostra a saúde do fluxo aberto em Campanhas e não a pede enquanto a pessoa cria um fluxo", async () => {
    mocks.load.mockResolvedValue({ media: [media], prefs: { user_id: "u", folders: [], captions: [] }, report: { flows: [] }, flows: ["active", "stopped"].map(state => ({
      id: state, name: `Fluxo ${state}`, state, cycle: 1, created_at: new Date().toISOString(),
      settings: { accountIds: ["a"], mediaIds: ["m"], kind: "posts", gapMinutes: 60, repeat: "loop", schedule: "gap" } })) });
    mocks.health.mockResolvedValue({ checked_at: new Date().toISOString(), flows: { active: [{ account_id: "a", shared: false, username: null, state: "ready", until: null,
      pending: 3, posted_day: 4, failed_day: 0, last_at: new Date().toISOString(), last_base: new Date().toISOString(), next_base: new Date(Date.now() + 3_600_000).toISOString() }] } });
    show();
    const campaigns = await screen.findByRole("button", { name: /Campanhas \(2\)/ });
    expect(mocks.health).not.toHaveBeenCalled();
    fireEvent.click(campaigns);
    const panel = await screen.findByRole("region", { name: "Saúde do fluxo Fluxo active" });
    expect(await within(panel).findByText("Tudo certo")).toBeInTheDocument();
    expect(within(panel).getByText("4 publicados")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Saúde do fluxo Fluxo stopped" })).not.toBeInTheDocument();
  });
  it("só pede o histórico de cada vídeo por conta quando a pessoa abre o painel", async () => {
    mocks.load.mockResolvedValue({ media: [media], prefs: { user_id: "u", folders: [], captions: [] }, flows: [], report: { flows: [] } });
    mocks.usage.mockRejectedValueOnce(new Error("network_error"))
      .mockResolvedValue([{ account_id: "a", media_id: "m", published: 1, pending: 0, last_published_at: null }]);
    show();
    fireEvent.click(await screen.findByRole("checkbox", { name: /@perfil/ }));
    const open = await screen.findByRole("button", { name: "Ineditismo" });
    expect(mocks.usage).not.toHaveBeenCalled();
    fireEvent.click(open);
    // A failure is said, never shown as if every video were new.
    fireEvent.click(await screen.findByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByRole("columnheader", { name: "Inéditas" })).toBeInTheDocument();
    expect(mocks.usage).toHaveBeenCalledTimes(2);
  });
  it("informa falha parcial ao cancelar em lote e continua com as outras campanhas", async () => {
    mocks.cancel.mockRejectedValueOnce(new Error("network_error")).mockResolvedValueOnce({ok:true});
    mocks.load.mockResolvedValue({
      media:[media],prefs:{user_id:"u",folders:[],captions:[]},
      flows:["f1","f2"].map(id=>({id,name:id,state:"active",settings:{accountIds:["a"],mediaIds:["m"],kind:"posts"}})),
      report:null,
    });
    show();
    fireEvent.click(await screen.findByRole("button",{name:/Campanhas \(2\)/}));
    fireEvent.keyDown(screen.getByRole("button",{name:"Mais ações das campanhas"}),{key:"Enter"});
    fireEvent.click(await screen.findByRole("menuitem",{name:"Cancelar todos ativos"}));
    expect(mocks.cancel).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button",{name:"Cancelar fluxos"}));
    await waitFor(()=>expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("1 de 2")));
    expect(mocks.cancel).toHaveBeenCalledWith("f2");
    expect(toast.success).not.toHaveBeenCalled();
  });
  it("adiciona vídeos compatíveis ao fluxo ativo e preserva a seleção em caso de falha", async () => {
    const settings = {accountIds:["a"],kind:"posts",format:"Reel",mediaIds:["old"],gapMinutes:30};
    const video = {...media,id:"new",url:"storage://u/video.mp4",caption:"Vídeo novo"};
    mocks.load.mockResolvedValue({media:[media,video,{...video,id:"old",caption:"Em uso",url:"storage://u/old.mp4"}],
      prefs:{user_id:"u",folders:[],captions:[]},report:null,
      flows:["active","paused","stopped","completed"].map(state=>({id:state,name:state,state,settings}))});
    mocks.append.mockRejectedValueOnce(new Error("A fila mudou")).mockResolvedValueOnce({added:1,queued:1,skipped:0});
    show();
    // Só os fluxos que ainda rodam aparecem aqui; o cancelado não recebe nada.
    fireEvent.click((await screen.findAllByRole("button",{name:"Adicionar mídias"}))[0]);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.queryByText("Quando elas saem")).toBeNull();
    expect(dialog.queryByText("Em uso")).toBeNull();
    expect(dialog.getByText("Selecionar todas (1)")).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button",{name:"Vídeo novo"}));
    fireEvent.click(dialog.getByRole("button",{name:"Adicionar à fila (1)"}));
    await dialog.findByText("A fila mudou");
    fireEvent.click(dialog.getByRole("button",{name:"Adicionar à fila (1)"}));
    await waitFor(()=>expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.append).toHaveBeenLastCalledWith("active",["new"],"end");
    expect(mocks.create).not.toHaveBeenCalled();
  });
  describe("mudar um fluxo que já existe", () => {
    const people = [{ id: "a", username: "ana" }, { id: "b", username: "bia" }, { id: "c", username: "caio" }];
    const settings = { name: "Loja", accountIds: ["a", "b", "c"], kind: "posts", format: "Reel", mediaIds: ["old", "other"], gapMinutes: 60,
      caption: "Oi", variations: [], repeat: "loop", startAt: null, batchSize: 500, restMinutes: 0 };
    const video = { ...media, id: "new", url: "storage://u/video.mp4", caption: "Vídeo novo" };
    const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    const row = (account_id: string, extra = {}) => ({ account_id, shared: false, username: null, state: "ready", until: null, pending: 2,
      posted_day: 1, failed_day: 0, last_at: inHours(-1), last_base: inHours(-1), next_base: inHours(1), ...extra });
    const begin = async (flow: Record<string, unknown> = {}, rows = [row("a"), row("b"), row("c", { state: "reconnect" })]) => {
      const { settings: extra, ...rest } = flow as { settings?: Record<string, unknown> };
      mocks.load.mockResolvedValue({ media: [video], prefs: { user_id: "u", folders: [], captions: [] },
        report: { flows: [{ id: "f", published: 9, pending: 3, review: 2 }] },
        flows: [{ id: "f", name: "Loja", state: "active", cycle: 4, settings: { ...settings, ...extra }, ...rest }] });
      mocks.health.mockResolvedValue({ checked_at: new Date().toISOString(), flows: { f: rows } });
      show(people);
      fireEvent.click(await screen.findByRole("button", { name: /^Campanhas/ }));
    };
    const edit = async (tab?: string) => {
      fireEvent.click(await screen.findByRole("button", { name: "Editar" }));
      const dialog = within(await screen.findByRole("dialog"));
      if (tab) fireEvent.click(dialog.getByRole("button", { name: tab }));
      return dialog;
    };

    it("mostra o ritmo em palavras e o quanto falta do ciclo, não de todos eles", async () => {
      await begin();
      expect(await screen.findByText("a cada 1 h")).toBeInTheDocument();
      expect(screen.getByText("50% deste ciclo")).toBeInTheDocument();
      expect(screen.getByText("2 com falha ou sem confirmação")).toBeInTheDocument();
    });

    it("envia só o que mudou nos horários e avisa para quando a fila vai", async () => {
      mocks.edit.mockResolvedValue({ retimed: 6, rewritten: 0, next_at: inHours(2) });
      await begin();
      const dialog = await edit("Horários");
      const save = dialog.getByRole("button", { name: "Salvar" });
      expect(save).toBeDisabled();
      fireEvent.click(dialog.getByRole("button", { name: "4h" }));
      expect(dialog.getByRole("status")).toHaveTextContent("6 postagens da fila passam para o novo ritmo, na mesma ordem.");
      fireEvent.click(save);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(mocks.edit).toHaveBeenCalledWith("f", { rhythm: { schedule: "gap", gapMinutes: 240, batchSize: 500, restMinutes: 0 } });
      expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("6 postagens mudaram de horário."));
    });

    it("não deixa salvar um horário digitado pela metade nem um intervalo curto demais", async () => {
      await begin();
      const dialog = await edit("Horários");
      fireEvent.change(dialog.getByLabelText("Intervalo entre envios"), { target: { value: "0.01" } });
      expect(dialog.getByRole("button", { name: "Salvar" })).toBeDisabled();
      fireEvent.click(dialog.getByRole("button", { name: "Horários fixos" }));
      expect(dialog.getByRole("button", { name: "Salvar" })).toBeEnabled();
      fireEvent.change(dialog.getByLabelText("Novo horário"), { target: { value: "15:00" } });
      expect(dialog.getByRole("button", { name: "Salvar" })).toBeDisabled();
      expect(mocks.edit).not.toHaveBeenCalled();
    });

    it("abre com os horários do fluxo e não diz que mudaram", async () => {
      await begin({ settings: { schedule: "slots", slots: ["09:00", "18:00"], timeZone: "America/Sao_Paulo", gapMinutes: 3, repeat: "once", batchSize: 4, restMinutes: 30 } });
      const dialog = await edit("Horários");
      expect(dialog.getByText("09:00")).toBeInTheDocument();
      expect(dialog.getByLabelText("Fuso")).toHaveValue("America/Sao_Paulo");
      expect(dialog.getByLabelText("Publicações por lote, por conta")).toHaveValue(4);
      expect(dialog.getByRole("button", { name: "Salvar" })).toBeDisabled();
      fireEvent.click(dialog.getByLabelText("Repetir campanha em loop"));
      mocks.edit.mockRejectedValueOnce(new Error("A fila mudou"));
      fireEvent.click(dialog.getByRole("button", { name: "Salvar" }));
      expect(await dialog.findByText("A fila mudou")).toBeInTheDocument();
      expect(mocks.edit).toHaveBeenCalledWith("f", { repeat: "loop" });
    });

    it("troca nome e legendas, e esconde as legendas nos Stories", async () => {
      mocks.edit.mockResolvedValue({ retimed: 0, rewritten: 1, next_at: null });
      await begin();
      const dialog = await edit("Textos");
      fireEvent.change(dialog.getByLabelText("Nome do fluxo"), { target: { value: " Loja nova " } });
      fireEvent.change(dialog.getByLabelText(/^Variações/), { target: { value: "Um\n---\nDois\n---\n" } });
      fireEvent.click(dialog.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(mocks.edit).toHaveBeenCalledWith("f", { name: "Loja nova", texts: { caption: "Oi", variations: ["Um", "Dois"] } });
    });

    it("não mostra legendas em um fluxo de Stories", async () => {
      await begin({ settings: { kind: "stories" } });
      const dialog = await edit("Nome");
      expect(dialog.queryByLabelText("Legenda do fluxo")).toBeNull();
    });

    it("retira contas só depois de explicar o que acontece", async () => {
      mocks.removeAccounts.mockResolvedValue({ removed: 1, cancelled: 2, moved: 0 });
      await begin();
      const dialog = await edit();
      expect(await dialog.findByText("precisa reconectar")).toBeInTheDocument();
      fireEvent.click(dialog.getByRole("button", { name: "Marcar com problema (1)" }));
      fireEvent.click(dialog.getByRole("button", { name: "Retirar 1 do fluxo" }));
      expect(mocks.removeAccounts).not.toHaveBeenCalled();
      expect(dialog.getByRole("alert")).toHaveTextContent("2 postagens que ainda sairiam são canceladas.");
      fireEvent.click(dialog.getByRole("button", { name: "Retirar 1 conta" }));
      await waitFor(() => expect(mocks.removeAccounts).toHaveBeenCalledWith("f", ["c"]));
      expect(toast.success).toHaveBeenCalledWith("1 conta retirada. 2 postagens canceladas.");
    });

    it("não deixa o fluxo sem nenhuma conta", async () => {
      await begin();
      const dialog = await edit();
      for (const name of ["@ana", "@bia", "@caio"]) fireEvent.click(dialog.getByRole("checkbox", { name }));
      expect(dialog.getByRole("button", { name: "Retirar 3 do fluxo" })).toBeDisabled();
      expect(dialog.getByRole("status")).toHaveTextContent("pelo menos uma conta");
    });

    it("deixa escolher quando as mídias novas saem", async () => {
      mocks.append.mockResolvedValue({ added: 1, queued: 3, skipped: 0 });
      await begin();
      fireEvent.click(await screen.findByRole("button", { name: "Adicionar mídias" }));
      const dialog = within(await screen.findByRole("dialog"));
      expect(await dialog.findByRole("radio", { name: /No fim da fila/ })).toBeChecked();
      fireEvent.click(dialog.getByRole("radio", { name: /Primeiro/ }));
      fireEvent.click(dialog.getByRole("button", { name: "Vídeo novo" }));
      fireEvent.click(dialog.getByRole("button", { name: "Adicionar à fila (1)" }));
      await waitFor(() => expect(mocks.append).toHaveBeenCalledWith("f", ["new"], "first"));
    });

    it.each([
      [{ state: "paused", last_error: "no_available_media" }, /acabaram as mídias/, /volta a postar sozinho/],
      [{ state: "paused", last_error: "no_available_accounts" }, /Reconecte uma delas/, /saem quando uma conta voltar/],
      [{ state: "paused" }, null, /só saem quando você retomar/],
      [{ state: "completed" }, null, /já terminou/],
    ])("recebe mídias também quando está %j e diz o que acontece", async (flow, reason, note) => {
      await begin(flow);
      if (reason) expect(await screen.findByText(reason)).toBeInTheDocument();
      fireEvent.click(await screen.findByRole("button", { name: "Adicionar mídias" }));
      expect(within(await screen.findByRole("dialog")).getByRole("status")).toHaveTextContent(note);
    });

    it("não oferece mudanças em um fluxo cancelado", async () => {
      await begin({ state: "stopped" });
      expect(await screen.findByText("Cancelada")).toBeInTheDocument();
      for (const name of ["Editar", "Adicionar mídias", "Adicionar contas"]) expect(screen.queryByRole("button", { name })).toBeNull();
    });
  });

  it("mantém a ordem do upload e exige confirmação no painel de campanhas",async()=>{
    mocks.load.mockResolvedValue({media:[media],prefs:{user_id:"u",folders:[],captions:[]},report:null,
      flows:[{id:"f",state:"active",name:"Teste",settings:{accountIds:["a"],kind:"posts",mediaIds:["m"],gapMinutes:30}}]});
    mocks.add.mockImplementationOnce(async (_files,_user,_kind,_folder,_progress,callbacks)=>{
      for (const id of ["b","a"]) callbacks.onSaved({...media,id,url:"storage://u/"+id+".mp4"});
      return {ids:["a","b"],errors:[]};
    });
    mocks.append.mockResolvedValueOnce({added:2,queued:2,skipped:0});
    show();
    fireEvent.click(await screen.findByRole("button",{name:/Campanhas \(1\)/}));
    fireEvent.click(screen.getByRole("button",{name:"Adicionar mídias"}));
    fireEvent.change(screen.getByLabelText("Novos arquivos para o fluxo"),{target:{
      files:["a","b"].map(name=>new File(["x"],name+".mp4",{type:"video/mp4"})),
    }});
    const save=await screen.findByRole("button",{name:"Adicionar à fila (2)"});
    expect(mocks.append).not.toHaveBeenCalled();
    fireEvent.click(save);
    await waitFor(()=>expect(mocks.append).toHaveBeenCalledWith("f",["a","b"],"end"));
  });
  describe("adicionar contas a um fluxo ativo", () => {
    const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    const account = (id: string, state = "ready", all = 100, remaining = 40) => ({ id, username: id, state, all, remaining });
    const entry = (changes = {}) => ({
      split: false, loop: false, time_zone: null, times: { skip: at(3), next: at(1) }, start: "skip", videos: { all: 100, remaining: 40 }, movable: 0,
      accounts: [account("ana", "in_flow", 0, 0), account("bia"), account("bea"), account("caio", "ready", 80, 0), account("dri", "permissions", 0, 0), account("eva", "reconnect", 0, 0)], ...changes,
    });
    const active = { id: "f1", name: "Loja", state: "active", cycle: 1, settings: { accountIds: ["ana"], mediaIds: ["m"], kind: "posts", repeat: "once", gapMinutes: 60, distribution: "all" } };
    async function open(data = entry(), flow: Record<string, unknown> = active, failure?: Error) {
      mocks.sync.mockReset();
      mocks.entry.mockReset(); mocks.entry.mockResolvedValue(data);
      if (failure) mocks.entry.mockRejectedValueOnce(failure);
      mocks.load.mockResolvedValue({ media: [media], prefs: { user_id: "u", folders: [], captions: [] }, flows: [flow], report: { flows: [] } });
      show();
      fireEvent.click(await screen.findByRole("button", { name: "Adicionar contas" }));
      const dialog = within(await screen.findByRole("dialog", { name: "Adicionar contas ao fluxo" }));
      await waitFor(() => expect(mocks.entry).toHaveBeenCalledWith("f1"));
      return dialog;
    }

    it("mostra quem entra, quantos vídeos recebe e quando começa, e envia as escolhas", async () => {
      const dialog = await open();
      fireEvent.click(await dialog.findByRole("checkbox", { name: "@bia" }));
      expect(dialog.getByRole("status")).toHaveTextContent(/1 conta, 100 vídeos\. Primeira postagem/);
      expect(dialog.getByRole("radio", { name: /Depois da próxima postagem/ })).toBeChecked();
      expect(dialog.getByText(/Faltam 2 horas ou menos: começa na seguinte/)).toBeInTheDocument();
      fireEvent.click(dialog.getByRole("checkbox", { name: "@caio" }));
      expect(dialog.getByRole("status")).toHaveTextContent(/2 contas, de 80 a 100 vídeos em cada uma/);
      expect(dialog.getByText("recebe 80 de 100 vídeos")).toBeInTheDocument();
      // Only what is left: caio has nothing to receive and leaves the selection.
      fireEvent.click(dialog.getByRole("radio", { name: /Só os que faltam sair/ }));
      fireEvent.click(dialog.getByRole("radio", { name: /Junto com a próxima/ }));
      expect(dialog.getByRole("status")).toHaveTextContent(/1 conta, 40 vídeos/);
      mocks.sync.mockResolvedValue({ added: 1, queued: 40, first_at: at(1), refused: [] });
      fireEvent.click(dialog.getByRole("button", { name: "Adicionar 1 conta" }));
      await waitFor(() => expect(mocks.sync).toHaveBeenCalledWith("f1", ["bia"], { media: "remaining", start: "next" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/^1 conta adicionada\. Primeira postagem: /));
      expect(mocks.create).not.toHaveBeenCalled();
    });
    it("já entra na próxima quando faltam mais de 2 horas e deixa a regra com o servidor", async () => {
      const dialog = await open(entry({ times: { skip: at(8), next: at(3) }, start: "next" }));
      expect(await dialog.findByRole("radio", { name: /Junto com a próxima/ })).toBeChecked();
      expect(dialog.getByText(/Faltam mais de 2 horas: já posta na próxima/)).toBeInTheDocument();
      fireEvent.click(dialog.getByRole("checkbox", { name: "@bia" }));
      mocks.sync.mockResolvedValue({ added: 1, queued: 100, first_at: at(3), refused: [] });
      fireEvent.click(dialog.getByRole("button", { name: "Adicionar 1 conta" }));
      await waitFor(() => expect(mocks.sync).toHaveBeenCalledWith("f1", ["bia"], { media: "all" }));
    });
    it("explica por que as outras não entram, com o caminho para resolver", async () => {
      const dialog = await open();
      expect(await dialog.findByText("Não podem entrar agora (2)")).toBeInTheDocument();
      expect(dialog.getByText("Sem permissão para postar").closest("li")).toHaveTextContent("@dri");
      expect(dialog.getByText("Precisa reconectar").closest("li")).toHaveTextContent("@eva");
      expect(dialog.getAllByRole("link", { name: "Reconectar" })[0]).toHaveAttribute("href", "/avanca/conectar");
      expect(dialog.getByText("Já estão no fluxo (1)")).toBeInTheDocument();
      expect(dialog.queryByRole("checkbox", { name: "@dri" })).not.toBeInTheDocument();
    });
    it("continua aberta e diz quem ficou de fora quando só parte entra", async () => {
      const dialog = await open();
      fireEvent.click(await dialog.findByRole("button", { name: "Selecionar todas" }));
      mocks.sync.mockResolvedValue({ added: 2, queued: 200, first_at: at(3), refused: [{ id: "bea", username: "bea", state: "paused" }] });
      fireEvent.click(dialog.getByRole("button", { name: "Adicionar 3 contas" }));
      const alert = await dialog.findByRole("alert");
      expect(alert).toHaveTextContent("2 contas entraram, 1 ficou de fora");
      expect(alert).toHaveTextContent("Primeira postagem: ");
      expect(alert).toHaveTextContent("Pausada @bea");
      expect(dialog.getByRole("button", { name: "Adicionar contas" })).toBeDisabled();
      expect(mocks.entry.mock.calls.length).toBeGreaterThan(1);
    });
    it("mantém a seleção e mostra o motivo quando o envio falha", async () => {
      const dialog = await open();
      fireEvent.click(await dialog.findByRole("checkbox", { name: "@bia" }));
      mocks.sync.mockRejectedValue(new Error("Sem resposta"));
      fireEvent.click(dialog.getByRole("button", { name: "Adicionar 1 conta" }));
      expect(await dialog.findByText("Sem resposta")).toBeInTheDocument();
      expect(dialog.getByRole("checkbox", { name: "@bia" })).toBeChecked();
      expect(dialog.getByRole("button", { name: "Adicionar 1 conta" })).toBeEnabled();
    });
    it("busca sem depender de acento e seleciona só o que foi encontrado", async () => {
      const names = ["joão.loja", "joana", "maria", "rita", "lia", "bruna", "carla", "sara", "tais"];
      const dialog = await open(entry({ accounts: names.map((name) => account(name)) }));
      fireEvent.change(await dialog.findByRole("searchbox", { name: "Buscar conta" }), { target: { value: "@Joao" } });
      expect(dialog.getAllByRole("checkbox")).toHaveLength(1);
      fireEvent.click(dialog.getByRole("button", { name: "Selecionar encontradas" }));
      fireEvent.change(dialog.getByRole("searchbox", { name: "Buscar conta" }), { target: { value: "" } });
      expect(dialog.getByRole("button", { name: "Adicionar 1 conta" })).toBeEnabled();
      expect(dialog.getByRole("checkbox", { name: "@joana" })).not.toBeChecked();
    });
    it("explica a divisão e não deixa entrar quando não há o que dividir", async () => {
      const flow = { ...active, settings: { ...active.settings, distribution: "split" } };
      const split = await open(entry({ split: true, movable: 2 }), flow);
      fireEvent.click(await split.findByRole("checkbox", { name: "@bia" }));
      expect(split.getByRole("status")).toHaveTextContent("cada conta nova assume cerca de 1 dos que ainda não saíram");
      expect(split.queryByRole("radio")).not.toBeInTheDocument();
      fireEvent.click(split.getByRole("checkbox", { name: "@bea" }));
      expect(split.getByRole("status")).toHaveTextContent("Não há vídeos suficientes na fila");
      expect(split.getByRole("button", { name: "Adicionar 2 contas" })).toBeDisabled();
    });
    it("permite tentar de novo quando a lista não carrega", async () => {
      const dialog = await open(entry(), active, new Error("Sem conexão"));
      expect(await dialog.findByRole("alert")).toHaveTextContent("Sem conexão");
      expect(dialog.getByRole("button", { name: "Adicionar contas" })).toBeDisabled();
      fireEvent.click(dialog.getByRole("button", { name: "Tentar novamente" }));
      expect(await dialog.findByRole("checkbox", { name: "@bia" })).toBeInTheDocument();
      expect(dialog.queryByRole("alert")).not.toBeInTheDocument();
    });
  });
  it("mantém contas de fluxos ativos selecionáveis em novos fluxos", async () => {
    mocks.load.mockResolvedValue({
      media: [media],
      prefs: { user_id: "u", folders: [], captions: [] },
      flows: [{ id: "f1", name: "Campanha ativa", state: "active", settings: { accountIds: ["a"], mediaIds: ["m"], kind: "posts" } }],
      report: { flows: [], usage: [] },
    });
    show([{ id: "a", username: "ocupada" }, { id: "b", username: "livre" }]);
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    const occupied = await screen.findByRole("checkbox", { name: /@ocupada/ });
    expect(occupied).toBeInTheDocument();
    expect(screen.getByText(/em outro fluxo/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "@livre" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Todas ativas" }));
    expect(occupied).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "@livre" })).toBeChecked();
  });

  it("deixa muitas contas fechadas por pasta até pedir para mostrar", async () => {
    mocks.load.mockResolvedValue({ media: [media], prefs: { user_id: "u", folders: [], captions: [] }, flows: [], report: { flows: [], usage: [] } });
    show(Array.from({ length: 40 }, (_, i) => ({ id: `a${i}`, username: `perfil${i}` })));
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    expect(screen.queryByRole("checkbox", { name: "@perfil0" })).not.toBeInTheDocument();
    // A folder can be chosen without opening it.
    fireEvent.click(screen.getByRole("button", { name: "Selecionar pasta Sem pasta" }));
    expect(screen.getByRole("button", { name: "Sem pasta 40/40" })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "Mostrar contas" }));
    expect(screen.getByRole("checkbox", { name: "@perfil0" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Ocultar contas" }));
    expect(screen.queryByRole("checkbox", { name: "@perfil0" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sem pasta 40/40" }));
    expect(screen.getByRole("checkbox", { name: "@perfil39" })).toBeChecked();
  });

  it("libera contas de fluxos encerrados para novos fluxos", async () => {
    mocks.load.mockResolvedValue({
      media: [media],
      prefs: { user_id: "u", folders: [], captions: [] },
      flows: [{ id: "f1", name: "Campanha encerrada", state: "stopped", settings: { accountIds: ["a"], mediaIds: ["m"], kind: "posts" } }],
      report: { flows: [], usage: [] },
    });
    show([{ id: "a", username: "liberada" }]);
    expect(await screen.findByRole("checkbox", { name: "@liberada" })).toBeInTheDocument();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deleteMedia.mockReset().mockResolvedValue(undefined);
    mocks.load.mockResolvedValue({
      media: [media],
      prefs: { user_id: "u", folders: [], captions: [] },
      flows: [],
      report: { flows: [], usage: [] },
    });
    mocks.create.mockResolvedValue({ ok: true });
  });
  it("preserva a seleção entre pastas e respeita a ordem escolhida mesmo com a biblioteca em outra ordem", async () => {
    mocks.load.mockResolvedValue({
      media: [media, {...media, id:"n", url:"storage://u/n.jpg", folder:"Ofertas"}],
      prefs: {user_id:"u", folders:["Ofertas"], captions:[]}, flows:[], report:null,
    });
    show();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Ofertas · N" }));
    fireEvent.click(folderCard(/^Sem pasta/));
    expect(screen.getByRole("group", { name: "Ações das mídias da pasta aberta" })).toHaveTextContent("1 mídia · 1 selecionada em outras pastas");
    fireEvent.click(screen.getByLabelText("Selecionar todas as mídias desta pasta"));
    fireEvent.click(screen.getByRole("button", { name: "Manter ordem" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "@perfil" }));
    fireEvent.click(screen.getByRole("button", { name: "Criar fluxo e iniciar" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({mediaIds:["n","m"], random:false})));
  });
  it("permite pausar e recupera as legendas e a sequência de uma campanha sem o relatório", async () => {
    mocks.load.mockResolvedValue({
      media: [media, {...media,id:"n",url:"storage://u/n.jpg"}],
      prefs: {user_id:"u",folders:[],captions:[],folder_captions:{"":["Outro texto"]}},
      flows:[{id:"f",name:"Anterior",state:"active",settings:{accountIds:["a"],kind:"posts",
        random:false,mediaIds:["n","m"],folderCaptions:{"":["Legenda do fluxo"]}}}],report:null,
    });
    show();
    fireEvent.click(await screen.findByRole("button",{name:/Campanhas \(1\)/}));
    fireEvent.click(screen.getByRole("button",{name:"Pausar campanha"}));
    await waitFor(() => expect(mocks.control).toHaveBeenCalledWith("f","pause"));
    fireEvent.keyDown(screen.getByRole("button",{name:"Mais ações de Anterior"}),{key:"Enter"});
    fireEvent.click(await screen.findByRole("menuitem",{name:"Reusar"}));
    fireEvent.click(await screen.findByText("Legendas sorteadas por pasta"));
    expect(screen.getByLabelText("Sem pasta",{selector:"textarea"})).toHaveValue("Legenda do fluxo");
    fireEvent.click(screen.getByRole("button",{name:"Criar fluxo e iniciar"}));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({mediaIds:["n","m"],folderCaptions:{"":["Legenda do fluxo"]}})));
  });
  it("impede o envio enquanto houver um horário digitado e ainda não incluído", async () => {
    show();
    fireEvent.click(await screen.findByRole("checkbox", {name:"Foto · M"}));
    fireEvent.click(screen.getByRole("checkbox", {name:"@perfil"}));
    fireEvent.click(screen.getByRole("button", {name:"Horários fixos"}));
    const time = screen.getByLabelText("Novo horário");
    const submit = screen.getByRole("button", {name:"Criar fluxo e iniciar"});
    fireEvent.change(time, {target:{value:"11:00"}});
    expect(submit).toBeDisabled();
    fireEvent.keyDown(time,{key:"Enter"});
    expect(screen.getByLabelText("Remover horário 11:00")).toBeInTheDocument();
    fireEvent.change(time,{target:{value:"11:02"}});
    fireEvent.keyDown(time,{key:"Enter"});
    expect(screen.getByText(/pelo menos 3 minutos entre eles/)).toBeInTheDocument();
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Remover horário 11:02"));
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({slots:["09:00","11:00","12:30","18:00","21:00"]})));
  });
  it("repete apenas a falha escolhida na pasta original e conserva as outras tentativas", async () => {
    mocks.load.mockResolvedValue({media:[media],prefs:{user_id:"u",folders:["Ofertas"],captions:[]},flows:[],report:null});
    mocks.add.mockRejectedValueOnce(new Error("erro 1")).mockRejectedValueOnce(new Error("erro 2"))
      .mockResolvedValue({ids:["ok"],errors:[]});
    show();
    await screen.findByRole("navigation",{name:"Pastas da biblioteca"});
    fireEvent.click(folderCard(/^Ofertas/));
    const files = ["a","b"].map(name=>new File(["x"],name+".mp4",{type:"video/mp4"}));
    fireEvent.change(screen.getByLabelText("Adicionar mídias à fila"),{target:{files}});
    await screen.findByText("erro 1");
    fireEvent.click(folderCard(/^Sem pasta/));
    fireEvent.click(screen.getAllByRole("button",{name:"Tentar novamente"})[0]);
    await waitFor(()=>expect(mocks.add).toHaveBeenCalledTimes(3));
    expect(mocks.add.mock.calls[2].slice(0,4)).toEqual([[files[0]],"u","posts","Ofertas"]);
    expect(screen.getByText("erro 2")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button",{name:"Reenviar falhas"}));
    await waitFor(()=>expect(mocks.add).toHaveBeenCalledTimes(4));
    expect(mocks.add.mock.calls[3].slice(0,4)).toEqual([[files[1]],"u","posts","Ofertas"]);
  });
  it("preserva a ordem de arquivos que terminam o upload em ordem inversa", async () => {
    const library = [media];
    mocks.load.mockImplementation(async () => ({media:[...library],prefs:{user_id:"u",folders:[],captions:[]},flows:[],report:null}));
    const complete: Array<() => void> = [];
    mocks.add.mockImplementation((files, _user, _kind, _folder, _progress, callbacks) =>
      new Promise(resolve => {
        complete.push(() => {
          const saved = {...media,id:files[0].name,url:"storage://u/"+files[0].name};
          library.push(saved);
          callbacks.onSaved(saved);
          resolve({ids:[saved.id], errors:[]});
        });
      }));
    show();
    const files = ["a","b"].map(name=>new File(["x"],name+".mp4",{type:"video/mp4"}));
    fireEvent.change(await screen.findByLabelText("Adicionar mídias à fila"),{target:{files}});
    await act(async () => complete[1]());
    await act(async () => complete[0]());
    await screen.findByText(/0 conta\(s\) · 2 mídia\(s\)/);
    fireEvent.click(screen.getByRole("button",{name:"Manter ordem"}));
    fireEvent.click(screen.getByRole("checkbox",{name:"@perfil"}));
    fireEvent.click(screen.getByRole("button",{name:"Criar fluxo e iniciar"}));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      mediaIds:["a.mp4","b.mp4"],random:false,
    })));
  });
  it("não envia mais de cem pastas sem relação com a seleção", async () => {
    const folders = Array.from({length:101},(_,i) => "Pasta " + i);
    mocks.load.mockResolvedValue({media:[media],prefs:{user_id:"u",folders,captions:[],folder_captions:{
      "":["Legenda"], "Pasta 1":["Não usada"],
    }},flows:[],report:null});
    show();
    fireEvent.click(await screen.findByRole("checkbox",{name:"Foto · M"}));
    fireEvent.click(screen.getByRole("checkbox",{name:"@perfil"}));
    fireEvent.click(screen.getByRole("button",{name:"Criar fluxo e iniciar"}));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      folderCaptions:{"":["Legenda"]},
    })));
  });
  it("limpa o metadado de até 3 mídias por vez e acrescenta novas seleções à fila em andamento", async () => {
    const resolvers: Array<() => void> = [];
    mocks.add.mockImplementation((files, _user, _kind, _folder, _progress, callbacks) => {
      callbacks.onItem({ index: 0, name: files[0].name, status: "processing", message: "Limpando vídeo…" });
      return new Promise(resolve => {
        resolvers.push(() => {
          callbacks.onItem({ index: 0, name: files[0].name, status: "done", message: "Pronta para publicar" });
          resolve({ ids: [files[0].name], errors: [] });
        });
      });
    });
    mocks.load.mockResolvedValue({ media: [], prefs: { user_id: "u", folders: [], captions: [] }, flows: [], report: { flows: [], usage: [] } });
    show(); await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    const input = screen.getByLabelText("Adicionar mídias à fila");
    const files = ["one.mp4", "two.mp4", "three.mp4", "four.mp4", "five.mp4"].map(
      name => new File(["video"], name, { type: "video/mp4" }),
    );
    // Start with 1 file -> 1 active worker; then add 4 more -> spins up 2 more workers so 3 clean simultaneously!
    fireEvent.change(input, { target: { files: [files[0]] } });
    await waitFor(() => expect(mocks.add).toHaveBeenCalledTimes(1));
    expect(input).toBeEnabled();
    expect(screen.getByLabelText("Adicionar mídias à pasta vazia")).toBeEnabled();

    fireEvent.change(input, { target: { files: files.slice(1) } });
    await waitFor(() => expect(mocks.add).toHaveBeenCalledTimes(3));
    const queue = screen.getByRole("region", { name: "Fila de upload" });
    expect(within(queue).getByText(/3 limpando agora/)).toBeInTheDocument();
    expect(within(queue).getByText(/2 na fila/)).toBeInTheDocument();

    // Completing 1 of the 3 immediately starts the 4th item in queue
    await act(async () => { resolvers[0](); });
    await waitFor(() => expect(mocks.add).toHaveBeenCalledTimes(4));

    // Finish remaining items
    await act(async () => { resolvers[1](); resolvers[2](); });
    await waitFor(() => expect(mocks.add).toHaveBeenCalledTimes(5));
    await act(async () => { resolvers[3](); resolvers[4](); });

    expect(mocks.add.mock.calls.map(call => call[0].map((file: File) => file.name))).toEqual(
      files.map(file => [file.name]),
    );
    await waitFor(() => expect(within(queue).getAllByText("Pronta para publicar")).toHaveLength(5));
    expect(input).toBeEnabled();
  });
  it("enfileira um arquivo arrastado apenas uma vez e continua após uma falha", async () => {
    let failFirst: () => void;
    mocks.add.mockImplementationOnce(() => new Promise((_resolve, reject) => { failFirst = () => reject(new Error("Vídeo inválido")); }))
      .mockImplementation(async (files, _user, _kind, _folder, _progress, callbacks) => {
        callbacks.onItem({ index: 0, name: files[0].name, status: "done", message: "Pronta para publicar" });
        return { ids: ["second"], errors: [] };
      });
    show(); await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    const input = screen.getByLabelText("Adicionar mídias à fila");
    fireEvent.change(input, { target: { files: [new File(["x"], "bad.mp4", { type: "video/mp4" })] } });
    await waitFor(() => expect(mocks.add).toHaveBeenCalledTimes(1));
    fireEvent.drop(input.closest("label")!, { dataTransfer: { files: [new File(["x"], "next.mp4", { type: "video/mp4" })] } });
    const queue = screen.getByRole("region", { name: "Fila de upload" });
    expect(within(queue).getAllByText("next.mp4")).toHaveLength(1);
    await act(async () => { failFirst!(); });
    await waitFor(() => expect(mocks.add).toHaveBeenCalledTimes(2));
    expect(within(queue).getByText("Vídeo inválido")).toBeInTheDocument();
    expect(within(queue).getByText("Pronta para publicar")).toBeInTheDocument();
  });
  it("exige seleção, conserva a distribuição e envia os dados revisados", async () => {
    show();
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    const submit = screen.getByRole("button", {
      name: "Criar fluxo e iniciar",
    });
    expect(submit).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Evitar mídias já usadas ou reservadas na mesma conta" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Foto · M" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "@perfil" }));
    expect(submit).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Nome do fluxo (opcional)"), {
      target: { value: "Campanha" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Dividir entre as contas" }),
    );
    fireEvent.click(submit);
    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Campanha",
          accountIds: ["a"],
          mediaIds: ["m"],
          gapMinutes: 60,
          gapPostDelay: true,
          distribution: "split",
          startAt: null,
          avoidReuse: false,
        }),
      ),
    );
  });
  it("envia horários fixos sem transformar o GAP em espaçamento", async () => {
    show();
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    fireEvent.click(screen.getByRole("checkbox", { name: "Foto · M" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "@perfil" }));
    fireEvent.click(screen.getByRole("button", { name: "Horários fixos" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Criar fluxo e iniciar" }),
    );
    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          schedule: "slots",
          slots: ["09:00", "12:30", "18:00", "21:00"],
          gapMinutes: 3,
          gapPostDelay: true,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          startAt: null,
        }),
      ),
    );
  });
  it("mantém o loop e o descanso mesmo sem o relatório de uso", async () => {
    mocks.load.mockResolvedValue({
      media: [media], prefs: { user_id: "u", folders: [], captions: [] }, flows: [], report: null,
    });
    show();
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    fireEvent.click(screen.getByRole("checkbox", { name: "Foto · M" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "@perfil" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Repetir campanha em loop" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Descansar entre lotes" }));
    fireEvent.click(screen.getByRole("button", { name: "Criar fluxo e iniciar" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ repeat: "loop", restMinutes: 20 }),
    ));
  });
  it("envia loop, descanso e legendas da pasta na criação da campanha", async () => {
    show();
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    fireEvent.click(screen.getByRole("checkbox", { name: "Foto · M" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "@perfil" }));
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Repetir campanha em loop" }),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Evitar mídias já usadas ou reservadas na mesma conta" }));
    expect(screen.getByText(/Desmarque para reutilizá-las neste fluxo/)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Descansar entre lotes" }),
    );
    fireEvent.change(screen.getByLabelText("Publicações por lote, por conta"), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByText("Legendas sorteadas por pasta"));
    fireEvent.change(
      screen.getByLabelText("Sem pasta", { selector: "textarea" }),
      { target: { value: "Legenda A\n---\nLegenda B" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Criar fluxo e iniciar" }),
    );
    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          repeat: "loop",
          batchSize: 2,
          restMinutes: 20,
          avoidReuse: true,
          folderCaptions: { "": ["Legenda A", "Legenda B"] },
        }),
      ),
    );
  });

  it("move mídia para uma pasta pelo inspetor individual", async () => {
    mocks.moveMedia.mockImplementation(async (ids: string[]) => ids);
    mocks.load.mockResolvedValue({
      media: [media],
      prefs: { user_id: "u", folders: ["Ofertas"], captions: [] },
      flows: [],
      report: { flows: [], usage: [] },
    });

    show();
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    fireEvent.click(screen.getByRole("button", { name: "Visualizar Foto · M" }));
    fireEvent.change(
      await screen.findByLabelText(/Pasta desta mídia/i),
      { target: { value: "Ofertas" } },
    );

    await waitFor(() => {
      expect(mocks.moveMedia).toHaveBeenCalledWith(["m"], "Ofertas");
    });
  });
  it("valida o link do Reel e encaminha o vídeo baixado pela mesma fila de limpeza", async () => {
    const file = new File(["downloaded"], "reel.mp4", { type: "video/mp4" });
    mocks.importReel.mockResolvedValue(file);
    mocks.add.mockImplementation(async (files, _user, _kind, _folder, _progress, callbacks) => {
      callbacks.onItem({ index: 0, name: files[0].name, status: "done", message: "Pronta para publicar" });
      return { ids: ["imported"], errors: [] };
    });
    show(); await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    fireEvent.click(screen.getByRole("button", { name: "Importar Reel por link" }));
    const input = await screen.findByLabelText("Link do Reel");
    fireEvent.change(input, { target: { value: "https://other.example/reel/abcdef/" } });
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Cole um link válido"); expect(mocks.importReel).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "https://www.instagram.com/reel/DY2PcmxiBE2/?igsh=tracking" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(mocks.importReel).toHaveBeenCalledWith("https://www.instagram.com/reel/DY2PcmxiBE2/"));
    await waitFor(() => expect(mocks.add).toHaveBeenCalledWith([file], "u", "posts", "", expect.any(Function), expect.any(Object)));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("mostra ações de pasta só após selecionar mídias e move pela pasta escolhida", async () => {
    mocks.moveMedia.mockImplementation(async (ids: string[]) => ids);
    mocks.load.mockResolvedValue({ media: [media], prefs: { user_id: "u", folders: ["Ofertas"], captions: [] }, flows: [], report: { flows: [], usage: [] } });
    show(); await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    const actions = screen.getByRole("group", { name: "Ações das mídias da pasta aberta" });
    expect(within(actions).getByRole("status")).toHaveTextContent("1 mídia");
    expect(within(actions).queryByRole("button", { name: "Mover para" })).not.toBeInTheDocument();
    fireEvent.click(within(actions).getByRole("checkbox", { name: "Selecionar todas as mídias desta pasta" }));
    expect(screen.getByRole("checkbox", { name: "Foto · M" })).toBeChecked();
    expect(within(actions).getByRole("status")).toHaveTextContent("1 selecionada");
    fireEvent.keyDown(within(actions).getByRole("button", { name: "Mover para" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Ofertas" }));
    await waitFor(() => expect(mocks.moveMedia).toHaveBeenCalledWith(["m"], "Ofertas"));
    await waitFor(() => expect(within(actions).queryByRole("button", { name: "Mover para" })).not.toBeInTheDocument());
    fireEvent.click(within(actions).getByRole("checkbox", { name: "Selecionar todas as mídias desta pasta" }));
    fireEvent.click(within(actions).getByRole("button", { name: "Limpar seleção" }));
    expect(screen.getByRole("checkbox", { name: "Ofertas · M" })).not.toBeChecked();
  });

  it("exclui somente as mídias selecionadas e permite cancelar antes de apagar", async () => {
    let library = [media, { ...media, id: "m2", url: "storage://u/b.jpg" }, { ...media, id: "m3", url: "storage://u/story.jpg", kind: "stories" }];
    mocks.load.mockImplementation(async () => ({ media: library, prefs: { user_id: "u", folders: [], captions: [] }, flows: [], report: { flows: [], usage: [] } }));
    mocks.deleteMedia.mockImplementation(async id => { library = library.filter(item => item.id !== id); });
    show();
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    expect(screen.queryByRole("button", { name: "Excluir selecionadas" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar todas as mídias desta pasta" }));
    fireEvent.click(screen.getByRole("button", { name: "Excluir selecionadas" }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Excluir 2 mídias selecionadas?" })).toBeInTheDocument();
    expect(mocks.deleteMedia).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(mocks.deleteMedia).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Excluir selecionadas" }));
    dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Excluir mídias selecionadas" }));
    await waitFor(() => expect(mocks.deleteMedia).toHaveBeenCalledTimes(2));
    expect(mocks.deleteMedia).toHaveBeenNthCalledWith(1, "m", media.url, "u");
    expect(mocks.deleteMedia).toHaveBeenNthCalledWith(2, "m2", "storage://u/b.jpg", "u");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Excluir selecionadas" })).not.toBeInTheDocument();
    expect(library.map(item => item.id)).toEqual(["m3"]);
  });

  it("continua o lote após uma mídia em uso e mantém a falha selecionada para tentar novamente", async () => {
    let library = [media, { ...media, id: "m2", url: "storage://u/b.jpg" }];
    mocks.load.mockImplementation(async () => ({ media: library, prefs: { user_id: "u", folders: [], captions: [] }, flows: [], report: { flows: [], usage: [] } }));
    mocks.deleteMedia.mockRejectedValueOnce(new Error("Mídia em uso em um fluxo ativo."))
      .mockImplementation(async id => { library = library.filter(item => item.id !== id); });
    show();
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar todas as mídias desta pasta" }));
    fireEvent.click(screen.getByRole("button", { name: "Excluir selecionadas" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Excluir mídias selecionadas" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.deleteMedia).toHaveBeenCalledTimes(2);
    expect(library.map(item => item.id)).toEqual(["m"]);
    expect(screen.getByRole("checkbox", { name: "Foto · M" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Excluir selecionadas" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Excluir mídia" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.deleteMedia).toHaveBeenLastCalledWith("m", media.url, "u");
    expect(library).toEqual([]);
  });

  it("mantém a exclusão individual com confirmação", async () => {
    show();
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    fireEvent.click(screen.getByRole("button", { name: "Excluir Foto · M" }));
    expect(mocks.deleteMedia).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Excluir mídia" }));
    await waitFor(() => expect(mocks.deleteMedia).toHaveBeenCalledWith("m", media.url, "u"));
  });

  it("separa a gestão de campanhas e permite reutilizar, cancelar e apagar fluxos", async () => {
    mocks.cancel.mockResolvedValue({ ok: true });
    mocks.remove.mockResolvedValue(undefined);
    mocks.load.mockResolvedValue({
      media: [media],
      prefs: { user_id: "u", folders: [], captions: [] },
      flows: [
        {
          id: "f1",
          name: "Reels Diários",
          created_at: "2026-01-02",
          state: "active",
          cycle: 2,
          settings: {
            id: "f1",
            name: "Reels Diários",
            accountIds: ["a"],
            mediaIds: ["m"],
            gapMinutes: 120,
            random: false,
            distribution: "split",
            format: "Reel",
            kind: "posts",
            caption: "Legenda reaproveitada",
            variations: [],
            startAt: null,
            coverId: null,
            repeat: "loop",
          },
        },
      ],
      report: {
        flows: [{ id: "f1", published: 4, pending: 2, review: 0 }],
        usage: [],
      },
    });

    show();
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });

    fireEvent.click(screen.getByRole("button", { name: /Campanhas \(1\)/ }));
    expect(screen.getByText("Reels Diários")).toBeInTheDocument();
    expect(screen.getByText("4 publicados")).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("button", { name: "Mais ações de Reels Diários" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Cancelar fluxo" }));
    // Nothing happens until the person confirms, and they can back out.
    const cancellation = await screen.findByRole("alertdialog", { name: "Cancelar o fluxo “Reels Diários”?" });
    expect(mocks.cancel).not.toHaveBeenCalled();
    fireEvent.click(within(cancellation).getByRole("button", { name: "Voltar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(mocks.cancel).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole("button", { name: "Mais ações de Reels Diários" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Cancelar fluxo" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancelar fluxo" }));
    await waitFor(() => {
      expect(mocks.cancel).toHaveBeenCalledWith("f1");
    });

    fireEvent.keyDown(screen.getByRole("button", { name: "Mais ações de Reels Diários" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Apagar fluxo" }));
    expect(mocks.remove).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Apagar fluxo" }));
    await waitFor(() => {
      expect(mocks.remove).toHaveBeenCalledWith("f1");
    });
  });

  it("separa fluxos normais dos fluxos de Reels Teste pelo seletor de campanhas", async () => {
    mocks.load.mockResolvedValue({
      media: [media],
      prefs: { user_id: "u", folders: [], captions: [] },
      flows: [
        {
          id: "normal",
          name: "Campanha normal",
          state: "active",
          settings: {
            accountIds: ["a"],
            mediaIds: ["m"],
            kind: "posts",
            format: "auto",
          },
        },
        {
          id: "trial",
          name: "Campanha teste",
          state: "active",
          settings: {
            accountIds: ["a"],
            mediaIds: ["m"],
            kind: "posts",
            format: "Reel",
            trialReels: true,
            trialGraduation: "MANUAL",
          },
        },
      ],
      report: { flows: [], usage: [] },
    });

    show();
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    fireEvent.click(screen.getByRole("button", { name: /Campanhas \(2\)/ }));

    expect(screen.getByText("Campanha normal")).toBeInTheDocument();
    expect(screen.queryByText("Campanha teste")).not.toBeInTheDocument();

    fireEvent.keyDown(
      screen.getByRole("button", { name: "Selecionar tipo de fluxo" }),
      { key: "Enter" },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Reels Teste (1)" }),
    );

    expect(screen.getByText("Campanha teste")).toBeInTheDocument();
    expect(screen.queryByText("Campanha normal")).not.toBeInTheDocument();
    expect(screen.getByText(/Reels Teste \(manual\)/)).toBeInTheDocument();
  });

  it("permite alternar para Reels Teste mesmo sem fluxos do tipo", async () => {
    mocks.load.mockResolvedValue({
      media: [media],
      prefs: { user_id: "u", folders: [], captions: [] },
      flows: [
        {
          id: "normal",
          name: "Campanha normal",
          state: "active",
          settings: {
            accountIds: ["a"],
            mediaIds: ["m"],
            kind: "posts",
            format: "auto",
          },
        },
      ],
      report: { flows: [], usage: [] },
    });

    show();
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });
    fireEvent.click(screen.getByRole("button", { name: /Campanhas \(1\)/ }));

    fireEvent.keyDown(
      screen.getByRole("button", { name: "Selecionar tipo de fluxo" }),
      { key: "Enter" },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Reels Teste (0)" }),
    );

    expect(
      screen.getByText("Nenhum fluxo de Reels Teste criado ainda."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Criar fluxo de Reels Teste" }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Ver fluxos normais (1)" }),
    );
    expect(screen.getByText("Campanha normal")).toBeInTheDocument();
  });

  it("permite criar um fluxo exclusivo de Reels Teste filtrando apenas vídeos MP4", async () => {
    const videoMedia = {
      id: "vid1",
      url: "storage://u/reel1.mp4",
      kind: "posts",
      folder: "",
      caption: "",
      created_at: "2026-01-02",
    };
    mocks.load.mockResolvedValue({
      media: [media, videoMedia],
      prefs: { user_id: "u", folders: [], captions: [] },
      flows: [],
      report: { flows: [], usage: [] },
      followers: { a: 1500 },
    });

    show();
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });

    // No modo padrão, tanto foto quanto vídeo aparecem
    expect(screen.getByRole("checkbox", { name: "Foto · M" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Reel · VID1" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Foto · M" }));

    // Ao ativar "Apenas Reels Teste", fotos são ocultadas/desmarcadas e somente vídeos MP4 permanecem
    fireEvent.click(screen.getByRole("button", { name: "Apenas Reels Teste" }));
    expect(screen.queryByRole("checkbox", { name: "Foto · M" })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Reel · VID1" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Graduar por desempenho" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Reel · VID1" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /@perfil/ }));

    const submit = screen.getByRole("button", { name: "Criar fluxo de Reels Teste" });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaIds: ["vid1"],
          accountIds: ["a"],
          format: "Reel",
          kind: "posts",
          trialReels: true,
          trialGraduation: "SS_PERFORMANCE",
        }),
      ),
    );
  });
  it("mostra apenas contas com mais de 200 seguidores no modo Reels Teste", async () => {
    const videoMedia = {
      id: "vid1",
      url: "storage://u/reel1.mp4",
      kind: "posts",
      folder: "",
      caption: "",
      created_at: "2026-01-02",
    };
    mocks.load.mockResolvedValue({
      media: [videoMedia],
      prefs: { user_id: "u", folders: [], captions: [] },
      flows: [],
      report: { flows: [], usage: [] },
      followers: { grande: 250, exata: 200, pequena: 42 },
    });
    show([
      { id: "grande", username: "grande" },
      { id: "exata", username: "exata" },
      { id: "pequena", username: "pequena" },
    ]);
    await screen.findByRole("heading", { name: /Biblioteca de mídias/ });

    // No modo padrão todas as contas continuam disponíveis.
    expect(screen.getByRole("checkbox", { name: "@pequena" }))
      .toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "@pequena" }));

    fireEvent.click(screen.getByRole("button", { name: "Apenas Reels Teste" }));

    expect(screen.getByRole("checkbox", { name: /@grande/ }))
      .toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /@exata/ }))
      .not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /@pequena/ }))
      .not.toBeInTheDocument();
    expect(screen.getByText(/apenas contas com mais de 200 seguidores/))
      .toBeInTheDocument();
    // A conta sem seguidores suficientes é removida da seleção.
    expect(screen.getByText("Contas (0/1)")).toBeInTheDocument();
  });

  describe("pastas da biblioteca", () => {
    const library = [
      { ...media, id: "a", folder: "Ofertas" }, { ...media, id: "b", folder: "Ofertas" },
      { ...media, id: "c", folder: "Importada" }, { ...media, id: "s", folder: "Só stories", kind: "stories" },
    ];
    const load = (changes = {}) => mocks.load.mockResolvedValue({
      media: library, prefs: { user_id: "u", folders: ["Ofertas", "Vazia"], captions: [], folder_captions: { Ofertas: ["Só hoje"] } }, flows: [], report: null, ...changes,
    });
    const ready = () => screen.findByRole("navigation", { name: "Pastas da biblioteca" });
    beforeEach(() => {
      localStorage.clear();
      for (const mock of [mocks.moveMedia, mocks.renameFolder, mocks.deleteFolder, mocks.createFolder]) mock.mockReset();
      mocks.moveMedia.mockImplementation(async (ids: string[]) => ids);
    });

    it("mostra a quantidade de cada pasta, inclusive das que vieram com mídias importadas", async () => {
      load(); show(); await ready();
      expect(folderCard(/^Todas/)).toHaveTextContent("3 mídias");
      expect(folderCard(/^Ofertas/)).toHaveTextContent("2 mídias");
      expect(folderCard(/^Importada/)).toHaveTextContent("1 mídia");
      expect(folderCard(/^Vazia/)).toHaveTextContent("0 mídias");
      fireEvent.click(folderCard(/^Só stories/));
      expect(screen.getByText("1 mídia é de outro formato e não aparece aqui")).toBeInTheDocument();
      expect(screen.getByText("Adicionar em Só stories")).toBeInTheDocument();
    });
    it("esconde as pastas que passam de duas linhas, menos a que está aberta", async () => {
      load({ prefs: { user_id: "u", folders: Array.from({ length: 12 }, (_, i) => `P${i}`), captions: [] }, media: [] });
      show(); await ready();
      expect(screen.queryByRole("button", { name: /^P11/ })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Ver todas as 12 pastas" }));
      fireEvent.click(folderCard(/^P11/));
      fireEvent.click(screen.getByRole("button", { name: "Mostrar menos" }));
      expect(folderCard(/^P11/)).toHaveAttribute("aria-pressed", "true");
      expect(screen.queryByRole("button", { name: /^P10/ })).not.toBeInTheDocument();
    });
    it("renomeia sem trocar a pasta aberta e leva junto o destino da extensão", async () => {
      localStorage.setItem("avanca:extensao-destino:u", JSON.stringify({ kind: "posts", folder: "Ofertas" }));
      load(); show(); await ready();
      fireEvent.click(folderCard(/^Importada/));
      await folderAction("Ofertas", "Renomear");
      const input = await screen.findByLabelText("Nome da pasta");
      expect(input).toHaveValue("Ofertas");
      fireEvent.change(input, { target: { value: "importada" } });
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      expect(screen.getByRole("alert")).toHaveTextContent("Já existe uma pasta com esse nome.");
      expect(mocks.renameFolder).not.toHaveBeenCalled();
      mocks.renameFolder.mockResolvedValue({ folders: ["Promoções", "Vazia"], folder_captions: { Promoções: ["Só hoje"] }, moved: 2 });
      load({ media: library.map(m => m.folder === "Ofertas" ? { ...m, folder: "Promoções" } : m), prefs: { user_id: "u", folders: ["Promoções", "Vazia"], captions: [] } });
      fireEvent.change(input, { target: { value: " Promoções " } });
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
      await waitFor(() => expect(folderCard(/^Promoções/)).toHaveTextContent("2 mídias"));
      expect(mocks.renameFolder).toHaveBeenCalledWith("Ofertas", "Promoções");
      expect(folderCard(/^Importada/)).toHaveAttribute("aria-pressed", "true");
      expect(JSON.parse(localStorage.getItem("avanca:extensao-destino:u")!)).toEqual({ kind: "posts", folder: "Promoções" });
    });
    it("explica o que acontece antes de excluir e mantém a janela aberta se falhar", async () => {
      load({ flows: [{ id: "f", name: "Loop da loja", state: "active", settings: { accountIds: [], mediaIds: [], repeat: "loop", folderCaptions: { Ofertas: ["Só hoje"] } } }] });
      mocks.deleteFolder.mockRejectedValueOnce(new Error("sem conexão"))
        .mockResolvedValue({ folders: ["Vazia"], folder_captions: {}, moved: 2 });
      show(); await ready();
      fireEvent.click(folderCard(/^Ofertas/));
      await folderAction("Ofertas", "Excluir pasta");
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent("As 2 mídias dela não são apagadas: elas vão para Sem pasta.");
      expect(dialog).toHaveTextContent("A legenda sorteada desta pasta também sai.");
      expect(dialog).toHaveTextContent('O fluxo "Loop da loja" usa essas legendas.');
      fireEvent.click(within(dialog).getByRole("button", { name: "Excluir pasta" }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("sem conexão"));
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      load({ media: library.map(m => m.folder === "Ofertas" ? { ...m, folder: "" } : m), prefs: { user_id: "u", folders: ["Vazia"], captions: [] } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Excluir pasta" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      expect(folderCard(/^Sem pasta/)).toHaveTextContent("2 mídias");
      expect(folderCard(/^Todas/)).toHaveAttribute("aria-pressed", "true");
      expect(mocks.deleteMedia).not.toHaveBeenCalled();
    });
    it("cria a pasta e já leva a seleção para ela", async () => {
      load(); mocks.createFolder.mockResolvedValue(["Ofertas", "Vazia", "Leva 2"]);
      show(); await ready();
      fireEvent.click(folderCard(/^Ofertas/));
      fireEvent.click(screen.getByLabelText("Selecionar todas as mídias desta pasta"));
      fireEvent.keyDown(screen.getByRole("button", { name: "Mover para" }), { key: "Enter" });
      expect(screen.queryByRole("menuitem", { name: "Ofertas" })).not.toBeInTheDocument();
      fireEvent.click(await screen.findByRole("menuitem", { name: "Nova pasta…" }));
      fireEvent.change(await screen.findByLabelText("Nome da pasta"), { target: { value: "Leva 2" } });
      fireEvent.click(screen.getByRole("button", { name: "Criar pasta" }));
      await waitFor(() => expect(folderCard(/^Leva 2/)).toHaveTextContent("2 mídias"));
      expect(mocks.createFolder).toHaveBeenCalledWith("u", "Leva 2");
      expect(mocks.moveMedia).toHaveBeenCalledWith(["a", "b"], "Leva 2");
    });
    it("arrasta uma mídia solta ou a seleção inteira e avisa o que não foi movido", async () => {
      load(); show(); await ready();
      const drag = (name: RegExp, target: RegExp) => {
        const store = new Map<string, string>();
        const dataTransfer = { setData: (type: string, value: string) => store.set(type, value), getData: (type: string) => store.get(type), get types() { return [...store.keys()]; }, files: [] };
        fireEvent.dragStart(screen.getAllByRole("checkbox", { name })[0].closest("article")!, { dataTransfer });
        fireEvent.drop(folderCard(target).closest("li")!, { dataTransfer });
      };
      drag(/Importada · C/, /^Vazia/);
      await waitFor(() => expect(mocks.moveMedia).toHaveBeenCalledWith(["c"], "Vazia"));
      await waitFor(() => expect(folderCard(/^Vazia/)).toHaveTextContent("1 mídia"));
      mocks.moveMedia.mockResolvedValue(["a"]);
      fireEvent.click(screen.getByRole("checkbox", { name: /Ofertas · A/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /Ofertas · B/ }));
      drag(/Ofertas · B/, /^Vazia/);
      await waitFor(() => expect(mocks.moveMedia).toHaveBeenLastCalledWith(["a", "b"], "Vazia"));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("1 mídia(s) não foram movidas")));
      expect(screen.getByRole("checkbox", { name: /Ofertas · B/ })).toBeChecked();
    });
    it("envia para a pasta o arquivo do computador solto em cima dela, uma vez só", async () => {
      load(); mocks.add.mockReset(); mocks.add.mockResolvedValue({ ids: [], errors: [] });
      show(); await ready();
      const file = new File(["x"], "novo.mp4", { type: "video/mp4" });
      fireEvent.drop(folderCard(/^Vazia/).closest("li")!, { dataTransfer: { types: ["Files"], files: [file] } });
      await waitFor(() => expect(mocks.add).toHaveBeenCalledTimes(1));
      expect(mocks.add.mock.calls[0].slice(0, 4)).toEqual([[file], "u", "posts", "Vazia"]);
    });
  });
});
