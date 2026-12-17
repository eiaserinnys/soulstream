import * as oidc from "openid-client";
import type { OidcProviderCredentials } from "./oidc_provider_repository.js";

export function oidcCallbackUrl(origin: string, providerId: string): string {
  return new URL(`/api/auth/oidc/${encodeURIComponent(providerId)}/callback`, origin).href;
}

function clientAuth(clientSecret: string): oidc.ClientAuth {
  const post = oidc.ClientSecretPost(clientSecret);
  const basic = oidc.ClientSecretBasic(clientSecret);
  return (as, client, body, headers) => {
    const methods = as.token_endpoint_auth_methods_supported;
    const basicOnly = Array.isArray(methods)
      && !methods.includes("client_secret_post")
      && methods.includes("client_secret_basic");
    return (basicOnly ? basic : post)(as, client, body, headers);
  };
}

async function configuration(provider: OidcProviderCredentials, options?: oidc.DiscoveryRequestOptions): Promise<oidc.Configuration> {
  return oidc.discovery(new URL(provider.issuer), provider.clientId, provider.clientSecret, clientAuth(provider.clientSecret), options);
}

export async function startOidcLogin(provider: OidcProviderCredentials, callbackUrl: string, options?: oidc.DiscoveryRequestOptions, selectAccount = false) {
  const config = await configuration(provider, options);
  const verifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: callbackUrl,
    scope: "openid email profile",
    ...(selectAccount ? { prompt: "select_account" } : {}),
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
    state,
  });
  return { url: url.href, verifier, state };
}

export async function finishOidcLogin(provider: OidcProviderCredentials, callbackUrl: string, currentUrl: URL, verifier: string, state: string, options?: oidc.DiscoveryRequestOptions, onUserInfoError?: (error: unknown) => void) {
  const config = await configuration(provider, options);
  const tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
    pkceCodeVerifier: verifier,
    expectedState: state,
    idTokenExpected: true,
  }, { redirect_uri: callbackUrl });
  const claims = tokens.claims();
  if (!claims?.sub) throw new Error("OIDC ID token has no subject");
  let userInfo: Awaited<ReturnType<typeof oidc.fetchUserInfo>> | undefined;
  if ((!claims.email || claims.email_verified === undefined) && tokens.access_token && config.serverMetadata().userinfo_endpoint) {
    try { userInfo = await oidc.fetchUserInfo(config, tokens.access_token, claims.sub); }
    catch (error) { onUserInfoError?.(error); }
  }
  return {
    subject: claims.sub,
    groups: Array.isArray(claims.groups) ? claims.groups.filter((v): v is string => typeof v === "string") : [],
    email: typeof claims.email === "string" ? claims.email : undefined,
    emailVerified: claims.email_verified === true || (claims.iss.startsWith("https://login.microsoftonline.com/") && claims.xms_edov === true),
    name: typeof userInfo?.name === "string" ? userInfo.name : typeof claims.name === "string" ? claims.name : undefined,
  };
}
