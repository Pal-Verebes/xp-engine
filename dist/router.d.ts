import { type Step, type Workflow } from './workflow.js';
export type Next = {
    step: Step;
} | {
    done: true;
};
export declare const TIER = 3;
export declare function subjects(cwd: string): string[];
export declare function nextStep(w: Workflow, cwd: string, brief: string): Next;
