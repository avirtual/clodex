# cli/src/upgrade.js

## probeFrom

A node that does not answer must not stop the upgrade: that would block the very upgrade that repairs it. The one exception is a 401 on helm and fargate when `noEnroll` is true: that node answers, and the run could not end with access to it.

## planHelm

The release, namespace and kube context come from `releaseOf`, which `patch node --read-wire-token` and the deploy path also use: a field the deploy block lacks is taken from the kubectl transport where that names it. A second per-field order here could upgrade, and re-point the context to, another release than the one it reaches.
The release and namespace are checked with `helmRejected`, which `cloudTokenSource` also uses, before the first helm call, and a flag value this plan joins into a `--set` pair is checked before the join: helm reads a leading hyphen as an option and a comma in `--set` as a second setting.
