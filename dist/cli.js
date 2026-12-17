// `xp-engine <folder> <verb>`: the engine on a workflow folder, and `xp-engine stop-gate` for the Stop hooks; run as the entry, it puts the engine's bin/ on PATH so a gate may call xp-engine.
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkoutOf, handoutOf, headOf, pendingHandout } from './artifacts.js';
import { promptFileOf, readStopPayload } from './claude-code.js';
import { drop, start, take } from './copy.js';
import { folderCheck } from './folder-check.js';
import { folderWorkflow, readSpec, shellStep } from './folder.js';
import { playVerb, runVerb, sessionVerb } from './headless.js';
import { harnessCheck } from './harness-check.js';
import { detached, DRIVES, harnessesLoaded, inRunBox, main, printChecks, readStdin, stopGate } from './main.js';
import { accepted, mark, projectOf, shipped, WORKFLOWS } from './mark.js';
import { posixPath, shQuote, withPath } from './os.js';
import { relay, RELAY_ENV } from './relay.js';
import { sandboxSwitch, sandboxUp, stockSandbox, fileText } from './sandbox.js';
import { isCopy, promptDir } from './scratch.js';
import { outsideOf } from './workflow.js';
// The engine package: the plugin's root, its bin/ and its shipped folders.
export const ROOT = resolve(import.meta.dirname, '..');
// The plugin's one agent: every prompt step dispatches it.
export const AGENT = 'xp-engine:agent';
// This plugin for a headless Claude Code dispatch: its agents, and its stop gate as the Stop hook, its path in `/` (a hook is sh text).
export const PLUGIN = { dir: ROOT, stopGate: `"${posixPath(join(ROOT, 'bin', 'xp-engine'))}" stop-gate` };
const FOLDER_FILE = 'folder';
const USAGE = 'Usage: xp-engine <folder> start [<file or case> [--large]] | take <copy> | drop <copy> | mark\n       xp-engine <folder> step [--verify] [--bg] | part <label> | report [<since>] [--junit] | doctor | check | session [<first prompt>] | shell | run [--bg] [--harness <name>] | play <label> [--bg]\n       xp-engine stop-gate\n       xp-engine check-harness <name>\n';
// A folder argument: a path, else the name of one of the project's workflows, else of one the engine ships; the first that is a workflow.
export function folderPath(arg, cwd) {
    const at = [resolve(cwd, arg), join(cwd, WORKFLOWS, arg), join(ROOT, 'folders', arg)];
    return at.find(d => existsSync(join(d, 'workflow.json'))) ?? at[0];
}
// The Stop hook's way back to the workflow: the dispatch's prompt file sits in its checkout's scratch, beside the folder it runs.
export async function folderStopGate(input) {
    const transcript = readStopPayload(input)?.transcript;
    const text = transcript ? fileText(transcript) : undefined;
    const prompt = text ? promptFileOf(text) : undefined;
    const file = prompt ? join(dirname(prompt), FOLDER_FILE) : '';
    const dir = file && existsSync(file) ? readFileSync(file, 'utf-8') : '';
    // No folder noted, or one since removed: no gate of this engine's to run.
    if (!dir || !existsSync(join(dir, 'workflow.json')))
        return { code: 0, stderr: '' };
    // The gate's own run: this package's built CLI on the folder, as bin/xp-engine runs it.
    return stopGate(folderWorkflow(dir, { agent: AGENT, checkout: checkoutOf(prompt) }), input, { start: detached([process.execPath, join(ROOT, 'dist', 'cli.js'), dir]) });
}
// `check`: one line per check; exit 1 on a FAIL. A folder's gates run where a run's do: in a copy as its steps, in the project only those that need no container or that no copy runs.
async function checkVerb(dir, cwd) {
    if (!(await harnessesLoaded('check', cwd, [])))
        return 2;
    const stock = stockSandbox(ROOT), copy = isCopy(cwd), spec = readSpec(dir);
    if (!copy && !shellStep(spec) && sandboxSwitch(spec.sandbox, stock))
        throw new Error('its commands run in a container: start a run and check it in the copy');
    const opts = copy ? { agent: AGENT, stock, checkout: cwd } : { agent: AGENT };
    const rows = async () => printChecks(await folderCheck(dir, cwd, opts));
    return copy ? inRunBox(folderWorkflow(dir, opts), cwd, rows) : rows();
}
// The verbs on a run's own copy and the person's mark, called in the project.
const COPY = { start, take, drop, mark };
// True when what the folder's verb runs was accepted, else why not on stderr: asked in the project, not inside its box, nor for the workflow a run's copy was started with, nor again while a hand-out stands at this commit (the gate puts back what its agent changed).
function mayRun(cwd, dir) {
    const p = projectOf(cwd, dir);
    if (process.env[RELAY_ENV] || (isCopy(cwd) && (!isAbsolute(p.flow) || shipped(p.flow))))
        return true;
    const handed = pendingHandout(cwd);
    if (handed?.tree && handed.head === headOf(cwd))
        return true;
    try {
        accepted(p);
        return true;
    }
    catch (e) {
        process.stderr.write(`${e.message}\n`);
        return false;
    }
}
// One verb on one folder: the folder noted for the Stop hook first.
async function folderVerb(arg, verb, rest, runner) {
    const cwd = process.cwd();
    const dir = folderPath(arg, cwd);
    if (!existsSync(join(dir, 'workflow.json'))) {
        process.stderr.write(`${USAGE}xp-engine: no workflow.json in ${dir}\n`);
        return 2;
    }
    // Only a hand-out re-points this checkout's Stop hook: before a drive that dispatches as it runs, after a step that handed out; another folder's report, doctor or idle step leaves it on the folder that dispatched.
    const point = () => writeFileSync(join(promptDir(cwd), FOLDER_FILE), dir);
    try {
        if (verb in COPY) {
            process.stdout.write(COPY[verb](projectOf(cwd, dir), rest));
            return 0;
        }
        if (!mayRun(cwd, dir))
            return 2;
        // check first: it drives nothing, so it may run as another folder's gate.
        if (verb === 'check')
            return await checkVerb(dir, cwd);
        if (DRIVES.includes(verb) && verb !== 'step')
            point();
        const w = folderWorkflow(dir, { agent: AGENT, stock: stockSandbox(ROOT), checkout: cwd });
        // A step outside its sandbox: the line that opens one, pasteable in a POSIX shell (Git Bash on Windows), each word quoted.
        if (verb === 'step' && w.sandbox?.(cwd) && !outsideOf(w, cwd) && !sandboxUp(cwd)) {
            process.stdout.write(`${JSON.stringify({ halt: `the sandbox is not running: open a session in it in a terminal: cd ${shQuote([cwd])} && ${shQuote([join(ROOT, 'bin', 'xp-engine'), arg])} session` })}\n`);
            return 1;
        }
        // The relay's server: this CLI on this folder, as bin/xp-engine runs it.
        const server = [process.execPath, join(ROOT, 'dist', 'cli.js'), dir];
        const verbs = { run: runVerb(() => w, PLUGIN, runner, server), play: playVerb(() => w, PLUGIN, runner), session: sessionVerb(() => w, PLUGIN, server), shell: sessionVerb(() => w, PLUGIN, server, ['sh']) };
        const code = await main(w, [verb, ...rest], verbs);
        if (verb === 'step' && handoutOf(w, cwd))
            point();
        return code;
    }
    catch (e) {
        process.stderr.write(`${e.message}\n`);
        return 2;
    }
}
export async function cli(argv, runner) {
    // Inside the sandbox every call but check (it drives nothing) runs outside before it touches the checkout, a folder's verb without its folder: the server runs the session's.
    if (process.env[RELAY_ENV] && argv[1] !== 'check')
        return relay(['stop-gate', 'check-harness'].includes(argv[0]) ? argv : argv.slice(1));
    const [first, verb, ...rest] = argv;
    if (first === 'stop-gate') {
        const r = await folderStopGate(await readStdin());
        if (r.stderr)
            process.stderr.write(r.stderr + '\n');
        return r.code;
    }
    if (first === 'check-harness') {
        if (!verb || rest.length) {
            process.stderr.write('Usage: xp-engine check-harness <name>\n');
            return 2;
        }
        return mayRun(process.cwd(), folderPath('hello', ROOT)) ? harnessCheck(process.cwd(), verb, runner) : 2;
    }
    if (!first || !verb) {
        process.stderr.write(USAGE);
        return 2;
    }
    return folderVerb(first, verb, rest, runner);
}
// The entry by its real path: Node resolves a link in import.meta.url, never in argv[1].
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
    Object.assign(process.env, withPath(process.env, join(ROOT, 'bin')));
    // A copy's git is its own: none of the person's settings, for the engine's git and every command's.
    if (isCopy(process.cwd()))
        process.env.GIT_CONFIG_GLOBAL = '/dev/null';
    process.exitCode = await cli(process.argv.slice(2));
}
