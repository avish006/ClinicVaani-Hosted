import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { http } from "@/lib/http";

type Status = { email?: string; calendarId: string; lastSync: string | null; error: string };
const path = "/api/integrations/calendar";

export function CalendarConnection() {
  const [id, setId] = useState("");
  const query = useQuery({ queryKey: ["calendar-connection"], queryFn: () => http<Status>(path), refetchInterval: 10000 });
  const action = useMutation({
    mutationFn: (disconnect: boolean) => http<Status>(path, disconnect ? { method: "DELETE" } :
      { method: "PUT", body: JSON.stringify({ calendarId: id.trim() }) }),
    onSuccess: () => query.refetch(),
  });
  const status = query.data;
  return <Card><CardHeader><CardTitle>Google Calendar</CardTitle></CardHeader>
    <CardContent className="space-y-3 text-sm">
      {status?.calendarId ? <>
        <p>Connected to {status.calendarId}</p>
        <p>{status.lastSync ? "Last synced " + new Date(status.lastSync).toLocaleTimeString() : "Waiting for first sync"}</p>
        <p>Disconnecting stops updates and leaves existing events on this calendar.</p>
        <Button variant="outline" disabled={action.isPending} onClick={() => action.mutate(true)}>Disconnect</Button>
      </> : <>
        <p>Sync upcoming clinic bookings, time changes and cancellations to a dedicated Google Calendar. Make booking changes in ClinicVaani.</p>
        {status?.email ? <p>Enable Google Calendar API in your Google Cloud project. Share the calendar with <strong>{status.email}</strong> and select “Make changes to events”. Copy its Calendar ID from Settings → Integrate calendar.</p> :
          <p>Configure the Google service account on the clinic API to connect.</p>}
        <Input aria-label="Google Calendar ID" placeholder="Calendar ID" value={id} onChange={e => setId(e.target.value)} />
        <Button disabled={!status?.email || !id.trim() || action.isPending} onClick={() => action.mutate(false)}>Connect Google Calendar</Button>
      </>}
      {(action.error || query.error || status?.error) && <p role="alert">{action.error?.message || query.error?.message || status?.error}</p>}
    </CardContent></Card>;
}
