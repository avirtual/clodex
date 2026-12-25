# intent-segments.js

## scanIntentLines
The parse helpers are overridable through `opts` because session-manager's
tests inject their own `parseIntent`/`looksLikeIntent`; the defaults are the
real intent-scanner and intent-registry functions, which transcript-records uses.

## scanIntentLines
An `unclosed-fence` segment (`at`, `opener`, `text`, `hidden`) is appended once,
after the walk, only when the last line is fenced, the fence hid an
intent-shaped line, and no intent before the opener was left `bodyOpen`.
