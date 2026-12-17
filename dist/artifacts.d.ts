import { type Usage } from './usage.js';
import { type Check, type Workflow } from './workflow.js';
export interface Dispatch {
    label: string;
}
export interface Handout {
    workflow?: string;
    step: string;
    head: string;
    history: string;
    dispatched: Dispatch[];
    started: string[];
    passed: string[];
    tree?: string;
    brief?: Brief;
}
export interface Brief {
    path: string;
    text: string;
}
export declare const read: (path: string) => string;
export declare const standsAs: (cwd: string, path: string, text: string) => boolean;
export declare function setBack(cwd: string, path: string, text: string): void;
export declare function addLine(cwd: string, path: string, line: string): void;
export declare const headOf: (cwd: string) => string;
export declare function recordHandout(w: Pick<Workflow, 'name'>, cwd: string, step: string, r: {
    brief: string;
    dispatched: Dispatch[];
    started?: string[];
    passed?: string[];
}): void;
export declare function handedBrief(w: Pick<Workflow, 'name' | 'brief'>, cwd: string): string | null;
export declare function haltRecorded(cwd: string, append: () => void): void;
export declare function endHold(w: Pick<Workflow, 'name'>, cwd: string, verified?: boolean): void;
export declare function copyIndex(from: string, to: string): void;
export declare function copyCheckoutIndex(cwd: string, to: string): void;
export declare const treeId: (cwd: string) => string;
export declare const workTree: (cwd: string) => string;
export declare const checkoutOf: (promptFile: string) => string;
export declare function pendingHandout(cwd: string): Handout | undefined;
export declare function handoutOf(w: Pick<Workflow, 'name'>, cwd: string): Handout | undefined;
export declare function noteTranscript(cwd: string, label: string, transcript: string): void;
export declare const transcriptOf: (cwd: string, label: string) => string | undefined;
export declare function noteUsage(cwd: string, label: string, usage: Usage): void;
export declare const usageNoted: (cwd: string, label: string) => Usage | undefined;
export declare const dropUsageNoted: (cwd: string, label: string) => void;
export declare function noteCounted(cwd: string, label: string, ids: string[]): void;
export declare const countedOf: (cwd: string, label: string) => string[];
export declare function noteSession(cwd: string, label: string, id: string): void;
export declare const sessionOf: (cwd: string, label: string) => string | undefined;
export declare const dropSessions: (cwd: string) => void;
export declare function clearHandout(cwd: string): void;
export declare function holdLogs(cwd: string): () => void;
export declare function movedOf(w: Pick<Workflow, 'name'>, cwd: string): string | undefined;
export declare function artifactChecks(w: Pick<Workflow, 'name'>, cwd: string): Check[];
