import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
/** Mirrors the server's routing: the first department up the reports-to line that this person doesn't lead. */
export function reviewingDepartment(person:{id?:string;email?:string|null},start:Department|null|undefined,parentOf:(row:Department)=>Department|null|undefined){
 const email=person.email?.trim().toLowerCase(),seen=new Set<string>();
 for(let row=start;row&&!seen.has(row.id);row=parentOf(row)){
  seen.add(row.id);
  const leadsIt=row.hodEmployeeId?!!person.id&&row.hodEmployeeId===person.id:!!email&&row.hodEmail?.trim().toLowerCase()===email;
  if(!leadsIt) return row;
 }
 return null;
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
const people=(count?:number)=>count===undefined?"":`${count} ${count===1?"person":"people"}`;

export function DepartmentHods(){
 const [rows,setRows]=useState<Department[]>([]),[employees,setEmployees]=useState<Employee[]>([]),[error,setError]=useState(""),[message,setMessage]=useState(""),[loading,setLoading]=useState(true),[selectedId,setSelectedId]=useState("");
 const panel=useRef<HTMLElement>(null);
 const load=async()=>{setLoading(true);setError("");try{const [departments,people]=await Promise.all([workflowRequest<Department[]>("/departments"),api.getEmployees()]);setRows(departments);setEmployees(people);}catch(e){setError(e instanceof Error?e.message:"Could not load departments.");}finally{setLoading(false);}};
 useEffect(()=>{void load();},[]);
 const byId=useMemo(()=>new Map(rows.map(row=>[row.id,row])),[rows]);
 const parentOf=(row:Department)=>row.parentId?byId.get(row.parentId):null;
 // Departments whose parent is missing are drawn at the top level so none disappear.
 const children=useMemo(()=>{const map=new Map<string,Department[]>();for(const row of rows){const key=row.parentId&&byId.has(row.parentId)?row.parentId:"";map.set(key,[...(map.get(key)||[]),row]);}return map;},[rows,byId]);
 const selected=byId.get(selectedId)||children.get("")?.[0];
 const below=useMemo(()=>{const out=new Set<string>();const walk=(id:string)=>{for(const row of children.get(id)||[]){out.add(row.id);walk(row.id);}};if(selected)walk(selected.id);return out;},[children,selected]);
 const replace=(row:Department)=>setRows(all=>all.map(item=>item.id===row.id?{...item,...row}:item));
 const missing=rows.filter(row=>!activeHod(row)).length;
 const choose=(id:string)=>{setSelectedId(id);setMessage("");if(window.matchMedia("(max-width: 900px)").matches)requestAnimationFrame(()=>panel.current?.scrollIntoView({behavior:"smooth",block:"start"}));};
 const setParent=async(row:Department,parentId:string|null)=>{
  const result=await optimistic(()=>{replace({...row,parentId});return()=>replace(row);},()=>workflowRequest<Department>(`/departments/${row.id}/parent`,{parentId},"PUT"),{ids:[row.id]});
  if(result.ok){replace(result.value);setMessage(parentId?`${row.name} now reports to ${byId.get(parentId)?.name}.`:`${row.name} is now at the top of the chart.`);}
  else setMessage(`Reports to was not saved. ${errorText(result.error,"Please try again.")}`);
 };
 const branch=(parentId:string,depth:number):ReactNode=>{
  const list=children.get(parentId);if(!list?.length)return null;
  return <ul className={depth?"org-branch":"org-tree"}>{list.map(row=>{const hod=activeHod(row);return <li key={row.id}>
   <button type="button" className={`org-node${hod?"":" is-missing"}`} aria-current={selected?.id===row.id?"true":undefined} onClick={()=>choose(row.id)}>
    <strong>{row.name}</strong><span>{hod?hod.name:row.hodEmployeeId?"HOD is inactive":"No HOD"}</span><small>{people(row._count?.employees)}</small>
   </button>{branch(row.id,depth+1)}</li>;})}</ul>;
 };
 const route=(row:Department)=>{
  const hod=activeHod(row);
  if(!hod) return <div className="is-missing"><dt>Staff in {row.name}</dt><dd>Nobody reviews their training yet. Choose a HOD below.</dd></div>;
  const reviewer=reviewingDepartment(hod,row,parentOf),boss=reviewer&&activeHod(reviewer);
  return <><div><dt>Staff in {row.name}</dt><dd>Reviewed by {hod.name}</dd></div>
   <div className={boss?"":"is-missing"}><dt>When {hod.name} attends training</dt><dd>{boss?<>Reviewed by {boss.name}, HOD of {reviewer.name}</>:reviewer?<>{reviewer.name} has no HOD yet, so nobody reviews them</>:<>Nobody above them. Set a HOD on their employee profile to choose who reviews them.</>}</dd></div></>;
 };
 return <section className="page-stack"><div className="module-intro"><div><h2>Org chart and HODs</h2><p>Each department's HOD reviews their staff's training. When a HOD attends training themself, the review goes up to the HOD of the department theirs reports to.</p></div></div>
 {loading&&<p role="status">Loading departments…</p>}{error&&<p className="form-error" role="alert">{error}<button onClick={()=>void load()}>Retry</button></p>}
 {!loading&&!error&&!rows.length&&<p>No departments yet. Add or import employees first.</p>}
 {!!rows.length&&<div className="org-layout">
  <section className="card org-chart" aria-label="Department org chart">
   <p className="org-summary">{rows.length} departments{missing?<>, <span>{missing} without a HOD</span></>:""}. Choose one to change its HOD or who it reports to.</p>
   {branch("",0)}
  </section>
  {selected&&<section ref={panel} className="card org-panel" aria-label={`${selected.name} details`}>
   <h3>{selected.name}</h3><p className="org-panel-meta">{selected.parentId&&byId.get(selected.parentId)?`Reports to ${byId.get(selected.parentId)!.name}.`:"Top of the chart."} {selected._count&&`${people(selected._count.employees)}.`}</p>
   <dl className="org-route" aria-label="Who reviews training">{route(selected)}</dl>
   <label className="field">Reports to<select value={selected.parentId||""} onChange={e=>void setParent(selected,e.target.value||null)}><option value="">Nobody (top of the chart)</option>{rows.filter(row=>row.id!==selected.id&&!below.has(row.id)).map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
   {message&&<p className="org-message" role="status">{message}</p>}
   <DepartmentHodAssignment key={selected.id} department={selected} employees={employees} onApply={local=>{replace(local);setMessage(`${local.name} HOD updated.`);return()=>{replace(selected);setMessage("");};}} onSaved={saved=>{replace(saved);}} onFailed={setMessage}/>
  </section>}
 </div>}
 </section>;
}
