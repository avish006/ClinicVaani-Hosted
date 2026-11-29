import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { http, getToken, setToken } from "@/lib/http";
import { USE_LIVE_API } from "@/lib/config";

type GoogleIdentity = {
  initialize(config: {
    client_id: string;
    callback: (result: { credential: string }) => void;
  }): void;
  renderButton(el: HTMLElement, options: Record<string, string>): void;
};
declare global {
  interface Window {
    google?: { accounts: { id: GoogleIdentity } };
  }
}

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const initial = {
  clinicName: "",
  phone: "",
  address: "",
  doctor: "",
  speciality: "",
  start: "09:00",
  end: "17:00",
  minutes: 15,
  days: [1, 2, 3, 4, 5],
};

const message = (e: unknown) =>
  e instanceof Error ? e.message : "Please try again.";

export default function RegisterClinic() {
  const navigate = useNavigate();
  const queries = useQueryClient();
  function goDashboard() {
    queries.clear();
    queries.setQueryData(["auth-status"], { required: true, authenticated: true, configured: true, role: "owner", utcOffset: "+05:30" });
    navigate("/app", { replace: true });
  }
  const mode = useLocation().pathname === "/login" ? "login" : "register";
  const [step, setStep] = useState(0);
  const [checking, setChecking] = useState(() => getToken().startsWith("ws1."));
  const [form, setForm] = useState(initial);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [client, setClient] = useState("");
  const googleBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    async function start() {
      if (!USE_LIVE_API)
        throw new Error("Registration requires a live clinic API.");
      if (getToken().startsWith("ws1.")) {
        const s = await http<{ configured: boolean }>("/api/auth/status");
        if (!active) return;
        if (s.configured) return goDashboard();
        setStep(1);
      } else {
        const r = await http<{ googleClientId: string }>(
          "/api/workspace/config",
        );
        if (active) setClient(r.googleClientId);
      }
    }
    start()
      .catch((e) => {
        if (active) setError(message(e));
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);
  async function signInWithGoogle() {
    setBusy(true);
    setError("");
    try {
      const { googleCredential } = await import("../lib/firebase-login");
      await identify("firebase", { credential: await googleCredential() });
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function identify(action: string, body: object) {
    setBusy(true);
    setError("");
    try {
      const r = await http<{ token: string; configured: boolean }>(
        "/api/workspace/" + action,
        { method: "POST", body: JSON.stringify(body) },
      );
      setToken(r.token);
      setPassword("");
      if (r.configured) goDashboard();
      else setStep(1);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!client || step || checking) return;
    const render = () => {
      if (!googleBox.current || !window.google) return;
      window.google.accounts.id.initialize({
        client_id: client,
        callback: (r) => void identify("google", { credential: r.credential }),
      });
      window.google.accounts.id.renderButton(googleBox.current, {
        theme: "outline",
        size: "large",
      });
    };
    let script = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]',
    );
    if (!script) {
      script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      document.head.appendChild(script);
    }
    const failed = () =>
      setError(
        "Google sign-in could not load. Reload to try again or use your clinic username.",
      );
    script.addEventListener("load", render);
    script.addEventListener("error", failed);
    render();
    return () => {
      script.removeEventListener("load", render);
      script.removeEventListener("error", failed);
    };
  }, [client, step, checking]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (step === 0) return identify(mode, { username, password });
    if (step === 1) {
      setStep(2);
      return;
    }
    if (!form.days.length || form.end <= form.start) {
      setError(
        "Choose at least one working day and a closing time after opening time.",
      );
      return;
    }
    setBusy(true);
    try {
      await http("/api/workspace/setup", {
        method: "POST",
        body: JSON.stringify(form),
      });
      goDashboard();
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }
  const field = (
    key:
      | "clinicName"
      | "phone"
      | "address"
      | "doctor"
      | "speciality"
      | "start"
      | "end",
    label: string,
    example: string,
    type = "text",
  ) => (
    <label className="grid gap-1 text-sm">
      {label}
      <Input
        required
        type={type}
        value={form[key]}
        placeholder={example}
        maxLength={key === "address" ? 500 : key === "phone" ? 24 : 160}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
    </label>
  );
  return (
    <main className="grid min-h-dvh bg-bg lg:grid-cols-[1.08fr_1fr]">
      <aside className="relative isolate min-h-56 overflow-hidden bg-night lg:min-h-dvh">
        <img
          src="/clinic-consultation.webp"
          alt="A doctor talking with a patient at a clinic"
          className="absolute inset-0 h-full w-full object-cover object-[50%_35%]"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/10 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 p-6 text-white md:p-12">
          <Link to="/" className="text-base font-semibold tracking-wide">
            ClinicVaani
          </Link>
          <p className="mt-2 max-w-lg font-display text-4xl leading-none sm:text-6xl">
            Appointments booked easily.
          </p>
        </div>
      </aside>
      <section className="mx-auto flex w-full max-w-lg flex-col justify-center px-6 py-10 sm:px-10">
        <Link to="/" className="mb-8">
          <Logo />
        </Link>
        {step === 0 && (
          <nav
            aria-label="Account"
            className="mb-6 flex gap-1 rounded-full bg-surface2 p-1"
          >
            {(
              [
                ["/login", "Sign in"],
                ["/register", "Sign up"],
              ] as const
            ).map(([url, text]) => (
              <Link
                key={url}
                to={url}
                onClick={() => setError("")}
                aria-current={
                  mode === (url === "/login" ? "login" : "register")
                    ? "page"
                    : undefined
                }
                className={
                  "flex-1 rounded-full py-2 text-center text-sm font-medium " +
                  (mode === (url === "/login" ? "login" : "register")
                    ? "bg-ink text-bg"
                    : "text-ink3")
                }
              >
                {text}
              </Link>
            ))}
          </nav>
        )}
        <h1 className="font-display text-4xl leading-tight">
          {step === 1
            ? "Tell us about your clinic"
            : step === 2
              ? "When can patients book?"
              : mode === "login"
                ? "Welcome back"
                : "Register your clinic"}
        </h1>
        <p className="my-3 text-sm text-ink2">
          {step === 1
            ? "Step 1 of 2. Enter the details you give a patient when they call your front desk."
            : step === 2
              ? "Step 2 of 2. Add your first doctor and usual working hours. Times are in India Standard Time. You can edit these in Settings."
              : "Use the same sign-in method each time to open your own clinic."}
        </p>
        {!checking && (
          <form onSubmit={submit} className="grid gap-4">
            {step === 0 && (
              <>
                {client ? <div ref={googleBox} /> : <button type="button" disabled={busy} onClick={signInWithGoogle}
                  className="flex items-center justify-center gap-3 rounded-xl border border-current px-4 py-3 font-semibold disabled:opacity-60">
                  <img src="/google-g.svg" alt="" width="20" height="20" />
                  Continue with Google
                </button>}
                <label className="grid gap-1 text-sm">
                  Clinic username
                  <Input
                    autoComplete="username"
                    required
                    pattern="[a-zA-Z0-9._\-]{3,64}"
                    title="3 to 64 letters, numbers, dots, underscores or dashes"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                  />
                </label>
                <label className="grid gap-1 text-sm">
                  Password (at least 10 characters)
                  <Input
                    required
                    type="password"
                    minLength={10}
                    maxLength={128}
                    autoComplete={
                      mode === "login" ? "current-password" : "new-password"
                    }
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
              </>
            )}
            {step === 1 && (
              <>
                {field("clinicName", "Clinic name", "Name on your clinic sign")}
                {field(
                  "phone",
                  "Reception phone",
                  "Include the country code",
                  "tel",
                )}
                {field(
                  "address",
                  "Clinic address",
                  "Building, street and city",
                )}
              </>
            )}
            {step === 2 && (
              <>
                {field("doctor", "Doctor name", "Name patients book with")}
                {field("speciality", "Speciality", "e.g. General practice")}
                <fieldset>
                  <legend className="mb-2 text-sm">Working days</legend>
                  <div className="flex flex-wrap gap-2">
                    {weekdays.map((day, i) => (
                      <label key={day} className="text-sm">
                        <input
                          type="checkbox"
                          checked={form.days.includes(i)}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              days: e.target.checked
                                ? [...form.days, i]
                                : form.days.filter((d) => d !== i),
                            })
                          }
                        />{" "}
                        {day}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div className="grid grid-cols-2 gap-2">
                  {field("start", "Opens", "", "time")}
                  {field("end", "Closes", "", "time")}
                </div>
                <label className="grid gap-1 text-sm">
                  Appointment length
                  <select
                    className="rounded-md border border-line bg-surface p-2"
                    value={form.minutes}
                    onChange={(e) =>
                      setForm({ ...form, minutes: Number(e.target.value) })
                    }
                  >
                    {[10, 15, 20, 30, 45, 60].map((n) => (
                      <option key={n} value={n}>
                        {n} minutes
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <Button disabled={busy || !USE_LIVE_API}>
              {busy
                ? "Please wait…"
                : step === 2
                  ? "Create clinic and open dashboard"
                  : step === 1
                    ? "Continue to doctor and hours"
                    : mode === "login"
                      ? "Sign in"
                      : "Create account"}
            </Button>
            {step === 2 && (
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep(1)}
              >
                Back to clinic details
              </Button>
            )}
            {step === 0 && (
              <Link
                className="text-center text-sm underline text-ink3"
                to="/app?staff=1"
              >
                Original clinic staff sign-in
              </Link>
            )}
            {step > 0 && (
              <button
                type="button"
                className="text-sm underline"
                onClick={() => {
                  setToken("");
                  location.reload();
                }}
              >
                Sign out
              </button>
            )}
          </form>
        )}
        {checking && <p>Checking your account…</p>}
        {error && (
          <p role="alert" className="mt-3 text-sm text-signal">
            {error}
          </p>
        )}
      </section>
    </main>
  );
}
