import fs from 'node:fs';
export interface Project {
    open: string;
    flow: string;
}
export declare const projectOf: (cwd: string, dir: string) => Project;
export declare const WORKFLOWS = ".xp-engine/workflows";
export declare const shipped: (flow: string) => boolean;
export declare const within: (dir: string, f: string) => boolean;
export declare const statOf: (f: string) => fs.Stats | undefined;
export declare const walk: (dir: string, sub: string) => string[];
export declare const telling: (flow: string) => string[];
export declare const governs: ({ open, flow }: Project) => string[];
export declare function mark(p: Project): string;
export declare function accepted(p: Project, root?: string): void;
