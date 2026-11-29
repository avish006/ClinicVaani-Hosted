import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { http } from "@/lib/http";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export function WorkspaceProvider() {
  const [id, setId] = useState("");
  const q = useQuery({
    queryKey: ["workspace-provider"],
    queryFn: () => http<{ googleClientId: string }>("/api/workspace/config"),
  });
  const save = useMutation({
    mutationFn: () =>
      http("/api/workspace-provider", {
        method: "PUT",
        body: JSON.stringify({ clientId: id.trim() }),
      }),
    onSuccess: () => q.refetch(),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Google sign-in</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        <p>
          {q.data?.googleClientId
            ? "Google sign-in is enabled for clinic registration."
            : "Enable Google sign-in for doctors registering a clinic."}
        </p>
        <p>
          In Google Cloud, create a Web application OAuth client and add this
          dashboard origin to Authorized JavaScript origins:{" "}
          <strong>{location.origin}</strong>.
        </p>
        <label>
          Public client ID
          <Input
            value={id}
            onChange={(e) => setId(e.target.value)}
            placeholder={
              q.data?.googleClientId || "…apps.googleusercontent.com"
            }
          />
        </label>
        <Button
          disabled={!id.trim() || save.isPending}
          onClick={() => save.mutate()}
        >
          Save Google client ID
        </Button>
        {save.error && <p role="alert">{save.error.message}</p>}
      </CardContent>
    </Card>
  );
}
