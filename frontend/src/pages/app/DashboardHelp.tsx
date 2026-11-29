import { useState } from "react";
import { Input } from "@/components/ui/input";

const sections = [
  {
    title: "Getting started",
    items: [
      [
        "What should I have ready before registering?",
        "Have your clinic's public name, reception phone, address, first doctor's name and speciality ready. Pick working days, opening and closing times, and the length of a normal visit. These details give your first doctor a bookable schedule. The setup form currently uses India Standard Time.",
      ],
      [
        "Why is my appointment book empty?",
        "A newly registered clinic starts with the doctor and hours you entered. Open Appointments and add your first visit. The sample schedule on the public home page is a preview. Patients, bookings and provider connections belong to their own clinics.",
      ],
      [
        "How do I get back to my clinic on another device?",
        "Open Sign in and use the clinic username and password you chose during registration. If you registered using Google, choose the same Google account on a deployment where Google sign-in is enabled. Using a different sign-in method can open a separate clinic.",
      ],
    ],
  },
  {
    title: "Doctors and appointments",
    items: [
      [
        "Where do I change a doctor's hours or appointment length?",
        "Open Settings → Doctors, choose the doctor, update their availability or visit length, and save. Check the next open day in Appointments. Review existing visits separately when changing hours so you can contact anyone affected.",
      ],
      [
        "How do I move or cancel a visit?",
        "Open Appointments, find the patient on the original date, and open the booking. Choose an available time to move the visit or cancel it. Reopen the calendar and check the doctor and time before telling the patient. With Google Calendar connected, the same change is sent to the linked event.",
      ],
      [
        "What happens if two people want the same slot?",
        "The booking system checks the doctor's existing appointments before it saves a visit. If another booking already occupies the time, choose a different available slot. Check the doctor as well as the date and time when reviewing the result.",
      ],
      [
        "How do I handle an unexpected closure?",
        "Use the clinic front desk to review the doctor's schedule and the bookings in the affected period. Move the affected patients to available times, then set the closure. Check availability again before telling callers they can book.",
      ],
    ],
  },
  {
    title: "Calls and patient questions",
    items: [
      [
        "Where do I add answers the phone receptionist should give?",
        "Open Settings → FAQs. Add the question in the words a patient would use, then enter a short answer your staff have checked. Directions, opening hours and how to prepare for a visit are good first entries. Test the wording in Agent before relying on it on a real call.",
      ],
      [
        "How can I tell whether my phone line is live?",
        "Open Settings → Integrations and look at the phone agent and linked number. A clinic account alone does not activate a phone line. Once the provider is connected, place a test call, complete a booking and check both Calls and Appointments.",
      ],
      [
        "Where do I check what happened on a call?",
        "Open Calls and select the matching time and caller. Review the outcome and transcript if one arrived. A completed call record can arrive after the booking. Check Appointments for the actual visit before ringing the patient back.",
      ],
    ],
  },
  {
    title: "Calendar, messages and plans",
    items: [
      [
        "Can I sync bookings to Google Calendar?",
        "In a clinic with a Google service account configured, open Settings → Integrations → Google Calendar. Enable the Calendar API in that account's Cloud project, share a dedicated calendar with the service-account email shown, and grant permission to change events. Paste its Calendar ID and connect. Make booking changes in ClinicVaani; the integration sends upcoming bookings, moves and cancellations to Google.",
      ],
      [
        "Why hasn't a booking appeared in my Sheet or Calendar?",
        "First check that the appointment exists in ClinicVaani under the correct doctor and day. In Settings → Integrations, check the storage status, calendar ID, last sync and any error. Confirm you opened the connected Sheet or calendar and allow a refresh cycle. Creating the visit again can leave staff with two records to reconcile.",
      ],
      [
        "Why did the patient receive no confirmation message?",
        "Open the booking to confirm the phone number and country code. Then check the messaging provider in Settings → Integrations. A saved appointment and a delivered WhatsApp or SMS are separate outcomes. Verify the booking before arranging another confirmation.",
      ],
      [
        "Where can I compare India and US plans?",
        "Open Settings → Plan and usage. Each plan lists its monthly price in rupees for India and dollars for the United States. Compare the doctor and call-minute allowances. Group pricing starts at the displayed amount and depends on usage. Creating a clinic account does not start a paid subscription.",
      ],
    ],
  },
];

export default function DashboardHelp() {
  const [term, setTerm] = useState("");
  const search = term.trim().toLowerCase();
  const groups = sections
    .map((s) => ({
      ...s,
      items: s.items.filter(([q, a]) =>
        (s.title + " " + q + " " + a).toLowerCase().includes(search),
      ),
    }))
    .filter((s) => s.items.length);
  return (
    <div className="mx-auto max-w-4xl pb-16">
      <h1 className="font-display text-4xl">Dashboard FAQ</h1>
      <p className="mt-2 text-ink3">
        Find help with bookings, phone calls and clinic setup.
      </p>
      <Input
        className="my-6"
        aria-label="Search dashboard questions"
        placeholder="Search questions, e.g. calendar"
        value={term}
        onChange={(e) => setTerm(e.target.value)}
      />
      {groups.map((s) => (
        <section key={s.title} className="mb-7">
          <h2 className="mb-3 text-lg font-semibold">{s.title}</h2>
          <div className="divide-y divide-line rounded-xl border border-line bg-surface px-5">
            {s.items.map(([q, a]) => (
              <details key={q} className="py-4">
                <summary className="cursor-pointer font-medium">{q}</summary>
                <p className="mt-3 max-w-3xl text-sm leading-6 text-ink2">
                  {a}
                </p>
              </details>
            ))}
          </div>
        </section>
      ))}
      {!groups.length && (
        <p role="status">
          No matching questions. Try “booking”, “doctor” or “phone”.
        </p>
      )}
    </div>
  );
}
