// Ponte entre a página Baixar mídias e a extensão. Só conversa com a própria página.
const origin = location.origin;
let ready = false;
let idle;

const ask = (message) => chrome.runtime.sendMessage(message).catch(() => undefined);
const forward = (items) => {
  if (!items?.length) return;
  clearTimeout(idle);
  for (const { id, link } of items) window.postMessage({ source: "avanca-extensao", type: "tiktok", id, link }, origin);
};

ask({ type: "site" }).then((reply) => {
  if (reply?.pedido) setTimeout(() => { if (!ready) ask({ type: "sem_resposta" }); }, 15000);
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "novos") forward(message.items);
  if (message?.type === "ocioso") {
    clearTimeout(idle);
    idle = setTimeout(() => ask({ type: "fechar" }), message.after);
  }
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
  }
});
