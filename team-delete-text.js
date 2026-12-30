'use strict';

const os = require('os');

const DELETE_FAILED_TITLE = 'Delete team failed';

function tildePath(p) {
  const home = os.homedir();
  return home && p.startsWith(home + '/') ? `~${p.slice(home.length)}` : p;
}

function deleteTeamDetail(dir, check) {
  if (!check.loaded) {
    return `The manifest under ${tildePath(dir)} does not load (${check.error}), so seats and tickets cannot be checked. `
      + (check.sandboxed
        ? `Removes the directory, stops and removes box ${check.boxId}, its state under ~/.clodex/boxes/${check.boxId}/ and its peer entry.`
        : 'Removes the directory; nothing else is touched.');
  }
  if (check.sandboxed && !check.raised) {
    return `Removes ${tildePath(dir)} (the pointer manifest), stops and removes box ${check.boxId}, `
      + `its state under ~/.clodex/boxes/${check.boxId}/ (every seat that lived in the box, their session `
      + "records, messages and the team's ticket history) and its peer entry. "
      + `Keeps: the project at ${check.root}.`;
  }
  const history = check.seatFolderApart
    ? "its ticket history and the ticket loop's files under ~/.clodex/projects, the files its seats wrote in the seat work folder"
    : 'its ticket history and task artifacts under ~/.clodex/projects';
  const base = `Removes ${tildePath(dir)} (its manifest, prompts and templates). Keeps: the project at ${check.root}, `
    + `${history}, and every seat's session record`;
  const box = check.sandboxed
    ? ` Also stops and removes box ${check.boxId}, its state under ~/.clodex/boxes/${check.boxId}/ and its peer entry.`
    : '';
  if (!check.saved) return `${base}.${box}`;
  return check.saved === 1
    ? `${base} — 1 saved seat on this team becomes a plain session.${box}`
    : `${base} — ${check.saved} saved seats on this team become plain sessions.${box}`;
}

function teamInUseDetail(check) {
  const parts = [];
  if (check.seats.length) parts.push(`Live seats: ${check.seats.join(', ')}.`);
  if (check.tickets.length) parts.push(`In-flight tickets: ${check.tickets.join(', ')}.`);
  const fix = check.seats.length && check.tickets.length
    ? 'Retire the seats and accept or cancel the tickets, then delete.'
    : (check.seats.length ? 'Retire the seats, then delete.' : 'Accept or cancel the tickets, then delete.');
  parts.push(fix);
  return parts.join(' ');
}

function teamInUseDialog(name, check) {
  return {
    type: 'error',
    buttons: ['OK'],
    message: `Team "${name}" is in use`,
    detail: teamInUseDetail(check),
  };
}

function deleteTeamDialog(name, dir, check) {
  return {
    type: 'warning',
    buttons: ['Delete', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: `Delete team "${name}"?`,
    detail: deleteTeamDetail(dir, check),
  };
}

function boxNotStoppedDialog(box) {
  return {
    type: 'warning',
    buttons: ['OK'],
    message: `Box ${box.id} did not stop cleanly`,
    detail: `${box.downError}. Its state under ~/.clodex/boxes/${box.id}/ was kept; run docker compose down there by hand.`,
  };
}

module.exports = { DELETE_FAILED_TITLE, teamInUseDialog, deleteTeamDialog, boxNotStoppedDialog };
