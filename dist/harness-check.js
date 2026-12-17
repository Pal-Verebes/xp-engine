// `xp-engine check-harness <name>`: the shipped hello folder run headless on one harness in a throwaway repo holding the project's committed .xp-engine/; its report printed, the repo and its scratch removed.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT, PLUGIN, ROOT } from './cli.js';
import { folderWorkflow } from './folder.js';
import { harnessOf } from './harness.js';
import { runVerb } from './headless.js';
import { rows } from './history.js';
import { loadHarnesses, PROJECT_DIR } from './own-harness.js';
import { report } from './report.js';
import { giveBackLogins, lendLogins, sandboxUp, stockSandbox, stopSandbox } from './sandbox.js';
import { scratchDir, throwawayDir } from './scratch.js';
import { layTree } from './workspace.js';
const git = (cwd, ...args) => { execFileSync('git', ['-c', 'user.name=xp-engine', '-c', 'user.email=xp-engine@localhost', ...args], { cwd, stdio: 'ignore' }); };
// A fresh repo with HEAD's .xp-engine/ of `cwd` and hello's check brief (shipped beside it), committed: the run loads harnesses and the image from its HEAD.
function throwaway(cwd, hello) {
    const dir = throwawayDir('xp-engine-check-harness-');
    git(dir, 'init', '-q');
    layTree(cwd, 'HEAD', dir, [PROJECT_DIR]);
    mkdirSync(join(dir, 'briefs'));
    copyFileSync(join(hello, 'check-brief.md'), join(dir, 'briefs', '01-check.md'));
    git(dir, 'add', '-A');
    git(dir, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'check');
    return dir;
}
// A step landed by its fallback means the harness never did its work: exit 1, the steps named.
function fallbacks(dir, name) {
    const landed = rows(dir).filter(r => r.endsWith(' PASS: fallback')).map(r => `${r.split(' ')[1]} landed by its fallback`);
    if (!landed.length)
        return 0;
    process.stderr.write(`${landed.join(', ')}: ${name} never did the work\n`);
    return 1;
}
// The run's exit code: 0 done, 1 halt or a step landed by its fallback, 2 broken or refused (an unknown harness, a file that fails to load, a harness process that fails).
export async function harnessCheck(cwd, name, runner) {
    try {
        await loadHarnesses(cwd);
        harnessOf(name);
    }
    catch (e) {
        process.stderr.write(`${e.message}\n`);
        return 2;
    }
    process.stdout.write(`This runs a few real agent tasks on ${name}, on your login or your model.\n`);
    // Read at the call: cli.ts imports this module, so its constants are not set at load.
    if (sandboxUp(cwd)) {
        process.stderr.write('the sandbox is running: stop it first; the check lends its login, one holder at a time\n');
        return 2;
    }
    const hello = join(ROOT, 'folders', 'hello');
    let dir;
    try {
        dir = throwaway(cwd, hello);
    }
    catch (e) {
        process.stderr.write(`check-harness: ${e.message}\n`);
        return 2;
    }
    try {
        lendLogins(cwd, dir, harnessOf(name).sandbox.login);
    }
    catch (e) {
        rmSync(dir, { recursive: true, force: true });
        process.stderr.write(`${e.message}\n`);
        return 2;
    }
    try {
        await loadHarnesses(dir);
        const w = folderWorkflow(hello, { agent: AGENT, stock: stockSandbox(ROOT) });
        const code = await runVerb(() => w, PLUGIN, runner, [process.execPath, join(ROOT, 'dist', 'cli.js'), hello])(['--harness', name], dir);
        process.stdout.write(report(dir));
        return code === 0 ? fallbacks(dir, name) : code;
    }
    finally {
        stopSandbox(dir);
        const kept = giveBackLogins(cwd);
        for (const f of kept)
            process.stderr.write(`login not lent back: kept at ${f}\n`);
        if (!kept.length) {
            rmSync(scratchDir(dir), { recursive: true, force: true });
            rmSync(dir, { recursive: true, force: true });
        }
    }
}
