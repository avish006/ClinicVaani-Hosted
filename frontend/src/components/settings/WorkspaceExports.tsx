import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { http } from "@/lib/http";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Connection = {
  demo?: boolean;
  email?: string;
  tab: string;
  pairing: string;
  calendarId: string;
  sheetId: string;
  sheetError?: string;
  calendarError?: string;
};
const path = "/api/workspace/exports";
export function WorkspaceExports() {
  const [sheet, setSheet] = useState(""),
    [calendar, setCalendar] = useState("");
  const q = useQuery({
    queryKey: ["workspace-exports"],
    queryFn: () => http<Connection>(path),
    refetchInterval: 30000,
  });
  const connect = useMutation({
    mutationFn: (body: { sheetId: string } | { calendarId: string }) =>
      http<Connection>(path, { method: "PUT", body: JSON.stringify(body) }),
    onSuccess: () => q.refetch(),
  });
  const s = q.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Google Sheets and Calendar</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {q.error && <p role="alert">{q.error.message}</p>}
        {s &&
          (s.email ? (
            <>
              <p>
                Share the destination with <strong>{s.email}</strong>. Give it
                edit access to the Sheet or permission to change calendar
                events.
              </p>
              <p>
                Pairing code: <code className="break-all">{s.pairing}</code>
              </p>
              <label>
                Spreadsheet ID
                <Input
                  value={sheet}
                  onChange={(e) => setSheet(e.target.value)}
                  placeholder={s.sheetId || "Spreadsheet ID"}
                />
              </label>
              <p>
                Create a dedicated tab named <strong>{s.tab}</strong> and paste
                the pairing code into A1. ClinicVaani writes booking updates
                below it.
              </p>
              <Button
                disabled={!sheet.trim() || connect.isPending}
                onClick={() => connect.mutate({ sheetId: sheet.trim() })}
              >
                Connect spreadsheet
              </Button>
              <label>
                Google Calendar ID
                <Input
                  value={calendar}
                  onChange={(e) => setCalendar(e.target.value)}
                  placeholder={s.calendarId || "Calendar ID"}
                />
              </label>
              <p>
                Add the pairing code on its own line in the calendar's
                description, then connect its ID here.
              </p>
              <Button
                disabled={!calendar.trim() || connect.isPending}
                onClick={() => connect.mutate({ calendarId: calendar.trim() })}
              >
                Connect calendar
              </Button>
              {s.sheetId && (
                <p>Spreadsheet connected · {s.sheetError || "Sync active"}</p>
              )}
              {s.calendarId && (
                <p>Calendar connected · {s.calendarError || "Sync active"}</p>
              )}
            </>
          ) : (
            <p>
              {s.demo ? "External connections are disabled in the demo clinic." : "Configure a Google service account on the clinic API to enable workspace sync."}
            </p>
          ))}
        {connect.error && <p role="alert">{connect.error.message}</p>}
      </CardContent>
    </Card>
  );
}
