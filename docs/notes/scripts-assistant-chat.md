# scripts/assistant-chat.js

## watchSignals

A signal ends Node without running `finally`, which leaves `service.lock` and `proc.json` behind. GNU `timeout` signals the command and then its whole process group, so the script gets the same signal twice: the handlers stay in place until the clean-up is done.
