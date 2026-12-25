#!/data/data/com.termux/files/usr/bin/bash
# Book Grok — lanceur Termux
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1
# Tuer un ancien serveur sur 8080 si besoin
pkill -f "python3 server.py" 2>/dev/null
sleep 0.3
nohup python3 server.py > bookgrok-server.log 2>&1 &
echo $! > bookgrok.pid
sleep 0.8
# Ouvrir dans le navigateur Android
am start -a android.intent.action.VIEW -d "http://127.0.0.1:8080/" >/dev/null 2>&1 || true
echo "Book Grok démarré → http://127.0.0.1:8080/"
