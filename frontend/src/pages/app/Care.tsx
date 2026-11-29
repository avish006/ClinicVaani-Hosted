import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { addDays, format, isSameDay } from "date-fns";
import {
  AlertTriangle,
  Check,
  ClipboardList,
  Copy,
  CreditCard,
  ListChecks,
  MessageSquare,
  PhoneCall,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  Star,
  Timer,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader, Tile } from "@/components/Stat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Avatar, Progress } from "@/components/ui/atoms";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState, ErrorState, ListSkeleton, TileRowSkeleton } from "@/components/StateViews";
import { CareSettingsDialog } from "@/components/care/CareSettingsDialog";
import { DelayDialog } from "@/components/care/DelayDialog";
import {
  addToWaitlist,
  careAction,
  getAppointments,
  getAutomations,
  getCareOverview,
  getDoctors,
  getFeedback,
  getPayments,
  getWaitlist,
  markPaymentPaid,
  removeFromWaitlist,
  respondToWaitlistOffer,
  retryAutomation,
  runCareQueue,
} from "@/lib/api";
import {
  CHANNEL_LABEL,
  PAYMENT_META,
  SCORE_TONE,
  TASK_META,
  TASK_STATUS_META,
  URGENCY_META,
  WAITLIST_META,
} from "@/lib/care";
import { USE_LIVE_API } from "@/lib/config";
import { clinicWallDate, dayLabel, timeLabel } from "@/lib/datetime";
import { cn, inr } from "@/lib/utils";
import type { Appointment, Automation } from "@/types";

type ActionInput = Parameters<typeof careAction>[0];

export default function Care() {
  const qc = useQueryClient();
  const [tab, setTab] = useState("queue");
  const [queueFilter, setQueueFilter] = useState<"all" | "queued" | "failed">("all");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [delayOpen, setDelayOpen] = useState(false);

  const overviewQ = useQuery({ queryKey: ["care-overview"], queryFn: getCareOverview });
  const tasksQ = useQuery({ queryKey: ["automations"], queryFn: () => getAutomations() });
  const waitQ = useQuery({ queryKey: ["waitlist"], queryFn: () => getWaitlist() });
  const payQ = useQuery({ queryKey: ["payments"], queryFn: getPayments });
  const fbQ = useQuery({ queryKey: ["feedback"], queryFn: getFeedback });
  const apptsQ = useQuery({ queryKey: ["appointments"], queryFn: () => getAppointments() });
  const doctorsQ = useQuery({ queryKey: ["doctors"], queryFn: getDoctors });

  const doctors = doctorsQ.data ?? [];
  const doctorName = (id?: string | null) => doctors.find((d) => d.id === id)?.name ?? "Any doctor";
  const overview = overviewQ.data;

  const refresh = () => {
    for (const key of ["automations", "care-overview", "payments", "appointments", "waitlist", "feedback"]) {
      qc.invalidateQueries({ queryKey: [key] });
    }
  };

  /* --- one-tap actions ------------------------------------------------ */

  const act = useMutation({
    mutationFn: (input: ActionInput) => careAction(input),
    onSuccess: (res) => {
      if (res.ok) {
        toast.success(res.task?.result || "Done", {
          description: res.task?.channel ? `Sent on ${CHANNEL_LABEL[res.task.channel] ?? res.task.channel}` : undefined,
        });
      } else {
        toast.error("Queued, but not sent", {
          description: res.task?.error ?? res.error ?? "Connect a phone line or WhatsApp to deliver this.",
        });
      }
      refresh();
    },
    onError: (err: Error) => toast.error(err.message || "That action failed."),
  });

  const runQueue = useMutation({
    mutationFn: () => runCareQueue(true),
    onSuccess: (res) => {
      toast.success(`Ran ${res.run?.ran ?? 0} task${res.run?.ran === 1 ? "" : "s"}`, {
        description: `${res.plan?.planned ?? 0} new follow-ups were planned.`,
      });
      refresh();
    },
    onError: () => toast.error("Could not run the queue."),
  });

  const retry = useMutation({
    mutationFn: (id: string) => retryAutomation(id),
    onSuccess: (task) => {
      toast[task.status === "done" ? "success" : "error"](
        task.status === "done" ? task.result || "Done" : "Still not delivered",
        { description: task.status === "done" ? undefined : task.error ?? undefined }
      );
      refresh();
    },
    onError: () => toast.error("Could not retry that task."),
  });

  const offer = useMutation({
    mutationFn: (v: { id: string; decision: "accept" | "decline" }) =>
      respondToWaitlistOffer(v.id, v.decision),
    onSuccess: (res, v) => {
      if (v.decision === "accept" && res.appointment) {
        toast.success(`${res.appointment.patientName} booked into the freed slot`);
      } else {
        toast.success("Offer declined");
      }
      refresh();
    },
    onError: () => toast.error("That slot could not be given away."),
  });

  const pay = useMutation({
    mutationFn: (id: string) => markPaymentPaid(id),
    onSuccess: () => {
      toast.success("Payment marked as received");
      refresh();
    },
    onError: () => toast.error("Could not update that payment."),
  });

  const dropWait = useMutation({
    mutationFn: (id: string) => removeFromWaitlist(id),
    onSuccess: () => {
      toast.success("Removed from the waitlist");
      refresh();
    },
    onError: () => toast.error("Could not remove that entry."),
  });

  /* --- data slices ---------------------------------------------------- */

  const tasks = tasksQ.data ?? [];
  const visibleTasks = useMemo(() => {
    if (queueFilter === "all") return tasks;
    if (queueFilter === "queued") return tasks.filter((t) => t.status === "queued");
    return tasks.filter((t) => t.status === "failed");
  }, [tasks, queueFilter]);

  const appts = apptsQ.data ?? [];
  const horizon = addDays(new Date(), 2);
  const upcoming = useMemo(
    () =>
      appts
        .filter(
          (a) =>
            a.status !== "cancelled" &&
            new Date(a.startsAt) >= new Date(new Date().setHours(0, 0, 0, 0)) &&
            new Date(a.startsAt) <= horizon
        )
        .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()),
    [appts, horizon]
  );

  const payments = payQ.data?.payments ?? [];
  const feedback = fbQ.data?.feedback ?? [];
  const fbStats = fbQ.data?.stats;

  return (
    <div>
      <PageHeader
        eyebrow="Care"
        title="Everything that happens after the call"
        description="Sorting, reminders, callbacks, briefs, waitlist, advance payments and feedback — queued, sent, and honest about what did not go out."
        actions={
          <>
            <Button variant="outline" onClick={() => setSettingsOpen(true)}>
              <Settings2 className="h-4 w-4" /> Settings
            </Button>
            <Button onClick={() => runQueue.mutate()} disabled={runQueue.isPending}>
              <Play className="h-4 w-4" /> {runQueue.isPending ? "Running…" : "Run queue"}
            </Button>
          </>
        }
      />

      {/* Tiles */}
      <div className="mb-4">
        {overviewQ.isLoading ? (
          <TileRowSkeleton />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Tile
              label="Urgent today"
              value={String(overview?.triage.urgentToday ?? 0)}
              icon={AlertTriangle}
              hint={`${overview?.triage.triagedTotal ?? 0} patients sorted in total`}
            />
            <Tile
              label="Waiting for a slot"
              value={String(overview?.waitlist.waiting ?? 0)}
              icon={UserPlus}
              hint={`${overview?.waitlist.filled ?? 0} slots filled from the waitlist`}
            />
            <Tile
              label="Advance collected"
              value={inr(overview?.payments.collected ?? 0)}
              icon={CreditCard}
              hint={`${overview?.payments.claimedCount ?? 0} claimed, ${overview?.payments.pendingCount ?? 0} pending`}
            />
            <Tile
              label="Visit rating"
              value={overview?.feedback.count ? `${overview.feedback.average}/5` : "—"}
              icon={Star}
              hint={`${overview?.feedback.count ?? 0} answers, ${overview?.feedback.low ?? 0} unhappy`}
            />
          </div>
        )}
      </div>

      {/* Honest note when nothing can be delivered */}
      {overview && !overview.channels.voice && !overview.channels.messaging && (
        <Card className="mb-4 border-amber/40 bg-amber/[0.06]">
          <CardContent className="flex items-start gap-3 p-3.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber" />
            <p className="text-[12.5px] leading-relaxed text-ink2">
              No phone line and no WhatsApp are connected, so automations will queue and then fail with a reason.
              Connect Bolna or Twilio in Settings to let the AI actually call and message patients.
            </p>
          </CardContent>
        </Card>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4">
          <TabsTrigger value="queue">
            <ListChecks className="h-3.5 w-3.5" /> Queue
          </TabsTrigger>
          <TabsTrigger value="today">
            <ClipboardList className="h-3.5 w-3.5" /> Patients
          </TabsTrigger>
          <TabsTrigger value="waitlist">
            <UserPlus className="h-3.5 w-3.5" /> Waitlist
          </TabsTrigger>
          <TabsTrigger value="payments">
            <CreditCard className="h-3.5 w-3.5" /> Payments
          </TabsTrigger>
          <TabsTrigger value="feedback">
            <Star className="h-3.5 w-3.5" /> Feedback
          </TabsTrigger>
        </TabsList>

        {/* ---------------- Queue ---------------- */}
        <TabsContent value="queue">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {(["all", "queued", "failed"] as const).map((f) => (
              <Button
                key={f}
                size="sm"
                variant={queueFilter === f ? "primary" : "outline"}
                onClick={() => setQueueFilter(f)}
              >
                {f === "all" ? "Everything" : f === "queued" ? "Waiting" : "Needs attention"}
                <span className="tnum ml-1 font-mono text-[11px] opacity-70">
                  {f === "all" ? tasks.length : tasks.filter((t) => t.status === f).length}
                </span>
              </Button>
            ))}
            <span className="ml-auto text-[11.5px] text-ink3">
              {overview?.queue.done ?? 0} done · {overview?.queue.failed ?? 0} failed
            </span>
          </div>

          {tasksQ.isLoading ? (
            <ListSkeleton rows={6} />
          ) : tasksQ.isError ? (
            <ErrorState title="Couldn't load the queue" onRetry={() => tasksQ.refetch()} />
          ) : visibleTasks.length === 0 ? (
            <EmptyState
              icon={ListChecks}
              title="Nothing in the queue"
              description="Reminders, callbacks, briefs and feedback appear here as the day moves."
            />
          ) : (
            <div className="space-y-2">
              {visibleTasks.slice(0, 60).map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  doctorName={doctorName(task.doctorId)}
                  onRetry={() => retry.mutate(task.id)}
                  onAccept={() => offer.mutate({ id: task.id, decision: "accept" })}
                  onDecline={() => offer.mutate({ id: task.id, decision: "decline" })}
                  busy={retry.isPending || offer.isPending}
                />
              ))}
            </div>
          )}
        </TabsContent>

        {/* ---------------- Patients ---------------- */}
        <TabsContent value="today">
          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="text-[12.5px] text-ink3">Today and tomorrow, with the sort, the intake and the payment.</p>
            <Button size="sm" variant="outline" onClick={() => setDelayOpen(true)}>
              <Timer className="h-3.5 w-3.5" /> Running late
            </Button>
          </div>

          {apptsQ.isLoading ? (
            <ListSkeleton rows={5} />
          ) : upcoming.length === 0 ? (
            <EmptyState
              icon={ClipboardList}
              title="Nothing booked in the next two days"
              description="When the agent books, the patient shows up here with everything collected before the visit."
            />
          ) : (
            <div className="space-y-2">
              {upcoming.map((apt) => (
                <PatientRow
                  key={apt.id}
                  apt={apt}
                  doctorName={doctorName(apt.doctorId)}
                  onAction={(action) => act.mutate({ action, appointmentId: apt.id } as ActionInput)}
                  busy={act.isPending}
                />
              ))}
            </div>
          )}
        </TabsContent>

        {/* ---------------- Waitlist ---------------- */}
        <TabsContent value="waitlist">
          <div className="grid gap-3 lg:grid-cols-[340px_1fr]">
            <WaitlistForm doctors={doctors} onAdded={refresh} />
            <div className="space-y-2">
              {waitQ.isLoading ? (
                <ListSkeleton rows={4} />
              ) : (waitQ.data ?? []).length === 0 ? (
                <EmptyState
                  icon={UserPlus}
                  title="The waitlist is empty"
                  description="Add patients who wanted a slot the clinic did not have. A cancellation offers it to the first of them."
                />
              ) : (
                (waitQ.data ?? []).map((w) => (
                  <Card key={w.id}>
                    <CardContent className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center">
                      <Avatar name={w.patientName} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-medium">{w.patientName}</p>
                        <p className="truncate text-[11.5px] text-ink3">
                          {doctorName(w.doctorId)} · {w.reason || "no reason given"} · added {dayLabel(w.createdAt)}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={URGENCY_META[w.urgency].variant}>{URGENCY_META[w.urgency].label}</Badge>
                        <Badge variant={WAITLIST_META[w.status].variant}>{WAITLIST_META[w.status].label}</Badge>
                        {w.offeredCount > 0 && (
                          <span className="font-mono text-[10.5px] text-ink3">offered {w.offeredCount}×</span>
                        )}
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Remove ${w.patientName}`}
                          onClick={() => dropWait.mutate(w.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))
              )}
            </div>
          </div>
        </TabsContent>

        {/* ---------------- Payments ---------------- */}
        <TabsContent value="payments">
          <div className="mb-3 grid gap-3 sm:grid-cols-3">
            <Tile label="Collected" value={inr(payQ.data?.stats.collected ?? 0)} icon={CreditCard} hint="confirmed money" />
            <Tile
              label="Claimed, to verify"
              value={String(payQ.data?.stats.claimedCount ?? 0)}
              icon={Check}
              hint={inr(payQ.data?.stats.claimedAmount ?? 0)}
            />
            <Tile
              label="Pending"
              value={String(payQ.data?.stats.pendingCount ?? 0)}
              icon={Timer}
              hint={inr(payQ.data?.stats.pendingAmount ?? 0)}
            />
          </div>

          {payQ.isLoading ? (
            <ListSkeleton rows={4} />
          ) : payments.length === 0 ? (
            <EmptyState
              icon={CreditCard}
              title="No advance links yet"
              description="The agent sends a small UPI link right after booking. It shows up here the moment it goes out."
            />
          ) : (
            <div className="space-y-2">
              {payments.map((p) => (
                <Card key={p.id}>
                  <CardContent className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-medium">
                        {p.patientName} · <span className="tnum">{inr(p.amount)}</span>
                      </p>
                      <p className="truncate font-mono text-[11px] text-ink3">
                        {p.id} · {p.sentAt ? `sent ${dayLabel(p.sentAt)} ${timeLabel(p.sentAt)}` : "not sent"} ·{" "}
                        {p.reference || "no reference"}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={PAYMENT_META[p.status].variant}>{PAYMENT_META[p.status].label}</Badge>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Copy payment link"
                        disabled={!USE_LIVE_API || !p.link || p.status !== "pending"}
                        title={USE_LIVE_API ? "Copy payment link" : "Connect the API to share a payment link"}
                        onClick={() => {
                          if (!navigator.clipboard) { toast.error("Copying requires a secure browser connection."); return; }
                          void navigator.clipboard
                            ?.writeText(p.link)
                            .then(() => toast.success("Link copied"))
                            .catch(() => toast.error("Could not copy the link"));
                        }}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                      {["pending", "claimed"].includes(p.status) && (
                        <Button size="sm" variant="outline" onClick={() => pay.mutate(p.id)}>
                          <Check className="h-3.5 w-3.5" /> Mark paid
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        {/* ---------------- Feedback ---------------- */}
        <TabsContent value="feedback">
          <div className="grid gap-3 lg:grid-cols-[300px_1fr]">
            <Card>
              <CardHeader>
                <CardTitle>How visits felt</CardTitle>
                <p className="text-[12px] text-ink3">Every answer comes from a call after the visit.</p>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="tnum font-display text-[46px] leading-none">
                  {fbStats?.count ? fbStats.average : "—"}
                  <span className="ml-1 font-sans text-[14px] text-ink3">/ 5</span>
                </p>
                {[5, 4, 3, 2, 1].map((score) => {
                  const n = fbStats?.byScore?.[String(score)] ?? 0;
                  return (
                    <div key={score} className="flex items-center gap-2">
                      <span className="tnum w-3 font-mono text-[11px] text-ink3">{score}</span>
                      <Progress value={n} max={Math.max(fbStats?.count ?? 1, 1)} tone={score >= 4 ? "bg-teal" : score === 3 ? "bg-amber" : "bg-signal"} />
                      <span className="tnum w-4 text-right font-mono text-[11px] text-ink3">{n}</span>
                    </div>
                  );
                })}
                <p className="text-[11.5px] text-ink3">
                  {fbStats?.negative ?? 0} patient{(fbStats?.negative ?? 0) === 1 ? "" : "s"} scored 2 or below. Those are
                  the calls worth a ring back.
                </p>
              </CardContent>
            </Card>

            <div className="space-y-2">
              {fbQ.isLoading ? (
                <ListSkeleton rows={4} />
              ) : feedback.length === 0 ? (
                <EmptyState
                  icon={Star}
                  title="No feedback yet"
                  description="Mark a visit completed and the AI calls a couple of hours later."
                />
              ) : (
                feedback.map((f) => (
                  <Card key={f.id}>
                    <CardContent className="flex gap-3 p-3.5">
                      <span className={cn("tnum font-display text-[26px] leading-none", SCORE_TONE(f.score))}>
                        {f.score}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-medium">
                          {f.patientName || "Patient"} · {doctorName(f.doctorId)}
                        </p>
                        <p className="mt-0.5 text-[12.5px] text-ink2">{f.comment || "No words, just the score."}</p>
                        <p className="mt-1 font-mono text-[10.5px] text-ink3">
                          {f.channel} · {dayLabel(f.createdAt)} {timeLabel(f.createdAt)}
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                ))
              )}
            </div>
          </div>
        </TabsContent>
      </Tabs>

      <CareSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      <DelayDialog open={delayOpen} onOpenChange={setDelayOpen} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Rows                                                                */
/* ------------------------------------------------------------------ */

function TaskRow({
  task,
  doctorName,
  onRetry,
  onAccept,
  onDecline,
  busy,
}: {
  task: Automation;
  doctorName: string;
  onRetry: () => void;
  onAccept: () => void;
  onDecline: () => void;
  busy: boolean;
}) {
  const meta = TASK_META[task.type];
  const status = TASK_STATUS_META[task.status];
  const Icon = meta?.icon ?? ListChecks;
  const isOffer = task.type === "waitlist_offer" && task.status !== "cancelled" && !["accepted", "declined", "lost", "skipped"].includes(task.outcome ?? "") && Date.parse(String(task.payload.startsAt)) > Date.now();

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center">
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-line bg-surface2 text-ink2">
          <Icon className="h-4 w-4" />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[13px] font-medium">{meta?.label ?? task.type}</p>
            <Badge variant={status.variant}>{status.label}</Badge>
            <span className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-ink3">
              {CHANNEL_LABEL[task.channel] ?? task.channel}
            </span>
          </div>
          <p className="mt-0.5 truncate text-[12px] text-ink2">
            {task.patientName || "Unknown patient"}
            {task.doctorId ? ` · ${doctorName}` : ""}
          </p>
          <p className={cn("mt-1 text-[12px] leading-snug", task.error ? "text-signal" : "text-ink3")}>
            {task.error || task.result || meta?.blurb}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <span className="font-mono text-[10.5px] text-ink3">
            {task.status === "queued" ? `due ${timeLabel(task.dueAt)}` : `${dayLabel(task.updatedAt)} ${timeLabel(task.updatedAt)}`}
          </span>
          {isOffer && (
            <>
              <Button size="sm" variant="outline" onClick={onAccept} disabled={busy}>
                <Check className="h-3.5 w-3.5" /> Book it
              </Button>
              <Button size="sm" variant="ghost" onClick={onDecline} disabled={busy}>
                <X className="h-3.5 w-3.5" /> Pass
              </Button>
            </>
          )}
          {(task.status === "failed") && (
            <Button size="icon-sm" variant="ghost" aria-label="Retry" onClick={onRetry} disabled={busy}>
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function PatientRow({
  apt,
  doctorName,
  onAction,
  busy,
}: {
  apt: Appointment;
  doctorName: string;
  onAction: (action: "reminder-call" | "intake-call" | "payment-link" | "doctor-brief" | "feedback-call") => void;
  busy: boolean;
}) {
  const urgency = apt.triage?.urgency;
  const payment = apt.paymentStatus;
  const completed = apt.status === "completed";

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 p-3.5 lg:flex-row lg:items-center">
        <div className="flex items-center gap-3 lg:w-40 lg:shrink-0">
          <Avatar name={apt.patientName} />
          <div>
            <p className="tnum font-mono text-[12.5px] font-medium">{timeLabel(apt.startsAt)}</p>
            <p className="text-[11px] text-ink3">
              {isSameDay(clinicWallDate(apt.startsAt), clinicWallDate()) ? "Today" : format(clinicWallDate(apt.startsAt), "EEE d MMM")}
            </p>
          </div>
        </div>

        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-medium">{apt.patientName}</p>
          <p className="truncate text-[12px] text-ink3">
            {doctorName} · {apt.reason || apt.triage?.summary || "no reason recorded"}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {urgency && <Badge variant={URGENCY_META[urgency].variant}>{URGENCY_META[urgency].label}</Badge>}
            {payment && payment !== "unpaid" && (
              <Badge variant={PAYMENT_META[payment].variant}>{PAYMENT_META[payment].label}</Badge>
            )}
            {apt.reminderRsvp === "confirmed" && <Badge variant="teal">Confirmed</Badge>}
            {apt.intakeSummary && (
              <span className="inline-flex items-center gap-1 font-mono text-[10.5px] uppercase tracking-[0.1em] text-teal">
                <ClipboardList className="h-3 w-3" /> Intake
              </span>
            )}
            {typeof apt.delayedMinutes === "number" && apt.delayedMinutes > 0 && (
              <span className="inline-flex items-center gap-1 font-mono text-[10.5px] uppercase tracking-[0.1em] text-amber">
                <Timer className="h-3 w-3" /> +{apt.delayedMinutes}m
              </span>
            )}
          </div>
          {apt.intakeSummary && <p className="mt-1.5 truncate text-[11.5px] text-ink3">{apt.intakeSummary}</p>}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            title="Reminder call"
            aria-label="Reminder call"
            disabled={busy || completed}
            onClick={() => onAction("reminder-call")}
          >
            <PhoneCall className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title="Intake call"
            aria-label="Intake call"
            disabled={busy || completed}
            onClick={() => onAction("intake-call")}
          >
            <ClipboardList className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title="Payment link"
            aria-label="Payment link"
            disabled={busy || completed}
            onClick={() => onAction("payment-link")}
          >
            <CreditCard className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title="Brief the doctor"
            aria-label="Brief the doctor"
            disabled={busy || completed}
            onClick={() => onAction("doctor-brief")}
          >
            <MessageSquare className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title="Feedback call"
            aria-label="Feedback call"
            disabled={busy || !completed}
            onClick={() => onAction("feedback-call")}
          >
            <Star className="h-3.5 w-3.5" />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function WaitlistForm({ doctors, onAdded }: { doctors: { id: string; name: string }[]; onAdded: () => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [doctorId, setDoctorId] = useState("any");
  const [urgency, setUrgency] = useState<"routine" | "soon" | "urgent">("routine");
  const [reason, setReason] = useState("");

  const add = useMutation({
    mutationFn: () =>
      addToWaitlist({
        patientName: name.trim(),
        phone: phone.trim(),
        doctorId: doctorId === "any" ? null : doctorId,
        urgency,
        reason: reason.trim(),
      }),
    onSuccess: () => {
      toast.success("Added to the waitlist", { description: "A cancellation will be offered to them first." });
      setName("");
      setPhone("");
      setReason("");
      onAdded();
    },
    onError: (err: Error) => toast.error(err.message || "Could not add that patient."),
  });

  const valid = name.trim().length > 1 && phone.replace(/\D/g, "").length >= 10;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Add to the waitlist</CardTitle>
        <p className="text-[12px] text-ink3">When someone cancels, the AI offers the slot to the first match.</p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="wl-name">Patient</Label>
          <Input id="wl-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="wl-phone">Mobile</Label>
          <Input id="wl-phone" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="10 digit number" />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1.5">
            <Label>Doctor</Label>
            <Select value={doctorId} onValueChange={setDoctorId}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Any doctor</SelectItem>
                {doctors.map((d) => (
                  <SelectItem key={d.id} value={d.id}>
                    {d.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>How soon</Label>
            <Select value={urgency} onValueChange={(v) => setUrgency(v as typeof urgency)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="urgent">Urgent</SelectItem>
                <SelectItem value="soon">See soon</SelectItem>
                <SelectItem value="routine">Routine</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="wl-reason">Reason</Label>
          <Input id="wl-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Fever, follow-up…" />
        </div>
        <Button className="w-full" onClick={() => add.mutate()} disabled={!valid || add.isPending}>
          <Plus className="h-4 w-4" /> {add.isPending ? "Adding…" : "Add to waitlist"}
        </Button>
      </CardContent>
    </Card>
  );
}
