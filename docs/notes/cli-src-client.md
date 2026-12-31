# cli/src/client.js

## ANSWER_IDLE_MS

Node's `fetch` gives up after 300 s without response headers and after 300 s between body chunks; requests over a socket file keep both limits.

## FREE_SOCKET_MS

A Node http server closes an idle connection after 5 s by default, so the client drops its idle one first.
