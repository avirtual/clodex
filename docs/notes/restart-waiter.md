# docs/notes/restart-waiter.md

## askRestart

Busy means mid-turn, not merely alive: an idle seat resumes with its context. The
plain question says "restored", not "resumed", because its idle count includes
shell panes, which reopen fresh.

## askPendingRestart

Restart Now disarms without `abandoned`: the request is met by the restart it
takes. Cancel Pending Restart is the one answer that owes every waiting agent the
news that no restart is coming.

`armedAt` identifies the pending restart that was shown. An agent joining it keeps
`armedAt`, so the answer still holds; a cancel and a new request change it.
