import { useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { http, setToken } from "@/lib/http";
import { fullDateTime, timeLabel } from "@/lib/datetime";

interface DeskData {
  role:string;
  handoffs:{id:string;request:string;attempted:string;phone:string;assigned:string;language:string;state:string}[];
  recordings:{id:string;caller:string;choice:string;stored:boolean;time:string}[];
  pilot:{start:string;end:string;demo:boolean;metrics:{label:string;n:number;d:number}[]}|null;
  doctors:{id:string;name:string;next:{date:string;slots:string[]}|null}[];
  closures:{id:string;doctorId:string;start:string;end:string;reason:string}[];
  visits:{id:string;name:string;doctorId:string;appointmentId?:string;state:string;wait:number}[];
  appointments:{id:string;patientName:string;doctorId:string;startsAt:string}[];
  upcoming:{id:string;patientName:string;startsAt:string}[];
  payments:{id:string;amount:number;patientName?:string}[];
  staff:{id:string;role:string}[];
  history:{id:string;time:string;actor:string;action:string;subject:string}[];
}
const control="rounded border border-line bg-surface px-2 py-1.5 text-sm";
function Field({name,label,type="text",required=false}:{name:string;label:string;type?:string;required?:boolean}) {
  return <label className="grid gap-1 text-sm">{label}<input className={control} name={name} type={type} required={required}/></label>;
}
export function Desk() {
  const client=useQueryClient();
  const q=useQuery({queryKey:["front-desk"],queryFn:()=>http<DeskData>("/api/desk"),refetchInterval:5000});
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  const data=q.data;
  if (!data) return <p role="status">{q.isError ? "Could not load front desk." : "Loading front desk…"}</p>;
  async function submit(action:string,fields:Record<string,unknown>) {
    if (busy) return;
    setBusy(true);
    try {
      const result=await http<{error?:string;message?:string}>("/api/desk",{method:"POST",body:JSON.stringify({...fields,action})});
      setMessage(result.error || result.message || "Saved.");
      await client.invalidateQueries();
    } catch(e) {setMessage(e instanceof Error ? e.message : "Request failed.");}
    finally {setBusy(false);}
  }
  function form(action:string,button:string,children:ReactNode) {
    function handle(e:FormEvent<HTMLFormElement>) {
      e.preventDefault();
      const fields:Record<string,unknown>={};
      new FormData(e.currentTarget).forEach((v,k)=>{fields[k]=k==="minutes" ? Number(v) : v;});
      void submit(action,fields);
    }
    return <form onSubmit={handle} className="my-3 flex flex-wrap items-end gap-3">{children}<button className={control} disabled={busy}>{button}</button></form>;
  }
  const doctor=(optional=false)=><label className="grid gap-1 text-sm">Doctor<select className={control} name="doctorId">{optional && <option value="">Entire clinic</option>}{data.doctors.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>;
  const button=(action:string,id:string,title:string)=><button disabled={busy} className={control} onClick={()=>void submit(action,{id})}>{title}</button>;
  const desk=data.role!=="doctor";
  const booking=<label>Booking <select required name="id" className={control}><option value="">Choose a booking</option>{data.upcoming.map(a=><option key={a.id} value={a.id}>{a.patientName} · {fullDateTime(a.startsAt)}</option>)}</select></label>;
  return <section className="space-y-5 py-4">
    <header className="flex justify-between"><h2 className="text-xl font-semibold">Clinic front desk</h2>{data.role!=="owner" && <button onClick={()=>{setToken("");location.reload();}}>Sign out</button>}</header>
    {desk && <section><h3 className="font-semibold">Reception handoffs</h3>
      {data.handoffs.length===0 && <p>No open handoffs.</p>}
      {data.handoffs.map(t=><article key={t.id} className="my-2 rounded border border-line p-3"><strong>{t.id} · {t.state}</strong><p>{t.phone} · {t.language} · Assigned to {t.assigned}</p><p>Request: {t.request}</p><p>Already tried: {t.attempted}</p>{["waiting","callback"].includes(t.state)?button("claim",t.id,t.state==="waiting"?"Accept handoff":"Claim callback"):button("resolve",t.id,"Mark resolved")}</article>)}
      {form("language","Save language",<><Field name="phone" type="tel" label="Patient phone" required/><label>Preferred language <select className={control} name="language"><option>Hindi</option><option>English</option><option>Hinglish</option></select></label></>)}</section>}
    {data.pilot && <section><h3 className="font-semibold">Pilot results</h3><p>{data.pilot.start} – {data.pilot.end} · {data.pilot.demo?"Includes sample data":"Clinic records"}</p>{data.pilot.metrics.map(m=><p key={m.label}>{m.label}: <strong>{m.n} of {m.d}</strong> {m.d?"("+Math.round(100*m.n/m.d)+"%)":"· No eligible records"}</p>)}</section>}
    {data.role==="owner" && <section><h3 className="font-semibold">Recording consent</h3>{!data.recordings.length && <p>No recorded decisions yet.</p>}{data.recordings.map(r=><div key={r.id}>{r.caller || r.id} · {fullDateTime(r.time)} · {r.choice} · {r.stored?"Provider recording":"No managed audio"} {r.stored && button("remove-recording",r.id,"Remove audio")}</div>)}</section>}
    <p role="status" aria-live="polite">{message}</p>
    {data.role==="reception" && <section><h3>Appointments</h3>
      {form("book","Book appointment",<>{doctor()}<Field name="name" label="Patient name" required/><Field name="phone" label="Phone" required/><Field name="when" label="Clinic date and time" type="datetime-local" required/></>)}
      {form("move","Reschedule",<>{booking}<Field name="when" label="New clinic time" type="datetime-local" required/></>)}
      {form("cancel","Cancel selected booking",booking)}</section>}
    <section><h3 className="font-semibold">Today's queue</h3>
    {desk && <>{form("arrive","Check in",<label>Scheduled patient <select required className={control} name="appointmentId"><option value="">Select booking</option>{data.appointments.filter(a=>!data.visits.some(v=>v.appointmentId===a.id)).map(a=><option key={a.id} value={a.id}>{a.patientName} · {timeLabel(a.startsAt)}</option>)}</select></label>)}
    {form("arrive","Add walk-in",<>{doctor()}<Field name="name" label="Patient name" required/><Field name="phone" label="Phone" type="tel" required/></>)}</>}
    {!data.visits.length && <p>No patients waiting.</p>}
    {data.visits.map(v=><div key={v.id} className="flex flex-wrap items-center gap-2 border-b py-2"><strong>{v.name}</strong>{data.doctors.find(d=>d.id===v.doctorId)?.name} · {v.state==="started" ? "In consultation" : v.wait+" min wait"} {v.state==="started" ? button("finish",v.id,"Finish") : button("start",v.id,"Start consultation")}</div>)}
    {form("delay","Update wait and notify patients",<>{doctor()}<Field name="minutes" label="Additional wait (minutes)" type="number" required/></>)}</section>
    <section><h3 className="font-semibold">Doctor leave and clinic holidays</h3>
    {desk && form("closure","Block hours",<>{doctor(true)}<Field name="date" label="Date" type="date" required/><Field name="from" label="From (optional)" type="time"/><Field name="to" label="Until (optional)" type="time"/><Field name="reason" label="Reason"/></>)}
    {data.closures.map(c=><p key={c.id}>{data.doctors.find(d=>d.id===c.doctorId)?.name || "Entire clinic"} · {fullDateTime(c.start)} – {fullDateTime(c.end)} · {c.reason} {desk && button("reopen",c.id,"Reopen")}</p>)}
    {data.doctors.map(d=><p key={d.id}>{d.name} · Next opening {d.next ? d.next.date+" "+d.next.slots[0] : "unavailable"}</p>)}</section>
    {desk && data.payments.length>0 && <section><h3>Outstanding payments</h3>{data.payments.map(p=><p key={p.id}>{p.patientName} · {p.id} · ₹{p.amount} {button("paid",p.id,"Confirm payment")}</p>)}</section>}
    {data.role==="owner" && <><section><h3 className="font-semibold">Staff accounts</h3>{form("staff","Create account",<><Field name="username" label="Username" required/><Field name="password" label="Initial password" type="password" required/><label>Role <select className={control} name="role"><option>reception</option><option>doctor</option><option>owner</option></select></label>{doctor()}</>)}
    {data.staff.map(s=><p key={s.id}>{s.id} · {s.role} {button("disable",s.id,"Disable")}</p>)}</section>
    <section><h3 className="font-semibold">Recent change history</h3>{data.history.map(h=><p key={h.id}>{fullDateTime(h.time)} · {h.actor} · {h.action} · {h.subject}</p>)}</section></>}
  </section>;
}
