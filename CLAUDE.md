# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

**Bar Bill Claims (theConfessional).** A small app for claiming items on a bar bill. A user picks a bill date (only dates that have bills can be picked), identifies themselves, then taps icon buttons to claim or un-claim each unit. Greyed-out buttons are already claimed by someone else.

It is one installable app (`manifest.json`, `sw.js`). It has three pages: `index.html` for claims, `poweruser.html` for God Mode, and `feedback.html` for feedback reports. Everything is vanilla JS and plain CSS, with no build step. The backend is the Supabase Edge Function `theconfessional-api`. It uses Postgres schema `theConfessional` and a private Storage bucket, also named `theConfessional`, on the shared CursorSites Supabase project "Apps" (`yzyipxvlsoxfphwobfkb`).

## Dev server / port

There's no dev server script. Serve the folder statically from the project root:

```powershell
npx serve .        # http://localhost:3000
```

The frontend calls the deployed function. Its URL is `API_URL` in `assets/js/config/sheets-config.js`, which is the only place to change the backend URL.

## Commands

```powershell
supabase functions deploy theconfessional-api --no-verify-jwt   # redeploy after any backend change
npm run migrate:images -- <folder>                               # optional: backfill local bill images to Storage
```

The Edge Function needs these secrets:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `SUPABASE_DB_URL`: direct Postgres, `db.<ref>.supabase.co:5432`. The transactional `submitClaims` call requires it.
- `GEMINI_API_KEY`

There are no automated tests.

## Architecture

- **JS load order in the HTML:** config → utils → components → pages → main.js.
  - `assets/js/config/sheets-config.js`
  - `utils/` holds `api.js`, `account-session.js`, `formatters.js` and `claims-state.js` (the claim-slot state logic).
  - `components/` holds `name-combobox.js`, `product-row.js`, `share-claim-dialog.js` and `summary`. Each exposes a mount/render API.
  - `components/user-admin.js` is the God Mode Users section.
  - `pages/claims.js` orchestrates the flow: date → name → bill → claims → submit.
  - `main.js` is the entry point for **every** page. It registers `sw.js`, starts `ConfessionalSession`, then starts the claims page, or God Mode for admins only.
- **Accounts** (Connect-style; see the `jp-user-account` skill). There are three levels:
  - **Guest:** no account. Types any name.
  - **User:** connected. Their linked `config_names` name is prefilled, and they can still edit it.
  - **Admin:** also sees the ⚡ button that opens God Mode, and manages users there (⚙️ → 👥). In God Mode the account bar's ⚙️ button reveals Users, Reports and Back to claims (`account-session.js`).

  Signed in, the account menu offers Change password (current + new; ends the other sessions), Switch account and Sign out. The chip shows the bar-bill name, not the nickname; this is a deliberate exception to the spec.

  Admins make invites and reset codes on the Users screen. A reset code needs a `window.confirm` first. Each code opens `components/code-dialog.js`, which shows the code once with Share invite / Share code (the whole message), Copy code and the link. Links point at `index.html`: `?invite=<code>` opens Register with the code filled in and previews who it is for (`previewInvite`), and `?reset=<code>&handle=<nickname>` opens Reset password. `account-session.js` removes them from the address at once and warns if someone else is connected. A reset connects you with the new password.

  The username is called a **Nickname** in the UI and API, never "handle". Invites fix the name and level. Reset codes are separate from invites. The server enforces admin on every God Mode action (see `docs/api-contract.md`). Session storage keys: `confessionalSessionToken` and `confessionalSessionAccount`. Change event: `confessional-session-changed`.
- **Installable app.** After adding or renaming any JS, CSS or icon file used by a page, add it to `SHELL` in `sw.js` and bump `CACHE`.
- **No duplication.** Shared logic goes in utils or components.
- **Backend.** `supabase/functions/theconfessional-api/index.ts` serves dates, bills, claims, config, financial APIs and bill upload. The API is described in `docs/api-contract.md`.
- **Data.** Tables are defined in `supabase/migrations/`: `config_names`, `bills`, `bill_items`, `claims`, `payments`, `opening_balances`, and others. Don't change what a column means without updating both the Edge Function and the frontend. Bill images are referenced by `bills.image_path`.
- **Fetch / CORS.** Use GET with no custom headers, or POST with `Content-Type: text/plain;charset=UTF-8` and a JSON string body. This is the pattern that Scrabble and FamilyTree copy.

## Feedback reports

An in-app report button (bottom left) sends a bug or idea with a screenshot and what was on the page. Spec: `cursor-sites-shared/feedback/FEEDBACK_REPORT.md`. The `jp-feedback-review` skill reviews the reports.

- **Table:** `"theConfessional".feedback_reports` on Supabase project `yzyipxvlsoxfphwobfkb` (the schema name is camelCase, so quote it). `reporter_handle` holds the account's nickname.
- **Bucket:** `theconfessional-feedback` (private), pictures at `<reportId>/<n>.jpg`.
- **Tenant:** none. The server adds the reporter's bar-bill name as `context.barBillName`.
- **Who may report:** admins only (`mayReport()` in `supabase/functions/theconfessional-api/feedback.ts`, `canReport()` in `assets/js/config/feedback-config.js`; keep them in step).
- **Shared client files** (never edit these copies; change `cursor-sites-shared/feedback/` and run `scripts/sync-ui.ps1`): `assets/js/components/feedback-report.js`, `assets/css/feedback-report.css`, `assets/js/vendor/modern-screenshot.js`.
- **Reports page:** `feedback.html` and `assets/js/pages/feedback.js`, linked from God Mode (⚙️ → 📣) and the dialog's "Your reports".
- **Page to files** (`body[data-page]`):
  - `claims`: `index.html`, `assets/js/pages/claims.js`, plus components `name-combobox.js`, `product-row.js`, `share-claim-dialog.js`, `financial-overview.js`, and `utils/claims-state.js`.
  - `poweruser`: `poweruser.html`, `assets/js/pages/poweruser.js`, plus `components/user-admin.js` (👥) and `financial-overview.js`.
  - `feedback`: `feedback.html`, `assets/js/pages/feedback.js`.
  - On every page: the account bar and dialogs (`utils/account-session.js`), API calls (`utils/api.js`), styles (`assets/css/style.css`), backend (`supabase/functions/theconfessional-api/index.ts`).

## Rules

- **Plain CSS only.** Don't add Tailwind or any other framework. All styles go in `assets/css/style.css`, using semantic BEM-style class names such as `claims-modal__heading`, `claims-product-row` and `claims-slot-btn`. Define new classes there rather than adding utility classes.
- **Relative paths only.** Never use absolute URLs or drive letters.
- **Reference files.** `sampledata/` and `rnrREADME.md` are for reference only. Don't change them.
- **Shared Supabase project.** Don't run `supabase db push`. See `../cursor-sites-shared/supabase/SHARED_DATABASE.md`.

## Keep share/portion claims in step with Splitify

The share/portion claim flow also exists in Splitify (`../Splitify`). Here it lives in `share-claim-dialog.js`, `claims-state.js`, `product-row.js` and the wiring in `pages/claims.js`. The two apps may look different, but their **behaviour must stay the same**. That covers:

- the pie-selection UX
- preselection when a full claim is converted
- confirming all slices as a normal full claim
- the locking rules

If a change here would make the two apps behave differently, or you notice they already do, tell the user so they can bring them back in line, or apply the same fix in both.
