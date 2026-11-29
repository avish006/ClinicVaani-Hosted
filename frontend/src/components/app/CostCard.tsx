import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getCostSummary } from "@/lib/api";

/**
 * What the agent costs to run, beside what the clinic pays a person.
 *
 * Shows "not configured" rather than ₹0 until the rates are set from real
 * provider invoices. A cost panel reading zero is a claim nobody meant to
 * make, and it is the fastest way to lose a reader who knows the pricing.
 */
export function CostCard() {
  const costQ = useQuery({ queryKey: ["cost-summary"], queryFn: () => getCostSummary(30) });
  const cost = costQ.data;

  const rupees = (n: number) => "₹" + n.toLocaleString("en-IN");

  return (
    <Card>
      <CardHeader>
        <CardTitle>What the agent costs</CardTitle>
        <p className="text-[12px] text-ink3">
          {cost ? `${cost.calls} connected calls in the last ${cost.days} days` : "Last 30 days"}
        </p>
      </CardHeader>
      <CardContent>
        {costQ.isLoading && <Skeleton className="h-[120px] w-full" />}

        {cost && !cost.configured && (
          <div className="rounded-lg border border-dashed border-line p-4">
            <p className="text-[13px] text-ink2">Rates are not configured, so there is no figure to show.</p>
            <p className="mt-2 text-[12px] text-ink3">{cost.note}</p>
            {cost.meanCallSec > 0 && (
              <p className="mt-3 text-[12px] text-ink3">
                Mean connected call is{" "}
                <span className="tnum font-mono text-ink2">{cost.meanCallSec}s</span>, so the figure
                will follow as soon as a per-minute rate is set.
              </p>
            )}
          </div>
        )}

        {cost?.configured && (
          <>
            <div className="flex items-baseline gap-2">
              <span className="tnum font-display text-4xl leading-none">
                {rupees(cost.perCallInr ?? 0)}
              </span>
              <span className="label text-ink3">per call</span>
            </div>

            <ul className="mt-5 space-y-2 text-[12.5px]">
              <li className="flex items-center justify-between">
                <span>Mean call length</span>
                <span className="tnum font-mono text-ink2">{cost.meanCallSec}s</span>
              </li>
              <li className="flex items-center justify-between">
                <span>Last {cost.days} days</span>
                <span className="tnum font-mono text-ink2">{rupees(cost.periodInr ?? 0)}</span>
              </li>
              <li className="flex items-center justify-between">
                <span>Projected monthly</span>
                <span className="tnum font-mono text-ink2">
                  {rupees(cost.monthlyProjectionInr ?? 0)}
                </span>
              </li>
              {cost.receptionistMonthlyInr != null && (
                <li className="flex items-center justify-between border-t border-line pt-2">
                  <span className="text-ink3">A receptionist, monthly</span>
                  <span className="tnum font-mono text-ink3">
                    {rupees(cost.receptionistMonthlyInr)}
                  </span>
                </li>
              )}
            </ul>

            {cost.savingVsReceptionistInr != null && (
              <p className="mt-4 text-[12px] text-ink3">
                {cost.savingVsReceptionistInr > 0
                  ? `About ${rupees(cost.savingVsReceptionistInr)} a month less than a receptionist, on this volume.`
                  : `About ${rupees(Math.abs(cost.savingVsReceptionistInr))} a month more than a receptionist, on this volume.`}{" "}
                The agent also answers at night, and two callers at once.
              </p>
            )}

            <p className="mt-3 text-[11.5px] text-ink3">
              Projected from this window's call volume, not from a forecast.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
