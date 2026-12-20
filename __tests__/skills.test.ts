// The texts of the three skills a person meets: general words, no name a file or verb does not bear, and the two pipeline jobs.
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../src/cli.js';
import { folderCheck } from '../src/folder-check.js';
import { folder, project } from './helpers/folder.js';

const TEXTS = ['build', 'run', 'improve'].flatMap(s => readdirSync(join(ROOT, 'skills', s)).map(f => `skills/${s}/${f}`));
const read = (f: string): string => readFileSync(join(ROOT, f), 'utf-8');

describe('the skills\' texts', () => {
  // A kind of job or a project the skills were tried on, named in a text, steers every other job toward it.
  it('name no kind of job and no project they were tried on', () => {
    const named = /\b(issues?|bugs?|tickets?|changelogs?|release notes|e-?mails?|letters?|invoices?|bookings?|receipts?|newsletters?|translat\w*|inflation|prices?|figures\b(?! as)|monthly|summar\w*|sqlite\w*|actionlint|craftplan|miniflux|symfony\w*|ripgrep|fuse|spdx|pgdoctrine|lspconfig|psl)\b/i;
    for (const f of TEXTS.filter(t => t.endsWith('.md'))) expect(read(f).split('\n').filter(l => named.test(l)), f).toEqual([]);
  });

  it('name only files that are there', () => {
    for (const f of TEXTS.filter(t => t.endsWith('.md'))) {
      for (const [, file] of read(f).matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([\w./-]+\w)/g)) expect(existsSync(join(ROOT, file)), `${f}: ${file}`).toBe(true);
    }
  });

  it('show the builder a workflow.json the engine takes', async () => {
    const spec = JSON.parse(/```json\n([^]*?)```/.exec(read('skills/build/builder.md'))?.[1].replaceAll(/<(\w+)>/g, '$1') ?? '') as object;
    const dir = folder(spec, { 'prompts/write.md': 'x', 'gates/list-files': '#!/bin/sh\n', 'gates/written-ok': '#!/bin/sh\necho none; exit 1\n', 'gates/close': '#!/bin/sh\n' });
    expect((await folderCheck(dir, project(), { agent: 'xp-engine:agent' })).filter(c => c.status === 'FAIL')).toEqual([]);
  });

  // Seen in a real session: the driver and the skill were both named run, and the driver's text came where the skill's was asked for.
  it('share no name with a workflow of the plugin, which would stand before the skill', () => {
    const names = readdirSync(join(ROOT, 'workflows')).map(f => /name: '([\w-]+)'/.exec(read(`workflows/${f}`))?.[1]);
    expect(names).toContain('drive');
    expect(readdirSync(join(ROOT, 'skills')).filter(s => names.includes(s))).toEqual([]);
  });

  it('open a build by saying in one line what xp-engine is', () => {
    expect(read('skills/build/SKILL.md')).toMatch(/Your first words are this line, in the person's language, with nothing about it before: "xp-engine [^"\n]+"/);
  });

  it('start on the person\'s words, with no click of the plugin\'s own before them', () => {
    for (const s of ['build', 'run', 'improve']) expect(read(`skills/${s}/SKILL.md`)).toMatch(new RegExp(`^---\\nname: ${s}\\ndescription: Use when the person [^\\n]+\\n---\\n`));
    expect(read('hooks/hooks.json')).not.toMatch(/"Skill"|UserPromptExpansion/);
  });
});

describe('the pipeline jobs', () => {
  it('run a checkout\'s new files on the engine\'s own tag, the workflow accepted in the job, the login in one step alone', () => {
    for (const f of ['github', 'gitlab']) {
      const job = read(`skills/run/${f}.yml`);
      expect(job).toContain('--branch engine-vVERSION ');
      expect(job).toMatch(/xp-engine NAME mark[^]*xp-engine-ci NAME "\$@"/);
      expect(job).not.toMatch(/pull_request:|merge_request_event/);
    }
    expect(read('skills/run/github.yml').match(/CLAUDE_CODE_OAUTH_TOKEN: /g)).toHaveLength(1);
    expect(read('skills/run/gitlab.yml')).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
    for (const said of ['Hiding it stops accidents, not attacks.', 'Never start this job from a pull request.', 'In a public repository everybody can read the reports.']) expect(read('skills/run/ci.md')).toContain(said);
  });

  // Seen on a real runner: NAME inside GITHUB_REF_NAME, replaced as ci.md says, left a variable nobody sets.
  it('keep every other name whole when the words ci.md names are replaced literally', () => {
    const values = { NAME: 'zz-flow', VERSION: '9.9.9', IMAGE: 'zz-image' };
    for (const f of ['github', 'gitlab']) {
      const job = Object.entries(values).reduce((j, [word, value]) => j.replaceAll(word, value), read(`skills/run/${f}.yml`));
      expect(job.match(/\w+(?:zz-flow|zz-image)|(?:zz-flow|zz-image|9\.9\.9)\w+/g), f).toBeNull();
      expect(job).toContain('--branch engine-v9.9.9 ');
    }
    expect(read('skills/run/github.yml')).toContain('--base "$BASE"');
  });

  // GitHub keeps one pending run per group and cancels the one before; a trigger filtered by `if` skips run, not propose.
  // GitLab cancels a pipeline on the branch whose jobs have not started yet when the next push lands.
  it('let no GitLab push cancel a waiting run', () => {
    expect(read('skills/run/gitlab.yml')).toMatch(/^workflow:\n  auto_cancel:\n    on_new_commit: none\n/m);
  });

  it('drop no waiting run, and propose nothing after a skipped one', () => {
    const job = read('skills/run/github.yml');
    expect(job).not.toMatch(/^concurrency:/m);
    expect(job).toContain("if: ${{ !cancelled() && needs.run.result != 'skipped' }}");
  });

  // The older ones cannot fetch a repository whose object names are SHA-256.
  it('take the actions a real runner was green on', () => {
    expect([...new Set(read('skills/run/github.yml').match(/actions\/[\w-]+@v\d+/g))].sort()).toEqual(['actions/checkout@v7', 'actions/download-artifact@v8', 'actions/upload-artifact@v7']);
  });
});
