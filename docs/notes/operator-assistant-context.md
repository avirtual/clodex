# operator-assistant-context notes

## feed

The feed rides in the kept user message, not in the turn context: `turnContext` text is not saved to the thread, so a record attached there would be gone the next turn while the thread believed it shown. `topics.js` `exchangesOf` strips it from carried exchanges.

## wholeIn

The set of records whole in a thread is read from the `=== records/<id>.md` markers of the messages actually sent, so a carry or rebuild that drops a record makes it attachable again with no meta to reset. Tool results are not in that set: the saved thread keeps only the operator's words, the feed and the answer.

## head

A record holds at most 8 clauses of 300 characters (`scripts/clodex-records.js` `validateRecord`), about 2.7 KB, so a superseded record and its successor never exceed a budget alone; they are refused only when the budget is already used.
