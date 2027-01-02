// Ponte entre o site (Baixar mídias e Minerar) e a extensão. Só conversa com a própria página.
const origin = location.origin;
let ready = false;
let idle;

const closeAfter = (ms) => {
  clearTimeout(idle);
  idle = setTimeout(() => ask({ type: "fechar" }), ms);
};
const ask = (message) => chrome.runtime.sendMessage(message).catch(() => undefined);
const forward = (items) => {
  if (!items?.length) return;
  clearTimeout(idle);
  for (const { id, link, folder } of items) window.postMessage({ source: "avanca-extensao", type: "link", id, link, folder }, origin);
};

ask({ type: "site" }).then((reply) => {
  if (reply?.idle) closeAfter(reply.idle);
  // Mesmo aberta só pelas pastas: um envio pode ter chegado enquanto a página carregava.
  if (reply?.pedido || reply?.idle) setTimeout(() => { if (!ready) ask({ type: "sem_resposta" }); }, 15000);
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "novos") forward(message.items);
  if (message?.type === "ocioso") closeAfter(message.after);
});

window.addEventListener("message", async (event) => {
  if (event.source !== window || event.origin !== origin || event.data?.source !== "avanca-site") return;
  if (event.data.type === "pronto") {
    ready = true;
    const reply = await ask({ type: "pronto" });
    forward(reply?.items);
  } else if (event.data.type === "resultado") {
    const { id, ok, message } = event.data;
    ask({ type: "resultado", id: typeof id === "string" ? id : undefined, ok: ok === true, message: String(message ?? "").slice(0, 200) });
  } else if (event.data.type === "pastas") {
    const { names, folder, kind } = event.data;
    ask({ type: "pastas", names, folder, kind });
  } else if (event.data.type === "oi") {
    window.postMessage({ source: "avanca-extensao", type: "versao", version: chrome.runtime?.getManifest?.().version }, origin);
  } else if (event.data.type === "ler") {
    const { id, what, word, username, pages, followers, similar } = event.data;
    // Com a extensão recarregada e esta página antiga, a chamada falha na hora.
    const answer = await Promise.resolve().then(() => chrome.runtime.sendMessage({ type: "ler", what, word, username, pages, followers, similar })).catch(() => undefined);
    window.postMessage({ source: "avanca-extensao", type: "lido", id, answer: answer ?? { stop: "reload" } }, origin);
  } else if (event.data.type === "ler_fim") {
    Promise.resolve().then(() => chrome.runtime.sendMessage({ type: "ler_fim" })).catch(() => {});
  }
});
