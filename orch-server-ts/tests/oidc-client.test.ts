import { createSign, generateKeyPairSync } from "node:crypto";
import { customFetch } from "openid-client";
import { describe, expect, it } from "vitest";
import { finishOidcLogin, oidcCallbackUrl, startOidcLogin } from "../src/auth/oidc_client.js";

describe("OIDC authorization code flow", () => {
  it("uses client_secret_post by default and preserves callback and PKCE verifier", async () => {
    const issuer = "https://issuer.example";
    const callback = oidcCallbackUrl("https://soul.example", "provider-id");
    const provider = {
      id: "provider-id",
      name: "Google",
      issuer,
      clientId: "12345-abcde.apps.googleusercontent.com",
      clientSecret: "GOCSPX-secret-value",
      enabled: true,
    };
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    let tokenBody: URLSearchParams | undefined;
    let tokenAuthorization: string | null = null;
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
        });
      }
      if (url === `${issuer}/token`) {
        tokenBody = new URLSearchParams(String(init?.body));
        tokenAuthorization = new Headers(init?.headers).get("authorization");
        const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
        const now = Math.floor(Date.now() / 1000);
        const data = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: issuer, sub: "subject", aud: provider.clientId, iat: now, exp: now + 600, email: "alice@example.com", email_verified: true })}`;
        const signature = createSign("RSA-SHA256").update(data).sign(privateKey).toString("base64url");
        return Response.json({ access_token: "access", token_type: "Bearer", id_token: `${data}.${signature}` });
      }
      throw new Error(`Unexpected request ${url}`);
    };
    const options = { [customFetch]: fetcher };
    const start = await startOidcLogin(provider, callback, options);
    const authorization = new URL(start.url);
    expect(authorization.searchParams.get("redirect_uri")).toBe(callback);
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    const result = await finishOidcLogin(provider, callback, new URL(`${callback}?code=code&state=${start.state}`), start.verifier, start.state, options);
    expect(result).toMatchObject({ subject: "subject", email: "alice@example.com", emailVerified: true });
    expect(tokenBody?.get("redirect_uri")).toBe(callback);
    expect(tokenBody?.get("code_verifier")).toBe(start.verifier);
    expect(tokenBody?.get("client_id")).toBe(provider.clientId);
    expect(tokenBody?.get("client_secret")).toBe(provider.clientSecret);
    expect(tokenAuthorization).toBeNull();
  });

  it("falls back to client_secret_basic when the issuer only supports basic auth", async () => {
    const issuer = "https://basic-only.example";
    const callback = oidcCallbackUrl("https://soul.example", "provider-id");
    const provider = { id: "provider-id", name: "BasicOnly", issuer, clientId: "client", clientSecret: "secret", enabled: true };
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    let tokenBody: URLSearchParams | undefined;
    let tokenAuthorization: string | null = null;
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic"],
        });
      }
      if (url === `${issuer}/token`) {
        tokenBody = new URLSearchParams(String(init?.body));
        tokenAuthorization = new Headers(init?.headers).get("authorization");
        const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
        const now = Math.floor(Date.now() / 1000);
        const data = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: issuer, sub: "subject", aud: "client", iat: now, exp: now + 600, email: "alice@example.com", email_verified: true })}`;
        const signature = createSign("RSA-SHA256").update(data).sign(privateKey).toString("base64url");
        return Response.json({ access_token: "access", token_type: "Bearer", id_token: `${data}.${signature}` });
      }
      throw new Error(`Unexpected request ${url}`);
    };
    const options = { [customFetch]: fetcher };
    const start = await startOidcLogin(provider, callback, options);
    const result = await finishOidcLogin(provider, callback, new URL(`${callback}?code=code&state=${start.state}`), start.verifier, start.state, options);
    expect(result).toMatchObject({ subject: "subject", email: "alice@example.com", emailVerified: true });
    expect(tokenBody?.get("client_secret")).toBeNull();
    expect(tokenAuthorization).toBe(`Basic ${Buffer.from("client:secret").toString("base64")}`);
  });
});
