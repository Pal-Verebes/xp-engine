// Shared by the gates of main-points: reads the month's figure tables and judges
// the note. Nothing here writes a file of the person's.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { join, relative } from 'node:path';

export const root = process.cwd();
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const ABBR = MONTHS.map(m => m.slice(0, 3).toLowerCase());

export const shift = (month, by) => {
  const [y, m] = month.split('-').map(Number);
  const n = (y * 12 + (m - 1)) + by;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
};
export const longName = month => `${MONTHS[Number(month.split('-')[1]) - 1]} ${month.split('-')[0]}`;
const key = s => s.toLowerCase().replace(/[^a-z0-9%()-]/g, '');
const norm = s => s.replace(/\s+/g, ' ').trim();

export function readCsv(path) {
  const text = fs.readFileSync(path, 'utf-8').replace(/\r\n/g, '\n');
  const rows = [[]]; let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { rows[rows.length - 1].push(cell); cell = ''; }
    else if (c === '\n') { rows[rows.length - 1].push(cell); cell = ''; rows.push([]); }
    else cell += c;
  }
  rows[rows.length - 1].push(cell);
  return rows;
}

// The figure files carry no fixed number: a table is found by its first line.
export function tableFile(dir, n) {
  const names = fs.readdirSync(dir).filter(f => f.endsWith('.csv')).sort();
  for (const name of names) {
    const first = fs.readFileSync(join(dir, name), 'utf-8').split('\n')[0];
    if (new RegExp(`^"?\\s*Table ${n}\\s*:`).test(first)) return join(dir, name);
  }
  throw new Error(`no file in ${dir} begins with "Table ${n}:"`);
}

const num = s => {
  const t = norm(s);
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null;
};

// Table 1: one row a month, the twelve months to M; the rates by column heading.
export function table1(dir) {
  const rows = readCsv(tableFile(dir, 1));
  const want = { cpih12: 'cpih12-monthrate', cpih1: 'cpih1-monthrate', cpi12: 'cpi12-monthrate', cpi1: 'cpi1-monthrate' };
  let head = -1, col = {};
  for (let i = 0; i < rows.length && head < 0; i++) {
    const keys = rows[i].map(key);
    const found = {};
    for (const [k, pat] of Object.entries(want)) {
      const j = keys.findIndex(c => c.startsWith(pat));
      if (j >= 0) found[k] = j;
    }
    if (Object.keys(found).length === 4) { head = i; col = found; }
  }
  if (head < 0) throw new Error(`Table 1 in ${dir}: no row holds all four rate headings`);
  const out = {}; let year = null;
  for (const row of rows.slice(head + 1)) {
    if (norm(row[0] ?? '')) year = norm(row[0]);
    const m = ABBR.indexOf(norm(row[1] ?? '').slice(0, 3).toLowerCase());
    if (m < 0 || !year) continue;
    const month = `${year}-${String(m + 1).padStart(2, '0')}`;
    out[month] = Object.fromEntries(Object.entries(col).map(([k, j]) => [k, num(row[j] ?? '')]));
  }
  return out;
}

// Tables 2 and 3: two heading rows, the rate kind above and the month below.
export function byDivision(dir, n) {
  const rows = readCsv(tableFile(dir, n));
  let kindRow = -1, monthRow = -1;
  for (let i = 0; i < rows.length && monthRow < 0; i++) {
    const hits = rows[i].filter(c => /^[A-Za-z]+ \d{4}$/.test(norm(c))).length;
    if (hits >= 2) { monthRow = i; kindRow = i - 1; }
  }
  if (monthRow < 1) throw new Error(`Table ${n} in ${dir}: no row of month headings`);
  const cols = [];
  let kind = null;
  for (let j = 0; j < rows[monthRow].length; j++) {
    const k = key(rows[kindRow][j] ?? '');
    if (k.includes('12-monthrate')) kind = '12m';
    else if (k.includes('1-monthrate')) kind = '1m';
    const label = norm(rows[monthRow][j] ?? '');
    const m = ABBR.indexOf(label.split(' ')[0].slice(0, 3).toLowerCase());
    if (m < 0 || !/^[A-Za-z]+ \d{4}$/.test(label) || !kind) continue;
    cols.push({ j, kind, month: `${label.split(' ')[1]}-${String(m + 1).padStart(2, '0')}` });
  }
  const out = [];
  for (const row of rows.slice(monthRow + 1)) {
    const label = norm(row[0] ?? '');
    if (!label) continue;
    const rates = {};
    for (const c of cols) rates[`${c.kind} ${c.month}`] = num(row[c.j] ?? '');
    out.push({ label, key: key(label), rates });
  }
  return out;
}

const pick = (rows, dir, n, match, what) => {
  const row = rows.find(r => match(r.key));
  if (!row) throw new Error(`Table ${n} in ${dir}: no row for ${what}`);
  return row;
};

// The figures every bullet must hold, taken from the month's own tables.
export function figures(dir, month) {
  const prev = shift(month, -1), year = shift(month, -12);
  const t1 = table1(dir);
  for (const m of [month, prev, year]) if (!t1[m]) throw new Error(`Table 1 in ${dir} has no row for ${longName(m)}`);
  const side = n => {
    const rows = byDivision(dir, n);
    const core = pick(rows, dir, n, k => k.includes(n === 2 ? '(corecpih)' : '(corecpi)'), 'core');
    const goods = pick(rows, dir, n, k => k === 'allgoods', '"All goods"');
    const services = pick(rows, dir, n, k => k === 'allservices', '"All services"');
    const at = (r, m) => {
      const v = r.rates[`12m ${m}`];
      if (v === null || v === undefined) throw new Error(`Table ${n} in ${dir}: no 12-month rate for "${r.label}" at ${longName(m)}`);
      return v;
    };
    return { core: [at(core, prev), at(core, month)], goods: [at(goods, prev), at(goods, month)], services: [at(services, prev), at(services, month)] };
  };
  return {
    month, prev, year, t1, cpih: side(2), cpi: side(3),
    bullets: {
      1: [t1[month].cpih12, t1[prev].cpih12],
      2: [t1[month].cpih1, t1[year].cpih1],
      3: [t1[month].cpi12, t1[prev].cpi12],
      4: [t1[month].cpi1, t1[year].cpi1],
    },
  };
}

// Every label word of the month's figures, for the one claim of bullet 5.
export function categoryWords(dir) {
  const stop = new Set(['rate', 'rates', 'month', 'months', 'annual', 'monthly', 'index', 'items', 'inflation', 'table', 'figure', 'source', 'consumer', 'prices', 'price', 'which', 'from', 'with', 'national', 'statistics', 'office', 'cpih', 'cpi', 'contribution', 'contributions', 'percentage', 'points', 'change', 'division', 'divisions', 'united', 'kingdom', 'owner', 'occupiers', 'costs', 'exc', 'excluding', 'tobacco', 'energy']);
  const words = new Set();
  for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.csv'))) {
    for (const row of readCsv(join(dir, name))) {
      for (const cell of row) {
        if (num(cell) !== null) continue;
        for (const w of norm(cell).toLowerCase().split(/[^a-z]+/)) {
          if (w.length >= 4 && !stop.has(w)) words.add(w);
        }
      }
    }
  }
  return words;
}

export const pct = v => `${Math.abs(v).toFixed(1)}%`;
const found = text => [...text.matchAll(/(-?\d+(?:\.\d+)?)\s*%/g)].map(m => `${Math.abs(Number(m[1])).toFixed(1)}%`);

const UP = /\b(rose|risen|increased|climbed|rising|up)\b/i;
const DOWN = /\b(fell|fallen|slowed|eased|dropped|decreased|declined|down)\b/i;

// What the words say about the two figures they join must be what the figures say.
function direction(text, n, pair, faults, pairs) {
  const head = text.split(';')[0];
  const [now, before] = pair;
  if (/\bup from\b/i.test(head) && !(now > before)) faults.push(`bullet ${n}: says "up from" but ${pct(before)} to ${pct(now)} is not a rise`);
  if (/\bdown from\b/i.test(head) && !(now < before)) faults.push(`bullet ${n}: says "down from" but ${pct(before)} to ${pct(now)} is not a fall`);
  if (/\b(unchanged|the same rate|remained|no change)\b/i.test(head) && now !== before) {
    faults.push(`bullet ${n}: says unchanged but the rate went ${pct(before)} to ${pct(now)}`);
  }
  for (const m of text.matchAll(/\b(rose|risen|increased|climbed|fell|slowed|eased|dropped|decreased|declined)\b[^.;]{0,40}?from (-?\d+(?:\.\d+)?)% to (-?\d+(?:\.\d+)?)%/gi)) {
    const a = Number(m[2]), b = Number(m[3]), word = m[1];
    if (UP.test(word) && !(b > a)) faults.push(`bullet ${n}: "${word} from ${m[2]}% to ${m[3]}%" is not a rise`);
    if (DOWN.test(word) && !(b < a)) faults.push(`bullet ${n}: "${word} from ${m[2]}% to ${m[3]}%" is not a fall`);
  }
  for (const m of text.matchAll(/\b(unchanged|remained|steady)\b[^.;]{0,20}?at (-?\d+(?:\.\d+)?)%/gi)) {
    const v = `${Math.abs(Number(m[2])).toFixed(1)}%`;
    if (pairs && !pairs.some(([a, b]) => a === b && pct(a) === v)) {
      faults.push(`bullet ${n}: "${m[0].trim()}" but no rate of this bullet stands at ${v} in both months`);
    }
  }
}

// One figure of the note's own: the bullets hold the month's figures and no others.
function numbers(text, n, expect, faults, head) {
  const want = new Set(expect.map(v => pct(v)));
  const have = found(text);
  const stray = [...new Set(have.filter(v => !want.has(v)))];
  if (stray.length) faults.push(`bullet ${n}: ${stray.join(', ')} is in no figure this bullet reports (the figures are ${[...want].join(', ')})`);
  const missing = [...want].filter(v => v !== '0.0%' && !have.includes(v));
  if (missing.length) faults.push(`bullet ${n}: does not report ${missing.join(', ')}`);
  // Every past note names the month's own rate first; a 0.0 may go unwritten.
  if (head !== undefined && head !== 0 && have.length && have[0] !== pct(head)) {
    faults.push(`bullet ${n}: the first figure it gives is ${have[0]}, and this month's own rate is ${pct(head)}`);
  }
}

// Bullets 6 and 7 report three rates; where a clause names one of them by the word
// the past notes use, its figures are that rate's and no other's.
function clauses(text, n, rates, faults) {
  for (const clause of text.split(/;|,\s*(?:while|and)\b|\.\s/)) {
    const names = Object.keys(rates).filter(k => new RegExp(`\\b${k}\\b`, 'i').test(clause));
    if (names.length !== 1) continue;
    const [prev, now] = rates[names[0]];
    const want = new Set([pct(prev), pct(now)]);
    const have = found(clause);
    const stray = [...new Set(have.filter(v => !want.has(v)))];
    if (stray.length) {
      faults.push(`bullet ${n}: the ${names[0]} annual rate went ${pct(prev)} to ${pct(now)}, and this clause gives ${stray.join(', ')}: "${clause.trim().slice(0, 70)}"`);
    }
  }
}

export function checkNote(dir, month, notePath, exceptions = []) {
  const faults = [];
  const where = relative(root, notePath) || notePath;
  if (!fs.existsSync(notePath)) return [`${where} is not there`];
  const lines = fs.readFileSync(notePath, 'utf-8').split('\n');
  const want = `# Main points, ${longName(month)}`;
  if (lines[0] !== want) faults.push(`${where}: the first line is "${lines[0]}", not "${want}"`);
  const bullets = lines.filter(l => l.startsWith('- '));
  const other = lines.slice(1).filter(l => l.trim() && !l.startsWith('- '));
  if (bullets.length !== 7) faults.push(`${where}: ${bullets.length} lines begin with "- ", not 7`);
  if (other.length) faults.push(`${where}: the line "${other[0].slice(0, 60)}" is neither the heading nor a bullet`);
  if (faults.length) return faults;

  const f = figures(dir, month);
  for (const n of [1, 2, 3, 4]) numbers(bullets[n - 1], n, f.bullets[n], faults, f.bullets[n][0]);
  const six = s => [...s.core, ...s.goods, ...s.services];
  numbers(bullets[5], 6, six(f.cpih), faults, f.cpih.core[1]);
  numbers(bullets[6], 7, six(f.cpi), faults, f.cpi.core[1]);
  clauses(bullets[5], 6, { goods: f.cpih.goods, services: f.cpih.services }, faults);
  clauses(bullets[6], 7, { goods: f.cpi.goods, services: f.cpi.services }, faults);

  direction(bullets[0], 1, f.bullets[1], faults);
  direction(bullets[2], 3, f.bullets[3], faults);
  const pairs = s => [s.core, s.goods, s.services].map(([a, b]) => [a, b]);
  direction(bullets[5], 6, [f.cpih.core[1], f.cpih.core[0]], faults, pairs(f.cpih));
  direction(bullets[6], 7, [f.cpi.core[1], f.cpi.core[0]], faults, pairs(f.cpi));

  const five = bullets[4];
  if (!/contribut/i.test(five)) faults.push('bullet 5: says nothing of a contribution');
  if (!/monthly change|annual rate/i.test(five)) faults.push('bullet 5: does not say what the contribution was to (the monthly change in the annual rate)');
  if (!exceptions.some(e => /categor/i.test(e))) {
    const words = categoryWords(dir);
    const named = norm(five).toLowerCase().split(/[^a-z]+/).filter(w => words.has(w));
    if (!named.length) faults.push(`bullet 5: names no category that occurs in ${relative(root, dir) || dir}/ (write a line "exception: category ..." in the notes to keep it)`);
  }
  return faults;
}

export function git(...args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf-8', maxBuffer: 2 ** 28 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

const MINE = p => p.startsWith('xp-run/') || p.startsWith('.xp-engine/') || p.startsWith('.xp/');

// What the run has changed of the person's folder, since the copy was made.
export function changed() {
  const base = git('rev-list', '--max-parents=0', 'HEAD').trim().split('\n')[0];
  const out = new Set();
  for (const p of git('diff', '--name-only', '--no-renames', base).split('\n')) if (p && !MINE(p)) out.add(p);
  for (const p of git('ls-files', '--others', '--exclude-standard').split('\n')) if (p && !MINE(p)) out.add(p);
  return [...out].sort();
}

// The month a run is for: the one line of its input.
export function month() {
  const name = process.env.BRIEF_NAME;
  if (!name) throw new Error('BRIEF_NAME is not set');
  const dir = join(root, 'xp-run', 'in');
  const file = fs.existsSync(dir) && fs.readdirSync(dir).find(f => f.replace(/\.[^.]*$/, '') === name);
  if (!file) throw new Error(`no input named ${name} in xp-run/in/`);
  const text = fs.readFileSync(join(dir, file), 'utf-8').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(text)) throw new Error(`${join('xp-run/in', file)} holds "${text.slice(0, 40)}", not one line "YYYY-MM"`);
  if (text !== name) throw new Error(`the input is named ${name} but holds ${text}: they must be the same month`);
  return text;
}

export const sha = path => createHash('sha256').update(fs.readFileSync(path)).digest('hex');
export const notePath = m => join(root, 'main points', `${m}.md`);
export const runFile = what => join(root, 'xp-run', `${process.env.BRIEF_NAME}.${what}`);
export const figuresDir = m => join(root, 'figures', m);

export function exceptions() {
  const p = runFile('notes.md');
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf-8').split('\n').filter(l => /^\s*exception\s*:/i.test(l)).map(l => l.trim());
}

export function done(faults) {
  if (faults.length) { process.stdout.write(`${faults.join('\n')}\n`); process.exit(1); }
  process.exit(0);
}

export function guard(body) {
  try { body(); } catch (e) { process.stdout.write(`${e.message}\n`); process.exit(1); }
}
