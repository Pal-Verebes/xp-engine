import { type Check, type Workflow } from './workflow.js';
export declare const workspaceDir: (cwd: string) => string;
export declare const headRepo: (cwd: string) => string;
export declare function acquire(cwd: string, name: string): () => void;
export declare function syncing(cwd: string): boolean;
export declare function boxTree(w: Workflow, cwd: string): string | undefined;
export declare const leftTree: (w: Workflow, cwd: string) => string;
export declare function dropUntaken(w: Workflow, cwd: string, back: Check[]): void;
export declare function mirror(w: Traced, cwd: string): Check[];
export type Traced = Workflow & {
    history?: (cwd: string) => number;
};
export declare function handOut(w: Traced, cwd: string, retry?: boolean, settle?: boolean): void;
export declare function bringBack(w: Workflow, cwd: string, written?: boolean): Check[];
export declare function removeTree(dir: string): void;
export declare function exportTree<T>(cwd: string, tree: string, fn: (dir: string) => T | Promise<T>): Promise<T>;
export declare function folderTree(repo: string, dir: string): string;
export declare function layTree(repo: string, rev: string, dir: string, paths: string[]): string[];
