// Só entra na página de busca que a própria extensão abre, e só enquanto ela está aberta: guarda as respostas que o
// Instagram manda para montar a tela, para o minerar.js achar as publicações nelas.
(() => {
  if (window.avancaCaptura) return;
  const kept = window.avancaCaptura = [];
  const keep = (text) => { if (typeof text === "string" && text.includes('"code"') && kept.length < 60) kept.push(text); };
  const pageFetch = window.fetch;
  window.fetch = async (...args) => {
    const response = await pageFetch(...args);
    response.clone().text().then(keep, () => {});
    return response;
  };
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener("load", () => { if (!this.responseType || this.responseType === "text") keep(this.responseText); });
    return send.apply(this, args);
  };
})();
