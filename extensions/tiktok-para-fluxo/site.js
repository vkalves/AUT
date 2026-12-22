// Ponte entre a página Baixar mídias e a extensão. Só aceita mensagens da própria página.
const origin = location.origin;
let ready = false;

const ask = (message) => chrome.runtime.sendMessage(message).catch(() => undefined);

ask({ type: "site" }).then((reply) => {
  if (reply?.pedido) setTimeout(() => { if (!ready) ask({ type: "sem_resposta" }); }, 15000);
});

window.addEventListener("message", async (event) => {
  if (event.source !== window || event.origin !== origin || event.data?.source !== "avanca-site") return;
  if (event.data.type === "pronto") {
    ready = true;
    const reply = await ask({ type: "pronto" });
    if (reply?.link) window.postMessage({ source: "avanca-extensao", type: "tiktok", link: reply.link }, origin);
  } else if (event.data.type === "resultado") {
    ask({ type: "resultado", ok: event.data.ok === true, message: String(event.data.message ?? "").slice(0, 200) });
  }
});
