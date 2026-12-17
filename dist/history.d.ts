import { type Gate } from './workflow.js';
export declare const HISTORY = ".xp/.gate-history";
export declare const ROW = 4000;
export declare const bounded: (text: string, max?: number) => string;
export declare function appendRow(cwd: string, label: string, status: 'PASS' | 'FAIL' | 'HALT', detail?: string): void;
export declare const rows: (cwd: string) => string[];
export declare const treeTag: (tree: string) => string;
export declare const checksTag: (gate: Gate) => string;
export interface GateRow {
    ts: string;
    label: string;
    status: 'PASS' | 'FAIL' | 'HALT';
    detail: string;
    checks: string[];
    tree?: string;
}
export declare function parseRow(row: string): GateRow | null;
export declare const isHalt: (row: string) => boolean;
export declare const lastHalt: (cwd: string) => string | undefined;
export declare const trailingFailures: (cwd: string, label: string) => string[];
export declare function consecutiveFails(cwd: string, label: string, next?: string): number;
export declare const FALLBACK = "fallback";
export declare function fallbackDue(cwd: string, label: string): boolean;
export declare function haltedLast(cwd: string, label: string): boolean;
export declare const lastFailure: (cwd: string, label: string) => string | undefined;
