// Vídeos em alta: compara as visualizações que o perfil mostra na tela e destaca os que passaram do normal dele.
// Lê só o que a página já carregou: não faz nenhum pedido ao TikTok nem ao Instagram.
// No topo só há funções, porque o arquivo pode entrar mais de uma vez na mesma página.

// Perfil aberto; null em qualquer outra página. "sure" diz se um número solto na miniatura é mesmo de visualizações.
function profileOf(address) {
  const url = new URL(address);
  const tiktok = /(^|\.)tiktok\.com$/.test(url.hostname) && url.pathname.match(/^\/@([\w.-]+)\/?$/);
  if (tiktok) return { site: "tiktok", owner: tiktok[1].toLowerCase(), sure: true };
  const instagram = /(^|\.)instagram\.com$/.test(url.hostname)
    && url.pathname.match(/^\/(?!(?:p|reel|reels|stories|direct|accounts|explore)(?:\/|$))([\w.]+)\/?(reels\/?)?$/);
  return instagram ? { site: "instagram", owner: instagram[1].toLowerCase(), sure: Boolean(instagram[2]) } : null;
}

// "12,5 mil", "1.2M", "98.3K", "1.234" → número. null para o que não é uma contagem (duração, texto…).
function parseCount(text) {
  const found = String(text).replace(/\s+/g, " ").trim().match(/^(\d[\d.,]*) ?(mil|mi|bi|k|m|b)?$/i);
  if (!found) return null;
  const unit = { mil: 1e3, k: 1e3, mi: 1e6, m: 1e6, bi: 1e9, b: 1e9 }[found[2]?.toLowerCase()] ?? 1;
  // Sem unidade, ponto e vírgula separam milhares. Com unidade, o último separa a casa decimal.
  const decimal = unit > 1 && found[1].match(/[.,](\d{1,2})$/);
  const whole = (decimal ? found[1].slice(0, decimal.index) : found[1]).replace(/\D/g, "");
  return Math.round(Number(whole + "." + (decimal ? decimal[1] : "0")) * unit);
}

function countsIn(node) {
  const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const counts = [];
  while (texts.nextNode()) {
    if (texts.currentNode.parentElement?.closest(".avanca-marca, .avanca-alta")) continue;
    const count = parseCount(texts.currentNode.data);
    if (count !== null) counts.push(count);
  }
  return counts;
}

function viewsOf(card, sure) {
  const box = card.closest('[data-e2e="user-post-item"]') ?? card;
  const named = box.querySelector('[data-e2e="video-views"]');
  if (named) return parseCount(named.textContent);
  // Instagram: o número ao lado do ícone de visualizações. Com o mouse em cima aparecem também curtidas e comentários.
  const icon = [...box.querySelectorAll("svg[aria-label]")]
    .find((svg) => /view|visualiza|reprodu|vista/i.test(svg.getAttribute("aria-label")));
  for (let node = icon?.parentElement; node; node = node === box ? null : node.parentElement) {
    const counts = countsIn(node);
    if (counts.length) return counts.length === 1 ? counts[0] : null;
  }
  // Sem o ícone, só vale quando não há dúvida: um número sozinho.
  const counts = sure ? countsIn(box) : [];
  return counts.length === 1 ? counts[0] : null;
}

// O código da publicação já traz o momento em que ela foi criada.
function postedAt(site, id) {
  let time;
  if (site === "tiktok") time = Number(BigInt(id) >> 32n) * 1000;
  else {
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let number = 0n;
    for (const letter of id.slice(0, 11)) number = number * 64n + BigInt(letters.indexOf(letter));
    time = Number(number >> 23n) + 1314220021721;
  }
  return time > Date.UTC(2011, 0) && time < Date.now() + 86400000 ? time : null;
}

function imageOf(card) {
  const image = card.querySelector("img");
  if (image) return image.currentSrc || image.src;
  const painted = card.querySelector('[style*="background-image"]');
  return painted?.style.backgroundImage.match(/url\(["']?(.+?)["']?\)/)?.[1] ?? "";
}

// Encosta os selos no canto pela medida, sem tocar no estilo do site: mudar a posição do link faz o TikTok esconder a capa.
function pinMarks(marks) {
  marks.map((mark) => {
    const card = mark.parentElement.getBoundingClientRect();
    const now = mark.getBoundingClientRect();
    return [mark, card.left + 8 - now.left, card.top + 8 - now.top];
  }).forEach(([mark, x, y]) => {
    if (Math.abs(x) < 1 && Math.abs(y) < 1) return;
    mark.style.left = parseFloat(mark.style.left) + x + "px";
    mark.style.top = parseFloat(mark.style.top) + y + "px";
  });
}

// Vídeos do próprio perfil que estão agora na página. Republicados e sugeridos, de outros autores, ficam de fora.
function readVideos(profile) {
  const tiktok = profile.site === "tiktok";
  const pattern = tiktok ? /^\/@([\w.-]+)\/video\/(\d{15,22})\/?$/ : /^\/(?:([\w.]+)\/)?reel\/([\w-]{5,30})\/?$/;
  const videos = [];
  for (const card of document.querySelectorAll(tiktok ? 'a[href*="/video/"]' : 'a[href*="/reel/"]')) {
    const found = new URL(card.href).pathname.match(pattern);
    if (!found || (found[1] && found[1].toLowerCase() !== profile.owner)) continue;
    videos.push({ id: found[2], card, link: card.href, views: viewsOf(card, profile.sure), image: imageOf(card), at: postedAt(profile.site, found[2]) });
  }
  return videos;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Cada vídeo é comparado com os 31 mais próximos na data: num perfil que cresceu, os antigos não distorcem os novos.
function rankVideos(videos) {
  const recent = [...videos].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const size = Math.min(31, recent.length);
  return recent.map((video, index) => {
    const start = Math.min(Math.max(0, index - 15), recent.length - size);
    const usual = median(recent.slice(start, start + size).map((item) => item.views));
    return { ...video, usual, times: video.views / Math.max(1, usual) };
  });
}

function formatTimes(times) {
  // Para baixo: um vídeo de 2,96x não pode aparecer como 3x e ficar fora do filtro de 3x.
  return (times >= 10 ? Math.floor(times) : Math.floor(times * 10) / 10).toLocaleString("pt-BR") + "x";
}
function formatViews(views) {
  return new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 }).format(views);
}
function formatAge(at) {
  const days = Math.max(0, Math.floor((Date.now() - at) / 86400000));
  if (days < 1) return "hoje";
  const [amount, unit] = days < 30 ? [days, "day"] : days < 365 ? [Math.floor(days / 30), "month"] : [Math.floor(days / 365), "year"];
  return new Intl.RelativeTimeFormat("pt-BR").format(-amount, unit);
}

function openTrending() {
  if (window.avancaAlta) return;
  window.avancaSelecao?.stop();
  const ENOUGH = 8; // com menos vídeos que isto não dá para saber o normal do perfil
  const seen = new Map();
  const chosen = new Set();
  const sent = new Set();
  const rows = new Map();
  let profile = null;
  let unreadable = 0;
  let limit = 3;
  let ranked = [];

  const make = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  };
  const button = (text, className, action) => {
    const element = make("button", className, text);
    element.type = "button";
    element.addEventListener("click", action);
    return element;
  };

  // A página não alcança o painel, nem o estilo dele a página.
  const host = make("div");
  host.id = "avanca-em-alta";
  const shadow = host.attachShadow({ mode: "open" });
  const style = new CSSStyleSheet();
  style.replaceSync(`
    :host { all: initial; }
    * { box-sizing: border-box; margin: 0; font-family: system-ui, sans-serif; }
    [hidden] { display: none !important; }
    section { position: fixed; z-index: 2147483646; top: 16px; right: 16px; max-height: calc(100vh - 112px); width: min(350px, calc(100vw - 32px)); display: flex; flex-direction: column; gap: 12px; padding: 16px; border: 1px solid #ffffff2e; border-radius: 16px; background: #111214; color: #f5f5f6; font-size: 13px; line-height: 1.45; box-shadow: 0 16px 48px #000a; }
    header, footer, .limits { display: flex; align-items: center; gap: 8px; }
    header { justify-content: space-between; }
    h2 { font-size: 16px; font-weight: 650; }
    p { color: #a9abb2; white-space: pre-line; overflow-wrap: anywhere; }
    button { cursor: pointer; border: 1px solid #ffffff2e; border-radius: 9px; padding: 7px 12px; background: transparent; color: #f5f5f6; font-size: 13px; font-weight: 600; }
    button:hover:not(:disabled) { background: #ffffff14; }
    button:disabled { cursor: default; opacity: .45; }
    button.main, button.main:hover:not(:disabled), .limits button[aria-pressed="true"] { background: #f5f5f6; color: #111214; }
    button:focus-visible, a:focus-visible, input:focus-visible { outline: 2px solid #6ea8fe; outline-offset: 2px; }
    .close { padding: 4px 10px; font-size: 16px; line-height: 1.2; }
    .limits button { flex: 1; padding: 6px 0; }
    ul { min-height: 0; overflow-y: auto; overscroll-behavior: contain; list-style: none; padding: 0; }
    li { display: flex; align-items: center; gap: 8px; border-radius: 10px; }
    li:hover { background: #ffffff0d; }
    label { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; padding: 6px; cursor: pointer; }
    input { width: 17px; height: 17px; flex: none; accent-color: #059669; }
    img, .blank { width: 42px; height: 56px; flex: none; border-radius: 7px; object-fit: cover; background: #26272b; }
    b { display: block; font-size: 15px; }
    li small { color: #a9abb2; font-size: 12px; }
    a { flex: none; padding: 8px; color: #a9abb2; font-size: 12px; }
    footer button { flex: 1; }
    footer .main { flex: 1.4; }
  `);
  shadow.adoptedStyleSheets = [style];

  const panel = make("section");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Vídeos em alta");
  const summary = make("p");
  const limits = make("div", "limits");
  limits.setAttribute("role", "group");
  limits.setAttribute("aria-label", "Quantas vezes acima do normal");
  for (const value of [2, 3, 5, 10]) {
    const choice = button(value + "x+", "", () => { limit = value; paint(); });
    choice.dataset.limit = value;
    choice.title = "Mostrar vídeos com " + value + " vezes o normal ou mais";
    limits.append(choice);
  }
  const list = make("ul");
  const hint = make("p");
  hint.setAttribute("role", "status");
  const reels = button("Abrir a aba Reels", "main", () => {
    const address = "/" + profile.owner + "/reels/";
    // Pelo link do próprio site a página não recarrega e o painel continua aberto.
    const tab = [...document.querySelectorAll('a[href$="/reels/"]')].find((link) => new URL(link.href).pathname.toLowerCase() === address);
    if (tab) tab.click();
    else location.assign(address);
  });
  const folder = avancaPasta();
  const all = button("Marcar todos", "", () => {
    const open = shown().filter((video) => !sent.has(video.id));
    const every = open.every((video) => chosen.has(video.id));
    open.forEach((video) => (every ? chosen.delete(video.id) : chosen.add(video.id)));
    paint();
  });
  const send = button("Enviar", "main", async () => {
    const picked = ranked.filter((video) => chosen.has(video.id));
    try {
      await chrome.runtime.sendMessage({ type: "lote", links: picked.map((video) => video.link), folder: folder.value() });
    } catch {
      // A extensão foi atualizada com esta página aberta.
      hint.textContent = "Não foi possível enviar. Atualize a página e abra os vídeos em alta de novo.";
      return;
    }
    picked.forEach((video) => { sent.add(video.id); chosen.delete(video.id); });
    paint();
  });
  const header = make("header");
  const close = button("×", "close", () => stop());
  close.setAttribute("aria-label", "Fechar vídeos em alta");
  header.append(make("h2", "", "Vídeos em alta"), close);
  const footer = make("footer");
  footer.append(all, send);
  panel.append(header, summary, limits, list, hint, reels, folder.element, footer);
  shadow.append(panel);

  const shown = () => ranked.filter((video) => video.times >= limit).sort((a, b) => b.times - a.times).slice(0, 100);

  function rowOf(video) {
    let row = rows.get(video.id);
    if (!row) {
      row = make("li");
      const label = make("label");
      const box = make("input");
      box.type = "checkbox";
      box.addEventListener("change", () => { if (box.checked) chosen.add(video.id); else chosen.delete(video.id); paint(); });
      const picture = make(video.image ? "img" : "span", video.image ? "" : "blank");
      if (video.image) { picture.src = video.image; picture.alt = ""; }
      const text = make("span");
      text.append(make("b"), make("small"));
      label.append(box, picture, text);
      const link = make("a", "", "Abrir");
      Object.assign(link, { href: video.link, target: "_blank", rel: "noopener" });
      row.append(label, link);
      rows.set(video.id, row);
    }
    const box = row.querySelector("input");
    box.checked = chosen.has(video.id);
    box.disabled = sent.has(video.id);
    row.querySelector("b").textContent = formatTimes(video.times) + " o normal";
    row.querySelector("small").textContent = sent.has(video.id) ? "Enviado para a fila"
      : formatViews(video.views) + " views" + (video.at ? " · " + formatAge(video.at) : "");
    row.title = "Normal na época: " + formatViews(video.usual) + " views";
    return row;
  }

  function paint() {
    const ready = seen.size >= ENOUGH;
    ranked = ready ? rankVideos(seen.values()) : [];
    const visible = shown();
    const order = visible.map(rowOf);
    // Só mexe na lista quando ela muda, para não perder a posição de quem está rolando.
    if (order.length !== list.children.length || order.some((row, index) => list.children[index] !== row)) list.replaceChildren(...order);
    for (const choice of limits.children) choice.setAttribute("aria-pressed", String(Number(choice.dataset.limit) === limit));
    summary.textContent = "@" + profile.owner + " · " + (seen.size === 1 ? "1 vídeo lido" : seen.size + " vídeos lidos")
      + (ready ? "\nNormal deste perfil: " + formatViews(ranked[0].usual) + " views" : "");
    const needsReels = profile.site === "instagram" && !profile.sure && !ready;
    const open = visible.filter((video) => !sent.has(video.id));
    const picked = ranked.filter((video) => chosen.has(video.id)).length;
    limits.hidden = list.hidden = footer.hidden = folder.element.hidden = !ready;
    reels.hidden = !needsReels;
    const best = ready ? Math.max(...ranked.map((video) => video.times)) : 0;
    hint.textContent = needsReels ? "O Instagram mostra as visualizações na aba Reels do perfil."
      : !ready && unreadable >= ENOUGH ? "Não consegui ler as visualizações nesta página. O site pode ter mudado. A marcação normal continua funcionando."
      : !ready ? "Role a página. Preciso de pelo menos " + ENOUGH + " vídeos para saber o normal deste perfil."
      : !visible.length ? "Nenhum vídeo chegou a " + limit + "x. O mais alto fez " + formatTimes(best) + ". Role a página para ler mais."
      : "Role a página para ler mais vídeos.";
    all.disabled = !open.length;
    all.textContent = open.length && open.every((video) => chosen.has(video.id)) ? "Desmarcar" : "Marcar todos";
    send.disabled = !picked;
    send.textContent = picked ? "Enviar " + picked + " ao Fluxo" : "Enviar ao Fluxo";
    markCards();
  }

  // O mesmo número aparece em cima da miniatura, na própria página.
  function markCards() {
    const times = new Map(ranked.filter((video) => video.times >= limit).map((video) => [video.id, formatTimes(video.times)]));
    const marks = [];
    for (const { id, card } of current) {
      // Até a 1.6.1 a extensão deixava esta posição no link, e a capa continuava escondida até atualizar a página.
      if (card.style.position === "relative") card.style.position = "";
      const box = card.getBoundingClientRect();
      const text = box.width > 60 && box.height > 60 ? times.get(id) : undefined;
      let mark = card.querySelector(":scope > .avanca-alta");
      if (!text) { mark?.remove(); continue; }
      if (!mark) {
        mark = make("span", "avanca-alta");
        mark.style.cssText = "position:absolute;top:8px;left:8px;padding:3px 9px;border-radius:99px;background:#059669;color:#fff;font:700 13px/1.4 system-ui,sans-serif;z-index:5;pointer-events:none";
        card.append(mark);
      }
      // Só muda o texto quando precisa: cada mudança volta a acordar o observador.
      if (mark.textContent !== text) mark.textContent = text;
      marks.push(mark);
    }
    pinMarks(marks);
  }

  let current = [];
  function read() {
    const now = profileOf(location.href);
    // Com um vídeo aberto por cima, o endereço muda: o que já foi lido continua valendo.
    if (!now) return;
    if (now.site !== profile?.site || now.owner !== profile.owner) {
      seen.clear(); chosen.clear(); rows.clear();
    }
    profile = now;
    current = readVideos(profile);
    unreadable = current.filter((video) => video.views === null).length;
    for (const { card, ...video } of current) if (video.views !== null) seen.set(video.id, video);
    paint();
  }

  let again;
  const later = () => { clearTimeout(again); again = setTimeout(read, 300); };
  const observer = new MutationObserver(later);
  const escape = (event) => { if (event.key === "Escape") stop(); };
  function stop() {
    folder.stop();
    observer.disconnect();
    clearTimeout(again);
    window.removeEventListener("keydown", escape, true);
    window.removeEventListener("resize", later);
    document.querySelectorAll(".avanca-alta").forEach((mark) => mark.remove());
    host.remove();
    delete window.avancaAlta;
  }

  read();
  if (!profile) return folder.stop();
  document.documentElement.append(host);
  window.addEventListener("keydown", escape, true);
  window.addEventListener("resize", later);
  observer.observe(document.body, { childList: true, subtree: true });
  window.avancaAlta = { stop };
}

openTrending();
