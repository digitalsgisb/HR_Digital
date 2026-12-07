import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { workflowRequest } from "./FleetAccess";
import { api } from "./api";
import { errorText, optimistic } from "./optimistic";
import type { Department, Employee } from "./types";

export function departmentHodLabel(department:Department){
 const person=department.hodEmployee;
 if(department.hodEmployeeId) return person ? `${person.name||person.employeeId}${person.status!=="ACTIVE"?" (inactive — reassign HOD)":""}` : "Assigned employee unavailable";
 return department.hodName||department.hodEmail||"Not assigned";
}
/** The department's HOD while they can receive reviews: an active linked employee, or the older manual contact. */
export function activeHod(department:Department){
 if(department.hodEmployeeId){const person=department.hodEmployee;return person&&person.status==="ACTIVE"?{id:person.id,name:person.name||person.employeeId,email:person.email}:null;}
 return department.hodName||department.hodEmail?{id:undefined,name:department.hodName||department.hodEmail||"",email:department.hodEmail}:null;
}
type ReviewSubject={id?:string;email?:string|null;hodName?:string|null;hodEmail?:string|null;department?:Department|null;reportsTo?:Employee["reportsTo"]};
/** Mirrors the server: profile override, then who they report to, then their department's HOD (never themself). */
export function trainingReviewer(person:ReviewSubject):{name:string;email?:string|null;source:"profile"|"reports-to"|"department"}|null{
 if(person.hodEmail?.trim()) return {name:person.hodName?.trim()||person.hodEmail.trim(),email:person.hodEmail.trim(),source:"profile"};
 if(person.reportsTo) return person.reportsTo.status==="ACTIVE"?{name:person.reportsTo.name||person.reportsTo.employeeId,email:person.reportsTo.email,source:"reports-to"}:null;
 const department=person.department;if(!department||leadsDepartment(person,department)) return null;
 const hod=activeHod(department);return hod?{...hod,source:"department"}:null;
}
export function leadsDepartment(person:{id?:string;email?:string|null},department:Department){
 if(department.hodEmployeeId) return !!person.id&&department.hodEmployeeId===person.id;
 const email=person.email?.trim().toLowerCase();return !!email&&department.hodEmail?.trim().toLowerCase()===email;
}
export function DepartmentHodAssignment({department,employees,onApply,onSaved,onFailed}:{department:Department;employees:Employee[];
 /** Applies the assignment locally before the server confirms it. Returns an undo. */
 onApply?:(row:Department)=>(()=>void)|void;onSaved:(row:Department)=>Promise<void>|void;onFailed?:(message:string)=>void}){
 const [selected,setSelected]=useState(department.hodEmployeeId||""),[query,setQuery]=useState(""),[error,setError]=useState("");
 const person=employees.find(row=>row.id===selected)|| (department.hodEmployee?.id===selected?department.hodEmployee:undefined);
 const choices=employees.filter(row=>row.status==="ACTIVE"||row.id===selected).filter(row=>row.id===selected||`${row.name||""} ${row.employeeId} ${row.department.name} ${row.email||""}`.toLowerCase().includes(query.toLowerCase())).sort((a,b)=>(a.name||a.employeeId).localeCompare(b.name||b.employeeId));
 return <form className="department-hod-form" onSubmit={async e=>{e.preventDefault();setError("");
  const chosen=employees.find(row=>row.id===selected);
  const local:Department={...department,hodEmployeeId:selected||null,hodName:null,hodEmail:null,hodEmployee:chosen?{id:chosen.id,employeeId:chosen.employeeId,name:chosen.name,email:chosen.email,status:chosen.status}:null};
  const result=await optimistic(()=>onApply?.(local),()=>workflowRequest<Department>(`/departments/${department.id}/hod`,{hodEmployeeId:selected||null},"PUT"),{ids:[department.id]});
  if(result.ok){await onSaved(result.value);return;}
  const message=`HOD was not saved. ${errorText(result.error,"Please try again.")}`;setError(message);onFailed?.(message);}}>
 <p>Choose an employee from any department. The same person can be HOD for several departments. Their name and email come from their employee profile.</p>
 <fieldset><label className="field">Find an employee<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search name, employee ID or department"/></label>
 <label className="field">Head of department<select value={selected} onChange={e=>setSelected(e.target.value)}><option value="">No HOD assigned</option>{selected&&!choices.some(row=>row.id===selected)&&<option value={selected}>{departmentHodLabel(department)}</option>}{choices.map(row=><option key={row.id} value={row.id}>{row.name||row.employeeId} · {row.employeeId} · {row.department.name}{!row.email?" · No email recorded":""}{row.status!=="ACTIVE"?" · Inactive":""}</option>)}</select></label>
 {query&&!choices.length&&<p role="status">No matching employees. Search another name or employee ID.</p>}
 {person&&<div className="hod-contact-preview"><strong>{person.name||person.employeeId}</strong><span>{person.email||"No email recorded — update this employee’s profile to enable HOD emails."}</span>{person.status!=="ACTIVE"&&<span className="form-error">This employee is inactive. Choose an active employee.</span>}</div>}
 {!department.hodEmployeeId&&(department.hodEmail||department.hodName)&&<p className="field-help">Existing manual HOD contact: {department.hodName} {department.hodEmail}. Saving replaces this with the chosen employee, or clears it if no HOD is selected.</p>}
 <p className="field-help">Employee-specific HOD email overrides still take priority. Leave an employee’s override blank to follow this department’s HOD.</p>
 {error&&<p className="form-error" role="alert">{error}</p>}<button className="button button-primary" disabled={!!person&&person.status!=="ACTIVE"}>Save HOD assignment</button></fieldset></form>;
}
const headcount=(count:number)=>`${count} ${count===1?"person":"people"}`;
const nameOf=(person:{name?:string|null;employeeId:string})=>person.name||person.employeeId;
const list=(items:string[])=>items.length<2?items.join(""):`${items.slice(0,-1).join(", ")} and ${items[items.length-1]}`;

export function OrgChart(){
 const [departments,setDepartments]=useState<Department[]>([]),[employees,setEmployees]=useState<Employee[]>([]),[error,setError]=useState(""),[message,setMessage]=useState(""),[loading,setLoading]=useState(true),[selectedId,setSelectedId]=useState(""),[editing,setEditing]=useState<Department|null>(null);
 const panel=useRef<HTMLElement>(null);
 const load=async()=>{setLoading(true);setError("");try{const [rows,people]=await Promise.all([workflowRequest<Department[]>("/departments"),api.getEmployees()]);setDepartments(rows);setEmployees(people);}catch(e){setError(e instanceof Error?e.message:"Could not load the org chart.");}finally{setLoading(false);}};
 useEffect(()=>{void load();},[]);
 const byId=useMemo(()=>new Map(employees.map(person=>[person.id,person])),[employees]);
 // Everyone who leads a department is on the chart, and so is anyone they report to.
 const led=useMemo(()=>{const map=new Map<string,Department[]>();for(const row of departments)if(row.hodEmployeeId&&byId.has(row.hodEmployeeId))map.set(row.hodEmployeeId,[...(map.get(row.hodEmployeeId)||[]),row]);return map;},[departments,byId]);
 const onChart=useMemo(()=>{const ids=new Set(led.keys());for(const id of [...ids]){let boss=byId.get(id)?.reportsToId;while(boss&&byId.has(boss)&&!ids.has(boss)){ids.add(boss);boss=byId.get(boss)?.reportsToId;}}return [...ids].map(id=>byId.get(id)!).sort((a,b)=>nameOf(a).localeCompare(nameOf(b)));},[led,byId]);
 const reports=useMemo(()=>{const map=new Map<string,Employee[]>();const ids=new Set(onChart.map(person=>person.id));for(const person of onChart){const key=person.reportsToId&&ids.has(person.reportsToId)?person.reportsToId:"";map.set(key,[...(map.get(key)||[]),person]);}return map;},[onChart]);
 const selected=byId.get(selectedId)&&onChart.some(person=>person.id===selectedId)?byId.get(selectedId)!:reports.get("")?.[0];
 const below=useMemo(()=>{const out=new Set<string>();const walk=(id:string)=>{for(const person of reports.get(id)||[]){out.add(person.id);walk(person.id);}};if(selected)walk(selected.id);return out;},[reports,selected]);
 const withoutHod=departments.filter(row=>!row.hodEmployeeId||!byId.has(row.hodEmployeeId)||row.hodEmployee?.status!=="ACTIVE");
 const loose=(reports.get("")||[]).length;
 const choose=(id:string)=>{setSelectedId(id);setMessage("");if(window.matchMedia("(max-width: 900px)").matches)requestAnimationFrame(()=>panel.current?.scrollIntoView({behavior:"smooth",block:"start"}));};
 const setBoss=async(person:Employee,reportsToId:string|null)=>{
  setSelectedId(person.id);
  const boss=reportsToId?byId.get(reportsToId):undefined;
  const patch=(row:Employee)=>setEmployees(all=>all.map(item=>item.id===row.id?row:item));
  const result=await optimistic(()=>{patch({...person,reportsToId,reportsTo:boss?{id:boss.id,employeeId:boss.employeeId,name:boss.name,email:boss.email,status:boss.status}:null});return()=>patch(person);},()=>workflowRequest(`/employees/${person.id}/reports-to`,{reportsToId},"PUT"),{ids:[person.id]});
  setMessage(result.ok?(boss?`${nameOf(person)} now reports to ${nameOf(boss)}.`:`${nameOf(person)} is now at the top of the chart.`):`Reports to was not saved. ${errorText(result.error,"Please try again.")}`);
 };
 const branch=(bossId:string,depth:number):ReactNode=>{
  const people=reports.get(bossId);if(!people?.length)return null;
  return <ul className={depth?"org-branch":"org-tree"}>{people.map(person=>{const teams=led.get(person.id)||[];return <li key={person.id}>
   <button type="button" className="org-node" aria-current={selected?.id===person.id?"true":undefined} onClick={()=>choose(person.id)}>
    <strong>{nameOf(person)}</strong><span>{teams.length?list(teams.map(row=>row.name)):"No department of their own"}</span><small>{teams.length?headcount(teams.reduce((sum,row)=>sum+(row._count?.employees||0),0)):""}</small>
   </button>{branch(person.id,depth+1)}</li>;})}</ul>;
 };
 const panelFor=(person:Employee)=>{
  const teams=led.get(person.id)||[],reviewer=trainingReviewer(person);
  return <section ref={panel} className="card org-panel" aria-label={`${nameOf(person)} details`}>
   <h3>{nameOf(person)}</h3><p className="org-panel-meta">{[person.role,person.department?.name].filter(Boolean).join(", ")}</p>
   <dl className="org-route" aria-label="Who reviews training">
    {teams.length>0&&<div><dt>Staff in {list(teams.map(row=>row.name))}</dt><dd>Reviewed by {nameOf(person)}</dd></div>}
    <div className={reviewer?"":"is-missing"}><dt>When {nameOf(person)} attends training</dt><dd>{reviewer?<>Reviewed by {reviewer.name}{reviewer.source==="profile"?" (set on their employee profile)":""}</>:<>Nobody above them yet. Choose who they report to below, or set a HOD on their employee profile.</>}</dd></div>
   </dl>
   <label className="field">Reports to<select value={person.reportsToId||""} onChange={e=>void setBoss(person,e.target.value||null)}><option value="">Nobody (top of the chart)</option>{person.reportsToId&&!onChart.some(row=>row.id===person.reportsToId)&&person.reportsTo&&<option value={person.reportsToId}>{nameOf(person.reportsTo)}</option>}{onChart.filter(row=>row.id!==person.id&&!below.has(row.id)).map(row=><option key={row.id} value={row.id}>{nameOf(row)}{led.get(row.id)?.length?`, ${list(led.get(row.id)!.map(d=>d.name))}`:""}</option>)}</select></label>
   {message&&<p className="org-message" role="status">{message}</p>}
   {teams.length>0&&<div className="org-teams"><h4>Departments they lead</h4><ul>{teams.map(row=><li key={row.id}><span>{row.name}<small>{headcount(row._count?.employees||0)}</small></span><button type="button" className="button button-secondary" onClick={()=>setEditing(row)}>Change HOD</button></li>)}</ul></div>}
  </section>;
 };
 return <section className="page-stack"><div className="module-intro"><div><h2>Org chart</h2><p>Each HOD reviews their staff's training. When a HOD attends training themself, the person they report to reviews it.</p></div></div>
 {loading&&<p role="status">Loading the org chart…</p>}{error&&<p className="form-error" role="alert">{error}<button onClick={()=>void load()}>Retry</button></p>}
 {!loading&&!error&&!departments.length&&<p>No departments yet. Add or import employees first.</p>}
 {!loading&&!error&&departments.length>0&&<div className="org-layout">
  <div className="org-column">
   <section className="card org-chart" aria-label="Org chart">
    {onChart.length?<><p className="org-summary">{onChart.length} {onChart.length===1?"person":"people"} on the chart{loose>1?<>, <span>{loose} at the top</span>. Choose someone to set who they report to.</>:". Choose someone to see or change who they report to."}</p>{branch("",0)}</>:<p className="org-summary">Nobody is on the chart yet. Choose a HOD for a department below to start it.</p>}
   </section>
   {withoutHod.length>0&&<section className="card org-unassigned" aria-label="Departments without a HOD"><h3>Departments without a HOD</h3><p>Their staff's training reviews have nowhere to go until you choose one.</p><ul>{withoutHod.map(row=><li key={row.id}><span>{row.name}<small>{row.hodEmployeeId?"HOD is inactive":row.hodEmail||row.hodName?`Manual contact: ${row.hodName||row.hodEmail}`:headcount(row._count?.employees||0)}</small></span><button type="button" className="button button-secondary" onClick={()=>setEditing(row)}>Choose HOD</button></li>)}</ul></section>}
  </div>
  {selected&&panelFor(selected)}
 </div>}
 {editing&&createPortal(<div className="fleet-dialog-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setEditing(null);}}><section className="fleet-dialog" role="dialog" aria-modal="true" aria-label={`Choose HOD for ${editing.name}`}><header><div><span>{editing.name}</span><strong>Choose department HOD</strong></div><button aria-label="Close" onClick={()=>setEditing(null)}>×</button></header><div className="fleet-form"><DepartmentHodAssignment key={editing.id} department={editing} employees={employees} onApply={local=>{const before=departments;setEditing(null);setDepartments(all=>all.map(row=>row.id===local.id?local:row));setMessage(`${local.name} HOD updated.`);return()=>setDepartments(before);}} onSaved={saved=>{setDepartments(all=>all.map(row=>row.id===saved.id?saved:row));}} onFailed={setMessage}/></div></section></div>,document.body)}
 </section>;
}
