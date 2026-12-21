// NZ calendar maths for buyer emails' estimated delivery. Pure: no requires.
// Works in LOCAL calendar dates (the app runs in NZ). Keys come from getFullYear/getMonth/getDate,
// never toISOString (that is UTC and shifts the date).

const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); // local midnight; JS rolls over month ends
const isWeekend = (d) => d.getDay() === 0 || d.getDay() === 6;

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Matariki public holiday (official dates, Te Papa). Years not listed have no Matariki holiday.
const MATARIKI = new Set([
  '2026-07-10', '2027-06-25', '2028-07-14', '2029-07-06', '2030-06-21', '2031-07-11', '2032-07-02',
  '2033-06-24', '2034-07-07', '2035-06-29', '2036-07-18', '2037-07-10', '2038-06-25', '2039-07-15',
]);

// Easter Sunday, anonymous Gregorian algorithm (Meeus/Jones/Butcher).
function easterSunday(y) {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3 = March, 4 = April
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(y, month - 1, day);
}

// NZ national public holidays for a year, as a Set of 'YYYY-MM-DD'. Regional anniversary days are not included.
const cache = new Map();
function nzHolidays(year) {
  if (cache.has(year)) return cache.get(year);
  const set = new Set();
  const add = (d) => set.add(keyOf(d));

  // A pair of days (New Year's Day + day after; Christmas + Boxing Day). A weekday date is observed on its day.
  // A weekend date is observed on the next weekday that is not already a holiday.
  const pair = (m, d) => {
    const a = new Date(year, m - 1, d);
    const b = new Date(year, m - 1, d + 1);
    for (const x of [a, b]) if (!isWeekend(x)) add(x);
    for (const x of [a, b]) {
      if (!isWeekend(x)) continue;
      let o = b;
      do o = addDays(o, 1);
      while (isWeekend(o) || set.has(keyOf(o)));
      add(o);
    }
  };
  pair(1, 1); // New Year's Day, Day after New Year's
  pair(12, 25); // Christmas Day, Boxing Day

  // A Saturday or Sunday date moves to the Monday after.
  const mondayIfWeekend = (m, d) => {
    const x = new Date(year, m - 1, d);
    const shift = x.getDay() === 6 ? 2 : x.getDay() === 0 ? 1 : 0;
    add(new Date(year, m - 1, d + shift));
  };
  mondayIfWeekend(2, 6); // Waitangi Day
  mondayIfWeekend(4, 25); // ANZAC Day

  const easter = easterSunday(year);
  add(addDays(easter, -2)); // Good Friday
  add(addDays(easter, 1)); // Easter Monday

  const firstMonday = (monthIndex) => new Date(year, monthIndex, 1 + ((1 - new Date(year, monthIndex, 1).getDay() + 7) % 7));
  add(firstMonday(5)); // King's Birthday: first Monday of June
  add(addDays(firstMonday(9), 21)); // Labour Day: fourth Monday of October

  for (const k of MATARIKI) if (k.startsWith(`${year}-`)) set.add(k);

  cache.set(year, set);
  return set;
}

// Mon–Fri and not a holiday.
function isBusinessDay(date) {
  return !isWeekend(date) && !nzHolidays(date.getFullYear()).has(keyOf(date));
}

// The same date if it is a business day, else the next one. Returns local midnight.
function nextBusinessDay(date) {
  let d = startOfDay(date);
  while (!isBusinessDay(d)) d = addDays(d, 1);
  return d;
}

// Moves forward n business days (skipping weekends and holidays). Returns local midnight.
function addBusinessDays(date, n) {
  let d = startOfDay(date);
  let left = n;
  while (left > 0) {
    d = addDays(d, 1);
    if (isBusinessDay(d)) left--;
  }
  return d;
}

// "Wed 23 Dec" (no year, no comma). Built by hand so the output does not depend on the Intl data in the runtime.
const formatDay = (d) => `${WD[d.getDay()]} ${d.getDate()} ${MO[d.getMonth()]}`;

// One date when both are the same day; "Wed 23 – Thu 24 Dec" within one month; "Thu 31 Dec – Mon 4 Jan" across months.
function formatRange(a, b) {
  const [lo, hi] = a.getTime() <= b.getTime() ? [a, b] : [b, a];
  if (keyOf(lo) === keyOf(hi)) return formatDay(lo);
  if (lo.getMonth() === hi.getMonth() && lo.getFullYear() === hi.getFullYear()) {
    return `${WD[lo.getDay()]} ${lo.getDate()} – ${WD[hi.getDay()]} ${hi.getDate()} ${MO[hi.getMonth()]}`;
  }
  return `${formatDay(lo)} – ${formatDay(hi)}`;
}

module.exports = { nzHolidays, isBusinessDay, nextBusinessDay, addBusinessDays, formatDay, formatRange };
