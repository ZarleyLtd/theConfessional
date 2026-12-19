// Connect-style user accounts: one-time invite codes, nickname + password, sessions.
// Passwords: bcrypt (bcryptjs, cost 10). Invite/reset codes and session tokens: SHA-256 hex.
// Each account is linked to one bar-bill name (config_names.name) and has a level: user | admin.

import bcrypt from "https://esm.sh/bcryptjs@2.4.3";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

type Sb = ReturnType<typeof createClient>;

const BCRYPT_COST = 10;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const NICKNAME_RE = /^[a-z0-9]{3,20}$/;
const SESSION_DAYS = 90;
const INVITE_DAYS = 30;
const RESET_HOURS = 24;
const LEVELS = ["user", "admin"];

export const SESSION_EXPIRED = "Session expired. Connect again.";
export const ADMIN_REQUIRED = "Admin access required. Connect with an admin account.";

export type PublicAccount = {
  id: string;
  nickname: string;
  name: string;
  level: string;
};

type Actor = PublicAccount & { sessionId: string };

type RateBucket = { n: number; reset: number };
const rateBuckets = new Map<string, RateBucket>();

function randomCode(len = 8) {
  let s = "";
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  for (let i = 0; i < len; i++) s += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  return s;
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function normCode(value: unknown) {
  return String(value ?? "").trim().toUpperCase().replace(/[\s-]+/g, "");
}

function normNickname(value: unknown) {
  return String(value ?? "").trim().toLowerCase();
}

async function sha256Hex(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function clientIp(req: Request) {
  const fwd = req.headers.get("x-forwarded-for") || "";
  return fwd.split(",")[0]!.trim() || req.headers.get("cf-connecting-ip") || "unknown";
}

function rateCheck(key: string, max = 10, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now > bucket.reset) {
    rateBuckets.set(key, { n: 1, reset: now + windowMs });
    return;
  }
  if (bucket.n >= max) throw new Error("Too many attempts. Try again later.");
  bucket.n += 1;
}

function validateNickname(nickname: string) {
  if (!NICKNAME_RE.test(nickname)) {
    throw new Error("Nickname must be 3 to 20 letters or digits, with no spaces.");
  }
}

function validatePassword(password: string) {
  if (password.length < 8) throw new Error("Password must be at least 8 characters.");
  if (password.length > 72) throw new Error("Password must be at most 72 characters.");
}

function validateLevel(level: unknown) {
  const l = String(level ?? "").trim();
  if (!LEVELS.includes(l)) throw new Error("Level must be user or admin.");
  return l;
}

function publicAccount(row: Record<string, unknown>): PublicAccount {
  return {
    id: String(row.id),
    nickname: String(row.nickname),
    name: String(row.config_name),
    level: String(row.level),
  };
}

function check<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data;
}

function hoursFromNow(hours: number) {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

async function issueSession(sb: Sb, accountId: string) {
  const token = randomToken();
  check(await sb.from("sessions").insert({
    account_id: accountId,
    token_hash: await sha256Hex(token),
    expires_at: hoursFromNow(SESSION_DAYS * 24),
  }));
  check(await sb.from("accounts").update({ last_seen_at: new Date().toISOString() }).eq("id", accountId));
  return token;
}

async function revokeAllSessions(sb: Sb, accountId: string) {
  check(await sb.from("sessions").update({ revoked_at: new Date().toISOString() })
    .eq("account_id", accountId).is("revoked_at", null));
}

/** Returns the signed-in account for a session token, or null. Slides the session expiry. */
export async function readSession(sb: Sb, token: unknown): Promise<Actor | null> {
  const raw = typeof token === "string" ? token.trim() : "";
  if (!raw) return null;
  const nowIso = new Date().toISOString();
  const session = check(await sb.from("sessions")
    .select("id, account_id, expires_at, revoked_at")
    .eq("token_hash", await sha256Hex(raw))
    .is("revoked_at", null)
    .gt("expires_at", nowIso)
    .maybeSingle()) as Record<string, unknown> | null;
  if (!session) return null;
  const account = check(await sb.from("accounts")
    .select("id, nickname, config_name, level, disabled_at")
    .eq("id", session.account_id)
    .maybeSingle()) as Record<string, unknown> | null;
  if (!account || account.disabled_at) return null;
  check(await sb.from("sessions").update({
    expires_at: hoursFromNow(SESSION_DAYS * 24),
    last_seen_at: nowIso,
  }).eq("id", session.id));
  check(await sb.from("accounts").update({ last_seen_at: nowIso }).eq("id", account.id));
  return { ...publicAccount(account), sessionId: String(session.id) };
}

/** Throws unless the token belongs to an active admin account. */
export async function requireAdmin(sb: Sb, token: unknown): Promise<Actor> {
  const actor = await readSession(sb, token);
  if (!actor || actor.level !== "admin") throw new Error(ADMIN_REQUIRED);
  return actor;
}

export async function registerAccount(sb: Sb, req: Request, body: Record<string, unknown>) {
  rateCheck("register:" + clientIp(req));
  const inviteCode = normCode(body.inviteCode);
  const nickname = normNickname(body.nickname);
  const password = String(body.password ?? "");
  if (!inviteCode) throw new Error("Invite code is required.");
  validateNickname(nickname);
  validatePassword(password);

  const taken = check(await sb.from("accounts").select("id").eq("nickname", nickname).maybeSingle());
  if (taken) throw new Error("That nickname is already taken.");

  // Claim the invite atomically: only one request can flip used_at from null.
  const invite = check(await sb.from("invites")
    .update({ used_at: new Date().toISOString() })
    .eq("code_hash", await sha256Hex(inviteCode))
    .eq("purpose", "register")
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .select("id, config_name, level")
    .maybeSingle()) as Record<string, unknown> | null;
  if (!invite) throw new Error("Invite code is invalid, used, or expired.");

  const inserted = await sb.from("accounts").insert({
    nickname,
    password_hash: bcrypt.hashSync(password, BCRYPT_COST),
    config_name: invite.config_name,
    level: invite.level,
  }).select("id, nickname, config_name, level").single();
  if (inserted.error) {
    // Give the invite back so it can be retried.
    await sb.from("invites").update({ used_at: null }).eq("id", invite.id);
    if (inserted.error.code === "23505") {
      throw new Error("That nickname is taken, or this name already has an account.");
    }
    throw new Error(inserted.error.message);
  }
  const account = inserted.data as Record<string, unknown>;
  check(await sb.from("invites").update({ account_id: account.id }).eq("id", invite.id));
  return { sessionToken: await issueSession(sb, String(account.id)), account: publicAccount(account) };
}

export async function connectAccount(sb: Sb, req: Request, body: Record<string, unknown>) {
  rateCheck("connect:" + clientIp(req));
  const nickname = normNickname(body.nickname);
  const password = String(body.password ?? "");
  if (!nickname || !password) throw new Error("Nickname and password are required.");
  rateCheck("connect-n:" + nickname, 8);
  const account = check(await sb.from("accounts")
    .select("id, nickname, config_name, level, password_hash, disabled_at")
    .eq("nickname", nickname)
    .maybeSingle()) as Record<string, unknown> | null;
  if (!account || !bcrypt.compareSync(password, String(account.password_hash))) {
    throw new Error("Nickname or password is wrong.");
  }
  if (account.disabled_at) throw new Error("This account has been disabled.");
  return { sessionToken: await issueSession(sb, String(account.id)), account: publicAccount(account) };
}

export async function resetAccountPassword(sb: Sb, req: Request, body: Record<string, unknown>) {
  rateCheck("reset:" + clientIp(req));
  const nickname = normNickname(body.nickname);
  const resetCode = normCode(body.resetCode);
  const newPassword = String(body.newPassword ?? "");
  if (!nickname || !resetCode) throw new Error("Nickname and reset code are required.");
  validatePassword(newPassword);
  const account = check(await sb.from("accounts")
    .select("id, disabled_at").eq("nickname", nickname).maybeSingle()) as Record<string, unknown> | null;
  if (!account) throw new Error("Nickname or reset code is wrong.");
  if (account.disabled_at) throw new Error("This account has been disabled.");
  const invite = check(await sb.from("invites")
    .update({ used_at: new Date().toISOString() })
    .eq("account_id", account.id)
    .eq("code_hash", await sha256Hex(resetCode))
    .eq("purpose", "reset")
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .select("id")
    .maybeSingle());
  if (!invite) throw new Error("Nickname or reset code is wrong.");
  check(await sb.from("accounts").update({
    password_hash: bcrypt.hashSync(newPassword, BCRYPT_COST),
    updated_at: new Date().toISOString(),
  }).eq("id", account.id));
  await revokeAllSessions(sb, String(account.id));
  // Connected with the new password on this device; every other device is signed out.
  const fresh = check(await sb.from("accounts")
    .select("id, nickname, config_name, level").eq("id", account.id).single()) as Record<string, unknown>;
  return { ok: true, sessionToken: await issueSession(sb, String(account.id)), account: publicAccount(fresh) };
}

/** Signed in: a new password, given the current one. Ends the account's other sessions, keeps this one. */
export async function changePassword(sb: Sb, req: Request, body: Record<string, unknown>) {
  const actor = await readSession(sb, body.sessionToken);
  if (!actor) throw new Error(SESSION_EXPIRED);
  rateCheck("chpw:" + clientIp(req));
  rateCheck("chpw-a:" + actor.id, 8);
  const current = String(body.currentPassword ?? "");
  const next = String(body.newPassword ?? "");
  validatePassword(next);
  const row = check(await sb.from("accounts")
    .select("password_hash").eq("id", actor.id).maybeSingle()) as Record<string, unknown> | null;
  if (!row || !bcrypt.compareSync(current, String(row.password_hash))) {
    throw new Error("Current password is wrong.");
  }
  check(await sb.from("accounts").update({
    password_hash: bcrypt.hashSync(next, BCRYPT_COST),
    updated_at: new Date().toISOString(),
  }).eq("id", actor.id));
  check(await sb.from("sessions").update({ revoked_at: new Date().toISOString() })
    .eq("account_id", actor.id).neq("id", actor.sessionId).is("revoked_at", null));
  return { ok: true };
}

/** No sign-in: what an unused invite is for, shown on the Register form. */
export async function previewInvite(sb: Sb, req: Request, body: Record<string, unknown>) {
  rateCheck("preview:" + clientIp(req), 30);
  const inviteCode = normCode(body.inviteCode);
  if (!inviteCode) throw new Error("Invite code is required.");
  const invite = check(await sb.from("invites")
    .select("config_name, level, expires_at")
    .eq("code_hash", await sha256Hex(inviteCode))
    .eq("purpose", "register")
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle()) as Record<string, unknown> | null;
  if (!invite) throw new Error("This invite code is wrong, used or expired. Ask for a new one.");
  return { name: invite.config_name, level: invite.level, expiresAt: invite.expires_at };
}

export async function signOutAccount(sb: Sb, token: unknown) {
  const raw = typeof token === "string" ? token.trim() : "";
  if (!raw) return { ok: true };
  check(await sb.from("sessions").update({ revoked_at: new Date().toISOString() })
    .eq("token_hash", await sha256Hex(raw)).is("revoked_at", null));
  return { ok: true };
}

export async function whoAmIAccount(sb: Sb, token: unknown) {
  const actor = await readSession(sb, token);
  if (!actor) throw new Error(SESSION_EXPIRED);
  const { sessionId: _ignored, ...account } = actor;
  return account;
}

// ---------- Admin ----------

export async function listAccounts(sb: Sb) {
  const accounts = check(await sb.from("accounts")
    .select("id, nickname, config_name, level, disabled_at, created_at, last_seen_at")
    .order("config_name")) as Record<string, unknown>[];
  const invites = check(await sb.from("invites")
    .select("id, purpose, config_name, level, account_id, expires_at, created_at")
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })) as Record<string, unknown>[];
  const names = check(await sb.from("config_names").select("name").order("name")) as { name: string }[];
  const withAccount = new Set(accounts.map((a) => String(a.config_name)));
  const nicknameById = new Map(accounts.map((a) => [String(a.id), String(a.nickname)]));
  return {
    accounts: accounts.map((a) => ({
      ...publicAccount(a),
      disabled: a.disabled_at != null,
      createdAt: a.created_at,
      lastSeenAt: a.last_seen_at,
    })),
    invites: invites.map((i) => ({
      id: i.id,
      purpose: i.purpose,
      name: i.config_name,
      level: i.level,
      nickname: i.account_id ? nicknameById.get(String(i.account_id)) ?? null : null,
      expiresAt: i.expires_at,
      createdAt: i.created_at,
    })),
    namesWithoutAccount: names.map((n) => n.name).filter((n) => !withAccount.has(n)),
  };
}

export async function createInvite(sb: Sb, body: Record<string, unknown>) {
  const name = String(body.name ?? "").trim();
  const level = validateLevel(body.level ?? "user");
  if (!name) throw new Error("Choose the name this invite is for.");
  const known = check(await sb.from("config_names").select("name").eq("name", name).maybeSingle());
  if (!known) throw new Error("That name is not in the list.");
  const existing = check(await sb.from("accounts").select("id").eq("config_name", name).maybeSingle());
  if (existing) throw new Error(name + " already has an account.");
  const code = randomCode(8);
  const expiresAt = hoursFromNow(INVITE_DAYS * 24);
  check(await sb.from("invites").insert({
    purpose: "register",
    code_hash: await sha256Hex(code),
    config_name: name,
    level,
    expires_at: expiresAt,
  }));
  return { code, name, level, expiresAt };
}

export async function issueResetCode(sb: Sb, body: Record<string, unknown>) {
  const accountId = String(body.accountId ?? "").trim();
  if (!accountId) throw new Error("Choose the account that needs a reset code.");
  const account = check(await sb.from("accounts")
    .select("id, nickname").eq("id", accountId).maybeSingle()) as Record<string, unknown> | null;
  if (!account) throw new Error("Account not found.");
  const code = randomCode(8);
  const expiresAt = hoursFromNow(RESET_HOURS);
  check(await sb.from("invites").insert({
    purpose: "reset",
    code_hash: await sha256Hex(code),
    account_id: accountId,
    expires_at: expiresAt,
  }));
  return { code, nickname: account.nickname, expiresAt };
}

export async function revokeInvite(sb: Sb, body: Record<string, unknown>) {
  const inviteId = String(body.inviteId ?? "").trim();
  if (!inviteId) throw new Error("inviteId required");
  const row = check(await sb.from("invites").update({ used_at: new Date().toISOString() })
    .eq("id", inviteId).is("used_at", null).select("id").maybeSingle());
  if (!row) throw new Error("Invite not found.");
  return { ok: true };
}

/** Admins can't demote or disable themselves, so there is always at least one active admin. */
function guardAdminChange(actor: Actor, accountId: string) {
  if (accountId === actor.id) throw new Error("You can't change your own account here. Ask another admin.");
}

export async function setAccountLevel(sb: Sb, actor: Actor, body: Record<string, unknown>) {
  const accountId = String(body.accountId ?? "").trim();
  if (!accountId) throw new Error("accountId required");
  const level = validateLevel(body.level);
  guardAdminChange(actor, accountId);
  const row = check(await sb.from("accounts")
    .update({ level, updated_at: new Date().toISOString() })
    .eq("id", accountId).select("id, level").maybeSingle()) as Record<string, unknown> | null;
  if (!row) throw new Error("Account not found.");
  return { ok: true, level: row.level };
}

export async function setAccountDisabled(sb: Sb, actor: Actor, body: Record<string, unknown>) {
  const accountId = String(body.accountId ?? "").trim();
  if (!accountId) throw new Error("accountId required");
  const disabled = body.disabled === true || body.disabled === "true";
  guardAdminChange(actor, accountId);
  const row = check(await sb.from("accounts").update({
    disabled_at: disabled ? new Date().toISOString() : null,
    updated_at: new Date().toISOString(),
  }).eq("id", accountId).select("id").maybeSingle());
  if (!row) throw new Error("Account not found.");
  if (disabled) await revokeAllSessions(sb, accountId);
  return { ok: true, disabled };
}
