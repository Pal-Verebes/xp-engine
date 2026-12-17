import type { StepResult } from './step.js';
import { type Gate, type Step, type Workflow } from './workflow.js';
export declare const labelOf: (step: Step, part: Step) => string;
export declare const unitOf: (step: Step, label: string) => Step | undefined;
export declare const findUnit: (w: Workflow, label: string) => Step | undefined;
export type StartPart = (cwd: string, label: string) => Promise<void>;
export declare const partPidFile: (cwd: string, label: string) => string;
export declare const partOutFile: (cwd: string, label: string) => string;
export declare function runPart(w: Workflow, cwd: string, label: string): Promise<void>;
export declare const unheld: (w: Workflow, cwd: string, label: string) => string | undefined;
export declare const inProcess: (w: Workflow) => StartPart;
export type Verdict = Gate & {
    tree?: string;
    down?: string;
    rows?: string[];
};
export declare function trackedGate(cwd: string, label: string, start: StartPart, { waitMs, last }: {
    waitMs: number;
    last?: boolean;
}): Promise<Verdict | undefined>;
export declare const handedOut: (w: Workflow, cwd: string, step: Step, brief: string) => boolean;
export declare const unitsOf: (step: Step) => {
    unit: Step;
    label: string;
}[];
export declare function handOutUnits(w: Workflow, cwd: string, step: Step, start: StartPart): Promise<StepResult | 'verify'>;
export declare function verifyUnits(w: Workflow, cwd: string, brief: string, step: Step): Promise<{
    halt: string;
} | undefined>;
