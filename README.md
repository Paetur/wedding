# RSVP Manager on GitHub Pages

[Invitation](https://wedding.notin.fo/) · [Administrator sign-in](https://wedding.notin.fo/admin/) · [Setup wizard](https://wedding.notin.fo/setup.html)

This repository deploys [RSVP Manager 0.16.0](https://github.com/Paetur/RSVP-Manager/releases/tag/v0.16.0) at the root of **wedding.notin.fo**. The application files come from the verified release ZIP. The active Supabase project, its data and the event's publication settings stay in place when the website is updated.

## Upgrade from 0.15.0

1. Back up the database, configuration and private photos. Prepare the [matching backend update](https://github.com/Paetur/RSVP-Manager/blob/v0.16.0/INSTALL.md#existing-installations) for invitation drafts and restores, albums, captions, comments and translations. Use the full SQL installer only on an empty application schema.
2. Deploy the matching [Edge Functions](https://github.com/Paetur/RSVP-Manager/blob/v0.16.0/docs/StudioSetup.md) with the existing site origin and storage settings. Preserve guest upload and album access. Check existing organizer comments before sharing an album because guests can see them as [captions](https://github.com/Paetur/RSVP-Manager/blob/v0.16.0/docs/PhotoSharing.md#albums-captions-and-comments).
3. Deploy the site below and check [deployment-state.json](https://wedding.notin.fo/deployment-state.json) for the version, root path, configured backend and verified public commit. Check guest access before and after RSVP. Take a fresh Full backup. The new invitation queue columns change the exact backup manifest even though the format remains 3. Keep the previous build with its backup.

## Deploy the website

Open **Actions → Deploy RSVP → Run workflow** on `main`. Select **deploy**. Leave the release tag blank to use the pin in `deployment.json` or enter `v0.16.0`. Pushing a commit alone leaves the installed site unchanged.

The workflow uses GitHub's temporary runner token to read release and workflow metadata. It requires successful database, guest feedback concurrency and browser jobs on the selected public tag's exact commit. It verifies the ZIP checksum and every file before creating the Pages artifact. Missing evidence, skipped jobs or a failed check stop the build. The workflow summary and the deployed metadata include the accepted CI run.

To restore the previous website, confirm backend compatibility and run **deploy** with `v0.15.0`. The optional [backend manager](pages-manager/README.md) uses **switch** and **rollback** to change backend connections. These operations are separate from website version selection.

## Public connection and domain

The standard deployment generates `js/config.js` from **Settings → Secrets and variables → Actions → Variables**. Supply both public values from the setup wizard and rerun **deploy** after a change. Keep service credentials in Supabase.

| Repository variable | Wizard field |
|---|---|
| `RSVP_SUPABASE_URL` | `supabaseUrl` |
| `RSVP_PUBLISHABLE_KEY` | `supabaseKey` |

GitHub Pages serves the HTTPS domain with a DNS CNAME pointing to `paetur.github.io`. The installation path in `deployment.json` is empty.

| Supabase setting | Value |
|---|---|
| `RSVP_SITE_ORIGIN` | `https://wedding.notin.fo` |
| `RSVP_SITE_URL` and Auth Site URL | `https://wedding.notin.fo/` |
| Administrator invitation redirect | `https://wedding.notin.fo/admin/?admin-invitation=1` |

For a separate new installation, follow the [Studio setup guide](https://wedding.notin.fo/docs/StudioSetup.html). Enable the Data API and automatic RLS, disable automatic exposure of new tables and expose only the public application API. Keep `app_private` private. Run the installer once on an empty application schema and deploy the matching Studio functions with platform JWT verification disabled so their own session and invitation checks can run. Keep the new event unpublished during setup.
