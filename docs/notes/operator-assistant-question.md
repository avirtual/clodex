# operator-assistant-question.js

## subjectOf
The words come from the match in `ownWords` of the operator's sentence, not from the argument, so the letter case in the question is his. Blanks are joined in both, line breaks in neither: words on two lines of his message are no subject.

## TICKET_ID_RE
A `ticketOf` of a replay may answer for any id it is given; the form is checked so that no other text reaches the question.

## ownSend
Only the host's reading of the operator's sentence and of the text's shape; a request for an answer in other words ("please tell me", "describe") passes when the operator's message is not only a question. `invalid` leaves no gate row, `own question` leaves one.

## ABOUT
Reads no board, so its version is a constant and an equal question waits for good.
