# RSVP Manager on GitHub Pages

[Invitation](https://wedding.notin.fo/) · [Administrator sign-in](https://wedding.notin.fo/admin/) · [Setup wizard](https://wedding.notin.fo/setup.html)

This repository deploys [RSVP Manager 0.17.0](https://github.com/Paetur/RSVP-Manager/releases/tag/v0.17.0) at the root of **wedding.notin.fo**. The application files come from the verified release ZIP. The active Supabase project, its data and the event's publication settings stay in place when the website is updated.

## Upgrade from 0.16.0

1. Back up the database, Auth accounts, configuration and private photos. Keep the 44-table Full backup with 0.16.0. Review and rehearse the [matching database update](https://github.com/Paetur/RSVP-Manager/blob/v0.17.0/INSTALL.md#from-0160-to-0170) for session deadlines, invitations, food assignments, guest galleries and translations. Use the full SQL installer only on an empty application schema.
2. Update the [guest-gateway and photo-sharing Edge Functions](https://github.com/Paetur/RSVP-Manager/blob/v0.17.0/docs/StudioSetup.md) with the existing site origin and storage settings. Preserve replies, food commitments, event defaults and guest photo access.
3. Deploy the website and check [deployment-state.json](https://wedding.notin.fo/deployment-state.json) for the version, root path, configured backend and verified public commit. Check session dates, saved answers, menus and gallery access before and after RSVP. Take a new [Full backup](https://github.com/Paetur/RSVP-Manager/blob/v0.17.0/docs/Backups.md#current-format-and-infrastructure-recovery). Format 3 now covers 45 tables.

## Deploy the website

Open **Actions → Deploy RSVP → Run workflow** on `main`. Select **deploy**. Leave the release tag blank to use the pin in `deployment.json` or enter `v0.17.0`. Pushing a commit alone leaves the installed site unchanged.

The workflow uses GitHub's temporary runner token to read release and workflow metadata. It requires successful database, guest feedback concurrency and browser jobs on the selected public tag's exact commit. It verifies the ZIP checksum and every file. Before uploading the Pages artifact, the deploy job checks that the website and deployment metadata both match the selected version. Missing evidence, skipped jobs or a failed check stop the build. The workflow summary and the deployed metadata include the accepted CI run.

To restore the previous website, confirm backend compatibility and run **deploy** with `v0.16.0`. The optional [backend manager](pages-manager/README.md) uses **switch** and **rollback** to change backend connections. These operations are separate from website version selection.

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
