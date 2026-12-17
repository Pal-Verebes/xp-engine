import { type StartPart } from './parts.js';
import { type Workflow } from './workflow.js';
export type Verb = (rest: string[], cwd: string) => number | Promise<number>;
export declare function stopGate(w: Workflow, input: string, opts?: {
    start?: StartPart;
    waitMs?: number;
    last?: boolean;
    boxed?: string;
}): Promise<{
    code: number;
    stderr: string;
}>;
export declare const readStdin: () => Promise<string>;
export declare function printChecks(checks: {
    status: string;
    id: string;
    message?: string;
}[]): number;
export declare function printDoctor(w: Workflow, cwd: string, halt?: boolean): Promise<number>;
export declare function inRunBox(w: Workflow, cwd: string, fn: () => Promise<number>): Promise<number>;
export declare const selfCommand: (argv: string[]) => string[];
export declare const detached: (self: string[]) => StartPart;
export declare const DRIVES: string[];
export declare function harnessesLoaded(command: string | undefined, cwd: string, own: string[]): Promise<boolean>;
export declare function main(w: Workflow, argv: string[], verbs: Record<string, Verb>): Promise<number>;
