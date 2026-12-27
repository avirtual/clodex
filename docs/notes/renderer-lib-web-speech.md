# renderer/lib/web-speech.js

## chooseVoice

`SpeechSynthesisVoice.localService` false means the browser may send the text to
a speech service. An utterance without a `voice` gets the browser's default,
which can be such a voice, so there is no fallback to it.

## HELD_MS

On a seat whose turns come from the transcript (Codex, Muse, a Claude seat
without the wire) the host sends `speak` before the `idle` that ends the same
turn, so a reply that arrives inside a turn is not always stale. It is held in
memory, and spoken only when that turn end arrives within this time and every
condition of `mayspeak` still holds. On a wire seat `idle` comes first.

## setTicked

The host ignores `release` from a page that does not own speech, so a page whose
`resume` got no answer sends it again before `release`.

## connected

The page loads again on a reconnect, so this runs once per connection. No answer
is not a refusal: only `{ ok: false }` removes the token.

## dropToken

The storage is shared by every tab of the browser. A tab removes only the token
it held, never one that another tab stored after it.

## openWebSpeech

Chromium starts to load its voices at the first `getVoices()`, which returns an
empty list; a `voiceschanged` listener alone does not start it. The unused call
is what lets the first reply after a page load find a voice.

## typed

xterm sends terminal replies and mouse reports through `onData` too; only
`isHumanPtyInput` data stops speech, or a program that asks for the cursor
position at a turn end would cut every reply.
