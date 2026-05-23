#!/usr/bin/env bash
set -euo pipefail

LOG_FILE="${1:-/var/log/caddy/access.log}"

if [ ! -f "$LOG_FILE" ]; then
	echo "ERROR: Log file not found: $LOG_FILE"
	exit 1
fi

python3 -c "
import sys, json
from datetime import datetime, timezone

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    e = json.loads(line)
    r = e.get('request', {})
    ip = r.get('remote_ip', '-')
    user = e.get('user_id', '-')
    ts = e.get('ts', 0)
    method = r.get('method', '-')
    uri = r.get('uri', '-')
    proto = r.get('proto', '-')
    status = e.get('status', '-')
    size = e.get('size', '-')
    ref = r.get('headers', {}).get('Referer', ['-'])[0]
    ua = r.get('headers', {}).get('User-Agent', ['-'])[0]
    t = datetime.fromtimestamp(ts, tz=timezone.utc).strftime('%d/%b/%Y:%H:%M:%S +0000')
    print(f'{ip} - {user} [{t}] \"{method} {uri} {proto}\" {status} {size} \"{ref}\" \"{ua}\"')
" < "$LOG_FILE" | goaccess \
	--log-format=COMBINED \
	--date-format='%d/%b/%Y' \
	--time-format='%H:%M:%S' \
	-
