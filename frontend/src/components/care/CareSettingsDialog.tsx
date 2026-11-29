import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Settings2 } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/toggles";
import { getCareOverview, getPayments, updateCareSettings } from "@/lib/api";
import { TASK_META } from "@/lib/care";
import type { CareSettings } from "@/types";

const SWITCHES: { key: keyof CareSettings; label: string; hint: string }[] = [
  { key: "enabled", label: "Care automations", hint: "The master switch for everything on this page." },
  { key: "reminderCalls", label: "Reminder calls", hint: "The day before: confirm, reschedule or cancel." },
  { key: "intakeCalls", label: "Pre-visit intake", hint: "Symptoms, allergies and medicines before the visit." },
  { key: "doctorBriefs", label: "Doctor brief", hint: "Two lines to the doctor before the visit." },
  { key: "feedbackCalls", label: "Feedback calls", hint: "After the visit, on a 1 to 5 scale." },
  { key: "waitlistOffers", label: "Waitlist auto-fill", hint: "A cancelled slot goes to the next patient waiting." },
  { key: "recoveryCalls", label: "Missed-call recovery", hint: "Call back, or message a slot, when we miss a call." },
  { key: "advancePayment", label: "Advance payment link", hint: "Send the UPI link that holds the slot." },
];

export function CareSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const overviewQ = useQuery({ queryKey: ["care-overview"], queryFn: getCareOverview, enabled: open });
  const paymentsQ = useQuery({ queryKey: ["payments"], queryFn: getPayments, enabled: open });
  const [draft, setDraft] = useState<CareSettings | null>(null);
  const [upiId, setUpiId] = useState("");
  const [payeeName, setPayeeName] = useState("");
  const [advance, setAdvance] = useState("100");

  useEffect(() => {
    if (!open) { setDraft(null); return; }
    if (!overviewQ.data || !paymentsQ.data || draft) return;
    setDraft(structuredClone(overviewQ.data.settings));

    // The UPI fields live in the clinic's payments block, not in care.
    setUpiId(paymentsQ.data.settings.upiId ?? "");
    setPayeeName(paymentsQ.data.settings.payeeName ?? "");
    setAdvance(String(paymentsQ.data.settings.advanceAmount ?? 100));
  }, [open, overviewQ.data, paymentsQ.data, draft]);

  const save = useMutation({
    mutationFn: () =>
      updateCareSettings({
        care: draft ?? {},
        payments: { upiId, payeeName, advanceAmount: Number(advance) || 0, enabled: Boolean(upiId.trim() || paymentsQ.data?.settings.linkBase) },
      }),
    onSuccess: () => {
      toast.success("Care settings saved");
      qc.invalidateQueries({ queryKey: ["care-overview"] });
      qc.invalidateQueries({ queryKey: ["payments"] });
      onOpenChange(false);
    },
    onError: () => toast.error("Could not save those settings."),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[86vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Settings2 className="h-4 w-4" /> Care settings
          </DialogTitle>
          <DialogDescription>
            What the AI does on its own, and the UPI id it asks patients to pay into.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1 py-1">
          {SWITCHES.map((s) => (
            <div key={s.key} className="flex items-start justify-between gap-4 border-b border-line py-3 last:border-0">
              <div className="min-w-0">
                <p className="text-[13px] font-medium">{s.label}</p>
                <p className="text-[11.5px] leading-snug text-ink3">{s.hint}</p>
              </div>
              <Switch
                checked={Boolean(draft?.[s.key])}
                onCheckedChange={(v) => setDraft((d) => (d ? { ...d, [s.key]: v } : d))}
                aria-label={s.label}
              />
            </div>
          ))}
        </div>

        <div className="mt-2 space-y-3 rounded-md border border-line bg-surface2 p-3">
          <p className="label text-ink3">Advance payment</p>
          <div className="space-y-1.5">
            <Label htmlFor="upi">UPI id</Label>
            <Input id="upi" value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="clinic@okhdfcbank" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="payee">Payee name</Label>
              <Input id="payee" value={payeeName} onChange={(e) => setPayeeName(e.target.value)} placeholder="Clinic name" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="advance">Advance (₹)</Label>
              <Input id="advance" inputMode="numeric" value={advance} onChange={(e) => setAdvance(e.target.value)} />
            </div>
          </div>
          <p className="text-[11.5px] text-ink3">
            Without a UPI id the link is never offered, and the agent is told not to promise one. {TASK_META.payment_link.blurb}
          </p>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !draft || !paymentsQ.data || !Number.isFinite(Number(advance)) || Number(advance) < 0}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
