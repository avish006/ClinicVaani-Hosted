import { USE_LIVE_API } from "./config";
import { addDays, format, isSameDay, subDays } from "date-fns";

// The API uses a fixed clinic offset. Calendar widgets need its wall-clock
// fields even when the receptionist opens the dashboard in another time zone.
let offset = "+05:30";
export function setClinicOffset(value?: string) {
  if (value && /^[+-]\d{2}:\d{2}$/.test(value)) offset = value;
}
export function clinicWallDate(instant: Date | string = new Date()) {
  const date = new Date(instant);
  if (!USE_LIVE_API) return date;
  const minutes = (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4))) * (offset[0] === "-" ? -1 : 1);
  const wall = new Date(date.getTime() + minutes * 60000);
  return new Date(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(), wall.getUTCHours(), wall.getUTCMinutes(), wall.getUTCSeconds());
}
export function clinicInstant(date: string, time: string) {
  return new Date(date + "T" + time + (USE_LIVE_API ? offset : ""));
}

/** "Today" / "Yesterday" / "Tomorrow" / "12 Oct" - short day label. */
export function dayLabel(iso: string): string {
  const d = clinicWallDate(iso);
  const now = clinicWallDate();
  if (isSameDay(d, now)) return "Today";
  if (isSameDay(d, subDays(now, 1))) return "Yesterday";
  if (isSameDay(d, addDays(now, 1))) return "Tomorrow";
  return format(d, "d MMM");
}

/** "4:30 PM" */
export function timeLabel(iso: string): string {
  return format(clinicWallDate(iso), "h:mm a");
}

/** "Wed, 15 Oct · 4:30 PM" */
export function fullDateTime(iso: string): string {
  return format(clinicWallDate(iso), "EEE, d MMM · h:mm a");
}

/** "15 Oct" */
export function shortDate(iso: string): string {
  return format(clinicWallDate(iso), "d MMM");
}
