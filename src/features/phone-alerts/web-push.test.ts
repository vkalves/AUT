// @vitest-environment node
import { createECDH, createDecipheriv, hkdfSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createPushKeys, encryptPush, fromBase64Url, publicPushKey, sendPush, toBase64Url, validDevice } from "../../../supabase/functions/_shared/web-push";

// RFC 8291, appendix A.
const rfc = {
  text: "When I grow up, I want to be a watermelon",
  device: {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc",
    p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
  },
  ourPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  ourPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};
/** What a browser does with the notice, written apart from the code under test. */
function open(body: Uint8Array, ecdh: ReturnType<typeof createECDH>, auth: Buffer) {
  const bytes = Buffer.from(body);
  const salt = bytes.subarray(0, 16), length = bytes[20], theirs = bytes.subarray(21, 21 + length), sealed = bytes.subarray(21 + length);
  const secret = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(theirs), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), theirs]), 32));
  const key = Buffer.from(hkdfSync("sha256", secret, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const iv = Buffer.from(hkdfSync("sha256", secret, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const decipher = createDecipheriv("aes-128-gcm", key, iv);
  decipher.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
  expect(plain.at(-1)).toBe(2);
  return plain.subarray(0, -1).toString("utf8");
}
function phone() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = Buffer.from("0123456789abcdef");
  return { ecdh, auth, device: { endpoint: "https://web.push.apple.com/QX", p256dh: toBase64Url(ecdh.getPublicKey()), auth: toBase64Url(auth) } };
}

describe("notices sent to the phone", () => {
  it("encrypts exactly like the published example", async () => {
    const point = fromBase64Url(rfc.ourPublic);
    const jwk = { kty: "EC", crv: "P-256", x: toBase64Url(point.slice(1, 33)), y: toBase64Url(point.slice(33)) };
    const curve = { name: "ECDH", namedCurve: "P-256" };
    const pair = {
      publicKey: await crypto.subtle.importKey("jwk", jwk, curve, true, []),
      privateKey: await crypto.subtle.importKey("jwk", { ...jwk, d: rfc.ourPrivate }, curve, true, ["deriveBits"]),
    } as CryptoKeyPair;
    expect(toBase64Url(await encryptPush(rfc.text, rfc.device, { salt: fromBase64Url(rfc.salt), pair }))).toBe(rfc.body);
  });
  it("sends something only the device can read, signed by the site", async () => {
    const { ecdh, auth, device } = phone();
    const keys = await createPushKeys();
    const transport = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(null, { status: 201 }));
    expect(await sendPush(device, { title: "Olá, ção" }, keys, "https://site.test", transport as unknown as typeof fetch)).toBe("sent");
    const [url, init] = transport.mock.calls[0];
    expect(url).toBe(device.endpoint);
    expect(open(init!.body as unknown as Uint8Array, ecdh, auth)).toBe('{"title":"Olá, ção"}');
    const headers = init!.headers as Record<string, string>;
    expect(headers).toMatchObject({ "Content-Encoding": "aes128gcm", TTL: "86400" });
    const [, token, key] = /^vapid t=(\S+), k=(\S+)$/.exec(headers.Authorization)!;
    expect(key).toBe(publicPushKey(keys));
    const [head, claim, signature] = token.split(".");
    const verifier = await crypto.subtle.importKey("raw", fromBase64Url(key), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verifier, fromBase64Url(signature), new TextEncoder().encode(`${head}.${claim}`))).toBe(true);
    const { aud, exp, sub } = JSON.parse(Buffer.from(claim, "base64url").toString());
    expect({ aud, sub }).toEqual({ aud: "https://web.push.apple.com", sub: "https://site.test" });
    expect(exp - Date.now() / 1000).toBeLessThan(24 * 3600);
  });
  it("knows a device that is gone from one that failed now", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const keys = await createPushKeys();
    const answer = (status: number) => sendPush(phone().device, {}, keys, "https://site.test", (async () => new Response(null, { status })) as typeof fetch);
    expect(await Promise.all([404, 410, 429, 500, 403].map(answer))).toEqual(["gone", "gone", "failed", "failed", "failed"]);
    expect(await sendPush(phone().device, {}, keys, "https://site.test", (async () => { throw new Error("network"); }) as typeof fetch)).toBe("failed");
    vi.restoreAllMocks();
  });
  it("only calls the services browsers use", () => {
    const { device } = phone();
    const at = (endpoint: string) => validDevice({ ...device, endpoint });
    for (const good of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://wns2-par02p.notify.windows.com/w/?token=x"]) expect(at(good), good).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://169.254.169.254/latest", "https://localhost/x", "https://fcm.googleapis.com.evil.test/x", "https://evilpush.apple.com/x", "https://a:b@web.push.apple.com/x", "https://web.push.apple.com:8443/x", "nada"]) expect(at(bad), bad).toBe(false);
    expect(validDevice({ ...device, auth: "AAAA" })).toBe(false);
    expect(validDevice({ ...device, p256dh: "AAAA" })).toBe(false);
    expect(validDevice(null)).toBe(false);
  });
});
