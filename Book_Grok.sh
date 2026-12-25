#!/data/data/com.termux/files/usr/bin/bash
# Raccourci Termux:Widget — Book Grok
# Place ce fichier dans ~/.shortcuts/ (à côté de app betting.sh et dd1 foot analyse)
# ou crée un lien symbolique depuis le dossier de l'app.

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
# Si le script est dans ~/.shortcuts, chercher l'app
if [ ! -f "$APP_DIR/server.py" ]; then
  # chemins courants
  for cand in     "/storage/emulated/0/Download/Book Grok"     "/storage/emulated/0/Download/DD1-Foot-Analyse-v2"     "/storage/emulated/0/Download/DD1 Foot Analyse"     "$HOME/Book-Grok"     "$HOME/DD1-Foot-Analyse-v2"
  do
    if [ -f "$cand/server.py" ]; then APP_DIR="$cand"; break; fi
  done
fi

if [ ! -f "$APP_DIR/server.py" ]; then
  echo "Book Grok introuvable. Copie le dossier dans Download/Book Grok"
  sleep 3
  exit 1
fi

cd "$APP_DIR" || exit 1
pkill -f "python3 server.py" 2>/dev/null
sleep 0.4
nohup python3 server.py > bookgrok-server.log 2>&1 &
echo $! > bookgrok.pid
sleep 1
am start -a android.intent.action.VIEW -d "http://127.0.0.1:8080/" >/dev/null 2>&1 || true
termux-toast "Book Grok lancé" 2>/dev/null || echo "Book Grok → http://127.0.0.1:8080/"
