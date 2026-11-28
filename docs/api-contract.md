# theConfessional API Contract

This contract is implemented by `supabase/functions/theconfessional-api/index.ts` and consumed by `assets/js/utils/api.js`.

- GET `action=dates` -> `[{ date: "YYYY-MM-DD", open: boolean }]`
- GET `action=bill&date=YYYY-MM-DD` -> `{ items: BillItem[], metadata: { billImageUrl: string|null, totalPaid: number|null } }`
- GET `action=claims&date=YYYY-MM-DD` -> `Claim[]`
- GET `action=config` -> `string[]`
- GET `action=productIcons` -> `[{ product: string, image: string }]`
- GET `action=getBillImage&date=YYYY-MM-DD` -> `{ mimeType: string, base64: string }`
- GET `action=getAllBillsFull` -> `{ bills: [{ date, open, inFlight, items: BillItem[], claims: Claim[] }] }`
- GET `action=getBillsSummary` -> `{ bills: [{ date, open, inFlight, hasClaims, allClaimed }] }`
- GET `action=getBillFull&date=YYYY-MM-DD` -> `{ date, open, inFlight, totalPaid, items, claims }`

- POST `action=submitClaims` payload `{ date, userName, claims: [{ rowIndex, unitIndex, portionCount?, portions? }] }`
  -> `{ ok: true, count: number, claims: Claim[] }`
  - Omit `portions` (or empty) for a full claim of that unit (`portion_count=1`).
  - Share claim: `{ rowIndex, unitIndex, portionCount: 2..10, portions: [indexes] }` — one DB row per portion index.
- POST `action=analyzeBillImage` payload `{ base64, mimeType, geminiModel? }`
  -> `{ jobId, date, billTotal }`
- POST `action=completeBillUpload` payload `{ jobId, base64, mimeType, paidAmount? }`
  -> `{ date, billTotal, tipAmount, totalPaid }`
- POST `action=updateBillTotalPaid` payload `{ date, totalPaid }`
  -> `{ date, billTotal, tipAmount, totalPaid }`
- POST `action=deleteBill` payload `{ date }` -> `{ ok: true }`
- POST `action=setBillOpen` payload `{ date, open }` -> `{ ok: true, open }`
- GET `action=getFinancialOverview` -> `{ billDate, rows[], footer, balances[] }`
- GET `action=getUserBalanceInfo` -> `{ users: [{ userName, balance, latestBillDue, latestBillDate }] }`
- GET `action=getAllTransactions` -> `{ transactions: [{ date, type: 'opening'|'bill'|'payment', description, amount, billDate, userName }] }` — description format: `{Name} - Opening balance|Bill|Payment`. Sorted newest date first; within a date: payments (most recently recorded first), then bills (display order), then opening balances
- GET `action=getUserStatement&userName=X` -> `{ userName, currentBalance, transactions[] }` — bill transactions include optional `foodItems` (comma-separated claimed items)
- POST `action=recordPayment` payload `{ userName, paymentDate, amount }` -> `{ ok: true, paymentDate, userName, amount }`

Payments table: `payment_date`, `user_name`, `amount`

Opening balances table: `user_name`, `as_of_date`, `balance`, `display_order` — defines the only financial account names; ledger bills start the day after `as_of_date`.

All responses must keep envelope: `{ error: string|null, data: unknown }`.

## Accounts (Connect-style: nickname + password)

The session token travels in the JSON body as `sessionToken` on POST, or as the `sessionToken` query parameter on admin GETs. `api.js` attaches it automatically.

**Admin only.** An active account with `level: 'admin'` is required. Without one the response is `error: "Admin access required. Connect with an admin account."`. This covers:
- GET: `getAllBillsFull`, `getBillsSummary`, `getBillFull`, `getAllTransactions`, `getUserBalanceInfo`
- POST: `analyzeBillImage`, `completeBillUpload`, `updateBillTotalPaid`, `deleteBill`, `setBillOpen`, `recordPayment`, `updatePayment`, `deletePayment`, and every account admin action below.

Everything else, including `submitClaims`, `getBillImage`, `getFinancialOverview` and `getUserStatement`, stays open to guests.

`Account` = `{ id, nickname, name, level: 'user'|'admin' }`. `name` is the linked `config_names.name`.

- POST `action=connect` payload `{ nickname, password }` -> `{ sessionToken, account: Account }`
- POST `action=register` payload `{ inviteCode, nickname, password }` -> `{ sessionToken, account: Account }`. The invite fixes the name and level.
- POST `action=resetPassword` payload `{ nickname, resetCode, newPassword }` -> `{ ok: true }`. This revokes all of the account's sessions.
- POST `action=whoAmI` (session) -> `Account`, or `error: "Session expired. Connect again."`
- POST `action=signOut` (session) -> `{ ok: true }`

Admin:
- POST `action=listAccounts` -> `{ accounts: [Account & { disabled, createdAt, lastSeenAt }], invites: [{ id, purpose, name, level, nickname, expiresAt, createdAt }], namesWithoutAccount: string[] }`
- POST `action=createInvite` payload `{ name, level }` -> `{ code, name, level, expiresAt }`. The code is single-use, lasts 30 days, and is shown only once.
- POST `action=issueResetCode` payload `{ accountId }` -> `{ code, nickname, expiresAt }`. The code is single-use and lasts 24 hours.
- POST `action=revokeInvite` payload `{ inviteId }` -> `{ ok: true }`
- POST `action=setAccountLevel` payload `{ accountId, level }` -> `{ ok: true, level }`
- POST `action=setAccountDisabled` payload `{ accountId, disabled }` -> `{ ok: true, disabled }`. Disabling an account revokes its sessions.
  - An admin can't change their own account, so at least one admin always remains.

Tables: `accounts`, `invites` and `sessions`, from migration `20261127170000_theconfessional_accounts.sql`. Passwords are stored as bcrypt hashes. Codes and tokens are stored as SHA-256 hashes.

Types:
- `BillItem` = `{ rowIndex, category, description, quantity, unit_price, total_price }`
- `Claim` = `{ date, userName, rowIndex, unitIndex, portionCount, portionIndex }`
  - Full claim: `portionCount=1`, `portionIndex=0`. Share: equal slices under a locked `portionCount` (2–10).
