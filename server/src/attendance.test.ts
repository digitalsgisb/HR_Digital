import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./app.js";
import { env } from "./env.js";
import { attendanceWindow, finalizeTrainingAttendance, hrCheckIn, normalizeAttendanceName, undoHrCheckIn, publicAttendanceSession, sessionHours, trainingDayCount } from "./attendance.js";
import { installTrainingFixture } from "./training-fixture.js";

test("attendance timing and name comparison use stable employee details", () => {
  const start=new Date("2026-10-22T01:00Z"),end=new Date("2026-10-22T04:00Z");
  const window=attendanceWindow({dateStart:start,dateEnd:end});
  assert.equal(window.opensAt.toISOString(),"2026-10-22T00:30:00.000Z");
  assert.equal(window.closesAt.toISOString(),"2026-10-22T06:00:00.000Z");
  assert.equal(sessionHours(start,end),3);
  assert.equal(sessionHours(new Date("2026-12-07T01:00Z"),new Date("2026-12-09T09:00Z")),24,"three days of 9am-5pm count 8 hours a day");
  assert.equal(trainingDayCount(new Date("2026-12-07T01:00Z"),new Date("2026-12-09T09:00Z")),3);
  assert.equal(normalizeAttendanceName("  QA   Participant "),normalizeAttendanceName("qa participant"));
  assert.throws(()=>attendanceWindow({dateStart:start,dateEnd:null}),/end time/);
});

test("internal/OJT QR check-in is private, repeatable, closes correctly, and counts hours after end", async () => {
  const previous=env.emailTransport; env.emailTransport="preview";
  const fixture=installTrainingFixture(); const server=createApp({ auth: false }).listen(0,"127.0.0.1");
  await new Promise<void>(resolve=>server.once("listening",resolve));
  try {
    const address=server.address();assert.ok(address&&typeof address!=="string");const origin=`http://127.0.0.1:${address.port}`;
    const now=new Date(),start=new Date(now.getTime()-10*60000),end=new Date(now.getTime()+50*60000);
    const body={title:"QA Training",category:"Safety",dateStart:start.toISOString(),dateEnd:end.toISOString(),trainerName:"QA Trainer",venue:"QA Room",capacity:2,deliveryMethod:"Internal training / OJT",notifyParticipants:false,participantEmployeeIds:fixture.employees.map(person=>person.id)};
    const post=async(path:string,input:unknown)=>fetch(origin+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});
    const planned=await post("/api/training-plans",body);assert.equal(planned.status,201);const session=await planned.json() as any;
    assert.equal(session.attendanceEnabled,true);assert.equal(session.attendanceToken.length,32);
    const hrPath=`/api/training-sessions/${session.id}/attendance`;
    let details=await (await fetch(origin+hrPath)).json() as any;
    assert.equal(details.participants.length,2);assert.ok(details.url.includes("/attendance/"));
    // The evaluation tracker on the training page reads these.
    assert.deepEqual(details.participants.map((person:any)=>[person.employeeId,person.hasEmail,person.evaluationSubmittedAt,person.evaluationStarted]).sort(),[["QA-001",true,null,false],["QA-002",false,null,false]]);
    const guestPath=new URL(details.url).pathname;
    const page=await fetch(origin+guestPath);const html=await page.text();assert.equal(page.status,200);
    assert.match(html,/\/training\/portal.css\?v=[a-f0-9]+/);assert.match(html,/data:image\/png;base64/);assert.match(html,/Employee ID/);assert.match(html,/Full name/);assert.doesNotMatch(html,/QA Without Email|qa@example.test|Primary navigation/);
    assert.match(page.headers.get("cache-control")||"",/no-store/);
    const script=await fetch(origin+"/attendance/client.js");const clientScript=await script.text();assert.match(clientScript,/Submitted|Attendance received/);
    const input={employeeId:"qa-002",name:"qa without email",confirmed:true};
    assert.equal((await post(guestPath+"/check-in",{...input,name:"Wrong person"})).status,400);
    assert.equal((await post(guestPath+"/check-in",{...input,employeeId:"not-assigned"})).status,400);
    assert.equal((await post(guestPath+"/check-in",{...input,confirmed:false})).status,400);
    const responses=await Promise.all([post(guestPath+"/check-in",input),post(guestPath+"/check-in",input)]);assert.ok(responses.every(response=>response.status===200));
    const first=await responses[0].json() as any;assert.ok(first.checkedInAt);
    // Execute the exact served form script against the running API as well as
    // checking raw requests. This verifies receipt rendering and duplicate UX.
    let submit: ((event: {preventDefault:()=>void})=>Promise<void>) | undefined;
    const button={disabled:false,textContent:"Submit attendance",dataset:{} as Record<string,string>};
    const output={textContent:"",dataset:{} as Record<string,string>,focus:()=>{}};
    const form={action:origin+guestPath+"/check-in",hidden:false,reportValidity:()=>true,querySelector:()=>button,elements:{employeeId:{value:input.employeeId},name:{value:input.name},confirmed:{checked:true}},addEventListener:(_name:string,callback:typeof submit)=>{submit=callback;}};
    new Function("document","fetch","Intl",clientScript)({querySelector:(selector:string)=>selector==="form"?form:output},fetch,Intl);
    assert.ok(submit);await submit({preventDefault:()=>{}});
    assert.equal(form.hidden,true);assert.equal(output.dataset.state,"success");assert.equal(output.dataset.pending,undefined);assert.equal(button.dataset.state,"done");assert.match(output.textContent,/already received/);assert.match(output.textContent,/QA Without Email/);assert.ok(output.textContent.includes("\n"));
    details=await (await fetch(origin+hrPath)).json() as any;
    assert.equal(details.participants.filter((person:any)=>person.checkedInAt).length,1);
    assert.equal(details.participants.find((person:any)=>person.employeeId==="QA-002").status,"REQUIRED");
    let summary=await (await fetch(origin+"/api/dashboard/summary")).json() as any;assert.equal(summary.stats.totalTrainingHours,0);
    await finalizeTrainingAttendance(new Date(end.getTime()+1000));
    details=await (await fetch(origin+hrPath)).json() as any;const trainee=details.participants.find((person:any)=>person.employeeId==="QA-002");
    assert.equal(trainee.status,"COMPLETED");assert.equal(trainee.hours,1);assert.equal(trainee.source,"QR");
    summary=await (await fetch(origin+"/api/dashboard/summary")).json() as any;assert.equal(summary.stats.totalTrainingHours,1);
    await finalizeTrainingAttendance(new Date(end.getTime()+2000));
    summary=await (await fetch(origin+"/api/dashboard/summary")).json() as any;assert.equal(summary.stats.totalTrainingHours,1);
    await assert.rejects(publicAttendanceSession(session.attendanceToken,new Date(end.getTime()+2*3600000+1)),/closed/);
    const rotated=await post(hrPath+"/qr",{rotate:true});assert.equal(rotated.status,200);const newDetails=await rotated.json() as any;
    assert.notEqual(newDetails.url,details.url);assert.equal((await fetch(origin+guestPath)).status,404);
    assert.equal((await fetch(origin+hrPath+"/qr",{method:"DELETE"})).status,200);
    assert.equal((await fetch(origin+new URL(newDetails.url).pathname)).status,404);
    assert.equal((await fetch(origin+hrPath)).status,200);
    assert.equal((await fetch(origin+`/api/training-sessions/${session.id}`,{method:"DELETE"})).status,200);
    assert.equal((await fetch(origin+hrPath)).status,404);
    assert.equal((await fetch(origin+"/attendance/invalid")).status,404);
    assert.equal((await fetch(origin+"/attendance/unmatched/route")).status,404);
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));fixture.restore();env.emailTransport=previous;}
});

test("guest check-in suggests names only from this training's list", async () => {
  const fixture=installTrainingFixture(); const server=createApp({ auth: false }).listen(0,"127.0.0.1");
  await new Promise<void>(resolve=>server.once("listening",resolve));
  try {
    const address=server.address();assert.ok(address&&typeof address!=="string");const origin=`http://127.0.0.1:${address.port}`;
    const now=new Date(),start=new Date(now.getTime()-10*60000),end=new Date(now.getTime()+50*60000);
    const planned=await fetch(origin+"/api/training-plans",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({title:"QA Lookup",category:"Safety",dateStart:start.toISOString(),dateEnd:end.toISOString(),trainerName:"QA",venue:"QA Room",capacity:2,deliveryMethod:"Internal training / OJT",notifyParticipants:false,participantEmployeeIds:[fixture.employees[1]!.id]})});
    const session=await planned.json() as any;const guestPath=`/attendance/${session.attendanceToken}`;
    const html=await (await fetch(origin+guestPath)).text();assert.match(html,/role="combobox"/);assert.match(html,/Check in for this training/);assert.ok(html.includes("records attendance for <strong>QA Training</strong> on "));assert.match(html,/id-suggestions/);
    const lookup=async(q:string)=>fetch(origin+guestPath+"/lookup?employeeId="+encodeURIComponent(q));
    assert.equal((await lookup("qa")).status,400);
    const found=await (await lookup("qa-")).json() as any;
    assert.deepEqual(found.matches,[{employeeId:"QA-002",name:"QA Without Email",checkedIn:false,submitted:false}]);
    assert.deepEqual((await (await lookup("qa-001")).json() as any).matches,[]);
    assert.equal((await fetch(origin+"/attendance/"+"x".repeat(32)+"/lookup?employeeId=qa-002")).status,404);
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));fixture.restore();}
});

test("evaluation QR opens 30 minutes before the end and sends people to their own form", async () => {
  const fixture=installTrainingFixture(); const server=createApp({ auth: false }).listen(0,"127.0.0.1");
  await new Promise<void>(resolve=>server.once("listening",resolve));
  try {
    const address=server.address();assert.ok(address&&typeof address!=="string");const origin=`http://127.0.0.1:${address.port}`;
    const now=new Date();
    const plan=async(endInMinutes:number)=>{const response=await fetch(origin+"/api/training-plans",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({title:"QA Evaluation",category:"Safety",dateStart:new Date(now.getTime()-60*60000).toISOString(),dateEnd:new Date(now.getTime()+endInMinutes*60000).toISOString(),trainerName:"QA",venue:"QA Room",capacity:2,deliveryMethod:"Internal training / OJT",notifyParticipants:false,participantEmployeeIds:fixture.employees.map(person=>person.id)})});const session=await response.json() as any;const details=await (await fetch(origin+`/api/training-sessions/${session.id}/attendance`)).json() as any;return {...session,evaluationUrl:details.evaluationUrl,path:new URL(details.evaluationUrl).pathname};};
    const early=await plan(90);
    assert.match(early.path,/^\/training\/evaluate\/[A-Za-z0-9_-]+$/);const earlyPage=await fetch(origin+early.path);assert.equal(earlyPage.status,200);assert.match(await earlyPage.text(),/The evaluation opens/);
    assert.equal((await fetch(origin+early.path+"/lookup?employeeId=qa-")).status,409);
    const open=await plan(20);const base=open.path;
    const html=await (await fetch(origin+base)).text();assert.match(html,/Fill in your evaluation for this training/);assert.match(html,/role="combobox"/);assert.match(html,new RegExp(`data-lookup="${base}/lookup"`));
    const found=await (await fetch(origin+base+"/lookup?employeeId=qa-00")).json() as any;assert.equal(found.matches.length,2);assert.equal(found.matches[0].submitted,false);
    const start=(input:unknown)=>fetch(origin+base+"/start",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});
    assert.equal((await start({employeeId:"qa-002",name:"Someone else",confirmed:true})).status,400);
    // No check-in, no evaluation.
    const absent=await start({employeeId:"qa-002",name:"qa without email",confirmed:true});assert.equal(absent.status,409);assert.match((await absent.json() as any).message,/no check-in/);
    fixture.sessions.find((row:any)=>row.id===open.id)!.completions.find((record:any)=>record.employee.employeeId.toLowerCase()==="qa-002").checkedInAt=new Date();
    const ok=await start({employeeId:"qa-002",name:"qa without email",confirmed:true});assert.equal(ok.status,200);assert.match((await ok.json() as any).url,/^\/training\/summary\//);
    assert.equal((await fetch(origin+"/training/evaluate/not-a-real-token")).status,404);
    const script=await (await fetch(origin+"/training/evaluate/client.js")).text();assert.match(script,/dataset\.lookup/);assert.match(script,/location\.assign/);
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));fixture.restore();}
});

test("HR can open the evaluation early; the form, QR and email sweep follow it", async () => {
  const fixture=installTrainingFixture(); const server=createApp({ auth: false }).listen(0,"127.0.0.1");
  await new Promise<void>(resolve=>server.once("listening",resolve));
  try {
    const address=server.address();assert.ok(address&&typeof address!=="string");const origin=`http://127.0.0.1:${address.port}`;
    const now=new Date();
    const planned=await fetch(origin+"/api/training-plans",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({title:"QA Early",category:"Safety",dateStart:new Date(now.getTime()-60*60000).toISOString(),dateEnd:new Date(now.getTime()+3*3600000).toISOString(),trainerName:"QA",venue:"QA Room",capacity:2,deliveryMethod:"Internal training / OJT",notifyParticipants:false,participantEmployeeIds:fixture.employees.map(person=>person.id)})});
    const session=await planned.json() as any;
    const before=await (await fetch(origin+`/api/training-sessions/${session.id}/attendance`)).json() as any;
    assert.equal(before.evaluationOpenedEarly,false);assert.ok(new Date(before.evaluationOpensAt).getTime()>Date.now());
    const path=new URL(before.evaluationUrl).pathname;
    assert.equal((await fetch(origin+path+"/lookup?employeeId=qa-")).status,409);
    const opened=await fetch(origin+`/api/training-sessions/${session.id}/evaluation/open`,{method:"POST"});assert.equal(opened.status,200);
    const after=await opened.json() as any;
    assert.equal(after.evaluationOpenedEarly,true);assert.ok(new Date(after.evaluationOpensAt).getTime()<=Date.now());
    assert.equal(new Date(after.dateEnd).getTime(),new Date(before.dateEnd).getTime(),"the training's end time is unchanged");
    assert.equal((await fetch(origin+path+"/lookup?employeeId=qa-")).status,200);
    const again=await (await fetch(origin+`/api/training-sessions/${session.id}/evaluation/open`,{method:"POST"})).json() as any;
    assert.equal(again.evaluationOpensAt,after.evaluationOpensAt,"opening twice keeps the first time");
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));fixture.restore();}
});

test("HR can check someone in after the training ended long ago, with hours, and undo only its own check-in", async () => {
  const session = { archivedAt: null, dateStart: new Date("2026-01-05T01:00Z"), dateEnd: new Date("2026-01-05T09:00Z") };
  const row: any = { id: "c1", sessionId: "s1", status: "REQUIRED", checkedInAt: null, attendanceSource: null, hours: 0, completedAt: null, session, employee: {} };
  const db: any = { trainingCompletion: {
    findFirst: async ({ where }: any) => where.id === row.id && where.sessionId === row.sessionId ? { ...row } : null,
    updateMany: async ({ where, data }: any) => { if (where.checkedInAt === null && row.checkedInAt) return { count: 0 }; if (where.attendanceSource && row.attendanceSource !== where.attendanceSource) return { count: 0 }; Object.assign(row, data); return { count: 1 }; },
  } };
  const now = new Date("2026-12-07T02:00Z");
  assert.deepEqual(await hrCheckIn("s1", "c1", now, db), { checkedInAt: now, source: "HR" });
  assert.equal(row.status, "COMPLETED"); assert.equal(row.hours, 8); assert.equal(row.completedAt, session.dateEnd); assert.equal(row.attendanceSource, "HR");
  await undoHrCheckIn("s1", "c1", db);
  assert.equal(row.checkedInAt, null); assert.equal(row.status, "REQUIRED"); assert.equal(row.hours, 0);
  Object.assign(row, { checkedInAt: now, attendanceSource: "QR" });
  await assert.rejects(undoHrCheckIn("s1", "c1", db), /QR code/);
  Object.assign(row, { checkedInAt: null, attendanceSource: null, status: "NOT_REQUIRED" });
  await assert.rejects(hrCheckIn("s1", "c1", now, db), /Restore them/);
  Object.assign(row, { status: "REQUIRED", session: { ...session, dateStart: new Date("2027-01-01T01:00Z"), dateEnd: new Date("2027-01-01T09:00Z") } });
  await assert.rejects(hrCheckIn("s1", "c1", now, db), /30 minutes before/);
  await assert.rejects(hrCheckIn("s1", "other", now, db), /not on this training/);
});
