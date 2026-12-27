# renderer/lib/menu-mirror.js

## BACKSPACE
`\x7f` is the byte scripts/explore/capture-menu.js sends in its `backspace` step; Claude Code 2.1.283, Codex 0.157.0 and Muse Code 1.4.0 each deleted one character and re-filtered the menu on it (t1212, docs/notes/renderer-lib-menu-rows.md).

## createMenuMirror
Escape erases the mirrored draft and sends no ESC byte: a bare ESC to a CLI mid-turn interrupts the turn, and an emptied input closes the menu on its own. Measured 2026-09-30 with scripts/explore/capture-menu.js, STEPS set to `/`, `c`, `o`, then `\x7f` ×3 (no alt steps): Claude Code 2.1.285, Codex 0.157.1 and Muse Code 1.4.0 each showed an empty prompt with no menu rows after the third backspace.

## carry
A draft restored after a web page reload: the CLI's input still holds the mirrored text after a dropped connection and is empty after a node restart. Nothing is written until the next edit or Enter, which first erases the draft's length, or the longer length saved at the disconnect, plus one (a completion may have added a space); that a CLI ignores a backspace at an empty prompt is assumed, not measured.

## settle
Erases what the CLI still held when the page was disconnected, ahead of the first write to it: `draft` runs it too, because a mirror paste sent first would be wiped by an erase at submit.
