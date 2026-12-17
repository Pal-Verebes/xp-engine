import type { Harness } from './harness.js';
import type { Usage } from './usage.js';
export interface StopPayload {
    transcript?: string;
}
export declare function readStopPayload(input: string): StopPayload | undefined;
export declare const BIN = "claude";
export declare const claudeCode: Harness;
export declare function agentFileProblem(text: string): string | null;
export declare const RELAY_WAIT_MS = 180000;
export declare const COMMAND_BOUND_MS = 600000;
export declare const STILL_RUNNING = "the gate is still running: change nothing and stop again";
export declare function promptFileOf(text: string): string | undefined;
export declare function transcriptUsage(text: string, counted?: string[]): Usage | undefined;
export declare const callIds: (text: string) => string[];
export declare function usageAt(path: string, text: string | undefined, counted?: string[]): Usage | undefined;
