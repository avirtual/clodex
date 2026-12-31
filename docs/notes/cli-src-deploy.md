# cli/src/deploy.js

## runDeploy

The checked list that `pinnedSshArgv` returns is valid only for the spawn that follows at once: the pin file and the ssh settings it was checked against can change.
Build it right before the call and never keep it.
