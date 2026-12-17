import { type ChildProcess } from 'node:child_process';
import { type Runner } from './harness.js';
import { type Check, type Sandbox, type Workflow } from './workflow.js';
export declare const SANDBOX_DOWN = "the sandbox is not running: run it again, from its session if it has one";
export declare const BOX_DOWN = "the box could not start";
export declare class BoxDown extends Error {
    readonly rows: string[];
    constructor(words: string, head?: string, rows?: string[]);
}
export declare const isBoxDown: (e: unknown) => e is BoxDown;
export declare const BOX_LACKS = "a command could not start";
export declare const stockSandbox: (root: string) => Sandbox;
export declare function sandboxSwitch(value: unknown, stock: Sandbox | undefined, cwd?: string): Sandbox | undefined;
export declare const BOX_DIR = ".xp-engine/sandbox";
export declare function boxNews(box: Sandbox | undefined): string[];
export declare function ensureImage(runtime: string, box: Sandbox, cwd: string): {
    built: boolean;
    error: string | null;
};
export declare const runtimeOf: () => string | undefined;
export declare const containerOf: (cwd: string) => string;
export declare const serverPidFile: (cwd: string) => string;
export declare const homeDir: (cwd: string) => string;
export declare const relayDir: (cwd: string) => string;
export declare const BOX_OWN = "/xp-engine-own";
export declare const proxyScript: (port: number) => string;
export declare const userFlags: (runtime: string) => string[];
export declare function proxyArgs(runtime: string, cwd: string, image: string, hosts: string[]): string[][];
export declare function containerArgs(runtime: string, cwd: string, box: Sandbox, at: {
    plugin: string;
    proxy: string;
    copy?: string;
    slice?: string;
}): string[];
export declare function makeMountPoints(cwd: string, root: string, mounts?: string[]): void;
export declare const ENGINE_ROOT: string;
export declare function staleInputs(w: Workflow, cwd: string): {
    changed: string[];
    own: boolean;
};
export declare function staleBox(w: Workflow, cwd: string): string | undefined;
export declare const boxed: (cwd: string) => boolean;
export declare function sliceOf(runtime: string, main: string): string;
export declare function withCopyBox<T>(cwd: string, box: Sandbox, dir: string, fn: () => Promise<T>): Promise<T>;
export declare function lendLogins(cwd: string, dir: string, files: string[]): void;
export declare function giveBackLogins(cwd: string): string[];
export declare function loginsDir(cwd: string): string;
export declare function loginChecks(w: Workflow, cwd: string, only?: {
    harness?: string;
}): Check[];
export declare function startSandbox(w: Workflow, cwd: string, plugin: string): void;
export declare const dockerJoin: (runtime: string, name: string, stack: string) => string[][];
export declare function stopSandbox(cwd: string): void;
export declare const labelsOf: (cwd: string) => Record<string, string>;
export declare function sandboxUp(cwd: string): boolean;
export interface RunOpts {
    input?: string;
    env?: Record<string, string>;
    timeoutMs?: number;
    dir?: string;
    maxBuffer?: number;
}
export declare function endCommands(cwd: string, pid: number): void;
export declare function run(cwd: string, argv: string[], opts?: RunOpts): {
    code: number;
    stdout?: string;
    stderr: string;
    timedOut?: boolean;
};
export declare function projectRun(cwd: string, command: string, opts?: {
    timeoutMs?: number;
    dir?: string;
}): {
    code: number;
    stdout?: string;
    stderr: string;
};
export declare function mustStart(command: string, r: {
    code: number;
    stderr: string;
    timedOut?: boolean;
}, found: (name: string) => boolean, inBox: boolean): void;
export declare const sandboxRunner: Runner;
export declare function clearTranscripts(cwd: string, land: string, stopped?: boolean): boolean;
export declare function spawnIn(cwd: string, command: string, opts?: {
    env?: Record<string, string>;
    dir?: string;
}): {
    child: ChildProcess;
    pid: Promise<number>;
};
export declare const killIn: (cwd: string, pid: number, signal: "INT" | "KILL") => void;
export declare function forward(cwd: string, port: number): Promise<{
    port: number;
    close: () => Promise<void>;
}>;
export declare function fileText(path: string, box?: string): string | undefined;
export declare function untilGone(cwd: string, engine: number): () => boolean;
export declare function diskProblem(cwd: string): string | null;
export declare function sandboxChecks(w: Workflow, cwd: string): Check[];
export declare function stilled<T>(cwd: string, fn: () => T): T;
export declare const SWEEP = "if [ -d /xp-engine-own ]; then i=0; while [ $i -lt 50 ]; do set -- $(cat /proc/1/task/1/children); shift; [ $# -eq 0 ] && break; kill -9 \"$@\" 2>/dev/null; sleep 0.05; i=$((i+1)); done; fi; true";
export declare const sweep: (w: Workflow, cwd: string) => void;
