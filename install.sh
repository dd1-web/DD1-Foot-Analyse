#!/data/data/com.termux/files/usr/bin/bash
# DD1 Foot Analyse — Script d'installation unique
# Copiez cette commande dans Termux et elle fera tout automatiquement :
#   curl -sL https://raw.githubusercontent.com/dd1-web/DD1-Foot-Analyse/main/install.sh | bash

set -e

APP_NAME="DD1-Foot-Analyse"
REPO_URL="https://github.com/dd1-web/DD1-Foot-Analyse"
INSTALL_DIR="$HOME/$APP_NAME"

echo "========================================"
echo "  DD1 Foot Analyse — Installation"
echo "========================================"
echo ""

# 1. Vérifier/installer Python3
if ! command -v python3 > /dev/null 2>&1; then
    echo "[1/5] Installation de Python3..."
    pkg install -y python
else
    echo "[1/5] Python3 déjà installé ✓"
fi

# 2. Télécharger l'application
echo "[2/5] Téléchargement de l'application..."
# Les données utilisateur (paris, prédictions, clé API, relevés) vivent dans un
# dossier persistant HORS de l'app et ne sont JAMAIS supprimées par la mise à
# jour — sauf suppression explicite de l'utilisateur dans l'app.
DATA_DIR="$HOME/.dd1-data"
mkdir -p "$DATA_DIR"
if [ -d "$INSTALL_DIR" ]; then
    echo "  Dossier existant trouvé, mise à jour..."
    # Migrer les données présentes dans l'app mais absentes du dossier persistant
    for f in historique_bets.json predictions.json odds_snapshots.jsonl odds_api_config.json odds_api_cache.json bets.json; do
        if [ -f "$INSTALL_DIR/$f" ] && [ ! -f "$DATA_DIR/$f" ]; then
            echo "  Migration de $f vers le dossier de données persistant..."
            cp "$INSTALL_DIR/$f" "$DATA_DIR/$f"
        fi
    done
    rm -rf "$INSTALL_DIR"
fi
mkdir -p "$INSTALL_DIR"
cd "$INSTALL_DIR"

# Télécharger via GitHub API (tarball)
curl -sL "$REPO_URL/archive/refs/heads/main.tar.gz" -o app.tar.gz
tar -xzf app.tar.gz --strip-components=1
rm app.tar.gz

# 3. Permissions scripts
chmod +x lancer.sh 2>/dev/null || true

# 4. Créer le lanceur widget Termux:Widget
echo "[3/5] Configuration du lanceur..."
mkdir -p "$HOME/.shortcuts"
cat > "$HOME/.shortcuts/DD1 Foot Analyse" << 'LAUNCHER'
#!/data/data/com.termux/files/usr/bin/bash
cd "$HOME/DD1-Foot-Analyse" || exit 1
pkill -f "python3 server.py" 2>/dev/null
sleep 0.3
nohup python3 server.py > server.log 2>&1 &
echo $! > server.pid
sleep 1
# Ouvre Chrome en navigation privée (fenêtre séparée — ne touche ni aux onglets
# normaux ni aux données Chrome normales ; les paris restent sur le serveur)
am start -a android.intent.action.VIEW -d "http://127.0.0.1:8080/" \
    -n com.android.chrome/.Main --incognito >/dev/null 2>&1 || \
termux-open-url "http://127.0.0.1:8080/" 2>/dev/null
termux-toast "DD1 Foot Analyse lancé (navigation privée)" 2>/dev/null
LAUNCHER
chmod +x "$HOME/.shortcuts/DD1 Foot Analyse"

# 5. Créer un alias court
mkdir -p "$HOME/bin"
cat > "$HOME/bin/dd1" << 'ALIAS'
#!/data/data/com.termux/files/usr/bin/bash
cd "$HOME/DD1-Foot-Analyse" && exec ./lancer.sh
ALIAS
chmod +x "$HOME/bin/dd1"

echo ""
echo "========================================"
echo "  Installation terminée !"
echo "========================================"
echo ""
echo "Pour lancer l'application :"
echo "  1. Ouvrez Termux:Widget"
echo "  2. Touchez le raccourci 'DD1 Foot Analyse'"
echo "     (ou tapez 'dd1' dans Termux)"
echo ""
echo "Puis ouvrez : http://127.0.0.1:8080/"
echo ""
echo "Pour mettre à jour : relancez cette commande d'installation."
echo "Vos paris et données sont conservés dans : $DATA_DIR"
echo "(ils ne sont PAS supprimés lors d'une mise à jour)"
echo ""
