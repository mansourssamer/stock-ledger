// Recurring expenses (rent, salaries…): each one is a row in app_settings, key 'recurring_expense:<id>',
// holding its details as JSON, so backups keep them (the old app restores app_settings as it is).
// Every month (or week) the app records the expense on its due day, as "to pay": no money leaves an
// account until someone presses Pay. A due expense gets an id made from its day and the recurring
// expense (n<day>rc r<id>), so two phones recording it at the same time make the same row, not two.
// 'through' is the last due day already recorded: deleting one of those expenses never brings it back.
import { all, one, run, ins } from '../localdb.js';
import * as Q from '../queries.js';
import { t } from '../i18n.js';
import { fmtMoney } from '../util.js';
import { refuse, today } from './common.js';

const PREFIX = 'recurring_expense:';
const MAX_CATCH_UP = 120;   // at most this many due days recorded at once (ten years of a monthly one)
const validDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const numOrNull = v => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const iso = d => d.toISOString().slice(0, 10);
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(5))).map(b => (b % 36).toString(36)).join('') + Date.now().toString(36).slice(-3);

function parse(row) {
  try {
    const r = JSON.parse(row.value);
    return r && typeof r === 'object' ? { ...r, id: row.key.slice(PREFIX.length) } : null;
  } catch { return null; }
}
export function recurringList() {
  return all(`SELECT key, value FROM app_settings WHERE key LIKE '${PREFIX}%' ORDER BY key`).map(parse).filter(Boolean)
    .sort((a, b) => String(a.category).localeCompare(String(b.category)));
}
export function recurringGet(id) {
  const row = one(`SELECT key, value FROM app_settings WHERE key = ?`, [PREFIX + id]);
  return row ? parse(row) : null;
}
function save(r) {
  const { id, ...rest } = r;
  const key = PREFIX + id, value = JSON.stringify(rest);
  if (one(`SELECT 1 FROM app_settings WHERE key = ?`, [key])) run(`UPDATE app_settings SET value = ? WHERE key = ?`, [value, key]);
  else ins('app_settings', { key, value });
}

// The due days of one recurring expense after 'after' (exclusive) up to 'upto' (inclusive).
export function dueDays(r, after, upto) {
  const out = [];
  const end = r.end && r.end < upto ? r.end : upto;
  const start = r.start;
  if (!start || start > end) return out;
  if (r.every === 'week') {
    for (let d = new Date(start + 'T00:00:00Z'); out.length <= MAX_CATCH_UP; d.setUTCDate(d.getUTCDate() + 7)) {
      const s = iso(d);
      if (s > end) break;
      if (!after || s > after) out.push(s);
    }
    return out;
  }
  const day = Math.min(Math.max(Math.trunc(Number(r.day) || 1), 1), 31);
  let y = +start.slice(0, 4), m = +start.slice(5, 7) - 1;
  for (let i = 0; i < 1200 && out.length <= MAX_CATCH_UP; i++) {
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const s = iso(new Date(Date.UTC(y, m, Math.min(day, last))));
    if (s > end) break;
    if (s >= start && (!after || s > after)) out.push(s);
    if (++m === 12) { m = 0; y++; }
  }
  return out;
}
export const recurringExpenseId = (rid, day) => `n${day.replace(/-/g, '')}rcr${rid}`;
export const isRecurringExpenseId = id => typeof id === 'string' && /^n\d{8}rcr/.test(id);

// What is due today and not recorded yet: [{r, days, blocked}] (blocked = no exchange rate for a day).
export function recurringPending(upto = today()) {
  const out = [];
  for (const r of recurringList()) {
    if (r.paused) continue;
    const days = dueDays(r, r.through || '', upto);
    if (!days.length) continue;
    const ok = [];
    let blocked = null;
    for (const d of days) { if (Q.rateOn(r.currency_code, d) === null) { blocked = d; break; } ok.push(d); }
    out.push({ r, days: ok, blocked });
  }
  return out;
}
export const recurringNeedsRun = () => recurringPending().some(p => p.days.length);

// Records every due expense (runs inside store.change()); returns how many were recorded.
export function recurringRun(upto = today()) {
  let n = 0;
  for (const { r, days } of recurringPending(upto)) {
    for (const d of days) {
      const id = recurringExpenseId(r.id, d);
      if (!one(`SELECT 1 FROM expenses WHERE id = ?`, [id])) {
        ins('expenses', { id, category: r.category, description: r.description || null, amount: r.amount, currency_code: r.currency_code,
          fx_rate_to_usd: Q.rateOn(r.currency_code, d), expense_date: d });
        n++;
      }
    }
    if (days.length) save({ ...r, through: days[days.length - 1] });
  }
  return n;
}

function values(f, old = {}) {
  const category = String(f.category ?? old.category ?? '').trim();
  if (!category) refuse('Enter a category.');
  const amount = numOrNull(f.amount ?? old.amount);
  if (amount === null || amount <= 0) refuse('Enter the amount, as a number greater than zero.');
  const currency = f.currency_code || old.currency_code || 'GNF';
  if (!one(`SELECT 1 FROM currencies WHERE code = ?`, [currency])) refuse('That currency no longer exists.');
  const every = (f.every || old.every) === 'week' ? 'week' : 'month';
  const start = String(f.start ?? old.start ?? '').trim().slice(0, 10) || today();
  if (!validDay(start)) refuse('That date isn’t valid.');
  const end = String(f.end ?? old.end ?? '').trim().slice(0, 10);
  if (end && !validDay(end)) refuse('That end date isn’t valid.');
  if (end && end < start) refuse('The end date is before the first one.');
  let day = Math.trunc(Number(f.day ?? old.day ?? start.slice(8, 10)));
  if (every === 'month' && (!Number.isFinite(day) || day < 1 || day > 31)) refuse('Enter the day of the month, from 1 to 31.');
  if (every === 'week') day = null;
  return { category, description: String(f.description ?? old.description ?? '').trim(), amount, currency_code: currency, every, day, start, end: end || '',
    paused: f.paused !== undefined ? (f.paused ? 1 : 0) : (old.paused ? 1 : 0) };
}
const recordedPhrase = n => (n ? ' ' + (n === 1 ? t('1 expense already due was recorded, to pay.') : t('{n} expenses already due were recorded, to pay.', { n })) : '');

export function recurringNew(f) {
  const v = values(f);
  const r = { id: newKey(), ...v, through: '' };
  save(r);
  const n = recurringRun();
  return t('Recurring expense saved: {c}, {a} every {e}.', { c: v.category, a: fmtMoney(v.amount, v.currency_code), e: v.every === 'week' ? t('week') : t('month') }) + recordedPhrase(n);
}
export function recurringEdit(id, f) {
  const old = recurringGet(id);
  if (!old) refuse('That recurring expense no longer exists.');
  const v = values(f, old);
  // A new first day moves 'through' back only if nothing was recorded yet; what was recorded stays.
  save({ ...old, ...v, id, through: old.through || '' });
  const n = recurringRun();
  return t('Recurring expense updated — from the next one on.') + recordedPhrase(n);
}
export function recurringDelete(id) {
  if (!recurringGet(id)) refuse('That recurring expense no longer exists.');
  run(`DELETE FROM app_settings WHERE key = ?`, [PREFIX + id]);
  return t('Recurring expense removed. The expenses it already recorded stay.');
}
