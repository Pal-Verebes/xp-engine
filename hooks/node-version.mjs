// At session start: a Node older than the engine needs, said here once, where every later command of the plugin would fail.
if (Number(process.versions.node.split('.')[0]) < 22) process.stdout.write(JSON.stringify({ systemMessage: `xp-engine needs Node 22 or later; this machine runs ${process.version}` }));
