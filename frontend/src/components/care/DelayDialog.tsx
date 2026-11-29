import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Timer } from "lucide-react";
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
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { careAction, getAppointments, getDoctors } from "@/lib/api";
import { clinicWallDate } from "@/lib/datetime";
import type { Doctor } from "@/types";

const DELAYS = ["15", "30", "45", "60"];

/**
 * "The doctor is running 30 minutes late" — one tap, and every affected
 * patient hears it. The appointment keeps its time; the patient is told the
 * new one.
 */
export function DelayDialog({
  open,
  onOpenChange,
  doctor,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  doctor?: Doctor | null;
}) {
  const qc = useQueryClient();
  const [doctorId, setDoctorId] = useState("");
  const [minutes, setMinutes] = useState("30");
  const [scope, setScope] = useState<"today" | "all">("today");

  const doctorsQ = useQuery({ queryKey: ["doctors"], queryFn: getDoctors, enabled: open });
  const apptsQ = useQuery({ queryKey: ["appointments"], queryFn: () => getAppointments(), enabled: open });

  useEffect(() => {
    if (!open) return;
    setDoctorId(doctor?.id ?? "");
    setMinutes("30");
    setScope("today");
  }, [open, doctor]);

  const doctors = doctorsQ.data ?? [];
  const affected = (apptsQ.data ?? []).filter((a) => {
    if (a.status === "cancelled" || a.status === "completed") return false;
    if (doctorId && a.doctorId !== doctorId) return false;
    if (new Date(a.startsAt).getTime() <= Date.now()) return false;
    if (scope === "today") return clinicWallDate(a.startsAt).toDateString() === clinicWallDate().toDateString();
    return true;
  });

  const send = useMutation({
    mutationFn: () =>
      careAction({ action: "delay-broadcast", doctorId, minutes: Number(minutes), only: scope }),
    onSuccess: (res) => {
      if (!res.ok) {
        toast.error(res.error ?? "Could not reach those patients.");
        return;
      }
      const delivered = res.delivered ?? 0;
      const affected = res.affected ?? 0;
      const message = affected ? `${delivered} of ${affected} patients notified` : "No upcoming patients in this period";
      if (delivered < affected) toast.error(message, { description: "Check the delivery results in the Care desk." });
      else toast.success(message);
      qc.invalidateQueries({ queryKey: ["automations"] });
      qc.invalidateQueries({ queryKey: ["care-overview"] });
      qc.invalidateQueries({ queryKey: ["appointments"] });
      onOpenChange(false);
    },
    onError: () => toast.error("Could not send the delay messages."),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Timer className="h-4 w-4" /> Doctor running late
          </DialogTitle>
          <DialogDescription>
            Every affected patient gets a message with the new time. The appointment itself is not moved.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label>Doctor</Label>
            <Select value={doctorId} onValueChange={setDoctorId}>
              <SelectTrigger>
                <SelectValue placeholder="Choose a doctor" />
              </SelectTrigger>
              <SelectContent>
                {doctors.map((d) => (
                  <SelectItem key={d.id} value={d.id}>
                    {d.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Late by</Label>
              <Select value={minutes} onValueChange={setMinutes}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DELAYS.map((m) => (
                    <SelectItem key={m} value={m}>
                      {m} minutes
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Patients</Label>
              <Select value={scope} onValueChange={(v) => setScope(v as "today" | "all")}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="today">Today only</SelectItem>
                  <SelectItem value="all">Every upcoming visit</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <p className="rounded-md border border-line bg-surface2 px-3 py-2 text-[12.5px] text-ink2">
            {affected.length === 0
              ? "Nobody is booked with this doctor in that window."
              : `${affected.length} patient${affected.length === 1 ? "" : "s"} will be told: "the doctor is ${minutes} minutes late, your appointment is now at the new time".`}
          </p>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => send.mutate()} disabled={!doctorId || affected.length === 0 || send.isPending}>
            {send.isPending ? "Sending…" : `Notify ${affected.length || ""}`.trim()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
