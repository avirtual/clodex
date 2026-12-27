'use strict';

const { ensureDir, atomicWriteFileSync } = require('./fs-util');
const { splitPrivilegedArgs, privilegedGroups, canonicalBypassFlag, hasBypass, adapterFor, DEFAULT_TYPE } = require('./cli-adapters');
const { pluginRowFor, intentEnabledForSeat } = require('./intent-registry');

const KINDS = ['system', 'append'];
const JSON_KINDS = ['templates', 'exec'];
const TEAM_STEM_RE = /^(?!\.+$)[a-zA-Z0-9._-]{1,64}$/;

function badStem(stem) {
  if (typeof stem !== 'string' || !stem) return true;
  if (stem.includes(':')) return true;
  if (stem.includes('/') || stem.includes('\\')) return true;
  if (stem === '.' || stem === '..' || stem.startsWith('..')) return true;
  return false;
}

function teamDir(deps, team) {
  const fs = deps && deps.fs;
  const path = deps && deps.path;
  if (!fs || !path) return null;
  if (!team || typeof team !== 'object' || typeof team.dir !== 'string' || !team.dir) return null;
  return { fs, path };
}

function teamPromptFile(deps, team, kind, stem) {
  const io = teamDir(deps, team);
  if (!io) return null;
  if (!KINDS.includes(kind)) return null;
  if (badStem(stem)) return null;
  let p;
  try {
    p = io.path.join(team.dir, 'prompts', kind, `${stem}.md`);
  } catch { return null; }
  try {
    io.fs.accessSync(p, io.fs.constants.R_OK);
    return p;
  } catch { return null; }
}

function teamJsonFile(deps, team, kind, stem) {
  const io = teamDir(deps, team);
  if (!io) return null;
  if (!JSON_KINDS.includes(kind)) return null;
  if (badStem(stem)) return null;
  let p;
  try {
    p = io.path.join(team.dir, kind, `${stem}.json`);
  } catch { return null; }
  try {
    io.fs.accessSync(p, io.fs.constants.R_OK);
    return p;
  } catch { return null; }
}

function readTeamJson(deps, team, kind, stem) {
  const p = teamJsonFile(deps, team, kind, stem);
  if (!p) return null;
  try {
    const obj = JSON.parse(deps.fs.readFileSync(p, 'utf-8'));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    return obj;
  } catch { return null; }
}

function listTeamJson(deps, team, kind) {
  const io = teamDir(deps, team);
  if (!io || !JSON_KINDS.includes(kind)) return [];
  let files;
  try { files = io.fs.readdirSync(io.path.join(team.dir, kind)); } catch { return []; }
  const out = [];
  for (const f of files) {
    if (typeof f !== 'string' || !f.endsWith('.json')) continue;
    const stem = f.slice(0, -'.json'.length);
    if (!TEAM_STEM_RE.test(stem)) continue;
    const obj = readTeamJson(deps, team, kind, stem);
    if (obj) out.push({ stem, obj });
  }
  return out.sort((a, b) => a.stem.localeCompare(b.stem));
}

function teamOwnedDir(deps, team, ...segments) {
  const path = deps && deps.path;
  const teamsDir = deps && deps.teamsDir;
  const listTeams = deps && deps.listTeams;
  if (!path || typeof teamsDir !== 'string' || !teamsDir) return null;
  if (typeof team !== 'string' || !TEAM_STEM_RE.test(team)) return null;
  let names;
  try { names = listTeams(); } catch { return null; }
  if (!Array.isArray(names) || !names.includes(team)) return null;
  try { return path.join(teamsDir, team, ...segments); } catch { return null; }
}

function teamTemplatePath(deps, team, stem) {
  if (badStem(stem) || !TEAM_STEM_RE.test(stem)) return null;
  return teamOwnedDir(deps, team, 'templates', `${stem}.json`);
}

function teamPromptPath(deps, team, kind, stem) {
  if (!KINDS.includes(kind)) return null;
  if (badStem(stem) || !TEAM_STEM_RE.test(stem)) return null;
  return teamOwnedDir(deps, team, 'prompts', kind, `${stem}.md`);
}

function noTeamOrStem(team, stem, what) {
  return `no team "${team}" or bad ${what} name "${stem}"`;
}

function priorTemplate(deps, file) {
  try {
    const prior = JSON.parse(deps.fs.readFileSync(file, 'utf-8'));
    return prior && typeof prior === 'object' && !Array.isArray(prior) ? prior : null;
  } catch (err) { return err && err.code === 'ENOENT' ? undefined : null; }
}

function damagedPrior(stem, where = '') {
  return { ok: false, error: `template "${stem}" not saved: ${where}${stem}.json cannot be read as a template — repair or remove it first` };
}

const RESTRICTION_FIELDS = ['protectCredentials', 'disabledTools'];

function libraryTemplate(deps, stem) {
  return priorTemplate(deps, deps.path.join(deps.path.dirname(deps.teamsDir), 'library', 'templates', `${stem}.json`));
}

function keepRestrictions(prior, body) {
  const values = {};
  const loosened = [];
  for (const field of RESTRICTION_FIELDS) {
    const stored = prior[field];
    if (!Array.isArray(stored) || (field === 'disabledTools' && !stored.length)) continue;
    const next = body[field];
    if (next === undefined) { values[field] = stored; continue; }
    if (!Array.isArray(next)) { loosened.push(`${field} is not a list`); continue; }
    const missing = stored.filter((v) => !next.includes(v));
    if (missing.length) loosened.push(`${field} drops ${missing.map(String).join(', ')}`);
  }
  return { values, loosened };
}

function saverRecord(saver) {
  if (!saver || typeof saver !== 'object' || typeof saver.name !== 'string' || saver.name !== saver.lead) return null;
  const rec = saver.record;
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
  return saver.holdOnly === true ? { ...rec, grantable: null } : rec;
}

function mayGrantIntent(rec, grants, type) {
  return intentEnabledForSeat(type, rec) || grants.intents.includes(type);
}

const NARROWING_FLAG_VALUES = { '--disallowedTools': null, '--permission-mode': ['plan', 'default', 'manual', 'dontAsk'], '--sandbox': ['read-only'] };

function narrowsOnly(group) {
  return group.pairs.length > 0 && group.pairs.every(([f, v]) => Object.prototype.hasOwnProperty.call(NARROWING_FLAG_VALUES, f)
    && (NARROWING_FLAG_VALUES[f] === null || NARROWING_FLAG_VALUES[f].includes(v)));
}

function clampToGrantor(rec, { execCommands, extraArgs, intents }, keepGroup = null, teamExec = []) {
  const grants = mayGrantOf(rec, teamExec);
  const dropped = [];
  const drop = (x) => { if (!dropped.includes(x)) dropped.push(x); };
  const keptExec = (Array.isArray(execCommands) ? execCommands : []).filter((c) => {
    if (typeof c === 'string' && grants.execCommands.includes(c)) return true;
    drop(String(c));
    return false;
  });
  let keptArgs = extraArgs;
  if (Array.isArray(extraArgs)) {
    const flagKey = ([f, v]) => `${canonicalBypassFlag(f)}\0${v}`;
    const held = new Set(splitPrivilegedArgs(grants.extraArgs).pairs.map(flagKey));
    keptArgs = [];
    for (const g of privilegedGroups(extraArgs)) {
      if (g.name === null || narrowsOnly(g) || (keepGroup && keepGroup(g)) || g.pairs.every((p) => held.has(flagKey(p)))) keptArgs.push(...g.tokens);
      else drop(g.name);
    }
  }
  const keptIntents = Array.isArray(intents) ? intents.filter((t) => {
    if (!pluginRowFor(t) || mayGrantIntent(rec, grants, t)) return true;
    drop(String(t));
    return false;
  }) : intents;
  return { execCommands: keptExec, extraArgs: keptArgs, intents: keptIntents, dropped };
}

function ownTeamExecGrants(deps, team, name, rec) {
  if (!team || typeof team !== 'object' || typeof name !== 'string' || team.lead !== name) return [];
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return [];
  if (Array.isArray(rec.protectCredentials) || (Array.isArray(rec.shellDeny) && rec.shellDeny.length)) return [];
  const args = Array.isArray(rec.extraArgs) ? rec.extraArgs : [];
  if (!hasBypass(adapterFor(rec.type) || adapterFor(DEFAULT_TYPE), args)) return [];
  return listTeamJson(deps, team, 'exec').map((e) => e.stem);
}

function mayGrantOf(rec, teamExec = []) {
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  const g = rec.grantable && typeof rec.grantable === 'object' && !Array.isArray(rec.grantable) ? rec.grantable : {};
  return {
    execCommands: [...new Set([...list(rec.execCommands), ...list(g.execCommands), ...list(teamExec)])],
    intents: list(g.intents),
    extraArgs: [...list(rec.extraArgs), ...list(g.flags)],
  };
}

function leadExecRefusal(deps, team, leadRec, id) {
  if (!team || typeof team !== 'object' || typeof team.lead !== 'string') return 'the seat is on no team';
  if (team.leadExecGrants === false) return `the operator has switched lead grants off for team ${team.name}`;
  if (typeof id !== 'string' || badStem(id) || !TEAM_STEM_RE.test(id)) return `"${id}" is not a command id`;
  if (!readTeamJson(deps, team, 'exec', id)) return `"${id}" is not a definition in team ${team.name}'s own exec folder`;
  const rec = leadRec && typeof leadRec === 'object' && !Array.isArray(leadRec) ? leadRec : null;
  const may = rec ? mayGrantOf(rec, ownTeamExecGrants(deps, team, team.lead, rec)).execCommands : [];
  if (!may.includes(id)) return `lead ${team.lead} may not itself run "${id}" (not in its exec commands, its grantable list, or the team commands its own permissions carry)`;
  return null;
}

function heldLeadExecGrants(deps, team, seatRec, leadRec) {
  if (!seatRec || !Array.isArray(seatRec.teamExecGrants) || !team) return [];
  const out = [];
  for (const g of seatRec.teamExecGrants) {
    if (!g || typeof g !== 'object' || typeof g.id !== 'string') continue;
    if (g.team !== team.name || g.by !== team.lead) continue;
    if (g.gen !== (typeof seatRec.createdAt === 'number' ? seatRec.createdAt : null)) continue;
    if (leadExecRefusal(deps, team, leadRec, g.id)) continue;
    if (!out.includes(g.id)) out.push(g.id);
  }
  return out;
}

function teamTemplateSave(deps, team, stem, body, opts = {}) {
  const file = teamTemplatePath(deps, team, stem);
  if (!file) return { ok: false, error: noTeamOrStem(team, stem, 'template') };
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.type !== 'string') {
    return { ok: false, error: 'a template body must be an object with a string type' };
  }
  const own = priorTemplate(deps, file);
  if (own === null) return damagedPrior(stem);
  const prior = own || {};
  let out = opts && opts.operator === true && opts.overPrior ? opts.overPrior(prior, body) : body;
  let mcpIgnored = false;
  const stripped = [];
  let keptFields = [];
  if (!(opts && opts.operator === true)) {
    const replaced = own === undefined ? libraryTemplate(deps, stem) : own;
    if (replaced === null) return damagedPrior(stem, own === undefined ? 'library template ' : '');
    const restrictions = keepRestrictions(replaced || {}, body);
    if (restrictions.loosened.length) {
      return { ok: false, error: `template "${stem}" not saved: ${restrictions.loosened.join('; ')} — only the operator loosens these, by editing ${file} himself` };
    }
    keptFields = Object.keys(restrictions.values);
    const { mcpServers, grantable, ...rest } = body;
    mcpIgnored = mcpServers !== undefined;
    if (grantable !== undefined) stripped.push('grantable');
    out = Array.isArray(prior.mcpServers) ? { ...rest, mcpServers: prior.mcpServers } : rest;
    if (!(opts && opts.derived === true)) {
      const holderRec = saverRecord(opts && opts.saver);
      const teamExec = holderRec && opts.saver.holdOnly !== true
        ? ownTeamExecGrants(deps, { dir: teamOwnedDir(deps, team), lead: opts.saver.lead }, opts.saver.name, holderRec)
        : [];
      const holder = holderRec ? mayGrantOf(holderRec, teamExec) : null;
      if (holder && Array.isArray(out.intents)) {
        const kept = [];
        for (const t of out.intents) {
          if (!pluginRowFor(t) || mayGrantIntent(holderRec, holder, t)) kept.push(t);
          else if (!stripped.includes(String(t))) stripped.push(String(t));
        }
        const priorPlugin = (Array.isArray(prior.intents) ? prior.intents : [])
          .filter((t) => pluginRowFor(t) && !kept.includes(t) && !mayGrantIntent(holderRec, holder, t));
        out = { ...out, intents: [...kept, ...priorPlugin] };
      }
      const { execCommands, ...noExec } = out;
      const keptExec = [];
      if (holder && Array.isArray(execCommands)) {
        const held = Array.isArray(holder.execCommands) ? holder.execCommands.map(String) : [];
        for (const c of execCommands) {
          if (typeof c === 'string' && held.includes(c)) { if (!keptExec.includes(c)) keptExec.push(c); }
          else if (!stripped.includes(String(c))) stripped.push(String(c));
        }
      } else if (execCommands !== undefined) stripped.push('execCommands');
      const priorExec = Array.isArray(prior.execCommands) ? prior.execCommands : null;
      if (keptExec.length) out = { ...noExec, execCommands: [...keptExec, ...(priorExec || []).filter((c) => !keptExec.includes(c))] };
      else out = priorExec ? { ...noExec, execCommands: priorExec } : noExec;
      if (out.extraArgs !== undefined && !(Array.isArray(out.extraArgs) && out.extraArgs.every((t) => typeof t === 'string'))) {
        const { extraArgs, ...noArgs } = out;
        stripped.push('extraArgs');
        out = noArgs;
      }
      const flagKey = ([f, v]) => `${canonicalBypassFlag(f)}\0${v}`;
      const heldFlags = new Set(holder ? splitPrivilegedArgs(holder.extraArgs).pairs.map(flagKey) : []);
      const kept = [];
      const keptPrivileged = [];
      let privilegedSeen = false;
      for (const g of privilegedGroups(out.extraArgs)) {
        if (g.name === null) { kept.push(...g.tokens); continue; }
        privilegedSeen = true;
        if (narrowsOnly(g) || g.pairs.every((p) => heldFlags.has(flagKey(p)))) keptPrivileged.push(g.tokens);
        else if (!stripped.includes(g.name)) stripped.push(g.name);
      }
      const keptJson = keptPrivileged.map((t) => JSON.stringify(t));
      const priorPrivileged = privilegedGroups(prior.extraArgs)
        .filter((g) => g.name !== null && !keptJson.includes(JSON.stringify(g.tokens)));
      if (privilegedSeen || priorPrivileged.length) {
        out = { ...out, extraArgs: [...kept, ...keptPrivileged.flat(), ...priorPrivileged.flatMap((g) => g.tokens)] };
      }
    }
    if (keptFields.length) out = { ...out, ...restrictions.values };
  }
  try {
    ensureDir(deps.path.dirname(file));
    atomicWriteFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
  } catch (err) { return { ok: false, error: err.message }; }
  return { ok: true, file, ...(keptFields.length ? { kept: keptFields } : {}), ...(mcpIgnored ? { mcpIgnored } : {}), ...(stripped.length ? { stripped } : {}) };
}

function teamTemplateRemove(deps, team, stem) {
  const file = teamTemplatePath(deps, team, stem);
  if (!file) return { ok: false, error: noTeamOrStem(team, stem, 'template') };
  try { deps.fs.unlinkSync(file); }
  catch (err) { return { ok: false, error: err.message }; }
  return { ok: true, file };
}

function teamPromptSave(deps, team, kind, stem, body) {
  if (!KINDS.includes(kind)) return { ok: false, error: `prompt kind must be ${KINDS.join(' or ')} (got "${kind}")` };
  const file = teamPromptPath(deps, team, kind, stem);
  if (!file) return { ok: false, error: noTeamOrStem(team, stem, 'prompt') };
  const text = String(body == null ? '' : body);
  if (!text.trim()) return { ok: false, error: 'a prompt body must not be empty' };
  try {
    ensureDir(deps.path.dirname(file));
    atomicWriteFileSync(file, text);
  } catch (err) { return { ok: false, error: err.message }; }
  return { ok: true, file };
}

function teamPromptRemove(deps, team, kind, stem) {
  if (!KINDS.includes(kind)) return { ok: false, error: `prompt kind must be ${KINDS.join(' or ')} (got "${kind}")` };
  const file = teamPromptPath(deps, team, kind, stem);
  if (!file) return { ok: false, error: noTeamOrStem(team, stem, 'prompt') };
  try { deps.fs.unlinkSync(file); }
  catch (err) { return { ok: false, error: err.message }; }
  return { ok: true, file };
}

module.exports = {
  KINDS,
  badStem,
  teamPromptFile,
  teamJsonFile,
  readTeamJson,
  listTeamJson,
  TEAM_STEM_RE,
  teamTemplatePath,
  teamPromptPath,
  teamTemplateSave,
  mayGrantOf,
  ownTeamExecGrants,
  leadExecRefusal,
  heldLeadExecGrants,
  clampToGrantor,
  teamTemplateRemove,
  teamPromptSave,
  teamPromptRemove,
};
