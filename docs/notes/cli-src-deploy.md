# cli/src/deploy.js

## runDeploy

The checked list that `pinnedSshArgv` returns is valid only for the spawn that follows at once: the pin file and the ssh settings it was checked against can change.
Build it right before the call and never keep it.

## deployVerb

The enrolling path keeps this order: usage refusals, the pin (held or captured), the no-options check, the install, the read-back, the two probes, the save. A key captured after the install would only say which host answered later, not which host was changed.
`enrollPin` checks a captured pin once more without the `--ssh-opt` values: the saved context holds none of them, so a deploy that needs them to reach its destination would save a context that cannot use its own pin.
