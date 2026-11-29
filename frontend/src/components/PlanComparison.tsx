export const plans = [
  {
    name: "Solo",
    india: "₹2,999",
    us: "$49",
    audience: "For a solo practice",
    features: [
      "1 doctor",
      "200 call minutes per month",
      "Booking and caller FAQs",
      "WhatsApp confirmations",
    ],
  },
  {
    name: "Clinic",
    india: "₹4,999",
    us: "$89",
    audience: "For a shared front desk",
    features: [
      "Up to 3 doctors",
      "500 call minutes per month",
      "Outbound reminders and missed-call recovery",
      "Review queue and agent testing",
    ],
  },
  {
    name: "Group",
    india: "₹9,999",
    us: "$199",
    audience: "For multiple locations",
    features: [
      "Unlimited doctors",
      "Per-location numbers",
      "Staff roles and calendar sync",
      "Priority support and custom usage",
    ],
  },
];

export function PlanComparison() {
  return (
    <div className="grid gap-4 md:grid-cols-3">
      {plans.map((plan) => (
        <article
          key={plan.name}
          className="rounded-xl border border-line bg-surface p-5"
        >
          <h3 className="font-display text-3xl">{plan.name}</h3>
          <p className="mt-1 text-sm text-ink3">{plan.audience}</p>
          <dl className="my-5 grid gap-2 border-y border-line py-4">
            {[
              ["India", plan.india],
              ["United States", plan.us],
            ].map(([region, price]) => (
              <div
                key={region}
                className="flex items-baseline justify-between gap-2"
              >
                <dt className="text-sm">{region}</dt>
                <dd className="text-right">
                  {plan.name === "Group" && <small>from </small>}
                  <strong>{price}</strong>
                  <small> / mo</small>
                </dd>
              </div>
            ))}
          </dl>
          <ul className="space-y-2 text-sm">
            {plan.features.map((feature) => (
              <li key={feature}>· {feature}</li>
            ))}
          </ul>
        </article>
      ))}
    </div>
  );
}
