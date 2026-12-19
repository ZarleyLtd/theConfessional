# Bring Connect accounts up to date with the user account spec

**Status: built 2026-12-19.** Owner's decisions: keep the bar-bill name on the chip; keep `window.confirm` (no shared ConfirmDialog); keep the expiry times.

Spec: `cursor-sites-shared/account/USER_ACCOUNT.md` (skill `jp-user-account`). References: Alex (`assets/js/components/code-dialog.js`, `openCodeFromLink`, `openChangePassword` and `changePassword` in `accounts.ts`), CrossGunsSnooker.

## Where the app stands (2026-12-19)

| Spec item | State | Where |
|---|---|---|
| Guest path works with no token | Done | claims page, bill APIs open to guests |
| Connect: nickname + password, "Connect" on the chip | Done | `account-session.js` |
| Register: invite code + nickname + password; invite fixes name and level | Done | `registerAccount` |
| Reset: nickname + reset code + new password; separate from invites; same error for wrong nickname or code; ends sessions | Done | `resetAccountPassword` |
| Codes one-time (claimed atomically), expiring, hashed; passwords bcrypt | Done | `invites` table with `purpose` |
| Token + account summary in `localStorage`, restored with `whoAmI`, cleared on expiry/disable/sign out | Done | `ConfessionalSession.restore` |
| Sign out tells the server | Done | `signOut` |
| Change event | Done | `confessional-session-changed` |
| Rate limits on Connect, Register, Reset | Done (in memory, per function instance) | `rateCheck` |
| **Change password** (current + new ×2, ends other sessions) | **Missing.** The account menu offers "Reset password" instead, which needs an admin code | — |
| **Code dialog** (big code, Share invite / Share code, Copy code, link + Copy link, expiry and "shown only now", Done) | **Partly.** An inline box on the Users screen with the code and Copy code only | `user-admin.js` |
| **Message** (invite and reset templates) | **Missing** | — |
| **Links** `?invite=<code>` and `?reset=<code>&handle=<nickname>`, removed from the address, forms filled in | **Missing** | — |
| **Invite preview** (no sign-in, rate-limited) shown on Register | **Missing** | — |
| "You are connected as *x*…" notice on Register/Reset opened from a link | **Missing** | — |
| After a reset, connected with the new password | **Differs.** Opens Connect with a notice instead | `account-session.js` |
| Confirm before making a reset code | **Missing** (makes it at once) | `user-admin.js` |
| Copy feedback as a brief message | **Missing.** The button text changes to "Copied"; `brief-message.js`/`.css` are synced in but not loaded | — |
| Chip shows the nickname when signed in | **Differs.** It shows the bar-bill name | `renderBar` |
| Contextual-help keys | Not applicable (the app has no contextual help) | — |
| Non-player accounts | Not applicable (not a player app) | — |

## Plan

### 1. Change password (small)
- **Server** `accounts.ts`: `changePassword(sb, req, body)`. It needs a session (`readSession`), rate-limits per IP and per account (`rateCheck`), checks the current password with bcrypt ("Current password is wrong."), validates the new one with `validatePassword`, saves it, and revokes the account's other sessions (`neq("id", actor.sessionId)`). Route `changePassword` in `index.ts`; document it in `docs/api-contract.md`.
- **Client** `account-session.js`: an `account-change-password` dialog (Current password, New password, New password again; `autocomplete` current/new). In the account menu, **Change password** replaces "Reset password". On success, a short "Password changed. Your other devices are signed out." message in the menu dialog.

### 2. Reset connects you (small)
- **Server:** `resetAccountPassword` still ends every session, then returns `{ sessionToken, account }` from `issueSession`.
- **Client:** store it as after Connect, instead of opening Connect again.

### 3. Invite preview (small)
- **Server:** `previewInvite({ inviteCode })`. No sign-in, rate-limited per IP. It returns `{ name, level, expiresAt }` for an unused, unexpired register code, otherwise "This invite is used or expired. Ask for a new one."
- **Client:** on the Register form, check the code when it is filled in (on blur, or at once when it came from a link) and show "This invite is for **Seán**" (plus "as an admin") above the nickname.

### 4. Code dialog, messages and links (medium)
- **New component** `assets/js/components/code-dialog.js`, copied from Alex's shape and retargeted: `CodeDialog.show`, `inviteLink`, `inviteMessage`, `resetLink`, `resetMessage`. It uses the app's `account-dialog` look and `claims-share-btn` buttons.
- **Message values:** `{App}` = The Confessional; `{about}` = "the app for claiming your share of the bar bill"; `{what}` = "claim your share of the bar bill as **Seán**" (adding "as an admin" for admin invites); `{register-link}` = "Register with an invite code". Leave out the "Already have…" paragraph (one tenant). Reset message: "Forgot password" matches the Connect form's link text.
- **Links** point at `index.html`, built with `URL`/`searchParams.set`.
- **Users screen** (`user-admin.js`): Create invite and Reset code open the code dialog instead of the inline box. Reset code asks first (item 5).
- **Link handling** in `account-session.js` (`openCodeFromLink`, called from `init`): read `invite`, or `reset` + `handle`, and remove them with `history.replaceState`.
  - Invite: open Register with the code, run the preview, and focus Nickname.
  - Reset: open Reset with the nickname and code, and focus New password.
  - If someone is connected: "You are connected as *x* on this device; registering connects you as the new account instead" (or "resetting connects you as *nickname* instead").

### 5. Shared helpers (small)
- Load `brief-message.js`/`.css` (already synced into the app) on the God Mode page, for "Copied" / "Message copied" / "Select it and copy".
- Add theConfessional to the confirm-dialog targets in `cursor-sites-shared/scripts/sync-ui.ps1`, sync, and use `ConfirmDialog` before making a reset code. The text: "You send them a link that opens Reset password with their nickname and the code filled in. It works once, for 24 hours."
- Optionally, also use it for the two `window.confirm` calls in God Mode and the Reports page's delete.

### 6. Wrap up
- Add new files to `SHELL` in `sw.js` and bump `CACHE`. Deploy `theconfessional-api`.
- Update `CLAUDE.md` (Accounts) and `docs/api-contract.md`.
- Test on a phone:
  - Change password.
  - A reset link and an invite link, each opened by a guest and by someone connected.
  - Share on the phone, and Copy message on the desktop.

No schema change is needed: `invites` already has `purpose`, `config_name`, `level` and `account_id`.

## Decisions for the owner

1. **Chip label:** keep the bar-bill name (current), or show the nickname as the spec says? The bar-bill name is what people know each other by here, so keeping it is a reasonable exception. The account menu already shows both.
2. **Confirm dialog:** adopt the shared `ConfirmDialog` (item 5), or keep `window.confirm` as the rest of the app does?
3. **Invite expiry:** invites last 30 days and reset codes 24 hours. Keep as is?
