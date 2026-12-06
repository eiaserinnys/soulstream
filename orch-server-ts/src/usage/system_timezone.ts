const formatters = new Map<string, Intl.DateTimeFormat>();

export function zonedParts(value: Date, timeZone: string): Record<string, string> {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    formatters.set(timeZone, formatter);
  }
  return Object.fromEntries(formatter.formatToParts(value).map(part => [part.type, part.value]));
}

export function zonedDate(value: Date, timeZone: string): string {
  const parts = zonedParts(value, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function offsetAt(value: Date, timeZone: string): number {
  const parts = zonedParts(value, timeZone);
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second))
    - Math.floor(value.getTime() / 1000) * 1000;
}

export function zonedMidnight(day: string, timeZone: string): Date {
  const utc = Date.parse(`${day}T00:00:00.000Z`);
  let instant = utc;
  for (let i = 0; i < 3; i++) instant = utc - offsetAt(new Date(instant), timeZone);
  return new Date(instant);
}

export function zonedIso(value: Date, timeZone: string): string {
  const offset = offsetAt(value, timeZone);
  const shifted = new Date(value.getTime() + offset).toISOString().slice(0, -1);
  const minutes = Math.abs(offset) / 60_000;
  return `${shifted}${offset < 0 ? "-" : "+"}${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}
