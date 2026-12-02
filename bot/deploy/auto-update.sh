#!/bin/bash
# Подтягивает main; перезапускает бота только после успешных npm ci и тестов.
# Версия, которая уже развёрнута, хранится в .deployed: упавшее обновление повторится в следующий раз.
set -euo pipefail
cd /opt/smeta
g() { runuser -u smeta -- git "$@"; }
g fetch -q origin main
new=$(g rev-parse origin/main)
[ "$(cat .deployed 2>/dev/null)" = "$new" ] && exit 0
g checkout -q -B main origin/main
# у пользователя smeta нет домашней папки, кэш npm кладём в /tmp
(cd bot && runuser -u smeta -- npm ci --omit=dev --cache /tmp/smeta-npm-cache && runuser -u smeta -- npm test >/dev/null)
systemctl restart smeta-bot
echo "$new" > .deployed
echo "updated to ${new:0:7}"
