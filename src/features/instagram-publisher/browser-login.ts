type Browser = Pick<
  Window,
  | "open"
  | "location"
  | "matchMedia"
  | "screenX"
  | "screenY"
  | "outerWidth"
  | "outerHeight"
>;

const OAUTH_CHANNEL = "avanca-ig-oauth";
const OAUTH_STORAGE_KEY = "avanca:ig-oauth-event";

export type OAuthPopupEvent = {
  id: string;
  username?: string;
  close?: boolean;
  ts: number;
};

let activeOAuthPopup: Window | null = null;

export function isAuxiliaryPopupWindow(win: Window = window): boolean {
  try {
    if (win.name === "instagram_oauth") return true;
    const bar = (win as Window & { menubar?: { visible?: boolean } }).menubar;
    if (bar && typeof bar.visible === "boolean" && bar.visible === false) {
      return true;
    }
  } catch {
    /* ignore restricted window properties */
  }
  return false;
}

export function closeActiveOAuthPopup() {
  if (activeOAuthPopup && !activeOAuthPopup.closed) {
    try {
      activeOAuthPopup.close();
    } catch {
      /* ignore cross-origin or detached window errors */
    }
  }
  activeOAuthPopup = null;
}

export function notifyOAuthPopupFinished(payload: {
  username?: string;
  close?: boolean;
}) {
  const event: OAuthPopupEvent = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    username: payload.username,
    close: payload.close,
    ts: Date.now(),
  };
  try {
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(OAUTH_CHANNEL);
      channel.postMessage(event);
      channel.close();
    }
  } catch {
    /* BroadcastChannel unavailable */
  }
  try {
    localStorage.setItem(OAUTH_STORAGE_KEY, JSON.stringify(event));
  } catch {
    /* localStorage unavailable */
  }
}

export function subscribeOAuthPopupFinished(
  onEvent: (event: OAuthPopupEvent) => void,
): () => void {
  const seen = new Set<string>();
  const handle = (raw: unknown) => {
    if (!raw || typeof raw !== "object") return;
    const evt = raw as Partial<OAuthPopupEvent>;
    if (typeof evt.id !== "string" || seen.has(evt.id)) return;
    seen.add(evt.id);
    onEvent({
      id: evt.id,
      username: typeof evt.username === "string" ? evt.username : undefined,
      close: Boolean(evt.close),
      ts: typeof evt.ts === "number" ? evt.ts : Date.now(),
    });
  };

  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(OAUTH_CHANNEL);
      channel.onmessage = (msg) => handle(msg.data);
    }
  } catch {
    channel = null;
  }

  const onStorage = (e: StorageEvent) => {
    if (e.key !== OAUTH_STORAGE_KEY || !e.newValue) return;
    try {
      handle(JSON.parse(e.newValue));
    } catch {
      /* malformed payload */
    }
  };
  window.addEventListener("storage", onStorage);

  return () => {
    window.removeEventListener("storage", onStorage);
    try {
      channel?.close();
    } catch {
      /* ignore */
    }
  };
}

/** Keep mobile authorization in its originating tab. Reserve desktop popups on the click gesture. */
export async function openBrowserLogin(
  createInvite: () => Promise<string>,
  browser: Browser = window,
): Promise<"same-tab" | "popup"> {
  const sameTab = browser.matchMedia(
    "(max-width: 767px), (pointer: coarse)",
  ).matches;
  let popup: Window | null = null;
  if (!sameTab) {
    const width = 600,
      height = 750;
    const left =
      browser.screenX + Math.max(0, (browser.outerWidth - width) / 2);
    const top =
      browser.screenY + Math.max(0, (browser.outerHeight - height) / 2);
    popup = browser.open(
      "about:blank",
      "instagram_oauth",
      `width=${width},height=${height},left=${left},top=${top},scrollbars=yes,status=yes`,
    );
    if (popup) {
      popup.opener = null;
      activeOAuthPopup = popup;
    }
  }
  try {
    const url = await createInvite();
    if (popup && !popup.closed) {
      popup.location.href = url.includes("#") ? `${url}&popup=1` : url;
      return "popup";
    }
    activeOAuthPopup = null;
    browser.location.assign(url);
    return "same-tab";
  } catch (error) {
    if (popup && !popup.closed) popup.close();
    activeOAuthPopup = null;
    throw error;
  }
}
