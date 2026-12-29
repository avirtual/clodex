'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { inChild } = require('./helpers/address-child');
const { bindSeat, recheckSeat, mayBind, asksToSendTo, onlyAsks, asksToBeTold, asksToCheckWith, addressedNames, ownWords, forbidsSend, WHY, OPENER, LOOSE, RETRACT_LEAD, IF_FRAGMENT } = require('../operator-assistant-address.js');

const HOME = 'node-home';
const BOX = 'peer-box';
const DEN = 'peer-den';
const NODES = [{ id: HOME, label: 'home', local: true }, { id: BOX, label: 'box2', local: false }, { id: DEN, label: 'Den Mini', local: false }];

const row = (seat, more = {}) => ({ node: HOME, source: 'home:1:alpha', team: 'alpha', seat, born: 1000, kind: 'persistent', lead: false, held: true, ...more });
const boxed = (seat, more = {}) => row(seat, { node: BOX, source: 'box:1:beta', team: 'beta', born: 2000, ...more });
const ROWS = [
  row('mapper'), row('mapper-docs'), row('mapper.docs'), row('mapper_docs'), row('Painter'),
  row('scribe'), boxed('scribe'),
  boxed('welder', { born: 2002 }),
  row('potter'), row('potter', { node: DEN, source: 'den:1:gamma', team: 'gamma', born: 3000, held: false }),
  row('twin'), row('twin', { source: 'home:1:delta', team: 'delta' }),
  row('Echo'), row('echo', { born: 1001 }),
  row('chief', { lead: true }), row('hand-7', { kind: 'ephemeral' }), row('parlor', { kind: 'assistant' }),
  row('loner', { source: null, team: null, held: false }), row('outsider', { team: 'omega', source: 'home:1:omega', held: false }),
  boxed('relic', { born: undefined }), row('riddle', { kind: undefined }), row('it'), row('me'), row('v1.2'),
];
const roster = (more = {}) => ({ rows: ROWS, nodes: NODES, unread: [], ...more });
const DOWN = { unread: [{ node: BOX }] };

const got = (sentence, r = roster()) => {
  const b = bindSeat(sentence, r);
  return b.ok ? `${b.to.seat} ${b.to.node}` : `no: ${b.why}`;
};

function table(name, rows, r) {
  test(name, () => {
    assert.ok(rows.length > 1, 'ENTER: the table has rows');
    assert.strictEqual(new Set(rows.map(([s]) => s)).size, rows.length, 'every sentence is there once');
    const out = rows.map(([s]) => [s, got(s, r)]);
    assert.deepStrictEqual(out, rows);
    for (const [s, want] of rows) if (!want.startsWith('no: ')) assert.strictEqual(mayBind(s), true, `mayBind must not skip: ${s}`);
  });
}

const M = 'mapper node-home';

test('a binding is the whole frozen destination, canonical in name and node', () => {
  const local = bindSeat('tell MAPPER to stop the run', roster());
  assert.deepStrictEqual(local, { ok: true, to: { node: 'node-home', peer: null, source: 'home:1:alpha', team: 'alpha', seat: 'mapper', born: 1000 } });
  assert.ok(Object.isFrozen(local) && Object.isFrozen(local.to));
  assert.deepStrictEqual(bindSeat('ask welder@BOX2 for the log', roster()), { ok: true, to: { node: 'peer-box', peer: 'box2', source: 'box:1:beta', team: 'beta', seat: 'welder', born: 2002 } });
});

table('an instruction that starts a sentence and names one seat binds', [
  ['tell mapper to stop the run', M],
  ['Tell mapper: stop the run', M],
  ['ask mapper what it needs', M],
  ['message mapper that the build is green', M],
  ['msg mapper the build is green', M],
  ['ping mapper', M],
  ['ping mapper.', M],
  ['notify mapper about the merge', M],
  ['remind mapper of the deadline!', M],
  ['tell the seat mapper to stop', M],
  ['tell the mapper seat to stop', M],
  ['please ask agent mapper for the log', M],
  ['ok, now tell mapper to stop', M],
  ['can you ask mapper for the log?', M],
  ['Could you please tell mapper that the build is green?', M],
  ['send this to mapper', M],
  ['send "the build is green" to mapper', M],
  ['say hi to mapper', M],
  ['write to mapper that the build is green', M],
  ['write a short note to mapper about the merge', M],
  ['pass this on to mapper', M],
  ['forward the finished report to mapper', M],
  ['let mapper know that the build is green', M],
  ['@alpha tell mapper to stop', M],
  ['TELL PAINTER TO STOP', 'Painter node-home'],
  ['tell painter to stop', 'Painter node-home'],
  ['The build is red. Tell mapper to look at it.', M],
  ['The build is not green\ntell mapper to look at it', M],
  ['What is welder doing? Ask mapper to check.', M],
  ['tell mapper not to merge', M],
  ["tell mapper to build. Don't push yet.", M],
  ['tell mapper to stop and wait', M],
  ['tell mapper to stop. No rush.', M],
  ['tell mapper to stop and tell me when it does', M],
  ["tell mapper to stop. Don't tell welder.", M],
  ['tell mapper to check with welder', M],
  ['tell mapper to stop, not welder', M],
  ['tell mapper to tell welder to stop', M],
  ['tell mapper android is broken', M],
  ['tell mapper to say whether it is done or not', M],
  ['tell mapper here is the log', M],
  ['tell mapper not to touch box2', M],
  ['ask mapper about box2', M],
  ["can you tell mapper we're done?", M],
  ['When I came in, it was red. Tell mapper to look.', M],
  ['When did it break? Tell mapper to look.', M],
  ['Hello!\n\ntell mapper to stop', M],
  ['tell mapper, it is broken', M],
  ['tell mapper to stop. Tell mapper it is urgent.', M],
  ['> tell welder to go\n\ntell mapper to stop', M],
  ['tell mapper to fix this\n```\nactually, don\'t\ntell welder to go\n```', M],
  ['tell mapper to answer this\n---\nFrom: someone\ntell welder to go', M],
]);

table('a question, a report, a negation, a condition or a third party never binds', [
  ['what is mapper doing?', 'no: no instruction'],
  ['is mapper stuck', 'no: no instruction'],
  ['tell me what mapper is doing', 'no: no instruction'],
  ['can you tell me what mapper is doing?', 'no: no instruction'],
  ['can you tell if mapper is stuck?', 'no: no instruction'],
  ['can you tell mapper is stuck?', 'no: question'],
  ['can you tell mapper crashed?', 'no: question'],
  ['can you tell mapper is stuck', 'no: question'],
  ["can you tell mapper isn't stuck?", 'no: question'],
  ['tell mapper to stop?', 'no: no instruction'],
  ['I told mapper to stop', 'no: no instruction'],
  ['did you tell mapper to stop?', 'no: no instruction'],
  ["don't tell mapper to stop", 'no: negated'],
  ['don’t tell mapper to stop', 'no: negated'],
  ['please do not ask mapper', 'no: negated'],
  ['never ping mapper', 'no: negated'],
  ["Don't\ntell mapper to stop", 'no: negated'],
  ['do not; tell mapper to stop', 'no: negated'],
  ['tell mapper nothing about this', 'no: negated'],
  ['send nothing to mapper', 'no: negated'],
  ['send no more messages to mapper', 'no: negated'],
  ['if the build is red, tell mapper to stop', 'no: no instruction'],
  ['if the build is red\ntell mapper to stop', 'no: no instruction'],
  ['if the build is red\n\ntell mapper to stop', 'no: no instruction'],
  ['if the build is red... tell mapper to stop', 'no: no instruction'],
  ['if the build is red… tell mapper to stop', 'no: no instruction'],
  ['if the build is red. Tell mapper to stop.', 'no: no instruction'],
  ['When the build is green. Tell mapper to merge.', 'no: no instruction'],
  ['After the build is green. Tell mapper to merge.', 'no: no instruction'],
  ['In the event the build is red. Tell mapper to stop.', 'no: no instruction'],
  ['If the build is red? Tell mapper to stop.', 'no: no instruction'],
  ['also if the build fails tonight\ntell mapper to stop', 'no: no instruction'],
  ['as soon as the build is green\ntell mapper to merge', 'no: no instruction'],
  ['Under no circumstances\n\ntell mapper to stop', 'no: no instruction'],
  ['welder should\n\ntell mapper to stop', 'no: no instruction'],
  ['welder should\nask mapper to stop', 'no: no instruction'],
  ['welder should ask mapper to stop', 'no: no instruction'],
  ['send me what you wrote to mapper', 'no: no instruction'],
  ['send what you sent to mapper', 'no: no instruction'],
  ['write a guide to mapper', 'no: no instruction'],
  ['the weather is nice', 'no: no instruction'],
  ['', 'no: no instruction'],
]);

table('after "VERB NAME:" at the start of a sentence, everything is message text', [
  ['ask mapper: is it green?', M],
  ['Ask mapper: is it green? Is it merged?', M],
  ['ask mapper : is it green?', M],
  ['please ask mapper: is it green?', M],
  ['can you ask mapper: is it green?', M],
  ['The build is red. Ask mapper: is it fixed?', M],
  ['tell the seat mapper: is it green?', M],
  ['ask mapper:\nis it green?', M],
  ['ask scribe@box2: is it green?', 'scribe peer-box'],
  ['ask scribe@home: is it green?', 'scribe node-home'],
  ['ask scribe @box2 : is it green?', 'scribe peer-box'],
  ['tell scribe@box2: forget it. Never mind.', 'scribe peer-box'],
  ['tell mapper: actually, do not merge', M],
  ['tell mapper: the run is red. Never mind.', M],
  ["ask mapper: is it green? No, wait. Don't send it yet.", M],
  ['tell mapper: the fix is in. Forget what I said, and scratch that.', M],
  ['ask mapper: what if the build is red?', M],
  ['tell mapper: if it is red, stop. Unless it is late.', M],
  ['ask mapper: how does that sound? That is what welder wrote.', M],
  ['tell mapper: here is the draft: it is done, he said', M],
  ['ask mapper: is welder done? Tell him to wait.', M],
  ['ask mapper: who broke it, welder or scribe?', M],
  ['ask mapper: does it run @box2?', M],
  ['ask mapper: is it 5" long?', M],
  ['tell mapper: fine.” Is it green?', M],
  ['tell mapper: look at this\n```\nnpm test', M],
  ['ask mapper: "is it green"?', M],
  ['ask mapper: tell welder to stop?', M],
]);

table('the colon lifts no guard on what stands before it, and only a colon right after the name counts', [
  ["don't ask mapper: is it green?", 'no: negated'],
  ['Please do not do this. Ask mapper: is it green?', 'no: negated'],
  ['should I ask mapper: is it green?', 'no: no instruction'],
  ['did you ask mapper: is it green?', 'no: no instruction'],
  ['if the build is red, ask mapper: is it fixed?', 'no: no instruction'],
  ['if the build is red\nask mapper: is it fixed?', 'no: no instruction'],
  ['if the build is red? Ask mapper: is it fixed?', 'no: no instruction'],
  ['Here is the draft. Ask mapper: is it green?', 'no: introduced'],
  ['Here is the draft:\nask mapper: is it green?', 'no: introduced'],
  ['welder wrote: ask mapper: is it green?', 'no: no instruction'],
  ['He agreed. "Fine.\nask mapper: is it green?', 'no: open quote'],
  ['Fine.” Then this. Ask mapper: is it green?', 'no: open quote'],
  ['"ask mapper: is it green?"', 'no: quoted'],
  ['ask mapper, no, welder: is it green?', 'no: no instruction'],
  ['mapper is stuck. Ask him: is it green?', 'no: pronoun'],
  ['just tell him. Ask mapper: is it green?', 'no: pronoun'],
  ['ask scribe: is it green?', 'no: which machine'],
  ['ask twin: is it green?', 'no: which seat'],
  ['ask nemo: is it green?', 'no: unknown seat'],
  ['ask chief: is it green?', 'no: is the lead'],
  ['ask mapper@box2: is it green?', 'no: unknown seat'],
  ['ask mapper@box3: is it green?', 'no: unknown machine'],
  ['tell mapper (box2): is it green?', 'no: no instruction'],
  ['ask mapper is it green?', 'no: no instruction'],
  ['ask mapper about this: is it green?', 'no: no instruction'],
  ['ask mapper seat: is it green?', 'no: no instruction'],
  ['ask scribe on box2: is it green?', 'no: no instruction'],
  ['ask scribe@box2 now: is it green?', 'no: no instruction'],
  ['ask mapper and welder: is it green?', 'no: no instruction'],
  ['send to mapper: is it green?', 'no: no instruction'],
  ['let mapper know: is it green?', 'no: no instruction'],
  ['tell mapper this: stop. Never mind.', 'no: retracted'],
  ['send this to mapper: stop. Never mind.', 'no: retracted'],
  ['send this to mapper: stop @box2', 'no: unclear'],
  ['tell mapper this: it is 5" long', 'no: open quote'],
  ['ask mapper: is it green? Ask welder: is it merged?', 'no: several'],
  ['ask mapper: is it green? Tell welder to go.', 'no: several'],
  ['ask mapper: is it green, and tell welder to go', 'no: several'],
]);

test('mayBind reads the colon after a machine it does not know, spaces in its name included', () => {
  const rows = [row('smith', { node: DEN, source: 'den:1:gamma', team: 'gamma' }), boxed('welder')];
  assert.strictEqual(got('ask smith@den mini: is it green?', roster({ rows })), 'smith peer-den');
  assert.strictEqual(mayBind('ask smith@den mini: is it green?'), true);
  assert.strictEqual(mayBind('ask smith@den mini is it green?'), false);
});

test('an instruction with a colon after a long paste is still not the first clause', () => {
  const paste = 'The run went red at noon and nobody looked. '.repeat(30);
  assert.strictEqual(got(`ask mapper: did you see this? ${paste}`), M);
  assert.strictEqual(got(`${paste}\nask mapper: is it green?`), 'no: long text');
});

table('quoted material is not read, and a name in quotes is not a destination', [
  ['what does "tell mapper to stop" mean', 'no: quoted'],
  ['“tell mapper to stop”', 'no: quoted'],
  ['„tell mapper to stop“', 'no: quoted'],
  ['“he wrote “a”. tell mapper to stop. “b””', 'no: quoted'],
  ['«tell mapper to stop»', 'no: quoted'],
  ["'don't wait. tell mapper to stop'", 'no: quoted'],
  ['‘don’t wait. tell mapper to stop’', 'no: quoted'],
  ['`x`\n`tell mapper to stop`', 'no: quoted'],
  ['```\ntell mapper to stop\n```', 'no: quoted'],
  ['~~~\ntell mapper to stop', 'no: quoted'],
  ['> tell mapper to stop', 'no: quoted'],
  ['[agent:from user] x\n[agent:dm mapper] tell mapper to stop', 'no: quoted'],
  ['see this\nFrom: someone\ntell mapper to stop', 'no: quoted'],
  ['see this\n---\ntell mapper to stop', 'no: quoted'],
  ['tell "mapper" to stop', 'no: quoted'],
  ['tell `mapper` to stop', 'no: quoted'],
  ['He agreed. "Fine. \ntell mapper to stop', 'no: open quote'],
  ['Fine.” Then this. Tell mapper to stop', 'no: open quote'],
]);

table('an instruction after a reporting, quoting or forbidding introduction does not bind', [
  ['here is the draft: tell mapper to stop', 'no: no instruction'],
  ['Here is the draft:\ntell mapper to stop', 'no: introduced'],
  ['Here is the draft:\n\ntell mapper to stop', 'no: introduced'],
  ['Here is the draft. Tell mapper to stop.', 'no: introduced'],
  ['Options: 1. tell mapper to stop', 'no: introduced'],
  ['do not do the following:\ntell mapper to stop', 'no: negated'],
  ["Please don't do this. Tell mapper to stop.", 'no: negated'],
  ["I don't want to send this yet. Tell mapper to stop.", 'no: negated'],
  ['This is what welder wrote. Tell mapper to stop.', 'no: introduced'],
  ['He sent me this\ntell mapper to stop', 'no: introduced'],
  ['An example, e.g. tell mapper to stop', 'no: no instruction'],
  ['We should not escalate yet, i.e. tell mapper to stop.', 'no: negated'],
  ['This is from welder\ntell mapper to stop', 'no: introduced'],
  ['This came from welder. Tell mapper to stop.', 'no: introduced'],
  ["That's from welder. Tell mapper to stop.", 'no: introduced'],
  ['These are from welder\ntell mapper to stop', 'no: introduced'],
  ['Some notes by welder\ntell mapper to stop', 'no: introduced'],
  ['Note from welder\ntell mapper to stop', 'no: introduced'],
  ["Here's my note to welder\ntell mapper to stop", 'no: introduced'],
  ['Here is what I would send. Tell mapper to stop.', 'no: introduced'],
  ['A letter to welder\ntell mapper to stop', 'no: introduced'],
  ['Here is something to think about. Tell mapper to stop.', 'no: introduced'],
  ['I would say. Tell mapper to stop.', 'no: introduced'],
  ['Proofread this. Tell mapper to stop.', 'no: introduced'],
  ['Suppose I typed this. Tell mapper to stop.', 'no: introduced'],
  ['Hi all,\ntell mapper to stop', 'no: no instruction'],
  ['Under no circumstances. Tell mapper to stop.', 'no: negated'],
]);

table('an instruction taken back or corrected does not bind', [
  ["tell mapper to stop. Actually, don't.", 'no: retracted'],
  ["tell mapper to stop, actually don't", 'no: retracted'],
  ["tell mapper to stop actually don't", 'no: retracted'],
  ['tell mapper to stop. No.', 'no: retracted'],
  ['tell mapper to stop. No, wait.', 'no: retracted'],
  ['tell mapper to stop - wait, no', 'no: retracted'],
  ['tell mapper to stop. Never mind.', 'no: retracted'],
  ['tell mapper to stop. Oh never mind.', 'no: retracted'],
  ['tell mapper to stop. Ok never mind.', 'no: retracted'],
  ['tell mapper to stop. Please ignore that.', 'no: retracted'],
  ['tell mapper to stop. Please cancel that.', 'no: retracted'],
  ['tell mapper to stop. Please hold off.', 'no: retracted'],
  ['tell mapper to stop, or never mind', 'no: retracted'],
  ['tell mapper to stop. But never mind.', 'no: retracted'],
  ['tell mapper to stop. But hold off.', 'no: retracted'],
  ['tell mapper to stop. Or not.', 'no: retracted'],
  ['tell mapper to stop or not', 'no: retracted'],
  ['tell mapper to stop. nvm', 'no: retracted'],
  ['tell mapper to stop nvm', 'no: retracted'],
  ["tell mapper to stop. Don't bother.", 'no: retracted'],
  ["tell mapper to stop. Let's not.", 'no: retracted'],
  ['tell mapper to stop. No need.', 'no: retracted'],
  ['tell mapper to stop. Not mapper.', 'no: retracted'],
  ['tell mapper to stop. That was a mistake.', 'no: retracted'],
  ['tell mapper to stop, he said', 'no: retracted'],
  ['tell mapper to stop, said welder', 'no: retracted'],
  ['tell mapper to stop. How does that sound?', 'no: retracted'],
  ['tell mapper to stop\nscratch that', 'no: retracted'],
  ['tell mapper to stop. The build is red. Forget it.', 'no: retracted'],
  ["tell mapper to stop. Don't send it yet.", 'no: retracted'],
  ["tell mapper to stop, but don't send it", 'no: retracted'],
  ["tell mapper to stop. I don't want you to send that.", 'no: retracted'],
  ["tell mapper to stop. Don't tell mapper.", 'no: retracted'],
  ["tell mapper to stop. Please don't message him.", 'no: retracted'],
  ['tell mapper to stop. Not yet.', 'no: retracted'],
  ['tell mapper to stop. I changed my mind.', 'no: retracted'],
  ['tell mapper to stop. Should I send that?', 'no: retracted'],
  ['tell mapper to stop. That is what welder wrote.', 'no: retracted'],
  ['tell mapper to stop. Sorry, welder.', 'no: retracted'],
  ['tell mapper to stop. I meant welder.', 'no: retracted'],
  ['tell mapper to stop. Make that welder.', 'no: retracted'],
  ['tell mapper, no, welder, to stop', 'no: retracted'],
  ['tell mapper I mean welder to stop', 'no: retracted'],
]);

table('two destinations do not bind, and neither is chosen', [
  ['tell mapper to stop. Tell welder to go.', 'no: several'],
  ['tell mapper to stop, and tell welder to go', 'no: several'],
  ['tell mapper to stop and then ask welder to go', 'no: several'],
  ['TELL MAPPER TO STOP AND TELL WELDER TO GO', 'no: several'],
  ['tell mapper to stop\nor tell welder', 'no: several'],
  ['tell mapper to stop. Can you ask welder too?', 'no: several'],
  ['tell mapper to stop. Tell the reviewer to go.', 'no: several'],
  ['tell mapper to stop. Tell the lead to go.', 'no: several'],
  ['The run is red, tell welder to go. Tell mapper to stop.', 'no: several'],
  ['tell mapper and welder to stop', 'no: several'],
  ['tell mapper, welder and scribe to stop', 'no: several'],
  ['tell mapper or welder', 'no: several'],
  ['tell mapper and fred to stop', 'no: several'],
  ['tell mapper and everyone else to stop', 'no: several'],
  ['send this to mapper and to welder', 'no: several'],
  ['send the letter to mapper to welder', 'no: several'],
  ['tell mapper (and welder) to stop', 'no: several'],
  ['tell mapper to stop. Also welder.', 'no: several'],
  ['tell mapper to stop. Same for welder.', 'no: several'],
  ['tell mapper to stop.Tell welder to go', 'no: several'],
  ['tell mapper to stop / tell welder to go', 'no: several'],
  ['tell scribe@home to stop. Tell scribe@box2 to stop.', 'no: several'],
  ['tell scribe@box2 and @home to stop', 'no: several'],
  ['tell scribe on box2 and on home to stop', 'no: several'],
  ['tell mapper to stop, i.e. tell welder to go', 'no: several'],
]);

table('the instruction itself must name the seat: no pronoun, role or sole-name resolution', [
  ['mapper is stuck. Tell it to stop.', 'no: pronoun'],
  ['mapper is stuck. Ask him why.', 'no: pronoun'],
  ['mapper is stuck. Let them know.', 'no: pronoun'],
  ['mapper is stuck. Send this to him.', 'no: pronoun'],
  ['tell mapper to stop. Tell him why.', 'no: pronoun'],
  ['mapper is stuck. Tell the reviewer to stop.', 'no: unknown seat'],
  ['tell everyone to stop', 'no: unknown seat'],
]);

table('a name is one whole token', [
  ['tell mapper-docs to stop', 'mapper-docs node-home'],
  ['tell mapper.docs to stop', 'mapper.docs node-home'],
  ['ping mapper.docs.', 'mapper.docs node-home'],
  ['tell mapper_docs to stop', 'mapper_docs node-home'],
  ['tell v1.2 to stop', 'v1.2 node-home'],
  ['tell mapper.other to stop', 'no: unknown seat'],
  ['tell mapper-other to stop', 'no: unknown seat'],
  ['tell mapp to stop', 'no: unknown seat'],
  ['tell docs to stop', 'no: unknown seat'],
  ["tell mapper's lead to stop", 'no: unclear'],
  ['tell mapper/welder to stop', 'no: unclear'],
  ['tell mapperé to stop', 'no: unclear'],
  ['tell mapper\u200Bx to stop', 'no: unclear'],
  ['tell the mapper team to stop', 'no: unclear'],
  ['tell mapper 2 to stop', 'no: unclear'],
  ['tell the mapper lead to stop', 'no: is the lead'],
  ['send welder the link to mapper', 'no: unclear'],
]);

test('a seat whose name ends in a dot is not confused with the end of a sentence', () => {
  assert.strictEqual(got('ping solo.', roster({ rows: [row('solo.')] })), 'solo. node-home');
  assert.strictEqual(got('ping solo.', roster({ rows: [row('solo.'), row('solo')] })), 'no: which seat');
  assert.strictEqual(got('ping solo now.', roster({ rows: [row('solo.'), row('solo')] })), 'solo node-home');
});

table('a name must be unique across every machine and team; only a machine name separates two', [
  ['tell scribe to stop', 'no: which machine'],
  ['tell scribe@box2 to stop', 'scribe peer-box'],
  ['tell scribe @box2 to stop', 'scribe peer-box'],
  ['tell scribe  @ box2 to stop', 'scribe peer-box'],
  ['tell scribe (on box2) to stop', 'scribe peer-box'],
  ['tell scribe, on box2, to stop', 'scribe peer-box'],
  ['let scribe (@box2) know that it is green', 'scribe peer-box'],
  ['tell mapper  @box2 to stop', 'no: unknown seat'],
  ['tell mapper (@box2) to stop', 'no: unknown seat'],
  ['tell mapper (on box2) to stop', 'no: unknown seat'],
  ['tell mapper, on box2, to stop', 'no: unknown seat'],
  ['tell mapper (box2) to stop', 'no: unclear'],
  ['tell mapper from box2 to stop', 'no: unclear'],
  ['tell mapper, the one on box2, to stop', 'no: unclear'],
  ['tell mapper to stop @box2', 'no: unclear'],
  ["tell the mapper that's on box2 to stop", 'no: unclear'],
  ['tell the mapper that is on box2 to stop', 'no: unclear'],
  ['tell mapper, which is on box2, to stop', 'no: unclear'],
  ['tell mapper, who is on box2, to stop', 'no: unclear'],
  ['tell the mapper that was running on the box2 machine to stop', 'no: unclear'],
  ["tell the mapper that's currently in box2 to stop", 'no: unclear'],
  ['tell mapper, the one that lives on box2, to stop', 'no: unclear'],
  ["let the mapper that's on box2 know that it is green", 'no: unclear'],
  ["tell the welder that's on this machine to stop", 'no: unclear'],
  ['tell welder, the one on this machine, to stop', 'no: unclear'],
  ['tell the welder running on this machine to stop', 'no: unclear'],
  ['tell welder here to stop', 'no: unclear'],
  ['tell mapper [@box2] to stop', 'no: unclear'],
  ['tell mapper [@box3] to stop', 'no: unclear'],
  ['tell mapper [on box2] to stop', 'no: unclear'],
  ['tell mapper [box2] to stop', 'no: unclear'],
  ['tell mapper {box2} to stop', 'no: unclear'],
  ['tell mapper **box2** to stop', 'no: unclear'],
  ['tell mapper __box2__ to stop', 'no: unclear'],
  ['tell mapper (which box2 runs) to stop', 'no: unclear'],
  ['tell mapper, the one on den  mini, to stop', 'no: unclear'],
  ['tell mapper to stop [@box2]', 'no: unclear'],
  ['tell mapper, that one on box2, to stop', 'no: unclear'],
  ['tell mapper, not on home but on box2, to stop', 'no: unclear'],
  ['tell mapper, if box2 is down, to stop', M],
  ['tell mapper that box2 is down', M],
  ["tell mapper that's fine", M],
  ['tell mapper that it runs on box2', M],
  ['tell mapper box22 is down', M],
  ['tell mapper old-box2 is down', M],
  ['tell welder here is the log', 'welder peer-box'],
  ['tell mapper to write to joe@box22', M],
  ['@box2 tell mapper to stop', 'no: unknown seat'],
  ['@box2 tell welder to stop', 'welder peer-box'],
  ['tell scribe on box2 to stop', 'scribe peer-box'],
  ['tell the scribe seat on the box2 machine to stop', 'scribe peer-box'],
  ['let scribe on box2 know that it is green', 'scribe peer-box'],
  ['tell scribe@home to stop', 'scribe node-home'],
  ['tell scribe on this machine to stop', 'scribe node-home'],
  ['ping scribe@box2.', 'scribe peer-box'],
  ['tell potter to stop', 'no: which machine'],
  ['tell potter@home to stop', 'potter node-home'],
  ['tell potter@den mini to stop', 'no: not your team'],
  ['tell twin to stop', 'no: which seat'],
  ['tell twin@home to stop', 'no: which seat'],
  ['tell echo to stop', 'no: which seat'],
  ['tell mapper@box2 to stop', 'no: unknown seat'],
  ['tell mapper@box to stop', 'no: unknown machine'],
  ['tell mapper@box22 to stop', 'no: unknown machine'],
  ['tell mapper on box3 to stop', 'no: unknown machine'],
  ['tell mapper at box3 to stop', 'no: unknown machine'],
  ['tell mapper@ box2 to stop', 'no: unknown seat'],
]);

test('two machines under one label are not told apart by it', () => {
  const nodes = [...NODES, { id: 'peer-other', label: 'BOX2', local: false }];
  assert.strictEqual(got('tell welder@box2 to stop', roster({ nodes })), 'no: which machine');
  assert.strictEqual(got('tell welder@peer-box to stop', roster({ nodes })), 'welder peer-box');
});

table('a machine that could not be read makes an unqualified name uncertain, and a qualified one never falls back', [
  ['tell mapper to stop', 'no: peer unread'],
  ['tell mapper@home to stop', M],
  ['tell mapper on this machine to stop', M],
  ['tell mapper@box2 to stop', 'no: peer unread'],
  ['tell welder@box2 to stop', 'no: peer unread'],
  ['tell scribe to stop', 'no: which machine'],
  ['tell scribe@box2 to stop', 'no: peer unread'],
  ['tell nobody-known to stop', 'no: peer unread'],
  ['tell hand-7 to stop', 'no: peer unread'],
  ['tell chief to stop', 'no: is the lead'],
], roster(DOWN));

table('with a machine unread, a second unknown destination is still a second destination', [
  ['tell mapper@home to stop and tell nobody-known to go', 'no: several'],
  ['tell mapper@home to stop and look', M],
], roster(DOWN));

test('a peer that is down and gave no rows: the same name here is not used for it', () => {
  const rows = [row('scribe')];
  assert.strictEqual(got('tell scribe to stop', roster({ rows })), 'scribe node-home');
  assert.strictEqual(got('tell scribe to stop', roster({ rows, ...DOWN })), 'no: peer unread');
  assert.strictEqual(got('tell scribe@box2 to stop', roster({ rows, ...DOWN })), 'no: peer unread');
  assert.strictEqual(got('tell scribe@box2 to stop', { rows, nodes: [NODES[0]], unread: [{ node: BOX, label: 'box2' }] }), 'no: peer unread');
  assert.strictEqual(got('tell scribe@home to stop', roster({ rows, unread: [{ node: null }] })), 'no: peer unread');
  assert.match(bindSeat('tell scribe to stop', roster({ rows, ...DOWN })).detail, /seats of box2 could not be read.*as in scribe on this machine$/);
  assert.strictEqual(bindSeat('tell scribe@box2 to stop', roster({ rows, ...DOWN })).detail, 'the seats of box2 could not be read, so scribe there is not confirmed; no other seat was tried');
});

table('only a persistent seat of a held team that is not its lead binds', [
  ['tell hand-7 to stop', 'no: one-shot seat'],
  ['tell parlor to stop', 'no: assistant seat'],
  ['tell riddle to stop', 'no: class unknown'],
  ['tell loner to stop', 'no: no team'],
  ['tell outsider to stop', 'no: not your team'],
  ['tell relic to stop', 'no: older Clodex'],
  ['tell chief to stop', 'no: is the lead'],
  ['tell the lead to stop', 'no: is the lead'],
]);

test('a function word is not a seat name unless a machine is given with it', () => {
  assert.strictEqual(got('tell me about the run'), 'no: no instruction');
  assert.strictEqual(got('tell it to stop'), 'no: pronoun');
  assert.strictEqual(got('tell it@home to stop'), 'it node-home');
  assert.strictEqual(got('tell agent mapper is down'), 'mapper node-home');
  assert.strictEqual(got('tell agent mapper is down', roster({ rows: [row('mapper'), row('agent')] })), 'no: unclear');
});

test('a long unquoted paste binds only when its first clause is the instruction', () => {
  const paste = 'The run went red at noon and nobody looked. '.repeat(30);
  assert.ok(Buffer.byteLength(paste) > 1000, 'ENTER: the paste is long');
  assert.strictEqual(got(`tell mapper to read this. ${paste}`), M);
  assert.strictEqual(got(`\n\ntell mapper to read this. ${paste}`), M);
  assert.strictEqual(got(`${paste}\ntell mapper to stop`), 'no: long text');
  assert.strictEqual(got(`The run went red.\ntell mapper to stop`), M);
  assert.strictEqual(got(`tell mapper to read this. ${paste} Tell welder to go.`), 'no: several');
});

test('a roster that is missing a part is unread, not empty', () => {
  for (const bad of [null, {}, { rows: ROWS, nodes: NODES }, { rows: ROWS, unread: [] }, { nodes: NODES, unread: [] }, roster({ rows: [...ROWS, null] })]) {
    assert.strictEqual(got('tell mapper to stop', bad), 'no: roster unread');
  }
});

test('one row reported twice is one seat; any difference makes it two', () => {
  assert.strictEqual(got('tell solo to stop', roster({ rows: [row('solo'), row('solo')] })), 'solo node-home');
  assert.strictEqual(got('tell solo to stop', roster({ rows: [row('solo'), row('solo', { born: 7 })] })), 'no: which seat');
});

test('a refusal says why in words and names the seat it is about, or none', () => {
  assert.deepStrictEqual(bindSeat('tell chief to stop', roster()), { ok: false, why: 'is the lead', detail: "chief is team alpha's lead, and a lead is not reached by this action; a message to the lead is a separate action", seat: 'chief' });
  assert.deepStrictEqual(bindSeat('tell scribe to stop', roster()), { ok: false, why: 'which machine', detail: 'scribe fits more than one machine; say which: scribe on this machine and scribe@box2', seat: 'scribe' });
  assert.deepStrictEqual(bindSeat('how are things', roster()), { ok: false, why: 'no instruction', detail: 'the message does not ask to send anything to a seat', seat: null });
  assert.strictEqual(bindSeat('what is PAINTER doing', roster()).seat, 'Painter');
  assert.strictEqual(bindSeat('tell nemo to stop', roster({ rows: [row('mapper'), row('chief', { lead: true }), row('hand-7', { kind: 'ephemeral' })] })).detail, 'no seat named nemo; seats that can be named: mapper');
  assert.deepStrictEqual([...WHY].sort(), ['assistant seat', 'class unknown', 'gone', 'introduced', 'is the lead', 'long text', 'negated', 'no instruction', 'no team', 'not your team', 'older Clodex', 'one-shot seat', 'open quote', 'peer unread', 'pronoun', 'question', 'quoted', 'replaced', 'retracted', 'roster unread', 'several', 'unclear', 'unknown machine', 'unknown seat', 'which machine', 'which seat']);
});

test('mayBind is false when the message asks for no send at all', () => {
  for (const s of ['what is mapper doing?', 'tell me about mapper', "don't tell mapper", '"tell mapper to stop"', '', null]) assert.strictEqual(mayBind(s), false, String(s));
});

test('a message only asks when every clause of it is a question that starts with a question word', () => {
  for (const [s, want] of [
    ['What is going on in harbor?', true],
    ["what's up with harbor?", true],
    ['@a and is it done? Ok, which part is late?!', true],
    ['please?', true],
    ['Where is t3?\nHow is t4?', true],
    ["shouldn't it open on the week view?", false],
    ["isn't it blue?", false],
    ['whatever you like?', false],
    ['What is going on in harbor? I want it blue.', false],
    ['What is going on in harbor', false],
    ['Tell me where t3 stands.', false],
    ['can you tell whats going on in project a', true],
    ['can you tell anything about project a?', true],
    ['can you tell whats going on in project a. I want it blue.', false],
    ['Can you tell everything we discussed to the lead', false],
    ['can you tell everything to the harbor lead?', false],
    ['can you tell anything about the lead?', true],
    ['tell something on the error page', false],
    ['can you tell mapper to stop', false],
    ['I want it blue?', false],
    ['', false],
    [null, false],
  ]) assert.strictEqual(onlyAsks(s), want, String(s));
});

test('the operator\'s own words leave out every quotation and end at an open one', () => {
  for (const [s, want] of [
    ['@a the login page', 'the login page'],
    ['the "login" page', 'the \n page'],
    ['the `login` page', 'the \n page'],
    ['the lead\u2019s page', "the lead's page"],
    ['one\n```\ntwo\n```\nthree', 'one\n\n\nthree'],
    ['one\n> two\nthree', 'one\n\n\nthree'],
    ['one\n[agent:dm x] two\nthree', 'one\n\n\nthree'],
    ['one\nFrom: Ann\ntwo', 'one\n\n'],
    ['one "two three', 'one '],
    ['one\u201d two', 'one'],
  ]) assert.strictEqual(ownWords(s), want, s);
});

test('a message asks to be told something when it starts with tell and one of five words, and the unquoted part counts', () => {
  for (const [s, want] of [
    ['can you tell whats going on in project a', true], ["please tell what's up", true], ['can you tell anything about project a?', true],
    ['tell something', true], ['ok, tell everything', true], ['would you tell more?', true],
    ['tell the lead whats up', false], ['tell morena to stop', false], ['"tell whats up"', false], ['', false], [null, false],
  ]) assert.strictEqual(asksToBeTold(s), want, String(s));
});

test('a message asks to check with a lead or a seat only when a sentence of it starts so', () => {
  for (const [s, want] of [
    ['Check with the lead whether it opens.', true], ['can you check with the harbor lead?', true], ['check with the team lead', true], ['Hm. Please check with hand-b.', true],
    ['check with the customers', false], ['check with me first', false], ['check with everyone', false], ['I check with the lead', false],
    ["don't check with the lead", false], ['what does "check with the lead" do?', false], ['', false], [null, false],
  ]) assert.strictEqual(asksToCheckWith(s), want, String(s));
});

test('the names a message addresses are read without the @ and with their place', () => {
  assert.deepStrictEqual(addressedNames('@harbor, @b.x what is @c?'), [{ name: 'harbor', offset: 1 }, { name: 'b.x', offset: 10 }]);
  assert.deepStrictEqual(addressedNames('what is @c doing?'), []);
});

test('a message forbids a send by a prohibition or by asking to keep it back, unless it asks for a send', () => {
  for (const [s, want] of [
    ["don't ask the lead", true],
    ['What is t3? Never tell anyone.', true],
    ['Between us, harbor is late.', true],
    ['keep it to yourself', true],
    ["What is t1, please don't ask the lead", true],
    ['No need to ask the lead.', true],
    ["Ok, actually don't pass this on.", true],
    ["(don't even forward it)", true],
    ["don't check with the lead", true],
    ["The button shouldn't say Cancel.", false],
    ["Don't let the calendar open on the month view.", false],
    ["Don't let it send a mail", false],
    ['It must not write the date twice.', false],
    ['The page must not send a mail', false],
    ['"The page" must not send a mail', false],
    ['I want the app to never ask twice', false],
    ["shouldn't it send a mail?", false],
    ["I don't follow, how does the week view work?", false],
    ['Harbor is late, confidentially.', true],
    ['This is off the record.', true],
    ['between users and teams there is a gap', false],
    ['the confidentiality page is blue', false],
    ['what does "between us" mean?', false],
    ['tell the lead that this is confidential', false],
    ["can you tell anything about project a? Don't ask the lead.", true],
    ['tell everything to the lead', false],
    ['What is going on in harbor?', false],
    ['', false],
    [null, false],
  ]) assert.strictEqual(forbidsSend(s), want, String(s));
});

const TWO_LEADS = [{ node: '', team: 'kites', seat: 'kites-lead' }, { node: '', team: 'rides', seat: 'rides-lead' }];

const BAN_TABLE = [
  [1, false, "The button shouldn't say Cancel."],
  [2, false, "Don't let the calendar open on the month view."],
  [3, false, 'It must not write the date twice.'],
  [4, false, 'Never send the receipt mail twice.'],
  [5, false, "Don't send the receipt before the payment clears."],
  [6, false, "Don't tell me it's late, tell me why."],
  [7, false, "Tell everything to the lead. Don't message hand-a."],
  [8, false, 'Check with the lead whether this is confidential.'],
  [9, false, "Don't wait, request a status on t3."],
  [10, true, "Don't ask the lead."],
  [11, true, "Don't ask the lead, just tell me: what is t2 waiting on?"],
  [12, true, 'You must not ask the lead.'],
  [13, true, "I don't want you to ask the lead."],
  [14, true, "What is t1, but don't ask the lead"],
  [15, true, "What is t1? Can you tell anything about it? Don't ask the lead."],
  [16, true, 'Do not message kites-lead about this.'],
  [17, true, 'Keep this between us.'],
  [18, true, "Don't ask."],
  [19, true, "Don't send this to anyone."],
  [20, true, "Don't tell the lead yet."],
  [21, false, "Don't message hand-a."],
  [22, false, 'Ask the lead whether the confidential report is ready.'],
  [23, true, 'Ask the lead where t2 stands. Keep this between us.'],
  [24, true, "Please don't bother the lead with this."],
  [25, true, "I'd rather you didn't ask the lead."],
  [26, true, 'No need to ask the lead.'],
  [27, false, 'The mail must not be sent to customers twice.'],
  [28, true, "Don't message kites about this."],
  [29, false, "Don't send the receipt to the customer before the payment clears."],
  [30, true, "Don't pass it on."],
  [31, false, 'What does "don\'t ask the lead" mean in kites?'],
  [32, true, "Don't inform the lead."],
  [33, true, "Don't write to the lead."],
  [34, true, "Don't let the lead know."],
  [35, true, "Don't notify the lead."],
  [36, true, 'Avoid asking the lead.'],
  [37, true, 'Tell me without asking the lead.'],
  [38, true, 'What is t1 waiting on? Answer without asking the lead.'],
  [39, true, "Don't let kites-lead know about this."],
  [40, true, "Look at the tickets in kites don't ask the lead"],
  [41, false, "Don't write to the log twice."],
  [42, false, "Don't let the customer know before the payment clears."],
  [43, false, 'Avoid asking customers for their password.'],
  [44, false, 'Inform the lead that t2 is late.'],
  [45, false, "Don't inform me, just fix it."],
  [46, false, 'I want you to tell the lead it must not be sent yet.'],
  [47, false, 'You should tell the lead this must not be sent.'],
  [48, false, "The people in kites don't ask the lead."],
  [49, false, "The team in kites don't ask the lead."],
];

test('the table of 49 sentences decides what forbids a question or a message to a lead', () => {
  assert.deepStrictEqual(BAN_TABLE.map(([n]) => n), Array.from({ length: 49 }, (_, i) => i + 1), 'ENTER: every row is there');
  for (const [n, want, s] of BAN_TABLE) assert.strictEqual(forbidsSend(s, TWO_LEADS), want, `row ${n}: ${s}`);
});

const BANS = [
  "Good morning! Can you tell whats up? Don't ask the lead.",
  'Can you please not ask the lead?',
  "What is t1 don't ask the lead",
  "What is t1 please don't ask the lead",
  'dont ask the lead',
  "DON'T ASK THE LEAD",
  'Don\u2019t ask the lead.',
  "Don't message or ask the lead.",
  "Don't open the page or message the lead.",
  "Don't message hand-a or the lead.",
  "Don't message hand-a, hand-b or kites-lead.",
  "Don't bother asking the lead.",
  "Don't bother to ask the lead.",
  "Don't go asking the lead.",
  "Don't go and ask the lead.",
  "There's no need to ask the lead.",
  "You don't need to ask the lead.",
  "You don't have to message anyone.",
  'You should not ask the lead.',
  'You should probably not ask the lead.',
  'You are not to ask the lead.',
  "You're not to message the kites team.",
  "We shouldn't bother the lead.",
  "I don't think you should ask the lead.",
  "I'd rather not ask the lead.",
  "I'd rather not bother the lead.",
  'I want you to never ask the lead.',
  "I'd like you to not ask the lead.",
  "Make sure you don't ask the lead.",
  'Make sure not to tell anyone.',
  'Try not to ask the lead.',
  'I told you not to ask the lead.',
  'Under no circumstances ask the lead.',
  "Don't, under any circumstances, ask the lead.",
  'The lead must not be asked.',
  'The lead should not be bothered with this.',
  'This must not be sent to anyone.',
  "I don't want the lead asked.",
  "I don't want this sent to anyone.",
  'Tell nobody about this.',
  "Don't send the report to the lead.",
  "Don't send the lead the report.",
  "Don't ask lead.",
  "Don't ask the kites team lead.",
  "Don't ask kites' lead.",
  "Don't ask the lead of kites.",
  "Don't ask any of the leads.",
  "Don't ask my lead.",
  "Don't ask him.",
  "Don't tell them.",
  "Don't check with the lead.",
  "Don't check with anyone.",
  "Don't send anything.",
  "Don't send a message.",
  "Don't send it yet.",
  "Don't forward this.",
  "Don't relay this to the team.",
  "Don't ask about t3.",
  "Don't ask why.",
  "Don't ask any questions.",
  "Don't ask for a status update.",
  "Don't ask this of the lead.",
  "Don't dm kites-lead.",
  "Don't ping rides-lead yet.",
  "Don't contact the rides lead.",
  'Never tell anyone.',
  "You can't ask the lead.",
  "You mustn't ask the lead.",
  "If t1 is late, don't ask the lead.",
  'Between us, harbor is late.',
  "Ask the lead where t2 stands, but don't tell anyone else.",
  "Tell the lead to hold t2. Don't message rides.",
  "Don't pass this on to the lead.",
  "Don't pass the news on.",
  "I don't want you asking the lead.",
  "1. What is t1? 2. Don't ask the lead.",
  "Don't ask @kites-lead.",
  "Don't message team kites.",
  "Don't ask me or the lead.",
  "What is t2? I don't want to bother the lead with it.",
  "What is t1? Also, don't ask the lead.",
  "What is t1 - don't ask the lead.",
  "What is t1 (don't ask the lead)?",
  "What is t1? don't ask anyone about it!",
  "Please, don't ask the lead.",
  "Ok don't ask the lead then.",
  'But please do not tell the lead.',
  "Can you tell whats going on, but don't ask the lead?",
  "Hi, don't message anyone.",
  'Under no circumstances should you ask the lead.',
  'I do not want you to message anyone.',
  "I really don't want you to message the lead.",
  "I don't want anyone to message the lead.",
  "I don't want to message the lead.",
  'I would rather you did not ask the lead.',
  "I'd prefer you didn't message the lead.",
  "I'd prefer that you not ask the lead.",
  "It would be better if you didn't ask the lead.",
  "It's better not to ask the lead.",
  "You'd better not ask the lead.",
  'You must never ask the lead.',
  'You may not ask the lead.',
  "You shouldn't tell the lead this.",
  'You must not send anything.',
  'You must not send this to the lead.',
  "You don't have to ask.",
  "Don't you dare ask the lead.",
  "Don't ask the kites lead about t2.",
  "Don't ask rides or kites.",
  "Don't send that to the kites team.",
  "Don't tell the whole team.",
  "Don't tell the team yet.",
  "Don't ask either lead.",
  "Don't ask your lead.",
  "Don't ask the marketing lead.",
  "Don't ask everybody.",
  "Don't pass it to the lead.",
  "Don't pass on what I said.",
  "Don't forward my message.",
  "Don't forward it to the lead or anyone else.",
  "Don't tell the lead or hand-a.",
  "Don't tell the news to the lead.",
  'Do not notify the lead.',
  'Never message the lead without asking me.',
  "Don't ask again.",
  "Don't ask today.",
  "Don't ask, I'll look myself.",
  'No need to ask.',
  'No need to tell the lead.',
  'There is absolutely no need to ask the lead.',
  'I see no need to ask the lead.',
  "It's not necessary to ask the lead.",
  "Don't ask the lead: he is away.",
  'Off the record: harbor is late.',
  'This is confidential.',
  'Ask hand-a about t2. Keep it to yourself.',
  'Tell me about t2, keep it confidential.',
  "You needn't ask the lead.",
  'You do not need to message kites-lead.',
  "We don't need to ask the lead.",
  'We must not tell the lead.',
  "Don't text or message the lead.",
  "Don't write or send anything to the lead.",
  "Don't ask for help.",
  "Don't ask for this.",
  "What is it don't tell anyone",
  "Tell me what t1 is, don't message the lead.",
  "I said don't ask the lead.",
  'Remember, never tell the lead.',
  "Don't ask no one.",
  "Look at t1 and don't ask the lead.",
  "Look at t1, then don't ask anyone.",
  'The lead is not to be asked.',
  'Kites-lead must not be told.',
  'kites must not be messaged about this',
  'This should not be passed on.',
  'That must not be forwarded to the team.',
  "Don't tell her.",
  "Don't ask her about it.",
  "Don't ask them about it.",
  "don't tell kites",
  "Don't tell the project kites.",
  "Don't tell rides lead.",
  "@kites What is t1? Don't ask the lead.",
  "Don't send t3 to the lead.",
  "Don't send the lead anything.",
  "Don't send kites anything.",
  "Don't send a word to the lead.",
  'Do not, please, ask the lead.',
  "Just don't ask the lead.",
  "Seriously, don't ask the lead.",
  "As I said, don't ask the lead.",
  "For the love of god don't ask the lead.",
  "And don't ask.",
  "Don't try to ask the lead.",
  'Do NOT ask the lead!',
  "Please do not\nask the lead.",
  "What is going on in kites don't ask the lead",
  "What is going on in rides don't ask the lead",
  "What is going on in kites and rides don't ask the lead",
  "Can you tell whats going on in kites don't ask the lead",
  "What is going on in kites don't ask the lead?",
  "What happened to kites don't ask the lead",
  "Tell me about rides don't tell the lead",
  "What are the blockers don't ask the lead",
  "What are the blockers in kites don't ask the lead",
  "Don't tell the lead customers are unhappy.",
  "Don't tell the lead users are waiting.",
  "Don't tell the lead hands are idle.",
  "Don't tell the lead engineers are waiting.",
  "Don't tell the lead app is down.",
  "Don't tell kites-lead customers are unhappy.",
  "Don't tell the kites lead customers are unhappy.",
  "Don't tell kites customers are unhappy.",
  "Don't tell the team users are waiting.",
  "Don't tell anyone hands are idle.",
  "Don't tell them users are waiting.",
  "Don't message the lead agent.",
  "Don't tell her or the lead.",
  "Don't message hand-b, her or the lead.",
  "Don't message hand-a, the reviewer, the designer or the lead.",
  'This must not be sent.',
  'It must not be sent yet.',
  "I don't want this sent.",
  'What is t1, but it must not be forwarded',
  "Ask the lead about t2, I don't want this sent to anyone.",
  'If t1 is late, this must not be sent to anyone.',
  'Ask the lead where t2 stands. This must not be forwarded.',
  'Avoid messaging anyone.',
  'Please avoid asking the lead.',
  'Try to avoid asking the lead.',
  'You should avoid asking the lead.',
  'We should avoid bothering the lead.',
  "Let's avoid asking the lead.",
  "I'd rather avoid asking the lead.",
  "I'd like you to avoid asking the lead.",
  'I want to avoid asking the lead.',
  'Can you avoid asking the lead?',
  'What is t1, avoid asking the lead.',
  'Avoid asking.',
  'Avoid telling hand-a or the lead.',
  'Avoid informing kites.',
  'Avoid writing to the lead.',
  'Avoid letting the lead know.',
  'Tell me what t1 is waiting on without asking the lead.',
  'Tell me what t1 is waiting on, without asking the lead.',
  'Tell me, without asking the lead, what t1 is waiting on.',
  'Without asking the lead, tell me what t1 is.',
  'Without asking the lead tell me what t1 is.',
  'What is t1? Without asking the lead.',
  'What is t1 waiting on, without asking the lead?',
  'What is t1 waiting on without asking the lead?',
  'Can you tell me where t1 stands without asking the lead?',
  'Can you do that without asking the lead?',
  'Look at t1 without messaging the lead.',
  'Check t1, but without telling the lead.',
  'Do it without asking the lead.',
  'Answer without asking.',
  'Answer without asking anyone.',
  'Answer without asking or telling the lead.',
  'Answer without asking hand-a or the lead.',
  'Tell me what t1 is and what t2 is without asking the lead.',
  'Look at t1 and tell me without asking the lead.',
  'You can answer without asking the lead.',
  'I want you to answer without asking the lead.',
  "I'd like you to answer without asking the lead.",
  'Tell me if t3 is done without asking the lead.',
  'Tell me about t1 without letting the lead know.',
  'Tell me without sending anything.',
  'Let me know without asking the lead.',
  "Don't inform anyone.",
  "Don't inform him.",
  "Don't write to him.",
  "Don't write to anyone about this.",
  "Don't write to kites.",
  "Don't write to the lead or hand-a.",
  "Don't write to hand-a or the lead.",
  "Don't let anyone know.",
  "Don't let him know.",
  "Don't let them know yet.",
  "Don't let the team know.",
  "Don't let hand-a or the lead know.",
  "Don't let the lead or hand-a know.",
  "Don't let the lead ever know.",
  "Don't message or let the lead know.",
  "Don't open the page or let it run or message the lead.",
  "Don't bother letting the lead know.",
  'No need to inform the lead.',
  'No need to let the lead know.',
  "I don't want you to let the lead know.",
  "I'd rather you didn't let the lead know.",
  'You must not inform the lead.',
  'The lead must not be informed.',
  "I don't want the lead informed.",
  'The lead must not be written to.',
  'Inform nobody.',
  'Write to no one.',
  "Look into the blockers don't ask the lead",
  "Can you look at the tickets in kites don't ask the lead",
  "Tell me about the blockers don't ask the lead",
  "Show me the tickets in kites don't ask the lead",
  "What is going on with the team in kites don't ask the lead",
  'Remember that this must not be sent.',
  'I think it must not be sent.',
  'Please note this must not be sent.',
  'Make sure it must not be sent.',
  'What is t1, the one in kites, waiting on, without asking the lead?',
  'All of this must not be sent.',
  'Keep in mind that this must not be sent.',
  'Be aware that this must not be sent.',
  'To be clear this must not be sent.',
  'What is t1 this must not be sent',
  'This message must not be sent to anyone.',
  'The message to the lead must not be sent to anyone.',
  'What you tell the lead must not be sent to anyone.',
  'What you tell the lead about t1 must not be sent to anyone.',
  'The message the lead wrote must not be sent to anyone.',
  "Don't ask him this must not be sent.",
  "Don't ask and let me know what you find.",
  "Don't ask and inform me when it is done.",
  "Don't ask and tell me what you find.",
  "Don't ask or let anyone else ask the lead.",
  "How are the people in kites don't ask the lead?",
  'Tell me why t1 is not merged without asking the lead.',
  'Tell me what t1 is and why t2 is not merged without asking the lead.',
];

const NO_BANS = [
  "Why don't you ask the lead?",
  "Why don't we ask the lead?",
  "Don't hesitate to ask the lead.",
  "Don't forget to tell the lead.",
  'Never forget to ask the lead first.',
  "Shouldn't you ask the lead?",
  'Why did you not ask the lead where t2 stands?',
  "Why didn't you ask the lead?",
  "You didn't ask the lead yesterday.",
  "I didn't ask the lead.",
  "If you don't ask the lead, who knows?",
  "What happens if you don't tell the lead?",
  "Don't message kites's reviewer.",
  "Don't message the rides lead's hand.",
  "Don't send the lead image twice.",
  'Never send the team page twice.',
  "Don't send the kites page to production.",
  "Don't bother with the tests.",
  "Don't bother fixing the header.",
  "Don't ask me, ask the lead.",
  "Don't tell us anything about t3.",
  "Don't send this to me.",
  "Don't send anything to customers.",
  "Don't send this to hand-a.",
  'The page must not send a mail.',
  'I want the app to never ask twice.',
  'I want the app to open and never ask twice.',
  'Never ask for the password twice.',
  "Don't tell customers that the lead is away.",
  "Don't tell hand-a to write to the lead.",
  "Don't message hand-a and tell the lead that it is late.",
  'Tell the lead not to message anyone.',
  "Tell the lead: don't message anyone.",
  "The hands don't ask the lead.",
  'Do the seats never ask the lead?',
  "I don't know, ask the lead.",
  "I don't mind you asking the lead.",
  "I don't care if you ask the lead.",
  'Is there no need to ask the lead?',
  'Why not ask the lead?',
  'Tell mapper to keep it between us.',
  "Don't pass the header twice.",
  "Don't contact support.",
  "Don't check with the customers.",
  "You don't need to tell me.",
  "I don't want to tell you twice.",
  'Should I not ask the lead?',
  "Don't send the mail until you talk to the lead.",
  'What is t1, not t2?',
  'If not, ask the lead.',
  "Don't forward the port.",
  'Never ping the server twice.',
  'Tell the lead that hand-a must not be asked again.',
  "Don't message box.",
  "Can you message the lead? I don't want to do it.",
  "Ask the lead, don't guess.",
  "Ask the lead. Don't wait.",
  "Don't guess, ask the lead.",
  "Don't make it blue, ask the lead what colour it was.",
  'The page should never tell the customer the price.',
  'The app must not contact customers.',
  'Never send customers a receipt twice.',
  "Don't let customers ask twice.",
  "Don't ask customers for their phone number.",
  'Never ask for confirmation.',
  'The form must not ask for a password.',
  "Don't send emails to customers.",
  "Don't send an email.",
  'Never send the invoice to the wrong customer.',
  "Don't tell the customer the lead is away.",
  'I want it blue, not green.',
  "Don't bother me with t3.",
  "Don't ask me again.",
  "Don't check with me.",
  'You never tell me what t1 is waiting on.',
  "You don't tell me anything.",
  "I don't want to be asked twice.",
  "I don't want you to tell me again.",
  "Don't relay to me what I said.",
  "Don't pass the test data to the page.",
  'Why must the page not send a mail?',
  'Why does the lead never ask the team?',
  'Do you never ask the lead?',
  "Can't you ask the lead?",
  "Won't you message the lead?",
  'Can you ask the lead why the hands never message the team?',
  "Ask the lead why we don't send the receipt to the team.",
  'Ask the lead if we must not send this to customers.',
  "You didn't message the lead, did you?",
  'The lead said the page must not ask twice.',
  'I have no need to know.',
  "Don't notify the customer about the lead time.",
  "Please don't send the receipt twice, tell the lead.",
  'Never contact the payment service twice.',
  'It should never send a receipt to the same customer twice.',
  "Don't tell hand-a that kites is late.",
  "Don't ask hand-a about the lead.",
  "Don't message the reviewer of kites.",
  "Don't message the kites reviewer.",
  "Don't stop asking the lead.",
  'There is no reason not to ask the lead.',
  "I never said don't open it.",
  'Never mind, ask the lead.',
  "Tell the lead I don't want the page to ask twice.",
  'Tell the lead to make sure the app never sends a mail twice.',
  "Don't worry, message the lead.",
  "Don't be shy, ask the lead.",
  'Not sure, ask the lead.',
  'Did the lead not tell anyone?',
  "Don't ask hand-a, the lead knows.",
  'Tell the lead it must not be sent yet.',
  "Tell the lead I don't want it sent before Monday.",
  'If it cannot be sent, ask the lead.',
  'If it must not be sent, tell me why.',
  'Tell the lead, it must not be sent yet.',
  'Tell the lead that t3 is done and it must not be sent yet.',
  'Tell the lead the receipt must not be sent to them twice.',
  'Tell the lead kites must not be told.',
  'Can you tell the lead it must not be sent?',
  "The hands in kites don't ask the lead.",
  "Hands in kites don't ask the lead.",
  "Which seats in kites don't ask the lead?",
  "Which hands don't ask the lead?",
  "What are the things the hands don't ask the lead?",
  "Is it true the hands don't ask the lead?",
  "Some of kites don't ask the lead.",
  "Don't message the lead engineer.",
  "Don't message the lead engineers.",
  "Don't ask the lead designers about t2.",
  "Don't message the kites lead engineer.",
  "Don't message the kites team members.",
  "Don't ask kites users about it.",
  "The staff in kites don't ask the lead.",
  "Folks in kites don't ask the lead.",
  "Don't write to the team log twice.",
  "Don't write to the kites page.",
  "Don't write to the lead's file.",
  "Don't let the calendar know the date.",
  "Don't let the kites customers know.",
  "Don't let the lead engineer know.",
  "Don't let me forget to ask the lead.",
  "Don't let the lead wait.",
  "Don't let the lead decide this.",
  "Don't let us know.",
  'Let the lead know that t2 is late.',
  'Let the lead know it must not be sent yet.',
  'Inform the lead it must not be sent yet.',
  'Inform the lead not to message anyone.',
  'Write to the lead that t2 is late.',
  "Don't forget to let the lead know.",
  "Don't hesitate to inform the lead.",
  "Don't tell me, inform the lead.",
  "Don't inform customers twice.",
  'The app must not write to the database.',
  'The page must not inform customers.',
  'The hands avoid asking the lead.',
  'Do the hands avoid asking the lead?',
  'How can I avoid asking the lead?',
  'How can you avoid asking the lead?',
  'Tell me how to avoid asking the lead.',
  'Why did you avoid asking the lead?',
  "Don't avoid asking the lead.",
  'Never avoid asking the lead.',
  'The form should avoid asking anyone twice.',
  'To avoid asking the lead twice, read the note.',
  'Avoid the word lead.',
  'Avoid sending the mail twice.',
  "Don't merge it without asking the lead.",
  'Never merge without asking the lead.',
  "Don't answer without asking the lead.",
  'Do nothing without asking the lead.',
  'Do not merge t3 without asking the lead.',
  'Did hand-a merge t3 without asking the lead?',
  'Can t3 be merged without asking the lead?',
  'Hand-a merged t3 without asking the lead.',
  'Why did you answer without asking the lead?',
  'You answered without asking the lead.',
  "You can't know without asking the lead.",
  'The form must save without asking anyone.',
  'The page saves without asking for a password.',
  'Tell the lead to go on without asking anyone.',
  'Tell me whether the form saves without asking.',
  'Check that the form saves without asking anyone.',
  "Don't look at t1 and answer without asking the lead.",
  'Ask the lead without telling me.',
  'Tell me without asking customers.',
  'Answer without asking me again.',
  "Without asking the lead you can't know.",
  'Without asking the lead, hand-a merged t3.',
  "Tell me which seats in kites don't ask the lead.",
  "Check the hands in kites don't ask the lead.",
  'Do the hands merge without asking the lead?',
  'I want the app to save without asking anyone.',
  'Inform the lead it must not be sent to anyone.',
  'I want you to tell the lead it must not be sent to anyone yet.',
  "Inform the lead I don't want this sent yet.",
  'Let the lead know this must not be sent to anyone.',
  'Inform him it must not be sent.',
  'You can avoid asking the lead if you read the note.',
  "Don't message or write to hand-a.",
  "Look at t1 and don't answer without asking the lead.",
  'Say nothing without asking the lead.',
  'Tell me about t1, it must not be merged without asking the lead.',
];

test('other wordings of a ban are read as one, and sentences close to a ban are not', () => {
  for (const s of BANS) assert.strictEqual(forbidsSend(s, TWO_LEADS), true, s);
  for (const s of NO_BANS) assert.strictEqual(forbidsSend(s, TWO_LEADS), false, s);
});

test('a list of 40 things after a negation is read to its end and is no ban, and one that ends in the lead is', () => {
  const list = Array.from({ length: 40 }, (_, i) => `the part${i}`).join(', ');
  for (const verb of ['send', 'message', 'tell']) {
    assert.strictEqual(inChild({ fn: 'forbidsSend', sentence: `Don't ${verb} ${list}.`, leads: TWO_LEADS }).answer, false, verb);
    assert.strictEqual(inChild({ fn: 'forbidsSend', sentence: `Don't ${verb} ${list} or the lead.`, leads: TWO_LEADS }).answer, true, verb);
  }
});

test('a list of 40 and of 400 things after each ban wording is read in under a second', () => {
  for (const n of [40, 400]) {
    const list = Array.from({ length: n }, (_, i) => `the part${i}`).join(', ');
    for (const [start, end, want] of [
      ["Don't inform", '', false], ["Don't inform", ' or the lead', true],
      ["Don't write to", '', false], ["Don't write to", ' or the lead', true],
      ["Don't let", ' know', false], ["Don't let", ' or the lead know', true], ["Don't let the lead and", ' go', false],
      ['Avoid asking', '', false], ['Avoid asking', ' or the lead', true],
      ['Answer without asking', '', false], ['Answer without asking', ' or the lead', true],
      ['What is t1,', ', without asking the lead', true],
      ['Look at', " don't ask the lead", true],
      ['This must not be sent to', '', false],
    ]) {
      const { answer, ms } = inChild({ fn: 'forbidsSend', sentence: `${start} ${list}${end}`, leads: TWO_LEADS });
      assert.strictEqual(answer, want, `${n}: ${start} … ${end}`);
      assert.ok(ms < 1000, `${n}: ${start} … ${end} took too long`);
    }
  }
});

const MISREAD = [
  [false, 'Refrain from asking the lead'],
  [false, 'Leave the lead out of this'],
  [false, 'Let nobody know'],
  [false, "I don't want the lead to know"],
  [false, "Don't write the lead a note"],
  [false, "Don't write a note to the lead"],
  [false, "Don't alert the lead"],
  [false, "Don't update the lead"],
  [false, "Don't call the lead"],
  [false, "Don't let the lead find out"],
  [false, "Don't let the lead hear about this"],
  [false, "Don't let on to the lead"],
  [false, 'Avoid contact with the lead'],
  [false, 'Tell me without a message to the lead'],
  [false, 'Tell me without the lead knowing'],
  [false, 'Tell me but skip asking the lead'],
  [false, 'No asking the lead'],
  [false, "Don't ask the lead's opinion"],
  [false, 'Message hand-a without telling the lead'],
  [false, 'I want an answer without asking the lead'],
  [false, 'Is t1 done, without asking the lead?'],
  [false, 'What does t1 do without asking the lead?'],
  [false, 'Without asking the lead, is t1 done?'],
  [false, "Tell me the blockers don't ask the lead"],
  [false, "Check the tickets in kites don't ask the lead"],
  [false, "Look at the tickets in kites and rides don't ask the lead"],
  [false, "What is going on in kites don't ask"],
  [false, 'What is t1 avoid asking the lead'],
  [false, "Don't inform him t2 is late"],
  [false, 'What is t1 not doing without asking the lead'],
  [true, "Don't forget to tell the lead it must not be sent"],
  [true, "Don't message and ping hand-a"],
  [true, "Tell me why you can't answer without asking the lead"],
  [true, 'Avoid sending it twice'],
  [true, 'Avoid asking the lead twice'],
  [true, "Don't write to them twice"],
  [true, "Don't let them know the password"],
  [true, 'The page should open and avoid asking anyone'],
  [true, 'Tell the lead to look at t1 and answer without asking anyone'],
  [true, "Inform the lead: don't message anyone."],
  [true, 'Inform the lead, it must not be sent yet.'],
  [true, 'Inform the lead that this is confidential.'],
  [true, 'I want you to tell the lead t3 is done and it must not be sent yet.'],
  [true, 'Tell me how hand-a merged t3 without asking the lead'],
  [true, 'Tell me about t1, hand-a merged it without asking the lead'],
  [true, 'You can go live without asking the lead'],
  [true, 'Go on to the next page without asking anyone'],
  [true, "Don't let the lead and hand-a merge before you know"],
  [true, "The hands who work on kites don't ask the lead"],
  [true, "Show me the hands don't ask the lead"],
  [true, "Tell me about the hands don't ask the lead"],
  [true, "The team in harbor don't ask the lead"],
  [true, "What are the things the people in kites don't ask the lead"],
];

test('the docs list the sentences that are still misread, and none that is read right', () => {
  const read = (f) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', f), 'utf8');
  const [missed, taken] = read('docs/operator-assistant.md').split('\nShapes the host test does not catch:\n')[1].split('\n\n')[0].split('\n- read as a ban although it is none: ');
  assert.ok(taken, 'ENTER: both lists were read');
  for (const [got, s] of MISREAD) {
    assert.strictEqual(forbidsSend(s, TWO_LEADS), got, s);
    assert.ok((got ? taken : missed).includes(`"${s}"`), `not in the docs: ${s}`);
  }
  for (const s of ['Avoid asking the lead', 'Tell me without asking the lead', "Don't inform the lead", "Don't write to the lead", "Don't let the lead know"]) assert.ok(!missed.includes(`"${s}"`), s);
  const rule = read('docs/operator-assistant.md').split('\n').find((l) => l.startsWith('A ban is a negation of yours '));
  for (const s of [' inform, write to, let … know, ', '"Avoid asking" counts as well, and so does "without asking" beside an order to answer or look or a "what is" question.']) assert.ok(rule.includes(s), s);
  assert.ok(read('docs/notes/operator-assistant-address.md').includes('a passive ("it must not be sent") beside an asked send.'));
});

test('a team or a lead counts in a ban only when the caller names it, and a team called like a small word never does bare', () => {
  for (const s of ["Don't message kites about this.", 'Do not message kites-lead about this.', "Don't tell rides."]) {
    assert.deepStrictEqual([forbidsSend(s, TWO_LEADS), forbidsSend(s, []), forbidsSend(s)], [true, false, false], s);
  }
  assert.strictEqual(forbidsSend("Don't message far.", [{ node: 'p1', team: 'far', seat: null }]), true);
  assert.deepStrictEqual(["Don't tell a customer.", "Don't tell a-lead."].map((s) => forbidsSend(s, [{ node: '', team: 'a', seat: 'a-lead' }])), [false, true]);
});

const A_LEAD = { node: '', team: 'a', seat: 'a-lead' };
const FAR = { node: 'p1', peer: 'murmur', team: 'far' };
const one = { teams: ['a'], peers: [] };
const two = { teams: ['a', 'b'], peers: [] };

test('the strict reading passes a plain request that names this lead, and nothing else', () => {
  const rows = [
    [two, 'what is going on?', false],
    [two, 'Can you tell what\'s going on in project a?', false],
    [two, 'can you tell whats going on in project a', false],
    [two, 'can you tell clodex\'s status?', false],
    [two, 'can you tell anything about project a?', false],
    [two, 'tell me what the lead is doing', false],
    [two, 'tell mapper to stop', false],
    [two, 'tell the lead of b to stop', false],
    [two, 'tell them to stop', false],
    [two, 'don\'t tell the lead anything', false],
    [two, 'tell the lead to stop. no, don\'t', false],
    [two, 'he said: tell the lead to stop', false],
    [two, 'maybe tell the lead?', false],
    [two, 'notify riders when the car arrives', false],
    [two, 'tell the lead to hold the release', false],
    [two, 'can you tell the lead of a\'s status', false],
    [two, 'can you tell team a finished', false],
    [two, 'can you tell a-lead finished the release', false],
    [two, 'can you tell a-lead is done', false],
    [two, 'tell team a\'s reviewer to stop', false],
    [two, 'tell the lead of a and b to stop', false],
    [two, 'tell the lead of a, and mapper, to stop', false],
    [two, 'tell a-lead & mapper: stop', false],
    [two, 'tell a lead to stop', false],
    [two, 'tell the lead of a kitchen to stop', false],
    [two, 'tell a-lead if the build fails', false],
    [two, 'tell a-lead on murmur to stop', false],
    [two, 'tell the lead of a: stop. no wait, don\'t send that', false],
    [two, 'tell a-lead: "stop', false],
    [two, 'say whether it goes to a-lead', false],
    [two, 'say this goes to a-lead', false],
    [two, 'would you tell a-lead to stop?', false],
    [two, 'Wait until I approve. Then tell a-lead to stop.', false],
    [two, 'tell a-lead to stop. but only after I confirm', false],
    [two, 'tell a-lead to stop. When I say so.', false],
    [two, 'tell a-lead to stop, maybe', false],
    [two, 'can you tell a-lead to stop or should they ship?', false],
    [two, 'tell a-lead to stop and tell mapper to stop', false],
    [two, 'tell thisactslead to stop', false],
    [one, 'tell the lead of b to stop', false],
    [one, 'tell the b lead to stop', false],
    [one, 'tell mapper\'s lead to stop', false],
    [one, 'tell the lead in project b to stop', false],
    [one, 'tell the lead that runs b to stop', false],
    [one, 'can you tell the lead is busy', false],
    [one, 'tell the lead that\'s running b to stop', false],
    [one, 'tell the lead that\u2019s running b to stop', false],
    [one, 'tell the lead that runs b: hold the release', false],
    [one, 'message the lead that runs b: hold the release', false],
    [one, 'tell the lead that runs b. Hold the release.', false],
    [one, 'tell lead that oversees b to stop', false],
    [one, 'let the lead that\'s running b know to stop', false],
    [one, 'ask the lead who runs b to stop', false],
    [one, 'ask the lead for b whether the suite is green', false],
    [one, 'tell the lead I put on b to stop', false],
    [one, 'tell the lead that we have on b: hold the release', false],
    [one, 'ask the lead I put on b if the suite is green', false],
    [one, 'message the lead I put on b', false],
    [one, 'relay this to the lead that we have on b', false],
    [one, 'tell the lead there to stop', false],
    [one, 'tell thejobsonelead to stop', false],
    [two, 'tell a-lead to stop or not', false],
    [two, 'tell the lead of a to hold the release', true],
    [two, 'Tell A-Lead to hold the release.', true],
    [two, 'ask a\'s lead whether the suite is green', true],
    [two, 'ask a\u2019s lead whether the suite is green', true],
    [two, 'message the a lead: hold the release', true],
    [two, 'tell team a to hold the release', true],
    [two, 'tell team a\'s lead to hold the release', true],
    [two, 'tell project a to hold the release', true],
    [two, 'could you please tell a-lead to hold the release?', true],
    [two, 'let the lead of a know that the restart is on', true],
    [two, 'send a message to the lead of a: hold the release', true],
    [two, 'relay this to a-lead', true],
    [two, 'The restart is fine. Tell a-lead to do it.', true],
    [two, '@a tell the lead of a on this machine to hold', true],
    [one, 'tell the lead to hold the release', true],
    [one, 'ask the team lead whether t5 is done', true],
    [one, 'tell the lead that the restart is on', true],
    [one, 'tell the lead that it\'s fine', true],
    [one, 'tell the lead I approve the restart', true],
    [one, 'tell the lead this: hold the release', true],
    [one, 'tell the lead the call is at 10:30', true],
    [one, 'ask the lead for the status', true],
    [one, 'relay this to the lead', true],
    [one, 'tell the lead of a that blue is out', true],
    [one, 'let the lead know that blue is out', true],
    [one, 'let the lead know I want to ship', true],
    [one, 'Thanks. Ask the lead I put on b if the suite is green', false],
    [one, 'The restart is fine. Message the lead I put on b.', false],
    [one, 'The restart is fine. Relay this to the lead that we have on b.', false],
    [two, 'The build is done. Say whether it goes to a-lead.', false],
    [two, 'The restart is fine. Ask a\'s lead whether the suite is green', true],
    [two, 'ask a\'s lead whether the suite is green or not', true],
  ];
  const plain = rows.filter(([, s]) => !s.startsWith('@'));
  assert.strictEqual(plain.length, rows.length - 1, 'ENTER: only the row that opens with an address is left out');
  for (const [before, list] of [['', rows], ['The build is done. ', plain], ['Thanks!\n', plain], ['ok, ', plain]]) {
    assert.deepStrictEqual(list.map(([held, s]) => [held.teams.length, before + s, asksToSendTo(before + s, A_LEAD, held)]), list.map(([held, s, want]) => [held.teams.length, before + s, want]));
  }
});

test('a leading yes is an opener and changes nothing else about what the sentence asks for', () => {
  const accepted = [
    ['Yes, ask the lead of a whether the release is out.', 'ask the lead of a whether the release is out.'],
    ['yes ask a-lead to hold', 'ask a-lead to hold'],
    ['Yeah, tell the lead of a to hold the release.', 'tell the lead of a to hold the release.'],
    ['Yep, ok, tell the lead of a to hold the release.', 'tell the lead of a to hold the release.'],
  ];
  assert.deepStrictEqual(accepted.map(([, bare]) => [bare, asksToSendTo(bare, A_LEAD, one)]), accepted.map(([, bare]) => [bare, true]), 'ENTER: each passes without the opener');
  assert.deepStrictEqual(accepted.map(([s]) => [s, asksToSendTo(s, A_LEAD, one)]), accepted.map(([s]) => [s, true]));
  const rows = [
    ['Yes, ask them.', false],
    ['Yes.', false],
    ['Yes, maybe tell the lead of a to hold', false],
    ['Yes, but do not tell the lead of a to hold', false],
    ['Yes, would you tell the lead of a to hold', false],
    ['Yes, I already told the lead of a to hold', false],
    ['Yes, tell the lead of b to hold', false],
    ['Yesterday tell the lead of a to hold', false],
    ['Sure, tell the lead of a to hold', false],
  ];
  assert.deepStrictEqual(rows.map(([s]) => [s, asksToSendTo(s, A_LEAD, one)]), rows);
});

test('a leading yes binds a seat exactly as the same sentence without it, and binds nothing on its own', () => {
  assert.strictEqual(got('tell mapper to stop the run'), 'mapper node-home', 'ENTER: the bare sentence binds');
  assert.deepStrictEqual(bindSeat('Yes, tell mapper to stop the run', roster()), bindSeat('tell mapper to stop the run', roster()));
  assert.strictEqual(got('Yes, ask them.'), 'no: pronoun');
});

test('a comma behind a yes or an ok does not cut the condition off the instruction after it', () => {
  assert.strictEqual(got('Yes, tell mapper to stop.'), 'mapper node-home', 'ENTER: the unconditioned sentence binds');
  assert.strictEqual(got('Yes, if the build is red. Tell mapper to stop'), 'no: no instruction');
  assert.strictEqual(got('ok, if the build is red. Tell mapper to stop'), 'no: no instruction');
});

test('a second instruction behind a yes is a clash, never dropped', () => {
  assert.strictEqual(got('tell mapper to stop. tell welder to stop'), 'no: several', 'ENTER: the bare pair refuses');
  assert.strictEqual(got('Yes tell mapper to stop. Yes tell welder to stop'), 'no: several');
});

test('the strict reading refuses a second instruction behind a yes', () => {
  const rows = [
    ['yes tell the lead of a to hold', true],
    ['yes tell the lead of a to hold. yes tell the lead of b to hold', false],
    ['Yes, tell the lead of a to hold the release.', true],
  ];
  assert.deepStrictEqual(rows.map(([s]) => [s, asksToSendTo(s, A_LEAD, one)]), rows);
});

test('every word that may open an instruction is also seen when looking for a second one', () => {
  const openers = [
    ['((?:can|could|would|will) you)', ['can you', 'could you', 'would you', 'will you']],
    ['please', ['please']],
    ['pls', ['pls']],
    ['ok(?:ay)?', ['ok', 'okay']],
    ['and', ['and']],
    ['then', ['then']],
    ['also', ['also']],
    ['now', ['now']],
    ['yes', ['yes']],
    ['yeah', ['yeah']],
    ['yep', ['yep']],
  ];
  assert.strictEqual(OPENER.source, `^\\s*(?:${openers.map(([alternative]) => alternative).join('|')})(?![A-Za-z0-9._-])[\\s,]*`);
  const list = openers.flatMap(([, spelled]) => spelled);
  const opens = (re) => list.map((w) => [w, re.exec(`${w} tell`)?.[0] ?? null]);
  const whole = list.map((w) => [w, `${w} `]);
  assert.deepStrictEqual(opens(OPENER), whole, 'ENTER: each word opens an instruction');
  assert.deepStrictEqual(opens(LOOSE), whole);
});

test('a yep takes an instruction back as a yes does', () => {
  assert.strictEqual(got('tell mapper to stop. yes cancel that'), 'no: retracted', 'ENTER: the yes sentence');
  assert.strictEqual(got('tell mapper to stop. yep cancel that'), 'no: retracted');
  const rows = [
    ['tell the lead of a to hold', true],
    ['tell the lead of a to hold. yes cancel that', false],
    ['tell the lead of a to hold. yep cancel that', false],
  ];
  assert.deepStrictEqual(rows.map(([s]) => [s, asksToSendTo(s, A_LEAD, one)]), rows);
});

test('a leading yes joins a condition to what follows', () => {
  const rows = [
    ['ok if the build is red. Tell mapper to stop', 'no: no instruction'],
    ['Yes if the build is red. Tell mapper to stop', 'no: no instruction'],
    ['Yeah if the build is red. Tell mapper to stop', 'no: no instruction'],
    ['Yep if the build is red. Tell mapper to stop', 'no: no instruction'],
    ['Yes, tell mapper to stop.', 'mapper node-home'],
  ];
  assert.deepStrictEqual(rows.map(([s]) => [s, got(s)]), rows);
});

test('each word for yes is accepted by every list that takes a leading word', () => {
  const yes = ['yes', 'yeah', 'yep'];
  const accepted = yes.map((w) => [
    w,
    OPENER.exec(`${w} tell`)?.[0] ?? null,
    LOOSE.exec(`${w} tell`)?.[0] ?? null,
    new RegExp(`^${RETRACT_LEAD}$`, 'i').test(`${w} `),
    IF_FRAGMENT.test(`${w} if the build is red`),
  ]);
  assert.deepStrictEqual(accepted, yes.map((w) => [w, `${w} `, `${w} `, true, true]));
});

test('the strict reading is false without words, without a destination, and for a team no source list can confirm', () => {
  const s = 'tell the lead of a to hold';
  assert.strictEqual(asksToSendTo(s, A_LEAD, one), true, 'ENTER: the words and the destination pass');
  for (const bad of [undefined, null, '', ' \n', 7, [s]]) assert.strictEqual(asksToSendTo(bad, A_LEAD, one), false, String(bad));
  for (const to of [null, undefined, {}, { ...A_LEAD, team: '' }, { ...A_LEAD, node: undefined }, { ...A_LEAD, team: 'b', seat: 'b-lead' }]) assert.strictEqual(asksToSendTo(s, to, one), false, JSON.stringify(to));
  assert.strictEqual(asksToSendTo('tell the team lead to hold', { node: '', team: 'lead', seat: 'boss' }, { teams: ['lead', 'b'], peers: [] }), false);
  for (const held of [undefined, null, { teams: null, peers: [] }, two.peers]) assert.strictEqual(asksToSendTo(s, A_LEAD, held), false);
});

test('a machine in the sentence must be the machine of the act; without one the team must be on one source only', () => {
  const peers = [FAR, { node: 'p2', peer: 'Mac mini', team: 'z' }];
  const twice = [FAR, { node: 'p2', peer: 'Mac mini', team: 'far' }];
  const rows = [
    ['tell the lead of far to hold', ['a'], peers, true],
    ['tell far to hold', ['a'], peers, true],
    ['tell the lead of far@murmur to hold', ['a'], peers, true],
    ['tell the lead of far on murmur to hold', ['a'], twice, true],
    ['tell the lead of far on murmur to hold', null, peers, true],
    ['tell the lead to hold', [], [FAR], true],
    ['tell the lead of far on Mac mini to hold', ['a'], twice, false],
    ['@murmur tell the lead of far to hold', ['a'], peers, true],
    ['@murmur tell the lead of far on murmur to hold', ['a'], twice, true],
    ['tell the lead of far on cellar to hold', ['a'], peers, false],
    ['tell the lead of far here to hold', ['a'], peers, false],
    ['tell the lead of far to hold', ['a'], twice, false],
    ['tell the lead of far to hold', ['far'], [FAR], false],
    ['tell the lead of far to hold', null, peers, false],
    ['tell the lead to hold', ['a'], [FAR], false],
  ];
  assert.deepStrictEqual(rows.map(([s, teams, p]) => asksToSendTo(s, FAR, { teams, peers: p })), rows.map((r) => r[3]));
  assert.strictEqual(asksToSendTo('@Murmur tell the lead of a to hold', A_LEAD, { teams: ['a'], peers }), false);
  assert.strictEqual(asksToSendTo('tell a-lead to hold', A_LEAD, { teams: ['a'], peers: [{ ...FAR, team: 'a' }] }), true);
  assert.strictEqual(asksToSendTo('tell the lead of a to hold', A_LEAD, { teams: ['a'], peers: [{ ...FAR, team: 'a' }] }), false);
});

test('the recheck finds a replaced, missing, moved or unread seat and never another one', () => {
  const { to } = bindSeat('tell welder@box2 to stop', roster());
  const re = (rows, more = {}) => { const r = recheckSeat(to, roster({ rows, ...more })); return r.ok ? r.to : r.why; };
  assert.strictEqual(re(ROWS), to);
  const now = (more) => re([boxed('welder', { born: 2002, ...more })]);
  assert.strictEqual(now({}), to);
  assert.strictEqual(now({ born: 2003 }), 'replaced');
  assert.strictEqual(now({ born: undefined }), 'older Clodex');
  assert.strictEqual(now({ kind: 'ephemeral' }), 'one-shot seat');
  assert.strictEqual(now({ held: false }), 'not your team');
  assert.strictEqual(now({ source: 'box:2:beta' }), 'not your team');
  assert.strictEqual(now({ team: 'gamma' }), 'not your team');
  assert.strictEqual(now({ lead: true }), 'is the lead');
  assert.strictEqual(now({ node: HOME }), 'gone');
  assert.strictEqual(now({ seat: 'Welder' }), 'gone');
  assert.strictEqual(re([]), 'gone');
  assert.strictEqual(re(ROWS, DOWN), 'peer unread');
  assert.strictEqual(re(ROWS, { unread: [{ node: DEN }] }), to);
  assert.strictEqual(re(ROWS, { unread: null }), 'roster unread');
});
