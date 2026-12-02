import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "./app.js";
import { hashPassword, verifyPassword } from "./auth.js";
import { prisma } from "./prisma.js";

// In-memory stand-ins for the two tables sign-in uses.
function installUserFixture() {
  const users: any[] = []; const sessions: any[] = [];
  const restore: Array<() => void> = [];
  const replace = (target: any, key: string, handler: any) => { const old = target[key]; target[key] = handler; restore.push(() => { target[key] = old; }); };
  const matches = (row: any, where: any = {}) => Object.entries(where).every(([key, value]: [string, any]) =>
    value && typeof value === "object" && "not" in value ? row[key] !== value.not : row[key] === value);
  const pick = (row: any, select?: any) => select ? Object.fromEntries(Object.keys(select).map(key => [key, row[key]])) : { ...row };
  // Like Prisma, refuse fields the table doesn't have (a plain-text `password` must never reach it).
  const userColumns = new Set(["id", "username", "email", "displayName", "role", "passwordHash", "active", "lastLoginAt", "createdAt", "updatedAt"]);
  const checkColumns = (data: any) => { for (const key of Object.keys(data)) if (!userColumns.has(key)) throw new Error(`Unknown argument \`${key}\`.`); };
  replace(prisma, "$transaction", async (fn: any) => fn(prisma));
  replace(prisma.userAccount, "count", async ({ where }: any = {}) => users.filter(row => matches(row, where)).length);
  replace(prisma.userAccount, "findMany", async ({ select }: any = {}) => users.map(row => pick(row, select)));
  replace(prisma.userAccount, "findUnique", async ({ where, select }: any) => { const row = users.find(user => matches(user, where)); return row ? pick(row, select) : null; });
  replace(prisma.userAccount, "findUniqueOrThrow", async ({ where }: any) => { const row = users.find(user => matches(user, where)); if (!row) throw new Error("Not found"); return { ...row }; });
  replace(prisma.userAccount, "create", async ({ data, select }: any) => {
    checkColumns(data);
    if (users.some(row => row.username === data.username)) throw Object.assign(new Error("dup"), { code: "P2002", meta: { target: ["username"] } });
    const row = { id: `user-${users.length + 1}`, email: null, active: true, lastLoginAt: null, createdAt: new Date(), role: "VIEWER", ...data };
    users.push(row); return pick(row, select);
  });
  replace(prisma.userAccount, "update", async ({ where, data, select }: any) => { checkColumns(data); const row = users.find(user => matches(user, where)); Object.assign(row, data); return pick(row, select); });
  replace(prisma.userAccount, "delete", async ({ where }: any) => { const index = users.findIndex(user => matches(user, where)); const [row] = users.splice(index, 1); for (let i = sessions.length - 1; i >= 0; i--) if (sessions[i].userId === row.id) sessions.splice(i, 1); return row; });
  replace(prisma.userSession, "create", async ({ data }: any) => { const row = { id: `session-${sessions.length + 1}`, createdAt: new Date(), lastSeenAt: new Date(), ...data }; sessions.push(row); return row; });
  replace(prisma.userSession, "findUnique", async ({ where }: any) => { const row = sessions.find(session => session.tokenHash === where.tokenHash); return row ? { ...row, user: users.find(user => user.id === row.userId) } : null; });
  replace(prisma.userSession, "update", async ({ where, data }: any) => Object.assign(sessions.find(session => session.id === where.id), data));
  replace(prisma.userSession, "deleteMany", async ({ where }: any) => { let count = 0; for (let i = sessions.length - 1; i >= 0; i--) if (matches(sessions[i], where)) { sessions.splice(i, 1); count++; } return { count }; });
  return { users, sessions, restore: () => restore.reverse().forEach(fn => fn()) };
}

async function startServer(t: test.TestContext) {
  const fixture = installUserFixture();
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  t.after(() => new Promise<void>(resolve => { fixture.restore(); server.close(() => resolve()); }));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/api`;
  const call = async (path: string, { method = "GET", body, cookie }: { method?: string; body?: unknown; cookie?: string } = {}) => {
    const response = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const setCookie = response.headers.get("set-cookie");
    return { status: response.status, body: await response.json() as any, cookie: setCookie?.split(";")[0] };
  };
  return { fixture, call };
}

test("passwords are salted scrypt hashes that verify only the right password", async () => {
  const hash = await hashPassword("correct horse");
  assert.match(hash, /^scrypt\$/);
  assert.notEqual(hash, await hashPassword("correct horse"));
  assert.equal(await verifyPassword("correct horse", hash), true);
  assert.equal(await verifyPassword("wrong horse", hash), false);
});

test("the API needs sign-in, and the first admin is created once", async (t) => {
  const { call, fixture } = await startServer(t);
  assert.equal((await call("/users")).status, 401);
  assert.equal((await call("/employees")).status, 401);
  assert.equal((await call("/health")).status, 200);
  assert.deepEqual((await call("/auth/status")).body, { user: null, needsSetup: true });

  const setup = await call("/auth/setup", { method: "POST", body: { displayName: "Aina HR", username: "Aina", password: "admin-pass-1" } });
  assert.equal(setup.status, 201);
  assert.equal(setup.body.user.username, "aina");
  assert.equal(setup.body.user.role, "HR_ADMIN");
  assert.ok(setup.cookie?.startsWith("hrd_session="));
  assert.notEqual(fixture.sessions[0].tokenHash, setup.cookie!.split("=")[1], "only the token hash is stored");

  assert.equal((await call("/auth/status", { cookie: setup.cookie })).body.user.displayName, "Aina HR");
  assert.equal((await call("/auth/setup", { method: "POST", body: { displayName: "Someone", username: "someone", password: "another-pass" } })).status, 409);
});

test("admins manage users; staff can't; viewers can only read", async (t) => {
  const { call } = await startServer(t);
  const admin = (await call("/auth/setup", { method: "POST", body: { displayName: "Admin", username: "admin", password: "admin-pass-1" } })).cookie!;

  const staff = await call("/users", { method: "POST", cookie: admin, body: { displayName: "Sam Staff", username: "sam", role: "HR_STAFF", password: "staff-pass-1" } });
  assert.equal(staff.status, 201);
  assert.equal(staff.body.passwordHash, undefined, "never send password hashes");
  assert.equal((await call("/users", { method: "POST", cookie: admin, body: { displayName: "Dup", username: "sam", role: "VIEWER", password: "staff-pass-1" } })).status, 409);
  await call("/users", { method: "POST", cookie: admin, body: { displayName: "Vic Viewer", username: "vic", role: "VIEWER", password: "viewer-pass-1" } });

  assert.equal((await call("/auth/login", { method: "POST", body: { username: "sam", password: "wrong-pass" } })).status, 401);
  const staffCookie = (await call("/auth/login", { method: "POST", body: { username: "SAM", password: "staff-pass-1" } })).cookie!;
  assert.equal((await call("/users", { cookie: staffCookie })).status, 403);

  const viewerCookie = (await call("/auth/login", { method: "POST", body: { username: "vic", password: "viewer-pass-1" } })).cookie!;
  assert.equal((await call("/users", { cookie: viewerCookie })).status, 403);
  assert.equal((await call("/departments", { method: "POST", cookie: viewerCookie, body: {} })).status, 403);

  // Turning someone off signs them out straight away.
  assert.equal((await call(`/users/${staff.body.id}`, { method: "PATCH", cookie: admin, body: { active: false } })).status, 200);
  assert.equal((await call("/auth/status", { cookie: staffCookie })).body.user, null);
  assert.equal((await call("/auth/login", { method: "POST", body: { username: "sam", password: "staff-pass-1" } })).status, 403);

  // A password reset signs the person out and the new password works.
  assert.equal((await call(`/users/${staff.body.id}`, { method: "PATCH", cookie: admin, body: { active: true } })).status, 200);
  const before = (await call("/auth/login", { method: "POST", body: { username: "sam", password: "staff-pass-1" } })).cookie!;
  assert.equal((await call(`/users/${staff.body.id}/password`, { method: "POST", cookie: admin, body: { password: "fresh-pass-2" } })).status, 200);
  assert.equal((await call("/auth/status", { cookie: before })).body.user, null);
  assert.equal((await call("/auth/login", { method: "POST", body: { username: "sam", password: "fresh-pass-2" } })).status, 200);
});

test("the last active admin can't be demoted, turned off or deleted", async (t) => {
  const { call, fixture } = await startServer(t);
  const admin = (await call("/auth/setup", { method: "POST", body: { displayName: "Admin", username: "admin", password: "admin-pass-1" } })).cookie!;
  const adminId = fixture.users[0].id;
  assert.equal((await call(`/users/${adminId}`, { method: "PATCH", cookie: admin, body: { role: "HR_STAFF" } })).status, 400);
  assert.equal((await call(`/users/${adminId}`, { method: "PATCH", cookie: admin, body: { active: false } })).status, 400);
  assert.equal((await call(`/users/${adminId}`, { method: "DELETE", cookie: admin })).status, 400);

  const second = await call("/users", { method: "POST", cookie: admin, body: { displayName: "Second", username: "second", role: "HR_ADMIN", password: "admin-pass-2" } });
  assert.equal((await call(`/users/${adminId}`, { method: "PATCH", cookie: admin, body: { role: "HR_STAFF" } })).status, 200);
  const secondCookie = (await call("/auth/login", { method: "POST", body: { username: "second", password: "admin-pass-2" } })).cookie!;
  assert.equal((await call(`/users/${second.body.id}`, { method: "DELETE", cookie: secondCookie })).status, 400, "can't delete yourself");
});

test("database errors never reach the browser, and passwords are never sent to the table", async (t) => {
  const { call, fixture } = await startServer(t);
  await call("/auth/setup", { method: "POST", body: { displayName: "Admin", username: "admin", password: "admin-pass-1" } });
  assert.equal(fixture.users[0].password, undefined);
  assert.match(fixture.users[0].passwordHash, /^scrypt\$/);

  // Make the database fail the way Prisma does, with the query (and password hash) in its message.
  const original = prisma.userAccount.create;
  (prisma.userAccount as any).create = async () => { throw Object.assign(new Error("Invalid `prisma.userAccount.create()` invocation: passwordHash: \"scrypt$secret\""), { name: "PrismaClientValidationError" }); };
  t.after(() => { (prisma.userAccount as any).create = original; });
  const admin = (await call("/auth/login", { method: "POST", body: { username: "admin", password: "admin-pass-1" } })).cookie!;
  const failed = await call("/users", { method: "POST", cookie: admin, body: { displayName: "Sam", username: "sam", role: "HR_STAFF", password: "staff-pass-1" } });
  assert.equal(failed.status, 500);
  assert.doesNotMatch(failed.body.message, /scrypt|prisma|passwordHash/i);
});

test("changing your own password keeps this browser and signs out the others", async (t) => {
  const { call } = await startServer(t);
  const first = (await call("/auth/setup", { method: "POST", body: { displayName: "Admin", username: "admin", password: "admin-pass-1" } })).cookie!;
  const other = (await call("/auth/login", { method: "POST", body: { username: "admin", password: "admin-pass-1" } })).cookie!;
  assert.equal((await call("/auth/password", { method: "POST", cookie: first, body: { currentPassword: "nope", newPassword: "admin-pass-2" } })).status, 400);
  assert.equal((await call("/auth/password", { method: "POST", cookie: first, body: { currentPassword: "admin-pass-1", newPassword: "admin-pass-2" } })).status, 200);
  assert.ok((await call("/auth/status", { cookie: first })).body.user);
  assert.equal((await call("/auth/status", { cookie: other })).body.user, null);

  assert.equal((await call("/auth/logout", { method: "POST", cookie: first })).status, 200);
  assert.equal((await call("/auth/status", { cookie: first })).body.user, null);
});
