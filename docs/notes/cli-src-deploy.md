# cli/src/deploy.js

## runDeploy

The checked list that `pinnedSshArgv` returns is valid only for the spawn that follows at once: the pin file and the ssh settings it was checked against can change.
Build it right before the call and never keep it.

## deployVerb

The enrolling path keeps this order: usage refusals, the pin (held or captured), the login run without the `--ssh-opt` values, the install, the read-back, the two probes, the save. A key captured after the install would only say which host answered later, not which host was changed.
`enrollPin` makes one real login without the `--ssh-opt` values: the saved context and the read-back hold none of them, and comparing settings shows host, user and port only, not whether a login works. An option needed only to log in, such as an identity file, would otherwise let the node make its token and then fail the read-back.
The login run is made for a held pin too.
When the install reports `created`, the order is: created, then `dropSavedToken`, then every other exit and call. The token the matching context held belongs to an installation that is gone: it is not only a login that fails, it is a secret that every later call would send to the replacement installation. So it leaves the file before the exits of an installer that did not finish (a failure, a lost ssh connection, a timeout, a sudo stop), and before the gate check, the read-back and the probes. The next run on that host reports `kept`, so no later run would drop it.
