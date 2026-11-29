import { randomBytes, randomUUID, scryptSync, createHmac, timingSafeEqual } from "node:crypto";
import { db } from "./state.mjs";
import { config } from "./config.mjs";
import { rows, put, audit, actor } from "./desk-state.mjs";
import { persistTable, createAppointment, updateAppointment, nextAvailable } from "./domain.mjs";
import { clinicDate, clinicInstant, spokenWhen, addDays } from "./time.mjs";
import { sendMessage, sendMetaWhatsApp, toE164 } from "./messaging.mjs";
import { language,preference,handoffState,manageHandoff,consent,consentId,results } from "./patient-services.mjs";
import { acceptWaitlistOffer,declineWaitlistOffer } from "./care.mjs";
import { markPaid } from "./payments.mjs";

const invalid = error => ({status:422,error});
const active = a => !["cancelled","completed"].includes(a.status);
const clean = x => String(x ?? "").trim().slice(0,120);
const visible = (user, doctorId) => user.role !== "doctor" || user.doctorId === doctorId;
function queue() {
  const waiting = rows("visit").filter(v => v.date === clinicDate() && v.state !== "done").filter(v => {
    if (!v.appointmentId) return true;
    const a = db.appointments.find(a => a.id === v.appointmentId);
    return a && active(a) && a.doctorId === v.doctorId && clinicDate(a.startsAt) === v.date;
  }).sort((a,b) => Number(b.state === "started") - Number(a.state === "started") || a.arrived - b.arrived);
  const remaining = new Map();
  return waiting.map(v => {
    const delay = Math.max(0,Math.ceil(((db.meta["delay:"+v.doctorId] || 0)-Date.now())/60000));
    const wait = remaining.get(v.doctorId) ?? delay;
    const duration = db.doctors.find(d => d.id === v.doctorId)?.slotDurationMin || 15;
    remaining.set(v.doctorId,wait + (v.started ? Math.max(0,duration-Math.floor((Date.now()-v.started)/60000)) : duration));
    return {...v, wait:v.started ? 0 : wait};
  });
}
export function deskView(user) {
  const doctors = db.doctors.filter(d => visible(user,d.id));
  return {role:user.role,
    handoffs:user.role==="doctor"?[]:rows("handoff").filter(t=>t.state!=="resolved").map(t=>({...t,state:handoffState(t)})),
    recordings:user.role==="owner"?rows("consent").map(r=>({id:r.id,choice:r.decision,time:r.time,stored:!!r.sid,caller:db.calls.find(c=>consentId(c)===r.id)?.callerName || ""})):[],
    pilot:user.role==="owner"?results():null, doctors:doctors.map(d => ({id:d.id,name:d.name,next:nextAvailable(d)})),
    closures:rows("closure").filter(c => !c.doctorId || visible(user,c.doctorId)),
    appointments:db.appointments.filter(a => active(a) && clinicDate(a.startsAt) === clinicDate() && visible(user,a.doctorId)),
    upcoming:db.appointments.filter(a=>active(a) && Date.parse(a.startsAt)>Date.now() && visible(user,a.doctorId)).map(({id,patientName,startsAt})=>({id,patientName,startsAt})),
    visits:queue().filter(v => visible(user,v.doctorId)),
    payments:user.role === "doctor" ? [] : db.payments.filter(p => p.status !== "paid" && !["expired","waived"].includes(p.status)),
    staff:user.role === "owner" ? rows("staff").map(({id,role}) => ({id,role})) : [],
    history:user.role === "owner" ? rows("audit").reverse().slice(0,200) : []};
}
export async function deskAction(user,b) {
  const doctor = db.doctors.find(d => d.id === b.doctorId);
  const visit = queue().find(v => v.id === b.id && visible(user,v.doctorId));
  let subject = clean(b.id || b.doctorId);
  switch (b.action) {
    case "claim": case "resolve": return manageHandoff(user,b.id,b.action);
    case "language": {
      if (user.role==="doctor") return {status:403,error:"Reception access required."};
      const r=preference(b);return r.ok?r:invalid(r.message);
    }
    case "remove-recording": {
      if(user.role!=="owner") return {status:403,error:"Owner access required."};
      if(!db.meta["consent:"+b.id]) return invalid("Unknown call reference.");
      const r=await consent({call_id:b.id,decision:"remove"});return r.ok?r:{status:502,error:r.message};
    }
    case "book": case "move": case "cancel": {
      if (user.role==="doctor") return {status:403,error:"Reception access required."};
      if (b.action==="cancel") return updateAppointment(b.id,{status:"cancelled"});
      if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(b.when) || !Number.isFinite(Date.parse(b.when))) return invalid("Choose a clinic date and time.");
      const startsAt=clinicInstant(...b.when.split("T"));
      return b.action==="book" ? createAppointment({doctorId:b.doctorId,startsAt,patientName:clean(b.name),phone:clean(b.phone),bookedBy:"staff"},{strictHours:true}) : updateAppointment(b.id,{startsAt},{strictHours:true});
    }
    case "staff": {
      if (user.role !== "owner") return {status:403,error:"Owner access required."};
      if (!config.auth.adminPassword) return invalid("Set ADMIN_PASSWORD on the server before adding staff.");
      const id = clean(b.username).toLowerCase();
      if (!/^[a-z0-9._-]{2,50}$/.test(id) || id === "owner" || db.meta["staff:"+id]) return invalid("Choose a unique username.");
      if (!["owner","doctor","reception"].includes(b.role) || (b.role === "doctor" && !doctor)) return invalid("Choose a role and assigned doctor.");
      if (typeof b.password !== "string" || b.password.length < 12 || b.password.length > 256) return invalid("Use a password of 12 to 256 characters.");
      const salt = randomBytes(16).toString("hex");
      put("staff",{id,role:b.role,doctorId:doctor?.id,salt,hash:scryptSync(b.password,salt,32).toString("hex")});
      subject=id;
      break;
    }
    case "disable":
      if (user.role !== "owner" || user.id === b.id) return {status:403,error:"Choose another staff account."};
      delete db.meta["staff:"+b.id];
      break;
    case "closure": {
      if (user.role === "doctor") return {status:403,error:"Reception access required."};
      if (b.doctorId && !doctor) return invalid("Unknown doctor.");
      const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date) || !Number.isFinite(Date.parse(b.date)) || new Date(b.date).toISOString().slice(0,10)!==b.date || (b.from && !time.test(b.from)) || (b.to && !time.test(b.to))) return invalid("Choose a valid date and time.");
      const start=clinicInstant(b.date,b.from || "00:00"), end=b.to ? clinicInstant(b.date,b.to) : clinicInstant(addDays(b.date,1),"00:00");
      if (start >= end) return invalid("End time must follow start time.");
      if (db.appointments.some(a=>active(a) && (!doctor || a.doctorId===doctor.id) && Date.parse(a.startsAt)<Date.parse(end) && Date.parse(a.startsAt)+a.durationMin*60000>Date.parse(start))) return {status:409,error:"Move the overlapping bookings before blocking these hours."};
      const c=put("closure",{id:randomUUID(),doctorId:doctor?.id || "",start,end,reason:clean(b.reason)});
      subject=c.id; break;
    }
    case "reopen":
      if (user.role === "doctor") return {status:403,error:"Reception access required."};
      delete db.meta["closure:"+b.id]; break;
    case "arrive": {
      if (user.role === "doctor") return {status:403,error:"Reception access required."};
      const a=db.appointments.find(a=>a.id===b.appointmentId && active(a) && clinicDate(a.startsAt)===clinicDate());
      if (b.appointmentId && (!a || queue().some(v=>v.appointmentId===a.id))) return invalid("Booking is unavailable or already checked in.");
      if (!a && (!doctor || !clean(b.name) || !/^\+?[\d ()-]{7,22}$/.test(clean(b.phone)))) return invalid("Enter a patient name, phone and doctor.");
      const v=put("visit",{id:randomUUID(),date:clinicDate(),arrived:Date.now(),state:"waiting",appointmentId:a?.id,doctorId:a?.doctorId || doctor.id,name:a?.patientName || clean(b.name),phone:a?.phone || clean(b.phone)});
      v.estimate=queue().find(q=>q.id===v.id)?.wait ?? 0; subject=v.id; break;
    }
    case "start": case "finish":
      if (!visit || visit.state !== (b.action==="start" ? "waiting" : "started")) return invalid("Refresh the queue and try again.");
      if (b.action==="start" && queue().some(v=>v.doctorId===visit.doctorId && v.state==="started")) return invalid("Finish the current consultation first.");
      if (b.action==="finish" && visit.appointmentId) {
        const r=updateAppointment(visit.appointmentId,{status:"completed"}); if (!r.ok) return r;
      }
      put("visit",{...visit,started:visit.started || Date.now(),state:b.action==="start" ? "started":"done"}); break;
    case "delay": {
      if (!doctor || !visible(user,doctor.id) || !Number.isInteger(b.minutes) || b.minutes<0 || b.minutes>480) return invalid("Choose a doctor and 0–480 minutes.");
      db.meta["delay:"+doctor.id]=Date.now()+b.minutes*60000;
      audit("Queue delay updated",doctor.id); persistTable("meta");
      const results=await Promise.all(queue().filter(v=>v.doctorId===doctor.id && v.state==="waiting").map(v=>sendMessage(v.phone,(language(v.phone)==="Hindi"?doctor.name+" के लिए अनुमानित प्रतीक्षा: "+v.wait+" मिनट":doctor.name+" estimated wait: "+v.wait+" minutes")+" · "+db.clinic.name)));
      return {message:results.filter(r=>r.channel).length+" of "+results.length+" waiting patients notified."};
    }
    case "paid":
      if (user.role==="doctor") return {status:403,error:"Reception access required."};
      return markPaid(b.id);
    default:return invalid("Unknown action.");
  }
  audit(b.action,subject); persistTable("meta"); return {ok:true};
}

export function patientReply(phone, body) {
  const [raw, id, choice] = String(body).trim().split(/\s+/);
  const hi=language(phone)==="Hindi";
  const words={"पुष्टि":"CONFIRM","रद्द":"CANCEL","बदलें":"MOVE","स्वीकार":"ACCEPT","अस्वीकार":"DECLINE","हाँ":"YES"};
  const command=words[raw] || raw.toUpperCase();
  if (["ACCEPT","DECLINE","YES"].includes(command)) {
    const mine=db.automations.filter(t=>t.type==="waitlist_offer" && toE164(t.phone)===phone);
    const open=mine.filter(t=>["called","sent"].includes(t.outcome) && Date.parse(t.payload?.startsAt)>Date.now());
    const offer=id?mine.find(t=>t.id===id):open.length===1?open[0]:null;
    if(!offer) return hi?"इस नंबर के लिए उपलब्ध ऑफ़र नहीं मिला।":"No matching offer. Reply with the reference on your offer.";
    const result=actor.run("WhatsApp patient",()=>command==="DECLINE"?declineWaitlistOffer(offer.id):acceptWaitlistOffer(offer.id));
    if(!result.ok) return hi?"यह समय अब उपलब्ध नहीं है।":"That offer is no longer available.";
    if(command==="DECLINE") return hi?"आपने यह समय अस्वीकार किया।":"Offer declined.";
    return (hi?"आपका अपॉइंटमेंट पक्का है: ":"Appointment confirmed: ")+spokenWhen(result.appointment.startsAt);
  }
  const bookings=db.appointments.filter(a=>active(a) && Date.parse(a.startsAt)>Date.now() && toE164(a.phone)===phone);
  const a=bookings.find(a=>a.id===id) || (!id && bookings.length===1 ? bookings[0] : null);
  if (!a) return bookings.length ? bookings.map(a=>spokenWhen(a.startsAt)+(hi?" — पुष्टि, बदलें या रद्द लिखें ":" — reply CONFIRM, MOVE or CANCEL followed by ")+a.id).join("\n") : hi?"इस नंबर पर कोई आगामी अपॉइंटमेंट नहीं है।":"No upcoming bookings found for this number.";
  const action=command.toUpperCase();
  let patch;
  if (action==="CONFIRM") patch={status:"confirmed"};
  else if (action==="CANCEL" && (choice?.toUpperCase()==="YES" || choice==="हाँ")) patch={status:"cancelled"};
  else if (action==="CANCEL") return hi?"रद्द करने के लिए लिखें: रद्द "+a.id+" हाँ":"To cancel "+spokenWhen(a.startsAt)+", reply CANCEL "+a.id+" YES";
  else if (action==="MOVE") {
    const d=db.doctors.find(d=>d.id===a.doctorId);
    if (!choice) {
      const options=d && nextAvailable(d);
      return options ? options.slots.slice(0,4).map(t=>(hi?"बदलें ":"MOVE ")+a.id+" "+options.date+"T"+t).join("\n") : hi?"समय उपलब्ध नहीं है। रिसेप्शन को कॉल करें।":"No openings. Please call reception.";
    }
    if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(choice) || !Number.isFinite(Date.parse(choice))) return hi?"उपलब्ध समय के लिए लिखें: बदलें "+a.id:"Reply MOVE "+a.id+" for available times.";
    patch={startsAt:clinicInstant(...choice.split("T"))};
  } else return hi?"पुष्टि, रद्द या बदलें लिखें, फिर "+a.id:"Reply CONFIRM, CANCEL or MOVE followed by "+a.id;
  const result=actor.run("WhatsApp patient",()=>updateAppointment(a.id,patch,{strictHours:true}));
  if (result.ok && action==="CONFIRM") {
    actor.run("WhatsApp patient",()=>audit("Attendance confirmed",a.id)); persistTable("meta");
  }
  if(hi) return result.ok ? ({confirmed:"अपॉइंटमेंट पक्का है",cancelled:"अपॉइंटमेंट रद्द हो गया",rescheduled:"अपॉइंटमेंट का समय बदल गया"}[result.appointment.status] || "अपडेट हो गया")+" · "+spokenWhen(result.appointment.startsAt) : "अनुरोध पूरा नहीं हुआ। कृपया दूसरा समय चुनें।";
  return result.ok ? "Booking "+result.appointment.status+" — "+spokenWhen(result.appointment.startsAt) : result.error;
}
export async function metaReply(req,res,_match,{url}) {
  const secret = process.env.META_WA_APP_SECRET;
  const verify = process.env.META_WA_VERIFY_TOKEN;
  if (req.method === "GET") {
    const valid = verify && url.searchParams.get("hub.mode")==="subscribe" && url.searchParams.get("hub.verify_token")===verify;
    res.writeHead(valid ? 200 : 403,{"Content-Type":"text/plain"});
    return res.end(valid ? url.searchParams.get("hub.challenge") : "");
  }
  if (!secret || !config.messaging.meta.phoneNumberId) {res.writeHead(503);return res.end();}
  const chunks=[]; let size=0;
  for await (const chunk of req) {size+=chunk.length;if(size>1048576){res.writeHead(413);return res.end();}chunks.push(chunk);}
  const raw=Buffer.concat(chunks);
  const signature=Buffer.from("sha256="+createHmac("sha256",secret).update(raw).digest("hex"));
  const supplied=Buffer.from(req.headers["x-hub-signature-256"] || "");
  if (signature.length!==supplied.length || !timingSafeEqual(signature,supplied)) {res.writeHead(403);return res.end();}
  let event;
  try {event=JSON.parse(raw);} catch {res.writeHead(400);return res.end();}
  for (const entry of event.entry || []) for (const change of entry.changes || []) {
    const value=change.value;
    if (value?.metadata?.phone_number_id!==config.messaging.meta.phoneNumberId) continue;
    for (const m of value.messages || []) {
      if (!m.id || !/^\d+$/.test(m.from)) continue;
      const body=m.interactive?.button_reply?.id || m.button?.payload || m.text?.body || m.button?.text || m.interactive?.button_reply?.title;
      if (!body) continue;
      const key="meta-reply:"+m.id;
      if (db.meta[key]?.sent) continue;
      const reply=db.meta[key]?.reply || patientReply("+"+m.from,body);
      db.meta[key]={reply}; persistTable("meta");
      await sendMetaWhatsApp("+"+m.from,"reply",null,reply);
      db.meta[key].sent=true; persistTable("meta");
    }
  }
  res.writeHead(200);res.end();
}
export async function twilioReply(req,res) {
  const url=process.env.TWILIO_REPLY_URL, token=config.messaging.twilio.authToken;
  if (!url || !token) {res.writeHead(503); return res.end();}
  const chunks=[]; let size=0;
  for await (const chunk of req) {size+=chunk.length; if(size>65536){res.writeHead(413);return res.end();} chunks.push(chunk);}
  const params=new URLSearchParams(Buffer.concat(chunks).toString());
  const keys=[...params.keys()].sort();
  const sig=createHmac("sha1",token).update(url+keys.map(k=>k+params.get(k)).join("")).digest("base64");
  const supplied=Buffer.from(req.headers["x-twilio-signature"] || "");
  const sender=config.messaging.twilio.whatsappFrom?.replace(/^whatsapp:/,"");
  if (new Set(keys).size!==keys.length || supplied.length!==sig.length || !timingSafeEqual(supplied,Buffer.from(sig)) || !sender || params.get("To")!=="whatsapp:"+sender || !/^whatsapp:\+\d+$/.test(params.get("From")) || !params.get("MessageSid")) {res.writeHead(403);return res.end();}
  const key="reply:"+params.get("MessageSid");
  const message=db.meta[key] ?? patientReply(params.get("From").slice(9),params.get("ButtonPayload") || params.get("Body"));
  db.meta[key]=message; persistTable("meta");
  res.writeHead(200,{"Content-Type":"application/xml"});
  res.end("<Response><Message>"+message.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")+"</Message></Response>");
}
