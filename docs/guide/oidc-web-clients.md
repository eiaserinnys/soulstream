# Sign in to a web app with Soulstream

Use the public HTTPS URL of your Soulstream installation as the issuer, for example
`https://soul.example.org`. The discovery document is at
`https://soul.example.org/.well-known/openid-configuration`.

## Register the app

As an Admin, open **Settings → Login** and add a confidential web client.
Enter a recognizable name and each full HTTPS redirect URI. The callback must
match exactly, including the path, query and trailing slash. Choose the token
endpoint authentication method supported by the app (`client_secret_basic`
or `client_secret_post`). Enable the client. Select **First party** only for
trusted apps that may skip consent. Other apps prompt the user for permission.

Copy the generated client ID and the secret shown once. Store the secret on the
app server. Configure the issuer, credentials and matching authentication method,
authorization code flow with PKCE (S256), and scopes `openid profile email`.
Replace the stored refresh token after each refresh. The access token only
authorizes UserInfo. It grants no access to Soulstream API resources.

## Check the user's role

Use the issuer and subject as the account key. Both the signed ID token and
UserInfo return the stable user ID in `sub` and `uid`, plus `email`, `name`
(display name or email) and `is_admin`. Set the app's admin claim to
`is_admin` and grant admin rights only for the JSON boolean `true`.

Demotion immediately revokes web client grants. A new sign-in returns
`is_admin: false`. Disabling or deleting a user revokes native and web
access and prevents sign-in. UserInfo and refresh fail immediately for
revoked credentials, but a previously issued ID token remains valid until
it expires. Recheck UserInfo at `/api/oauth/userinfo` with the bearer
access token before privileged actions and periodically during the session.
Remove access on rejection and require a fresh sign-in.

## Optional Admin directory

This non-standard extension is independent of sign-in. An Admin can enable
**Allow access to the Admin directory** in the registered client editor.
It is off by default. Users can save their Slack member ID in Login settings.
Admins can also edit it in User management. Leave the field blank to clear it.

Send `GET /api/oauth/admins` over HTTPS with HTTP Basic authentication using
the client ID and current secret, even for a `client_secret_post` client.
Only enabled, opted-in clients can read the list. Invalid credentials or
missing access return 401. A successful response uses `Cache-Control: no-store`
and includes only enabled Admins, ordered by user ID.

```json
{"admins":[{"uid":"c055a192-c278-4a73-b9ef-568d340560c2","name":null,"slack_id":"U123456"}]}
```

Both display name and Slack ID can be null. Consumers should skip missing
Slack IDs and deduplicate Slack IDs before requesting approvals.

To grant a client permission to copy audit history, see [audit ingest](audit-ingest.md).
