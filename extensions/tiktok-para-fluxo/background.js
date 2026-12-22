// Entrega o link do vídeo ao site da Avança, que baixa e salva na biblioteca do Modo Fluxo.
// A extensão não vê senha nem sessão: o site faz tudo com o login que já está aberto.
const SITES = ["https://xn--avana-1ra.online", "https://www.xn--avana-1ra.online"];
const PAGE = "/avanca/baixar-midias";
const jobKey = (tabId) => "job:" + tabId;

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

async function jobs() {
  const all = await chrome.storage.session.get(null);
  return Object.entries(all).filter(([key]) => key.startsWith("job:")).map(([, job]) => job);
}

async function badge(text, color = "#3f3f46") {
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
}

async function send(link, sourceTabId) {
  if ((await jobs()).some((job) => job.link === link)) {
    notify(sourceTabId, "Este vídeo já está sendo enviado.", "busy");
    return;
  }
  const { site } = await chrome.storage.local.get("site");
  // A aba nasce vazia para o pedido estar guardado antes de o site carregar.
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  await chrome.storage.session.set({ [jobKey(tab.id)]: { link, sourceTabId, delivered: false } });
  await chrome.tabs.update(tab.id, { url: (SITES.includes(site) ? site : SITES[0]) + PAGE });
  await badge("…");
  notify(sourceTabId, "Enviando o vídeo ao Modo Fluxo…", "busy");
}

async function fromTab(tab, linkUrl) {
  let link = videoLink(linkUrl ?? tab?.url);
  if (!link && !linkUrl && /^https:\/\/(www\.)?tiktok\.com\//.test(tab?.url ?? "")) {
    const [found] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: findVisibleVideo })
      .catch(() => [undefined]);
    link = videoLink(found?.result);
  }
  if (link) return send(link, tab?.id);
  await badge("?", "#b45309");
  notify(tab?.id, "Não encontrei o vídeo. Abra o vídeo do TikTok, ou clique nele com o botão direito, e tente de novo.", "error");
}

async function finishJob(tabId, job, ok, message) {
  await chrome.storage.session.remove(jobKey(tabId));
  const waiting = (await jobs()).length;
  if (ok) {
    await badge(waiting ? "…" : "✓", waiting ? "#3f3f46" : "#047857");
    notify(job.sourceTabId, "✓ " + (message || "Vídeo salvo no Modo Fluxo."), "ok");
    setTimeout(() => chrome.tabs.remove(tabId).catch(() => {}), 1500);
  } else {
    await badge("!", "#b91c1c");
    notify(job.sourceTabId, "Não foi possível enviar: " + (message || "veja a aba da Avança."), "error");
    await chrome.tabs.update(tabId, { active: true }).catch(() => {});
  }
}

async function fromSite(message, sender) {
  const tabId = sender.tab?.id;
  if (tabId === undefined || !SITES.includes(new URL(sender.url).origin)) return {};
  const key = jobKey(tabId);
  const job = (await chrome.storage.session.get(key))[key];
  if (message.type === "site") {
    await chrome.storage.local.set({ site: new URL(sender.url).origin });
    return { pedido: !!job && !job.delivered };
  }
  if (!job) return {};
  if (message.type === "pronto" && !job.delivered) {
    await chrome.storage.session.set({ [key]: { ...job, delivered: true } });
    return { link: job.link };
  }
  if (message.type === "resultado" && job.delivered) await finishJob(tabId, job, message.ok === true, message.message);
  // A página não chegou a Baixar mídias (normalmente falta entrar na conta): mostra a aba.
  if (message.type === "sem_resposta" && !job.delivered) {
    await chrome.tabs.update(tabId, { active: true });
    notify(job.sourceTabId, "Entre na sua conta da Avança para o envio continuar.", "error");
  }
  return {};
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  fromSite(message, sender).then(reply, () => reply({}));
  return true;
});

chrome.action.onClicked.addListener((tab) => fromTab(tab));

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const key = jobKey(tabId);
  if (!(await chrome.storage.session.get(key))[key]) return;
  await chrome.storage.session.remove(key);
  if (!(await jobs()).length) await badge("");
});

chrome.runtime.onInstalled.addListener(() => {
  const title = "Enviar este vídeo ao Modo Fluxo";
  chrome.contextMenus.create({
    id: "link", title, contexts: ["link"],
    targetUrlPatterns: ["*://*.tiktok.com/*/video/*", "*://*.tiktok.com/t/*", "*://vm.tiktok.com/*", "*://vt.tiktok.com/*"],
  });
  chrome.contextMenus.create({
    id: "page", title, contexts: ["page", "video"], documentUrlPatterns: ["*://*.tiktok.com/*"],
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) =>
  fromTab(tab, info.menuItemId === "link" ? info.linkUrl : undefined));
