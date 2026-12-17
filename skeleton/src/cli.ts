#!/usr/bin/env node
// `xp-skeleton`: the engine running the skeleton workflow; no verbs of its own.
import { main } from '@xp/engine';
import { skeleton } from './workflow.js';

// A closed pipe (`| head`) ends quietly, not with a stack trace.
process.stdout.on('error', e => { if ((e as NodeJS.ErrnoException).code === 'EPIPE') process.exit(0); throw e; });
process.exitCode = await main(skeleton, process.argv.slice(2), {});
