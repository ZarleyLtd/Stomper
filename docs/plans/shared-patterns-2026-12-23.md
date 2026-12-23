# Shared patterns: review and plan

Status: **plan only** (review 2026-12-23). Nothing built.

This plan checks Stomper against every `jp-*` shared pattern in `cursor-sites-shared`, using the specs in `ui/`, `installable-app/`, `account/`, `supabase/`, `jp-logo/` and `feedback/`. Stomper is the reference app for the JP logo and for feedback reports inside native `<dialog>`s. It has one page (`index.html`, `data-page="player"`). `analyzer/` was left out.

## Where the app stands

| Pattern | State | Notes |
|---|---|---|
| Brief message | Done | Synced |
| Confirm dialog | **Missing** | Not synced. Instead there are two home-made confirms, a "Tap again to delete" button (`reports.js:229-242`) and a `resetConfirmDlg` `<dialog>` (`account.js:422-427`), plus two admin actions with no confirm at all (`revokeInvite` at `account.js:459`, `setAccountType` at 407) (item 1) |
| Working indicator | Synced, barely used | Loaded, but only the feedback report uses it (item 2) |
| Contextual help | Done | **?** in the top bar and every dialog |
| Installable app | Done | |
| User account | **Partly** | Connect, Register, Reset, the code dialog, links and invite preview work. Missing: Change password. Three brief messages say "Log in" instead of "Connect" (item 3) |
| Shared Supabase | Done | `CLAUDE.md` and `README.md` say never `db push` |
| JP logo | Done | Reference app |
| Feedback reports | Done | Reports is a dialog (`reports.js`) |

## Decisions for you

1. **Confirm for admin account changes?** The proposal is to confirm revoking an invite and making an account an admin (or taking admin away), but not making a reset code. Today that has its own dialog; it moves to the shared one.
2. **Working indicator: which actions?** The proposal is Add New Song (queueing the analysis), saving a fixed beat from the tap panel, and the admin actions in the account panel. Song search already shows results as they come, so leave it out.

## Plan

### 1. Shared confirm dialog (small)

The confirm spec says never to keep a second confirm UI. The shared dialog mounts inside the topmost open modal `<dialog>`, which is what Stomper needs.

1. Add `Stomper` to `$confirmTargets` in `cursor-sites-shared/scripts/sync-ui.ps1`, run it and commit in `cursor-sites-shared`.
2. `@import url('confirm-dialog.css');` at the top of `style.css` with the other synced imports, and load `assets/js/utils/confirm-dialog.js` with the other utils.
3. Replace:
   - `reports.js` "Tap again to delete" (`deleteArmed`) with `await ConfirmDialog.show({ title: 'Delete this report?', message: 'The report and its pictures are deleted for good.', confirmLabel: 'Delete', danger: true })`. Remove the `reports.delete` help text about tapping twice, if it has any.
   - `account.js` `resetConfirmDlg` (and its markup in `index.html`) with `ConfirmDialog.show({ message: 'Make a reset code for <nickname>? …', confirmLabel: 'Make code' })`.
   - `revokeInvite` and `setAccountType`: add a confirm (decision 1).
4. Theme `.confirm-dialog` in `style.css`. Add the two files to `SHELL` in `sw.js` and bump `CACHE` (currently `stomper-shell-v29`).
5. Update `CLAUDE.md`'s list of synced files to include the confirm dialog.

### 2. Working indicator where it helps (small)

Wrap the actions from decision 2 in `WorkingIndicator.withWorking(...)`:

- Add New Song in `player.js`
- the save in `tap-hint.js` (server `queue.ts`)
- the admin calls in `account.js` (`setAccountType`, `revokeInvite`, `invite`, reset code)

The synced `working-indicator.js` already mounts inside the topmost open modal `<dialog>`, so nothing extra is needed for the account panel.

### 3. Accounts: Change password and "Connect" (small)

- **Server, `stomper-api/accounts.ts`:** add `changePassword`, copied from Alex's `alex-api/accounts.ts`. It needs a session, is rate-limited per account and per IP, checks the current password, and revokes the other sessions but not the calling one. Route it in `index.ts`, and deploy `stomper-api` with `--no-verify-jwt`.
- **Account panel, `account.js`:** add **Change password** (current password, new password twice) next to Switch account and Sign out, with help key `account.changePassword`.
- **Wording:** use "Connect", not "Log in", on buttons, chips and messages:
  - `player.js:484` becomes "Connect to help fix the beat"
  - `player.js:738` and `:796` become "Connect to use Favourites" (or keep "the Favourite function", as you prefer)

### 4. Optional: help key names on Reports

The feedback spec names the Reports page keys `feedback.edit` and `feedback.markSent`. Stomper's Reports dialog uses its own `reports.*` keys (`reports.edit`, `reports.pens`, …), which cover the same controls. Leave them, or rename them to the spec's names when the Reports dialog is next changed. Nothing is broken.

## Checked and fine

- No `window.confirm` or `alert()`.
- Every shared file is in `sw.js`; the install tags are on `index.html`.
- The feedback report mounts inside open modal dialogs, as the spec describes.

## Test

On a phone, with the account panel open:

- Delete a report and revoke an invite: the shared confirm appears inside the dialog, and Cancel leaves the dialog open.
- Add a song on a slow connection: the working indicator appears inside the dialog.
- Change your password, then check that your other device is signed out.
