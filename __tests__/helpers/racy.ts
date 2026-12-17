import { execFileSync } from 'node:child_process';
import { utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// A same-size rewrite git can see only by content: the file's stat recorded a minute back, rewritten with that mtime, the index made as old (racy), ctime not trusted; any copy of the index made now is seconds newer.
export function racyRewrite(cwd: string, workTree: string, index: string, rel: string, text: string): () => void {
  const file = join(workTree, rel);
  const back = new Date(Date.now() - 60_000);
  const env = { ...process.env, GIT_INDEX_FILE: index, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.trustctime', GIT_CONFIG_VALUE_0: 'false' };
  utimesSync(file, back, back);
  execFileSync('git', ['--work-tree', workTree, 'update-index', '-q', '--refresh'], { cwd, env, stdio: 'ignore' });
  writeFileSync(file, text);
  utimesSync(file, back, back);
  utimesSync(index, back, back);
  const keys = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'] as const;
  const had = keys.map(k => process.env[k]);
  keys.forEach(k => { process.env[k] = env[k]; });
  return () => keys.forEach((k, i) => { if (had[i] === undefined) delete process.env[k]; else process.env[k] = had[i]; });
}
