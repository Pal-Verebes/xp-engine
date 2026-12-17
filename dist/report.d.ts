import type { StepResult } from './step.js';
import type { Workflow } from './workflow.js';
export declare function report(cwd: string, since?: string): string;
export declare function lastLine(w: Workflow, cwd: string, r: StepResult): string;
export declare function junit(cwd: string, since?: string): string;
