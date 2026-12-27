# operator-assistant-address.js

## bindSeat
`bindSeat(sentence, roster)` returns `{ ok: true, to: { node, peer, source, team, seat, born } }` or `{ ok: false, why, detail, seat }`. `why` is one of `WHY`, `detail` is a sentence for the operator, and `seat` is null when the message names no seat (nothing to tell the model about).
`roster` is `{ rows, nodes, unread }`: every seat of every machine the Assistant can reach, not only the asking member's. A row is `{ node, source, team, seat, born, kind, lead, held }`, with `kind` one of `persistent`, `ephemeral`, `assistant` and `held` true only when the asking member covers the team. A node is `{ id, label, local }`. `unread` lists `{ node, label }` for each source that could not be read; leaving a source out of it turns "not known" into "not there" and lets a same-named seat bind.

## mayBind
Answers without a roster, so the caller reads peers only for a message that could ask for a send. It never answers false for a message `bindSeat` binds.

## asksToSendTo
The gate for a send to a lead after a handoff note was read, so it fails closed where `asksForSend` passes a doubt. Every wording of this lead with its team is replaced by `DESTINATION` before `readSend` runs; a wording of another lead stays and refuses. `held` is `{ teams, peers }` of the job; `teams` null means not known, and then a team or a bare "the lead" passes only with the machine named.
After a bare "the lead" (`ONE_LEAD`) a clause that can describe a lead refuses: "that", "who" or "which" with no subject word after it, and one with a subject word when a colon or a later "to", "about", "that" or "whether" could end the description ("the lead I put on b to stop"). After "message the lead" a subject word refuses at once, and after "to the lead" so does "that". Real requests of that shape ("tell the lead that blue is out", "tell the lead I want to ship") are refused with it. Not told apart from a request, so they pass: "tell the lead I put on b the restart is on", "tell the lead I put on b, hold the release", "message the lead that I put on b" and "tell the lead we have on b. Hold the release.". Text after "let the lead know" cannot describe the lead and is not checked.
A team named "a", "it" or another word of `NOT_NAMES` or `PRONOUNS` is not read bare ("tell a to stop"), only as "team a" or "the lead of a". A lead's seat name on another machine is not known to the act, so it does not count as naming it.

## ownWords
Cut at an open quote mark, because what follows may be the quotation. Each left-out part is a line break, so words on its two sides are never one subject.

## forbidsSend
Not `PROHIBIT`, which reads a wish ("the page must not send a mail") as a prohibition. Still read as one: a wish that starts with the negation ("Never send the mail twice", "Don't tell me it is late"). Not read as one: "You must not ask the lead", "What is t1, but don't ask the lead".

## asksToCheckWith
No roster is read, so any plain word after "check with" counts as a seat name; "the" with another word than a lead does not.

## recheckSeat
Compares the exact node, name, team source and creation stamp of an earlier binding. It does not look at the sentence again and never returns another seat.

## readSend
An operator instruction pasted without quote marks cannot be told from a typed one and binds; that is a ruling, not an omission.
An unclosed quote mark refuses the whole message, because the words after it may be the quotation; one that opens after the colon of `VERB NAME:` does not, because it is message text.

## clausesOf
A line break, a semicolon or an ellipsis after text that is still open ("if the build fails", "please do not"), blank lines included, does not start a new clause; splitting there would turn the end of that sentence into an instruction.
A full stop, `?` or `!` does not close an "if", "when" or "after" sentence that has no comma: it is a condition whose comma was typed as that mark. "When did ..." is a question and is closed.

## strayMachine
A machine the grammar cannot read as `NAME@LABEL` or `NAME on LABEL` refuses the send when it stands beside the seat name: in brackets, between commas, or in "that is on LABEL". A machine that is part of the text ("tell NAME that LABEL is down") does not, so "tell NAME that LABEL runs to stop" binds too: the two have one shape.

## objectAt
`payload` is set when a direct verb (`tell`, `ask`, `message`, `msg`, `ping`, `notify`, `remind`) is followed by the name, or `NAME@LABEL`, and then a colon. Everything after that colon is message text: a final `?`, an unclosed quote mark, and words that take back, set a condition or report no longer refuse. `send ... to NAME:`, `let NAME know:`, `NAME seat:` and `NAME on LABEL:` do not get this.
A second instruction after the colon that names another destination still refuses as `several`: "ask X: is it green? Ask Y: is it merged?" is two sends, and nothing in the wording tells it from one text.
With no roster a label with spaces cannot be read whole, so after an unknown machine a colon anywhere on the line counts; a stricter test makes `mayBind` skip a message that binds. With a roster an unknown machine refuses in any case.
