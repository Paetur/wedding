# RSVP Manager installation

Website: **https://wedding.notin.fo/**

[Setup wizard](https://wedding.notin.fo/setup.html) · [Administrator sign-in](https://wedding.notin.fo/admin/) · [Cloud setup guide](https://wedding.notin.fo/docs/StudioSetup.html)

This repository deploys the selected [RSVP Manager release](https://github.com/Paetur/RSVP-Manager/releases/tag/v0.14.0) directly at the domain root. Application files come from the verified release ZIP.

## Deploy

Open **Actions → Deploy RSVP → Run workflow** on `main`. Select **deploy** and enter `v0.14.0`. Leaving the tag blank uses the release pinned in `deployment.json`. The workflow verifies full CI and the selected release archive, then publishes the website using GitHub Pages.

To roll back the website to 0.13.0, run **deploy** with `v0.13.0` after confirming backend compatibility. The Pages workflow updates website files. Database updates and event publication are separate administrator operations.

## Existing backend and upgrades

The existing installation uses the configured Supabase project. Before deploying 0.14.0 over 0.13.0, retain a protected Full backup and apply the reviewed update for response display, translation mappings and private photo storage. Backups use format 3. For an empty application schema, use the complete SQL installer. [0.14.0 upgrade instructions](https://github.com/Paetur/RSVP-Manager/blob/v0.14.0/INSTALL.md#existing-installations)

To enable guest photo uploads or the album, deploy the release-matching `photo-sharing` Edge Function to the existing Supabase project and configure its allowed origin and storage. [Photo Sharing setup](https://github.com/Paetur/RSVP-Manager/blob/v0.14.0/docs/PhotoSharing.md#enable-photo-sharing)

The default **deploy** operation continues to use the existing public browser connection. This installation uses the two public Actions variables listed below. The [optional GitHub Pages backend manager](pages-manager/README.md) requires a separate service and GitHub App. Its **switch** and **rollback** operations are for changing backend connections.

For a separate new empty installation, create its Supabase project and use the setup wizard:

Cloud project options:

| Setting | Choose |
|---|---|
| Enable Data API | ON |
| Automatically expose new tables | OFF |
| Enable automatic RLS | ON |

Keep public exposed to the Data API and app_private unexposed. Run the complete SQL installer once on an empty application schema. Use the complete release-matching Studio files for both Edge Functions and set platform Verify JWT OFF; the application’s own validation remains active.

After the wizard verifies the connection and administrator, open **Settings → Secrets and variables → Actions → Variables** in this repository. Create:

| Variable | Wizard/downloaded configuration field |
|---|---|
| RSVP_SUPABASE_URL | supabaseUrl |
| RSVP_PUBLISHABLE_KEY | supabaseKey |

Use only the public project URL and public browser key. Rerun Deploy RSVP for the same release tag. The workflow generates js/config.js in the Pages artifact; committing a separate config file does not configure the generated website. Browser-local wizard settings apply only to that browser.

Use `https://wedding.notin.fo` for RSVP_SITE_ORIGIN and `https://wedding.notin.fo/` for RSVP_SITE_URL. Set the Auth Site URL to the latter and allow `https://wedding.notin.fo/admin/?admin-invitation=1` as an invitation redirect. Keep the event unpublished while testing.

## Domain

GitHub Pages binds wedding.notin.fo to this repository with HTTPS enforcement. DNS CNAME points to paetur.github.io. Deployment path is empty, so the app is served at the domain root.

## Verification before deployment

The deployment checker requires successful full CI for the selected public release tag’s exact commit before it downloads/builds a Pages artifact. All three application jobs must pass; lightweight checks, skipped jobs, missing evidence or GitHub API failures stop deployment. If blocked, run the full verification workflow in the public release repository and wait for success, then retry this manual deployment workflow. The accepted CI commit and run URL are recorded in the new artifact.

Deployment starts when an operator dispatches the manual workflow.
