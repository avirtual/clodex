# renderer/lib/web-shortcuts.js

## altChordAction

Some Mac layouts type an ASCII character a terminal needs with Option and a digit (German: Option+5 is `[`, Option+8 is `{`). Off a Mac Alt does not compose: an AZERTY PC reports `&` for Alt+1 and must still switch.

Alt+B without Shift is unbound on purpose: it is the shell's word-back key and must reach the terminal.
