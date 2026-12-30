# cli/src/undeploy.js

## unmountedStateLines

The put-back copy has no `-a`: into a container, `docker cp -a` looks the image's user name up on the daemon's host, not in the container (known from the engine source, not measured here).
Without it the files arrive with another uid, so the `chown` must run before `docker start`.
