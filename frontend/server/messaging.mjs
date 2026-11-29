// ---------------------------------------------------------------------------
// Patient messages: WhatsApp first, SMS as the fallback.
//
// Providers, tried in order, each only when its env vars are set:
//   1. Meta WhatsApp Cloud API  (META_WA_TOKEN, META_WA_PHONE_NUMBER_ID,
//      META_WA_TEMPLATE for business-initiated messages)
//   2. Twilio WhatsApp          (TWILIO_* + TWILIO_WHATSAPP_FROM, the sandbox works)
//   3. Twilio SMS               (TWILIO_* + TWILIO_SMS_FROM)
//
// A messaging failure never fails a booking. The caller gets back which
// channel worked (or null) and records that truthfully on the appointment.
// ---------------------------------------------------------------------------

import { config, integrations } from "./config.mjs";
import { phoneRef, redact } from "./redact.mjs";
import { language } from "./patient-services.mjs";
import { db } from "./state.mjs";
import { spokenWhen, time12 } from "./time.mjs";

/** "+91 98110 22334" / "09811022334" / "9811022334" -> "+919811022334" */
export function toE164(phone) {
  const digits = String(phone ?? "").replace(/[^\d+]/g, "");
  if (!digits) return "";
  if (digits.startsWith("+")) return digits;
  const bare = digits.replace(/^0+/, "");
  if (bare.length === 10) return `+91${bare}`;
  if (bare.length === 12 && bare.startsWith("91")) return `+${bare}`;
  return `+${bare}`;
}

function offsetMinutes() {
  const m=/^([+-])(\d\d):?(\d\d)$/.exec(config.utcOffset);
  return m?(m[1]==="-"?-1:1)*(Number(m[2])*60+Number(m[3])):330;
}
const doctorName = (id) => db.doctors.find((d) => d.id === id)?.name ?? "the doctor";

export function messageFor(kind, apt, extra = {}) {
  const clinic = db.clinic ?? {};
  const first = String(apt.patientName ?? "").split(" ")[0] || "ji";
  const when = apt.startsAt ? spokenWhen(apt.startsAt) : "";
  const doctor = extra.doctor || doctorName(apt.doctorId);
  const sign = `- ${clinic.name ?? ""}`;
  const call = `Clinic: ${clinic.phone ?? ""}`;
  const lang=language(apt.phone), hi=lang==="Hindi";
  const at=apt.startsAt ? new Intl.DateTimeFormat(hi?"hi-IN":"en-IN",{dateStyle:"medium",timeStyle:"short",timeZone:"UTC"}).format(new Date(Date.parse(apt.startsAt)+offsetMinutes()*60000)) : "";
  const localized={
    reminder:hi?"आपके अपॉइंटमेंट की याद दिला रहे हैं":"Appointment reminder",
    confirmed:hi?"आपका अपॉइंटमेंट पक्का है":"Your appointment is confirmed",
    rescheduled:hi?"आपके अपॉइंटमेंट का समय बदल गया है":"Your appointment has been rescheduled",
    cancelled:hi?"आपका अपॉइंटमेंट रद्द हो गया है":"Your appointment has been cancelled",
    intake:hi?"अपनी तकलीफ़, उसकी अवधि, एलर्जी और दवाओं के नाम लिखकर भेजें।":"Reply with your symptoms, their duration, allergies and current medicines.",
    feedback:hi?"अपने अनुभव को 1 से 5 तक अंक दें।":"Rate your visit from 1 to 5.",
    recovery:hi?"आपकी कॉल छूट गई। समय लेने के लिए रिसेप्शन को कॉल करें: "+clinic.phone:"We missed your call. To book, call "+clinic.phone,
    delay:hi?"डॉक्टर लगभग "+extra.minutes+" मिनट देर से हैं।":"The doctor is running about "+extra.minutes+" minutes late.",
    payment:(hi?"अग्रिम भुगतान":"Advance payment")+" ₹"+(extra.amount||"")+" "+(extra.link||""),
    waitlist:hi?"प्रतीक्षा सूची में आपके लिए एक समय उपलब्ध है":"A waitlist appointment is available"
  };
  if(lang!=="Hinglish" && localized[kind]) {
    const instructions=kind==="reminder" ? (hi?"पुष्टि, बदलें या रद्द लिखें":"Reply CONFIRM, MOVE or CANCEL")+" "+apt.id : "";
    const offer=kind==="waitlist" ? (hi?"स्वीकार या अस्वीकार लिखें":"Reply ACCEPT or DECLINE")+" "+(extra.offerId||"") : "";
    return [localized[kind],doctor,at||extra.slot,instructions,offer,clinic.name].filter(Boolean).join(" · ");
  }
  switch (kind) {
    case "cancelled":
      return `Namaste ${first}, aapka ${doctor} ke saath ${when} ka appointment cancel ho gaya hai. Naya appointment ke liye ${clinic.phone ?? "clinic"} par call karein. ${sign}`;
    case "reminder":
      return `Namaste ${first}! Reminder: ${when} with ${doctor}. ${clinic.address ?? ""}. ${(process.env.TWILIO_REPLY_URL || process.env.META_WA_APP_SECRET) ? "Reply CONFIRM, MOVE or CANCEL followed by " + apt.id : call}. ${sign}`;
    case "rescheduled":
      return `Namaste ${first}! Aapka appointment ab ${when} par ${doctor} ke saath hai. Address: ${clinic.address ?? ""}. ${sign}`;
    case "recovery": {
      const slots = (extra.slots ?? []).map(time12).join(", ");
      return `Namaste ${first || "ji"}! Aapka call hum tak nahi pahunch paya, sorry. ${slots ? `Abhi khali samay: ${slots}. ` : ""}Slot chahiye toh is message ka jawab dein ya ${clinic.phone ?? "clinic"} par call karein. ${sign}`;
    }
    case "waitlist":
      return `Namaste ${first}! ${extra.slot ?? when} par ${doctor} ke saath ek slot khali hua hai. Aap waitlist par the. ACCEPT ${extra.offerId || ""} ya DECLINE ${extra.offerId || ""} reply karein, warna agle patient ko de denge. ${sign}`;
    case "payment":
      return `Namaste ${first}! Aapka ${when} ka slot ${doctor} ke saath hold hai. ₹${extra.amount ?? ""} advance is link se dein aur slot pakka karein: ${extra.link ?? ""} ${sign}`;
    case "delay":
      return `Namaste ${first}, ${doctor} aaj ${extra.minutes ?? 30} minute late chal rahe hain. Aapka appointment ${when} ki jagah ${extra.newStartsAt ? spokenWhen(extra.newStartsAt) : "thodi der baad"} par hoga. Aap waqt par pahunch sakte hain, hum aapko baithne par bulayenge. ${sign}`;
    case "feedback":
      return `Namaste ${first}, aapki visit kaisi rahi? 1 se 5 mein batayein (5 = bahut accha). Aapka jawab clinic ko behtar banane mein madad karega. ${sign}`;
    case "intake":
      return `Namaste ${first}! Kal ${when} par ${doctor} ke saath appointment hai. 2 minute mein bata dein: takleef kya hai, kitne din se, koi allergy, aur abhi kaunsi dawai le rahe hain. Isi message ka jawab dein. ${sign}`;
    default:
      return `Namaste ${first}! Aapka appointment ${when} par ${doctor} ke saath confirm ho gaya hai. Address: ${clinic.address ?? ""}. Reschedule ke liye ${clinic.phone ?? "clinic"} par call karein. ${sign}`;
  }
}

/** Only these kinds have a Meta template shape; the rest go out as text. */
const TEMPLATE_KINDS = new Set(["confirmed", "reminder", "rescheduled"]);

export async function sendMetaWhatsApp(to, kind, apt, text) {
  const { token, phoneNumberId, template, templateLang } = config.messaging.meta;
  const waitTemplate=kind==="waitlist" && process.env.META_WA_WAITLIST_TEMPLATE;
  const useTemplate = waitTemplate || template && TEMPLATE_KINDS.has(kind) && apt?.startsAt;
  const body = useTemplate
    ? {
        messaging_product: "whatsapp",
        to: to.replace("+", ""),
        type: "template",
        template: {
          name: waitTemplate || template,
          language: { code: language(to)==="Hindi"?"hi":language(to)==="English"?(process.env.META_WA_EN_LANG || "en_US"):templateLang },
          components: waitTemplate ? [{type:"body",parameters:[{type:"text",text}]},...["ACCEPT","DECLINE"].map((cmd,i)=>({type:"button",sub_type:"quick_reply",index:String(i),parameters:[{type:"payload",payload:cmd+" "+apt.offerId}]}))] : [
            {
              type: "body",
              parameters: [
                String(apt.patientName ?? "").split(" ")[0] || "ji",
                spokenWhen(apt.startsAt),
                doctorName(apt.doctorId),
                db.clinic?.address ?? "",
              ].map((t) => ({ type: "text", text: t })),
            },
          ],
        },
      }
    : kind==="waitlist" && apt?.offerId ? {messaging_product:"whatsapp",to,type:"interactive",interactive:{type:"button",body:{text},action:{buttons:["ACCEPT","DECLINE"].map((cmd,i)=>({type:"reply",reply:{id:cmd+" "+apt.offerId,title:language(to)==="Hindi"?["स्वीकार","अस्वीकार"][i]:["Accept","Decline"][i]}}))}}}
    : { messaging_product: "whatsapp", to: to.replace("+", ""), type: "text", text: { body: text } };

  const res = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error?.message ?? `Meta WhatsApp HTTP ${res.status}`);
  return json.messages?.[0]?.id ?? "sent";
}

async function sendTwilio(from, to, text, content) {
  const { accountSid, authToken } = config.messaging.twilio;
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ From: from, To: to, ...(content || {Body:text}) }),
    signal: AbortSignal.timeout(8000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message ?? `Twilio HTTP ${res.status}`);
  return json.sid ?? "sent";
}

export function messagingStatus() {
  const channels = [];
  if (integrations.meta()) channels.push("Meta WhatsApp");
  if (integrations.twilio() && config.messaging.twilio.whatsappFrom) channels.push("Twilio WhatsApp");
  if (integrations.twilio() && config.messaging.twilio.smsFrom) channels.push("Twilio SMS");
  return { configured: channels.length > 0, channels, lastError: lastMessagingError };
}

let lastMessagingError = null;

/**
 * Sends a patient message. Resolves to { channel: "whatsapp" | "sms" | null, error? }.
 * Never throws.
 */
export async function notifyPatient(kind, apt, extra = {}) {
  const to = toE164(apt.phone);
  if (!to) return { channel: null, error: "No phone number" };
  const text = messageFor(kind, apt, extra);
  return deliver(to, text, { kind, apt: {...apt,offerId:extra.offerId} });
}

/** A message to anyone, not tied to an appointment (the doctor's brief, say). */
export async function sendMessage(phone, text, { kind = "custom" } = {}) {
  const to = toE164(phone);
  if (!to) return { channel: null, error: "No phone number" };
  if (!String(text ?? "").trim()) return { channel: null, error: "Nothing to send" };
  return deliver(to, text, { kind, apt: null });
}

async function deliver(to, text, { kind, apt }) {
  const errors = [];
  const tw = config.messaging.twilio;

  if (integrations.meta()) {
    try {
      await sendMetaWhatsApp(to, kind, apt, text);
      return { channel: "whatsapp" };
    } catch (err) {
      errors.push(`Meta: ${err.message}`);
    }
  }
  if (integrations.twilio() && tw.whatsappFrom) {
    try {
      const from = tw.whatsappFrom.startsWith("whatsapp:") ? tw.whatsappFrom : `whatsapp:${tw.whatsappFrom}`;
      const sid=kind==="waitlist" && process.env["TWILIO_WAITLIST_"+language(to).toUpperCase()+"_SID"];
      await sendTwilio(from, `whatsapp:${to}`, text, sid?{ContentSid:sid,ContentVariables:JSON.stringify({"1":text,"2":"ACCEPT "+apt.offerId,"3":"DECLINE "+apt.offerId})}:undefined);
      return { channel: "whatsapp" };
    } catch (err) {
      errors.push(`Twilio WhatsApp: ${err.message}`);
    }
  }
  if (kind!=="waitlist" && integrations.twilio() && tw.smsFrom) {
    try {
      await sendTwilio(tw.smsFrom, to, text);
      return { channel: "sms" };
    } catch (err) {
      errors.push(`Twilio SMS: ${err.message}`);
    }
  }

  if (!errors.length) return { channel: null, error: "No messaging provider configured" };
  lastMessagingError = errors.join("; ");
  // Never the number: an appointment id where we have one, a reference otherwise.
  console.warn(`[messaging] ${kind} for ${apt?.id ?? phoneRef(to)} not delivered: ${redact(lastMessagingError)}`);
  return { channel: null, error: lastMessagingError };
}
