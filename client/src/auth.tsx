import { createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { CircleAlert, Eye, EyeOff, LogIn, ShieldCheck } from "lucide-react";
import type { AuthUser } from "@hr-training/shared";
import { apiBase } from "./api-base";

type AuthState = { user: AuthUser; setUser: (user: AuthUser) => void; signOut: () => Promise<void> };
const AuthContext = createContext<AuthState | null>(null);

/** The signed-in user. Only use inside <AuthGate>. */
export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside <AuthGate>.");
  return value;
}

const signedOutEvent = "hr-digital:signed-out";

// Any /api response that says the session is gone (expired, signed out elsewhere, account turned off)
// sends the person back to the sign-in screen. Wrapping fetch once covers every caller in the HR app.
let fetchWrapped = false;
function watchForSignOut() {
  if (fetchWrapped) return;
  fetchWrapped = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const response = await original(input, init);
    if (response.status === 401) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url, window.location.href).pathname;
      if (path.startsWith(`${apiBase}/`) && !path.startsWith(`${apiBase}/auth/`)) window.dispatchEvent(new Event(signedOutEvent));
    }
    return response;
  };
}

async function authRequest<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${apiBase}/auth/${path}`, body === undefined
    ? { cache: "no-store" }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => ({})) as T & { message?: string };
  if (!response.ok) throw new Error(result.message || "Something went wrong. Please try again.");
  return result;
}

export const changeOwnPassword = (currentPassword: string, newPassword: string) =>
  authRequest<{ message: string }>("password", { currentPassword, newPassword });
export const signOutOtherBrowsers = () => authRequest<{ message: string }>("sessions/revoke-others", {});

type Status = { state: "loading" } | { state: "error"; message: string } | { state: "signed-out"; needsSetup: boolean; notice?: string } | { state: "signed-in"; user: AuthUser };

/** Shows the sign-in screen until someone is signed in, then renders the app. */
export function AuthGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>({ state: "loading" });

  const check = useCallback(async () => {
    try {
      const result = await authRequest<{ user: AuthUser | null; needsSetup: boolean }>("status");
      setStatus(result.user ? { state: "signed-in", user: result.user } : { state: "signed-out", needsSetup: result.needsSetup });
    } catch (error) {
      setStatus({ state: "error", message: error instanceof Error ? error.message : "HR Digital could not be reached." });
    }
  }, []);

  useEffect(() => {
    watchForSignOut();
    void check();
    const onSignedOut = () => setStatus(current => current.state === "signed-in"
      ? { state: "signed-out", needsSetup: false, notice: "Your session ended. Please sign in again." } : current);
    window.addEventListener(signedOutEvent, onSignedOut);
    return () => window.removeEventListener(signedOutEvent, onSignedOut);
  }, [check]);

  const signOut = useCallback(async () => {
    await authRequest("logout", {}).catch(() => undefined);
    setStatus({ state: "signed-out", needsSetup: false });
  }, []);
  const setUser = useCallback((user: AuthUser) => setStatus({ state: "signed-in", user }), []);

  if (status.state === "loading") return <div className="auth-screen" aria-busy="true"><p className="auth-loading" role="status">Loading HR Digital…</p></div>;
  if (status.state === "error") return <div className="auth-screen"><section className="auth-card"><AuthBrand /><div className="form-error" role="alert"><CircleAlert size={16} />{status.message}</div><button className="button button-primary full" onClick={() => { setStatus({ state: "loading" }); void check(); }}>Try again</button></section></div>;
  if (status.state === "signed-out") return <SignInScreen needsSetup={status.needsSetup} notice={status.notice} onSignedIn={setUser} />;
  // Keyed by user so signing in as someone else starts the app fresh.
  return <AuthContext.Provider key={status.user.id} value={{ user: status.user, setUser, signOut }}>{children}</AuthContext.Provider>;
}

function AuthBrand() {
  return <div className="auth-brand"><img src="/sugihara-mark.png" alt="Sugihara Grand Industries" /><div><strong>HR Digital</strong><span>HR management</span></div></div>;
}

function PasswordInput({ value, onChange, autoComplete, id }: { value: string; onChange: (value: string) => void; autoComplete: string; id?: string }) {
  const [visible, setVisible] = useState(false);
  return <div className="password-input"><input id={id} type={visible ? "text" : "password"} value={value} onChange={event => onChange(event.target.value)} autoComplete={autoComplete} required />
    <button type="button" onClick={() => setVisible(show => !show)} aria-label={visible ? "Hide password" : "Show password"}>{visible ? <EyeOff size={16} /> : <Eye size={16} />}</button></div>;
}
export { PasswordInput };

function SignInScreen({ needsSetup, notice, onSignedIn }: { needsSetup: boolean; notice?: string; onSignedIn: (user: AuthUser) => void }) {
  const [form, setForm] = useState({ displayName: "", username: "", password: "", confirm: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (value: string) => setForm(current => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    if (needsSetup && form.password !== form.confirm) { setError("The two passwords don't match."); return; }
    setBusy(true);
    try {
      const result = needsSetup
        ? await authRequest<{ user: AuthUser }>("setup", { displayName: form.displayName, username: form.username, password: form.password })
        : await authRequest<{ user: AuthUser }>("login", { username: form.username, password: form.password });
      onSignedIn(result.user);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not sign in.");
      setBusy(false);
    }
  };

  return <div className="auth-screen">
    <form className="auth-card" onSubmit={submit}>
      <AuthBrand />
      {needsSetup ? <header><span className="auth-kicker"><ShieldCheck size={14} />First-time setup</span><h1>Create the admin account</h1><p>No one can sign in to HR Digital yet. This first account becomes the admin, who then adds everyone else.</p></header>
        : <header><h1>Sign in</h1><p>Use the username and password your HR Digital admin gave you.</p></header>}
      {notice && !error && <p className="auth-notice" role="status">{notice}</p>}
      {needsSetup && <label className="field"><span>Your name</span><input value={form.displayName} onChange={event => set("displayName")(event.target.value)} autoComplete="name" required /></label>}
      <label className="field"><span>Username</span><input value={form.username} onChange={event => set("username")(event.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus /></label>
      <label className="field"><span>Password</span><PasswordInput value={form.password} onChange={set("password")} autoComplete={needsSetup ? "new-password" : "current-password"} /></label>
      {needsSetup && <label className="field"><span>Confirm password</span><PasswordInput value={form.confirm} onChange={set("confirm")} autoComplete="new-password" /></label>}
      {needsSetup && <p className="field-help">At least 8 characters. Usernames can use letters, numbers, dots, dashes and underscores.</p>}
      {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}</div>}
      <button className="button button-primary full" disabled={busy}><LogIn size={16} />{busy ? "Please wait…" : needsSetup ? "Create admin and sign in" : "Sign in"}</button>
      {!needsSetup && <p className="auth-help">Forgot your password? Ask an HR Digital admin to reset it.</p>}
    </form>
    <span className="auth-footer">© Digital Transformation Unit</span>
  </div>;
}
