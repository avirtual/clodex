# scripts/assistant-chat.js

## watchSignals

A signal ends Node without running `finally`, which leaves `service.lock` and `proc.json` behind. GNU `timeout` signals the command and then its whole process group, so the script gets the same signal twice: the handlers stay in place until the clean-up is done.

## drain

The supervisor logs `spawn` only after the start check, so a CLI that is still starting is known from `proc.json` alone; a replaced CLI that is still closing has lost its `proc.json` row and is known from `live` alone. Both are needed. `dispose` sends only SIGTERM, and a CLI that ignores it would keep the script alive through its pipes.
