# Sign in with Google or GitHub

People can sign in with **Continue with Google** or **Continue with GitHub** on the sign-in page (`/login`) and on invitation pages (`/invite/...`), next to email and password. It is optional: a button appears only when both of its variables are set.

| Provider | Variables                                                  | Callback URL                                |
| -------- | ---------------------------------------------------------- | ------------------------------------------- |
| Google   | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                 | `https://<PUBLIC_HOST>/auth/google/callback` |
| GitHub   | `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`     | `https://<PUBLIC_HOST>/auth/github/callback` |

The callback URL is built from `PUBLIC_HOST`, so with `PUBLIC_HOST=devr.example.com` it is `https://devr.example.com/auth/google/callback`. `install.sh` sets `PUBLIC_HOST` when you give it an https `DEVR_URL`. Without it the server uses the address of the request it received, which behind an HTTPS proxy can be the wrong one, so set it there. Replace `devr.example.com` below with your own address.

## Who can sign in

Signing in with a provider never creates an account for a stranger. Devr accepts only the email the provider has **verified**. For GitHub, that is the account's primary email, and only when GitHub marks it verified.

- **Someone who already has an account** with that email is signed in. The Google or GitHub account is linked to them. From then on Devr recognises the provider account itself, so changing that account's email does not lock them out.
- **Someone with a pending invitation** for that email gets an account with the invitation's role. The invitation is accepted and the welcome email is sent, just as when they set a password on the invite page.
- **On an invitation page**, someone whose email already has an account in another team is signed in to that account, and the page explains that an account can be in one team. Nothing is moved. They can press **Let them know**, and the invitation then says so on the inviting team's page.
- **On an invitation page**, the buttons accept *that* invitation. The provider's email must match the invited email (capital letters don't matter). Otherwise Devr explains the mismatch and creates nothing.
- **Anyone else** sees "No Devr account for <email>. Ask your team owner for an invitation." Nothing is created. People whose access was removed are refused.
- **First-run setup** (the first owner) always uses a password.
- There is no public signup: people join by invitation.

People who join with a provider have no password. To set one, they use **Forgot password?** on the sign-in page. **Settings → Account → Sign-in** lists each person's sign-in methods and offers **Disconnect** for a linked account. It does this only when another way to sign in remains: a password, or a second linked account.

## Which account you are in

After every sign-in Devr says once which account and team is now active, for example "Signed in as sara@example.com (Sara's team)". It also says so when the sign-in or sign-up page sends on someone who was already signed in. The account menu at the top right always shows both.

## Handing over ownership without a password

The owner confirms a handover (Team → Organization) with their password. An owner who only signs in with Google or GitHub has none, so they choose the new owner and press **Confirm with Google** (or GitHub). They sign in there again and come back to the form.

- Only a provider account already connected to the signed-in person counts. Any other account is refused with an explanation.
- The confirmation belongs to that one session (`team_sessions.identity_confirmed_at`), lasts 10 minutes and is used up by the handover.
- The provider decides whether to ask for its own password. If that person is already signed in to the provider in the same browser, one click may be enough.

Each provider callback counts toward the same sign-in limits as passwords. The Team page's activity log records "Signed in with Google or GitHub", "Connected ..." and "Disconnected ...".

## Set up Google

1. Open the Google Cloud Console at <https://console.cloud.google.com/> and choose (or create) a project for Devr.
2. **OAuth consent screen** (Google Auth Platform → Branding):
   - App name: `Devr`, user support email: a team address, app logo optional.
   - Authorized domain: your domain, e.g. `example.com`.
   - Audience: **External** (so anyone with a Google account can reach the screen; Devr itself still decides who gets in). Publish the app ("In production"). While it is "Testing", only the listed test users can sign in.
   - Data access (scopes): `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`. These are non-sensitive scopes, so no verification review is needed.
3. **Clients → Create client**:
   - Application type: **Web application**, name `Devr`.
   - Authorized JavaScript origins: `https://devr.example.com`.
   - Authorized redirect URIs: `https://devr.example.com/auth/google/callback`.
4. Copy the **Client ID** and **Client secret** into the server's variables:

   ```
   GOOGLE_CLIENT_ID=<...>.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=<...>
   ```

5. Restart Devr (with Docker: `docker compose up -d`). **Continue with Google** appears on `/login`.

## Set up GitHub

1. On GitHub, open **Settings** → **Developer settings** → **OAuth Apps** → **New OAuth App** (<https://github.com/settings/applications/new>). For an app your organization owns, start from the organization's **Settings** instead.
2. Fill in:
   - Application name: `Devr`
   - Homepage URL: `https://devr.example.com`
   - Authorization callback URL: `https://devr.example.com/auth/github/callback`
   - Leave **Enable Device Flow** off.
3. **Register application**, then **Generate a new client secret**. GitHub shows the secret once.
4. Set the server variables:

   ```
   GITHUB_OAUTH_CLIENT_ID=<Client ID>
   GITHUB_OAUTH_CLIENT_SECRET=<the client secret>
   ```

5. Restart Devr (with Docker: `docker compose up -d`). **Continue with GitHub** appears on `/login`.

Devr asks GitHub for `read:user` and `user:email` (to read the verified primary email) and nothing else.

These variables are separate from `GITHUB_TOKEN` and the GitHub connector that pushes projects to repositories.

## How it works

- `/auth/google` and `/auth/github` start the sign-in. They set a signed, HttpOnly, SameSite=Lax cookie for 10 minutes. The cookie holds a random `state`, a PKCE verifier, the Google `nonce`, the page to return to (only a path on this site) and the invitation, if any. Its key is the server's random signing key in the database.
- `/auth/google/callback` checks the cookie and the `state`, then exchanges the code (with the PKCE verifier). It checks the `id_token` with Google's tokeninfo endpoint: the audience must be this client, the issuer Google, and the token unexpired. The nonce must match and the email must be verified.
- `/auth/github/callback` checks the cookie and the `state`, then exchanges the code. It reads `/user` and `/user/emails` and uses only the primary, verified email.
- Linked accounts are stored in `team_identities` (provider, subject, user, email, created), one row per provider account.
- Code: `app/lib/team/oauth.ts` holds the rules. `app/lib/.server/team/oauth.ts` talks to the providers and signs the cookie. `app/lib/.server/team/oauth-signin.ts` does the database work. The routes are `app/routes/auth.$provider*.ts(x)`.

### Testing locally

Unit tests mock the provider calls. To try the whole flow on your machine without real providers, set `DEVR_OAUTH_FAKE_PROVIDER=http://127.0.0.1:<port>` and run a fake provider on that port. It must serve `/google/authorize`, `/google/token`, `/google/tokeninfo`, `/github/authorize`, `/github/token` and `/github/api/user(/emails)`. The variable is ignored unless it points at a loopback address, so it can never send real sign-ins elsewhere.
