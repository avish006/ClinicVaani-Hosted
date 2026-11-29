import {
  ClipboardList,
  CreditCard,
  MessageSquare,
  PhoneCall,
  PhoneMissed,
  Star,
  Timer,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import type { BadgeVariant } from "@/lib/outcome";
import type { CareTaskStatus, CareTaskType, PaymentStatus, Urgency, WaitlistStatus } from "@/types";

/** How a triage result is shown. Colours mean the same thing everywhere. */
export const URGENCY_META: Record<Urgency, { label: string; variant: BadgeVariant; blurb: string }> = {
  urgent: {
    label: "Urgent",
    variant: "signal",
    blurb: "Warning sign mentioned. 108, then a human — never a routine slot.",
  },
  soon: {
    label: "See soon",
    variant: "amber",
    blurb: "Needs the earliest slot today or tomorrow.",
  },
  routine: {
    label: "Routine",
    variant: "default",
    blurb: "Book the next free slot with the doctor it was sorted to.",
  },
};

export const TASK_META: Record<
  CareTaskType,
  { label: string; icon: LucideIcon; voice: boolean; blurb: string }
> = {
  reminder_call: {
    label: "Reminder call",
    icon: PhoneCall,
    voice: true,
    blurb: "The day before: confirm, reschedule or cancel.",
  },
  missed_recovery: {
    label: "Missed-call recovery",
    icon: PhoneMissed,
    voice: true,
    blurb: "Calls back, or messages a slot, when we could not pick up.",
  },
  doctor_brief: {
    label: "Doctor brief",
    icon: MessageSquare,
    voice: false,
    blurb: "Two lines to the doctor before the visit.",
  },
  feedback_call: {
    label: "Feedback call",
    icon: Star,
    voice: true,
    blurb: "Asks how it went and turns the answer into a score.",
  },
  waitlist_offer: {
    label: "Waitlist offer",
    icon: UserPlus,
    voice: true,
    blurb: "A cancelled slot, offered to the next patient waiting.",
  },
  delay_broadcast: {
    label: "Delay broadcast",
    icon: Timer,
    voice: false,
    blurb: "Tells every affected patient the doctor is late.",
  },
  payment_link: {
    label: "Advance payment link",
    icon: CreditCard,
    voice: false,
    blurb: "The UPI link that holds the slot.",
  },
  intake_call: {
    label: "Pre-visit intake",
    icon: ClipboardList,
    voice: true,
    blurb: "Symptoms, allergies and medicines before the visit.",
  },
};

export const TASK_STATUS_META: Record<CareTaskStatus, { label: string; variant: BadgeVariant }> = {
  queued: { label: "Queued", variant: "outline" },
  running: { label: "Running", variant: "violet" },
  done: { label: "Done", variant: "teal" },
  failed: { label: "Needs attention", variant: "signal" },
  cancelled: { label: "Cancelled", variant: "default" },
};

export type PaymentChip = PaymentStatus | "pending" | "expired";

export const PAYMENT_META: Record<PaymentChip, { label: string; variant: BadgeVariant }> = {
  unpaid: { label: "Unpaid", variant: "outline" },
  pending: { label: "Pending", variant: "outline" },
  claimed: { label: "Claimed", variant: "amber" },
  paid: { label: "Paid", variant: "teal" },
  waived: { label: "Waived", variant: "default" },
  expired: { label: "Expired", variant: "default" },
};

export const WAITLIST_META: Record<WaitlistStatus, { label: string; variant: BadgeVariant }> = {
  waiting: { label: "Waiting", variant: "outline" },
  offered: { label: "Offered", variant: "amber" },
  filled: { label: "Filled", variant: "teal" },
  declined: { label: "Declined", variant: "default" },
  expired: { label: "Expired", variant: "default" },
};

export const SCORE_TONE = (score: number) =>
  score >= 4 ? "text-teal" : score === 3 ? "text-amber" : "text-signal";

export const CHANNEL_LABEL: Record<string, string> = {
  voice: "Voice",
  whatsapp: "WhatsApp",
  sms: "SMS",
};
