import { PlanComparison } from "@/components/PlanComparison";
import { useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  Languages,
  Menu,
  MessageCircle,
  PhoneIncoming,
  Plus,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Logo } from "@/components/Logo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Eyebrow } from "@/components/Stat";
import { PhoneCallCard } from "@/components/landing/PhoneCallCard";
import { DemoNumberCard, useDemoPhone } from "@/components/landing/DemoNumberCard";
import { Footer } from "@/components/landing/Footer";
import {
  AgentVisual,
  FeatureVisual,
  MiniDashboard,
  StepVisual,
} from "@/components/landing/visuals";

const NAV = [
  { href: "#how", label: "How it works" },
  { href: "#features", label: "Features" },
  { href: "#agent", label: "The agent" },
  { href: "#pricing", label: "Pricing" },
];

function Nav() {
  const [open, setOpen] = useState(false);
  return (
    <header className="sticky top-2 z-40 mx-auto mt-2 w-[calc(100%-1rem)] max-w-6xl rounded-[2rem] border border-line bg-surface/95 text-ink shadow-md backdrop-blur-md sm:top-4 sm:mt-4 sm:w-[calc(100%-2rem)]">
      <div className="flex h-16 items-center justify-between gap-1 px-2 min-[420px]:px-4 sm:gap-4 sm:px-6">
        <Link to="/" aria-label="ClinicVaani home" className="text-ink">
          <Logo className="max-[380px]:[&>span:last-child]:hidden" />
        </Link>
        <nav className="hidden items-center gap-1 lg:flex" aria-label="Main">
          {NAV.map((l) => (
            <a
              key={l.href}
              href={l.href}
              className="rounded-full px-3.5 py-2 text-[13px] font-medium text-ink2 transition-colors hover:bg-surface2 hover:text-ink"
            >
              {l.label}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-1.5">
          <ThemeToggle className="text-ink2 hover:text-ink" />
          <Link className="rounded-full px-2 py-2 text-sm font-semibold text-ink hover:bg-surface2" to="/login">Log in</Link>
          <Button asChild size="sm"><Link to="/register">Sign up</Link></Button>
          <Button
            variant="ghost"
            size="icon"
            className="text-ink2 hover:bg-surface2 hover:text-ink lg:hidden"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </Button>
        </div>
      </div>
      {open && (
        <div className="border-t border-line lg:hidden">
          <nav className="container flex flex-col py-2" aria-label="Mobile">
            {NAV.map((l) => (
              <a
                key={l.href}
                href={l.href}
                onClick={() => setOpen(false)}
                className="rounded-md px-3 py-2.5 text-[13.5px] font-medium text-ink2 hover:bg-surface2 hover:text-ink"
              >
                {l.label}
              </a>
            ))}

          </nav>
        </div>
      )}
    </header>
  );
}

function Hero() {
  const [showNumber, setShowNumber] = useState(false);
  return (
    <section className="relative overflow-hidden bg-bg text-ink">
      <div
        aria-hidden="true"
        className="gridlines pointer-events-none absolute inset-0 text-ink/[0.06]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 right-0 h-[560px] w-[560px] rounded-full bg-primary/[0.13] blur-[120px]"
      />
      <div className="container relative grid items-center gap-14 py-16 lg:grid-cols-[1.05fr_0.95fr] lg:py-24">
        <div className="animate-rise">
          <h1 className="font-display text-[46px] leading-[0.98] tracking-[-0.02em] sm:text-[64px] lg:text-[78px]">
            Never miss a<br />
            patient call again.
          </h1>

          <p className="mt-6 max-w-md text-[16px] leading-relaxed text-ink2">
            Answers every call, books the appointment, confirms on WhatsApp. In Hindi, English and
            Hinglish.
          </p>

          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <Button size="lg" onClick={() => setShowNumber((s) => !s)}>
              <PhoneIncoming className="h-4 w-4" />
              View demo line
            </Button>
            <Button
              asChild
              size="lg"
              variant="outline"
              className="border-line text-ink hover:bg-surface2"
            >
              <Link to="/register">
                Register your clinic <ArrowRight className="h-4 w-4" />
              </Link>
            </Button>
          </div>

          {showNumber && (
            <div className="mt-4 animate-rise">
              <DemoNumberCard tone="light" />
              <DemoNumberNote />
            </div>
          )}

          <dl className="mt-9 flex flex-wrap gap-x-8 gap-y-3">
            {[
              { icon: ShieldCheck, text: "No medical advice, ever" },
              { icon: Languages, text: "3 languages, one line" },
              { icon: MessageCircle, text: "WhatsApp confirmations" },
            ].map((f) => (
              <div key={f.text} className="flex items-center gap-2">
                <f.icon className="h-3.5 w-3.5 text-teal" />
                <dt className="sr-only">{f.text}</dt>
                <dd className="text-[12.5px] text-ink2">{f.text}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="animate-rise">
          <PhoneCallCard />
        </div>
      </div>

      <div className="relative border-t border-line py-5">
        <div className="fade-x flex overflow-hidden">
          <div className="flex shrink-0 animate-marquee items-center gap-10 pr-10">
            {[0, 1].map((dup) => (
              <div key={dup} className="flex shrink-0 items-center gap-10 pr-10">
                {[
                  "Single-doctor clinics",
                  "Multi-speciality practices",
                  "Dental clinics",
                  "Physiotherapy",
                  "Paediatric clinics",
                  "Diagnostic centres",
                  "Gynaecology",
                  "Family clinics",
                ].map((t) => (
                  <span
                    key={t + dup}
                    className="flex shrink-0 items-center gap-10 whitespace-nowrap text-[12.5px] text-ink2"
                  >
                    {t}
                    <span className="h-1 w-1 rounded-full bg-primary/60" />
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function ProductPreview() {
  return (
    <section className="border-b border-line bg-bg py-14 lg:py-20">
      <div className="container">
        <div className="mb-6 flex items-end justify-between gap-4">
          <Eyebrow className="text-ink3">Dashboard preview Â· sample data</Eyebrow>
          <Link
            to="/app"
            className="text-[12.5px] font-medium text-ink3 transition-colors hover:text-ink"
          >
            Open it live
          </Link>
        </div>
        <MiniDashboard />
      </div>
    </section>
  );
}

const STATS = [
  { value: "1 in 3", label: "clinic calls go unanswered", note: "Illustrative figure" },
  { value: "24/7", label: "coverage, nights and holidays" },
  { value: "< 5s", label: "to pick up, every time" },
];

function Stats() {
  return (
    <section className="border-b border-line bg-bg">
      <div className="container grid gap-8 py-14 sm:grid-cols-3">
        {STATS.map((s) => (
          <div key={s.value}>
            <p className="font-display text-[44px] leading-none tracking-[-0.02em] sm:text-[56px]">
              {s.value}
            </p>
            <p className="mt-3 text-[13px] text-ink2">{s.label}</p>
            {s.note && <p className="label mt-2 text-ink3">{s.note}</p>}
          </div>
        ))}
      </div>
    </section>
  );
}

const STEPS: { visual: "ring" | "wave" | "slot" | "whatsapp"; title: string; body: string }[] = [
  { visual: "ring", title: "Patient calls", body: "Any time, on your number." },
  { visual: "wave", title: "The agent answers", body: "It works out what they need." },
  { visual: "slot", title: "The slot is locked", body: "No double bookings." },
  { visual: "whatsapp", title: "WhatsApp goes out", body: "Patient gets the details." },
];

function HowItWorks() {
  return (
    <section id="how" className="scroll-mt-20 bg-bg py-16 lg:py-24">
      <div className="container">
        <Eyebrow className="text-ink3">How it works</Eyebrow>
        <h2 className="mt-4 max-w-2xl font-display text-[36px] leading-[1.02] tracking-[-0.02em] sm:text-[52px]">
          Four steps, fully automatic.
        </h2>

        <div className="relative mt-14">
          <div
            aria-hidden="true"
            className="absolute left-8 right-8 top-[52px] hidden border-t border-dashed border-line lg:block"
          />
          <ol className="relative grid gap-3 md:grid-cols-2 lg:grid-cols-4">
            {STEPS.map((step, i) => (
              <li
                key={step.title}
                className="rounded-lg border border-line bg-surface p-5 text-center"
              >
                <div className="relative">
                  <span className="absolute left-0 top-0 font-mono text-[11px] text-ink3">
                    0{i + 1}
                  </span>
                  <StepVisual kind={step.visual} />
                </div>
                <h3 className="mt-4 text-[14.5px] font-semibold">{step.title}</h3>
                <p className="mt-1 text-[12.5px] text-ink3">{step.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}

const FEATURES: {
  visual: "calendar" | "languages" | "handoff" | "recovery";
  title: string;
  body: string;
}[] = [
  {
    visual: "calendar",
    title: "Books while you sleep",
    body: "Slots held in real time, day or night.",
  },
  {
    visual: "languages",
    title: "Three languages, one line",
    body: "Hindi, English and Hinglish, mid-sentence.",
  },
  {
    visual: "handoff",
    title: "Hands off when it must",
    body: "Emergencies go straight to a human.",
  },
  {
    visual: "recovery",
    title: "Recovers the missed calls",
    body: "A dropped call becomes a booking.",
  },
];

function Features() {
  return (
    <section id="features" className="scroll-mt-20 border-y border-line bg-surface2/60 py-16 lg:py-24">
      <div className="container">
        <Eyebrow className="text-ink3">Features</Eyebrow>
        <h2 className="mt-4 max-w-2xl font-display text-[36px] leading-[1.02] tracking-[-0.02em] sm:text-[52px]">
          Everything a receptionist does.
        </h2>
        <div className="mt-12 grid gap-3 md:grid-cols-2">
          {FEATURES.map((f) => (
            <div key={f.title} className="rounded-lg border border-line bg-surface p-6">
              <FeatureVisual kind={f.visual} />
              <h3 className="mt-6 text-[15px] font-semibold">{f.title}</h3>
              <p className="mt-1.5 text-[13px] text-ink3">{f.body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function AgentSection() {
  return (
    <section id="agent" className="scroll-mt-20 bg-bg py-16 lg:py-24">
      <div className="container grid gap-12 lg:grid-cols-2 lg:items-center">
        <div>
          <Eyebrow className="text-ink3">The agent</Eyebrow>
          <h2 className="mt-4 font-display text-[36px] leading-[1.02] tracking-[-0.02em] sm:text-[52px]">
            It gets better every week.
          </h2>
          <p className="mt-5 max-w-md text-[14px] leading-relaxed text-ink3">
            Every call it could not finish lands in one queue. Fix it in a click, test it in the
            sandbox, and it is live on the next call.
          </p>
          <Button asChild className="mt-7">
            <Link to="/app/agent">
              See the agent dashboard <ArrowRight className="h-4 w-4" />
            </Link>
          </Button>
        </div>
        <AgentVisual />
      </div>
    </section>
  );
}

function OutboundSection() {
  return (
    <section className="bg-night py-16 text-night-ink lg:py-24">
      <div className="container grid gap-12 lg:grid-cols-2 lg:items-center">
        <div>
          <Eyebrow className="text-night-mute">Outbound</Eyebrow>
          <h2 className="mt-4 font-display text-[36px] leading-[1.02] tracking-[-0.02em] sm:text-[52px]">
            Then it fills the empty chairs.
          </h2>
          <p className="mt-5 max-w-md text-[14px] leading-relaxed text-night-mute">
            It confirms tomorrow's patients, calls the waitlist when someone cancels, and brings back
            anyone who is due.
          </p>
          <div className="mt-7 flex flex-wrap gap-2">
            <Badge variant="lime">
              <TrendingUp className="h-3 w-3" /> No-shows down 31%
            </Badge>
            <Badge variant="outline" className="border-white/20 text-night-mute">
              Waitlist backfill
            </Badge>
          </div>
        </div>
        <div className="rounded-xl border border-white/10 bg-white/[0.04] p-6">
          <Eyebrow className="text-night-mute">Appointment reminders</Eyebrow>
          <div className="mt-6 space-y-4">
            {[
              { k: "Audience", v: 42, max: 42 },
              { k: "Contacted", v: 38, max: 42 },
              { k: "Connected", v: 31, max: 42 },
              { k: "Confirmed", v: 27, max: 42 },
            ].map((row) => (
              <div key={row.k} className="grid grid-cols-[92px_1fr_auto] items-center gap-4">
                <span className="label text-night-mute">{row.k}</span>
                <span className="h-1.5 overflow-hidden rounded-full bg-white/10">
                  <span
                    className="block h-full rounded-full bg-primary"
                    style={{ width: `${(row.v / row.max) * 100}%` }}
                  />
                </span>
                <span className="tnum w-7 text-right font-mono text-[12px]">{row.v}</span>
              </div>
            ))}
          </div>
          <p className="mt-6 border-t border-white/10 pt-5 text-[12.5px] leading-relaxed text-night-mute">
            27 patients confirmed for tomorrow.
          </p>
        </div>
      </div>
    </section>
  );
}

function Safety() {
  return (
    <section className="bg-bg py-14">
      <div className="container">
        <div className="flex flex-col items-start gap-5 rounded-lg border border-line bg-surface p-6 sm:flex-row sm:items-center sm:p-8">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md bg-ink text-bg">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <div>
            <h3 className="text-[15px] font-semibold">Safety comes first</h3>
            <p className="mt-1.5 max-w-2xl text-[13.5px] leading-relaxed text-ink3">
              No medical advice, ever. Emergencies go to emergency services or a human, and every
              call is recorded only after the caller is told.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

function Pricing() {
  return <section id="pricing" className="scroll-mt-20 border-t border-line bg-bg py-16"><div className="container">
    <Eyebrow className="text-ink3">Pricing</Eyebrow><h2 className="mb-7 mt-3 font-display text-5xl">Plans for your practice</h2>
    <PlanComparison/><Button asChild className="mt-6"><Link to="/register">Register your clinic</Link></Button>
  </div></section>;
}
const FAQS = [
  {
    "q": "What do I need before I register my clinic?",
    "a": "Have your reception number, clinic address and first doctor’s schedule handy. After you sign up, enter the doctor’s name, speciality, working days, opening hours and length of each visit. These settings determine which times the assistant can offer. Check a normal working day and a day off before sending patient calls to the line."
  },
  {
    "q": "Can patients keep calling the clinic number they already know?",
    "a": "Yes, if your phone provider supports forwarding. Reception can keep answering the usual number and forward busy or unanswered calls to the connected agent line. The clinic owner needs to set this up with the phone provider. Test it by leaving reception unanswered and listening for the clinic greeting."
  },
  {
    "q": "What will a patient hear, and can they switch languages?",
    "a": "The greeting should name the clinic and introduce the AI receptionist. A patient can ask about hours or request an appointment in Hindi, English or Hinglish. Before the call ends, listen for the doctor, date and time to be read back. If a name or time sounds wrong, correct it while still on the call."
  },
  {
    "q": "Where does the assistant get its answers about our clinic?",
    "a": "The clinic supplies its hours, doctors and booking rules during setup. Staff can add answers to routine questions in the knowledge base, such as where to find the entrance or what to bring to a visit. When hours or instructions change, update the entry and try asking the question in a test call."
  },
  {
    "q": "What happens if two patients ask for the same appointment?",
    "a": "The booking service checks the doctor’s availability when it records a request. If a slot has already been taken in ClinicVaani, reception should offer another available time. For a visit arranged separately by phone or in person, enter it in the clinic schedule so the desk has the latest availability."
  },
  {
    "q": "Will a booking appear in the dashboard, Google Sheet and Calendar?",
    "a": "A saved appointment appears in the clinic dashboard. To send copies to Google, the owner must connect the intended Sheet and Calendar and grant the required access. For a first test, use a fictional patient and compare the name, date, time and time zone in all three places. If one copy is missing, check the connection before creating another booking."
  },
  {
    "q": "What should a patient do if the WhatsApp confirmation never arrives?",
    "a": "A confirmation depends on the clinic having messaging enabled and the correct mobile number. Contact reception with the patient name and appointment date so staff can check the dashboard and read back the booking. This avoids making a second appointment while the message is delayed."
  },
  {
    "q": "What if a caller needs medical advice or wants a person?",
    "a": "The assistant handles reception questions and bookings. For symptoms, prescriptions or treatment decisions, ask for clinic staff or call reception directly. Each clinic should test its handoff instructions before going live. Anyone who needs emergency help should contact local emergency services directly."
  },
  {
    "q": "Who can see booking details, and how can a patient correct them?",
    "a": "Authorized clinic staff can look up the booking. If the clinic exports appointments, people with access to its Google Sheet or Calendar may also see those details. To correct a name, phone number or time, contact reception with the booking date. Ask staff to check any exported copies as well."
  }
];

function Faq() {
  return (
    <section className="border-t border-line bg-surface2/60 py-16 lg:py-24">
      <div className="container grid gap-10 lg:grid-cols-[0.8fr_1.2fr]">
        <div>
          <Eyebrow className="text-ink3">FAQ</Eyebrow>
          <h2 className="mt-4 font-display text-[36px] leading-[1.02] tracking-[-0.02em] sm:text-[44px]">
            The questions clinics ask us.
          </h2>
        </div>
        <div className="divide-y divide-line border-y border-line">
          {FAQS.map((f) => (
            <details key={f.q} className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-5 text-[14.5px] font-medium">
                {f.q}
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-line transition-transform group-open:rotate-45">
                  <Plus className="h-3 w-3" />
                </span>
              </summary>
              <p className="pb-5 pr-10 text-[13.5px] leading-relaxed text-ink3">{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function Cta() {
  return (
    <section id="demo" className="scroll-mt-20 bg-night py-16 text-night-ink lg:py-24">
      <div className="container flex flex-col items-center gap-6 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-md bg-primary text-primary-ink">
          <Sparkles className="h-5 w-5" />
        </span>
        <h2 className="max-w-xl font-display text-[36px] leading-[1.02] tracking-[-0.02em] sm:text-[52px]">
          Hear it answer your clinic's calls.
        </h2>
        <p className="max-w-md text-[14px] leading-relaxed text-night-mute">
          View demo line and have a normal conversation.
        </p>
        <Button asChild size="lg">
          <Link to="/app">
            Open dashboard <ArrowRight className="h-4 w-4" />
          </Link>
        </Button>
        <div className="w-full max-w-lg">
          <DemoNumberCard tone="dark" />
        </div>
      </div>
    </section>
  );
}

export default function Landing() {
  return (
    <div className="min-h-dvh overflow-x-clip bg-bg">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-ink"
      >
        Skip to content
      </a>
      <Nav />
      <main id="main">
        <Hero />
        <ProductPreview />
        <Stats />
        <HowItWorks />
        <Features />
        <AgentSection />
        <OutboundSection />
        <Safety />
        <Pricing />
        <Faq />
        <Cta />
      </main>
      <Footer />
    </div>
  );
}

function DemoNumberNote() {
  const { live } = useDemoPhone();
  return (
    <p className="mt-2 text-[11.5px] text-night-mute">
      {live
        ? "A real call: speak Hindi, English or Hinglish and book an appointment."
        : "Example number only. The public demo line is awaiting activation."}
    </p>
  );
}

