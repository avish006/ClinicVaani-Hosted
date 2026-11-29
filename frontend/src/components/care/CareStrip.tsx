import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, CreditCard, Star, UserPlus, Zap } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Eyebrow } from "@/components/Stat";
import { getCareOverview } from "@/lib/api";
import { inr } from "@/lib/utils";

/** Four numbers from the care desk, on the Overview page. */
export function CareStrip() {
  const { data } = useQuery({ queryKey: ["care-overview"], queryFn: getCareOverview });

  const items = [
    {
      icon: Zap,
      label: "Urgent today",
      value: String(data?.triage.urgentToday ?? 0),
      hint: "sorted by the agent, not diagnosed",
    },
    {
      icon: UserPlus,
      label: "Waiting for a slot",
      value: String(data?.waitlist.waiting ?? 0),
      hint: `${data?.waitlist.filled ?? 0} filled from the waitlist`,
    },
    {
      icon: CreditCard,
      label: "Advance collected",
      value: inr(data?.payments.collected ?? 0),
      hint: `${data?.payments.claimedCount ?? 0} claimed, waiting to be checked`,
    },
    {
      icon: Star,
      label: "Visit rating",
      value: data?.feedback.count ? `${data.feedback.average}/5` : "—",
      hint: `${data?.feedback.count ?? 0} answers, ${data?.feedback.low ?? 0} unhappy`,
    },
  ];

  return (
    <Card className="mt-3">
      <CardContent className="p-0">
        <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center">
          <div className="grid flex-1 gap-4 sm:grid-cols-4">
            {items.map((it) => (
              <div key={it.label} className="min-w-0">
                <Eyebrow className="flex items-center gap-1.5">
                  <it.icon className="h-3 w-3" /> {it.label}
                </Eyebrow>
                <p className="tnum mt-1.5 text-[20px] font-semibold tracking-tight">{it.value}</p>
                <p className="truncate text-[11px] text-ink3">{it.hint}</p>
              </div>
            ))}
          </div>
          <Link
            to="/app/care"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line px-3 py-2 text-[12.5px] font-medium text-ink2 transition-colors hover:bg-surface2 hover:text-ink"
          >
            Care desk <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}
