import { type Check, type Gate, type Step, type Workflow } from './workflow.js';
export declare const WAY_BACK = ": fix it in the checkout and start again; the gate is read first, on your files";
export declare const failText: (g: Gate) => string;
export interface PutBack {
    back: string[];
    added: string[];
    broken?: Check[];
    box?: () => string | undefined;
    before?: string;
}
export declare const NOTHING_BACK: PutBack;
export declare const fromNow: (put: PutBack) => PutBack;
export declare function addedUnder(cwd: string, paths: string[]): string[];
export declare const ownFiles: (w: Workflow, cwd: string) => string[];
export declare function putBack(w: Workflow, cwd: string): PutBack;
export declare function runGate(cwd: string, brief: string, unit: Step, put?: PutBack): Promise<Gate>;
export declare const modelFor: (unit: Step, attempt: number) => string | undefined;
export declare function recordUsage(w: Workflow, cwd: string, brief: string, { label, pass }: {
    label: string;
    pass: boolean;
}): void;
export declare function keepUsage(w: Workflow, cwd: string, brief: string): void;
