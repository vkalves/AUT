// Entrega os links ao site da Avança, que baixa, limpa os metadados e salva na biblioteca do Modo Fluxo.
// A extensão não vê senha nem sessão: o site faz tudo com o login que já está aberto.
// Uma única aba fixa cuida da fila, sem recarregar o site a cada vídeo.
const SITES = ["https://xn--avana-1ra.online", "https://www.xn--avana-1ra.online"];
const PAGE = "/avanca/baixar-midias#extensao";
// Perfil, busca e afins mostram uma grade: ali o clique abre a marcação de vários.
const GRID_PAGE = /^https:\/\/(www\.)?(tiktok\.com\/(@[\w.-]+\/?([?#]|$)|@[\w.-]+\/(collection|playlist)\/|search|explore|tag\/|music\/)|instagram\.com\/(explore\/|(?!(p|reel|reels|stories|direct|accounts)\/)[\w.]+\/?((reels|tagged)\/?)?([?#]|$)))/;
// Só num perfil dá para saber o normal dele e, com isso, o que está em alta.
const PROFILE_PAGE = /^https:\/\/(www\.)?(tiktok\.com\/@[\w.-]+|instagram\.com\/(?!(p|reel|reels|stories|direct|accounts|explore)([/?#]|$))[\w.]+(\/reels)?)\/?([?#]|$)/;
// Como reconhecer as miniaturas em cada site. Vai por argumento para o que roda dentro da página.
const GRIDS = {
  tiktok: { selector: 'a[href*="/video/"]', id: "/video/(\\d{15,22})", empty: "Clique nos vídeos para marcar" },
  instagram: { selector: 'a[href*="/p/"], a[href*="/reel/"]', id: "/(?:p|reel)/([\\w-]{5,30})/?(?:[?#]|$)", empty: "Clique nas publicações para marcar" },
};
const IDLE_MS = 180000; // a aba de envio fica pronta por este tempo depois do último envio
const siteOf = (url) => /^https:\/\/(?:www\.)?(tiktok|instagram)\.com\//.exec(url ?? "")?.[1];

// Endereço limpo de um vídeo do TikTok ou de um Reel (ou publicação) do Instagram; null para o resto.
function postLink(raw) {
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== "https:") return null;
  if (url.hostname === "vm.tiktok.com" || url.hostname === "vt.tiktok.com") {
    return /^\/[\w-]{4,64}\/?$/.test(url.pathname) ? url.origin + url.pathname : null;
  }
  if (["www.instagram.com", "instagram.com", "m.instagram.com"].includes(url.hostname)) {
    const post = url.pathname.match(/^\/(?:(?!share\/|stories\/)[\w.]{1,30}\/)?(p|reel|reels|tv)\/([\w-]{5,30})\/?$/);
    return post ? "https://www.instagram.com/" + (post[1] === "reels" ? "reel" : post[1]) + "/" + post[2] + "/" : null;
  }
  if (!["www.tiktok.com", "tiktok.com", "m.tiktok.com"].includes(url.hostname)) return null;
  if (/^\/t\/[\w-]{4,64}\/?$/.test(url.pathname)) return url.origin + url.pathname;
  return /^\/(@[\w.-]{1,64}|share)\/video\/\d{15,22}\/?$/.test(url.pathname)
    ? "https://www.tiktok.com" + url.pathname : null;
}

// Roda dentro da página do TikTok. No feed o endereço não muda, então procura o vídeo que está na tela.
function findVisibleVideo() {
  const area = (element) => {
    const box = element.getBoundingClientRect();
    return Math.max(0, Math.min(box.right, innerWidth) - Math.max(box.left, 0))
      * Math.max(0, Math.min(box.bottom, innerHeight) - Math.max(box.top, 0));
  };
  const score = (video) => area(video) * (video.paused ? 0.5 : 1);
  const video = [...document.querySelectorAll("video")].filter((item) => area(item) > 0)
    .sort((a, b) => score(b) - score(a))[0];
  if (!video) return null;
  // Sobe a partir do vídeo até achar o identificador e o autor, sem entrar no cartão do vídeo vizinho.
  let id, author;
  for (let node = video.parentElement; node && node !== document.documentElement && !(id && author); node = node.parentElement) {
    if (node.querySelectorAll("video").length > 1) break;
    const ids = new Set();
    for (const element of [node, ...node.querySelectorAll('[id^="xgwrapper-"], a[href*="/video/"]')]) {
      const found = element.id.match(/^xgwrapper-\d+-(\d{15,22})$/)
        || (element.getAttribute("href") || "").match(/\/video\/(\d{15,22})/);
      if (found) ids.add(found[1]);
    }
    if (ids.size > 1) break;
    id ||= [...ids][0];
    author ||= [...node.querySelectorAll('a[href^="/@"]')]
      .map((link) => link.getAttribute("href").match(/^\/(@[\w.-]{1,64})/)?.[1]).find(Boolean);
  }
  return id ? "https://www.tiktok.com/" + (author || "share") + "/video/" + id : null;
}

// Roda dentro do Instagram. No início o endereço não muda: procura a publicação que está na tela.
function findVisiblePost() {
  const area = (element) => {
    const box = element.getBoundingClientRect();
    return Math.max(0, Math.min(box.right, innerWidth) - Math.max(box.left, 0))
      * Math.max(0, Math.min(box.bottom, innerHeight) - Math.max(box.top, 0));
  };
  const post = [...document.querySelectorAll("article")].filter((item) => area(item) > 0)
    .sort((a, b) => area(b) - area(a))[0];
  const links = [...(post?.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]') ?? [])];
  // O link com a data é o da própria publicação.
  const found = (links.find((link) => link.querySelector("time")) ?? links[0])?.href.match(/\/(p|reel)\/([\w-]{5,40})/);
  return found ? "https://www.instagram.com/" + found[1] + "/" + found[2] + "/" : null;
}

// Aviso no canto da página de onde o envio saiu.
function showNotice(text, tone) {
  let box = document.getElementById("avanca-aviso");
  if (!box) {
    box = document.createElement("div");
    box.id = "avanca-aviso";
    box.setAttribute("role", "status");
    box.style.cssText = "position:fixed;z-index:2147483647;right:20px;bottom:20px;max-width:320px;padding:12px 16px;border:1px solid;border-radius:12px;background:#111214;color:#f5f5f6;font:500 14px/1.45 system-ui,sans-serif;box-shadow:0 12px 32px #0009";
    document.documentElement.append(box);
  }
  box.textContent = text;
  box.style.borderColor = tone === "ok" ? "#34d399" : tone === "error" ? "#f87171" : "#ffffff40";
  clearTimeout(box.hideTimer);
  box.hideTimer = setTimeout(() => box.remove(), tone === "busy" ? 180000 : 7000);
}

function notify(tabId, text, tone) {
  if (tabId === undefined) return;
  // Sem permissão para a página (outra aba, chrome://…), o selo no ícone continua avisando.
  chrome.scripting.executeScript({ target: { tabId }, func: showNotice, args: [text, tone] }).catch(() => {});
}

// Quantas miniaturas de publicações aparecem na página.
function countThumbnails(grid) {
  const pattern = new RegExp(grid.id);
  const ids = [...document.querySelectorAll(grid.selector)]
    .filter((link) => { const box = link.getBoundingClientRect(); return box.width > 60 && box.height > 60; })
    .map((link) => link.href.match(pattern)?.[1]);
  return new Set(ids.filter(Boolean)).size;
}

// Roda na página do TikTok ou do Instagram: põe uma marca em cada miniatura e manda os escolhidos de uma vez.
function startSelection(grid) {
  if (window.avancaSelecao) return;
  window.avancaAlta?.stop();
  const chosen = new Map();
  const pattern = new RegExp(grid.id);
  const idOf = (link) => link.href.match(pattern)?.[1];
  const cards = () => [...document.querySelectorAll(grid.selector)].filter((link) => {
    const box = link.getBoundingClientRect();
    return idOf(link) && box.width > 60 && box.height > 60;
  });
  // Encosta as marcas no canto pela medida, sem tocar no estilo do site: mudar a posição do link faz o TikTok esconder a capa.
  const pin = (marks) => marks.map((mark) => {
    const card = mark.parentElement.getBoundingClientRect();
    const now = mark.getBoundingClientRect();
    return [mark, card.left + 8 - now.left, card.top + 8 - now.top];
  }).forEach(([mark, x, y]) => {
    if (Math.abs(x) < 1 && Math.abs(y) < 1) return;
    mark.style.left = parseFloat(mark.style.left) + x + "px";
    mark.style.top = parseFloat(mark.style.top) + y + "px";
  });
  const bar = document.createElement("div");
  bar.id = "avanca-selecao";
  bar.style.cssText = "position:fixed;z-index:2147483647;left:50%;bottom:20px;transform:translateX(-50%);display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:10px;width:max-content;max-width:calc(100vw - 24px);box-sizing:border-box;padding:10px 14px;border:1px solid #ffffff40;border-radius:14px;background:#111214;color:#f5f5f6;font:500 14px system-ui,sans-serif;box-shadow:0 12px 32px #0009;white-space:nowrap";
  const count = document.createElement("span");
  const folder = avancaPasta();
  const button = (text, action, strong) => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = text;
    element.style.cssText = "cursor:pointer;border:1px solid #ffffff33;border-radius:9px;padding:7px 12px;font:600 13px system-ui,sans-serif;" + (strong ? "background:#f5f5f6;color:#111214" : "background:transparent;color:#f5f5f6");
    element.addEventListener("click", action);
    return element;
  };
  const paint = () => {
    const marks = [];
    for (const card of cards()) {
      // Até a 1.6.1 a extensão deixava esta posição no link, e a capa continuava escondida até atualizar a página.
      if (card.style.position === "relative") card.style.position = "";
      let mark = card.querySelector(":scope > .avanca-marca");
      if (!mark) {
        mark = document.createElement("span");
        mark.className = "avanca-marca";
        card.append(mark);
      }
      const on = chosen.has(idOf(card));
      // Só muda o texto quando precisa: cada mudança volta a acordar o observador.
      if (mark.textContent !== (on ? "✓" : "")) mark.textContent = on ? "✓" : "";
      mark.style.cssText = "position:absolute;top:8px;left:8px;width:28px;height:28px;border:2px solid #fff;border-radius:50%;color:#fff;font:700 16px/28px system-ui,sans-serif;text-align:center;z-index:2147483646;pointer-events:none;background:" + (on ? "#059669" : "#000a");
      marks.push(mark);
    }
    pin(marks);
    count.textContent = chosen.size ? chosen.size + " marcado(s)" : grid.empty;
    send.textContent = chosen.size ? "Enviar " + chosen.size : "Enviar";
    send.disabled = !chosen.size;
    send.style.opacity = chosen.size ? "1" : "0.5";
  };
  const pick = (event) => {
    const card = event.target.closest?.(grid.selector);
    if (!card || !idOf(card)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const id = idOf(card);
    if (chosen.has(id)) chosen.delete(id);
    else chosen.set(id, card.href);
    paint();
  };
  const escape = (event) => { if (event.key === "Escape") stop(); };
  let repaint;
  const later = () => { clearTimeout(repaint); repaint = setTimeout(paint, 300); };
  const observer = new MutationObserver(later);
  const stop = () => {
    observer.disconnect();
    clearTimeout(repaint);
    folder.stop();
    window.removeEventListener("click", pick, true);
    window.removeEventListener("keydown", escape, true);
    window.removeEventListener("resize", later);
    document.querySelectorAll(".avanca-marca").forEach((mark) => mark.remove());
    bar.remove();
    delete window.avancaSelecao;
  };
  const all = button("Marcar todos", () => { cards().forEach((card) => chosen.set(idOf(card), card.href)); paint(); });
  const send = button("Enviar", () => {
    const message = { type: "lote", links: [...chosen.values()], folder: folder.value() };
    stop();
    chrome.runtime.sendMessage(message);
  }, true);
  const trending = grid.trending ? [button("Ver em alta", () => chrome.runtime.sendMessage({ type: "alta" }))] : [];
  if (grid.follow) trending.push(button("Minerar parecidos", () => chrome.runtime.sendMessage({ type: "parecidos" })));
  // Num print da tela dá para saber qual versão está mesmo rodando.
  const version = document.createElement("span");
  version.textContent = "v" + chrome.runtime.getManifest().version;
  version.style.cssText = "color:#a9abb2;font-size:12px";
  bar.append(count, ...trending, all, folder.element, send, button("Cancelar", stop), version);
  document.documentElement.append(bar);
  window.addEventListener("click", pick, true);
  window.addEventListener("keydown", escape, true);
  window.addEventListener("resize", later);
  observer.observe(document.body, { childList: true, subtree: true });
  window.avancaSelecao = { stop };
  paint();
}

async function badge(text, color = "#3f3f46") {
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
}

// A fila fica guardada (o navegador desliga a extensão entre um evento e outro), e uma mudança de cada vez.
const emptyQueue = () => ({ tabId: null, ready: false, openedAt: 0, keep: false, items: [], saved: 0, failed: 0 });
const readQueue = async () => (await chrome.storage.session.get("queue")).queue ?? emptyQueue();
const writeQueue = (queue) => chrome.storage.session.set({ queue });
let pending = Promise.resolve();
function withQueue(task) {
  const run = pending.then(async () => {
    const queue = await readQueue();
    const result = await task(queue);
    await writeQueue(queue);
    return result;
  });
  pending = run.catch(() => {});
  return run;
}

async function openSender(queue) {
  const { site } = await chrome.storage.local.get("site");
  // A aba nasce vazia para a fila estar guardada antes de o site carregar.
  const tab = await chrome.tabs.create({ url: "about:blank", active: false, pinned: true });
  Object.assign(queue, { tabId: tab.id, ready: false, openedAt: Date.now(), keep: false });
  queue.items.forEach((item) => { item.sent = false; });
  await writeQueue(queue);
  await chrome.tabs.update(tab.id, { url: (SITES.includes(site) ? site : SITES[0]) + PAGE });
}

const forSite = ({ id, link, folder }) => ({ id, link, folder });

async function dispatch(queue) {
  const alive = queue.tabId !== null && await chrome.tabs.get(queue.tabId).then(() => true, () => false);
  if (!alive) return openSender(queue);
  const items = queue.ready ? queue.items.filter((item) => !item.sent) : [];
  try {
    await chrome.tabs.sendMessage(queue.tabId, { type: "novos", items: items.map(forSite) });
  } catch {
    // Sem o script da Avança na aba: ainda está a carregar, ou a pessoa navegou para outro lado.
    if (!queue.ready && Date.now() - queue.openedAt < 60000) return;
    return openSender(queue);
  }
  items.forEach((item) => { item.sent = true; });
}

function add(links, sourceTabId, folder) {
  return withQueue(async (queue) => {
    const fresh = [...new Set(links)].filter((link) => !queue.items.some((item) => item.link === link));
    if (fresh.length && !queue.items.length) Object.assign(queue, { saved: 0, failed: 0 });
    queue.items.push(...fresh.map((link) => ({ id: crypto.randomUUID(), link, folder, sourceTabId, sent: false })));
    if (!queue.items.length) return;
    await dispatch(queue); // num pedido repetido, também recupera uma aba que se perdeu
    if (!fresh.length) return notify(sourceTabId, "Isto já está na fila.", "busy");
    const total = queue.items.length;
    await badge(String(total));
    // O site abriu mas não chegou a Baixar mídias (normalmente falta entrar na conta).
    if (!queue.ready && Date.now() - queue.openedAt > 15000) {
      await chrome.tabs.update(queue.tabId, { active: true }).catch(() => {});
      return notify(sourceTabId, "Entre na sua conta da Avança para o envio continuar.", "error");
    }
    notify(sourceTabId, total === 1 ? "Enviando ao Modo Fluxo…" : total + " na fila do Modo Fluxo…", "busy");
  });
}

async function inPage(tabId, func, ...args) {
  const [found] = await chrome.scripting.executeScript({ target: { tabId }, func, args }).catch(() => [undefined]);
  return found?.result;
}

// A lista de pastas fica guardada. Sem ela (extensão recém-instalada), a aba de envio abre já e a traz.
async function bringFolders() {
  const { folders } = await chrome.storage.local.get("folders");
  if (!folders) await withQueue(dispatch);
}

async function selectMany(tab, site) {
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["pasta.js"] }).catch(() => {});
  await inPage(tab.id, startSelection, {
    ...GRIDS[site], trending: PROFILE_PAGE.test(tab.url), follow: site === "instagram" && PROFILE_PAGE.test(tab.url),
  });
  await bringFolders();
}

// Compara as visualizações que o perfil mostra e abre o painel com os vídeos acima do normal.
async function showTrending(tab) {
  if (!PROFILE_PAGE.test(tab?.url ?? "")) {
    return notify(tab?.id, "Abra o perfil de alguém no TikTok ou no Instagram para ver os vídeos em alta dele.", "error");
  }
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["pasta.js", "alta.js"] })
    .catch(() => notify(tab.id, "Não foi possível abrir os vídeos em alta. Atualize a página e tente de novo.", "error"));
  await bringFolders();
}

// Minerar: o site pede uma busca ou um criador de cada vez; aqui ficam o ritmo e os limites, que valem para todas as abas.
const READING = {
  gap: 3000, // entre um pedido e outro, mais um tempo ao acaso
  wait: 1500, // entre as consultas do mesmo pedido
  daily: 300, // pedidos por dia
  pause: 3600000, // descanso quando o Instagram pede
  search: 20000, // tempo para a página de busca montar os resultados
};
const loadReading = async () => ({ day: "", count: 0, last: 0, until: 0, ...(await chrome.storage.local.get("reading")).reading });
const saveReading = (reading) => chrome.storage.local.set({ reading });
let readingTurn = Promise.resolve();

const tabReady = async (tabId) => {
  for (let attempt = 0; attempt < 60; attempt++) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    if (tab.status === "complete") return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
};

// Usa uma aba do Instagram que já esteja aberta; sem nenhuma, abre uma só para isto.
async function instagramTab() {
  const open = await chrome.tabs.query({ url: "https://www.instagram.com/*", status: "complete", discarded: false });
  if (open.length) return open[0].id;
  const tab = await chrome.tabs.create({ url: "https://www.instagram.com/", active: false, pinned: true });
  await chrome.storage.session.set({ readingTab: tab.id });
  return await tabReady(tab.id) ? tab.id : null;
}
async function closeReadingTab() {
  const { readingTab } = await chrome.storage.session.get("readingTab");
  if (readingTab === undefined) return;
  await chrome.storage.session.remove(["readingTab", "readingSite"]);
  const tab = await chrome.tabs.get(readingTab).catch(() => null);
  // Se a pessoa passou a usar a aba, ela fica.
  if (tab && !tab.active) await chrome.tabs.remove(readingTab).catch(() => {});
}

// Último recurso de uma busca: abre a página de busca do Instagram numa aba à parte e guarda o que ela mesma recebe.
async function searchPage(word) {
  const id = "avanca-captura";
  await chrome.scripting.unregisterContentScripts({ ids: [id] }).catch(() => {});
  await chrome.scripting.registerContentScripts([{
    id, matches: ["https://www.instagram.com/explore/*"], js: ["captura.js"], world: "MAIN", runAt: "document_start", persistAcrossSessions: false,
  }]);
  const tab = await chrome.tabs.create({ url: "https://www.instagram.com/explore/search/keyword/?q=" + encodeURIComponent(word), active: false });
  let found = { posts: [], people: [] };
  try {
    for (const end = Date.now() + READING.search; Date.now() < end;) {
      await new Promise((resolve) => setTimeout(resolve, READING.search / 10));
      const target = { tabId: tab.id };
      await chrome.scripting.executeScript({ target, world: "MAIN", files: ["minerar.js"] });
      const [done] = await chrome.scripting.executeScript({
        target, world: "MAIN", func: () => { const now = avancaColher(); window.scrollTo(0, document.documentElement.scrollHeight); return now; },
      });
      const before = found.posts.length;
      if (done?.result?.posts.length >= before) found = done.result;
      // Uma volta inteira sem nada novo: a página já mostrou o que ia mostrar.
      if (before && found.posts.length === before) break;
    }
  } catch { /* a aba foi fechada no meio */ }
  await chrome.scripting.unregisterContentScripts({ ids: [id] }).catch(() => {});
  await chrome.tabs.remove(tab.id).catch(() => {});
  return found;
}

// O que cada pedido do site roda dentro da página do Instagram.
const TASKS = {
  perfil: ({ username, pages, followers, similar }) => ({
    valid: /^[a-z0-9._]{1,30}$/.test(username),
    func: (name, options) => avancaLerPerfil(name, options),
    args: [username, { pages: pages === 2 ? 2 : 1, followers: followers === true, similar: similar === true, wait: READING.wait }],
  }),
  busca: ({ word }) => ({
    valid: typeof word === "string" && word.length >= 2 && word.length <= 40, func: (text, options) => avancaBuscar(text, options), args: [word, { wait: READING.wait }],
  }),
  explorar: () => ({ valid: true, func: (options) => avancaExplorar(options), args: [{ wait: READING.wait }] }),
};

async function readNow(message, task, siteTab) {
  const reading = await loadReading();
  const today = new Date().toDateString();
  if (reading.day !== today) Object.assign(reading, { day: today, count: 0 });
  if (Date.now() < reading.until) return { stop: "pause", until: reading.until };
  if (reading.count >= READING.daily) return { stop: "limit" };
  const rest = reading.last + READING.gap * (1 + Math.random()) - Date.now();
  if (rest > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(rest, READING.gap * 2)));
  await chrome.storage.session.set({ readingSite: siteTab });
  const tabId = await instagramTab();
  if (tabId === null) return { stop: "unavailable" };
  Object.assign(reading, { count: reading.count + 1, last: Date.now() });
  await saveReading(reading);
  let answer;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["minerar.js"] });
    const [done] = await chrome.scripting.executeScript({ target: { tabId }, func: task.func, args: task.args });
    answer = done?.result;
  } catch { /* a aba fechou ou mudou de página no meio da leitura */ }
  if (message.what === "busca" && answer && !answer.stop && !answer.posts.length) {
    const found = await searchPage(message.word);
    answer = { ...answer, ...found, tried: [...(answer.tried ?? []), "aba " + found.posts.length] };
  }
  reading.last = Date.now();
  if (answer?.stop === "pause") reading.until = Date.now() + READING.pause;
  await saveReading(reading);
  return { ...(answer ?? { stop: "unavailable" }), ...(reading.until > Date.now() ? { until: reading.until } : {}) };
}

function readingRequest(message, siteTab) {
  const request = { ...message, username: String(message.username ?? "").toLowerCase() };
  const task = Object.hasOwn(TASKS, message.what) ? TASKS[message.what](request) : null;
  if (!task?.valid) return Promise.resolve({ problem: "missing" });
  const run = readingTurn.then(async () => {
    // Sem isto o navegador pode desligar a extensão no meio de uma leitura demorada.
    const awake = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
    try { return await readNow(request, task, siteTab); } finally { clearInterval(awake); }
  });
  readingTurn = run.catch(() => {});
  return run;
}

// Leva o perfil aberto para a tela Minerar, como exemplo do que procurar.
async function followProfile(tab) {
  const owner = PROFILE_PAGE.test(tab?.url ?? "") && new URL(tab.url).hostname.endsWith("instagram.com") && new URL(tab.url).pathname.split("/")[1];
  if (!owner) return notify(tab?.id, "Abra um perfil do seu nicho no Instagram para usar de exemplo em Minerar.", "error");
  const { site } = await chrome.storage.local.get("site");
  await chrome.tabs.create({ url: (SITES.includes(site) ? site : SITES[0]) + "/avanca/minerar?perfil=" + encodeURIComponent(owner.toLowerCase()) });
}

async function fromTab(tab, linkUrl) {
  let link = postLink(linkUrl ?? tab?.url);
  if (link) return add([link], tab?.id);
  const site = siteOf(tab?.url);
  if (!linkUrl && /instagram\.com\/stories\//.test(tab?.url ?? "")) {
    await badge("?", "#b45309");
    return notify(tab.id, "Stories só aparecem com login, e a Avança não usa a sua conta para baixar.", "error");
  }
  if (!linkUrl && site) {
    const thumbnails = (await inPage(tab.id, countThumbnails, GRIDS[site])) ?? 0;
    if (!(GRID_PAGE.test(tab.url) && thumbnails > 1)) {
      link = postLink(await inPage(tab.id, site === "tiktok" ? findVisibleVideo : findVisiblePost));
      if (link) return add([link], tab.id);
    }
    if (thumbnails) return selectMany(tab, site);
    if (site === "instagram" && GRID_PAGE.test(tab.url)) {
      await badge("?", "#b45309");
      return notify(tab.id, "Não há publicações aqui para marcar. Abra a grade de um perfil.", "error");
    }
  }
  await badge("?", "#b45309");
  notify(tab?.id, "Não encontrei o que baixar. Abra o vídeo ou a publicação, ou clique com o botão direito nela, e tente de novo.", "error");
}

async function finish(queue, message) {
  const index = queue.items.findIndex((item) => message.id ? item.id === message.id : item.sent);
  if (index < 0) return;
  const [item] = queue.items.splice(index, 1);
  const detail = String(message.message ?? "");
  if (message.ok === true) queue.saved++;
  else { queue.failed++; queue.keep = true; }
  if (queue.items.length) {
    await badge(String(queue.items.length));
    const left = queue.items.length === 1 ? "falta 1" : "faltam " + queue.items.length;
    notify(item.sourceTabId, (message.ok ? "✓ " + queue.saved + " salvo(s), " : "Um falhou (" + detail + "), ") + left + "…", "busy");
  } else if (queue.failed) {
    await badge("!", "#b91c1c");
    const alone = queue.failed === 1 && !queue.saved;
    notify(item.sourceTabId, alone ? "Não foi possível enviar: " + detail
      : queue.saved + " salvo(s) e " + queue.failed + " com erro. Veja a aba da Avança.", "error");
    await chrome.tabs.update(queue.tabId, { active: true }).catch(() => {});
  } else {
    await badge("✓", "#047857");
    notify(item.sourceTabId, "✓ " + (queue.saved === 1 ? detail : queue.saved + " salvos no Modo Fluxo."), "ok");
    // Fica pronta por um tempo: o próximo vídeo sai sem carregar o site de novo.
    if (!queue.keep) chrome.tabs.sendMessage(queue.tabId, { type: "ocioso", after: IDLE_MS }).catch(() => {});
  }
}

const folderName = (value) => (typeof value === "string" ? value.slice(0, 200) : "");
async function saveFolders({ names, folder, kind }) {
  if (!Array.isArray(names)) return {};
  const folders = { names: names.map(folderName).filter(Boolean).slice(0, 500), folder: folderName(folder), kind: kind === "stories" ? "stories" : "posts" };
  await chrome.storage.local.set({ folders });
  return {};
}

function fromSite(message, sender) {
  const tabId = sender.tab?.id;
  if (tabId === undefined || !SITES.includes(new URL(sender.url).origin)) return Promise.resolve({});
  if (message.type === "site") chrome.storage.local.set({ site: new URL(sender.url).origin });
  if (message.type === "pastas") return saveFolders(message);
  if (message.type === "ler") return readingRequest(message, tabId);
  if (message.type === "ler_fim") return closeReadingTab().then(() => ({}));
  return withQueue(async (queue) => {
    if (tabId !== queue.tabId) return {};
    if (message.type === "site") {
      // Página nova (primeira carga ou recarregada): o que não teve resposta volta para a fila.
      queue.ready = false;
      queue.items.forEach((item) => { item.sent = false; });
      // Aberta só para trazer as pastas: fecha sozinha se nada for enviado.
      return { pedido: queue.items.length > 0, idle: queue.items.length ? undefined : IDLE_MS };
    }
    if (message.type === "pronto") {
      queue.ready = true;
      const items = queue.items.filter((item) => !item.sent);
      items.forEach((item) => { item.sent = true; });
      return { items: items.map(forSite) };
    }
    if (message.type === "resultado") await finish(queue, message);
    // A página não chegou a Baixar mídias (normalmente falta entrar na conta): mostra a aba.
    if (message.type === "sem_resposta" && !queue.ready && queue.items.length) {
      await chrome.tabs.update(tabId, { active: true });
      notify(queue.items[0].sourceTabId, "Entre na sua conta da Avança para o envio continuar.", "error");
    }
    if (message.type === "fechar" && !queue.items.length && !queue.keep) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab && !tab.active) {
        queue.tabId = null;
        await writeQueue(queue);
        await chrome.tabs.remove(tabId).catch(() => {});
        await badge("");
      }
    }
    return {};
  });
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type === "lote") {
    // Vem da marcação de vários, dentro da página do TikTok ou do Instagram.
    if (siteOf(sender.url)) {
      const folder = typeof message.folder === "string" ? folderName(message.folder) : undefined;
      add((message.links ?? []).map(postLink).filter(Boolean), sender.tab?.id, folder);
      // Na próxima vez, a escolha já abre na última pasta usada.
      if (folder !== undefined) chrome.storage.local.get("folders").then(({ folders }) => { if (folders) chrome.storage.local.set({ folders: { ...folders, folder } }); });
    }
    reply({});
    return false;
  }
  if (message?.type === "alta") {
    if (siteOf(sender.url) && sender.tab) showTrending({ id: sender.tab.id, url: sender.tab.url ?? sender.url });
    reply({});
    return false;
  }
  if (message?.type === "parecidos") {
    if (siteOf(sender.url) && sender.tab) followProfile({ id: sender.tab.id, url: sender.tab.url ?? sender.url });
    reply({});
    return false;
  }
  fromSite(message, sender).then(reply, () => reply({}));
  return true;
});

chrome.action.onClicked.addListener((tab) => fromTab(tab));

// A tela Minerar fechou no meio de uma leitura: a aba do Instagram aberta para ela também sai.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { readingSite } = await chrome.storage.session.get("readingSite");
  if (tabId === readingSite) await closeReadingTab();
});

chrome.tabs.onRemoved.addListener((tabId) => withQueue(async (queue) => {
  if (tabId !== queue.tabId) return;
  const left = queue.items.length;
  const source = queue.items[0]?.sourceTabId;
  Object.assign(queue, emptyQueue());
  await badge("");
  if (left) notify(source, "A aba da Avança foi fechada: " + left + " envio(s) não foram feitos.", "error");
}));

chrome.runtime.onInstalled.addListener(() => {
  const title = "Enviar ao Modo Fluxo";
  const pages = ["*://*.tiktok.com/*", "*://*.instagram.com/*"];
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "link", title, contexts: ["link"],
      targetUrlPatterns: ["*://*.tiktok.com/*/video/*", "*://*.tiktok.com/t/*", "*://vm.tiktok.com/*", "*://vt.tiktok.com/*",
        ...["p", "reel", "reels", "tv"].flatMap((kind) => [`*://*.instagram.com/${kind}/*`, `*://*.instagram.com/*/${kind}/*`])],
    });
    chrome.contextMenus.create({
      id: "page", title, contexts: ["page", "video", "image"], documentUrlPatterns: pages,
    });
    chrome.contextMenus.create({
      id: "many", title: "Marcar vários para o Modo Fluxo", contexts: ["page", "video", "image", "link"],
      documentUrlPatterns: pages,
    });
    chrome.contextMenus.create({
      id: "trending", title: "Ver vídeos em alta deste perfil", contexts: ["page", "video", "image", "link"],
      documentUrlPatterns: pages,
    });
    chrome.contextMenus.create({
      id: "follow", title: "Minerar vídeos parecidos com os deste perfil", contexts: ["page", "video", "image", "link"],
      documentUrlPatterns: ["*://*.instagram.com/*"],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "many") {
    const site = siteOf(tab?.url);
    return site ? selectMany(tab, site) : undefined;
  }
  if (info.menuItemId === "trending") return showTrending(tab);
  if (info.menuItemId === "follow") return followProfile(tab);
  return fromTab(tab, info.menuItemId === "link" ? info.linkUrl : undefined);
});
