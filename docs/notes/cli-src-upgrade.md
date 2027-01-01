# cli/src/upgrade.js

## probeFrom

A node that does not answer must not stop the upgrade: that would block the very upgrade that repairs it. The one exception is a 401 on helm and fargate when `noEnroll` is true: that node answers, and the run could not end with access to it.
