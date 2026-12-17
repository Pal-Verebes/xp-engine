import type { Workflow } from './workflow.js';
export interface RelayIO {
    stdin: string;
    out: (s: string) => void;
    err: (s: string) => void;
}
export declare const stdinText: (tty: boolean | undefined, read: () => string) => string;
export declare const RELAY_ENV = "XP_RELAY";
export declare const relay: (argv: string[], io?: RelayIO, opts?: {
    budgetMs?: number;
    pauseMs?: number;
}) => Promise<number>;
export declare const RELAYED_ENV = "XP_RELAYED";
export declare function readRequest(path: string, cap?: number): string | undefined;
export declare function serve(w: Workflow, cwd: string, self: string[], until: () => boolean): Promise<void>;
