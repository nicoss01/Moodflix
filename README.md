# MoodFlix

MoodFlix est un media center personnel conçu pour Raspberry Pi et l’usage sur téléviseur. Son interface plein écran reprend les maquettes fournies : bleu nuit, accent rouge, navigation à grandes cibles et focus très visible.

## Fonctions disponibles

- profils, classification d’âge et notes individuelles ;
- changement rapide du profil actif depuis le menu, avec transition de chargement ;
- recommandations personnelles selon les notes et les genres favoris choisis par QR code ;
- découverte de nouveaux titres via TMDB, avec fiche détaillée et recherche torrent préremplie ;
- tendances TMDB sur l’accueil et dans les sections Films/Séries lorsque la bibliothèque est vide ;
- contenus recommandés et similaires affichés au bas de chaque fiche média ;
- proposition « On regarde quoi ce soir ? » selon les participants, la durée et le type ;
- détection des disques USB, sélection du disque à analyser et import progressif des films et épisodes ;
- cache persistant des métadonnées et affiches afin de limiter les appels aux services tiers ;
- reprise de lecture, lecteur plein écran et contrôles télécommande ;
- recherche via une API Torznab compatible Prowlarr ou Jackett ;
- téléchargement et suivi via qBittorrent (progression, seeds, estimation, partage) ;
- page de réglages locale et QR code pour l’ouvrir depuis un téléphone ;
- vérification des nouveaux commits GitHub et mise à jour confirmée depuis les paramètres ;
- lancement automatique en mode kiosque et pont HDMI-CEC sur Raspberry Pi.

MoodFlix ne fournit aucun contenu ni indexeur. Configurez uniquement des sources et utilisez uniquement des fichiers que vous êtes autorisé à télécharger et à consulter.

## Essai sur PC

Prérequis : Node.js 20 ou plus récent et FFmpeg/ffprobe.

```bash
npm install
npm run dev
```

Ouvrez `http://localhost:5173`. La base SQLite est créée dans `data/`. Les cartes de démonstration permettent de tester tout le parcours sans fichier média.

## Installation Raspberry Pi sans bureau

Raspberry Pi 4 (4 Go minimum) ou Pi 5 recommandé, avec **Raspberry Pi OS Lite 64 bits**. Aucun Ubuntu Desktop, Raspberry Pi Desktop, GNOME, KDE ou XFCE n'est nécessaire. L'installation ajoute seulement Cage, un compositeur Wayland kiosque, et Chromium pour afficher MoodFlix en plein écran.

```bash
curl -fsSL https://raw.githubusercontent.com/nicoss01/Moodflix/main/install.sh | bash
sudo reboot
```

La commande doit être lancée avec l'utilisateur normal créé par Raspberry Pi Imager, sans `sudo`. Le script demande lui-même les droits administrateur lorsque nécessaire, installe le dépôt dans `/opt/moodflix`, puis configure tous les services. Relancer la même commande met MoodFlix à jour par avance rapide Git avant de rejouer l'installation.

Pour forcer une installation propre et recréer tous les réglages, profils, historiques et caches tout en conservant les fichiers vidéo et les téléchargements :

```bash
curl -fsSL https://raw.githubusercontent.com/nicoss01/Moodflix/main/install.sh | bash -s -- --reset
```

Cette option remet aussi à zéro le mot de passe Web de qBittorrent afin que l’installateur puisse le récupérer, le rendre permanent et l’enregistrer automatiquement dans MoodFlix.

L'assistant affiche le logo MoodFlix en ASCII coloré, une barre de progression animée et le détail des étapes GitHub, système, compilation et services. Les sorties techniques sont écrites dans un journal temporaire ; en cas d'échec, son chemin et ses dernières lignes sont affichés automatiquement pour faciliter le diagnostic.

Pour inspecter le script avant de l'exécuter :

```bash
curl -fsSL https://raw.githubusercontent.com/nicoss01/Moodflix/main/install.sh -o install-moodflix.sh
less install-moodflix.sh
bash install-moodflix.sh
```

Au redémarrage, trois services système démarrent automatiquement : l'API MoodFlix, qBittorrent en arrière-plan, puis Cage qui remplace la console `tty1` par Chromium en plein écran. Le pont `cec-client` tourne dans l'API et transmet directement les touches HDMI-CEC au navigateur, sans dépendre d'une session graphique de bureau.

Le script prend également en charge Debian 13 sans bureau. Wayland détecte automatiquement le contrôleur HDMI des Raspberry Pi 4 et 5, sans dépendre de l'ordre des cartes DRM utilisé par Xorg. Si un écran texte ou noir reste visible après une ancienne installation, relancez simplement la commande `curl` d'installation puis redémarrez.

## Configuration

Depuis l’écran Paramètres, scannez le QR code puis renseignez :

- `MEDIA_DIRS` : dossiers séparés par des virgules, par exemple `/srv/media,/media,/mnt` ;
- l’adresse et les identifiants de l’interface Web qBittorrent ;
- l’URL API Newznab/Torznab complète et la clé de votre indexeur (l’URL doit renvoyer du XML, pas la page d’accueil du site) ;
- une clé OMDb pour récupérer automatiquement le titre, le résumé, les genres, la classification et l’affiche lors de l’analyse de la bibliothèque ;
- éventuellement une clé TMDB pour proposer des films et séries absents de la bibliothèque dans la page Recommandations.

Les boutons **Tester** des réglages contrôlent les connexions qBittorrent, Torznab et OMDb avant l’enregistrement. Lors de l’installation, le mot de passe Web temporaire de qBittorrent est récupéré automatiquement, rendu permanent puis stocké dans les réglages MoodFlix. Sur l’écran Torrent, la recherche peut être saisie avec le clavier virtuel ou depuis un téléphone en scannant le QR code ; la requête est alors transmise immédiatement à la télévision. Depuis cette même page mobile, **Importer un fichier .torrent** envoie un fichier local de 16 Mio maximum à qBittorrent, dans la catégorie MoodFlix. Les téléchargements utilisent en priorité le dossier `Moodflix` d’un disque USB accessible. Si l’espace disponible est insuffisant, MoodFlix utilise le stockage du Raspberry Pi.

Dans **Paramètres → Stockage**, **Optimisation du stockage** déplace après confirmation les médias du Pi qui tiennent sur le disque externe. Les fiches et les positions de lecture suivent les fichiers.

Sur Raspberry Pi OS Lite, UDisks et udiskie assurent l'automontage léger des périphériques USB sous `/media`. MoodFlix vérifie les montages USB toutes les 30 secondes. Au repos, il analyse les disques nouvellement montés et effectue un parcours complet au démarrage puis toutes les six heures. Les téléchargements terminés sont importés séparément. Pour le kiosque Wayland, l’installation retire la fausse capacité « pointeur » des contrôleurs HDMI-CEC `vc4-hdmi` tout en conservant leurs touches ; si `ydotool` est disponible, il déplace aussi le curseur fantôme hors écran au démarrage. Le thème transparent `MoodFlixInvisible` est également déclaré comme thème système par défaut via `/usr/share/icons/default/index.theme`. Le mode X11 de secours lance `unclutter --timeout 0.1 --start-hidden`.

Le bouton **Forcer la réindexation** des paramètres réanalyse les dossiers médias, le dossier de téléchargement et les chemins de torrents déjà connus. L’analyse d’un disque USB inclut elle aussi automatiquement le dossier de téléchargement.

## Commandes utiles

```bash
npm run check       # TypeScript et tests
npm run build       # version de production
sudo systemctl status moodflix moodflix-kiosk moodflix-qbittorrent
sudo journalctl -u moodflix -u moodflix-kiosk -u moodflix-qbittorrent -f
```

## Mises à jour

Dans **Paramètres → Mises à jour**, utilisez **Vérifier**. MoodFlix récupère les références de `origin/main`, compare le commit installé au dernier commit GitHub et affiche la liste des changements. Aucune installation ne démarre sans une seconde confirmation explicite.

La mise à jour automatique exige un historique en avance rapide et un dépôt local sans modification des fichiers suivis. MoodFlix prépare le commit dans `.moodflix-releases/`, y installe les dépendances et compile l’interface. Il vérifie ensuite le démarrage de l’API et de l’interface sur un port local avec une copie de la base. Le service continue de fonctionner pendant cette préparation.

Au redémarrage, le lanceur sauvegarde la base SQLite et vérifie la nouvelle version avec les données du foyer. En cas d’échec au démarrage, il restaure la base et relance la version précédente. Prévoyez de la place sur le disque système pour la compilation, les versions conservées et la sauvegarde. **Paramètres → Stockage** affiche l’espace disponible sur le système et les volumes USB montés.

## Architecture

- `src/` — interface React responsive et navigation spatiale clavier/CEC ;
- `server/` — API Express, SQLite, scan média, streaming, Torznab et qBittorrent ;
- `scripts/` — installation Lite et lancement du kiosque minimal ;
- `systemd/` — services de l'API et de l'affichage TV sans bureau.

Pour les MKV, MoodFlix utilise FFmpeg pour diffuser un MP4 compatible avec Chromium. Il conserve la vidéo H.264 8 bits 4:2:0 jusqu’au Full HD et convertit les autres pistes vidéo en H.264, jusqu’à 720p. Le transcodage s’effectue pendant la lecture et sa fluidité dépend du Raspberry Pi et du fichier source.
