// ---------------------------------------------------------------------------
// The in-memory working copy of the clinic's data.
//
// Every route reads and writes this object synchronously, which is what makes
// the double-booking guard atomic: Node runs one handler at a time between
// awaits, so "check the slot, then write the row" cannot interleave. The store
// (store/*.mjs) persists changes to Google Sheets or a JSON file afterwards and
// loads this object on startup.
// ---------------------------------------------------------------------------

export const db = {
  clinic: null,
  doctors: [],
  calls: [],
  appointments: [],
  knowledge: [],
  liveCalls: [],
  campaigns: [],
  usage: {},
  onboarding: [],
  savedViews: [],
  /** Care: the outbound AI work, the people waiting, money and answers. */
  automations: [],
  waitlist: [],
  payments: [],
  feedback: [],
  intakes: [],
  /** Small key/value settings: bolnaAgentId, onboarding overrides, reminder log. */
  meta: {},
};

const DEFAULTS = {
  doctors: [],
  calls: [],
  appointments: [],
  knowledge: [],
  liveCalls: [],
  campaigns: [],
  usage: {},
  onboarding: [],
  savedViews: [],
  automations: [],
  waitlist: [],
  payments: [],
  feedback: [],
  intakes: [],
  meta: {},
};

/** Upgrade the active receptionist settings of clinics saved under the former brand. */
export function upgradeAgentBrand(clinic) {
  if (!clinic) return false;
  let changed = false;
  const rename = (value) => value.replace(/\bdhwani\b/gi, "ClinicVaani").replace(/ध्वनि/g, "क्लिनिकवाणी");
  for (const owner of [clinic, clinic.agent]) {
    if (typeof owner?.greeting !== "string") continue;
    // A practice may have its own name in the welcome message.
    const updated = clinic.name
      ? owner.greeting.split(clinic.name).map(rename).join(clinic.name)
      : rename(owner.greeting);
    if (updated !== owner.greeting) {
      owner.greeting = updated;
      changed = true;
    }
  }
  if (/^(?:dhwani|ध्वनि)$/i.test(String(clinic.agent?.name ?? "").trim())) {
    clinic.agent.name = "ClinicVaani";
    changed = true;
  }
  return changed;
}

/** Replaces the working copy, keeping defaults for anything missing. */
export function replaceDb(data) {
  for (const key of Object.keys(db)) {
    if (data[key] !== undefined) db[key] = data[key];
    else if (key !== "clinic") db[key] = structuredClone(DEFAULTS[key]);
  }
}
