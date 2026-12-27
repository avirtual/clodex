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
Not `PROHIBIT`, which reads a wish ("the page must not send a mail") as a prohibition. `leads` is a list of `{ node, team, seat }`, the `to` of `asksToSendTo`; a team or seat not in it is another person, so a ban on it does not count. As there, a team named "a" is not read bare.
Every clause is read on its own and none ends the reading early, so an asked send elsewhere does not hide a ban. Left out as message text: what follows the colon of `VERB NAME:` in the same clause, and a passive ("it must not be sent") beside an asked send. A passive after "if", "whether", "why", "how" or "unless" is a condition, not a ban.
The wordings that decide it are the table and the two lists in `test/assistant-address.test.js`; `docs/operator-assistant.md` lists those still misread.

## aimOf
Whom the negation is said to: `all` when it is plainly the operator telling the Assistant, `lead` when it may be a statement ("you don't", "we should not", "I wouldn't", a negation run on without a comma), null when it is not ("the hands don't", "why don't you"). A `lead` one counts only when the clause names a lead, a team or anyone, so "we should not send a message here" stays a wish.

## BANNED_ACT
Only the words of `FILLER` may stand between the negation and the verb. "Don't hesitate to ask" and "don't forget to tell" ask for the send; a free gap would read them as bans.

## DATIVE_ENDS
After "send" a lead or team must end the phrase, or "the lead image" and "the team page" are read as people. After "tell" or "ask" any word may follow, because the message itself does ("don't tell the lead t2 is late"), except the nouns of `NOT_THE_LEAD` and `NOT_THEIRS`.

## NOT_THE_LEAD
After "lead" only a role noun makes it another person ("the lead engineer"), a plural one only when it ends the phrase: "don't tell the lead customers are unhappy" is a ban.

## NOT_THEIRS
After a team or lead name the whole noun list does ("the kites reviewer"), unless a verb follows the noun: "don't tell kites customers are unhappy" is a ban.

## leadWords
In `item` a word of `OWNED` with a token after it is read one way only. Two ways per entry make a list of 30 entries after a negation 2^30 paths on the main thread.

## runsOn
A plural before "don't" is mostly its subject ("the hands don't"). It is read as a run-on only when it is a known name after a preposition ("in kites don't ask the lead", not "the hands in kites don't" or "the people in kites don't"), when "what is" or a like opening starts a part without a question mark, or when the part opens with an order of `LOOKS_AT`, after which "don't" cannot have the plural as its subject.

## aimWithout
"Without asking the lead" bans the question only beside an order to answer or look, or a "what is" question. Beside anything else it tells of a third person or, after a negation, asks for the send ("don't merge it without asking the lead").

## ordersLead
A passive after an order to tell a lead is the text of that send. `asksForSend` sees only its own verbs at the start of a clause, so this reads the rest ("I want you to tell the lead it must not be sent"). "This message", "what you tell the lead" and a verb after a negation are not orders.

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
