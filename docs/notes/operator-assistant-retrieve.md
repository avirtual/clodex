# operator-assistant-retrieve notes

## rank

Reuses `hint-retrieve.js` `terms` (the tokeniser and stop list) but not its `rank`: that one requires two matched terms (`MIN_HITS`) and a coverage share, so a message naming one rare word of a record attaches nothing, and it has no lift for an open record or drop for a superseded one. The lift and drop values (`ID_BOOST`, `TOPIC_BOOST`, `OPEN_BOOST`, `SUPERSEDED_PENALTY`) are chosen, not measured.

## catalog

A record's words are its topics, clause texts and `name:` terms and meanings, never its header lines: `writer`, `node` and `taken_by` appear in every record and would rank all of them.
