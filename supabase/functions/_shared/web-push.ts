// Web Push without a library: RFC 8291 (encryption), RFC 8188 (aes128gcm) and RFC 8292 (VAPID).
export type PushDevice = { endpoint: string; p256dh: string; auth: string };
export type PushResult = "sent" | "gone" | "failed";

const text = new TextEncoder();
const EC = { name: "ECDH", namedCurve: "P-256" } as const;
const SIGN = { name: "ECDSA", namedCurve: "P-256" } as const;
// The device's address comes from the browser: only the services browsers really use.
const SERVICES = [
  /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)*push\.apple\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/,
];

export function toBase64Url(bytes: Uint8Array): string {
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function fromBase64Url(value: string) {
  const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
function join(...parts: Uint8Array[]) {
  const all = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
}

export function validDevice(value: unknown): value is PushDevice {
  const { endpoint, p256dh, auth } = (value ?? {}) as Record<string, unknown>;
  if (typeof endpoint !== "string" || endpoint.length > 1000 || typeof p256dh !== "string" || typeof auth !== "string") return false;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password || url.port || !SERVICES.some((service) => service.test(url.hostname))) return false;
    const key = fromBase64Url(p256dh);
    return key.length === 65 && key[0] === 4 && fromBase64Url(auth).length === 16;
  } catch {
    return false;
  }
}

/** A new identity for the site, as text to be kept in the vault. */
export async function createPushKeys(): Promise<string> {
  const pair = await crypto.subtle.generateKey(SIGN, true, ["sign", "verify"]) as CryptoKeyPair;
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return JSON.stringify({ kty, crv, x, y, d });
}
/** The part every browser needs to know, and the only one that leaves the server. */
export function publicPushKey(keys: string): string {
  const { x, y } = JSON.parse(keys) as { x: string; y: string };
  return toBase64Url(join(new Uint8Array([4]), fromBase64Url(x), fromBase64Url(y)));
}

async function hkdf(salt: Uint8Array, secret: Uint8Array, info: Uint8Array, length: number) {
  const key = await crypto.subtle.importKey("raw", secret as BufferSource, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: info as BufferSource }, key, length * 8));
}

/** Only the device can read the result. `fixed` exists for the published test vector. */
export async function encryptPush(message: string, device: PushDevice, fixed?: { salt: Uint8Array; pair: CryptoKeyPair }) {
  const theirs = fromBase64Url(device.p256dh);
  const pair = fixed?.pair ?? await crypto.subtle.generateKey(EC, true, ["deriveBits"]) as CryptoKeyPair;
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const ours = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: await crypto.subtle.importKey("raw", theirs, EC, false, []) }, pair.privateKey, 256));
  const secret = await hkdf(fromBase64Url(device.auth), shared, join(text.encode("WebPush: info\0"), theirs, ours), 32);
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, secret, text.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(salt, secret, text.encode("Content-Encoding: nonce\0"), 12);
  // One single record: the 2 marks the last one.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, join(text.encode(message), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, sealed);
}

async function identify(endpoint: string, keys: string, site: string) {
  const part = (value: unknown) => toBase64Url(text.encode(JSON.stringify(value)));
  const claim = `${part({ typ: "JWT", alg: "ES256" })}.${part({
    aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: site })}`;
  const key = await crypto.subtle.importKey("jwk", JSON.parse(keys), SIGN, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, text.encode(claim)));
  return `vapid t=${claim}.${toBase64Url(signature)}, k=${publicPushKey(keys)}`;
}

export async function sendPush(device: PushDevice, message: unknown, keys: string, site: string, transport: typeof fetch = fetch): Promise<PushResult> {
  if (!validDevice(device)) return "gone";
  try {
    const response = await transport(device.endpoint, {
      method: "POST",
      headers: {
        Authorization: await identify(device.endpoint, keys, site),
        "Content-Type": "application/octet-stream",
        "Content-Encoding": "aes128gcm",
        // A phone that is off for a day has better things to show than this.
        TTL: "86400",
        Urgency: "high",
      },
      body: await encryptPush(JSON.stringify(message), device),
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    await response.body?.cancel();
    if (response.ok) return "sent";
    if (response.status === 404 || response.status === 410) return "gone";
    console.warn(JSON.stringify({ event: "phone_alert_refused", service: new URL(device.endpoint).hostname, status: response.status }));
    return "failed";
  } catch {
    return "failed";
  }
}
