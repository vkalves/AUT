// A pasta do Modo Fluxo que recebe o envio: a mesma escolha na marcação de vários e nos vídeos em alta.
// O site da Avança manda a lista para a extensão quando abre e quando uma pasta muda.
function avancaPasta() {
  const label = document.createElement("label");
  label.style.cssText = "display:flex;flex:none;align-items:center;gap:8px;padding:0;cursor:default;font:500 13px system-ui,sans-serif;color:#f5f5f6";
  const text = document.createElement("span");
  text.textContent = "Pasta";
  const select = document.createElement("select");
  select.style.cssText = "flex:1;min-width:0;max-width:200px;height:34px;padding:0 8px;border:1px solid #ffffff33;border-radius:9px;background:#1d1f23;color:#f5f5f6;color-scheme:dark;font:600 13px system-ui,sans-serif";
  select.append(new Option("Carregando pastas…", ""));
  select.disabled = true;
  label.append(text, select);

  const fill = ({ names, folder, kind }) => {
    const all = ["", ...names];
    // Com a lista já na tela, vale o que a pessoa escolheu; antes disso, a última pasta usada.
    const chosen = [...(select.disabled ? [] : [select.value]), folder, ""].find((name) => all.includes(name));
    select.replaceChildren(...all.map((name) => new Option(name || "Sem pasta", name)));
    select.value = chosen;
    select.disabled = false;
    text.textContent = kind === "stories" ? "Pasta (Stories)" : "Pasta";
  };
  const changed = (changes, area) => { if (area === "local" && changes.folders?.newValue) fill(changes.folders.newValue); };
  chrome.storage.onChanged.addListener(changed);
  chrome.storage.local.get("folders").then(({ folders }) => { if (folders) fill(folders); });
  const late = setTimeout(() => { if (select.disabled) select.options[0].textContent = "Entre na Avança para ver as pastas"; }, 20000);

  return {
    element: label,
    // Sem a lista, o site usa a pasta que já estava escolhida nele.
    value: () => (select.disabled ? undefined : select.value),
    stop: () => { clearTimeout(late); chrome.storage.onChanged.removeListener(changed); },
  };
}
