/**
 * Human-friendly time parsing & formatting for Ordo (ported from timeparse.py).
 * Storage format: UTC ISO-8601 "YYYY-MM-DDTHH:MM:SSZ" (string-sortable).
 */

export class TimeParseError extends Error {}

const UNITS: Record<string, number> = {
  m: 60, min: 60, mins: 60, minute: 60, minutes: 60,
  h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600,
  d: 86400, day: 86400, days: 86400,
  w: 604800, week: 604800, weeks: 604800,
  mo: 2592000, month: 2592000, months: 2592000,
};

const DUR_RE = /^(?:in\s+|from\s+now\s+)?\+?(\d+)\s*([a-zа-я]+)$/i;
const CLOCK_RE = /^(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?$/;

const DAYS: Record<string, number> = {
  today: 0, tomorrow: 1, yesterday: -1,
  'сегодня': 0, 'завтра': 1, 'вчера': -1,
};

const WEEKDAYS: Record<string, number> = {
  mon: 0, monday: 0, 'пн': 0,
  tue: 1, tues: 1, tuesday: 1, 'вт': 1,
  wed: 2, wednesday: 2, 'ср': 2,
  thu: 3, thur: 3, thurs: 3, thursday: 3, 'чт': 3,
  fri: 4, friday: 4, 'пт': 4,
  sat: 5, saturday: 5, 'сб': 5,
  sun: 6, sunday: 6, 'вс': 6,
};

export function nowUtc(): Date {
  return new Date(Math.floor(Date.now() / 1000) * 1000);
}

export function toStorage(d: Date | string | null | undefined): string | null {
  if (d === null || d === undefined) return null;
  if (typeof d === 'string') return d;
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function fromStorage(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

interface ZonedParts {
  year: number; month: number; day: number;
  hour: number; minute: number; second: number; weekday: number;
}

export function zonedParts(date: Date, tz: string): ZonedParts {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    weekday: 'short',
  });
  const parts: Record<string, string> = {};
  for (const p of dtf.formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  const hour = Number(parts.hour) % 24;
  const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: wdMap[parts.weekday] ?? 0,
  };
}

function tzOffsetMs(date: Date, tz: string): number {
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Convert a wall-clock time in `tz` to a real UTC Date. */
export function zonedToUtc(
  year: number, month: number, day: number,
  hour: number, minute: number, second: number, tz: string,
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  let offset = tzOffsetMs(new Date(guess), tz);
  let ts = guess - offset;
  offset = tzOffsetMs(new Date(ts), tz);
  ts = guess - offset;
  return new Date(ts);
}

export function parseDuration(text: string): number {
  const m = DUR_RE.exec(text.trim());
  if (!m) throw new TimeParseError(`not a duration: ${JSON.stringify(text)}`);
  const unit = m[2].toLowerCase();
  if (!(unit in UNITS)) throw new TimeParseError(`unknown time unit: ${JSON.stringify(unit)}`);
  return Number(m[1]) * UNITS[unit];
}

function parseClock(text: string): [number, number, number] | null {
  const m = CLOCK_RE.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2] ?? 0);
  const s = Number(m[3] ?? 0);
  if (h > 23 || mi > 59 || s > 59) return null;
  return [h, mi, s];
}

function parseDate(text: string): [number, number, number] | null {
  const raw = text.trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(raw);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (validDate(y, mo, d)) return [y, mo, d];
  }
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(raw);
  if (m) {
    const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
    if (validDate(y, mo, d)) return [y, mo, d];
  }
  return null;
}

function validDate(y: number, mo: number, d: number): boolean {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function combine(
  y: number, mo: number, d: number,
  clock: [number, number, number] | null,
  dueTime: string, tz: string,
): Date {
  const c = clock ?? parseClock(dueTime) ?? [18, 0, 0];
  return zonedToUtc(y, mo, d, c[0], c[1], c[2], tz);
}

function addDays(y: number, mo: number, d: number, days: number): [number, number, number] {
  const dt = new Date(Date.UTC(y, mo - 1, d + days));
  return [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
}

export interface ParseWhenOptions {
  now?: Date;
  dueTime?: string;
  tz?: string;
}

/** Parse a deadline string into a UTC Date. Returns null for empty input. */
export function parseWhen(
  text: string | null | undefined,
  opts: ParseWhenOptions = {},
): Date | null {
  if (text === null || text === undefined) return null;
  const raw = String(text).trim();
  if (!raw) return null;

  const now = opts.now ?? nowUtc();
  const tz = opts.tz ?? 'Europe/Moscow';
  const dueTime = opts.dueTime ?? '18:00';
  const local = zonedParts(now, tz);
  const low = raw.toLowerCase();

  if (low === 'now' || low === 'сейчас') return now;

  const clock = parseClock(low);
  if (clock) {
    return zonedToUtc(local.year, local.month, local.day, clock[0], clock[1], clock[2], tz);
  }

  try {
    return new Date(now.getTime() + parseDuration(low) * 1000);
  } catch {
    // not a duration
  }

  const space = raw.indexOf(' ');
  const head = space === -1 ? raw : raw.slice(0, space);
  const tail = space === -1 ? '' : raw.slice(space + 1).trim();
  const headKey = head.toLowerCase();

  if (headKey in DAYS) {
    const [y, mo, d] = addDays(local.year, local.month, local.day, DAYS[headKey]);
    return combine(y, mo, d, tail ? parseClock(tail) : null, dueTime, tz);
  }

  if (headKey in WEEKDAYS && (!tail || parseClock(tail))) {
    const ahead = ((WEEKDAYS[headKey] - local.weekday) % 7 + 7) % 7 || 7;
    const [y, mo, d] = addDays(local.year, local.month, local.day, ahead);
    return combine(y, mo, d, tail ? parseClock(tail) : null, dueTime, tz);
  }

  for (const sep of ['T', ' ']) {
    const idx = raw.indexOf(sep);
    if (idx !== -1) {
      const day = parseDate(raw.slice(0, idx));
      const c = parseClock(raw.slice(idx + 1));
      if (day && c) return combine(day[0], day[1], day[2], c, dueTime, tz);
    }
  }

  const day = parseDate(raw);
  if (day) return combine(day[0], day[1], day[2], null, dueTime, tz);

  // ISO timestamp with explicit offset/Z
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) {
    const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(raw);
    const parsed = new Date(hasZone ? raw : `${raw}Z`);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }

  throw new TimeParseError(
    `Не понимаю срок ${JSON.stringify(text)} (примеры: 2027-01-10, 3d, tomorrow 18:00, friday)`,
  );
}

export function formatLocal(date: Date | string | null | undefined, tz: string, withTime = true): string {
  const d = typeof date === 'string' ? fromStorage(date) : date;
  if (!d) return '—';
  const p = zonedParts(d, tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  return withTime ? `${day} ${pad(p.hour)}:${pad(p.minute)}` : day;
}

export function humanize(due: Date | null, now: Date = nowUtc()): string {
  if (!due) return '—';
  const seconds = (due.getTime() - now.getTime()) / 1000;
  const sign = seconds >= 0 ? 1 : -1;
  const mag = Math.abs(seconds);
  let amount: string;
  if (mag < 90) amount = `${Math.round(mag)} с`;
  else if (mag < 5400) amount = `${Math.round(mag / 60)} мин`;
  else if (mag < 36 * 3600) amount = `${Math.round(mag / 3600)} ч`;
  else amount = `${Math.round(mag / 86400)} дн`;
  return sign >= 0 ? `через ${amount}` : `просрочено на ${amount}`;
}
