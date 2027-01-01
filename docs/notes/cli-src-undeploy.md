# cli/src/undeploy.js

## unmountedStateLines

The put-back copy has no `-a`: into a container, `docker cp -a` looks the image's user name up on the daemon's host, not in the container (known from the engine source; measured once, on Docker Desktop for macOS with image 5.175.0, where `-a` did give the image user's owner; a Linux daemon was not measured, and the printed form does not depend on it).
Without it the files arrive with another uid, so the `chown` must run before `docker start`.
The printed copy-out and put-back lines were run unedited on that daemon (owner, modes, links and content held, the node started); `docker cp` leaves a unix socket out without a message.
That run was made before the put-back block gained its `export DOCKER_HOST` line and the ` && \` join of the `chown` and `docker start` lines; those two were not run on a daemon.

## storedDeploy

A stored helm block is resolved through `releaseOf`, the resolver upgrade uses, before any reader sees it; undeploy's `--namespace` and `--kube-context` flags still come first.
A second copy of the per-field order would send a teardown to another release.
