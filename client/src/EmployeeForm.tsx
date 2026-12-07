import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, CircleAlert, ClipboardCheck, Mail, UserRound } from "lucide-react";
import type { EmployeeInput } from "./api";
import type { Department, Employee } from "./types";
import { activeHod, reviewingDepartment } from "./DepartmentHods";

const NEW = "__new__";
const statusOptions: Array<[Employee["status"], string]> = [["ACTIVE", "Active"], ["ON_LEAVE", "On leave"], ["INACTIVE", "Inactive"], ["RESIGNED", "Resigned"], ["TERMINATED", "Terminated"]];

// Distinct, trimmed, case-insensitively de-duplicated values, sorted for a dropdown.
export function knownValues(values: Array<string | null | undefined>) {
  const seen = new Map<string, string>();
  for (const value of values) {
    const clean = value?.trim();
    if (clean && !seen.has(clean.toLowerCase())) seen.set(clean.toLowerCase(), clean);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

const sameText = (a?: string | null, b?: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** A dropdown of values already in the directory, with a way to type a new one. */
function PickOrType({ label, value, onChange, options, required, newLabel, empty = "Not recorded", help }: {
  label: string; value: string; onChange: (value: string) => void; options: string[]; required?: boolean; newLabel: string; empty?: string; help?: ReactNode;
}) {
  const [typing, setTyping] = useState(() => !options.length || (!!value && !options.some(option => sameText(option, value))));
  const input = useRef<HTMLInputElement>(null);
  const switched = useRef(false);
  useEffect(() => { if (typing && switched.current) input.current?.focus(); }, [typing]);
  const choose = (next: boolean) => { switched.current = true; setTyping(next); };
  const listed = options.find(option => sameText(option, value)) ?? value;
  return <div className="field">
    <span>{label}</span>
    {typing ? <div className="pick-or-type">
      <input ref={input} aria-label={label} value={value} required={required} autoComplete="off" placeholder={newLabel} onChange={event => onChange(event.target.value)} />
      {options.length > 0 && <button type="button" className="pick-or-type-switch" onClick={() => { choose(false); if (!options.some(option => sameText(option, value))) onChange(""); }}>Choose from list</button>}
    </div> : <select aria-label={label} value={listed} required={required} onChange={event => { if (event.target.value === NEW) { onChange(""); choose(true); } else onChange(event.target.value); }}>
      <option value="">{required ? `Choose ${label.toLowerCase()}` : empty}</option>
      {options.map(option => <option key={option} value={option}>{option}</option>)}
      <option value={NEW}>{newLabel}</option>
    </select>}
    {help}
  </div>;
}

/** Name field that suggests people from the directory and fills in their email. */
function PersonField({ label, name, email, onName, onEmail, people, emailLabel, emailHelp }: {
  label: string; name: string; email: string; onName: (value: string) => void; onEmail: (value: string) => void; people: Employee[]; emailLabel: string; emailHelp?: string;
}) {
  const listId = useId();
  const match = people.find(person => sameText(person.name, name));
  return <>
    <label className="field">
      <span>{label}</span>
      <input list={listId} value={name} autoComplete="off" placeholder="Start typing a name" onChange={event => {
        onName(event.target.value);
        const found = people.find(person => sameText(person.name, event.target.value));
        if (found?.email) onEmail(found.email);
      }} />
      <datalist id={listId}>{people.map(person => <option key={person.id} value={person.name ?? ""}>{person.employeeId} · {person.department.name}</option>)}</datalist>
      {match && <small className="field-help directory-match"><CheckCircle2 size={13} />{match.employeeId}, {match.department.name}</small>}
    </label>
    <label className="field">
      <span>{emailLabel}</span>
      <input type="email" value={email} autoComplete="off" onChange={event => onEmail(event.target.value)} />
      {emailHelp && <small className="field-help">{emailHelp}</small>}
    </label>
  </>;
}

export function EmployeeForm({ employee, draft, employees, departments, onSubmit, onCancel }: {
  employee?: Employee; draft?: EmployeeInput; employees: Employee[]; departments: Department[];
  onSubmit: (input: EmployeeInput) => Promise<void>; onCancel: () => void;
}) {
  const initial = draft ?? (employee ? { ...employee, department: employee.department.name } : undefined);
  const [form, setForm] = useState<EmployeeInput>(() => ({
    employeeId: initial?.employeeId ?? "", name: initial?.name ?? "", email: initial?.email ?? "",
    superiorName: initial?.superiorName ?? "", superiorEmail: initial?.superiorEmail ?? "", hodName: initial?.hodName ?? "", hodEmail: initial?.hodEmail ?? "",
    company: initial?.company ?? "", base: initial?.base ?? "", department: initial?.department ?? "", section: initial?.section ?? "",
    group: initial?.group ?? "", line: initial?.line ?? "", role: initial?.role ?? "", status: initial?.status ?? "ACTIVE"
  }));
  const set = <K extends keyof EmployeeInput>(key: K) => (value: EmployeeInput[K]) => setForm(current => ({ ...current, [key]: value }));
  const text = (key: keyof EmployeeInput) => String(form[key] ?? "");
  const [hodOverride, setHodOverride] = useState(() => !!(initial?.hodName || initial?.hodEmail));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const others = useMemo(() => employees.filter(person => person.id !== employee?.id), [employees, employee?.id]);
  const allDepartments = useMemo(() => {
    const byName = new Map<string, Department>();
    for (const row of [...departments, ...employees.map(person => person.department)]) if (!byName.has(row.name.toLowerCase())) byName.set(row.name.toLowerCase(), row);
    return byName;
  }, [departments, employees]);
  const options = useMemo(() => {
    const inSection = (person: Employee) => !form.section || person.section === form.section;
    return {
      departments: knownValues([...allDepartments.values()].map(row => row.name)),
      companies: knownValues(employees.map(person => person.company)),
      bases: knownValues(employees.map(person => person.base)),
      roles: knownValues(employees.map(person => person.role)),
      groups: knownValues(employees.filter(inSection).map(person => person.group)),
      lines: knownValues(employees.filter(inSection).map(person => person.line))
    };
  }, [allDepartments, employees, form.section]);
  const people = useMemo(() => others.filter(person => person.status === "ACTIVE" && person.name).sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "")), [others]);
  const emailDomain = useMemo(() => {
    const counts = new Map<string, number>();
    for (const person of employees) { const domain = person.email?.split("@")[1]?.toLowerCase(); if (domain) counts.set(domain, (counts.get(domain) ?? 0) + 1); }
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "company.com";
  }, [employees]);

  const department = allDepartments.get(text("department").trim().toLowerCase());
  // A HOD is reviewed by the HOD of the department theirs reports to, same as the server.
  const departmentById = new Map([...allDepartments.values()].map(row => [row.id, row]));
  const reviewing = department ? reviewingDepartment({ id: employee?.id, email: form.email }, department, row => row.parent ?? (row.parentId ? departmentById.get(row.parentId) : null)) : null;
  const leadsOwn = !!department && reviewing !== department;
  const departmentHod = reviewing ? activeHod(reviewing) : null;
  const hod = hodOverride && (form.hodEmail || form.hodName) ? { name: form.hodName || departmentHod?.name || form.hodEmail || "", email: form.hodEmail || departmentHod?.email } : departmentHod;
  const superior = form.superiorEmail ? { name: form.superiorName || form.superiorEmail, email: form.superiorEmail } : null;
  const isNewDepartment = !!text("department").trim() && !department;
  const leftCompany = ["INACTIVE", "RESIGNED", "TERMINATED"].includes(form.status);
  const rollMaking = form.section === "Roll Making";

  const submit = async () => {
    setBusy(true); setError("");
    try {
      const clean = Object.fromEntries(Object.entries(form).map(([key, value]) => [key, typeof value === "string" ? value.trim() : value])) as EmployeeInput;
      await onSubmit(hodOverride ? clean : { ...clean, hodName: "", hodEmail: "" });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "This employee was not saved. Check the details and try again."); }
    finally { setBusy(false); }
  };

  return <form className="fleet-form employee-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <fieldset className="employee-form-group">
      <legend>Person</legend>
      <div className="form-grid">
        <label className="field"><span>Employee ID</span><input value={form.employeeId} onChange={event => set("employeeId")(event.target.value.toUpperCase())} required autoComplete="off" /></label>
        <label className="field"><span>Full name</span><input value={text("name")} onChange={event => set("name")(event.target.value)} required autoComplete="off" /></label>
        <label className="field"><span>Email</span><input type="email" value={text("email")} onChange={event => set("email")(event.target.value)} placeholder={`name@${emailDomain}`} autoComplete="off" /></label>
        <label className="field"><span>Employment status</span><select value={form.status} onChange={event => set("status")(event.target.value as Employee["status"])}>{statusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>{leftCompany && <small className="field-help">They stop getting training emails. Their past training stays in the records.</small>}</label>
      </div>
    </fieldset>

    <fieldset className="employee-form-group">
      <legend>Where they work</legend>
      <div className="form-grid">
        <PickOrType label="Department" value={text("department")} onChange={set("department")} options={options.departments} required newLabel="Add a new department"
          help={isNewDepartment ? <small className="field-help">A new department will be created when you save. Set its HOD in Org chart & HODs.</small> : undefined} />
        <PickOrType label="Role" value={text("role")} onChange={set("role")} options={options.roles} newLabel="Add a new role" />
        <PickOrType label="Company" value={text("company")} onChange={set("company")} options={options.companies} newLabel="Add a new company" />
        <PickOrType label="Base" value={text("base")} onChange={set("base")} options={options.bases} newLabel="Add a new base" />
        <label className="field"><span>Production section</span><select value={text("section")} onChange={event => setForm(current => ({ ...current, section: event.target.value, group: "", line: "" }))}><option value="">Not assigned</option><option>Conversion</option><option>Roll Making</option></select></label>
        {!rollMaking && <PickOrType key={`group-${form.section}`} label="Group" value={text("group")} onChange={set("group")} options={options.groups} empty="Not assigned" newLabel="Add a new group" />}
        {!rollMaking && <PickOrType key={`line-${form.section}`} label="Line / unit" value={text("line")} onChange={set("line")} options={options.lines} empty="Not assigned" newLabel="Add a new line or unit" />}
      </div>
    </fieldset>

    <fieldset className="employee-form-group">
      <legend>Who reviews their training</legend>
      <div className="form-grid">
        <div className="field span-2 employee-hod">
          <span>Head of department</span>
          <p>{leadsOwn ? <>They lead {department?.name}, so {departmentHod ? <>their review goes to the {reviewing?.name} HOD, <strong>{departmentHod.name}</strong>{departmentHod.email ? ` (${departmentHod.email})` : ", who has no email"}.</> : reviewing ? <>their review goes to {reviewing.name}, which has no HOD yet.</> : <>nobody above them reviews their training. Set who {department?.name} reports to in Org chart & HODs, or add a HOD for this person.</>}</>
            : departmentHod ? <>Uses the {department?.name} HOD, <strong>{departmentHod.name}</strong>{departmentHod.email ? ` (${departmentHod.email})` : ", who has no email"}.</> : department ? <>{department.name} has no HOD yet. Set one in Org chart & HODs, or add one for this person.</> : "Choose a department to see its HOD."}</p>
          <label className="employee-hod-toggle"><input type="checkbox" checked={hodOverride} onChange={event => setHodOverride(event.target.checked)} />Use a different HOD for this person</label>
        </div>
        {hodOverride && <PersonField label="HOD name" name={text("hodName")} email={text("hodEmail")} onName={set("hodName")} onEmail={set("hodEmail")} people={people} emailLabel="HOD email" />}
        <PersonField label="Immediate superior" name={text("superiorName")} email={text("superiorEmail")} onName={set("superiorName")} onEmail={set("superiorEmail")} people={people} emailLabel="Superior's email" emailHelp="Copied when evaluation or review reminders are overdue." />
      </div>
      <dl className="employee-email-route" aria-label="Who gets this person's training emails">
        <div className={hod?.email ? "" : "missing"}><dt><ClipboardCheck size={15} />Evaluation copy and 3-month review</dt><dd>{hod?.email ? <><strong>{hod.name}</strong>{hod.email}</> : "Nobody. Add an HOD with an email."}</dd></div>
        <div className={superior ? "" : "optional"}><dt><Mail size={15} />Copied on overdue reminders</dt><dd>{superior ? <><strong>{superior.name}</strong>{superior.email}</> : "Nobody. Add the superior's email to copy them."}</dd></div>
      </dl>
    </fieldset>

    {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}</div>}
    <footer className="fleet-form-actions">
      <button type="button" className="button button-secondary" onClick={onCancel}>Cancel</button>
      <button className="button button-primary" disabled={busy}>{employee ? <CheckCircle2 size={16} /> : <UserRound size={16} />}{busy ? "Saving…" : employee ? "Save changes" : "Add employee"}</button>
    </footer>
  </form>;
}
