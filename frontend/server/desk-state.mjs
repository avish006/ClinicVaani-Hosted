import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { db } from "./state.mjs";

export const actor = new AsyncLocalStorage();
export const rows = kind => Object.entries(db.meta).filter(([key]) => key.startsWith(kind + ":")).map(([,value]) => value);
export function put(kind, row) {
  db.meta[kind + ":" + row.id] = row;
  return row;
}
export function audit(action, subject) {
  put("audit", {id: randomUUID(), time: new Date().toISOString(), actor: actor.getStore() || "System", action, subject});
}
export const closed = (doctorId, start, end) => rows("closure").some(c =>
  (!c.doctorId || c.doctorId === doctorId) && start < Date.parse(c.end) && end > Date.parse(c.start));
