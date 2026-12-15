# RSVP Manager on GitHub Pages

[Invitation](https://wedding.notin.fo/) · [Administrator sign-in](https://wedding.notin.fo/admin/) · [Setup wizard](https://wedding.notin.fo/setup.html)

This repository deploys [RSVP Manager 0.15.0](https://github.com/Paetur/RSVP-Manager/releases/tag/v0.15.0) at the root of **wedding.notin.fo**. The application files come from the verified release ZIP. The active Supabase project, its data and the event's publication settings stay in place when the website is updated.

## Upgrade from 0.14.0

1. Back up the database and private photo storage. Apply the [reviewed backend changes](https://github.com/Paetur/RSVP-Manager/blob/v0.15.0/INSTALL.md#existing-installations) for upload preferences, image dimensions, photo access and recovery, and translations. The application backup format remains 3. The complete SQL installer is for an empty application schema.
2. Deploy the matching [photo-sharing Edge Function](https://github.com/Paetur/RSVP-Manager/blob/v0.15.0/docs/PhotoSharing.md#enable-photo-sharing) with the existing site origin and private storage settings. Keep guest upload and album access at their current settings.
3. Deploy the website as described below. Confirm the version and backend in [deployment-state.json](https://wedding.notin.fo/deployment-state.json) and check the organizer's Storage settings. The website includes the browser photo preparation worker, both WebAssembly decoders and their licenses.

## Deploy the website

Open **Actions → Deploy RSVP → Run workflow** on `main`. Select **deploy**. Leave the release tag blank to use the pin in `deployment.json` or enter `v0.15.0`. Pushing a commit alone leaves the installed site unchanged.

The workflow uses GitHub's temporary runner token to read release and workflow metadata. It requires successful database, guest feedback concurrency and browser jobs on the selected public tag's exact commit. It verifies the ZIP checksum and every file before creating the Pages artifact. Missing evidence, skipped jobs or a failed check stop the build. The workflow summary and the deployed metadata include the accepted CI run.

To restore the previous website, confirm backend compatibility and run **deploy** with `v0.14.0`. The optional [backend manager](pages-manager/README.md) uses **switch** and **rollback** to change backend connections. These operations are separate from website version selection.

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
