import { type Sandbox, type Workflow } from './workflow.js';
export interface FolderStep {
    name: string;
    prompt?: string;
    gate?: string;
    parts?: FolderStep[];
    model?: string;
    escalation?: string;
    fallback?: string;
    context?: string;
    skip?: string;
    harness?: string;
    agent?: string;
    reads?: string[];
    writes?: string[];
}
export interface FolderSpec {
    name: string;
    briefs: string;
    doctor?: string;
    sandbox?: false;
    steps: FolderStep[];
}
export interface FolderOptions {
    agent: string;
    stock?: Sandbox;
    checkout?: string;
}
export declare function readSpec(dir: string): FolderSpec;
export declare const shellStep: (spec: FolderSpec) => FolderStep | undefined;
export declare function folderWorkflow(folder: string, opts: FolderOptions): Workflow;
