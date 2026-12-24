// Run: node --test test/bash-guard.test.js
//
// The generated `run/<name>/bash-guard.sh` is RUN here, not read: it is the one
// PreToolUse hook allowed to speak, and what it denies is a judgement about
// shell syntax that no source-shape assertion can stand in for. Hands 811 and
// 812 each swept a red-proof subagent's in-flight revert into a commit with
// `git add -A`, so a false NEGATIVE here costs a ticket; a false positive costs
// a hand one retry. The table below is the contract, exercised through real
// stdin against the real bytes cli-hooks writes.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const cp = require('child_process');
const { createCliHooks } = require('../cli-hooks');
const { pathFor } = require('../clodex-paths');
const { mkTmpRoot } = require('./lib/tmp-roots');

const CASE_REASON = 'a `case` inside a double-quoted $(…) or backtick cannot be examined safely:'
  + ' unquote the substitution or move the case statement out of it';

const OPEN_REASON = 'a `case` inside a double-quoted $(…) kept the substitution open to the end of the line:'
  + ' unquote the substitution or move the case statement out of it';

const REASON = 'ticket t9: stage only the paths you edited (git add <path>…)'
  + ' — a whole-tree add sweeps a subagent\'s in-flight revert into your commit.';

function guardScript() {
  const REGISTRY_DIR = mkTmpRoot('clodex-guard-');
  const h = createCliHooks({
    REGISTRY_DIR,
    memoryStore: { list: () => [] },
    getUiSettings: () => ({ get: () => ({ statusline: { claude: [], claudeCommand: '' } }) }),
    nodeInterp: process.execPath,
  });
  h.setupClaudeHook('agent1');
  return pathFor(REGISTRY_DIR, 'agent1', 'bashGuardScript');
}

function run(script, command, env = { CLODEX_TICKET: 't9' }) {
  const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
  return cp.execFileSync('bash', [script], {
    timeout: 30000, killSignal: 'SIGKILL',
    input, encoding: 'utf-8', env: { ...process.env, ...env },
  });
}

const TABLE = [
  { cmd: 'git add -A', want: 'deny' },
  { cmd: 'git add --all', want: 'deny' },
  { cmd: 'git add .', want: 'deny' },
  { cmd: 'git add --no-ignore-removal', want: 'deny' },
  { cmd: 'git add -u', want: 'deny' },
  { cmd: 'git add --update', want: 'deny' },
  { cmd: 'git add :/', want: 'deny' },
  { cmd: 'cd sub && git add -A', want: 'deny' },
  { cmd: 'git status && git add -A && git commit -m x', want: 'deny' },
  { cmd: 'git status; git add .', want: 'deny' },
  { cmd: 'git -C /tmp/wt add -A', want: 'deny' },
  { cmd: 'git add -Av', want: 'deny' },
  { cmd: 'git add *', want: 'deny' },
  { cmd: '/usr/bin/git add -A', want: 'deny' },
  { cmd: 'command git add -A', want: 'deny' },
  { cmd: 'env FOO=1 git add -A', want: 'deny' },
  { cmd: 'git commit -am x', want: 'deny' },
  { cmd: 'git commit -qa -m x', want: 'deny' },
  { cmd: 'git commit --all -m x', want: 'deny' },
  { cmd: 'git commit -a', want: 'deny' },

  // A NEWLINE separates commands exactly as `;` does, and stage-then-commit
  // across two lines is the default shape a hand writes. Treated as plain token
  // whitespace it collapses into one segment whose subcommand is whatever the
  // FIRST line ran, and the `git add -A` behind it is never examined at all.
  { cmd: 'git status\ngit add -A', want: 'deny' },
  { cmd: 'cd sub\ngit commit -am x', want: 'deny' },
  { cmd: 'git commit -m x\ngit add -A', want: 'deny' },
  { cmd: 'git add \\\n-A', want: 'deny' },
  { cmd: 'git \\\nadd -A', want: 'deny' },
  { cmd: 'git add "-\\\nA"', want: 'deny' },
  { cmd: '`git add -A`', want: 'deny' },
  { cmd: 'echo `git add -A`', want: 'deny' },
  { cmd: 'echo $(git add -A)', want: 'deny' },
  { cmd: 'echo "`git add -A`"', want: 'deny' },
  { cmd: 'echo "$(git add -A)"', want: 'deny' },
  { cmd: 'echo "a `git add -A` b"', want: 'deny' },
  { cmd: 'echo "$(echo "x" $(true)) $(git add -A)"', want: 'deny' },
  { cmd: "echo '`git add -A`'", want: 'pass' },
  { cmd: 'echo "\\`git add -A\\`"', want: 'pass' },
  { cmd: 'echo "\\$(git add -A)"', want: 'pass' },
  { cmd: 'echo "$(git status) git add -A"', want: 'pass' },
  { cmd: 'echo "$(case x in x) git add -A;; esac)"', want: 'deny' },
  { cmd: 'echo "$(case x in a) true;; *) git add -A;; esac)"', want: 'deny' },
  { cmd: 'echo "$(true # )\ngit add -A)"', want: 'deny' },
  { cmd: 'echo "$(case x in x) echo hi;; esac)"', want: 'pass' },
  { cmd: 'echo "$(echo ${#x})"; git add -A', want: 'deny' },
  { cmd: 'echo "`true #`"; git add -A', want: 'deny' },
  { cmd: 'echo "$(x; "case" y)"; git add -A', want: 'deny' },
  { cmd: 'echo "$(echo `true #`; git add -A) "', want: 'deny' },
  { cmd: 'echo "$(echo "$(x)case")"; git add -A', want: 'deny' },
  { cmd: 'echo "$(echo `echo "$(true #)"`; git add -A) "', want: 'deny' },
  { cmd: 'echo "`echo "$(true #)"`"; git add -A', want: 'deny' },
  { cmd: 'echo "$(echo "$(x)"case)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(echo "$(x)" case)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(echo $(x) case)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(echo {a,b} case)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$({ case x in x) git add -A;; esac; })"', want: 'deny' },
  { cmd: 'echo "$(echo `x` case)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(case x in x) echo hi;; esac) git add -A"', want: 'pass' },
  { cmd: "git commit -m \"$(cat <<'EOF'\nfix the edge case\nEOF\n)\"", want: 'pass' },
  { cmd: 'echo "$(if :; then case x in x) git add -A;; esac; fi)"', want: 'deny' },
  { cmd: 'echo "$(! case x in x) git add -A;; esac)"', want: 'deny' },
  { cmd: 'echo "$(coproc case x in x) git add -A;; esac)"', want: 'deny' },
  { cmd: 'echo "$(echo then case)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(a=(case x); echo)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(echo $(( case + 1 )))"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(-x case)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(a=() case)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(@() case)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(@( ) case)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(case x in (case) a;; esac)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(echo @(case|x))"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(time -x case)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(time -p -p case)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(time -p case x in x) echo hi;; esac)"', want: 'pass' },
  { cmd: 'echo "$(time -p -- case x in x) echo hi;; esac)"', want: 'pass' },
  { cmd: 'echo "$(time -- case x in x) echo hi;; esac)"', want: 'pass' },
  { cmd: 'echo "$(time -- -p case)"; git add -A', want: 'deny', reason: CASE_REASON },
  { cmd: "git commit -m \"$(cat<<'EOF'\nfix the edge case\nEOF\n)\"", want: 'pass' },
  { cmd: 'echo "$(x;; case) $(echo ok"', want: 'deny', reason: OPEN_REASON },
  { cmd: 'echo "$(x;; case) `echo ok"', want: 'deny', reason: OPEN_REASON },
  { cmd: 'echo "$(x;; case) $(cat <<EOF\ny\nEOF\n"', want: 'deny', reason: OPEN_REASON },
  { cmd: 'echo "$(x;; case) "$(echo ok"', want: 'deny', reason: OPEN_REASON },
  { cmd: 'echo "$(x;; case) "`echo ok"', want: 'deny', reason: OPEN_REASON },
  { cmd: 'echo "$(cat <<EOF\ncase\nEOF\n)"; git add -A', want: 'deny', reason: OPEN_REASON },
  { cmd: "git commit -m \"$(cat <<'EOF'\ncase x in\nEOF\n)\"; git add -A", want: 'deny', reason: OPEN_REASON },
  { cmd: 'echo "$(case x in x) echo ok;; esac) $(echo ok)"', want: 'pass' },

  { cmd: 'git add a.js b.js', want: 'pass' },
  { cmd: 'git add cli-hooks.js test/bash-guard.test.js', want: 'pass' },
  { cmd: 'git add -p', want: 'pass' },
  { cmd: 'git add ./cli-hooks.js', want: 'pass' },
  { cmd: 'git status', want: 'pass' },
  { cmd: 'git commit -m "add -A everywhere"', want: 'pass' },
  { cmd: 'git commit -m x', want: 'pass' },
  { cmd: 'echo "git add -A"', want: 'pass' },
  { cmd: 'grep -rn "git add -A" docs', want: 'pass' },
  { cmd: 'ls -A', want: 'pass' },
  // A backslash-newline is a CONTINUATION, not a separator: the escape branch
  // consumes it before the newline split can see it, so this stays ONE `git
  // add` of two paths rather than a second segment starting at `b.js`.
  { cmd: 'git add a.js \\\n  b.js', want: 'pass' },
  { cmd: 'echo hi\ngit status', want: 'pass' },
];

test('the guard denies every whole-tree stage and passes everything else', () => {
  const script = guardScript();

  // ENTER: the row the whole hook exists for. If the table is ever reduced or
  // reshaped into something the loop below iterates vacuously, this fails first
  // and names what went missing — a table of only `pass` rows would otherwise
  // report a green while the guard denied nothing at all.
  assert.ok(TABLE.some((r) => r.cmd === 'git add -A' && r.want === 'deny'),
    'the `git add -A` deny row must be in the table');
  assert.ok(TABLE.filter((r) => r.want === 'deny').length >= 10);

  for (const { cmd, want, reason } of TABLE) {
    const out = run(script, cmd);
    if (want === 'pass') {
      assert.strictEqual(out, '', `must PASS: ${cmd}`);
      continue;
    }
    let parsed;
    try { parsed = JSON.parse(out); } catch {
      assert.fail(`must DENY with hook JSON: ${cmd} — got ${JSON.stringify(out)}`);
    }
    assert.deepStrictEqual(parsed, {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason || REASON,
      },
    }, `deny shape for: ${cmd}`);
  }
});

const KILL_REASON = 'kill by pid, never by pattern: run pgrep -lf <pattern> first, read the list,'
  + ' then kill <pid>. On macOS pkill/killall stop parsing options at the first pattern, so flags'
  + ' after it become more patterns and -f cat matches every /Applications binary; a group or -1'
  + ' target kills the whole login. For a command that may hang, use timeout or a background run'
  + ' instead of a kill afterwards.';

const KILL_TABLE = [
  { cmd: 'pkill -f "cat" -U 501 -x', want: 'deny' },
  { cmd: 'pkill node', want: 'deny' },
  { cmd: 'killall Electron', want: 'deny' },
  { cmd: 'sudo pkill -9 -f foo', want: 'deny' },
  { cmd: 'pgrep -f foo | xargs kill -9', want: 'deny' },
  { cmd: 'pgrep -f foo | xargs -n1 kill', want: 'deny' },
  { cmd: 'pgrep -f foo | xargs -I{} kill -9 {}', want: 'deny' },
  { cmd: 'pgrep -f foo | xargs -I {} kill {}', want: 'deny' },
  { cmd: 'kill -9 -1', want: 'deny' },
  { cmd: 'kill -TERM -- -1234', want: 'deny' },
  { cmd: 'kill 0', want: 'deny' },
  { cmd: 'echo "`kill -9 -1`"', want: 'deny' },
  { cmd: 'x="`kill 0`"', want: 'deny' },
  { cmd: 'echo "$(kill -9 -1)"', want: 'deny' },
  { cmd: 'echo "$(case x in x) kill -9 -1;; esac)"', want: 'deny' },
  { cmd: 'echo "$(! case x in x) kill -9 -1;; esac)"', want: 'deny' },
  { cmd: 'echo "$(if true; then case x in x) kill -9 -1;; esac; fi)"', want: 'deny' },
  { cmd: 'echo "$(time case x in x) kill -9 -1;; esac)"', want: 'deny' },
  { cmd: 'echo "$(time -p case x in x) kill -9 -1;; esac)"', want: 'deny' },
  { cmd: 'echo "$(while case x in x) kill -9 -1;; esac; do break; done)"', want: 'deny' },
  { cmd: 'echo "$( (case x in x) a;; y) kill -9 -1;; esac) )"', want: 'deny' },
  { cmd: 'echo "$(f() { case x in x) kill -9 -1;; esac; }; f)"', want: 'deny' },
  { cmd: 'echo "$(function f { case x in x) kill -9 -1;; esac; }; f)"', want: 'deny' },
  { cmd: 'echo "$(coproc n case x in x) kill -9 -1;; esac)"', want: 'deny' },
  { cmd: 'echo "$(function f() { case x in x) kill -9 -1;; esac; }; f)"', want: 'deny' },
  { cmd: 'echo "$(f () { case x in x) kill -9 -1;; esac; }; f)"', want: 'deny' },
  { cmd: 'echo "$(function f () { case x in x) kill -9 -1;; esac; }; f)"', want: 'deny' },
  { cmd: 'echo "$(f ( ) { case x in x) kill -9 -1;; esac; }; f)"', want: 'deny' },
  { cmd: 'echo "$(function case { case x in x) kill -9 -1;; esac; }; :)"', want: 'deny', reason: CASE_REASON },
  { cmd: 'kill -9 \\\n-1', want: 'deny' },
  { cmd: 'kill \\\n0', want: 'deny' },
  { cmd: 'timeout 5 pkill foo', want: 'deny' },
  { cmd: 'A=1 command pkill foo', want: 'deny' },
  { cmd: 'echo "$(echo case)"', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(x;; case) kill -9 -1;; esac)"', want: 'deny' },
  { cmd: 'echo "`case x in x) kill -9 -1;; esac`"', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(!(case|x)) kill -9 -1"', want: 'deny' },
  { cmd: 'echo "$(time -x case)"; kill -9 -1', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(time -p -p case)"; pkill node', want: 'deny', reason: CASE_REASON },
  { cmd: 'echo "$(x;; case) echo ok)"', want: 'deny', reason: OPEN_REASON },
  { cmd: 'echo "$(!(case|x)) echo ok"', want: 'deny', reason: OPEN_REASON },
  { cmd: 'echo "$(cat <<EOF\ncase\nEOF\n)"; kill -9 -1', want: 'deny', reason: OPEN_REASON },

  { cmd: 'kill 1234', want: 'pass' },
  { cmd: 'kill -9 1234 5678', want: 'pass' },
  { cmd: 'kill -s TERM 1234', want: 'pass' },
  { cmd: 'kill -0 1234', want: 'pass' },
  { cmd: 'kill -l', want: 'pass' },
  { cmd: 'pgrep -lf cat', want: 'pass' },
  { cmd: 'echo "run pkill later"', want: 'pass' },
  { cmd: 'git log --grep pkill', want: 'pass' },
  { cmd: 'ps aux | grep pkill', want: 'pass' },
  { cmd: 'echo "$(case x in x) echo hi;; esac)"', want: 'pass' },
  { cmd: "echo 'case'", want: 'pass' },
  { cmd: 'echo "case"', want: 'pass' },
  { cmd: 'echo "$(echo \\"case\\")"', want: 'pass' },
];

function runUnticketed(script, command) {
  const env = { ...process.env };
  delete env.CLODEX_TICKET;
  const r = cp.spawnSync('bash', [script], {
    timeout: 30000, killSignal: 'SIGKILL',
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }),
    encoding: 'utf-8', env,
  });
  assert.strictEqual(r.status, 0, `exit 0 on: ${command}`);
  return r.stdout;
}

function runUnticketedAsync(script, command) {
  const env = { ...process.env };
  delete env.CLODEX_TICKET;
  return new Promise((resolve, reject) => {
    const child = cp.spawn('bash', [script], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    let stdout = '';
    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout }));
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }));
  });
}

async function poolMap(items, width, fn) {
  const out = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane));
  return out;
}

test('every seat, ticket or not, is refused a pattern kill and allowed a pid kill', async () => {
  const script = guardScript();
  assert.ok(KILL_TABLE.some((r) => r.cmd === 'pkill -f "cat" -U 501 -x' && r.want === 'deny'));
  assert.ok(KILL_TABLE.filter((r) => r.want === 'deny').length >= 11);

  const runs = await poolMap(KILL_TABLE, 8, (row) => runUnticketedAsync(script, row.cmd));
  for (const [i, { cmd, want, reason }] of KILL_TABLE.entries()) {
    assert.strictEqual(runs[i].status, 0, `exit 0 on: ${cmd}`);
    const out = runs[i].stdout;
    if (want === 'pass') {
      assert.strictEqual(out, '', `must PASS: ${cmd}`);
      continue;
    }
    let parsed;
    try { parsed = JSON.parse(out); } catch {
      assert.fail(`must DENY with hook JSON: ${cmd} — got ${JSON.stringify(out)}`);
    }
    assert.deepStrictEqual(parsed, {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason || KILL_REASON,
      },
    }, `deny shape for: ${cmd}`);
  }
});

test('the kill reason carries the pgrep correction, names no ticket, and stays under 400 bytes', () => {
  const script = guardScript();
  const reason = JSON.parse(runUnticketed(script, 'pkill node')).hookSpecificOutput.permissionDecisionReason;
  assert.match(reason, /pgrep -lf/);
  assert.ok(!/ticket/.test(reason), 'the kill rule fires without a ticket, so its reason must not name one');
  assert.ok(Buffer.byteLength(reason, 'utf-8') <= 400, `reason is ${Buffer.byteLength(reason, 'utf-8')} bytes`);

  const ticketed = JSON.parse(run(script, 'pkill node', { CLODEX_TICKET: 't417' }));
  assert.strictEqual(ticketed.hookSpecificOutput.permissionDecisionReason, reason);
});

test('the reason names the ticket that is being guarded', () => {
  // The id is interpolated from the seat's env, not baked at generation: one
  // script serves whatever ticket the seat currently holds, and a hand reading
  // the refusal must see its OWN id or the message reads as someone else's.
  const script = guardScript();
  const out = JSON.parse(run(script, 'git add -A', { CLODEX_TICKET: 't417' }));
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /^ticket t417: stage only the paths you edited/);
});

test('no ticket marker, no git-add deny — the stage rule stays ticket-gated', () => {
  const script = guardScript();
  // Spawned with CLODEX_TICKET actively removed rather than emptied: an
  // inherited one from the seat running this suite would make the assertion
  // pass for the wrong reason.
  const env = { ...process.env };
  delete env.CLODEX_TICKET;
  const r = cp.spawnSync('bash', [script], {
    timeout: 30000, killSignal: 'SIGKILL',
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git add -A' } }),
    encoding: 'utf-8', env,
  });
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, '');
});

test('a malformed payload passes the call through rather than denying it', () => {
  // Fail-OPEN on garbage: this hook sits in front of every Bash call a ticket
  // seat makes, so an unparseable payload that denied would wedge the seat
  // entirely. A missed whole-tree add is recoverable; a seat that cannot run
  // any command is not.
  const script = guardScript();
  for (const raw of ['', 'not json at all', '{]', '{"tool_name":"Bash"}', '{"tool_input":{"command":123}}']) {
    const r = cp.spawnSync('bash', [script], {
      timeout: 30000, killSignal: 'SIGKILL',
      input: raw, encoding: 'utf-8', env: { ...process.env, CLODEX_TICKET: 't9' },
    });
    assert.strictEqual(r.status, 0, `exit 0 on ${JSON.stringify(raw)}`);
    assert.strictEqual(r.stdout, '', `silent on ${JSON.stringify(raw)}`);
  }
});

test('the guard is executable and self-contained', () => {
  const script = guardScript();
  const st = fs.statSync(script);
  assert.strictEqual(st.mode & 0o777, 0o700);
});
