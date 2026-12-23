// What the site sends to Cognito when somebody creates an account.
import { describe, expect, it } from "vitest";
import { createAwsClient } from "./client";

const signUp = async (refuse?: string) => {
  const sent: Array<Array<{ Name: string; Value: string }>> = [];
  const client = createAwsClient({
    apiUrl: "https://api.test",
    cognitoClientId: "web-client",
    fetch: async (_input, init) => {
      const attributes = JSON.parse(String(init?.body)).UserAttributes;
      sent.push(attributes);
      return refuse && attributes.some((a: { Name: string }) => a.Name === refuse)
        ? new Response(JSON.stringify({ __type: "NotAuthorizedException", message: "A client attempted to write unauthorized attribute" }), { status: 400 })
        : new Response(JSON.stringify({ UserSub: "new-sub", UserConfirmed: false }));
    },
  });
  const result = await client.auth.signUp({
    email: "person@example.com",
    password: "secret-password",
    options: { data: { display_name: "Person" } },
  });
  return { sent: sent.map((attributes) => attributes.map((a) => a.Name)), result };
};

describe("sign-up", () => {
  it("sends the display name in the standard attribute", async () => {
    const { sent, result } = await signUp();
    expect(sent).toEqual([["email", "name"]]);
    expect(result.error).toBeNull();
  });

  it("still creates the account when the pool refuses the name", async () => {
    const { sent, result } = await signUp("name");
    expect(sent).toEqual([["email", "name"], ["email"]]);
    expect(result.error).toBeNull();
    expect(result.data.user?.id).toBe("new-sub");
  });
});
