# Shared patterns: review and plan

Status: **plan only** (review 2026-12-23). Nothing built.

This plan checks theConfessional against every `jp-*` shared pattern in `cursor-sites-shared`, using the specs in `ui/`, `installable-app/`, `account/`, `supabase/`, `jp-logo/` and `feedback/`. Accounts were brought up to the spec on 19 Dec (`user-account-update.md`), and these owner decisions from that plan stand:

- keep the bar-bill name on the chip
- **keep `window.confirm`**
- keep the expiry times

So this plan proposes no shared confirm dialog.

The claim flow on `index.html` must keep behaving like Splitify's (`../Splitify/CLAUDE.md`, "Keep share/portion claims in step"). Item 1 brings it closer: Splitify already uses the shared brief message for the same feedback.

## Where the app stands

| Pattern | State | Notes |
|---|---|---|
| Brief message | **Partly** | Synced, but loaded only on `poweruser.html`. The claims page uses two inline copies of the pattern instead (`claims.js` around 760, "Claimed by …", and `showInfoMessage` at 802), styled by `.claims-info-message` in `style.css`. Some `alert()` calls are no-op feedback (item 1) |
| Confirm dialog | Not used, **by decision** | 4 `window.confirm` calls (reset code, delete payment, delete bill, delete report), kept by the owner on 19 Dec |
| Working indicator | **Missing** | Bill-image compress and upload, claim submit ("Processing…"), God Mode saves and deletes, and Create image show only button text (item 2) |
| Contextual help | Not added | See decision 2 |
| Installable app | Done | |
| User account | Done | Code dialog, links, preview, Change password (19 Dec) |
| Shared Supabase | Mostly | `CLAUDE.md` is right; `docs/supabase-migration-runbook.md` still treats `db push` as the default. `supabase/.temp/` is committed (item 3) |
| JP logo | Done | |
| Feedback reports | Done | |

## Decisions for you

1. **Errors in `alert()`:** "Failed to load bill", "Submit failed", "Delete failed", "Copy failed", "Image capture is not available", "Failed to create image". The spec says errors that need the user to act go in an alert banner or modal, and the native alert is one. The proposal is to leave them, and move only the no-op messages (item 1).
2. **Contextual help: add it or not?** The claims page is simple. God Mode has many controls, but it is for a few people who know it. The proposal is not now.

## Plan

### 1. Claims page → shared brief message (small)

1. Load `assets/css/brief-message.css` and `assets/js/utils/brief-message.js` on `index.html` (and `feedback.html` if it ever shows one).
2. In `claims.js`, replace the "Claimed by …" message (around line 760) and `showInfoMessage` (802) with `BriefMessage.show(text, anchorEl, { durationMs: 1000, disableElement: submitBtn })`. Use `placement: 'above'` for the "Claimed by" one, which today sits above the button. Delete both inline functions and the `.claims-info-message*` rules in `style.css`, keeping any theme values as `--brief-msg-*` variables.
3. Move these no-op `alert()`s to brief messages next to the control:
   - `claims.js:665` ("This has already been claimed by …"): the spec's own example for this app is "claimed by …" on slots
   - `claims.js:896` ("Please enter your name first.")
   - `poweruser.js:1457` ("No claims to copy for this bill.")
4. Compare the wording and timing with Splitify's (`bill.js:309` and `:319`, 1200 ms) so the two apps say the same thing. If they differ, choose one and change both.
5. Add the files to `SHELL` in `sw.js` and bump `CACHE` (currently `theconfessional-shell-v15`).
6. Add `docs/UI_BRIEF_MESSAGE.md`, a few lines linking to the canonical spec.

### 2. Working indicator (medium)

1. Add `theConfessional` to `$workingTargets` in `cursor-sites-shared/scripts/sync-ui.ps1`, run it and commit in `cursor-sites-shared`.
2. Load `working-indicator.css` and `working-indicator.js` on all three pages.
3. Wrap these in `WorkingIndicator.withWorking(...)`:
   - `poweruser.js:1762` (compress and upload the bill image)
   - `poweruser.js:459`, `:788` and `:2167` (saves)
   - `poweruser.js:428` (delete)
   - `claims.js:843` (claim submit)
   - `financial-overview.js:173` (Create image)
   - `feedback.js:320` and `:370`
4. Splitify uses the working indicator for its claim submit. Check it matches what item 2 does on the claims page.
5. Update the `sw.js` shell and cache.

### 3. Supabase docs and temp files (small)

- `docs/supabase-migration-runbook.md:8` says "use `supabase db query --linked -f <file>` if `db push` history does not match", which reads as if `db push` were the normal way. Change it to the `jp-shared-supabase` steps (`supabase migration new`, MCP `apply_migration`, check with `execute_sql`; never `db push`), or mark the runbook as historical.
- `supabase/.temp/` is committed (9 files, one modified now). Add it to `.gitignore` and run `git rm -r --cached supabase/.temp`.

### 4. Housekeeping (small)

`git status` shows `assets/icons/jpLogo-animated.svg` as modified. Only its line endings differ from the shared copy. Commit it with the next sync, or restore it.

## Checked and fine

- The account checklist is complete; the chip showing the bar-bill name is a documented exception.
- Feedback reports match the spec, including edit, marks and attach on the Reports page.
- Every page has the install tags and the JP logo; `sw.js` precaches all the shared files.

## Test

On a phone:

- Tap a slot someone else claimed: the brief message appears above it and goes after a second.
- Submit with nothing claimed: "Nothing claimed" appears and Submit is disabled while it shows.
- Upload a bill image in God Mode on a slow connection: the working indicator appears.
