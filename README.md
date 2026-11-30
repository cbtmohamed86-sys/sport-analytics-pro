# SPORT ANALYTICS PRO

Application web (Android + ordinateur). Le serveur `server.js` récupère les vrais matchs via **API-Football**
et garde la clé secrète : elle n'est jamais envoyée au navigateur.

## 1. Obtenir la clé API
Créez un compte gratuit sur https://dashboard.api-football.com (offre gratuite : environ 100 requêtes/jour).
Copiez votre clé API.

## 2. Lancer chez vous (ordinateur avec Node.js 18+)
1. Copiez `.env.example` en `.env` et remplacez `votre_cle_ici` par votre clé.
2. Dans le dossier : `npm start`
3. Ouvrez http://localhost:3000 (sur téléphone : l'adresse IP de l'ordinateur, même Wi-Fi, port 3000).

## 3. Mettre en ligne (accessible partout, depuis un téléphone)
Sur un hébergeur Node (ex. Render, Railway) : envoyez ce dossier sur GitHub, créez un « Web Service »,
commande de démarrage `npm start`, puis ajoutez la variable d'environnement `API_FOOTBALL_KEY` dans les réglages
de l'hébergeur (jamais dans le code). Ne publiez jamais le fichier `.env`.

## Quota
Chaque analyse utilise environ 14 requêtes (résultats mis en cache 1 h à 24 h). Avec l'offre gratuite,
comptez 5 à 7 analyses par jour ; une offre payante enlève cette limite.

## Structure
- `server.js` : API sécurisée, cache, moteur d'analyse et de pronostics
- `public/index.html` : interface (accueil, championnats du jour, analyse, coupons, historique, VIP)
