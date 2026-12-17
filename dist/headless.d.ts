import { type Plugin, type Runner } from './harness.js';
import { type Verb } from './main.js';
import { type Workflow } from './workflow.js';
export declare const runVerb: (choose: (cwd: string) => Workflow, plugin: Plugin, runner?: Runner, server?: string[]) => Verb;
export declare const playVerb: (choose: (cwd: string) => Workflow, plugin: Plugin, runner?: Runner) => Verb;
export declare const sessionVerb: (choose: (cwd: string) => Workflow, plugin: Plugin, server?: string[], command?: string[]) => Verb;
