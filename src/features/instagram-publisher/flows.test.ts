import { describe, it, expect } from "vitest";
import {
  buildFlow,
  type FlowInput,
} from "../../../supabase/functions/instagram-publisher/flow";
import { flowStartMs, slotInstants } from "../../../supabase/functions/instagram-publisher/schedule";
const user = "00000000-0000-4000-8000-000000000001";
const accounts = [
  "00000000-0000-4000-8000-000000000002",
  "00000000-0000-4000-8000-000000000003",
];
const library = Array.from({ length: 4 }, (_, i) => ({
  id: String(i),
  url: `storage://${user}/${i}.jpg`,
  kind: "posts",
  caption: i === 0 ? "própria" : "",
}));
const input: FlowInput = {
  id: user,
  name: "Teste",
  accountIds: accounts,
  mediaIds: library.map((m) => m.id),
  gapMinutes: 3,
  random: false,
  distribution: "all",
  format: "auto",
  kind: "posts",
  caption: "Padrão",
  variations: ["A", "B"],
  startAt: null,
  coverId: null,
};
describe("Fluxos de publicação", () => {
  it("rejects duplicated library files and invalid destinations before preparing a batch", () => {
    const repeated = [...library, {...library[0], id:"copy"}];
    expect(() => buildFlow({...input,mediaIds:["0","copy"]},repeated,user)).toThrow("invalid_media");
    expect(() => buildFlow({...input,accountIds:[accounts[0],"-".repeat(36)]},library,user)).toThrow("invalid_accounts");
    expect(() => buildFlow({...input,format:"Reel"},library,user)).toThrow("invalid_media_format");
  });
  it("recognizes videos and JPEG covers with signed URLs", () => {
    const items = [
      {...library[0],url:"https://cdn.example/video.mp4?expires=123"},
      {...library[1],url:"https://cdn.example/capa.jpeg?expires=456",kind:"cover"},
    ];
    const [job] = buildFlow({...input,mediaIds:["0"],coverId:"1"},items,user);
    expect(job).toMatchObject({format:"Reel",cover_url:items[1].url});
  });
  it("ignores whitespace captions and empty variations when choosing a fallback", () => {
    const media = library.map((item) => ({ ...item, caption: "  \n " }));
    const jobs = buildFlow({ ...input, variations: [" ", "Variação", ""], caption: "Padrão" }, media, user, 0);
    expect(jobs.every((job) => job.caption === "Variação")).toBe(true);
    const fallback = buildFlow({ ...input, variations: [" "], caption: "Padrão" }, media, user, 0);
    expect(fallback.every((job) => job.caption === "Padrão")).toBe(true);
  });
  it("draws a fresh 1–15 minute delay by default for every GAP post and every account", () => {
    let draw = 0;
    const samples = [0, 0.5, 0.999999, 0.25];
    const jobs = buildFlow({ ...input, gapMinutes: 120 }, library, user, 0, () => samples[draw++ % samples.length]);
    expect(jobs).toHaveLength(8);
    for (const account of accounts) {
      const own = jobs.filter((job) => job.account_id === account);
      expect(own.map((job) => Date.parse(job.scheduled_at!) - Date.parse(job.flow_base_at!))).toEqual([60000, 480000, 900000, 270000]);
      expect(Date.parse(own[1].flow_base_at!) - Date.parse(own[0].flow_base_at!)).toBe(120 * 60000);
    }
    expect(draw).toBe(8);
  });
  it("uses a fresh 1–15 minute draw in subsequent cycles without changing nominal GAP/rest anchors", () => {
    const jobs = buildFlow({ ...input, batchSize: 2, restMinutes: 20 }, library, user, 0, () => 0.5, { starts: { [accounts[0]]: 900000 } });
    expect(Date.parse(jobs[0].flow_base_at!)).toBe(900000);
    expect(Date.parse(jobs[0].scheduled_at!)).toBe(900000 + 480000);
    expect(Date.parse(jobs[2].flow_base_at!) - Date.parse(jobs[1].flow_base_at!)).toBe(23 * 60000);
  });
  it("draws independent 1–15 minute delays per post and per account in fixed-time (slots) mode too", () => {
    const draws = [7 / 14, 2 / 14, 13 / 14, 0, 11 / 14, 4 / 14, 0.999999, 5 / 14];
    let index = 0;
    const config: FlowInput = {
      ...input,
      mediaIds: ["0", "1"],
      schedule: "slots",
      slots: ["09:11", "18:00"],
      timeZone: "UTC",
      startAt: "2026-11-29T08:00:00.000Z",
    };
    const jobs = buildFlow(
      config,
      library.slice(0, 2),
      user,
      Date.parse("2026-11-29T07:00:00.000Z"),
      () => draws[index++],
    );
    expect(jobs).toHaveLength(4);
    // Account 1, slot 09:11 -> +8m (09:19), slot 18:00 -> +3m (18:03)
    const acc0 = jobs.filter((job) => job.account_id === accounts[0]);
    expect(acc0[0].flow_base_at).toBe("2026-11-29T09:11:00.000Z");
    expect(acc0[0].scheduled_at).toBe("2026-11-29T09:19:00.000Z");
    expect(acc0[1].flow_base_at).toBe("2026-11-29T18:00:00.000Z");
    expect(acc0[1].scheduled_at).toBe("2026-11-29T18:03:00.000Z");
    // Account 2 gets different independent draws on the exact same 09:11 and 18:00 slots
    const acc1 = jobs.filter((job) => job.account_id === accounts[1]);
    expect(acc1[0].flow_base_at).toBe("2026-11-29T09:11:00.000Z");
    expect(acc1[0].scheduled_at).toBe("2026-11-29T09:25:00.000Z");
    expect(acc1[1].flow_base_at).toBe("2026-11-29T18:00:00.000Z");
    expect(acc1[1].scheduled_at).toBe("2026-11-29T18:01:00.000Z");

    // Explicit opt-out remains supported for deterministic raw-slot checks
    const unjittered = buildFlow(
      { ...config, gapPostDelay: false },
      library.slice(0, 2),
      user,
      Date.parse("2026-11-29T07:00:00.000Z"),
    );
    expect(unjittered[0].flow_base_at).toBeUndefined();
    expect(unjittered[0].scheduled_at).toBe("2026-11-29T09:11:00.000Z");
  });
  it("ignora a conta indisponível e a mídia com falha apenas na conta afetada, mesmo com reutilização permitida", () => {
    const jobs = buildFlow(input, library, user, 0, Math.random, { excluded: [{ account_id: accounts[0], url: library[0].url }] });
    expect(jobs.filter(j => j.account_id === accounts[0])).toHaveLength(3);
    expect(jobs.filter(j => j.account_id === accounts[1])).toHaveLength(4);
    const healthy = buildFlow(input, library, user, 0, Math.random, { disabledAccounts: [accounts[0]] });
    expect(healthy).toHaveLength(4);
    expect(healthy.every(j => j.account_id === accounts[1])).toBe(true);
    expect(input.accountIds).toEqual(accounts);
    expect(library).toHaveLength(4);
  });
  it("preserva a distribuição split das outras contas quando uma conta é ignorada", () => {
    const jobs = buildFlow({ ...input, repeat: "loop", distribution: "split" }, library, user, 0, Math.random, { disabledAccounts: [accounts[0]] });
    expect(jobs.map(j => j.media_urls[0])).toEqual([library[1].url, library[3].url]);
  });
  it("distribui todas as mídias para cada conta sem alterar a biblioteca", () => {
    const jobs = buildFlow(input, library, user, 0);
    expect(jobs).toHaveLength(8);
    for (const id of accounts) {
      const own = jobs.filter((j) => j.account_id === id);
      expect(own.map((j) => j.media_urls[0])).toEqual(
        library.map((m) => m.url),
      );
      expect(
        Date.parse(own[1].flow_base_at!) - Date.parse(own[0].flow_base_at!),
      ).toBe(180000);
      for (const job of own) {
        const delay = Date.parse(job.scheduled_at!) - Date.parse(job.flow_base_at!);
        expect(delay).toBeGreaterThanOrEqual(60_000);
        expect(delay).toBeLessThanOrEqual(900_000);
      }
    }
    expect(jobs[0].caption).toBe("própria");
    expect(jobs[1].caption).toBe("B");
    expect(library[0].id).toBe("0");
  });
  it("divide sem repetir ou perder mídias e mantém o GAP por conta", () => {
    const jobs = buildFlow(
      { ...input, distribution: "split", random: true },
      library,
      user,
      0,
      () => 0,
    );
    expect(jobs).toHaveLength(4);
    expect(new Set(jobs.map((j) => j.media_urls[0])).size).toBe(4);
    expect(jobs.filter((j) => j.account_id === accounts[0])).toHaveLength(2);
  });
  it("randomiza independentemente sem modificar a ordem original", () => {
    const jobs = buildFlow(
      { ...input, random: true },
      library,
      user,
      0,
      () => 0,
    );
    expect(jobs.slice(0, 4).map((j) => j.media_urls[0])).not.toEqual(
      library.map((m) => m.url),
    );
    expect(library.map((m) => m.id)).toEqual(["0", "1", "2", "3"]);
  });
  it("escolhe formatos, capa só em reels e stories sem legenda", () => {
    const media = [
      ...library,
      { id: "v", url: `storage://${user}/v.mp4`, kind: "posts", caption: "" },
      { id: "c", url: `storage://${user}/c.jpg`, kind: "cover", caption: "" },
    ];
    const jobs = buildFlow(
      { ...input, mediaIds: ["0", "v"], coverId: "c" },
      media,
      user,
      0,
    );
    expect(jobs[0].format).toBe("Feed");
    expect(jobs[0].cover_url).toBeNull();
    expect(jobs[1].format).toBe("Reel");
    expect(jobs[1].cover_url).toBe(media[5].url);
    const stories = buildFlow(
      { ...input, kind: "stories" },
      library.map((m) => ({ ...m, kind: "stories" })),
      user,
      0,
    );
    expect(stories.every((j) => j.format === "Story" && j.caption === "")).toBe(
      true,
    );
  });
  it("rejeita mídia alheia, tipo incompatível, horário passado, duplicatas e GAP curto", () => {
    for (const changes of [
      { mediaIds: ["other"] },
      { gapMinutes: 2 },
      { mediaIds: ["0", "0"] },
      { accountIds: [accounts[0], accounts[0]] },
      { startAt: "1970-01-01" },
      { format: "Reel" },
      { kind: "stories" },
    ])
      expect(() =>
        buildFlow({ ...input, ...changes } as FlowInput, library, user, 0),
      ).toThrow();
    expect(() =>
      buildFlow(
        input,
        library.map((m) => ({ ...m, url: "storage://other/a.jpg" })),
        user,
        0,
      ),
    ).toThrow("invalid_media_owner");
  });
  it("força formato Reel em todos os vídeos de um fluxo de Reels Teste e rejeita fotos", () => {
    const videos = [
      { id: "v1", url: `storage://${user}/v1.mp4`, kind: "posts", caption: "" },
      { id: "v2", url: `storage://${user}/v2.mp4`, kind: "posts", caption: "" },
    ];
    const jobs = buildFlow(
      {
        ...input,
        mediaIds: ["v1", "v2"],
        format: "auto",
        trialReels: true,
        trialGraduation: "MANUAL",
      },
      videos,
      user,
      0,
    );
    expect(jobs).toHaveLength(4);
    expect(jobs.every((job) => job.format === "Reel")).toBe(true);
    // Even an explicit non-Reel format cannot escape the trial.
    expect(
      buildFlow(
        {
          ...input,
          mediaIds: ["v1"],
          format: "Feed",
          trialReels: true,
          trialGraduation: "MANUAL",
        },
        videos,
        user,
        0,
      ).every((job) => job.format === "Reel"),
    ).toBe(true);
    expect(() =>
      buildFlow(
        { ...input, trialReels: true, trialGraduation: "MANUAL" },
        library,
        user,
        0,
      ),
    ).toThrow("invalid_media_format");
    expect(() =>
      buildFlow(
        {
          ...input,
          mediaIds: ["v1"],
          kind: "stories",
          trialReels: true,
        },
        videos.map((v) => ({ ...v, kind: "stories" })),
        user,
        0,
      ),
    ).toThrow("invalid_flow");
  });
});

describe("Campanhas recorrentes", () => {
  it("adiciona descanso extra depois de cada lote sem duplicar o GAP", () => {
    const jobs = buildFlow(
      { ...input, batchSize: 2, restMinutes: 20 },
      library,
      user,
      0,
    );
    const own = jobs.filter((j) => j.account_id === accounts[0]);
    expect(
      Date.parse(own[1].flow_base_at!) - Date.parse(own[0].flow_base_at!),
    ).toBe(3 * 60000);
    expect(
      Date.parse(own[2].flow_base_at!) - Date.parse(own[1].flow_base_at!),
    ).toBe(23 * 60000);
  });
  it("carrega o lote incompleto entre ciclos", () => {
    const jobs = buildFlow(
      { ...input, repeat: "loop", batchSize: 2, restMinutes: 20 },
      library,
      user,
      0,
      () => 0,
      { offsets: { [accounts[0]]: 3 } },
    );
    const own = jobs.filter((j) => j.account_id === accounts[0]);
    expect(
      Date.parse(own[1].flow_base_at!) - Date.parse(own[0].flow_base_at!),
    ).toBe(23 * 60000);
    expect(
      Date.parse(own[2].flow_base_at!) - Date.parse(own[1].flow_base_at!),
    ).toBe(3 * 60000);
  });
  it("continua a sequência de variações no ciclo seguinte", () => {
    const captions = (offset: number) => buildFlow(
      { ...input, repeat: "loop" }, library.map((m) => ({ ...m, caption: "" })), user, 0, () => 0,
      { offsets: { [accounts[0]]: offset } },
    ).filter((j) => j.account_id === accounts[0]).map((j) => j.caption);
    const first = captions(0);
    expect(captions(1)[0]).toBe(first[1]);
    expect(captions(1)[0]).not.toBe(first[0]);
  });
  it("sorteia legendas da pasta sem substituir a legenda individual", () => {
    const jobs = buildFlow(
      { ...input, folderCaptions: { cortes: ["Primeira", "Segunda"] } },
      library.map((m) => ({ ...m, folder: "cortes" })),
      user,
      0,
      () => 0.99,
    );
    expect(jobs[0].caption).toBe("própria");
    expect(jobs[1].caption).toBe("Segunda");
  });
  it("permite reutilizar todas as mídias quando o bloqueio está desativado", () => {
    const jobs = buildFlow({ ...input, avoidReuse: false }, library, user, 0, () => 0, {
      used: accounts.flatMap(account_id => library.map(m => ({ account_id, url: m.url }))),
    });
    expect(jobs).toHaveLength(accounts.length * library.length);
    for (const account of accounts) {
      expect(jobs.filter(job => job.account_id === account)).toHaveLength(library.length);
    }
  });
  it("filtra usadas por conta sem excluir a mídia das outras contas", () => {
    const jobs = buildFlow(
      { ...input, avoidReuse: true },
      library,
      user,
      0,
      () => 0,
      { used: [{ account_id: accounts[0], url: library[0].url }] },
    );
    expect(jobs.filter((j) => j.account_id === accounts[0])).toHaveLength(3);
    expect(jobs.filter((j) => j.account_id === accounts[1])).toHaveLength(4);
    expect(() =>
      buildFlow({ ...input, avoidReuse: true }, library, user, 0, () => 0, {
        used: accounts.flatMap((account_id) =>
          library.map((m) => ({ account_id, url: m.url })),
        ),
      }),
    ).toThrow("no_unused_media");
  });
  it("reshuffles the order of every split account across loop cycles without changing membership", () => {
    const first = buildFlow({ ...input, distribution: "split", repeat: "loop", random: true }, library, user, 0, () => 0);
    const next = buildFlow({ ...input, distribution: "split", repeat: "loop", random: true }, library, user, 0, () => .99);
    for (const account of accounts) {
      const a = first.filter(job => job.account_id === account).map(job => job.media_urls[0]);
      const b = next.filter(job => job.account_id === account).map(job => job.media_urls[0]);
      expect(a).not.toEqual(b);
      expect([...a].sort()).toEqual([...b].sort());
      expect(new Set(a).size).toBe(a.length);
    }
  });
  it("mantém a distribuição das contas ao repetir um loop randomizado", () => {
    const first = buildFlow(
      { ...input, distribution: "split", repeat: "loop", random: true },
      library,
      user,
      0,
      () => 0,
    );
    const next = buildFlow(
      { ...input, distribution: "split", repeat: "loop", random: true },
      library,
      user,
      0,
      () => 0.99,
    );
    for (const account of accounts)
      expect(
        first
          .filter((j) => j.account_id === account)
          .map((j) => j.media_urls[0])
          .sort(),
      ).toEqual(
        next
          .filter((j) => j.account_id === account)
          .map((j) => j.media_urls[0])
          .sort(),
      );
  });
  it("rejeita lotes inválidos e legendas malformadas", () => {
    for (const changes of [
      { batchSize: 0 },
      { batchSize: 1.5 },
      { restMinutes: -1 },
      { restMinutes: Infinity },
      { repeat: "forever" },
      { folderCaptions: { folder: "invalid" } },
    ])
      expect(() =>
        buildFlow({ ...input, ...changes } as FlowInput, library, user, 0),
      ).toThrow();
  });
});

describe("Horários fixos", () => {
  const savedSlots = ["09:00", "12:24", "16:19", "18:22", "20:47", "22:31"];

  it("respeita os horários salvos em São Paulo e aplica atraso aleatório de 1 a 15 minutos em cada conta", () => {
    const now = Date.parse("2026-11-09T14:15:47.420Z");
    const jobs = buildFlow(
      {
        ...input,
        schedule: "slots",
        slots: savedSlots,
        timeZone: "America/Sao_Paulo",
        repeat: "loop",
      },
      library,
      user,
      now,
    );
    for (const account of accounts) {
      const own = jobs.filter((job) => job.account_id === account);
      expect(own.map((job) => job.flow_base_at)).toEqual([
        "2026-11-09T15:24:00.000Z",
        "2026-11-09T19:19:00.000Z",
        "2026-11-09T21:22:00.000Z",
        "2026-11-09T23:47:00.000Z",
      ]);
      for (const job of own) {
        const delay = Date.parse(job.scheduled_at!) - Date.parse(job.flow_base_at!);
        expect(delay).toBeGreaterThanOrEqual(60_000);
        expect(delay).toBeLessThanOrEqual(900_000);
      }
    }
  });

  it("um ciclo atrasado começa no próximo horário futuro sem recuperar horários passados em sequência", () => {
    const now = Date.parse("2026-11-10T02:50:00.000Z");
    const jobs = buildFlow(
      {
        ...input,
        accountIds: [accounts[0]],
        schedule: "slots",
        slots: savedSlots,
        timeZone: "America/Sao_Paulo",
        repeat: "loop",
      },
      library,
      user,
      now,
      () => 0,
      { offsets: { [accounts[0]]: 4 }, starts: { [accounts[0]]: now + 60000 } },
    );
    expect(jobs.map((job) => job.flow_base_at)).toEqual([
      "2026-11-10T12:00:00.000Z",
      "2026-11-10T15:24:00.000Z",
      "2026-11-10T19:19:00.000Z",
      "2026-11-10T21:22:00.000Z",
    ]);
    expect(jobs.map((job) => job.scheduled_at)).toEqual([
      "2026-11-10T12:01:00.000Z",
      "2026-11-10T15:25:00.000Z",
      "2026-11-10T19:20:00.000Z",
      "2026-11-10T21:23:00.000Z",
    ]);
  });

  const zoned = (iso: string, timeZone: string) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(new Date(iso));
    const get = (type: string) => parts.find((part) => part.type === type)?.value;
    return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
  };

  it("ignora o GAP e usa o relógio do fuso gravado com atraso independente por conta", () => {
    let draw = 0;
    const jobs = buildFlow(
      {
        ...input,
        schedule: "slots",
        slots: ["18:00", "09:00"],
        timeZone: "UTC",
        startAt: "2026-04-02T09:00:30.000Z",
      },
      library,
      user,
      Date.parse("2026-04-02T08:00:00.000Z"),
      () => (draw++ % 2 === 0 ? 0 : 0.5),
    );
    expect(
      jobs
        .filter((job) => job.account_id === accounts[0])
        .map((job) => job.flow_base_at),
    ).toEqual([
      "2026-04-02T18:00:00.000Z",
      "2026-04-03T09:00:00.000Z",
      "2026-04-03T18:00:00.000Z",
      "2026-04-04T09:00:00.000Z",
    ]);
    expect(
      Date.parse(jobs.find((job) => job.account_id === accounts[0])!.scheduled_at!) -
        Date.parse("2026-04-02T18:00:00.000Z"),
    ).toBe(60_000);
  });

  it("trata schedule ausente como GAP, mesmo com slots no objeto", () => {
    const plain = buildFlow(input, library, user, 0, () => 0.25);
    const labeled = buildFlow(
      { ...input, schedule: "gap", slots: ["09:00"], timeZone: "UTC" },
      library,
      user,
      0,
      () => 0.25,
    );
    expect(labeled.map((job) => job.scheduled_at)).toEqual(
      plain.map((job) => job.scheduled_at),
    );
  });

  it("divide os horários por conta e aplica o descanso até o próximo relógio válido", () => {
    const split = buildFlow(
      {
        ...input,
        distribution: "split",
        schedule: "slots",
        slots: ["09:00", "18:00"],
        timeZone: "UTC",
        startAt: "2026-04-02T08:00:00.000Z",
      },
      library,
      user,
      Date.parse("2026-04-02T07:00:00.000Z"),
    );
    expect(split.filter((job) => job.account_id === accounts[0])).toHaveLength(2);

    const rested = buildFlow(
      {
        ...input,
        accountIds: [accounts[0]],
        schedule: "slots",
        slots: ["10:00", "11:00", "12:00", "13:00"],
        timeZone: "UTC",
        batchSize: 2,
        restMinutes: 20,
        startAt: "2026-04-02T09:30:00.000Z",
      },
      library,
      user,
      Date.parse("2026-04-02T09:00:00.000Z"),
    );
    expect(rested.map((job) => job.flow_base_at)).toEqual([
      "2026-04-02T10:00:00.000Z",
      "2026-04-02T11:00:00.000Z",
      "2026-04-02T12:00:00.000Z",
      "2026-04-02T13:00:00.000Z",
    ]);
  });

  it("rejeita horário duplicado, intervalo curto, fuso inválido e modo desconhecido", () => {
    for (const changes of [
      { schedule: "slots", slots: ["09:00", "09:02"], timeZone: "UTC" },
      { schedule: "slots", slots: ["23:59", "00:01"], timeZone: "UTC" },
      { schedule: "slots", slots: ["09:00", "09:00"], timeZone: "UTC" },
      { schedule: "slots", slots: ["09:00"], timeZone: "Mars/Base" },
      { schedule: "cron" },
    ]) {
      expect(() =>
        buildFlow(
          { ...input, ...changes } as FlowInput,
          library,
          user,
          Date.parse("2026-04-02T08:00:00.000Z"),
        ),
      ).toThrow();
    }
  });

  it("pula o buraco do horário de verão e usa a segunda ocorrência da hora repetida", () => {
    const skipped = buildFlow(
      {
        ...input,
        accountIds: [accounts[0]],
        mediaIds: ["0"],
        schedule: "slots",
        slots: ["02:30"],
        timeZone: "America/New_York",
        startAt: "2026-03-08T06:15:00.000Z",
      },
      library,
      user,
      Date.parse("2026-03-08T06:00:00.000Z"),
      () => 0,
    );
    expect(zoned(skipped[0].flow_base_at!, "America/New_York")).toBe(
      "2026-03-09 02:30",
    );

    const repeated = buildFlow(
      {
        ...input,
        accountIds: [accounts[0]],
        mediaIds: ["0"],
        schedule: "slots",
        slots: ["01:30"],
        timeZone: "America/New_York",
        startAt: "2026-11-01T06:00:00.000Z",
      },
      library,
      user,
      Date.parse("2026-11-01T05:00:00.000Z"),
      () => 0,
    );
    expect(repeated[0].flow_base_at).toBe("2026-11-01T06:30:00.000Z");
    expect(repeated[0].scheduled_at).toBe("2026-11-01T06:31:00.000Z");
    expect(
      slotInstants(
        1,
        Date.parse("2026-11-01T06:00:00.000Z"),
        [90],
        "America/New_York",
      ),
    ).toEqual([Date.parse("2026-11-01T06:30:00.000Z")]);
  });

  it("não usa um horário que cai dentro do descanso", () => {
    const jobs = buildFlow(
      {
        ...input,
        accountIds: [accounts[0]],
        mediaIds: ["0", "1", "2", "3"],
        schedule: "slots",
        slots: ["10:00", "10:15", "10:30", "10:45", "11:00"],
        timeZone: "UTC",
        batchSize: 2,
        restMinutes: 20,
        startAt: "2026-04-02T09:00:00.000Z",
      },
      library,
      user,
      Date.parse("2026-04-02T08:00:00.000Z"),
    );
    expect(jobs.map((job) => job.flow_base_at?.slice(11, 16))).toEqual([
      "10:00",
      "10:15",
      "10:45",
      "11:00",
    ]);
  });
});

describe("agenda de publicação por conta", () => {
  it("uses the chosen timezone for the start and rejects skipped local hours", () => {
    expect(flowStartMs("2026-12-15T10:00", "America/Fortaleza")).toBe(Date.parse("2026-12-15T13:00Z"));
    expect(flowStartMs("2026-03-08T02:30", "America/New_York")).toBeNaN();
  });
  it("keeps the next minute and prevents overlapping draws from reversing two videos", () => {
    const draws = [0.999999, 0];
    const jobs = buildFlow({
      ...input, accountIds: [accounts[0]], mediaIds: ["0","1"],
      schedule: "slots", slots: ["09:00","09:03"], timeZone: "America/Fortaleza",
    }, library, user, Date.parse("2026-12-15T11:59:45Z"), () => draws.shift()!);
    expect(jobs.map(j=>j.flow_base_at)).toEqual(["2026-12-15T12:00:00.000Z","2026-12-15T12:03:00.000Z"]);
    expect(jobs.map(j=>j.scheduled_at)).toEqual(["2026-12-15T12:15:00.000Z","2026-12-15T12:18:00.000Z"]);
  });
});
describe("horários disponíveis em escala", () => {
  it("preserva a ordem cronológica quando há vários horários durante o recuo do relógio", () => {
    const times = slotInstants(3, Date.parse("2026-11-01T05:20Z"), [75, 105], "America/New_York");
    expect(times).toEqual(["05:45", "06:15", "06:45"].map(t => Date.parse(`2026-11-01T${t}Z`)));
  });

  it.each([
    ["Europe/Berlin", "2026-10-25T02:15", "2026-10-25T00:15Z", 60],
    ["Australia/Lord_Howe", "2026-04-05T01:35", "2026-04-04T14:35Z", 30],
  ] as const)("reconhece as duas ocorrências da hora repetida em %s", (zone, local, first, change) => {
    const [hour, minute] = local.slice(11).split(":").map(Number);
    const start = Date.parse(first);
    expect(flowStartMs(local, zone)).toBe(start);
    expect(slotInstants(2, start - 1, [hour * 60 + minute], zone))
      .toEqual([start, start + change * 60_000]);
  });

  it("rejeita datas inexistentes e horários de início sem fuso na API", () => {
    expect(flowStartMs("2026-02-31T12:15", "America/Fortaleza")).toBeNaN();
    expect(flowStartMs("2026-11-31T12:15")).toBeNaN();
    for (const startAt of ["2026-02-31T12:15:00Z", "2026-02-15T12:15", ""]) {
      expect(() => buildFlow({ ...input, startAt }, library, user, 0)).toThrow("invalid_schedule");
    }
    const startAt = "2028-02-29T12:15:00-03:00";
    expect(buildFlow({ ...input, startAt }, library, user, 0)[0].flow_base_at)
      .toBe("2028-02-29T15:15:00.000Z");
  });

  it("rejeita fuso numérico cujo sinal seria invertido pelo PostgreSQL", () => {
    expect(() => buildFlow(
      { ...input, schedule: "slots", slots: ["09:00"], timeZone: "-03:00" }, library, user, 0,
    )).toThrow("invalid_timezone");
  });

  it("preserva o descanso entre os alvos de envio quando o primeiro sorteio é maior", () => {
    const draws = [0.999999, 0, 0];
    const jobs = buildFlow({
      ...input,
      accountIds: [accounts[0]],
      mediaIds: ["0", "1", "2"],
      schedule: "slots",
      slots: ["10:00", "10:23", "10:46"],
      timeZone: "UTC",
      batchSize: 1,
      restMinutes: 20,
    }, library, user, Date.parse("2026-12-15T09:00Z"), () => draws.shift()!);
    expect(jobs.map(j => j.scheduled_at.slice(11, 16))).toEqual(["10:15", "10:38", "11:01"]);
  });

  it("preserva a divisão das mídias quando apenas uma conta muda de ciclo", () => {
    const accountIds = [...accounts, crypto.randomUUID()];
    const config: FlowInput = { ...input, accountIds, distribution: "split", repeat: "loop", random: true };
    const first = buildFlow(config, library, user, 0, () => 0);
    const next = buildFlow(config, library, user, 0, () => 0.99, { disabledAccounts: accountIds.slice(1) });
    expect(next).toHaveLength(2);
    expect(next.map(j => j.media_urls[0]).sort())
      .toEqual(first.filter(j => j.account_id === accountIds[0]).map(j => j.media_urls[0]).sort());
  });

  it("mantém inícios e sorteios independentes entre contas em 20 mil agendamentos", () => {
    const ids = Array.from({ length: 200 }, () => crypto.randomUUID());
    const media = Array.from({ length: 100 }, (_, i) => ({
      ...library[0], id: String(i), url: `storage://${user}/${i}.mp4`,
    }));
    const now = Date.parse("2026-12-15T12:05Z");
    let draws = 0;
    const jobs = buildFlow({
      ...input,
      accountIds: ids,
      mediaIds: media.map(m => m.id),
      schedule: "slots",
      slots: Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0") + ":00"),
      timeZone: "America/Fortaleza",
    }, media, user, now, () => draws++ % 2 ? 0 : 0.999999, { starts: { [ids[0]]: now + 3_600_000 } });
    expect(jobs).toHaveLength(20_000);
    expect(draws).toBe(20_000);
    expect(jobs[0].flow_base_at).toBe("2026-12-15T14:00:00.000Z");
    expect(jobs[100].flow_base_at).toBe("2026-12-15T13:00:00.000Z");
    expect(jobs.every((j, i) =>
      Date.parse(j.scheduled_at) - Date.parse(j.flow_base_at!) === (i % 2 ? 60_000 : 900_000)
    )).toBe(true);
    expect(new Set(jobs.map(j => j.id)).size).toBe(20_000);
  }, 20_000);
});
