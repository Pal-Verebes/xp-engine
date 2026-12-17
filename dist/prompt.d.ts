import type { Gate, Step } from './workflow.js';
export declare const OUTSIDE_LINE = "Your commands run on this machine; the gate runs the project's commands in its box, on this same tree: leave nothing you built here that a check would run (an environment, an install, a build output); remove it before you stop.\n";
export declare function writePrompt(cwd: string, brief: string, d: {
    unit: Step;
    label: string;
    attempt: number;
    first?: Gate;
    keep?: string[];
    outside?: boolean;
}): string;
