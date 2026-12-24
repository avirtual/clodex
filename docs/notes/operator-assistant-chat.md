# operator-assistant-chat.js

## CARRIED_SHARE

0.3: a front answer that rewords a consult shares about 0.4 of its words (the reworded fixture in test/assistant-conversation.test.js shares 5 of 12); an answer about something else shares under 0.1. Below the share, and with no ticket id, version, row number or record id in common, the consult answer is prepended.

## maskSecrets

The one masker for the service and the conversation: `[key]` for every key given, `[token]` for a client token in the exact shape `operator-clients.js` `create` mints it, `TOKEN_PREFIX` and 32 random bytes as 64 lowercase hex digits (`operator-client.js` `TOKEN_RE` is the anchored form). `secret` on `createConversation` may be a string or a function returning the current key list, so the service's set of every key seen is read on each use.
