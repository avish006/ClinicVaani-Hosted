import { useEffect } from "react";
import { Link } from "react-router-dom";
import { Logo } from "@/components/Logo";

export const policies = {
  "privacy-policy": {
    title: "Privacy policy",
    intro: "What happens to the details you share when you set up a clinic, call reception, or book an appointment.",
    sections: [
      ["When a clinic signs up", "We use the clinic name, address, reception number, doctor details and working hours to set up the booking desk. Signing in with Google gives the service an account identifier so it can reopen the same workspace. Your browser stores a session token to keep you signed in."],
      ["When a patient calls", "The clinic can use a caller’s name, phone number, chosen doctor, appointment time and call outcome to manage a booking. Depending on the clinic’s call setup, a transcript or recording may also be available to staff. Ask reception about recording before sharing sensitive details."],
      ["Where booking details go", "A connected voice provider processes the call. If the clinic enables WhatsApp, its messaging provider processes the recipient number and message. A clinic that connects Google Sheets or Calendar can export appointment details there. People with access to those destinations may see those details."],
      ["How long information stays", "The server’s default transcript cleanup period is 90 days. The operator can change that setting. Appointment records, provider recordings, messages and exported Google records have separate retention settings. Clearing a transcript does not erase those copies."],
      ["Questions about your record", "Contact the clinic that took your booking using its usual reception number. Give the booking date and explain what you want to review, correct or remove. The clinic can identify the record, check your identity and follow up with the people who manage connected services."],
    ],
  },
  "terms-of-use": {
    title: "Terms of use",
    intro: "These terms cover how clinics, staff and callers use the ClinicVaani reception service.",
    sections: [
      ["Using the reception desk", "Use ClinicVaani for clinic administration, such as answering questions about opening hours, arranging visits and following up on bookings. For diagnosis, treatment or medication questions, speak to a qualified clinician. In an emergency, contact local emergency services directly."],
      ["Clinic responsibilities", "Only register a clinic you are authorized to manage. Keep its doctors, hours, contact numbers and booking instructions current. Before enabling calls, recordings or reminders, explain the service to callers and obtain the permissions your clinic needs."],
      ["Using an account", "Use your own authorized sign-in, protect your credentials and sign out on shared devices. Access only the records you need for clinic work. Never use the service to impersonate another clinic, send unsolicited messages or look up someone else’s appointment without permission."],
      ["Confirming an appointment", "Check the patient name, doctor, date and time when an appointment is read back. Call forwarding, messaging and calendar updates depend on the clinic’s connections. If a confirmation is missing or the details differ, contact reception before travelling or booking again."],
      ["Trying the demo", "Use fictional patient details in a demonstration. A demo booking is for testing the workflow. Arrange real care through the clinic’s published booking channel."],
    ],
  },
  "data-and-security": {
    title: "Data and security",
    intro: "How ClinicVaani protects clinic workspaces and what to check when you connect other tools.",
    sections: [
      ["Signing in and separating clinics", "The server checks a signed session token to identify the clinic for a workspace request. Password-based clinic accounts use salted password hashes. Google sign-in tokens are verified by the backend before it issues a clinic session."],
      ["How workspace records are stored", "The server encrypts saved clinic workspace snapshots with AES-256-GCM and a key derived for that workspace. This protection applies to those snapshots. A Google Sheet, calendar event or recording held by a provider has its own access controls."],
      ["Choosing who sees exports", "Use a clinic-controlled Sheet and Calendar. Check who can view or edit each destination before connecting it, including people who receive access through a shared link. Review those permissions again when a staff member leaves."],
      ["Using a shared reception computer", "Sign out when your shift ends and lock the device when you step away. Avoid downloading patient lists onto a shared computer. If someone else may have used an account, tell the clinic owner and review the account and connected Google sharing settings."],
      ["Reporting a concern", "If a confirmation reaches the wrong number or someone can see a record they should not see, contact the clinic owner or reception. Describe what happened and when. Leave patient names, recordings and screenshots out of public bug reports."],
    ],
  },
};

export type PolicySlug = keyof typeof policies;

export default function PolicyPage({ slug }: { slug: PolicySlug }) {
  const page = policies[slug];
  useEffect(() => {
    const previous = document.title;
    document.title = page.title + " | ClinicVaani";
    window.scrollTo({ top: 0, behavior: "instant" });
    return () => { document.title = previous; };
  }, [page.title]);
  return <div className="min-h-dvh bg-bg text-ink">
    <header className="border-b border-line"><div className="container flex h-16 items-center justify-between">
      <Link to="/" aria-label="ClinicVaani home"><Logo /></Link><Link to="/" className="text-sm underline">Back to home</Link>
    </div></header>
    <main className="mx-auto max-w-3xl px-6 py-12 sm:py-20">
      <h1 className="font-display text-5xl sm:text-6xl">{page.title}</h1>
      <p className="mt-4 text-lg leading-relaxed text-ink2">{page.intro}</p>
      {page.sections.map(([heading, body]) => <section key={heading} className="mt-8 border-t border-line pt-6">
        <h2 className="text-xl font-semibold">{heading}</h2><p className="mt-2 leading-7 text-ink2">{body}</p>
      </section>)}
      <nav aria-label="Related policies" className="mt-10 flex flex-wrap gap-5 border-t border-line pt-6">
        {Object.entries(policies).filter(([key]) => key !== slug).map(([key, policy]) => <Link className="underline" key={key} to={"/" + key}>{policy.title}</Link>)}
      </nav>
    </main>
  </div>;
}
