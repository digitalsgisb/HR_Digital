// Sign-in and user management for the HR workspace.
// Admins create users with a username and password. Signing in sets an HttpOnly cookie that
// holds a random token; the database keeps only the token's SHA-256 hash (UserSession).
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { appRoles, type AppRole, type AuthUser, type ManagedUser } from "@hr-training/shared";
import { prisma } from "./prisma.js";

const scrypt = promisify(scryptCallback) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

export const sessionCookie = "hrd_session";
const sessionDays = 7;
const sessionLifetimeMs = sessionDays * 24 * 60 * 60 * 1000;
// Refresh lastSeenAt/expiresAt at most this often, so normal browsing doesn't write on every request.
const touchEveryMs = 5 * 60 * 1000;

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

// ---- Passwords ---------------------------------------------------------------------------

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [scheme, saltText, hashText] = stored.split("$");
  if (scheme !== "scrypt" || !saltText || !hashText) return false;
  const expected = Buffer.from(hashText, "base64");
  const actual = await scrypt(password, Buffer.from(saltText, "base64"), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// A real hash to compare against when the username doesn't exist, so the response takes as long.
const dummyHash = hashPassword(randomBytes(12).toString("hex"));

// ---- Validation --------------------------------------------------------------------------

const usernameSchema = z.string().trim().toLowerCase()
  .min(3, "Username must be at least 3 characters.").max(40, "Username must be 40 characters or fewer.")
  .regex(/^[a-z0-9._-]+$/, "Username can use letters, numbers, dots, dashes and underscores only.");
const passwordSchema = z.string().min(8, "Password must be at least 8 characters.").max(200, "Password is too long.");
const displayNameSchema = z.string().trim().min(1, "Enter the person's name.").max(120);
const emailSchema = z.string().trim().toLowerCase().email("Enter a valid email address.").max(200).nullable().optional()
  .or(z.literal("").transform(() => null));
const roleSchema = z.enum(appRoles, { errorMap: () => ({ message: "Choose Admin, Staff or Viewer." }) });

// ---- Shapes sent to the browser ----------------------------------------------------------

type UserRow = { id: string; username: string; email: string | null; displayName: string; role: string; active: boolean; lastLoginAt: Date | null; createdAt: Date };

const toAppRole = (role: string): AppRole => (appRoles as readonly string[]).includes(role) ? role as AppRole : "VIEWER";
const toAuthUser = (user: UserRow): AuthUser => ({ id: user.id, username: user.username, displayName: user.displayName, email: user.email, role: toAppRole(user.role) });
const toManagedUser = (user: UserRow): ManagedUser => ({
  ...toAuthUser(user), active: user.active, lastLoginAt: user.lastLoginAt?.toISOString() ?? null, createdAt: user.createdAt.toISOString()
});
const userSelect = { id: true, username: true, email: true, displayName: true, role: true, active: true, lastLoginAt: true, createdAt: true } as const;

// ---- Sessions ----------------------------------------------------------------------------

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

const readCookie = (req: Request, name: string) => {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return undefined;
};

const cookieOptions = (req: Request) => ({ httpOnly: true, sameSite: "lax" as const, secure: req.secure, path: "/" });

async function startSession(req: Request, res: Response, userId: string) {
  const token = randomBytes(32).toString("base64url");
  await prisma.userSession.create({ data: {
    tokenHash: hashToken(token), userId, userAgent: req.get("user-agent")?.slice(0, 300) ?? null, expiresAt: new Date(Date.now() + sessionLifetimeMs)
  } });
  res.cookie(sessionCookie, token, { ...cookieOptions(req), maxAge: sessionLifetimeMs });
}

type SignedIn = { user: AuthUser; sessionId: string };

/** The signed-in user for this request, or null. Expired sessions and deactivated users count as signed out. */
async function currentSession(req: Request): Promise<SignedIn | null> {
  const token = readCookie(req, sessionCookie);
  if (!token) return null;
  const session = await prisma.userSession.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: { select: userSelect } } });
  if (!session || session.expiresAt.getTime() <= Date.now() || !session.user.active) return null;
  if (Date.now() - session.lastSeenAt.getTime() > touchEveryMs) {
    await prisma.userSession.update({ where: { id: session.id }, data: { lastSeenAt: new Date(), expiresAt: new Date(Date.now() + sessionLifetimeMs) } }).catch(() => undefined);
  }
  return { user: toAuthUser(session.user), sessionId: session.id };
}

export const signedInUser = (res: Response) => res.locals.auth as SignedIn | undefined;

// ---- Login throttling --------------------------------------------------------------------

const failedLogins = new Map<string, { count: number; first: number }>();
const maxFailures = 8;
const failureWindowMs = 15 * 60 * 1000;
const loginKey = (req: Request, username: string) => `${req.ip}|${username}`;
const isLockedOut = (key: string) => {
  const entry = failedLogins.get(key);
  if (!entry) return false;
  if (Date.now() - entry.first > failureWindowMs) { failedLogins.delete(key); return false; }
  return entry.count >= maxFailures;
};
const recordFailure = (key: string) => {
  const entry = failedLogins.get(key);
  if (!entry || Date.now() - entry.first > failureWindowMs) failedLogins.set(key, { count: 1, first: Date.now() });
  else entry.count += 1;
};

// ---- Middleware --------------------------------------------------------------------------

const readOnlyMethods = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Guards every /api route except health and sign-in. Viewers may only read.
 * Mounted on "/api", so req.path here is relative to it.
 */
export function requireSignIn() {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.path === "/health" || req.path.startsWith("/auth/")) { next(); return; }
    try {
      const auth = await currentSession(req);
      if (!auth) { res.status(401).json({ message: "Please sign in to continue.", code: "SIGNED_OUT" }); return; }
      if (auth.user.role === "VIEWER" && !readOnlyMethods.has(req.method)) {
        res.status(403).json({ message: "Your account is view-only. Ask an HR Digital admin if you need to make changes." });
        return;
      }
      res.locals.auth = auth;
      next();
    } catch (error) { next(error); }
  };
}

const requireAdmin = (_req: Request, res: Response, next: NextFunction) => {
  const auth = signedInUser(res);
  if (!auth) { res.status(401).json({ message: "Please sign in to continue.", code: "SIGNED_OUT" }); return; }
  if (auth.user.role !== "HR_ADMIN") { res.status(403).json({ message: "Only HR Digital admins can manage users." }); return; }
  next();
};

// ---- Routes ------------------------------------------------------------------------------

/** /api/auth/*: who am I, first-admin setup, sign in/out, change own password, sign out other browsers. */
export function createAuthRouter() {
  const router = express.Router();

  router.get("/auth/status", async (req, res, next) => {
    try {
      const auth = await currentSession(req);
      const needsSetup = auth ? false : (await prisma.userAccount.count()) === 0;
      res.set("Cache-Control", "no-store").json({ user: auth?.user ?? null, needsSetup });
    } catch (error) { next(error); }
  });

  // Creates the first admin. Only works while there are no users at all.
  router.post("/auth/setup", async (req, res, next) => {
    try {
      const input = z.object({ displayName: displayNameSchema, username: usernameSchema, password: passwordSchema }).parse(req.body);
      const { password, ...details } = input;
      const passwordHash = await hashPassword(password);
      const user = await prisma.$transaction(async (tx) => {
        if (await tx.userAccount.count()) throw httpError(409, "HR Digital already has users. Sign in instead.");
        return tx.userAccount.create({ data: { ...details, passwordHash, role: "HR_ADMIN", lastLoginAt: new Date() }, select: userSelect });
      });
      await startSession(req, res, user.id);
      res.status(201).json({ user: toAuthUser(user) });
    } catch (error) { next(error); }
  });

  router.post("/auth/login", async (req, res, next) => {
    try {
      const input = z.object({ username: z.string().trim().toLowerCase().min(1, "Enter your username."), password: z.string().min(1, "Enter your password.") }).parse(req.body);
      const key = loginKey(req, input.username);
      if (isLockedOut(key)) { res.status(429).json({ message: "Too many failed attempts. Wait 15 minutes, or ask an admin to reset your password." }); return; }
      const user = await prisma.userAccount.findUnique({ where: { username: input.username } });
      const valid = user ? await verifyPassword(input.password, user.passwordHash) : (await verifyPassword(input.password, await dummyHash), false);
      if (!user || !valid) { recordFailure(key); res.status(401).json({ message: "Username or password is incorrect." }); return; }
      if (!user.active) { res.status(403).json({ message: "This account is turned off. Ask an HR Digital admin to turn it back on." }); return; }
      failedLogins.delete(key);
      await prisma.userAccount.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      await startSession(req, res, user.id);
      res.json({ user: toAuthUser(user) });
    } catch (error) { next(error); }
  });

  router.post("/auth/logout", async (req, res, next) => {
    try {
      const token = readCookie(req, sessionCookie);
      if (token) await prisma.userSession.deleteMany({ where: { tokenHash: hashToken(token) } });
      res.clearCookie(sessionCookie, cookieOptions(req));
      res.json({ message: "Signed out." });
    } catch (error) { next(error); }
  });

  router.post("/auth/password", async (req, res, next) => {
    try {
      const auth = await currentSession(req);
      if (!auth) { res.status(401).json({ message: "Please sign in to continue.", code: "SIGNED_OUT" }); return; }
      const input = z.object({ currentPassword: z.string().min(1, "Enter your current password."), newPassword: passwordSchema }).parse(req.body);
      const user = await prisma.userAccount.findUniqueOrThrow({ where: { id: auth.user.id } });
      if (!await verifyPassword(input.currentPassword, user.passwordHash)) { res.status(400).json({ message: "Current password is incorrect." }); return; }
      await prisma.userAccount.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(input.newPassword) } });
      // Other browsers signed in with the old password are signed out.
      await prisma.userSession.deleteMany({ where: { userId: user.id, id: { not: auth.sessionId } } });
      res.json({ message: "Password changed. Other browsers were signed out." });
    } catch (error) { next(error); }
  });

  router.post("/auth/sessions/revoke-others", async (req, res, next) => {
    try {
      const auth = await currentSession(req);
      if (!auth) { res.status(401).json({ message: "Please sign in to continue.", code: "SIGNED_OUT" }); return; }
      const { count } = await prisma.userSession.deleteMany({ where: { userId: auth.user.id, id: { not: auth.sessionId } } });
      res.json({ message: count ? `Signed out ${count} other browser${count === 1 ? "" : "s"}.` : "No other browsers were signed in." });
    } catch (error) { next(error); }
  });

  return router;
}

/** /api/users: admin-only user management. Mount after requireSignIn(). */
export function createUsersRouter() {
  const router = express.Router();
  router.use("/users", requireAdmin);

  // Refuse changes that would leave nobody able to manage users.
  const assertAnotherActiveAdmin = async (excludingId: string) => {
    const others = await prisma.userAccount.count({ where: { role: "HR_ADMIN", active: true, id: { not: excludingId } } });
    if (!others) throw httpError(400, "HR Digital needs at least one active admin. Make someone else an admin first.");
  };
  const duplicateMessage = (error: unknown) => {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      const target = String((error as { meta?: { target?: unknown } }).meta?.target ?? "");
      return target.includes("email") ? "Another user already has this email." : "This username is already taken.";
    }
    return null;
  };

  router.get("/users", async (_req, res, next) => {
    try {
      const users = await prisma.userAccount.findMany({ select: userSelect, orderBy: [{ active: "desc" }, { displayName: "asc" }] });
      res.json(users.map(toManagedUser));
    } catch (error) { next(error); }
  });

  router.post("/users", async (req, res, next) => {
    try {
      const input = z.object({ displayName: displayNameSchema, username: usernameSchema, email: emailSchema, role: roleSchema, password: passwordSchema }).parse(req.body);
      const { password, ...rest } = input;
      const user = await prisma.userAccount.create({ data: { ...rest, email: rest.email ?? null, passwordHash: await hashPassword(password) }, select: userSelect });
      res.status(201).json(toManagedUser(user));
    } catch (error) {
      const message = duplicateMessage(error);
      if (message) { res.status(409).json({ message }); return; }
      next(error);
    }
  });

  router.patch("/users/:id", async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const input = z.object({ displayName: displayNameSchema.optional(), username: usernameSchema.optional(), email: emailSchema, role: roleSchema.optional(), active: z.boolean().optional() }).parse(req.body);
      const existing = await prisma.userAccount.findUnique({ where: { id } });
      if (!existing) throw httpError(404, "User not found.");
      const me = signedInUser(res)!.user;
      if (id === me.id && input.active === false) throw httpError(400, "You can't turn off your own account.");
      const losesAdmin = existing.role === "HR_ADMIN" && existing.active && ((input.role && input.role !== "HR_ADMIN") || input.active === false);
      if (losesAdmin) await assertAnotherActiveAdmin(id);
      const user = await prisma.userAccount.update({ where: { id }, data: { ...input, ...(input.email !== undefined ? { email: input.email ?? null } : {}) }, select: userSelect });
      if (input.active === false) await prisma.userSession.deleteMany({ where: { userId: id } });
      res.json(toManagedUser(user));
    } catch (error) {
      const message = duplicateMessage(error);
      if (message) { res.status(409).json({ message }); return; }
      next(error);
    }
  });

  router.post("/users/:id/password", async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const { password } = z.object({ password: passwordSchema }).parse(req.body);
      const existing = await prisma.userAccount.findUnique({ where: { id } });
      if (!existing) throw httpError(404, "User not found.");
      await prisma.userAccount.update({ where: { id }, data: { passwordHash: await hashPassword(password) } });
      // Sign the person out everywhere (except the admin's own current browser) so the new password takes effect.
      const current = signedInUser(res)!;
      await prisma.userSession.deleteMany({ where: { userId: id, ...(id === current.user.id ? { id: { not: current.sessionId } } : {}) } });
      res.json({ message: `Password updated for ${existing.displayName}.` });
    } catch (error) { next(error); }
  });

  router.delete("/users/:id", async (req, res, next) => {
    try {
      const id = String(req.params.id);
      if (id === signedInUser(res)!.user.id) throw httpError(400, "You can't delete your own account.");
      const existing = await prisma.userAccount.findUnique({ where: { id } });
      if (!existing) throw httpError(404, "User not found.");
      if (existing.role === "HR_ADMIN" && existing.active) await assertAnotherActiveAdmin(id);
      await prisma.userAccount.delete({ where: { id } });
      res.json({ message: `${existing.displayName} was deleted.` });
    } catch (error) { next(error); }
  });

  return router;
}
