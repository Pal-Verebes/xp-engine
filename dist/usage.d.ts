export interface Usage {
    model: string;
    input: number;
    cacheWrite5m: number;
    cacheWrite1h: number;
    cacheRead: number;
    output: number;
    durationMs: number;
}
export interface UsageRow extends Usage {
    ts: string;
    brief: string;
    step: string;
    status: 'PASS' | 'FAIL';
}
export declare const USAGE = ".xp/usage.tsv";
export declare const tokensOf: (u: Usage) => number;
export declare function appendUsageRow(cwd: string, row: UsageRow): void;
export declare function readUsageRows(cwd: string): UsageRow[];
export declare const tokensSpent: (cwd: string, brief: string, since: string) => number;
