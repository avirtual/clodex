# operator-assistant-question.js

## subjectOf
The words come from the match in `ownWords` of the operator's sentence, not from the argument, so the letter case in the question is his. Blanks are joined in both, line breaks in neither: words on two lines of his message are no subject.

## TICKET_ID_RE
A `ticketOf` of a replay may answer for any id it is given; the form is checked so that no other text reaches the question.

## ownSend
Only the host's reading of the operator's sentence and of the text's shape; a request for an answer in other words ("please tell me", "describe") passes when the operator's message is not only a question. Both refusals leave a gate row; the other `invalid` answers of `askOf` leave none.

## ABOUT
Reads no board, so its version is a constant and only time or the operator frees an equal question.

## asksToBeTold
Kept out of `sendAsked`, because `asksForSend` reads "can you tell whats going on" as a send to a seat named "whats".

## continueAsk
`rows` are the rows of one earlier turn. The `from` of the last row is carried on, so a chain names the operator's message that held the words.

## asksAnyway
Read per sentence, from its start, over `ownWords`. "wake the lead" needs an end, a pause or "and" after it, so "wake the lead page" is not one. It is used only for the idle refusal; a ban is read before and wins.

## LEAD_FRAME
Used for the answer in the turn, for the late notice and for one given again; `STAND_IN_FRAME` in operator-assistant-acts.js is only for a trial's stand-in.
