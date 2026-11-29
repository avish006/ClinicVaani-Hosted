import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
for (const key of Object.keys(process.env)) if (/^(GOOGLE_|BOLNA_|TWILIO_|META_|OPENAI_|GEMINI_|PAYMENT_|SHEET_|CLINIC_|AUTH_)/.test(key)) delete process.env[key];
Object.assign(process.env,{SKIP_DOTENV:"1",STORE:"memory",ADMIN_PASSWORD:"test-only-owner",TWILIO_AUTH_TOKEN:"fixture",TWILIO_WHATSAPP_FROM:"+15550001111",TWILIO_REPLY_URL:"https://example.invalid/api/whatsapp/twilio"});
process.env.META_WA_PHONE_NUMBER_ID="fixture-number";
process.env.META_WA_APP_SECRET="fixture-meta-secret";
process.env.META_WA_VERIFY_TOKEN="fixture-verify";
const {createApiServer}=await import("./index.mjs");
const {clinicInstant,addDays,clinicDate}=await import("./time.mjs");
const {nextAvailable}=await import("./domain.mjs");
const {db}=await import("./state.mjs");
const server=createApiServer();
await server.ready;
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const base="http://127.0.0.1:"+server.address().port;
async function call(path,body,token=""){
  const res=await fetch(base+path,{method:body?"POST":"GET",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:body && JSON.stringify(body)});
  return {code:res.status,data:await res.json()};
}
try {
  const login=async (username,password)=>(await call("/api/auth/login",{username,password})).data.token;
  const owner=await login("","test-only-owner");
  const desk=(b,t=owner)=>call("/api/desk",b,t);
  const view=(await desk()).data;
  const doctorId=view.doctors[0].id;
  const doctor=db.doctors.find(d=>d.id===doctorId);
  const opening=nextAvailable(doctor,addDays(clinicDate(),35));
  const when=opening.date+"T"+opening.slots[0];
  assert.equal((await desk({action:"closure",date:opening.date,doctorId})).code,200);
  const booking={action:"book",doctorId,when,name:"Desk fixture",phone:"+919999990001"};
  assert.equal((await desk(booking)).code,409);
  assert.notEqual(nextAvailable(doctor,opening.date).date,opening.date);
  await desk({action:"reopen",id:(await desk()).data.closures[0].id});
  const a=(await desk(booking)).data.appointment;
  assert.equal(a.startsAt,clinicInstant(opening.date,opening.slots[0]));
  assert.equal((await desk({action:"closure",date:opening.date})).code,409);
  const account={action:"staff",role:"doctor",doctorId,username:"dr.fixture",password:"fixture-1234567"};
  assert.equal((await desk(account)).code,200);
  const dr=await login(account.username,account.password);
  assert.ok(dr);
  assert.equal((await call("/api/appointments",undefined,dr)).code,401);
  assert.equal((await desk(account,dr)).code,403);
  assert.equal((await desk(undefined,dr)).data.doctors.length,1);
  assert.equal((await desk({action:"arrive",name:"Walk-in",phone:"9999999999",doctorId})).code,200);
  const visit=(await desk(undefined,dr)).data.visits[0];
  assert.equal((await desk({action:"start",id:visit.id},dr)).code,200);
  assert.equal((await desk({action:"start",id:visit.id},dr)).code,422);
  assert.equal((await desk({action:"finish",id:visit.id},dr)).code,200);
  assert.equal((await desk(undefined,dr)).data.visits.length,0);
  const {createAppointment}=await import("./domain.mjs");
  const scheduled=createAppointment({patientName:"Arrival fixture",phone:"9000000001",doctorId,startsAt:clinicInstant(clinicDate(),"01:02"),bookedBy:"staff"}).appointment;
  assert.ok(scheduled);
  assert.equal((await desk({action:"arrive",appointmentId:scheduled.id})).code,200);
  assert.equal((await desk({action:"arrive",appointmentId:scheduled.id})).code,422);
  const delay=await desk({action:"delay",minutes:15,doctorId});
  assert.match(delay.data.message,/0 of 1/);
  const checked=(await desk(undefined,dr)).data.visits[0];
  assert.equal(checked.wait,15);
  await desk({action:"start",id:checked.id},dr);
  await desk({action:"finish",id:checked.id},dr);
  assert.equal(scheduled.status,"completed");
  const reception={...account,username:"reception.fixture",role:"reception"};
  await desk(reception);
  const front=await login(reception.username,reception.password);
  db.payments.push({id:"fixture-payment",amount:200,appointmentId:a.id,status:"pending"});
  assert.equal((await desk({action:"paid",id:"fixture-payment"},dr)).code,403);
  assert.equal((await desk({action:"paid",id:"fixture-payment"},front)).data.payment.status,"paid");
  assert.ok((await desk()).data.history.some(h=>h.actor===reception.username && h.subject==="fixture-payment"));
  const signed=async (sid,body,signature=true)=>{
    const params={From:"whatsapp:"+booking.phone,To:"whatsapp:+15550001111",MessageSid:sid,Body:body};
    const sig=createHmac("sha1","fixture").update(process.env.TWILIO_REPLY_URL+Object.keys(params).sort().map(k=>k+params[k]).join("")).digest("base64");
    return fetch(base+"/api/whatsapp/twilio",{method:"POST",headers:{"x-twilio-signature":signature?sig:"invalid"},body:new URLSearchParams(params)});
  };
  assert.equal((await signed("a","CANCEL "+a.id+" YES",false)).status,403);
  assert.match(await (await signed("b","CONFIRM "+a.id)).text(),/confirmed/);
  const choices=await (await signed("c","MOVE "+a.id)).text();
  const move=choices.match(/MOVE [\w-]+ [\d-]+T[\d:]+/)[0];
  assert.match(await (await signed("d",move)).text(),/rescheduled/);
  assert.match(await (await signed("e","CANCEL "+a.id)).text(),/YES/);
  const getChallenge=await fetch(base+"/api/whatsapp/meta?hub.mode=subscribe&hub.verify_token=fixture-verify&hub.challenge=42");
  assert.equal(await getChallenge.text(),"42");
  const raw=JSON.stringify({entry:[{changes:[{value:{metadata:{phone_number_id:"fixture-number"},messages:[{id:"meta-1",from:booking.phone.slice(1),text:{body:"CONFIRM "+a.id}}]}}]}]});
  const metaSig="sha256="+createHmac("sha256","fixture-meta-secret").update(raw).digest("hex");
  const originalFetch=globalThis.fetch;
  const outbound=[];
  globalThis.fetch=(url,init)=> {
    if(String(url).startsWith("https://graph.facebook.com/")) {
      outbound.push(JSON.parse(init.body));return Promise.resolve(Response.json({messages:[{id:"accepted"}]}));
    }
    return originalFetch(url,init);
  };
  try {
    const metaPost=sig=>fetch(base+"/api/whatsapp/meta",{method:"POST",body:raw,headers:{"x-hub-signature-256":sig}});
    assert.equal((await metaPost("invalid")).status,403);
    assert.equal((await metaPost(metaSig)).status,200);
    assert.equal((await metaPost(metaSig)).status,200);
    assert.equal(outbound.length,1);
    assert.match(outbound[0].text.body,/confirmed/);
  } finally {globalThis.fetch=originalFetch;}
  const cancel=()=>signed("f","CANCEL "+a.id+" YES");
  const response=await (await cancel()).text();
  assert.match(response,/cancelled/);
  assert.equal(await (await cancel()).text(),response);
  assert.ok((await desk()).data.history.some(h=>h.actor===account.username && h.action==="finish"));
  assert.ok((await desk()).data.history.some(h=>h.actor==="WhatsApp patient" && h.action==="Appointment cancelled"));
  await desk({action:"disable",id:account.username});
  assert.equal((await desk(undefined,dr)).code,401);
  console.log("Front desk, authenticated staff, closures and signed WhatsApp booking workflows passed.");
} finally {await new Promise(r=>server.close(r));}
