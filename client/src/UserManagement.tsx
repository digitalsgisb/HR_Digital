import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CircleAlert, KeyRound, Pencil, Plus, Search, Trash2, UserPlus, X } from "lucide-react";
import { appRoleDescriptions, appRoleLabels, appRoles, type AppRole, type ManagedUser } from "@hr-training/shared";
import { apiBase } from "./api-base";
import { PasswordInput, changeOwnPassword, useAuth } from "./auth";

type Notify = (message: string, tone?: "success" | "error") => void;

async function usersRequest<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`${apiBase}/users${path}`, {
    method, cache: "no-store",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  });
  const result = await response.json().catch(() => ({})) as T & { message?: string };
  if (!response.ok) throw new Error(result.message || "Something went wrong. Please try again.");
  return result;
}

const lastSignIn = (value: string | null) => value
  ? new Intl.DateTimeFormat("en-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(value))
  : "Never";
const initials = (name: string) => name.split(/\s+/).filter(Boolean).map(part => part[0]).slice(0, 2).join("").toUpperCase() || "?";

export function Dialog({ kicker, title, onClose, children }: { kicker: string; title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(<div className="fleet-dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="fleet-dialog user-dialog" role="dialog" aria-modal="true" aria-label={title}>
      <header><div><span>{kicker}</span><strong>{title}</strong></div><button type="button" onClick={onClose} aria-label="Close"><X size={19} /></button></header>
      {children}
    </section>
  </div>, document.body);
}

function RolePicker({ value, onChange, disabled }: { value: AppRole; onChange: (role: AppRole) => void; disabled?: boolean }) {
  return <fieldset className="role-picker" disabled={disabled}><legend>Access level</legend>
    {appRoles.map(role => <label key={role} className={value === role ? "selected" : ""}>
      <input type="radio" name="role" value={role} checked={value === role} onChange={() => onChange(role)} />
      <strong>{appRoleLabels[role]}</strong><small>{appRoleDescriptions[role]}</small>
    </label>)}
  </fieldset>;
}

type Editing = { mode: "add" } | { mode: "edit"; user: ManagedUser } | { mode: "password"; user: ManagedUser };

/** Admin-only page: add people, set their passwords and access level, turn accounts off. */
export function UserManagement({ showNotice }: { showNotice: Notify }) {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Editing | null>(null);

  const load = async () => {
    setError("");
    try { setUsers(await usersRequest<ManagedUser[]>("")); }
    catch (problem) { setError(problem instanceof Error ? problem.message : "Users could not be loaded."); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const shown = useMemo(() => {
    const text = query.trim().toLowerCase();
    return text ? users.filter(row => `${row.displayName} ${row.username} ${row.email ?? ""} ${appRoleLabels[row.role]}`.toLowerCase().includes(text)) : users;
  }, [users, query]);
  const counts = appRoles.map(role => ({ role, count: users.filter(row => row.active && row.role === role).length }));
  const turnedOff = users.filter(row => !row.active).length;

  const saved = (row: ManagedUser, message: string) => {
    setUsers(current => current.some(item => item.id === row.id) ? current.map(item => item.id === row.id ? row : item) : [...current, row]);
    setEditing(null);
    showNotice(message);
  };

  return <section className="page-stack users-page">
    <div className="module-intro"><div><h2>Manage users</h2><p>Add the people who can sign in to HR Digital, set their passwords and choose what they can do.</p></div>
      <button className="button button-light" onClick={() => setEditing({ mode: "add" })}><UserPlus size={17} />Add user</button></div>

    <div className="role-summary">
      {counts.map(({ role, count }) => <article key={role} className="card"><span className={`role-badge ${role.toLowerCase()}`}>{appRoleLabels[role]}</span><strong>{loading ? "—" : count}</strong><small>{appRoleDescriptions[role]}</small></article>)}
    </div>

    <section className="card users-card">
      <div className="users-toolbar">
        <label className="search-field users-search"><Search size={16} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search name, username or email" aria-label="Search users" /></label>
        <span>{users.length} user{users.length === 1 ? "" : "s"}{turnedOff ? ` · ${turnedOff} turned off` : ""}</span>
      </div>
      {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}<button type="button" onClick={() => { setLoading(true); void load(); }}>Retry</button></div>}
      {loading ? <p className="training-empty" role="status">Loading users…</p>
        : !shown.length ? <p className="training-empty">{query ? "No users match your search." : "No users yet."}</p>
        : <div className="table-wrap"><table className="data-table users-table">
          <thead><tr><th>Name</th><th>Access level</th><th>Status</th><th>Last sign-in</th><th><span className="visually-hidden">Actions</span></th></tr></thead>
          <tbody>{shown.map(row => <tr key={row.id} className={row.active ? "" : "is-off"}>
            <td><div className="user-cell"><span>{initials(row.displayName)}</span><div><strong>{row.displayName}{row.id === me.id && <em>You</em>}</strong><small>{row.username}{row.email ? ` · ${row.email}` : ""}</small></div></div></td>
            <td><span className={`role-badge ${row.role.toLowerCase()}`}>{appRoleLabels[row.role]}</span></td>
            <td><span className={`status-badge ${row.active ? "active" : ""}`}>{row.active ? "Active" : "Turned off"}</span></td>
            <td className="muted-cell">{lastSignIn(row.lastLoginAt)}</td>
            <td><div className="row-actions">
              <button type="button" className="button button-secondary" onClick={() => setEditing({ mode: "edit", user: row })}><Pencil size={14} />Edit</button>
              <button type="button" className="button button-secondary" onClick={() => setEditing({ mode: "password", user: row })}><KeyRound size={14} />Reset password</button>
            </div></td>
          </tr>)}</tbody>
        </table></div>}
    </section>

    {editing?.mode === "add" && <UserForm onClose={() => setEditing(null)} onSaved={row => saved(row, `${row.displayName} can now sign in as “${row.username}”.`)} />}
    {editing?.mode === "edit" && <UserForm user={editing.user} isMe={editing.user.id === me.id} onClose={() => setEditing(null)}
      onSaved={row => saved(row, `${row.displayName} was updated.`)}
      onDeleted={() => { setUsers(current => current.filter(item => item.id !== editing.user.id)); setEditing(null); showNotice(`${editing.user.displayName} was deleted.`); }} />}
    {editing?.mode === "password" && <ResetPassword user={editing.user} isMe={editing.user.id === me.id} onClose={() => setEditing(null)} onDone={message => { setEditing(null); showNotice(message); }} />}
  </section>;
}

function UserForm({ user, isMe = false, onClose, onSaved, onDeleted }: { user?: ManagedUser; isMe?: boolean; onClose: () => void; onSaved: (row: ManagedUser) => void; onDeleted?: () => void }) {
  const [form, setForm] = useState({ displayName: user?.displayName ?? "", username: user?.username ?? "", email: user?.email ?? "", role: user?.role ?? "HR_STAFF" as AppRole, active: user?.active ?? true, password: "", confirm: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm(current => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault(); setError("");
    if (!user && form.password !== form.confirm) { setError("The two passwords don't match."); return; }
    setBusy(true);
    try {
      const details = { displayName: form.displayName, username: form.username, email: form.email || null, role: form.role };
      onSaved(user
        ? await usersRequest<ManagedUser>(`/${user.id}`, "PATCH", { ...details, active: form.active })
        : await usersRequest<ManagedUser>("", "POST", { ...details, password: form.password }));
    } catch (problem) { setError(problem instanceof Error ? problem.message : "Could not save."); setBusy(false); }
  };

  const remove = async () => {
    if (!user) return;
    setBusy(true); setError("");
    try { await usersRequest(`/${user.id}`, "DELETE"); onDeleted?.(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : "Could not delete."); setBusy(false); setConfirmDelete(false); }
  };

  return <Dialog kicker={user ? user.username : "New user"} title={user ? `Edit ${user.displayName}` : "Add a user"} onClose={onClose}>
    <form className="fleet-form user-form" onSubmit={submit}>
      <div className="form-grid">
        <label className="field"><span>Full name</span><input value={form.displayName} onChange={event => set("displayName", event.target.value)} autoComplete="off" required autoFocus /></label>
        <label className="field"><span>Username</span><input value={form.username} onChange={event => set("username", event.target.value.toLowerCase())} autoComplete="off" autoCapitalize="none" spellCheck={false} required /></label>
        <label className="field span-2"><span>Email <em className="optional">optional</em></span><input type="email" value={form.email} onChange={event => set("email", event.target.value)} autoComplete="off" /></label>
        {!user && <>
          <label className="field"><span>Password</span><PasswordInput value={form.password} onChange={value => set("password", value)} autoComplete="new-password" /></label>
          <label className="field"><span>Confirm password</span><PasswordInput value={form.confirm} onChange={value => set("confirm", value)} autoComplete="new-password" /></label>
          <p className="field-help span-2">At least 8 characters. Give the password to the person directly; they can change it after signing in.</p>
        </>}
      </div>
      <RolePicker value={form.role} onChange={role => set("role", role)} />
      {isMe && <p className="field-help">You can't turn off or delete your own account. Another admin can change your access level.</p>}
      {user && !isMe && <label className="setting-toggle user-active-toggle"><span><KeyRound size={18} /></span><div><strong>Can sign in</strong><small>Turning this off signs them out straight away. Their history stays.</small></div>
        <input type="checkbox" checked={form.active} onChange={event => set("active", event.target.checked)} /><i aria-hidden="true" /></label>}
      {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}</div>}
      {confirmDelete
        ? <div className="delete-confirm" role="alert"><p><strong>Delete {user?.displayName}?</strong> They won't be able to sign in and this can't be undone. To keep the account for later, turn off “Can sign in” instead.</p>
          <div><button type="button" className="button button-secondary" onClick={() => setConfirmDelete(false)} disabled={busy}>Keep user</button><button type="button" className="button button-danger" onClick={remove} disabled={busy}><Trash2 size={15} />Delete user</button></div></div>
        : <div className="fleet-form-actions">
          {user && !isMe ? <button type="button" className="button button-danger-outline" onClick={() => setConfirmDelete(true)} disabled={busy}><Trash2 size={15} />Delete</button> : <span />}
          <button className="button button-primary" disabled={busy}>{user ? "Save changes" : <><Plus size={16} />Add user</>}</button>
        </div>}
    </form>
  </Dialog>;
}

function ResetPassword({ user, isMe, onClose, onDone }: { user: ManagedUser; isMe: boolean; onClose: () => void; onDone: (message: string) => void }) {
  const [password, setPassword] = useState(""); const [confirm, setConfirm] = useState("");
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setError("");
    if (password !== confirm) { setError("The two passwords don't match."); return; }
    setBusy(true);
    try { onDone((await usersRequest<{ message: string }>(`/${user.id}/password`, "POST", { password })).message); }
    catch (problem) { setError(problem instanceof Error ? problem.message : "Could not reset the password."); setBusy(false); }
  };
  return <Dialog kicker={user.username} title={`Reset password for ${user.displayName}`} onClose={onClose}>
    <form className="fleet-form user-form" onSubmit={submit}>
      <p className="field-help">{isMe ? "Your other browsers will be signed out. This one stays signed in." : `${user.displayName} will be signed out everywhere and must use the new password next time.`}</p>
      <div className="form-grid">
        <label className="field"><span>New password</span><PasswordInput value={password} onChange={setPassword} autoComplete="new-password" /></label>
        <label className="field"><span>Confirm new password</span><PasswordInput value={confirm} onChange={setConfirm} autoComplete="new-password" /></label>
      </div>
      {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}</div>}
      <div className="fleet-form-actions"><span>At least 8 characters.</span><button className="button button-primary" disabled={busy}><KeyRound size={16} />Set new password</button></div>
    </form>
  </Dialog>;
}

/** Anyone can change their own password from the account menu. */
export function ChangePasswordDialog({ onClose, showNotice }: { onClose: () => void; showNotice: Notify }) {
  const [current, setCurrent] = useState(""); const [next, setNext] = useState(""); const [confirm, setConfirm] = useState("");
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setError("");
    if (next !== confirm) { setError("The two new passwords don't match."); return; }
    setBusy(true);
    try { showNotice((await changeOwnPassword(current, next)).message); onClose(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : "Could not change your password."); setBusy(false); }
  };
  return <Dialog kicker="Your account" title="Change password" onClose={onClose}>
    <form className="fleet-form user-form" onSubmit={submit}>
      <label className="field"><span>Current password</span><PasswordInput value={current} onChange={setCurrent} autoComplete="current-password" /></label>
      <div className="form-grid">
        <label className="field"><span>New password</span><PasswordInput value={next} onChange={setNext} autoComplete="new-password" /></label>
        <label className="field"><span>Confirm new password</span><PasswordInput value={confirm} onChange={setConfirm} autoComplete="new-password" /></label>
      </div>
      {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}</div>}
      <div className="fleet-form-actions"><span>At least 8 characters. Your other browsers will be signed out.</span><button className="button button-primary" disabled={busy}>Change password</button></div>
    </form>
  </Dialog>;
}
