// @vitest-environment node
// Which account a Cognito login opens, on the same schema as production.
import { readdirSync, readFileSync } from "node:fs";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SqlExecutor } from "../../../infra/aws/lambda/api-gateway";
import { createCognitoAuthHandler } from "../../../infra/aws/lambda/cognito-auth";
import { verifyCognitoJwt } from "../../../supabase/functions/_shared/cognito-jwt";

const root = new URL("../../../", import.meta.url);
const db = new PGlite();
const executor: SqlExecutor = {
  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
    const result = await db.query<T>(sql, params);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  },
};
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await db.query<T>(sql, params)).rows;

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwks = async () => new Response(JSON.stringify({
  keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "test", alg: "RS256", use: "sig" }],
}));
const region = "us-east-2", userPoolId = "us-east-2_LoginTest";
const token = (claims: Record<string, unknown>) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${part({ alg: "RS256", kid: "test" })}.${part({
    iss: `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`,
    token_use: "id",
    exp: Math.floor(Date.now() / 1000) + 600,
    ...claims,
  })}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), keys.privateKey).toString("base64url")}`;
};
// What the stubbed Cognito API answers on top of a new sign-up id.
let cognitoReply: Record<string, unknown> = {};
const gateway = createCognitoAuthHandler(executor, {
  region,
  userPoolId,
  clientId: "test-client",
  verifyJwt: (jwt) => verifyCognitoJwt(jwt, { region, userPoolId, fetch: jwks }),
  fetch: async () => new Response(JSON.stringify({ UserSub: randomUUID(), ...cognitoReply })),
});
// The signed-in request every screen makes first; returns the account it opened.
const open = async (claims: Record<string, unknown>) => {
  const response = await gateway(new Request("https://api.test/auth/v1/user", {
    headers: { authorization: `Bearer ${token(claims)}` },
  }));
  return (await response.json() as { id: string }).id;
};
const isAdmin = async (id: string) =>
  (await rows("select 1 from avanca_admins where user_id=$1", [id])).length === 1;
const grant = (email: string) => db.query(
  "insert into avanca_admin_grants(email_sha256) values($1)",
  [createHash("sha256").update(email).digest("hex")],
);

const owner = "10000000-0000-4000-8000-0000000000aa";
const ownerSub = "20000000-0000-4000-8000-0000000000aa";
const account = async () =>
  (await rows("select email,cognito_sub from auth.users where id=$1", [owner]))[0];

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const folder = new URL("supabase/migrations/", root);
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(new URL(name, folder), "utf8"));
  }
  // An account brought over from before Cognito: known only by its address.
  await db.query("insert into auth.users(id,email) values($1,'owner@example.com')", [owner]);
}, 60_000);
afterAll(() => db.close());

describe("login identity", () => {
  it("opens an existing account with its verified address", async () => {
    expect(await open({ sub: ownerSub, email: "owner@example.com", email_verified: true })).toBe(owner);
    expect(await account()).toEqual({ email: "owner@example.com", cognito_sub: ownerSub });
  });

  it("renews the session of the same account", async () => {
    const renewed = token({ sub: ownerSub, email: "owner@example.com", email_verified: true });
    cognitoReply = { AuthenticationResult: { IdToken: renewed } };
    const response = await gateway(new Request("https://api.test/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      body: JSON.stringify({ refresh_token: "stored" }),
    }));
    cognitoReply = {};
    expect((await response.json() as { user: { id: string } }).user.id).toBe(owner);
  });

  it("does not open an account with an address nobody confirmed", async () => {
    const intruder = randomUUID();
    for (const email of ["Owner@Example.com", "owner@example.com"]) {
      expect(await open({ sub: intruder, email, email_verified: false })).toBe(intruder);
    }
    // A token that says nothing about verification counts as unverified.
    expect(await open({ sub: intruder, email: "owner@example.com" })).toBe(intruder);
    expect(await account()).toEqual({ email: "owner@example.com", cognito_sub: ownerSub });
  });

  it("ignores a user id written into the account attributes", async () => {
    const intruder = randomUUID();
    const claims = { sub: intruder, "custom:user_id": owner, email: "other@example.com", email_verified: "true" };
    expect(await open(claims)).toBe(intruder);
    expect(await account()).toEqual({ email: "owner@example.com", cognito_sub: ownerSub });
  });

  it("does not create an account for a sign-up that is not confirmed", async () => {
    const before = await rows("select id from auth.users");
    const response = await gateway(new Request("https://api.test/auth/v1/signup", {
      method: "POST",
      body: JSON.stringify({ email: "someone@example.com", password: "secret-password" }),
    }));
    expect(response.status).toBe(200);
    expect(await rows("select id from auth.users")).toEqual(before);
  });
});

describe("administrator grants", () => {
  it("applies at the first verified sign-in of the address, once", async () => {
    await grant("partner@example.com");
    const stranger = await open({ sub: randomUUID(), email: "partner@example.com", email_verified: false });
    expect(await isAdmin(stranger)).toBe(false);

    const sub = randomUUID();
    const claims = { sub, email: "Partner@Example.com", email_verified: true };
    const partner = await open(claims);
    expect(await isAdmin(partner)).toBe(true);
    expect(await rows("select avanca_account_status($1) as status", [partner])).toEqual([{ status: "approved" }]);

    await db.query("delete from avanca_admins where user_id=$1", [partner]);
    await open(claims);
    expect(await isAdmin(partner)).toBe(false);
  });

  it("applies to an account that already exists when the deploy replays it", async () => {
    const existing = await open({ sub: randomUUID(), email: "helper@example.com", email_verified: true });
    await grant("helper@example.com");
    expect(await isAdmin(existing)).toBe(false);
    await db.exec(readFileSync(new URL("supabase/migrations/20261222000003_admin_grants.sql", root), "utf8"));
    expect(await isAdmin(existing)).toBe(true);
  });
});
