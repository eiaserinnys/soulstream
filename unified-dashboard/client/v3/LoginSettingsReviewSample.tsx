import { LoginSettingsTab } from "../components/LoginSettingsTab";

const id = "11111111-1111-4111-8111-111111111111";
const callbackUrl = `https://soul.example/api/auth/oidc/${id}/callback`;
const sample = { id, callbackUrl, name: "Example SSO", issuer: "https://identity.example", clientId: "example-client", enabled: true };
const request: typeof fetch = async (input, init) => {
  if (String(input).endsWith("/new")) return Response.json({ id, callbackUrl });
  if (init?.method === "POST" || init?.method === "PATCH") return Response.json(sample);
  if (init?.method === "DELETE") return new Response(null, { status: 204 });
  return Response.json({ providers: [sample] });
};

export function LoginSettingsReviewSample() {
  return <LoginSettingsTab request={request} />;
}
