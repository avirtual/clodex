# cli/src/wire-enroll.js

## READ_TOKEN_COMMAND

The token's path and its shape (48 lowercase hex characters and one newline) come from the installer: `wire_token_make` in `cli/deploy/clodex-deploy.sh`. They change together.

## readBackToken

The whole stdout must be the token. A shell start file on the node that prints to stdout makes the read-back refuse; searching the output for a token would trust text the node did not mean as one. The installer also keeps a token file it did not make, and such a token reads back as `token-unreadable`.

Exit code 255 is ssh's own: it ends with 255 when the login, the host, the network or the host key check fails, while a remote `cat` that fails ends with its own code (1 for a missing file). So 255 is `ssh-failed` and says nothing about the token file.

## capturePin

`firstContact` is decided from the known-hosts snapshot `capture` takes before the discovery connection: that connection can add the entry itself, so a read after it cannot tell first contact from a known key.
