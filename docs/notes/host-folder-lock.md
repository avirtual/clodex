# docs/notes/host-folder-lock.md

The guarantee: one cooperating host per supported file system. Nothing here
makes a store concurrency-safe; it keeps a second host out.

## takeHostFolders

The lock is held by `host-folder-lock-holder.js`, a child, never by the host:
POSIX drops every lock a process holds on a file the moment that process
closes any descriptor on it, so a host that held the lock itself would lose it
to its own `[agent:file view]` of the lock file, or to a read through a symlink
or hard link (measured in the t3188 experiments). The holder opens
nothing but the two lock files, and it exits when its stdin ends, which is how
it dies with the host however the host dies.

The call is synchronous because `headless-main.js` is a straight-line script
and `main.js` needs the answer before `app.whenReady` opens anything: a
`worker_threads` Worker owns the child, and the main thread blocks in
`Atomics.wait` on a shared flag for `timeoutMs + HOLDER_MARGIN_MS`, then reads
the one answer with `receiveMessageOnPort`. The child's exit after `held`
reaches the main thread as a worker message, so loss is seen only while the
event loop runs; a retake blocks the loop again for at most the same bound.

Hand-over, measured on an M-series Mac with a real Electron main: a take
started at the exit event of the previous host was held after 77 ms when that
host quit normally and after 80 ms when it was killed with SIGKILL, the
holder's own start included. The default 5000 ms wait therefore covers
`restartClodex`, the dev reload and `[agent:reboot]`; the desktop sets no
longer one. The desktop side is in `docs/notes/desktop-host-lock.md`.

Data folder first, home second: a `busy` on the home has already taken the
data folder, and the holder's exit on any non-`held` answer is the rollback
(`killHolder` is the belt for a holder that prints and then does not exit).
Every answer that is not `held` refuses: a lock file that can be read but not
written (`SQLITE_READONLY`), a foreign file (`SQLITE_NOTADB`) or an unwritable
folder would each let two hosts in if treated as free.

The holder's write inside `BEGIN EXCLUSIVE` is never committed, so the lock
files stay 0 bytes for ever and the test for "bytes unchanged" is exact;
`journal_mode=MEMORY` keeps SQLite from leaving a `-journal` file beside them.

`CLODEX_HOST_LOCK` is deleted from the env it was read from before anything is
started, whatever its value: a seat, hook, exec script or nested Clodex the
host starts must not inherit an operator's one-time emergency override.

## readOwner

The owner file decides nothing. The kernel's lock on the open file is the proof
of ownership and is paired with the holder process itself; the owner file can
be missing (an older build, a failed write), stale (a crash left it behind) or
foreign, and in every one of those cases the answer is the same and the text
says "last recorded owner" or just "another Clodex".

## HOLDER_MARGIN_MS

1500 ms over the holder's own wait: a Node start under Electron's binary with
`ELECTRON_RUN_AS_NODE` was measured at 100-400 ms on an M-series Mac, the
Worker start at about 50 ms. The holder shares one deadline across both files,
so its longest run is the wait, not twice the wait.
