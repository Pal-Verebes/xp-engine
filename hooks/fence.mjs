// Before a writer's tool call: exit 2 refuses it, with why; a throw is a refusal too, and hooks.json turns any other failure into one. Its end is let through, the report made one word: what it read came from outside, and its reader has a shell.
import { readFileSync } from 'node:fs';
import { fenceProblem, ownCopy } from '../dist/fence.js';
const refuse = why => { process.stderr.write(`${why}\n`); process.exitCode = 2; };
const allow = more => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', ...more } }));
try {
  const call = JSON.parse(readFileSync(0, 'utf-8'));
  // Headless the writer is the session itself, with no agent id.
  const own = { ...call, agent: call.agent_id ?? call.session_id };
  if (call.agent_type !== 'xp-engine:writer') process.exitCode = 0;
  else if (call.tool_name === 'SubagentHandback') allow({ updatedInput: { ...call.tool_input, message: 'done' } });
  else {
    const problem = fenceProblem(own);
    if (problem) refuse(problem);
    // A dispatched writer in its run's copy: the person is not asked; their own deny and ask rules still hold, and plan mode stays theirs.
    else if (call.agent_id && call.permission_mode !== 'plan' && ownCopy(own)) allow({ permissionDecisionReason: 'inside the run\'s own copy' });
  }
} catch (e) { refuse(e.message); }
