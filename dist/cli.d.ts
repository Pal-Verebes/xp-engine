import type { Runner } from './harness.js';
export declare const ROOT: string;
export declare const AGENT = "xp-engine:agent";
export declare const PLUGIN: {
    dir: string;
    stopGate: string;
};
export declare function folderPath(arg: string, cwd: string): string;
export declare function folderStopGate(input: string): Promise<{
    code: number;
    stderr: string;
}>;
export declare function cli(argv: string[], runner?: Runner): Promise<number>;
