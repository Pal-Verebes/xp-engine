// Setup file of every package (./, skeleton/): each test file isolated from the machine it runs on.
import { chmodSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { tempDir } from './temp-dir.js';

// Kept from the real home before it moves: podman's image store, so a boxed test pulls nothing, and corepack's pnpm, so none is fetched.
process.env.XDG_DATA_HOME ??= join(homedir(), '.local', 'share');
process.env.COREPACK_HOME ??= join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'node', 'corepack');
// Podman's own config and nothing else of ~/.config (git's ignore lives there too), found whatever HOME a test sets.
const config = tempDir('xp-config-');
symlinkSync(join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'containers'), join(config, 'containers'));
process.env.XDG_CONFIG_HOME = config;
// A private home and cache: no test reads the real ~/.claude, ~/.gitconfig or the XDG git ignore.
process.env.HOME = tempDir('xp-home-');
process.env.XDG_CACHE_HOME = tempDir('xp-cache-');
// No git variable of the caller (a hook's GIT_DIR would take every test commit), no global or system config, one identity that survives a test's own HOME.
for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
// A fake `systemctl` first on PATH: its args logged as JSON lines to XP_FAKE_SYSTEMCTL_LOG, so no test sets a property on the host's real slices.
const bin = tempDir('xp-systemctl-bin-');
process.env.XP_FAKE_SYSTEMCTL_LOG = join(bin, 'calls.log');
writeFileSync(join(bin, 'systemctl'), '#!/bin/sh\nnode -e \'require("fs").appendFileSync(process.env.XP_FAKE_SYSTEMCTL_LOG, JSON.stringify(process.argv.slice(1)) + "\\n")\' -- "$@"\n');
chmodSync(join(bin, 'systemctl'), 0o755);
process.env.PATH = `${bin}:${process.env.PATH ?? ''}`;
