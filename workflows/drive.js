export const meta = { name: 'drive', description: 'Run a workflow folder on a project: the engine loops, this session dispatches the agents it names, until a halt or done. Args: {"dir": "<project>", "folder": "<workflow folder, or a shipped one by name>"}', phases: [{ title: 'Run' }] }
// The loop with no model deciding: a Bash-only relay runs `xp-engine <folder> step`, the script dispatches what it names on the plugin's agent.
let a = args
if (typeof a === 'string') { try { a = JSON.parse(a) } catch (e) { const [dir, folder] = a.trim().split(/\s+/); a = { dir, folder } } }
// The plugin's own xp-engine when the args name it: another copy first on PATH is never the one that runs.
const engine = a.bin ? `"${a.bin}"` : 'xp-engine'
const LINE = { type: 'object', properties: { line: { type: 'string' } }, required: ['line'] }
// In a run's own copy one plain command, the same at each step: a person's "don't ask again" holds for the whole run.
const word = (w) => /^[\w./-]+$/.test(w) ? w : `"${w}"`
const own = /\/xp\/runs\/[^/]+\/[^/]+$/.test(a.dir) && `${a.bin ? word(`${a.bin}-step`) : 'xp-engine-step'} ${word(a.dir)} ${word(a.folder)}`
const step = (verify) => agent(own || `( cd "${a.dir}" && ${engine} "${a.folder}" step${verify ? ' --verify' : ''} --bg ) 2>&1 | tail -1`,
  { phase: 'Run', agentType: 'xp-engine:relay', model: 'haiku', effort: 'low', schema: LINE })

let verify = false, lost = false
for (;;) {
  let r = await step(verify)
  // PENDING: the step still runs in the background; the same command waits for it again.
  while (r && r.line === 'PENDING') r = await step(verify)
  let next = null
  try { next = JSON.parse(r.line) } catch (e) { next = null }
  // halt or done: the session's turn; anything else (a refusal on stderr, a broken relay) is asked once more, then a halt in its last line.
  // Of a run in a copy the engine says what the person is told, and no more is the session's to do.
  if (next && (next.halt || next.done)) return next.say ? { ...next, now: 'Tell the person what `say` says. Open no file it names, run nothing.' } : next
  if (!next || !next.step) {
    if (lost) return { halt: `no step from the engine, its last line: ${r ? r.line : null}` }
    // Once a run, the plain step, as a relaunch asks: a --verify could judge a hand-out no agent got.
    lost = true; verify = false
    continue
  }
  verify = true
  const dispatches = next.parts ? next.parts.map(p => ({ ...p, label: `${next.step}/${p.part}` })) : [{ ...next, label: next.step }]
  // Another harness: the engine plays it, the relay waits; Claude: this session's subagent.
  const play = (d) => agent(`( cd "${a.dir}" && ${engine} "${a.folder}" play "${d.label}" --bg ) 2>&1 | tail -1`, { phase: 'Run', agentType: 'xp-engine:relay', model: 'haiku', effort: 'low', schema: LINE })
  const played = async (d) => { let r = await play(d); while (r && r.line === 'PENDING') r = await play(d); return r && r.line === JSON.stringify({ played: d.label }) ? null : { halt: `${d.label} on ${d.harness}: ${r ? r.line : null}` } }
  const results = await Promise.all(dispatches.map(d => {
    log(`${d.label} attempt ${d.attempt}`)
    if (d.harness && d.harness !== 'claude') return played(d)
    return agent(`Read ${d.promptFile} with the Read tool and follow it exactly as your task.`, { phase: 'Run', agentType: d.agent, model: d.model }).then(() => null)
  }))
  const broken = results.find(r => r)
  if (broken) return broken
}
