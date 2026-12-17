export interface Check {
    id: string;
    status: 'PASS' | 'FAIL';
    message: string;
}
export interface Gate {
    pass: boolean;
    checks: Check[];
}
export interface Fence {
    reads: string[];
    writes: string[];
}
export interface Step {
    name: string;
    agent?: string;
    harness?: string;
    model?: string;
    escalation?: string;
    context?: (cwd: string, brief: string) => string;
    gate?: (cwd: string, brief: string) => Gate | Promise<Gate>;
    fallback?: (cwd: string, brief: string) => void | Promise<void>;
    skip?: (cwd: string, brief: string) => boolean;
    fence?: Fence;
    parts?: Step[];
}
export interface Sandbox {
    image: string;
    hosts?: string[];
    mounts?: string[];
    build?: string;
    base?: Sandbox;
    outside?: boolean;
}
export declare const outsideOf: (w: Workflow, cwd: string) => boolean;
export interface Workflow {
    doctor?: (cwd: string) => Check[] | Promise<Check[]>;
    name: string;
    brief: (cwd: string) => string | null;
    cap?: (cwd: string) => number | undefined;
    steps: Step[];
    sandbox?: (cwd: string) => Sandbox | undefined;
    dontChangeEver?: (cwd: string) => string[];
    owns?: (cwd: string) => string[];
    compose?: (cwd: string) => Compose | undefined;
}
export interface Compose {
    files: string[];
    services: string[];
}
export declare const WORK_DIR = ".xp";
export declare const briefName: (brief: string) => string;
export declare const subjectOf: (w: Workflow, brief: string, step: string) => string;
export declare const onHarness: (w: Workflow, name: string | undefined) => Workflow;
export interface Address {
    harness?: string;
    model?: string;
    agent?: string;
}
export declare const addressed: (w: Workflow, map: Record<string, Address>) => Workflow;
export declare const gateOf: (checks: Check[]) => Gate;
export declare const check: (id: string, problem: string | null, note?: string) => Check;
