import { randomUUID } from "node:crypto";
import { db } from "./state.mjs";
import { put, rows, audit } from "./desk-state.mjs";
import { persistTable, persistRow } from "./domain.mjs";
import { config } from "./config.mjs";
import { clinicDate, addDays } from "./time.mjs";

const save = () => persistTable("meta");
const digits = phone => String(phone || "").replace(/\D/g,"").replace(/^0+(?=\d{10}$)/,"").replace(/^(\d{10})$/,"91$1");
export const language = phone => db.meta["language:"+digits(phone)] || "Hinglish";
export function preference({phone,language:lang}) {
  if (!/^\d{10,15}$/.test(digits(phone)) || !["Hindi","English","Hinglish"].includes(lang)) return {ok:false,message:"Choose Hindi, English or Hinglish and supply the patient's number."};
  db.meta["language:"+digits(phone)] = lang; save();
  return {ok:true,message:"Continue in "+lang+". The patient's language preference is saved."};
}
const callKey = id => typeof id==="string" && /^[a-zA-Z0-9_-]{3,100}$/.test(id);
export function handoff({call_id,phone,request,attempted}) {
  if (!callKey(call_id) || !/^\d{10,15}$/.test(digits(phone))) return {ok:false,message:"Ask for a callback number and use the current call identifier."};
  let ticket=rows("handoff").find(t=>t.callId===call_id);
  if (!ticket) {
    ticket=put("handoff",{id:"CB-"+randomUUID().slice(0,8),callId:call_id,phone,request:String(request || "").slice(0,400),attempted:String(attempted || "").slice(0,400),language:language(phone),created:Date.now(),state:"waiting",assigned:"Reception"});
    save();
  }
  const state=handoffState(ticket);
  return {ok:true,reference:ticket.id,state,language:ticket.language,message:state==="accepted" && db.clinic?.escalation?.phone ? "Reception accepted. Use transfer_to_staff now." : "Read callback reference "+ticket.id+". Reception has the request. If caller stays on the line, check handoff status again."};
}
export const handoffState = t => t.state==="waiting" && (Date.now()-t.created>60000 || !db.clinic?.escalation?.phone) ? "callback" : t.state;
export function manageHandoff(user,id,action) {
  const t=db.meta["handoff:"+id];
  if (!t || user.role==="doctor") return {status:403,error:"Reception access required."};
  const state=handoffState(t);
  if (action==="claim" && ["waiting","callback"].includes(state)) {
    t.state=state==="waiting"?"accepted":"callback assigned"; t.assigned=user.id;
  } else if (action==="resolve" && ["accepted","callback assigned"].includes(state) && (user.role==="owner" || t.assigned===user.id)) t.state="resolved";
  else return {status:409,error:"Refresh the handoff status."};
  audit("Handoff "+t.state,id); save(); return {ok:true};
}
const recordingKey=id=>"consent:"+id;
const twilio=()=>config.messaging.twilio;
const base=()=> "https://api.twilio.com/2010-04-01/Accounts/"+twilio().accountSid;
const auth=()=>({Authorization:"Basic "+Buffer.from(twilio().accountSid+":"+twilio().authToken).toString("base64")});
async function provider(path,method,fields) {
  const res=await fetch(base()+path,{method,headers:auth(),body:fields?new URLSearchParams(fields):undefined,signal:AbortSignal.timeout(9000)});
  if (method==="DELETE" && res.status===404) return {};
  if (!res.ok) throw Error("Recording provider returned "+res.status);
  return res.status===204?{}:res.json();
}
const busy=new Set();
export async function consent({call_id,call_sid,decision}) {
  if (!callKey(call_id) || !["allow","decline","remove"].includes(decision)) return {ok:false,message:"A call reference and explicit recording choice are required."};
  if (busy.has(call_id)) return {ok:false,message:"Recording change in progress. Retry shortly."};
  busy.add(call_id);
  try {
    const r=db.meta[recordingKey(call_id)] ||= {id:call_id};
    if (r.decision==="remove" && decision==="allow") return {ok:false,message:"Recording was removed for this call."};
    if (decision==="allow" && db.clinic?.agent?.recordingConsent===false) return {ok:false,message:"The clinic has disabled recording."};
    if (decision==="allow" && r.pendingDelete) return {ok:false,message:"Audio deletion is pending."};
    r.decision=decision; r.time=new Date().toISOString(); save();
    if (decision==="allow") {
      if (process.env.TWILIO_CONSENT_RECORDING==="true" && !r.sid && /^CA[a-f\d]{32}$/i.test(call_sid) && twilio().accountSid && twilio().authToken) {
        const recording=await provider("/Calls/"+call_sid+"/Recordings.json","POST",{RecordingChannels:"Dual"});
        if (!/^RE[a-f\d]{32}$/i.test(recording.sid)) throw Error("Invalid recording reference");
        r.sid=recording.sid;r.callSid=call_sid;save();
      }
    } else {
      for(const c of db.calls.filter(c=>(c.executionId||c.id)===call_id)) {c.recordingUrl="";c.sourceRecordingUrl="";persistRow("calls",c);}
      if (r.sid) {
        r.pendingDelete=true;save();
        try {await provider("/Calls/"+r.callSid+"/Recordings/"+r.sid+".json","POST",{Status:"stopped"});} catch { /* completed recordings can already be stopped */ }
        await provider("/Recordings/"+r.sid+".json","DELETE");delete r.sid;delete r.pendingDelete;save();
      }
    }
    audit("Recording "+decision,call_id); save();
    return {ok:true,message:decision==="allow" ? (r.sid?"Recording started.":"Consent saved. Managed recording is off.") : "Recording is off for this call."};
  } catch {return {ok:false,message:"Recording provider did not confirm the change. Reception must retry."};}
  finally {busy.delete(call_id);}
}
export const consentId=c=>db.meta["call-sid:"+c.executionId] || c.executionId || c.id;
export const recordingFor=c=>{
  const r=db.meta[recordingKey(consentId(c))];
  return r?.decision==="allow" && r.sid ? base()+"/Recordings/"+r.sid+".mp3" : "";
};
export function results(days=28) {
  const end=clinicDate(),start=addDays(end,1-days);
  const inside=x=> x && Number.isFinite(new Date(x).getTime()) && clinicDate(x)>=start && clinicDate(x)<=end;
  const contacts=new Map(),offers=new Map();
  for(const t of db.automations) {
    if(t.type==="missed_recovery" && ["called","sent"].includes(t.outcome) && inside(t.updatedAt)) {
      const key=digits(t.phone); if(key) contacts.set(key,[...(contacts.get(key)||[]),Date.parse(t.updatedAt)]);
    }
    if(t.type==="waitlist_offer" && inside(t.createdAt) && ["sent","called","accepted","declined","lost"].includes(t.outcome)) {
      const key=[t.payload?.freedFrom||"",t.doctorId,t.payload?.startsAt].join("/");
      offers.set(key,offers.get(key)||t.outcome==="accepted");
    }
  }
  let recovered=0;
  for(const [phone,times] of contacts) if(db.appointments.some(a=>digits(a.phone)===phone && times.some(t=>Date.parse(a.createdAt)>=t && Date.parse(a.createdAt)<=t+7*86400000))) recovered++;
  const visits=rows("visit").filter(v=>inside(v.arrived) && v.started && Number.isFinite(v.estimate));
  return {start,end,demo:!!db.meta.demoSeed,metrics:[
    {label:"Contacted missed callers who booked within seven days",n:recovered,d:contacts.size},
    {label:"Offered openings filled from the waitlist",n:[...offers.values()].filter(Boolean).length,d:offers.size},
    {label:"Initial wait estimates within ten minutes",n:visits.filter(v=>Math.abs((v.started-v.arrived)/60000-v.estimate)<=10).length,d:visits.length}]};
}
