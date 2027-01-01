// TypeScript / integration-return.ts / browser / bounded companion sign-in handoff
export function integrationReturnPath(value: unknown): string {
  if (typeof value !== "string" || value.length > 200) return "/avanca";
  if (value === "/avanca/baixar-midias") return value;
  try {
    const url = new URL(value, "https://local.invalid");
    if (!value.startsWith("/") || value.startsWith("//") || url.origin !== "https://local.invalid" || url.hash) return "/avanca";
    if (url.pathname === "/avanca/minerar") {
      const profile = url.searchParams.get("perfil") || "";
      return "/avanca/minerar" + (/^[a-z0-9._]{1,30}$/.test(profile) ? `?perfil=${profile}` : "");
    }
    if (url.pathname !== "/avanca/integracao") return "/avanca";
    const username = (url.searchParams.get("expected_username") || "").trim().replace(/^@/, "").toLowerCase();
    return "/avanca/integracao" + (/^[a-z0-9._]{1,30}$/.test(username) ? `?expected_username=${encodeURIComponent(username)}` : "");
  } catch { return "/avanca"; }
}
