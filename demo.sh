#!/usr/bin/env bash
# One command for the pitch: ./demo.sh
# Starts the server, the WhatsApp bot and the public tunnel, restarts any of them if it crashes,
# keeps the Mac awake, and prints the links you need. Stop everything with Ctrl+C.
cd "$(dirname "$0")"
export PORT=3210                         # not 3000: Docker/Colima can grab that one
export API_URL="http://127.0.0.1:$PORT"  # where the WhatsApp bot finds the server
mkdir -p logs
: > logs/public-url.txt

# Keep the Mac awake (display, idle and system sleep) for as long as this script runs.
caffeinate -dims -w $$ &

pids=()
cleanup() {
  echo; echo "Stopping everything…"
  for p in "${pids[@]}"; do kill -STOP "$p" 2>/dev/null; pkill -P "$p" 2>/dev/null; kill -9 "$p" 2>/dev/null; done
  pkill -f "src/wa-qr.js" 2>/dev/null
  pkill -f "cloudflared tunnel --url http://127.0.0.1:$PORT" 2>/dev/null
  exit 0
}
trap cleanup INT TERM

# keep NAME LOGFILE COMMAND… : run COMMAND, and start it again 3 s after it stops.
keep() {
  local name=$1 log=$2; shift 2
  ( while true; do
      echo "[$(date +%H:%M:%S)] starting $name" >> "$log"
      "$@" >> "$log" 2>&1
      echo "[$(date +%H:%M:%S)] $name stopped (exit $?), restarting in 3 s" >> "$log"
      sleep 3
    done ) &
  pids+=($!)
}

keep server   logs/server.log   node --env-file-if-exists=.env src/server.js
sleep 2
keep whatsapp logs/whatsapp.log node --env-file-if-exists=.env src/wa-qr.js
# http2 instead of QUIC: QUIC kept timing out ("no recent network activity") on home Wi-Fi.
keep tunnel   logs/tunnel.log   npx --yes cloudflared tunnel --url "http://127.0.0.1:$PORT" --protocol http2

KEY=$(grep '^MISSED_CALL_KEY=' .env | cut -d= -f2)
OPKEY=$(grep '^OPERATOR_KEY=' .env | cut -d= -f2)
last_url=""
fails=0
echo "Starting… (logs are in the logs folder)"

# Watchdog: print the links whenever the tunnel URL changes, and a status line every 30 s.
while true; do
  url=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' logs/tunnel.log 2>/dev/null | tail -1)
  if [ -n "$url" ] && [ "$url" != "$last_url" ]; then
    last_url=$url
    echo "$url" > logs/public-url.txt
    echo "$url/api/hooks/missed-call?key=$KEY&phone=[call_number]" > logs/macrodroid-link.txt
    fails=0
    cat <<EOF

==================================================================
 LIVE ✅
 Website (share this):  $url
 Operator screen:       $url/operator.html   (passcode: $OPKEY)
 WhatsApp QR (if asked to log in again): http://localhost:3001

 MacroDroid URLs (update them if this link changed):
  Call Missed:   $url/api/hooks/missed-call?key=$KEY&phone=[call_number]
  Call Incoming: $url/api/hooks/missed-call?key=$KEY&event=ring&phone=[call_number]
  Call Active:   $url/api/hooks/missed-call?key=$KEY&event=answered&phone=[call_number]
==================================================================

EOF
  fi
  # A quick tunnel can die for good ("Tunnel not found") while cloudflared keeps running.
  # If the public link fails for about 2 minutes, restart the tunnel: it gets a new link (printed above).
  if [ -n "$last_url" ]; then
    if curl -s -o /dev/null -m 10 -f "$last_url/"; then fails=0; else fails=$((fails + 1)); fi
    if [ "$fails" -ge 4 ]; then
      echo; echo "[$(date +%H:%M:%S)] Public link is down, restarting the tunnel…" | tee -a logs/tunnel.log
      pkill -f "cloudflared tunnel --url http://127.0.0.1:$PORT"
      fails=0
    fi
  fi
  s=$(curl -s -m 5 "http://127.0.0.1:$PORT/api/public/whatsapp" || true)
  case "$s" in
    *'"live":true'*) state="server ✅  whatsapp ✅" ;;
    *'"live":false'*) state="server ✅  whatsapp ⏳ (connecting, or scan QR at http://localhost:3001)" ;;
    *) state="server ⏳ (restarting)" ;;
  esac
  printf "\r[%s] %s  tunnel %s   " "$(date +%H:%M:%S)" "$state" "$([ -n "$last_url" ] && echo ✅ || echo ⏳)"
  sleep 30 & wait $!
done
