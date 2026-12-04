# peer-tunnel.js

## BACKOFF_MAX_MS

15000 matches peer-client.js's `HELLO_INTERVAL_MS`: a forward that came back later than the next hello would leave a peer offline for longer than the network was down.
