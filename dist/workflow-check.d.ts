import { type Play, type StepResult } from './step.js';
import { type Check, type Step, type Workflow } from './workflow.js';
export interface WorkflowCheck {
    checks: Check[];
    result: StepResult;
}
export declare const units: (w: Workflow) => {
    label: string;
    unit: Step;
}[];
export declare function shapeChecks(w: Workflow): Check[];
export declare function workflowCheck(w: Workflow, cwd: string, play: Play, agentsDir: string): Promise<WorkflowCheck>;
