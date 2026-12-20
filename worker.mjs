import { downloadTikTok } from "./src/features/media-download/worker.ts";

const DEFAULT_API_BASE_URL = "https://u1qlecg8vl.execute-api.us-east-2.amazonaws.com";
const DEFAULT_CLIENT_KEY = "5vv5jjam04u8kqbfn9c4guhjv6";
const MAX_MEDIA_BYTES = 4 * 1024 * 1024;

function apiBaseUrl(env) {
  return String(
    env.VITE_AWS_API_URL ||
      env.AWS_API_URL ||
      env.VITE_SUPABASE_URL ||
      env.SUPABASE_URL ||
      DEFAULT_API_BASE_URL,
  ).replace(/\/+$/, "");
}

function apiClientKey(env) {
  return String(
    env.VITE_AWS_CLIENT_KEY ||
      env.VITE_AWS_COGNITO_CLIENT_ID ||
      env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      env.SUPABASE_ANON_KEY ||
      DEFAULT_CLIENT_KEY,
  );
}

function storageProvider(env) {
  return String(env.VITE_STORAGE_PROVIDER || "aws").toLowerCase();
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function publicFileUrl(env, storagePath) {
  const base = apiBaseUrl(env);
  return storageProvider(env) !== "supabase"
    ? `${base}/functions/v1/s3-storage?${new URLSearchParams({ bucket: "media", path: storagePath })}`
    : `${base}/storage/v1/object/public/media/${storagePath}`;
}

function isVideo(mime) {
  return String(mime).startsWith("video/");
}

function renderItem(env, item) {
  const url = publicFileUrl(env, item.storage_path);
  const name = escapeHtml(item.name || "arquivo");
  const safeUrl = escapeHtml(url);
  const media = isVideo(item.mime_type)
    ? `<video src="${safeUrl}" controls playsinline preload="metadata" style="width:100%;height:100%;object-fit:cover;background:#000"></video>`
    : `<img src="${safeUrl}" alt="${name}" style="width:100%;height:100%;object-fit:cover">`;
  return `\n    <article class="file">\n      <div class="thumb">${media}</div>\n      <p class="name">${name}</p>\n      <a href="${safeUrl}" target="_blank" rel="noopener noreferrer">Abrir</a>\n    </article>`;
}

function renderCard(env, title, items) {
  const list = Array.isArray(items) ? items : [];
  const body = list.length
    ? `<div class="grid">${list.map((item) => renderItem(env, item)).join("")}</div>`
    : `<p class="empty">Nenhum arquivo</p>`;
  return `<section class="card"><h2>${title}</h2>${body}</section>`;
}

function mediaPageHtml(env, rows) {
  const referencias = rows.filter((row) => row && row.card === "referencias");
  const originais = rows.filter((row) => row && row.card === "original");
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Referências e Original</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin:0; font-family: Inter, system-ui, sans-serif; background:#08090b; color:#eef1f5; }
    header { background:linear-gradient(120deg,#232a34,#101318); border-bottom:1px solid #667386; padding:16px 24px; font-weight:700; letter-spacing:.04em; }
    main { max-width:72rem; margin:0 auto; padding:24px; }
    h1 { font-size:1.5rem; margin:0; }
    .sub { color:#888; font-size:.875rem; margin:8px 0 24px; }
    .cards { display:grid; grid-template-columns:1fr; gap:16px; }
    @media (min-width:1024px) { .cards { grid-template-columns:1fr 1fr; } }
    .card { background:linear-gradient(145deg,#242a33,#101318); box-shadow:inset 0 1px 0 #ffffff16; border:1px solid #454f5e; border-radius:10px; padding:20px; }
    h2 { font-size:.875rem; margin:0 0 16px; }
    .grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
    @media (min-width:640px) { .grid { grid-template-columns:repeat(3,minmax(0,1fr)); } }
    .file { border:1px solid #292929; background:#1a1a1a; border-radius:8px; overflow:hidden; }
    .thumb { aspect-ratio:1; background:#1a1a1a; }
    .name { margin:0; padding:6px 8px 0; font-size:11px; color:#888; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    a { display:inline-flex; margin:6px 8px 8px; font-size:11px; color:#fff; }
    .empty { color:#888; font-size:.875rem; text-align:center; padding:40px 0; }
  </style>
</head>
<body>
  <header>Avança</header>
  <main>
    <h1>Referências e Original</h1>
    <p class="sub">Somente visualização</p>
    <div class="cards">
      ${renderCard(env, "Referências", referencias)}
      ${renderCard(env, "Original", originais)}
    </div>
  </main>
</body>
</html>`;
}

async function handlePublicMedia(request, env) {
  const token = String(new URL(request.url).searchParams.get("token") || "").replace(
    /[^a-zA-Z0-9]/g,
    "",
  );
  if (!token) {
    return new Response("Link inválido ou indisponível.", {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  try {
    const base = apiBaseUrl(env);
    const key = apiClientKey(env);
    const response = await fetch(`${base}/rest/v1/rpc/get_public_media`, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_token: token }),
    });
    const payload = await response.json().catch(() => []);
    const rows = Array.isArray(payload) ? payload : [];
    return new Response(request.method === "HEAD" ? null : mediaPageHtml(env, rows), {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=30",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new Response("Link inválido ou indisponível.", {
      status: 500,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}

async function handleTiktokMedia(request, env) {
  const headers = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (!["GET", "HEAD"].includes(request.method)) {
    return new Response(null, { status: 405, headers });
  }

  const path = new URL(request.url).searchParams.get("path") || "";
  if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|webp)$/.test(path)) {
    return new Response(null, { status: 400, headers });
  }

  const base = apiBaseUrl(env);
  const useAws = storageProvider(env) !== "supabase";
  const upstreamUrl = useAws
    ? `${base}/functions/v1/s3-storage?${new URLSearchParams({ bucket: "tiktok-media", path })}`
    : `${base}/storage/v1/object/public/tiktok-media/${path}`;

  try {
    const upstream = await fetch(upstreamUrl, {
      redirect: useAws ? "follow" : "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!upstream.ok) {
      return new Response(null, { status: 404, headers });
    }
    const type = (upstream.headers.get("content-type") || "").split(";")[0];
    if (!["image/jpeg", "image/webp"].includes(type)) {
      return new Response(null, { status: 415, headers });
    }
    const bytes = new Uint8Array(await upstream.arrayBuffer());
    if (bytes.byteLength > MAX_MEDIA_BYTES) {
      return new Response(null, { status: 413, headers });
    }
    return new Response(request.method === "HEAD" ? null : bytes, {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": type,
        "Content-Length": String(bytes.byteLength),
      },
    });
  } catch {
    return new Response(null, { status: 502, headers });
  }
}

async function fetchAsset(env, request, targetPath) {
  const targetUrl = new URL(targetPath, request.url);
  return env.ASSETS.fetch(
    new Request(targetUrl.toString(), {
      method: request.method === "HEAD" ? "HEAD" : "GET",
      headers: request.headers,
    }),
  );
}

const MAX_RSS_BYTES = 2 * 1024 * 1024;
const PRIVATE_FEED_HOST_RE =
  /^(localhost|.*\.local|.*\.internal|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|\[?fe80:.*|\[?fc.*|\[?fd.*)$/i;

async function handleRssFeed(request) {
  const headers = {
    "Cache-Control": "public, max-age=180",
    "X-Content-Type-Options": "nosniff",
  };
  if (request.method !== "GET") {
    return new Response("Method not allowed", { status: 405, headers });
  }
  const raw = new URL(request.url).searchParams.get("url") || "";
  let target;
  try {
    target = new URL(raw);
  } catch {
    return new Response("Invalid feed URL", { status: 400, headers });
  }
  if (
    target.protocol !== "https:" ||
    target.username ||
    target.password ||
    !target.hostname ||
    PRIVATE_FEED_HOST_RE.test(target.hostname)
  ) {
    return new Response("Blocked feed URL", { status: 400, headers });
  }
  try {
    const upstream = await fetch(target.toString(), {
      headers: {
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1",
        "User-Agent": "AvancaFeedReader/1.0",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(10000),
    });
    if (!upstream.ok) {
      return new Response("Feed unavailable", { status: 502, headers });
    }
    const finalUrl = new URL(upstream.url || target.toString());
    if (finalUrl.protocol !== "https:" || PRIVATE_FEED_HOST_RE.test(finalUrl.hostname)) {
      return new Response("Blocked redirect", { status: 400, headers });
    }
    const bytes = await upstream.arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength > MAX_RSS_BYTES) {
      return new Response("Feed too large", { status: 413, headers });
    }
    return new Response(bytes, {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": "application/xml; charset=utf-8",
      },
    });
  } catch {
    return new Response("Feed timeout", { status: 504, headers });
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/download-tiktok") {
      return downloadTikTok(request, apiBaseUrl(env), apiClientKey(env));
    }

    if (pathname === "/api/rss-feed" || pathname === "/api/rss-feed/") {
      return handleRssFeed(request);
    }

    if (pathname === "/api/p" || pathname === "/api/p/") {
      return handlePublicMedia(request, env);
    }

    if (pathname === "/api/tiktok-media" || pathname === "/api/tiktok-media/") {
      return handleTiktokMedia(request, env);
    }

    if (pathname === "/extensions/storys-com-link.zip") {
      const response = await env.ASSETS.fetch(request);
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "no-store");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }

    const assetResponse = await env.ASSETS.fetch(request);
    if (
      assetResponse.status === 404 &&
      !pathname.startsWith("/api/") &&
      !/\.[a-z0-9]+$/i.test(pathname)
    ) {
      return fetchAsset(env, request, "/index.html");
    }

    return assetResponse;
  },
};
