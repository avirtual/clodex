# build/afterPack.js

## flipFuses

Rewrites bytes in the Electron Framework binary, which breaks its signature: it
must run before `codesign`. electron-builder's own `electronFuses` option runs
after this hook, so it cannot be used here.

`EnableNodeOptionsEnvironmentVariable` stays on: turning it off also makes the app
ignore `NODE_EXTRA_CA_CERTS`. A packaged Electron already ignores inspect flags in
`NODE_OPTIONS`.
