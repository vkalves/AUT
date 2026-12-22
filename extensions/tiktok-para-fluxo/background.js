// Entrega os links ao site da Avança, que baixa, limpa os metadados e salva na biblioteca do Modo Fluxo.
// A extensão não vê senha nem sessão: o site faz tudo com o login que já está aberto.
// Uma única aba fixa cuida da fila, sem recarregar o site a cada vídeo.
const SITES = ["https://xn--avana-1ra.online", "https://www.xn--avana-1ra.online"];
const PAGE = "/avanca/baixar-midias#extensao";
const TIKTOK = /^https:\/\/(www\.)?tiktok\.com\//;
// Perfil, busca e afins mostram uma grade: ali o clique abre a marcação de vários.
const GRID_PAGE = /^https:\/\/(www\.)?tiktok\.com\/(@[\w.-]+\/?([?#]|$)|@[\w.-]+\/(collection|playlist)\/|search|explore|tag\/|music\/)/;
const IDLE_MS = 180000; // a aba de envio fica pronta por este tempo depois do último vídeo

function videoLink(raw) {
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== "https:") return null;
  if (url.hostname === "vm.tiktok.com" || url.hostname === "vt.tiktok.com") {
    return /^\/[\w-]{4,64}\/?$/.test(url.pathname) ? url.origin + url.pathname : null;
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

// Aviso no canto da página de onde o vídeo foi enviado.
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

// Quantos vídeos aparecem em miniatura na página.
function countThumbnails() {
  const ids = [...document.querySelectorAll('a[href*="/video/"]')]
    .filter((link) => { const box = link.getBoundingClientRect(); return box.width > 60 && box.height > 60; })
    .map((link) => link.href.match(/\/video\/(\d{15,22})/)?.[1]);
  return new Set(ids.filter(Boolean)).size;
}

// Roda na página do TikTok: põe uma marca em cada miniatura e manda os escolhidos de uma vez.
function startSelection() {
  if (window.avancaSelecao) return;
  const chosen = new Map();
  const idOf = (link) => link.href.match(/\/video\/(\d{15,22})/)?.[1];
  const cards = () => [...document.querySelectorAll('a[href*="/video/"]')].filter((link) => {
    const box = link.getBoundingClientRect();
    return idOf(link) && box.width > 60 && box.height > 60;
  });
  const bar = document.createElement("div");
  bar.id = "avanca-selecao";
  bar.style.cssText = "position:fixed;z-index:2147483647;left:50%;bottom:20px;transform:translateX(-50%);display:flex;align-items:center;gap:10px;padding:10px 14px;border:1px solid #ffffff40;border-radius:14px;background:#111214;color:#f5f5f6;font:500 14px system-ui,sans-serif;box-shadow:0 12px 32px #0009;white-space:nowrap";
  const count = document.createElement("span");
  const button = (text, action, strong) => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = text;
    element.style.cssText = "cursor:pointer;border:1px solid #ffffff33;border-radius:9px;padding:7px 12px;font:600 13px system-ui,sans-serif;" + (strong ? "background:#f5f5f6;color:#111214" : "background:transparent;color:#f5f5f6");
    element.addEventListener("click", action);
    return element;
  };
  const paint = () => {
    for (const card of cards()) {
      let mark = card.querySelector(":scope > .avanca-marca");
      if (!mark) {
        mark = document.createElement("span");
        mark.className = "avanca-marca";
        if (getComputedStyle(card).position === "static") card.style.position = "relative";
        card.append(mark);
      }
      const on = chosen.has(idOf(card));
      // Só muda o texto quando precisa: cada mudança volta a acordar o observador.
      if (mark.textContent !== (on ? "✓" : "")) mark.textContent = on ? "✓" : "";
      mark.style.cssText = "position:absolute;top:8px;left:8px;width:28px;height:28px;border:2px solid #fff;border-radius:50%;color:#fff;font:700 16px/28px system-ui,sans-serif;text-align:center;z-index:2147483646;pointer-events:none;background:" + (on ? "#059669" : "#000a");
    }
    count.textContent = chosen.size ? chosen.size + " marcado(s)" : "Clique nos vídeos para marcar";
    send.textContent = chosen.size ? "Enviar " + chosen.size : "Enviar";
    send.disabled = !chosen.size;
    send.style.opacity = chosen.size ? "1" : "0.5";
  };
  const pick = (event) => {
    const card = event.target.closest?.('a[href*="/video/"]');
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
  const observer = new MutationObserver(() => { clearTimeout(repaint); repaint = setTimeout(paint, 300); });
  const stop = () => {
    observer.disconnect();
    clearTimeout(repaint);
    window.removeEventListener("click", pick, true);
    window.removeEventListener("keydown", escape, true);
    document.querySelectorAll(".avanca-marca").forEach((mark) => mark.remove());
    bar.remove();
    delete window.avancaSelecao;
  };
  const all = button("Marcar todos", () => { cards().forEach((card) => chosen.set(idOf(card), card.href)); paint(); });
  const send = button("Enviar", () => {
    const links = [...chosen.values()];
    stop();
    chrome.runtime.sendMessage({ type: "lote", links });
  }, true);
  bar.append(count, all, send, button("Cancelar", stop));
  document.documentElement.append(bar);
  window.addEventListener("click", pick, true);
  window.addEventListener("keydown", escape, true);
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

async function dispatch(queue) {
  const alive = queue.tabId !== null && await chrome.tabs.get(queue.tabId).then(() => true, () => false);
  if (!alive) return openSender(queue);
  const items = queue.ready ? queue.items.filter((item) => !item.sent) : [];
  try {
    await chrome.tabs.sendMessage(queue.tabId, { type: "novos", items: items.map(({ id, link }) => ({ id, link })) });
  } catch {
    // Sem o script da Avança na aba: ainda está a carregar, ou a pessoa navegou para outro lado.
    if (!queue.ready && Date.now() - queue.openedAt < 60000) return;
    return openSender(queue);
  }
  items.forEach((item) => { item.sent = true; });
}

function add(links, sourceTabId) {
  return withQueue(async (queue) => {
    const fresh = [...new Set(links)].filter((link) => !queue.items.some((item) => item.link === link));
    if (fresh.length && !queue.items.length) Object.assign(queue, { saved: 0, failed: 0 });
    queue.items.push(...fresh.map((link) => ({ id: crypto.randomUUID(), link, sourceTabId, sent: false })));
    if (!queue.items.length) return;
    await dispatch(queue); // num pedido repetido, também recupera uma aba que se perdeu
    if (!fresh.length) return notify(sourceTabId, "Este vídeo já está na fila.", "busy");
    const total = queue.items.length;
    await badge(String(total));
    // O site abriu mas não chegou a Baixar mídias (normalmente falta entrar na conta).
    if (!queue.ready && Date.now() - queue.openedAt > 20000) {
      await chrome.tabs.update(queue.tabId, { active: true }).catch(() => {});
      return notify(sourceTabId, "Entre na sua conta da Avança para o envio continuar.", "error");
    }
    notify(sourceTabId, total === 1 ? "Enviando o vídeo ao Modo Fluxo…" : total + " vídeos na fila do Modo Fluxo…", "busy");
  });
}

async function inPage(tabId, func) {
  const [found] = await chrome.scripting.executeScript({ target: { tabId }, func }).catch(() => [undefined]);
  return found?.result;
}

async function fromTab(tab, linkUrl) {
  let link = videoLink(linkUrl ?? tab?.url);
  if (link) return add([link], tab?.id);
  if (!linkUrl && TIKTOK.test(tab?.url ?? "")) {
    const thumbnails = (await inPage(tab.id, countThumbnails)) ?? 0;
    if (!(GRID_PAGE.test(tab.url) && thumbnails > 1)) {
      link = videoLink(await inPage(tab.id, findVisibleVideo));
      if (link) return add([link], tab.id);
    }
    if (thumbnails) return inPage(tab.id, startSelection);
  }
  await badge("?", "#b45309");
  notify(tab?.id, "Não encontrei o vídeo. Abra o vídeo do TikTok, ou clique nele com o botão direito, e tente de novo.", "error");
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
    notify(item.sourceTabId, (message.ok ? "✓ " + queue.saved + " salvo(s), " : "Um vídeo falhou (" + detail + "), ") + left + "…", "busy");
  } else if (queue.failed) {
    await badge("!", "#b91c1c");
    const alone = queue.failed === 1 && !queue.saved;
    notify(item.sourceTabId, alone ? "Não foi possível enviar: " + detail
      : queue.saved + " salvo(s) e " + queue.failed + " com erro. Veja a aba da Avança.", "error");
    await chrome.tabs.update(queue.tabId, { active: true }).catch(() => {});
  } else {
    await badge("✓", "#047857");
    notify(item.sourceTabId, "✓ " + (queue.saved === 1 ? detail : queue.saved + " vídeos salvos no Modo Fluxo."), "ok");
    // Fica pronta por um tempo: o próximo vídeo sai sem carregar o site de novo.
    if (!queue.keep) chrome.tabs.sendMessage(queue.tabId, { type: "ocioso", after: IDLE_MS }).catch(() => {});
  }
}

function fromSite(message, sender) {
  const tabId = sender.tab?.id;
  if (tabId === undefined || !SITES.includes(new URL(sender.url).origin)) return Promise.resolve({});
  if (message.type === "site") chrome.storage.local.set({ site: new URL(sender.url).origin });
  return withQueue(async (queue) => {
    if (tabId !== queue.tabId) return {};
    if (message.type === "site") {
      // Página nova (primeira carga ou recarregada): o que não teve resposta volta para a fila.
      queue.ready = false;
      queue.items.forEach((item) => { item.sent = false; });
      return { pedido: queue.items.length > 0 };
    }
    if (message.type === "pronto") {
      queue.ready = true;
      const items = queue.items.filter((item) => !item.sent);
      items.forEach((item) => { item.sent = true; });
      return { items: items.map(({ id, link }) => ({ id, link })) };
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
    // Vem da marcação de vários, dentro da página do TikTok.
    if (TIKTOK.test(sender.url ?? "")) add((message.links ?? []).map(videoLink).filter(Boolean), sender.tab?.id);
    reply({});
    return false;
  }
  fromSite(message, sender).then(reply, () => reply({}));
  return true;
});

chrome.action.onClicked.addListener((tab) => fromTab(tab));

chrome.tabs.onRemoved.addListener((tabId) => withQueue(async (queue) => {
  if (tabId !== queue.tabId) return;
  const left = queue.items.length;
  const source = queue.items[0]?.sourceTabId;
  Object.assign(queue, emptyQueue());
  await badge("");
  if (left) notify(source, "A aba da Avança foi fechada: " + left + " vídeo(s) não foram enviados.", "error");
}));

chrome.runtime.onInstalled.addListener(() => {
  const title = "Enviar este vídeo ao Modo Fluxo";
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "link", title, contexts: ["link"],
      targetUrlPatterns: ["*://*.tiktok.com/*/video/*", "*://*.tiktok.com/t/*", "*://vm.tiktok.com/*", "*://vt.tiktok.com/*"],
    });
    chrome.contextMenus.create({
      id: "page", title, contexts: ["page", "video"], documentUrlPatterns: ["*://*.tiktok.com/*"],
    });
    chrome.contextMenus.create({
      id: "many", title: "Marcar vários vídeos para o Modo Fluxo", contexts: ["page", "video", "link"],
      documentUrlPatterns: ["*://*.tiktok.com/*"],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "many") return inPage(tab.id, startSelection);
  return fromTab(tab, info.menuItemId === "link" ? info.linkUrl : undefined);
});
