// A fake container runtime: `run` records mounts and env; `exec` runs on the host in the mounted source; `cp` copies out through the mounts (a tar for `-`); `rm` forgets or fails as the state says; `build` makes an image `image inspect` then knows; `compose` answers from the state; `info` answers the cgroup manager, unlogged; every other call is logged.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
const PROXY_IP = '10.89.0.2';

const state = process.env.FAKE_RUNTIME_STATE;
const args = process.argv.slice(2);
if (args[0] === 'info') { process.stdout.write(`${process.env.FAKE_CGROUP_MANAGER ?? 'systemd'}\n`); process.exit(0); }
appendFileSync(join(state, 'calls.log'), JSON.stringify(args) + '\n');
const file = name => join(state, `ctr-${name}.json`);
const volume = name => join(state, `vol-${name}`);
// A box path under a volume as the host's folder for it: every argument and variable of an exec, as the box would see its own home.
const viaVolumes = (ctr, text) => ctr.mounts.filter(m => m.volume).reduce((t, m) => t.split(m.dst).join(m.src), text);
const VALUED = new Set(['--label', '--dns-option', '--tmpfs', '--name', '-v', '-e', '-w', '--network', '--user', '--userns', '--security-opt', '--format', '-t', '--cgroup-parent']);

// Flags up to the first positional; `-e NAME` takes the host's value.
function flags(list, stopAt) {
  const out = { v: [], e: {}, rest: [] };
  let i = 0;
  for (; i < list.length && list[i].startsWith('-'); i++) {
    const f = list[i];
    if (!VALUED.has(f) || (f === '-t' && stopAt === 'exec')) { out[f] = true; continue; }
    const val = list[++i];
    if (f === '-v') out.v.push(val);
    else if (f === '-e') { const [k, ...v] = val.split('='); out.e[k] = val.includes('=') ? v.join('=') : process.env[k]; }
    else out[f] = val;
  }
  out.rest = list.slice(i);
  return out;
}

// A folder's read-only copy at `at`, its old one removed first.
function layReadOnly(src, at) {
  const writable = d => { if (!existsSync(d)) return; chmodSync(d, 0o755); for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) writable(join(d, e.name)); };
  const lock = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) lock(p); else if (e.isFile()) chmodSync(p, 0o444); } chmodSync(d, 0o555); };
  writable(at);
  rmSync(at, { recursive: true, force: true });
  cpSync(src, at, { recursive: true });
  lock(at);
}

const [cmd, ...rest] = args;
if (cmd === 'run') {
  const f = flags(rest, 'run');
  // A named volume (a source that is no path) is a folder in the state, kept until `volume rm`.
  // An anonymous volume (`-v /tmp`, no host side) not modelled: an exec runs on the host.
  const mounts = f.v.filter(m => m.includes(':')).map(m => { const [src, dst, mode] = m.split(':'); return src.startsWith('/') ? { src, dst, ro: mode === 'ro' } : { src: volume(src), dst, volume: true }; });
  for (const m of mounts.filter(m => m.volume)) mkdirSync(m.src, { recursive: true });
  // A read-only folder mounted inside another: a read-only copy at its place, laid again before every exec (a write there fails, as on a runtime; the host's later changes show).
  const ro = [];
  writeFileSync(file(f['--name']), JSON.stringify({ mounts, env: f.e, image: f.rest[0], command: f.rest.slice(1), ro }));
  // A mount inside another as the host sees it: a link at its place in the outer mount's source, the parents the runtime made the container's, so the host cannot write into them (podman rootless).
  for (const m of mounts) {
    const outer = mounts.filter(o => o !== m && m.dst.startsWith(`${o.dst}/`)).sort((a, b) => b.dst.length - a.dst.length)[0];
    const at = outer && outer.src + m.dst.slice(outer.dst.length);
    // A point the engine made (an empty folder or file) is mounted over, as a runtime does.
    if (at && existsSync(at) && !lstatSync(at).isSymbolicLink() && (lstatSync(at).isFile() ? lstatSync(at).size === 0 : readdirSync(at).length === 0)) rmSync(at, { recursive: true });
    if (at && m.ro && statSync(m.src).isDirectory()) { ro.push({ src: m.src, at }); layReadOnly(m.src, at); continue; }
    if (at && !existsSync(at) && !(() => { try { return lstatSync(at); } catch { return false; } })()) {
      const made = mkdirSync(dirname(at), { recursive: true });
      symlinkSync(m.src, at);
      for (let d = dirname(at); made && d.length >= made.length; d = dirname(d)) chmodSync(d, 0o555);
    }
  }
  writeFileSync(file(f['--name']), JSON.stringify({ mounts, env: f.e, image: f.rest[0], command: f.rest.slice(1), ro }));
  process.stdout.write(`${f['--name']}\n`);
} else if (cmd === 'inspect') {
  const name = rest.at(-1);
  if (!existsSync(file(name))) process.exit(1);
  // A proxy's address on its box's network, as podman gives it.
  process.stdout.write(rest.some(r => r.includes('IPAddress')) ? `${PROXY_IP}\n` : 'true\n');
} else if (cmd === 'exec') {
  const f = flags(rest, 'exec');
  const [name, ...argv] = f.rest;
  // The sweep of a container's orphans would kill the host's own daemons here: never run, only logged.
  if (argv.join(' ').includes('/proc/1/task/1/children')) process.exit(0);
  if (!existsSync(file(name))) { process.stderr.write(`Error: no container with name or ID "${name}" found\n`); process.exit(125); }
  const ctr = JSON.parse(readFileSync(file(name), 'utf-8'));
  for (const r of ctr.ro ?? []) layReadOnly(r.src, r.at);
  const dir = f['-w'] ?? '/';
  const mount = ctr.mounts.filter(m => dir === m.dst || dir.startsWith(`${m.dst}/`)).sort((a, b) => b.dst.length - a.dst.length)[0];
  const cwd = mount ? mount.src + dir.slice(mount.dst.length) : dir;
  const env = { ...process.env, ...Object.fromEntries(Object.entries({ ...ctr.env, ...f.e }).map(([k, v]) => [k, v === undefined ? v : viaVolumes(ctr, v)])) };
  for (const [k, v] of Object.entries(env)) if (v === '') delete env[k];
  const child = spawn(argv[0], argv.slice(1).map(a => viaVolumes(ctr, a)), { cwd, env, stdio: 'inherit', detached: true });
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 128 : 1)));
} else if (cmd === 'image' && rest[0] === 'inspect') {
  if (!existsSync(join(state, `img-${rest[1].replace(/\W/g, '_')}`))) { process.stderr.write(`Error: ${rest[1]}: image not known\n`); process.exit(1); }
} else if (cmd === 'build') {
  if (existsSync(join(state, 'build-exit'))) { process.stdout.write('STEP 1/2: FROM base\n'); process.stderr.write(readFileSync(join(state, 'build-stderr'), 'utf-8')); process.exit(Number(readFileSync(join(state, 'build-exit'), 'utf-8'))); }
  writeFileSync(join(state, `img-${rest[rest.indexOf('-t') + 1].replace(/\W/g, '_')}`), rest.at(-1));
} else if (cmd === 'compose') {
  // Compose: `config` prints the state's config, `up` exits as the state says, `logs` prints one line; the call's environment is kept.
  writeFileSync(join(state, 'compose-env.json'), JSON.stringify(Object.keys(process.env)));
  const verb = rest.find(a => ['config', 'version', 'up', 'logs', 'down'].includes(a));
  if (verb === 'config') process.stdout.write(readFileSync(join(state, 'compose-config.json'), 'utf-8'));
  else if (verb === 'version') process.stdout.write('Docker Compose version v2.39.1\n');
  else if (verb === 'up' && existsSync(join(state, 'compose-up-exit'))) process.exit(Number(readFileSync(join(state, 'compose-up-exit'), 'utf-8')));
  else if (verb === 'logs') process.stdout.write('db-1 | boom\n');
} else if (cmd === 'ps') {
  // The containers whose name starts as `--filter name=^<prefix>` says; none by a label, as none is kept.
  const prefix = rest.find(a => a.startsWith('name=^'))?.slice(6);
  for (const f of readdirSync(state).filter(n => prefix !== undefined && n.startsWith(`ctr-${prefix}`))) process.stdout.write(`${f.slice(4, -5)}\n`);
} else if (cmd === 'rm') {
  if (existsSync(join(state, 'rm-exit'))) { process.stderr.write('Error: cannot remove\n'); process.exit(Number(readFileSync(join(state, 'rm-exit'), 'utf-8'))); }
  for (const name of rest.filter(a => !a.startsWith('-') && !/^\d+$/.test(a))) rmSync(file(name), { force: true });
} else if (cmd === 'volume') {
  // `volume rm [-f] <name>`: the folder gone; `volume exists <name>`.
  const name = rest.at(-1);
  if (rest[0] === 'exists') process.exit(existsSync(volume(name)) ? 0 : 1);
  // The runtime removes what its box made read-only.
  if (rest[0] === 'rm' && existsSync(volume(name))) { spawnSync('chmod', ['-R', 'u+rwx', volume(name)]); rmSync(volume(name), { recursive: true, force: true }); }
} else if (cmd === 'cp' && !rest[0].includes(':')) {
  // `cp <host>/. <ctr>:<path>`: the host folder's contents into the path through the container's mounts.
  const [name, path] = rest[1].split(/:(.*)/s);
  const ctr = JSON.parse(readFileSync(file(name), 'utf-8'));
  const mount = ctr.mounts.filter(m => path === m.dst || path.startsWith(`${m.dst}/`)).sort((a, b) => b.dst.length - a.dst.length)[0];
  cpSync(rest[0].replace(/\/\.$/, ''), mount.src + path.slice(mount.dst.length), { recursive: true });
} else if (cmd === 'cp') {
  // `cp <ctr>:<path> <dest>`: the path through the container's mounts (a real runtime resolves it inside the container), links kept as links; `<path>/.` copies the contents.
  if (existsSync(join(state, 'cp-exit'))) { process.stderr.write('Error: storage is locked\n'); process.exit(Number(readFileSync(join(state, 'cp-exit'), 'utf-8'))); }
  const [name, path] = rest[0].split(/:(.*)/s);
  if (!existsSync(file(name))) { process.stderr.write(`Error: no container with name or ID "${name}" found\n`); process.exit(125); }
  const ctr = JSON.parse(readFileSync(file(name), 'utf-8'));
  const inner = path.endsWith('/.') ? path.slice(0, -2) : path;
  const mount = ctr.mounts.filter(m => inner === m.dst || inner.startsWith(`${m.dst}/`)).sort((a, b) => b.dst.length - a.dst.length)[0];
  // A path under no mount is the image's, never the host's.
  const from = mount ? mount.src + inner.slice(mount.dst.length) : '/nonexistent-in-the-image';
  if (!(() => { try { return lstatSync(from); } catch { return false; } })()) { process.stderr.write(`Error: "${path}" could not be found on container ${name}\n`); process.exit(1); }
  // `-`: a tar of it on stdout, as the runtime streams one.
  if (rest[1] === '-') {
    const t = path.endsWith('/.') ? spawnSync('tar', ['-c', '-C', from, '.']) : spawnSync('tar', ['-c', '-C', dirname(from), basename(from)]);
    process.stdout.write(t.stdout);
    process.exit(t.status ?? 1);
  }
  const into = path.endsWith('/.') || (existsSync(rest[1]) && lstatSync(rest[1]).isDirectory()) ? (path.endsWith('/.') ? rest[1] : join(rest[1], basename(from))) : rest[1];
  cpSync(from, into, { recursive: true, verbatimSymlinks: true });
}
