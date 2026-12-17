import type { Play } from './step.js';
import type { Usage } from './usage.js';
export interface Harness {
    name: string;
    models: {
        default?: string;
        escalation?: string;
    };
    preamble: (dir: string) => string;
    command: (d: Dispatch) => string[];
    usage?: (stdout: string, model?: string) => Usage | undefined;
    session?: (stdout: string) => string | undefined;
    sandbox: HarnessSandbox;
}
export interface HarnessSandbox {
    hosts: string[];
    env: string[];
    login: string[];
    ignore?: string[];
    home: (dir: string, checkout: string) => void;
    clean: (dir: string, keep: string, stopped?: boolean) => void;
    session?: (p: Plugin) => string[];
}
export interface Plugin {
    dir: string;
    stopGate: string;
}
export interface Dispatch {
    promptFile: string;
    cwd: string;
    agent: string;
    model?: string;
    plugin?: Plugin;
    session?: string;
}
export declare const setProjectHarnesses: (list: Harness[]) => void;
export declare const harnesses: () => Harness[];
export declare function harnessOf(name?: string): Harness;
export declare function withoutLogin(): NodeJS.ProcessEnv;
export type Runner = (argv: string[], cwd: string) => {
    code: number;
    stderr: string;
    stdout?: string;
};
export declare const IN_SESSION = "Claude Code headless inside a Claude Code session: drive it in the session with the run skill of the plugin; the headless verb is for a terminal or CI";
export declare const execRunner: Runner;
export declare const harnessPlay: ({ run, plugin }?: {
    run?: Runner;
    plugin?: Plugin;
}) => Play;
