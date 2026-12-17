import { type StartPart } from './parts.js';
import { type Workflow } from './workflow.js';
export interface Dispatched {
    part: string;
    agent: string;
    model?: string;
    attempt: number;
    promptFile: string;
    harness?: string;
}
export type StepResult = {
    step: string;
    agent: string;
    model?: string;
    attempt: number;
    promptFile: string;
    harness?: string;
} | {
    step: string;
    parts: Dispatched[];
} | {
    done: true;
} | {
    halt: string;
};
export declare function capReached(w: Workflow, cwd: string, brief: string): string | undefined;
export declare function runStep(w: Workflow, cwd: string, opts?: {
    verify?: boolean;
    start?: StartPart;
    line?: boolean;
}): Promise<StepResult>;
export interface How {
    agent: string;
    model?: string;
    harness?: string;
}
export type Play = (label: string, promptFile: string, cwd: string, how: How) => void | Promise<void>;
export declare function drive(w: Workflow, cwd: string, play: Play, max?: number): Promise<StepResult>;
