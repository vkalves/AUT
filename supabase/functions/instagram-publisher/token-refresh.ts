// An Instagram Login token lasts 60 days and can only be renewed while it is still
// valid. After that the account stops until its owner signs in again.
export async function refreshInstagramToken(token: string, request: typeof fetch = fetch) {
  const url = new URL("https://graph.instagram.com/refresh_access_token");
  url.search = new URLSearchParams({ grant_type: "ig_refresh_token", access_token: token }).toString();
  const res = await request(url, { signal: AbortSignal.timeout(15_000) });
  const data = await res.json().catch(() => null);
  if (!res.ok || typeof data?.access_token !== "string" || !data.access_token || !(data.expires_in > 0)) {
    throw new Error("token_refresh_failed");
  }
  return { token: data.access_token as string, expiresAt: new Date(Date.now() + data.expires_in * 1000).toISOString() };
}
