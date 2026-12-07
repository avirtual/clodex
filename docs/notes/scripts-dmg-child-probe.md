## cleanup

bash 5 runs the parent's EXIT trap inside a forked subshell that receives SIGTERM before it has reset its traps (measured on 5.3: about half of 200 immediate kills; 3.2: none). `kill "$watchdog"` right after a fast child hits that window, so `cleanup` returns unless it runs in the main shell; `BASHPID` is absent on 3.2, hence the `$PPID` of an exec'd `sh`.
