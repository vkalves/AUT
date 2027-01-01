// Minerar: lê as publicações recentes de um perfil público, na aba do Instagram e com o login que já está aberto nela.
// Só consulta; não curte, não segue e não guarda nada. Quem controla o ritmo e os limites é o background.js.
// No topo só há funções, porque o arquivo entra de novo na mesma página a cada leitura.

// Endereço de capa que cabe num cartão: a menor versão com pelo menos 320 px de largura.
function avancaCapa(media) {
  const images = (media.image_versions2?.candidates ?? []).filter((image) => typeof image?.url === "string");
  const sized = images.filter((image) => image.width >= 320).sort((a, b) => a.width - b.width);
  return (sized[0] ?? images[0])?.url ?? "";
}

// Uma publicação na forma que a Avança guarda. null para o que não tem código, data ou formato conhecido.
function avancaPost(media) {
  const kind = { 1: "photo", 2: "reel", 8: "carousel" }[media?.media_type];
  if (!kind || typeof media.code !== "string" || !(media.taken_at > 0)) return null;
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
    taken_at: Math.floor(media.taken_at),
    // Várias respostas mandam 0 quando não informam as visualizações.
    views: [media.play_count, media.ig_play_count, media.view_count].find((value) => value > 0) ?? null,
    likes: media.like_and_view_counts_disabled ? null : count(media.like_count),
    comments: count(media.comment_count),
    seconds: media.video_duration > 0 ? Math.round(media.video_duration) : null,
    slides: kind === "carousel" ? count(media.carousel_media_count ?? media.carousel_media?.length) : null,
    caption: caption.slice(0, 600),
    thumb: avancaCapa(media.image_versions2 ? media : media.carousel_media?.[0] ?? media),
    music_id: String(music?.audio_cluster_id ?? sound?.audio_asset_id ?? ""),
    music: String(music?.title ?? sound?.original_audio_title ?? ""),
    artist: String(music?.display_artist ?? sound?.ig_artist?.username ?? ""),
    partners: [...new Set([...people, ...mentions].filter((name) => typeof name === "string" && name).map((name) => name.toLowerCase()))],
  };
}

// Devolve { profile, posts }, { problem } quando o perfil não pode ser lido, ou { stop } quando é preciso parar tudo.
async function avancaLerPerfil(username, { pages, followers, wait }) {
  class Stop extends Error {}
  const signedIn = /(^|; )ds_user_id=\d/.test(document.cookie);
  const pause = () => new Promise((resolve) => setTimeout(resolve, wait + Math.random() * wait));
  async function ask(path, form) {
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
    // Pedido de pausa ou de confirmação da conta: insistir é o que faz o Instagram limitar o login.
    if ([401, 403, 429].includes(response.status) || response.redirected && /\/(accounts|challenge|checkpoint)\//.test(response.url)
      || ["login_required", "checkpoint_required", "challenge_required", "feedback_required"].includes(answer?.message)) {
      throw new Stop(signedIn ? "pause" : "login");
    }
    if (response.status === 404) return null;
    if (!response.ok || !answer) throw new Error("unavailable");
    return answer;
  }

  try {
    const medias = new Map();
    let person = null, cursor = "";
    for (let page = 0; page < pages; page++) {
      if (page) await pause();
      const answer = await ask("feed/user/" + encodeURIComponent(username) + "/username/?count=33" + (cursor ? "&max_id=" + encodeURIComponent(cursor) : ""));
      // Sem login o Instagram também responde "não existe".
      if (!answer) return signedIn ? { problem: "missing" } : { stop: "login" };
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
      try { await pause(); await task(); } catch (error) { if (error instanceof Stop) stop = error.message; }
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
    if (person.is_private === true) return { problem: "private" };
    return {
      profile: {
        full_name: String(person.full_name ?? ""),
        avatar: String(person.profile_pic_url ?? ""),
        verified: person.is_verified === true,
        ...(Number.isFinite(person.follower_count) ? { followers: person.follower_count } : {}),
      },
      posts: [...medias.values()].filter(mine).map(avancaPost).filter(Boolean),
      ...(stop ? { stop } : {}),
    };
  } catch (error) {
    return { stop: error instanceof Stop ? error.message : "unavailable" };
  }
}
