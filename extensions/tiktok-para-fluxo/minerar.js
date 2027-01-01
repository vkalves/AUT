// Minerar: procura vídeos por palavra e lê as publicações recentes de quem posta sobre o assunto,
// na página do Instagram e com o login que já está aberto nela.
// Só consulta; não curte, não segue e não guarda nada. Quem controla o ritmo e os limites é o background.js.
// No topo só há funções, porque o arquivo entra de novo na mesma página a cada leitura.

// Endereço de capa que cabe num cartão: a menor versão com pelo menos 320 px de largura.
function avancaCapa(media) {
  const images = (media.image_versions2?.candidates ?? []).filter((image) => typeof image?.url === "string");
  const sized = images.filter((image) => image.width >= 320).sort((a, b) => a.width - b.width);
  return (sized[0] ?? images[0])?.url ?? (typeof media.display_uri === "string" ? media.display_uri : "");
}

// Nem toda resposta diz o tipo e a data; o número da publicação guarda o momento em que ela foi criada.
function avancaTipo(media) {
  const kind = { 1: "photo", 2: "reel", 8: "carousel" }[media?.media_type];
  if (kind) return kind;
  if (media?.video_versions?.length || media?.product_type === "clips" || /VideoMedia$/.test(media?.__typename ?? "")) return "reel";
  return media?.carousel_media?.length ? "carousel" : undefined;
}
function avancaData(media) {
  if (media?.taken_at > 0) return Math.floor(media.taken_at);
  const id = /^\d{15,20}/.exec(String(media?.pk ?? media?.id ?? ""))?.[0];
  return id ? Math.floor(Number((BigInt(id) >> 23n) + 1314220021721n) / 1000) : 0;
}

// Uma publicação na forma que a Avança guarda. null para o que não tem código, data ou formato conhecido.
function avancaPost(media) {
  const kind = avancaTipo(media), taken = avancaData(media);
  if (!kind || typeof media.code !== "string" || !taken) return null;
  const count = (value) => (Number.isFinite(value) && value >= 0 ? value : null);
  const music = media.clips_metadata?.music_info?.music_asset_info;
  const sound = media.clips_metadata?.original_sound_info;
  const people = [media.user, ...(media.coauthor_producers ?? []), ...(media.usertags?.in ?? []).map((tag) => tag?.user)]
    .filter((person) => person && person.is_private !== true).map((person) => person.username);
  const caption = String(media.caption?.text ?? "");
  // O ponto no fim de "@perfil." é da frase, não do nome.
  const mentions = [...caption.matchAll(/(?:^|[^\w.@])@([\w.]{1,30})/g)].map((found) => found[1].replace(/\.+$/, ""));
  return {
    code: media.code,
    kind,
    taken_at: taken,
    // Várias respostas mandam 0 quando não informam as visualizações.
    views: [media.play_count, media.ig_play_count, media.view_count].find((value) => value > 0) ?? null,
    likes: media.like_and_view_counts_disabled ? null : count(media.like_count),
    comments: count(media.comment_count),
    seconds: media.video_duration > 0 ? Math.round(media.video_duration) : null,
    slides: kind === "carousel" ? count(media.carousel_media_count ?? media.carousel_media?.length) : null,
    caption: caption.slice(0, 600),
    thumb: avancaCapa(media.image_versions2 || media.display_uri ? media : media.carousel_media?.[0] ?? media),
    music_id: String(music?.audio_cluster_id ?? sound?.audio_asset_id ?? ""),
    music: String(music?.title ?? sound?.original_audio_title ?? ""),
    artist: String(music?.display_artist ?? sound?.ig_artist?.username ?? ""),
    partners: [...new Set([...people, ...mentions].filter((name) => typeof name === "string" && name).map((name) => name.toLowerCase()))],
  };
}

// As publicações e os autores que aparecem em qualquer ponto de uma resposta. O Instagram muda o desenho das
// respostas com frequência; os nomes dentro de cada publicação mudam bem menos.
function avancaAchar(answer, posts, people) {
  const walk = (value, depth) => {
    if (!value || typeof value !== "object" || depth > 45) return;
    const author = Array.isArray(value) ? undefined : value.user ?? value.owner;
    if (typeof value.code === "string" && author?.username) {
      const post = avancaPost({ ...value, user: author });
      if (post && author.is_private !== true) {
        const username = author.username.toLowerCase();
        posts.set(post.code, { ...post, username });
        people.set(username, {
          username, full_name: String(author.full_name ?? ""), avatar: String(author.profile_pic_url ?? ""), verified: author.is_verified === true,
        });
      }
      return;
    }
    for (const child of Object.values(value)) walk(child, depth + 1);
  };
  walk(answer, 0);
}

// Os dados que o Instagram já deixa prontos dentro de uma página.
function avancaDaPagina(html, posts, people) {
  for (const [, text] of html.matchAll(/<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) {
    if (!text.includes('"code"')) continue;
    try { avancaAchar(JSON.parse(text), posts, people); } catch { /* outro tipo de dado */ }
  }
}

// Pedido de pausa ou de confirmação da conta: insistir é o que faz o Instagram limitar o login.
function avancaParada(reason) {
  return Object.assign(new Error(reason), { stop: reason });
}

// Uma consulta à API da própria página. Devolve { status, answer }; para tudo quando o Instagram pede.
async function avancaPedir(path, form) {
  const signedIn = /(^|; )ds_user_id=\d/.test(document.cookie);
  const response = await fetch("https://www.instagram.com/api/v1/" + path, {
    method: form ? "POST" : "GET",
    credentials: "include",
    signal: AbortSignal.timeout(12000),
    headers: {
      "x-ig-app-id": "936619743392459",
      "x-asbd-id": "129477",
      "x-requested-with": "XMLHttpRequest",
      "x-csrftoken": document.cookie.match(/csrftoken=([^;]+)/)?.[1] ?? "",
      ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    ...(form ? { body: new URLSearchParams(form).toString() } : {}),
  });
  const text = await response.text();
  let answer = null;
  try { answer = JSON.parse(text); } catch { /* uma página em vez de dados */ }
  if (response.status === 429 || response.redirected && /\/(accounts|challenge|checkpoint)\//.test(response.url)
    || /login_required|checkpoint|challenge|feedback_required|wait a few minutes/i.test(answer?.message ?? "")) {
    throw avancaParada(signedIn ? "pause" : "login");
  }
  return { status: response.status, answer, signedIn };
}

// Procura uma palavra. O Instagram tem mais de um caminho para a mesma busca e troca um pelo outro de tempos em
// tempos: os dois primeiros se completam (destaques e hashtag) e os seguintes só entram se eles não trouxerem nada.
async function avancaBuscar(word, { wait }) {
  const posts = new Map(), people = new Map(), tried = [];
  const pause = () => new Promise((resolve) => setTimeout(resolve, wait + Math.random() * wait));
  const query = encodeURIComponent(word), tag = encodeURIComponent(word.replace(/[^\p{L}\p{N}_]/gu, ""));
  const page = async (path, credentials) => {
    const response = await fetch("https://www.instagram.com/" + path, { credentials, signal: AbortSignal.timeout(15000) });
    if (response.ok) avancaDaPagina(await response.text(), posts, people);
    return response.status;
  };
  const routes = [
    ["busca", true, async () => {
      const first = await avancaPedir("fbsearch/web/top_serp/?enable_metadata=true&query=" + query);
      avancaAchar(first.answer, posts, people);
      const grid = first.answer?.media_grid ?? first.answer;
      if (posts.size && grid?.next_max_id) {
        await pause();
        const more = await avancaPedir("fbsearch/web/top_serp/?enable_metadata=true&query=" + query + "&next_max_id=" + encodeURIComponent(grid.next_max_id)
          + "&rank_token=" + encodeURIComponent(grid.rank_token ?? first.answer.rank_token ?? ""));
        avancaAchar(more.answer, posts, people);
      }
      return first.status;
    }],
    ["hashtag", true, async () => {
      const found = await avancaPedir("tags/web_info/?tag_name=" + tag);
      avancaAchar(found.answer, posts, people);
      return found.status;
    }],
    ["pagina", false, () => page("explore/search/keyword/?q=" + query, "include")],
    // Página aberta a todos, sem o login: traz menos e deixa de fora muitas palavras.
    ["popular", false, () => page("popular/" + encodeURIComponent(word.replace(/\s+/g, "-")) + "/", "omit")],
  ];
  try {
    for (const [name, always, run] of routes) {
      if (!always && posts.size) break;
      if (tried.length) await pause();
      const before = posts.size;
      let status;
      try { status = await run(); } catch (error) { if (error.stop) throw error; status = "erro"; }
      tried.push(name + " " + status + " " + (posts.size - before));
    }
  } catch (error) {
    return { posts: [...posts.values()], people: [...people.values()], tried, stop: error.stop ?? "unavailable" };
  }
  return { posts: [...posts.values()], people: [...people.values()], tried };
}

// O Explorar deste login: serve quando ele já mostra o nicho.
async function avancaExplorar({ wait }) {
  const posts = new Map(), people = new Map();
  try {
    let cursor = "0";
    for (let page = 0; page < 3 && cursor; page++) {
      if (page) await new Promise((resolve) => setTimeout(resolve, wait + Math.random() * wait));
      const { answer } = await avancaPedir("discover/web/explore_grid/?include_fixed_destinations=true&is_nonpersonalized_explore=false&is_prefetch=false"
        + "&module=explore_popular&omit_cover_media=false&max_id=" + encodeURIComponent(cursor));
      avancaAchar(answer, posts, people);
      cursor = answer?.more_available && answer.next_max_id ? String(answer.next_max_id) : "";
    }
    return { posts: [...posts.values()], people: [...people.values()] };
  } catch (error) {
    return { posts: [...posts.values()], people: [...people.values()], stop: error.stop ?? "unavailable" };
  }
}

// O que a página de busca recebeu enquanto abria (captura.js) e o que já veio dentro dela.
function avancaColher() {
  const posts = new Map(), people = new Map();
  for (const text of globalThis.avancaCaptura ?? []) {
    for (const line of text.replace(/^for \(;;\);/, "").split("\n")) {
      try { avancaAchar(JSON.parse(line), posts, people); } catch { /* resposta que não é JSON */ }
    }
  }
  avancaDaPagina(document.documentElement.innerHTML, posts, people);
  return { posts: [...posts.values()], people: [...people.values()] };
}

// Devolve { profile, posts }, { problem } quando o perfil não pode ser lido, ou { stop } quando é preciso parar tudo.
// Com "similar", traz também os perfis públicos que o Instagram considera parecidos.
async function avancaLerPerfil(username, { pages, followers, similar, wait }) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, wait + Math.random() * wait));
  // Aqui o endereço é conhecido: uma recusa é do login, não do caminho.
  async function ask(path, form) {
    const { status, answer, signedIn } = await avancaPedir(path, form);
    if (status === 401 || status === 403) throw avancaParada(signedIn ? "pause" : "login");
    if (status === 404) return signedIn ? null : Promise.reject(avancaParada("login"));
    if (status < 200 || status > 299 || !answer) throw new Error("unavailable");
    return answer;
  }

  try {
    const medias = new Map();
    let person = null, cursor = "";
    for (let page = 0; page < pages; page++) {
      if (page) await pause();
      const answer = await ask("feed/user/" + encodeURIComponent(username) + "/username/?count=33" + (cursor ? "&max_id=" + encodeURIComponent(cursor) : ""));
      if (!answer) return { problem: "missing" };
      if (!Array.isArray(answer.items)) return { problem: "changed" };
      person ??= answer.user ?? null;
      for (const media of answer.items) medias.set(media.code, media);
      cursor = answer.more_available ? String(answer.next_max_id ?? "") : "";
      if (!cursor) break;
    }
    const mine = (media) => !media.user?.username || media.user.username.toLowerCase() === username;
    person = { ...[...medias.values()].find((media) => media.user && mine(media))?.user, ...person };
    // Mesmo que este login siga o perfil, o que é privado não sai daqui.
    if (person.is_private === true) return { problem: "private" };
    const id = String(person.pk ?? person.id ?? "");

    // O que vem depois só completa a leitura: uma falha aqui não perde o que já foi lido.
    let stop;
    const extra = async (task) => {
      if (stop || !/^\d+$/.test(id)) return;
      try { await pause(); await task(); } catch (error) { stop = error.stop; }
    };
    if (followers) await extra(async () => {
      const info = (await ask("users/" + id + "/info/"))?.user;
      if (info) person = { ...person, ...info };
    });
    const unseen = () => [...medias.values()].some((media) => media.media_type === 2 && avancaPost(media)?.views === null);
    if (unseen()) await extra(async () => {
      const answer = await ask("clips/user/", { target_user_id: id, page_size: "24", include_feed_video: "true" });
      for (const { media } of answer?.items ?? []) {
        if (media?.code) medias.set(media.code, { ...medias.get(media.code), ...media });
      }
    });
    let people = [];
    if (similar) await extra(async () => {
      const users = (await avancaPedir("discover/chaining/?target_id=" + id)).answer?.users;
      people = (Array.isArray(users) ? users : []).filter((user) => user?.username && user.is_private !== true).slice(0, 30).map((user) => ({
        username: user.username.toLowerCase(), full_name: String(user.full_name ?? ""), avatar: String(user.profile_pic_url ?? ""), verified: user.is_verified === true,
      }));
    });
    if (person.is_private === true) return { problem: "private" };
    return {
      profile: {
        full_name: String(person.full_name ?? ""),
        bio: String(person.biography ?? "").slice(0, 300),
        avatar: String(person.profile_pic_url ?? ""),
        verified: person.is_verified === true,
        ...(Number.isFinite(person.follower_count) ? { followers: person.follower_count } : {}),
      },
      posts: [...medias.values()].filter(mine).map(avancaPost).filter(Boolean),
      ...(people.length ? { people } : {}),
      ...(stop ? { stop } : {}),
    };
  } catch (error) {
    return { stop: error.stop ?? "unavailable" };
  }
}
