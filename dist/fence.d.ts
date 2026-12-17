import { type Fence } from './workflow.js';
export declare function layFence(prompt: string, cwd: string, brief: string, { fence, keep }: {
    fence: Fence;
    keep: string[];
}): string;
export declare const unfenced: (prompt: string) => boolean;
export declare const untouched: (prompt: string, cwd: string) => boolean;
export interface ToolCall {
    agent: string;
    cwd: string;
    tool_name: string;
    tool_input: Record<string, unknown>;
}
export declare function fenceProblem(e: ToolCall): string | null;
export declare function ownCopy(e: ToolCall): boolean;
