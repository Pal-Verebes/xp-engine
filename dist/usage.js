// Usage: one row per hand-out in `.xp/usage.tsv`: the brief, tokens by kind and the exact model id, read by the harness from its agent's transcript or output; never a price, which is the provider's to publish.
import { join } from 'node:path';
import { addLine, read } from './artifacts.js';
import { WORK_DIR } from './workflow.js';
const COLUMNS = 11;
export const USAGE = `${WORK_DIR}/usage.tsv`;
const file = (cwd) => join(cwd, USAGE);
export const tokensOf = (u) => u.input + u.cacheWrite5m + u.cacheWrite1h + u.cacheRead + u.output;
export function appendUsageRow(cwd, row) {
    const cells = [row.ts, row.brief, row.step, row.status, row.model, row.input, row.cacheWrite5m, row.cacheWrite1h, row.cacheRead, row.output, row.durationMs];
    addLine(cwd, file(cwd), cells.join('\t') + '\n');
}
// A line of another width (an older engine's row) is not a row.
export function readUsageRows(cwd) {
    return read(file(cwd)).split('\n').map(l => l.split('\t')).filter(c => c.length === COLUMNS).map(c => ({
        ts: c[0], brief: c[1], step: c[2], status: c[3], model: c[4],
        input: Number(c[5]), cacheWrite5m: Number(c[6]), cacheWrite1h: Number(c[7]), cacheRead: Number(c[8]), output: Number(c[9]), durationMs: Number(c[10]),
    }));
}
// A brief's tokens in the ledger after `since`, every kind counted once.
export const tokensSpent = (cwd, brief, since) => readUsageRows(cwd).filter(r => r.brief === brief && r.ts > since).reduce((sum, r) => sum + tokensOf(r), 0);
