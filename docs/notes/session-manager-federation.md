# session-manager.js: federated dm notices

## mayHaveArrived

`sent` is peer-client's `req.writableFinished`: false on a refused connect, true when the socket was destroyed after the body was flushed. A timeout counts for a plain dm or ticket message whether or not it was sent, since the peer client raises the same error for both.
