import { LoginSettingsTab } from "../components/LoginSettingsTab";

const id = "11111111-1111-4111-8111-111111111111";
const callbackUrl = `https://soul.example/api/auth/oidc/${id}/callback`;
const sample = { id, callbackUrl, name: "Example SSO", issuer: "https://login.microsoftonline.com/12345678-1234-1234-1234-123456789012/v2.0", clientId: "example-client", enabled: true };
const secondSample = { ...sample, id: "22222222-2222-4222-8222-222222222222", name: "Entra Company", issuer: "https://login.microsoftonline.com/87654321-4321-4321-4321-210987654321/v2.0" };
const request: typeof fetch = async (input, init) => {
  if (String(input).endsWith("/password-login")) return init?.method === "PUT" ? Response.json({ detail: "External login required" }, { status: 409 }) : Response.json({ password_login_enabled: true, password_configured: true });
  if (String(input).endsWith("/new")) return Response.json({ id, callbackUrl });
  if (String(input) === "/api/auth/me/email") return new Response(null, { status: 422 });
  if (init?.method === "POST" || init?.method === "PATCH") return Response.json(sample);
  if (init?.method === "DELETE") return new Response(null, { status: 204 });
  return Response.json({ providers: [sample, secondSample] });
};

export function LoginSettingsReviewSample() {
  return <LoginSettingsTab request={request} userEmail="owner@local" isAdmin onEmailChanged={async () => {}} />;
}
