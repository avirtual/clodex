# operator-assistant-chat.js

## CARRIED_SHARE

0.3: a front answer that rewords a consult shares about 0.4 of its words (the reworded fixture in test/assistant-conversation.test.js shares 5 of 12); an answer about something else shares under 0.1. Below the share, and with no ticket id, version, row number or record id in common, the consult answer is prepended.

## maskSecrets

The one masker for the service and the conversation: `[key]` for every key given, `[token]` for a client token in the exact shape `operator-clients.js` `create` mints it, `TOKEN_PREFIX` and 32 random bytes as 64 lowercase hex digits (`operator-client.js` `TOKEN_RE` is the anchored form). `secret` on `createConversation` may be a string or a function returning the current key list, so the service's set of every key seen is read on each use.

## newJob

A job carries no `id` on purpose. An act's operation id is made from the destination, `job.id` and the text, so an id per message would let the same words go to the same lead twice; without one the second send is refused as "already asked". `trigger` is the id of the operator entry that started the job and takes no part in the operation id.
