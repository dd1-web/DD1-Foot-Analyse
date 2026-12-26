#!/data/data/com.termux/files/usr/bin/bash
# DD1 Foot Analyse — Lanceur
# Usage : sh lancer.sh   (depuis le dossier de l'app)

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1

echo "========================================"
echo "  DD1 Foot Analyse — Démarrage"
echo "========================================"
echo ""

# Vérifier Python3
if ! command -v python3 > /dev/null 2>&1; then
    echo "Python3 n'est pas installé. Installez-le avec :"
    echo "  pkg install python"
    exit 1
fi

# Tuer une ancienne instance
pkill -f "python3 server.py" 2>/dev/null
sleep 0.3

# Lancer le serveur en arrière-plan
nohup python3 server.py > server.log 2>&1 &
SERVER_PID=$!
echo $SERVER_PID > server.pid

sleep 1

# Vérifier que le serveur répond
if curl -s http://127.0.0.1:8080/ > /dev/null 2>&1; then
    echo "Serveur démarré (PID $SERVER_PID)"
    echo ""
    echo "Ouvrez dans votre navigateur :"
    echo "  http://127.0.0.1:8080/"
    echo ""
    echo "Pour installer comme app : menu ⋮ → 'Installer l'application'"
    echo ""
    # Ouvrir automatiquement Chrome en navigation privée (fenêtre séparée,
    # ne touche ni à tes onglets normaux ni à tes données Chrome normales)
    am start -a android.intent.action.VIEW -d "http://127.0.0.1:8080/" \
        -n com.android.chrome/.Main --incognito >/dev/null 2>&1 || \
    termux-open-url "http://127.0.0.1:8080/" 2>/dev/null || \
    echo "  (Ouvrez l'URL manuellement)"
else
    echo "Erreur : le serveur ne répond pas. Consultez server.log"
    exit 1
fi

echo ""
echo "Pour arrêter : pkill -f 'python3 server.py'"
echo ""
