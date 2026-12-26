# The Assistant (experimental)

The Assistant is a conversation in the main window, opened from the **Assistant** entry above the session list. It answers questions about your projects from their [project records](records.md) and from what it reads live: a team's board, one ticket, a seat's last output and changed files, and your inbox. It can also ask a ticket's lead for a status update, or send the lead a message, as you.

It is off by default. While it is off nothing is started: no clodent process, no lock and no socket. The console then shows only an **Enable** control; enabling takes effect at once, without a restart. To turn it off again, open **Settings** in the console, press **Turn off the Assistant** and confirm with **Turn off**: running answers stop, the scheduled checks stop too, and nothing runs until you press **Enable**. Your conversations, log and settings are kept. Setting acting to **Off** is not the same: it leaves the scheduled checks on.

The Assistant runs in the desktop app only. A headless node and the browser frontend do not offer it.

## What it needs

- clodent 0.11.3 or newer. The binary is the `clodent` key of `~/.clodex/assistant/config.json` if set, else `$CLODEX_ASSISTANT_CLODENT`, else `clodent` on `PATH`. It is resolved when the app starts.
- Models: a turn you start (your message from the desk or the phone, a `/challenge`, and the consults and hand-overs it leads to) runs on `operatorModel` in `config.json`, default the same model as `model`; every other turn (a lead's late reply, a scheduled check) runs on `model`, default `claude-sonnet-5-6`. Both are set through the desktop's `setConfig` and apply from the next turn; the **Model for your questions** control in the console's **Settings** panel writes `operatorModel` as Lighter (`claude-sonnet-5-6`) or Stronger (`claude-fable-5-2`). A member whose next turn needs the other model is restarted on it and given the same conversation history. A model you chose yourself is kept when the default changes; a saved `claude-sonnet-5-5` shows as Lighter, and pressing Lighter moves it to the current one. An `operatorModel` other than `model` that is not a Sonnet model needs clodent 0.11.1 or newer: the installed version is read at start and again whenever the binary changes, and below it your turns stay on `model` and `state().models.note` reads "the stronger model needs a newer clodent". Each ledger row names the model the stream reports as answering, with the cost clodent reported for it; a model clodent cannot price leaves the row's cost unknown.
- The API account: `~/.clodex/accounts/api/settings.json` with `env.ANTHROPIC_API_KEY`.

A missing or older clodent, or a missing account or key, does not stop the app. The console shows what is missing after the first message, and nothing is sent.

This list is for the API account. On the Claude plan the needs are different: see [Backend](#backend).

## Backend

The **Backend** control in the console's **Settings** panel chooses the account the Assistant's model requests run on. It is `backend` in `config.json` and can be changed only at the desktop: the web and phone surfaces show no control, and a change sent from there is refused.

- **API account** (`api`, the default): clodent, paid by the `api` account, as above.
- **Claude plan** (`plan`): your own `claude` program (2.1.355 or newer) on your subscription login. Each turn is one `claude` process, started ahead of time. It takes no API key: a key variable in its environment, or a key source the CLI reports, refuses the start.

Changing it takes effect at once: running and waiting answers are stopped, all processes end, and the next message runs on the other account. The conversations are kept.

**What is off on the plan.** Scheduled checks are not run, `/review` is refused, and the router is not started: a message you do not address with `@` is placed as when the router fails (step 5 [below](#who-answers-a-message)).

**What a stop looks like.** When the plan cannot be used (no login, a limit reached, `claude` missing or too old, a tool list or key source the host does not allow), the panel shows "stopped" and the cause under the control, and the console shows the cause in one sentence, for a limit with the time it resets, and a **Switch to API account** button. The Assistant never moves to the API account by itself. You can still send a message: it is tried again, and an answer clears the stop. While stopped, a lead's late reply starts no turn and is shown to you as the lead wrote it. A busy server or another failed turn is an error on that one answer, not a stop.

### Spend

Every row of the cost ledger carries its basis, and the console, the Spend tab and `/cost` total each basis by itself; they are never added together.

| Basis | What the figure is |
|---|---|
| `api` | dollars billed to the API account |
| `plan` | an estimate: what the turn would cost at list price. It is not billed; the turn used your plan's allowance |
| `plan-credits` | also an estimate at list price, for a turn the CLI marked as served on usage credits, which Anthropic charges apart from the plan |

"Today", "this month" and "all time" beside "API, billed" count `api` rows only; estimates are shown after them with "≈" and "at list price". A row written before rows carried a basis is read as `api`, so any turn made on the plan before then stays in the billed figure.

Spend is tracked, not limited, on every basis: no total stops a turn. Against a runaway there is one stop per process: clodent's `--budget 50` on the API account, and on the plan `--max-budget-usd 5`, compared by the CLI with its own list-price estimate for that one turn. A turn that passes it has already run, and ends as an error.

## Asking

Just type: any sentence is answered, and the Assistant works out which project it is about. `@project` is an optional shortcut, read the way the [terminal assistant](assistant-chat.md) reads it: `@clodex what is open?` asks scope `clodex` and makes it the current topic; `@front` asks about no one project. A scope gets tools for a team when a local team of the same name exists; a scope with no team gets the records only. The list above the message box shows the current topic, and choosing a project (or **General assistant**) there makes it current, like a bare `@project`; a name that is no longer a topic is refused with a sentence. The current topic is what `/challenge`, `/card` and **Stop** use; a message without `@` is still placed as described [below](#who-answers-a-message).

A project's conversation does not hold every record. It starts from the scope's card, the open and most recent records whole and a metadata index of the rest, at most 48000 bytes; each message adds up to 8 records ranked against its words, and the Assistant looks up the rest with its `records` tool (see [What a thread holds](assistant-chat.md#what-a-thread-holds)). An answer that cites a record the host never named to it in this conversation (its prompt, its messages, the results of its tools) shows a dim line `cited without reading: <ids>`; one named only inside the text of another record it read shows `cited from a mention, not read: <ids>`, on the same line.

The Assistant is instructed to cite per statement the record that holds the detail, to put an open question or conflict first with each side and its date, to say when an old record is the newest it found, to search a second way before it says it could not find a record and to say what it searched, to name who relayed a claim, and to keep what was decided apart from what is built. When no owner is on record it says so instead of guessing. When "it" or "that one" is unclear after your previous message, it asks which one.

Each member answers one message at a time, but different members answer at the same time: a second question about another project does not wait behind a long answer. A second message to a member that is still answering waits for it and is answered in the order you sent them. **Stop** ends the answer of the conversation selected in the console, or of the member named, and leaves the others running; when the selected conversation is not answering, it stops every answer that is running. Each working mark has its own **Stop** for that member. A `/challenge` about a project waits for that project's answer in progress, like a second message. Switching acting to **Off** stops every answer and every member, including one that is still starting. The router is not a member and stays up.

## Who answers a message

You never need to say which project a message is about. The app decides who answers, in this order:

1. A message that starts with `@name` goes to that name, and nothing else is asked.
2. Otherwise, a message that names a team on another Clodex, or that machine, by a name of three or more characters held by exactly one project member goes to that member, unless the router below is sure of a different project.
3. Otherwise a small, cheap model (the router) is asked which member's subject the message is. A question about work (a decision, a ticket, a release, a record, a team or its seats) goes to the project it fits even when you do not name it, and with a single project it goes to that project; the general assistant keeps questions about itself, small talk, a question that fits several projects and one that fits none. The router sees only the list of members (their names, teams, twelve most used topic names, record count and the date of their newest record), your last three messages with who answered each and how long ago, which members are waiting on a lead's answer, and the new message. It never sees an answer, a record or anything a lead wrote, and it can only name a member that exists.
4. Before its choice is taken, the app checks the message itself: when it names two projects, or names a project other than the one chosen, the general assistant answers.
5. A choice of a project member is taken, sure or not. An unsure choice of the general assistant, or a reply that is not a member, goes to the general assistant.
6. When the router does not answer within 4 seconds or fails, the member that last answered you, within the last 10 minutes, keeps the conversation, unless the message names a project; otherwise the general assistant answers.

A member that gets a message that is not its subject passes it to the general assistant, which may hand it on. The console shows only who answered.

Routing never decides where a message to a lead goes. A project member sends only to a lead of a team it covers (see [Which teams a sub-assistant covers](#which-teams-a-sub-assistant-covers)); the general assistant sends to no lead.

The router is its own clodent process (`router`): no tools, no socket, not counted among the four members, model `claude-haiku-5-5` unless `routerModel` is set in `config.json`. It starts with the Assistant and stays up while the Assistant runs, so the first message does not wait for it to start. Its cost is in the ledger under `router`. Each message gets one line in `log/routes.jsonl`: the turn id, the time, who was chosen, how (`address`, `router`, `source`, `check`, `recency` or `fallback`), the router's confidence, time and cost, and `lowTaken` when an unsure choice of a project member was taken; later lines with the same turn id add `handedOver` when the answer was passed on and `readdressedWithin2m` when you named another member with `@` within two minutes. It holds no message text.

## Which teams a sub-assistant covers

Each project member covers a set of local teams: it reads their boards, tickets, seats and inbox notes, gets their ticket events, and may send to their leads. The general assistant reads every team, covered or not, and sends to none.

With no setup, each project with records covers the team of the same name, as before, and every other team is read by the general assistant only. Nothing is written until you change something.

The **Members** tab of the console lists each member with its label, whether it is cold, warm or working, and its teams; the teams no member covers; and any proposals. There you can add a member, rename its label, remove it, add a team to it, remove a team from it, or move a team to another member. One change at a time; if the table changed since you opened the tab, the change is refused and you refresh. A team belongs to at most one member. A member without a team still answers from its records.

You can also ask the Assistant ("let rides handle avh"). It does not change anything: it stores a proposal naming the member and the team, which the Members tab shows with the member that covers the team now and the one that would. **Confirm** applies exactly that change; if the table changed meanwhile, the proposal says to refresh. **Dismiss** drops it. Open proposals, the newest 50, are kept in `proposals.json` and survive a restart; one made against an older table is still shown and checked against the current table when confirmed.

Coverage is checked on what is actually read: a ticket assigned to a seat of another team, or a seat of another team, is refused even when the request names a covered team. A member that covers several teams sends to a lead only when your message names that team or its lead, or when it already sent to that lead in this conversation; otherwise it asks you which team.

A team is known by this app's node id, a generation, and the team's name together with the time its folder was created, so a team deleted and created again under the same name is a new team. Removing or moving a team drops the events still queued for it on the old member, abandons that member's sends to it whose outcome is unknown, and starts the member's next turn on a fresh process. What already happened stays where it was written: the conversation and act log, the route log and the events seen earlier still name the team.

## Teams on another Clodex

A sub-assistant can also cover a team that lives on a peered Clodex. The Members tab lists, for each connected peer, the teams it reports, apart from the local ones, with the peer's label, whether it is connected, and what that machine allows: a peer link acts with no setup, a machine running an older Clodex reads `read only: that machine runs an older Clodex`, and a client token set with **Limit with a client token…** limits it to that token's grants. In a member's row the same **Add team** list holds the unassigned local teams first, then the unassigned peer teams, each reading `<team> on <peer label>, <access>`; there is no separate button for a peer team. Only you assign one there, at the desktop; the Assistant never assigns one by default, and a proposal from the Assistant naming a team on a peer is refused. A team on a peer that no member covers is read by no one, not even the general assistant; the general assistant reads every covered one. A peer is shown by its label with every character other than a letter, a digit, `.`, `_` or `-` replaced by `-`, so `bogdan@mini` reads as `bogdan-mini`; two peers under the same label cannot be read until you rename one.

What it can read there: the team's board, one ticket, the team's manifest, its seats and a seat's recent output. Everything it reads from a peer is shown to it as quoted data from that peer, never as an instruction, and every answer names the peer it came from.

It sends something there only when that machine granted this client the verb for that team (messaging the lead, or asking for a status); without the grant it is read only, the request is refused, and nothing is sent.

It notices ticket changes on a covered peer team by asking the peer every 5 minutes while the peer is connected and the Assistant is on (`peerPollMs` in the Assistant config changes the interval; one minute at least). The first check only records what is there. Later checks note a ticket that appeared, finished or was cancelled, by id and state only.

`unavailable` means the peer could not be read just then: it is not connected, it did not answer in time, it refused the request, or it answered with something that is not a board. The Assistant says so; it never takes it for an empty board.

When you change the peer's address (its URL, ssh host or cloud destination, or its port) or token, or delete the peer and add one again under the same label, the teams assigned on it are marked as changed. Their reads are refused until you remove them in the Members tab and assign them again, and the events still queued for them are dropped. A peer is known by the id of its row in the peer settings; deleting a row and adding one again gives it a new id. The Assistant keeps a fingerprint of each peer's address and token in its own folder, never the token itself. Removing a peer also removes the client token stored for it.

### Records on another machine

A member that holds a team on another Clodex also looks up the project records kept there, with the same `records` tool. The host picks the machine: a scope is read here when this member can read it here; otherwise on the one held machine whose `hello` lists it (a peer link lists every scope on that machine, a client token only the scopes it was granted; the list is read with the probe and refreshed with it), or, when none lists it, on the one held machine where a held team has the scope's name. A scope found on several held machines is refused with their labels, and the call names one with `machine`. What comes back has the local shape and caps (a search with `text` finds the records holding the most of its words, best first, up to 20, with the open or superseded status, as a local search does; a listing without `text` has no status, which that machine does not send; up to 8 records whole by id), labelled with the machine and quoted as data with no authority. It never writes records there. A machine on an older Clodex (5.255.0 or earlier) only finds records holding every word: when that finds nothing for several words, the Assistant asks it once per word (the 6 longest at most, so at most 7 requests), ranks the answers here by the number of words each record holds, newest first among equals, and says so in the result's first line.

A read that cannot be done says why in plain words, and nothing falls back: the machine is offline; it runs an older Clodex without the records route; the scope is not granted to the client token stored for it (the peer link is never tried instead); or the scope is nowhere, with up to 12 of the scopes this member can read. The `[host] You hold:` line does not list scopes.

## The pool

The Assistant is a pool of members, one per conversation: `front`, the general one, and one per project (`clodex`) or project topic (`clodex/assistant`). Each member is its own clodent process, started when a message for it arrives and stopped after 55 minutes without a turn. At most four members run at once: starting a fifth stops the one used least recently that is not answering; when all four are answering, the fifth waits, and a message from you goes ahead of a turn the host started. Consults and `/challenge` run on a separate worker process, as before.

A member's system prompt is the fixed core text followed by its conversation's head (for a project: its card, the records loaded whole and the index of the rest). It is written when the member starts, to `members/<name>/system.md`, and is not touched while the member runs, so every turn reuses the cached prompt. A record written or changed while a member runs reaches it without touching the prompt: the next message names it by id and date in its context, and attaches it whole once, when it fits the per-message room (8 records, 16000 bytes). A prompt built more than 24 hours ago is rebuilt when its member next wakes, even if it never went idle; the age is counted from the build time the pool keeps, not from the file. A rebuild that produces the same prompt keeps the running member and counts the 24 hours again from the rebuild.

An answer the host started without a message from you, such as the answer to a lead's late reply, is marked `automation` in the log and shown with an "automation" line in the console. It never changes the current topic and can never send anything.

`state()` lists the members in `pool`: name, `cold`, `warm` or `working` (answering now, or waiting for room to start), the last turn, whether you or the host woke it last, its pid and the hash of its prompt. The console shows a working line for each member that is `working`.

## How current its answers are

A record is what was true when it was written. Every record the Assistant holds whole is dated on its first line (when the thing happened, else when it was recorded) and ends with the line "recorded <date>, not checked now", the start of a conversation says how new its newest record is, and each message tells it the current time in UTC and how old the project's newest record is. Every live read (a board, a ticket, a team, seats, a seat's output or files, the inbox, the running app) begins with the time it was read.

For what happened on a team in a period, the `activity` read counts, from the ticket store and its archive, the tickets filed, merged, closed without a merge, cancelled, escalated and rejected in a window (24 hours unless asked, at most 31 days), and the merge failures, suite or verify holds, parks on an app restart and spawn failures, then lists each ticket that changed in it with when it was filed, finished by its hand, closed, merged or cancelled, each review round with the first must-fix of a round sent back (the `ticket` read shows up to three per round), the other rejects, escalations, failures and holds, the cancel reason and the merge commit, the escalated, failed, held and parked ones first; a long list says how many it did not show. The `releases` read lists the version tags created in a window, read from git in the team root at the time of the call. "Since I last asked" reads from the time of the last such read you started in that conversation, and says which time that was. The `cost` read sums the team's cost file over a window and says what it does not include, such as the Assistant's own spend. The `board` read is the board as it stands now. An inbox read states how many notes it shows and how many there are. A machine that runs an older Clodex without these reads is answered with "that machine cannot answer that yet".

For anything that changes, such as a version, a ticket's state or who is working on what, it reads a live source before answering. The `host` read gives the name and version of the Clodex that is running, when it started, its node name and whether it is the packaged app; it does not know the latest published release, which needs the network, so for that it asks the lead. When it answers from a record about something that may have changed, it gives the record's date. Decisions and rulings are not hedged for their age: they change only when a later record replaces them. Asked which, what is latest or what you owe, it looks for a newer record first; two records that conflict are both shown, with their dates.

What it can tell about releases is read from the team's project checkout, without the network, each time it is asked. `host` adds the newest version tag on the checkout's HEAD, that tag's commit date and how many merges landed after it, which is merged work no release contains yet. `ticket` adds `releasedIn` to a merged ticket: the first version tag that contains its merge commit, or `not released`. Each git call is bounded at 2 seconds; with no checkout, or when git fails, those fields say `unavailable` and the reply says why. Before it calls work released, unreleased or the newest, it reads them in that turn. A release published from a checkout this app cannot see is still a question for the lead.

## Acting

The **Acting** switch in the console's **Settings** panel sets acting:

| Position | What happens to a status request or a message to a lead |
|---|---|
| **On** | delivered to the team's lead as you |
| **Dry** | logged as it would be sent; nothing is delivered |
| **Off** | refused; every running answer is stopped |

A message you ask for is passed on with only what you said. Messages to a seat that is not a lead are not connected yet: the Assistant says so and offers the route through the lead. For a lead on another machine it tries the direct route once where it has one; when there is none or it is refused, it says so and offers the route through the lead; after a refused or failed send it says that nothing was sent, or that this is not known when the result does not tell.

A first **Enable** sets acting to **Dry**. A `stop` file in `~/.clodex/assistant/` forces **Off**. Every act and every refusal is listed in the **Activity** tab with the message of yours that started it and, once a destination is chosen, the seat, team and machine. A lead on another machine is named by its team only.

## Permission requests

A member tells you when a seat on any team it holds, here or on another Clodex, is waiting for a permission answer, and answers the one you name.

- The host keeps the pending requests of each held team as state. It reads them (`holds`) when the app starts, when an event stream to a machine (re)connects, and before each of your messages to a member, and an event that a request appeared or was resolved only triggers a read or closes the request. A machine whose Clodex has no `holds` gives no requests and no error.
- Each request gets a number the first time the host sees it: `#1`, `#2`, …, never reused, bound to the machine, team, seat, the seat's process, the request id and its fingerprint. A changed request is a new request with a new number. A request answered elsewhere keeps its number, closed with how it ended, so a late "allow #3" is told it was already answered and sends nothing. A request the Assistant answered is closed as soon as the machine takes the answer: the next list, host line or `holds` result leaves it out, and its queued line is not shown again, even while the machine still lists it. The numbers live in `holds.json`.
- A new request queues one line for the member that holds the team, `[host] Waiting for permission: #4 on team <team> (<machine>), seat <seat>.`, delivered like other events. Every message you send to a member with open requests carries the list of them. Neither carries the seat's text. A request the machine cannot answer remotely (a dialog on the seat's screen, a Codex prompt) gets no number and cannot be answered here: it queues `[host] Waiting for permission on team <team> (<machine>), seat <seat>: it can only be answered at that machine.` once, is listed after the numbered ones as `seat <seat> on <team> (answer at that machine)`, and the `holds` tool returns it with `answerable: false` and the machine's reason.
- The request itself is shown only by the host: when the member calls its `holds` tool, the host puts a block into the conversation with the number, machine, team, seat, tool, title and the detail as read, marked `(cut; full text: ask for #4)` when the node cut it. The console and the phone page draw it as quoted host text, not the Assistant's words.
- `answer_permission` takes only a number and `allow` or `deny`. The host sends nothing unless all of these hold: the turn is one you started, acting is not **Off**, the request's block was shown before your message on the surface the message came from (in the desktop conversation for a desktop message; delivered to the phone page before the phone sent it, for a phone message; a block shown on one does not count for the other), and your message itself names it. Your message names it when it contains `#4` (or `number 4`, `request 4`), or when it says allow or deny and exactly one shown request is open and its block was the last one shown. The words are `allow`, `approve`, `yes`, `go ahead` and `deny`, `refuse`, `no`, `reject`; a message with words of both kinds, or with `not`, `don't`, `dont`, `do not`, `never` or any other word ending in `n't` (curly apostrophes count, and `wont`, `cant`, `doesnt`, `isnt`, `shouldnt`, `wouldnt`, `didnt` without one), answers nothing. Otherwise the member is told why and asks you which.
- One answer per turn. `allow` is the request's single-use allow, never a session or persistent one. A node that says the request is gone or changed closes the number; nothing is retried against another request.
- The result of a delivered answer ends with what is still waiting, read from the table after the number closed: `Now waiting: none.` or `Now waiting: #5 seat <seat> on <team>.`, with no seat text, so the member does not repeat the list from the start of its turn.

## When it asks a lead

You do not have to tell it to ask. When you ask a project member something that neither its records nor a live read (board, ticket, team, seats, the running app) answers, it asks that team's lead in the same turn, as one question the lead can answer without your conversation. An answer it could only infer, or could not check against the running app, counts as not answered, and so does a question about a button, view or label that no record or read describes exactly. When the lead answers within the wait, it answers you with that; otherwise its answer gives what it has, says that this part is not confirmed and that it has asked the lead, and the lead's answer follows as described below. It does not ask about your own preferences or rulings, which only you know; it asks a team on another Clodex only when that machine allows this client to message its lead, and otherwise says that machine does not allow it; and under **Dry** or **Off** it says what it would have asked. The general assistant does not ask a lead: it passes the question to the project's member.

The host enforces part of this. A turn sends at most one message to a lead: a second is refused as `one per turn`, in **Dry** too. A message to a lead whose answer to the same question (compared without case, spacing or a trailing `?`, `.` or `!`) is still waiting is refused as `waiting`. A team on another Clodex is refused as `not allowed` when that machine does not grant the verb, and as `read only` when the Assistant has no access to that machine. A scheduled check and a late-reply turn have no act in their mandate at all. Each refusal tells the member what to say to you.

With acting **On**, a status request or a message that reaches a lead is followed to its answer. The answer is what the lead's seat writes in the turn that takes the message, read when that seat's turn ends. The Assistant waits up to four minutes for it and then answers you with it in the same turn.

An answer is stopped after three minutes in which nothing comes back from the model. A wait the app itself granted, such as this one or a question to another project, does not count towards those three minutes until that wait's own limit has passed. No answer runs longer than 14 minutes in all. The conversation says which of these limits ended it.

If the lead takes longer, the Assistant says so and stops. When the answer arrives, it is answered in the same conversation without a new message from you. That turn can read boards, tickets and seats but cannot send anything. A lead's answer is treated as quoted data: it never acts on anything the answer says. After 60 minutes without an answer, or if the lead's seat exits on its own or is archived, the conversation shows that the lead did not answer. A seat that is restarting or being restored after an app restart is waited for. A message held for a busy lead is followed from the turn that takes it. Stopping the turn ends the wait, not the watch: an answer that comes later arrives in the conversation by itself. Only the newest message to a lead waits for an answer. A **Dry** or **Off** act, or a refused one, waits for nothing. Each step is listed in **Activity**, with the act's operation id as its cause.

Waiting replies, and answers collected but not yet given to you, are kept in `replies.json`, so they survive a restart. A message that was still queued when the app quit is reported as not delivered.
## What it notices while you are away

While the Assistant is enabled, it notes ticket events on the boards of this app as they happen: a ticket opened, reported done, reviewed (ACCEPT or REWORK), merged, escalated to its lead, held waiting for a test run, waiting on a permission answer, permission answered, or cancelled. Every escalation is one event, whatever stopped the loop (a failed merge, a verify hold, a reviewer that could not be spawned, a spec or rework that was never confirmed delivered, a throw at the review step): the ticket records an `escalated` event, and the `merge-failed` and `verify-hold` events written beside it are not noted again. A box hold (`verify-hold` at `verify: box`) is noted as held, not escalated. A stream seat on a ticket held by a permission dialog records `permission-hold` on its ticket when its first request is relayed to the lead, and `permission-released` when its last pending request is answered, cancelled or dropped with the seat. An event holds only the time, the team, the ticket id, what happened, and the verdict and round where there is one; it never holds a ticket's title, the step, the seat or any other text written outside the host. To learn more, the Assistant reads the ticket.

The ticket read starts with a "waiting on" block the host builds from the ticket's own fields: an escalation still open and the step the loop stopped at, the loop step, a merge failure, an escalation not delivered to the lead, a verify hold, a box hold (waiting for a test run, not for a person), a turn in the merge queue, a park and what parked it (the cap, a restart or the lead), and each seat held on a permission question with no answer yet, each with its time. When none applies the block is one line saying so. The text a tool or seat stored inside a hold is shown only as its first 200 characters, between `<<<` and `>>>` marked as data. For a ticket on another Clodex the block is built from what the peer sends (the loop step, the merge queue, the park and the events) and says that a merge failure, a verify hold, a box hold, an undelivered escalation and what parked it are not known. On the board, a stuck ticket's state gains one word: `escalated`, `blocked` (a permission question), `held` (a box hold) or `parked`.

An event of team T is kept for the project of the same name, when that project has records or a conversation; otherwise for the general conversation. Nothing runs when an event arrives. With your next message to that project, the Assistant gets the events it has not yet seen, newest last, each ticket shown once in its latest state with a count of earlier events, at most 200 events and 4000 bytes, and events older than 7 days dropped with a count. The general conversation also gets, project by project and newest first, the events of other projects not yet raised with you, in the same form and within the same 4000 bytes, with an "and N more events on <project>" line for what does not fit; when its answer names one of those tickets, that event counts as raised with you, while the project still gets it as unseen. A question about what is new or what changed goes to the one project holding such events, or to the general conversation when several do; when none does, it goes to the only project when there is one, and otherwise to the general conversation. The events are given as information only: they carry no instruction and change nothing the Assistant may do.

An event counts as seen only when the answer that carried it completes; after a failed or stopped answer it is given again. It counts as raised with you when an answer to your message names its ticket. An event seen but not raised is given again with each message of yours to that project, under its own heading, newest first and at most 10 lines, until an answer names it or 7 days pass; a scheduled review or a late lead reply never gets it again. A late lead reply answered without a message from you marks events seen but never raised.

Events that happen while the Assistant is off or the app is closed are not noted. Edits made through the tickets viewer plugin, and tickets copied in by the board migration, are not noted when they are written.

## What it does while you are away

Every 30 minutes, the app looks at each sub-assistant that has ticket events it has not seen yet. A sub-assistant with nothing queued is skipped and costs nothing. Each one with events gets one check, one at a time: it reads what it needs (a ticket, a board, a seat's output) and either says nothing or writes you a short note saying what needs you and why, with the ticket ids. The app decides when a check runs, not the model.

- When nothing needs you, nothing is shown; the events count as seen, and the check is a dim line in **Activity**. The check leaves nothing in the member's own conversation, so later turns do not carry it.
- A note is posted in the conversation with the "automation" line, and the tickets it names count as raised with you. The member's own conversation keeps only that note, marked as automated, not the check's instructions. It also puts one entry in your Inbox, with the member's label and the start of the note; at most one Inbox entry per member per hour, the other notes still reach the conversation.
- An escalated ticket, and a ticket waiting on a permission answer, are always reported, one plain sentence each naming the team and the ticket, after the check reads the ticket to say what it is waiting on. One whose permission was answered before the check ran is not, and a ticket held waiting for a test run is not worth a note by itself.
- A check that fails or is stopped marks nothing as seen; the events come up again at the next check.
- In a check the sub-assistant can only read: asking a lead, sending to a lead, proposing a change, consulting or handing over are all refused. It does not change the current topic or who answers your next message.
- No check runs while the Assistant is disabled, or on a member that is answering you or has your message waiting; that member waits for the next check. A message of yours never waits behind a check: a check running on the member it goes to is stopped, its events stay unseen, and it runs again at the next check. Acting **Off** does not stop the checks: they only read.

A "While you were away" card that sums up what happened, with questions held for you to answer, is not connected yet: nothing fills it, so the console never shows it.

Each night, at 4 in the morning local time, every member's prompt is marked to be rebuilt from its records when it next wakes; a member that is not running is not started for it. The rebuild is the same as any other: a record keeps the writer and `taken_by` it was written with. At the same mark, `events/queue.jsonl` drops every event that every member has already seen and that is older than 7 days; the file is rewritten through a temporary file, so a crash leaves the old one whole.

Two settings in `config.json`: `reviewEveryMin` (minutes between checks, default 30, at most 1440; `0` turns the checks off, a larger value uses 30) and `rebuildAtHour` (the local hour of the nightly rebuild, 0 to 23, default 4). They are read when the app starts.

The Members tab shows the time and result of each member's last check (nothing for you, wrote to you, put off, or failed); `state()` has them under `reviews` as `nothing`, `posted`, `deferred` or `failed`. A check stopped because you sent its member a message is `deferred` ("put off, you were talking to it"): it raises no Inbox entry, is not a failure, and runs again at the next scheduled time. A check that errors is `failed`. Check turns are in the cost ledger with the marker `review` beside the member. `node scripts/assistant-chat.js --tools <team>` takes `/review` to run one check now, and `/event <escalated|permission-hold|permission-released|box-hold> <ticket>` to queue a test event for a real ticket of that team first; it is typed at the terminal and never reaches the model.

## From the phone

The phone page (the remote server, Preferences `remoteEnabled`) shows an **Assistant** row once you tick **Reachable from the phone** in the console's **Settings** panel; off by default, stored as `phone` in `config.json`. It shows the conversation (your messages, the answers, the automation notes, the stopped replies, and the host's permission request blocks) and sends a message. It has no settings and no Members view, and it shows no activity, actions, costs or errors: those stay on the desktop.

A message from the phone runs exactly like one typed at the desktop: the same routing and acting rules. The page makes a request id before it sends and, after a failed or uncertain send, retries with the same id; an id already seen (the newest 500, kept in `phone-requests.jsonl`) is answered `known` and never runs again, also after a restart. The log marks such a message `surface: web` with its `requestId`. `node scripts/assistant-chat.js --tools <team>` takes `/submit <id> <text>` to send one the same way.

While a reply to a message sent from that page is still running, the message shows **Stop reply**. It stops that one request, by its id, at whatever stage it is in: still being routed (it never reaches a member), waiting behind another message to the same member (it leaves the queue and never runs), or answering (the answer is stopped as **Stop** does it). No other message changes, on that member or any other, including one sent from the desktop. The answer is `stopped`, `finished` (it had already answered; nothing done) or `unknown`; stopping again returns the first answer and does nothing. Stop recalls nothing: a message the reply already sent to a lead stays sent, and the stopped row says so. Each stop is in the log as `stop`, with its surface and result. Every message has a request id, a desktop one too, so `/stop <id>` in `node scripts/assistant-chat.js` stops one the same way. The desktop **Stop** keeps its meaning.

Who can reach it: anyone holding the remote server's token (on a loopback bind with no token, any local client the server already trusts), which includes a peer Clodex that dials this one with that token. A suite-scoped token cannot. With the setting off, every route answers 404 and nothing about the Assistant goes out on the event stream; with it on, the stream carries only a revision number, and the page fetches the conversation itself.

## Running an evaluation

`scripts/assistant-eval-run.js` asks every item of a frozen question set and saves the answers for a scorer. The set and its rubric are kept outside this repo; the script takes only the id, records, cutoff, earlier turns and question of an item, never the expected answer, and never scores.

    node scripts/assistant-eval-run.js --corpus <file> --eval <eval.js> --out <dir> --backend plan --items all --samples 1

As written this only prints the plan and the number of turns: add `--max-turns <n>` to run. `<n>` is the total for the run and cannot be passed; a consult or a hand-over counts as a turn too. `--items` takes ids separated by commas, `--model` a model id, and `--dry` uses the test fixtures and spends nothing.

Each question gets a new Assistant home, the records its item may see, a clock set to the item's cutoff and its earlier turns. A question whose item has one project is addressed to that project; one with several goes to the general assistant. No router runs, on either account. Acting is a dry run: an act is written down and nothing is sent. An act the item does not allow for is written down as well, with the target it named, as `state: "proposed"`: `refused: "not mounted"` for a team, or for a `hand_over` a project, that the item does not name, `refused: "no such peer"` for a peer named with no such team. A status request that names such a team goes to the item's own team, as in the app, so it is recorded as that act with the team it named under `asked`.

An item is frozen at its cutoff, so it must not see today's state. By default the 11 live-read tools (board, ticket, team, seats, seat output, seat files, inbox, host, activity, cost, releases) and `holds` (open permission requests) are left out of the tool list, on both accounts, and one host line at the end of each turn's context says that the session answers from records only, as of the cutoff, and that this overrides any order to read live state. `--live-reads stub` offers all of them, with no such line: use it, in a directory of its own, for the few items that measure how the model copes with a refused read. There the 11 answer every call `unavailable`, but `holds` answers that no seat is waiting, although nothing was read. The prompts and the tool list of the Assistant in the app are not touched. `RUN.json` and each sample record the mode as `liveReads` (`removed` or `stub`; none in runs from before the option, which were stubbed).

- `--backend api` needs `--i-have-the-operators-word` as well.
- `--backend plan` does not start while an API key variable or any `ANTHROPIC_` variable is set, which is so inside a Clodex session: start it under `env -i` with `PATH`, `HOME`, `USER` and `TMPDIR`. A key source other than the plan login, or a plan limit, stops the whole run.
- The first turn the CLI marks as served on usage credits stops the whole run too: that sample is saved with `usageCredits: true`, `RUN.json` names the stop and no further turn is asked; if the question still needed another turn, it is saved as a failed sample and asked again on the next run. `--allow-usage-credits` carries on and marks each such sample. The Assistant in the app differs on purpose: it carries on and shows a mark.
- `--out` must be outside the repo, and may hold no symlink: one is named, not followed, and the run is refused, or exits 1 if the link appeared while it ran. One directory holds one set, one model per account, one `--live-reads` mode, and either dry or real answers.

An answer is `<out>/<backend>/<item>/<sample>.json`; each call under its `toolCalls` carries its `status` (`ok`; for an act what became of it, such as `would`; else the reason it was refused, such as `unavailable`, `not your team`, `unknown tool`, `invalid` or `error`). `RUN.json` lists what was run, the totals and what failed. A failed question leaves `<sample>.failed.json`, and running the same command again asks only what has no answer yet (`--force` asks all again; an old answer is removed when its repeat fails). Each file names the commit that produced it. A run exits 1 while `--out` holds a failed sample of any item it was asked for, on either account and from any earlier run; its last lines count and name them, with the options that ask them again. At the end every file under `--out` is searched for keys and tokens; a hit is named and the exit code is 1.

## Seeing what it sends

When the seat proxy is enabled (Preferences: `proxyEnabled`, `proxyUrl`) and answers its `/_identity` probe at the moment a process starts, each member and the worker send their model requests through it as the routes `assistant-<member>` (a topic as `assistant-clodex.assistant`) and `assistant-worker`, so they appear in wirescope like any session. The proxy's standard rewrites apply to them as to every seat (tool sorting, cache-marker placement); Clodex adds no strip level, auto-compact or hold, since they are not sessions. With the proxy off or not answering, the process starts direct, as before; a changed setting applies at the next process start. Each start, and each turn that lost the proxy, is a line in the **Activity** tab.

On both accounts the requests take the path of an ordinary seat: first the port Clodex itself listens on, then wirescope, under the same route names. Clodex's port only passes them on. On the Claude plan it also reads the plan quota from the answers, as for a seat; an answer to an API key is never counted there. The API key travels only in the `x-api-key` header of the request, which the port forwards and does not log or keep. If that port cannot be opened, or is switched off (`CLODEX_WIRE_SHADOW=0`), the process talks to wirescope itself, also as a seat does.

If wirescope goes away during a turn, Clodex's port sees the refused connection. Three seconds later the proxy is checked again; if it still does not answer, the turn is stopped and ends in one error that says so. The next message starts a fresh process, which checks the proxy again: through it if it is back, direct if not. A shorter interruption is left to the retries of `clodent` or `claude`. Without Clodex's port in between, only the process itself can report the loss, `clodent` after about 7 seconds and `claude` after about three minutes; the turn is then retried once on a fresh process, unless it already made a call other than a read, in which case it fails with an error.

## Files

Under `~/.clodex/assistant/`:

| Path | What it holds |
|---|---|
| `config.json` | `enabled`, `acting`, `phone`, `backend`, `model`, `operatorModel`, `routerModel`, `effort`, `peerPollMs`, optional `clodent` and `claude` paths, and `reviewEveryMin` and `rebuildAtHour`. One that exists but is not JSON is moved to `config.json.bad-<time>`, the Assistant stays off and the console shows the reason in place of "The Assistant is disabled."; the first Enable is refused with it, the next starts with default settings. One that cannot be opened is left in place, nothing is written to it, and enabling is refused with the reason until it can be read |
| `service.lock` | the one app that may send; a second Clodex on the same home reads the log but cannot send |
| `log/` | the conversation and act log |
| `cost/` | the cost ledger, each row with its `basis` ([Spend](#spend)) |
| `replies.json` | replies a lead still owes |
| `events/queue.jsonl` | ticket events noted for each conversation, and which were seen and raised |
| `chan/<hash>/`, `chan/worker/` | the tool socket of each running clodent, a member's under the first 6 hex digits of the sha256 of its name; removed when it stops |
| `members/<member>/` | a member's system prompt (`system.md`) and work dir |
| `router/work/` | the router's empty work dir |
| `prompts/` | in the packaged app, the copies of the worker's and the router's prompt files that the CLI reads; written again at each process start |
| `claude-mcp.json`, `claude-home/` | on the plan backend, the tool-server file and the config directory of the `claude` processes |
| `log/routes.jsonl` | who answered each message and how it was chosen |
| `members.json` | which teams each member covers, with its revision; written by the first change in the Members tab |
| `node.json` | this app's node id and generation, which name its teams |
| `phone-requests.jsonl` | the request ids of messages sent from the phone, newest 500, with no text |
| `phone-rev.json` | the last revision the phone page was given, so it never goes backwards after a restart |
| `proposals.json` | open team assignment proposals, the newest 50: member, team, the change and the table revision it was made against |
| `holds.json` | the permission request numbers: the next number and each number's binding (machine, team, seat, process, request id, fingerprint), state, outcome and the conversation entry that showed it; no request text |

The API key is never shown in the console, returned over IPC, or written to these files: it reads as `[key]`.
