# GitHub Pages backend manager

The manager is an optional Node.js service for the RSVP backend profile page. GitHub verifies deployment owners and stores the profiles. RSVP administrators continue to sign in to the active Supabase project.

## Register a GitHub App

1. Register a GitHub App and install it on the website repository only. Grant repository **Actions** and **Variables** read/write permission. The default **Metadata** read permission lets the service confirm repository administrator access.
2. Add `https://manager.example.net/auth/github/callback` as the App's callback URL. Use your actual HTTPS manager origin and enable expiration for GitHub user access tokens. The service issues a separate 30-minute management session and discards GitHub refresh tokens.
3. Record the App's **Client ID**, generate a **Client secret**, and look up the numeric website repository and allowed GitHub user IDs. `gh api repos/<owner>/<repository> --jq .id` and `gh api users/<username> --jq .id` return those IDs. Each allowed account also needs administrator access to the website repository.

## Run the service

Run `node deployment/pages-manager/server.mjs` from the RSVP Manager release, or `node pages-manager/server.mjs` from the website repository after copying the deployment template. Use Node.js 22 or later and load the process settings from a private environment file or your host's secret store.

```env
RSVP_PAGES_MANAGEMENT_URL=https://manager.example.net
RSVP_PAGES_SITE_URL=https://site.example.net/marriage/admin/hosted-backends.html
RSVP_PAGES_GITHUB_REPOSITORY=example/site
RSVP_PAGES_GITHUB_REPOSITORY_ID=123456789
RSVP_PAGES_GITHUB_OWNER_IDS=12345,67890
RSVP_PAGES_GITHUB_CLIENT_ID=<GitHub App client ID>
RSVP_PAGES_GITHUB_CLIENT_SECRET=<GitHub App client secret>
RSVP_PAGES_GITHUB_REF=main
RSVP_PAGES_GITHUB_WORKFLOW=deploy.yml
RSVP_PAGES_HOST=127.0.0.1
RSVP_PAGES_PORT=8788
```

Serve the process through HTTPS without a path prefix. Use the actual URL of the deployed management page for `RSVP_PAGES_SITE_URL` and the website repository's default branch for `RSVP_PAGES_GITHUB_REF`. Run one instance for the repository so profile edits and sign-in transactions share the same process. A restart clears sessions and pending sign-ins. GitHub keeps the saved profiles and activation history.

Set `RSVP_PAGES_MANAGEMENT_URL` to the same public manager origin in the website repository's Actions variables, then publish a release that includes the management page through the deployment workflow. The Pages build copies that public origin to site configuration. Keep the App client secret on the manager host and any workflow credentials in GitHub Actions secrets. See the [Pages deployment guide](../README.md) for the workflow setup and recovery path.

## Manage and switch profiles

Open the hosted site’s backend manager and sign in through GitHub. The manager rechecks repository administrator access on protected requests. Add, edit, or delete named profiles with HTTPS Supabase endpoints and publishable or legacy anon browser keys. The existing site connection appears from the legacy repository variables until the workflow has recorded an activation. Saving profile edits leaves the current deployment active.

Test the candidate from the website, confirm the switch, and open the GitHub Actions run to follow the deployment. The target needs a prepared RSVP installation and working browser access to Auth and both RSVP Edge Functions. Configure the target's `RSVP_SITE_ORIGIN` and `RSVP_SITE_URL` for the hosted website before testing. The workflow checks that the saved target and active connection still match your selection. After the run finishes, return to the manager and refresh. Rollback deploys the workflow's recorded previous connection. Keep the website repository's Actions access available for recovery if the manager is unavailable or the previous deployment was interrupted.

Use the backend manager as the regular writer of `RSVP_BACKEND_PROFILES`. The deployment workflow owns `RSVP_BACKEND_ACTIVATION`. Both records contain the public connection details only. Use a dedicated site origin with trusted site code so another site on a shared host cannot interact with the management page's browser state.

Run `node --test deployment/pages-manager/server.test.mjs` from the release checkout for local verification with simulated GitHub responses.
