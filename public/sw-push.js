// Only shows the notices of the site. It never intercepts pages or keeps copies of them.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let notice = {};
  try { notice = event.data.json(); } catch { /* the phone still has to show something */ }
  event.waitUntil(self.registration.showNotification(notice.title || "Avança", {
    body: notice.body || "Abra o site para ver o que mudou.",
    icon: "/branding/pwa-icon-192.png?v=2",
    lang: "pt-BR",
    data: { url: notice.url },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const asked = event.notification.data && event.notification.data.url;
  const url = typeof asked === "string" && /^\/(?!\/)/.test(asked) ? asked : "/avanca/alertas";
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find((client) => new URL(client.url).pathname.startsWith("/avanca"));
    if (!open) return self.clients.openWindow(url);
    // The page changes screen by itself, without reloading what is being done in it.
    open.postMessage({ type: "avanca:open", url });
    return open.focus();
  })());
});
