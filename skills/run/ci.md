# A workflow in the person's pipeline

GitHub or GitLab: the remote says it. Copy `${CLAUDE_PLUGIN_ROOT}/skills/run/github.yml` to `.github/workflows/<name>.yml`, or `gitlab.yml` beside it into their `.gitlab-ci.yml`. In it `NAME` becomes the workflow's name, `VERSION` the version in `${CLAUDE_PLUGIN_ROOT}/package.json`, `main` their main branch, `IMAGE` `node:24`, or `$CI_REGISTRY_IMAGE/xp-tools` where `.xp-engine/sandbox/Containerfile` is there. Change nothing else; commit and push nothing.

It runs on each file newly pushed to `inbox/`, or on the one named when a person starts it, and proposes the result as a pull or merge request with the report. A stopped run makes the job red and leaves its finished steps in the job's files. Another trigger writes its input outside the checkout (`$RUNNER_TEMP`), or that file lands in the request too.

Tell them what only they can do, once:
- the workflow and the job file on the main branch
- `claude setup-token` in their own terminal, the token never shown to you. GitHub: an environment `xp-engine`, open to the main branch only, with the secret `CLAUDE_CODE_OAUTH_TOKEN`, and Actions allowed to create pull requests. GitLab: the variable of that name, protected and masked, scope `xp-run`; a push token as `XP_PUSH_TOKEN`, the same, scope `xp-propose`
- GitLab with a Containerfile: build the engine's `sandbox/` as the base, theirs on it, and push it as `xp-tools` to the project's registry, again after each change of it

And say these three in full:
- "Project code in a check can still read the login from the same user's other processes, other job variables and the home folder. Hiding it stops accidents, not attacks."
- "Whoever can change the main branch decides what runs with your login. Never start this job from a pull request."
- In a public repository everybody can read the reports.
