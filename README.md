<p align="center">
  <img src="icon.png" alt="Media Carousel" width="480">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fpeterdu1109%2FMediaCarousel%2Fmain%2Fmanifest.json&query=%24%5B0%5D.versions%5B0%5D.version&label=version&color=blue&cacheSeconds=3600" alt="Version">
  <img src="https://img.shields.io/badge/.NET-10.0-purple" alt=".NET">
  <img src="https://img.shields.io/badge/Jellyfin-12.x-blueviolet" alt="Jellyfin">
  <img src="https://img.shields.io/badge/license-MIT-green" alt="License">
  <img src="https://img.shields.io/github/stars/peterdu1109/MediaCarousel?style=flat&color=yellow&cacheSeconds=3600" alt="GitHub stars">
  <img src="https://img.shields.io/github/downloads/peterdu1109/MediaCarousel/total?color=brightgreen&cacheSeconds=3600" alt="Downloads">
  <img src="https://img.shields.io/github/release-date/peterdu1109/MediaCarousel?color=orange&cacheSeconds=3600" alt="Last release">
</p>

<p align="center">
  <b>Netflix-style rows on your Jellyfin home page, computed automatically.</b><br>
  <i>Des rangées façon Netflix sur ta page d'accueil Jellyfin, calculées toutes seules.</i>
</p>

---

<p align="center">
  <b>🌐 Language / Langue</b><br>
  <a href="#english">English</a> | <a href="#français">Français</a>
</p>

---

<a name="english"></a>
# English

Media Carousel adds ranked rows under your libraries, like on streaming platforms: a Top 10 of what your users really watch, a worldwide Top 10, and rows built from your library. The rankings are computed by the server, in the background.

> 📖 **Version history:** see [GitHub Releases](https://github.com/peterdu1109/MediaCarousel/releases) for what's new in each version.

## 📑 Table of Contents

- [✨ Key Features](#-key-features)
- [📦 Installation](#-installation)
- [⚙️ Configuration](#️-configuration)
- [⚠️ Known Limits](#️-known-limits)
- [❓ Troubleshooting](#-troubleshooting)
- [🔔 My Other Jellyfin Projects](#-my-other-jellyfin-projects)
- [👥 Authors & Credits](#-authors--credits)

## ✨ Key Features

*   **Server Top 10**: what your users really watch. With the **Playback Reporting** plugin, a person counts after 5 minutes of viewing. Episodes count for their series.
*   **Worldwide Top 10**: the trends from **TMDB** or **Trakt**, matched to your library. One row for movies and one for series if you like.
*   **Seerr requests**: a **Request** button on the titles you don't have yet (Jellyseerr, Overseerr). The request goes out under each user's own Seerr account, as in Jellyfin Enhanced.
*   **Rows from your library**: all-time most watched, back this week, never watched, because you watched, by studio, by genre. Content from channel plugins stays out of them.
*   **Rows per account**: everyone can choose their rows, their order, the color, the size of the numbers and of the ranked rows. The admin can turn this off.
*   **Fits your theme**: real Jellyfin cards, same size, spacing and fonts as the native rows, ElegantFin included. Nothing native is hidden unless you choose to.
*   **Remote control**: on TV, one stop per card, a visible selection, Back closes the windows.
*   **Permissions respected**: everyone only sees the libraries and ratings they are allowed.
*   **Settings that show what matters**: the settings page opens on the key figures (who watched, Worldwide Top titles you already have, titles to request, accounts with their own choices), in English or French.

## 📦 Installation

> [!IMPORTANT]
> **Requirements:**
> * Jellyfin **12.x**
> * Optional: the **File Transformation** plugin (needed if Jellyfin cannot edit its web page) and **Playback Reporting** (the server Top is then ranked from real playback)
>
> On Jellyfin 10.11 (10.11.11 or later), Media Carousel stays at version 3.15.1 and is no longer updated.
>
> 📺 **On TV:** the rows show in TV apps that load the server's web interface. The official Samsung (Tizen) app doesn't: to get them (Tizen 4.0 or later), install Jellyfin with the desktop version of Apps2Samsung (3.0 or later), set your server and an administrator account in its Jellyfin settings, and turn on **Download Jellyfin plugins**. Reinstall the TV app after each Media Carousel update. LG (webOS): not tested.

### Steps
1.  Open **Dashboard → Plugins → Manage Repositories**.
2.  Add this repository:
    ```
    https://raw.githubusercontent.com/peterdu1109/MediaCarousel/main/manifest.json
    ```
3.  Back on the **Plugins** page, choose the **Available** filter and install **Media Carousel**.
4.  Restart Jellyfin.
5.  In **Dashboard → Plugins → Media Carousel**, check the rows you want and click **Save**.
6.  Open your home page. If the rows don't show, press `Ctrl+Shift+R` once.

Nothing else to install: the plugin adds its script to the web interface by itself, through the **File Transformation** plugin if you have it (it then survives Jellyfin updates), otherwise by editing `index.html`.

**Manual install:** download the ZIP from [Releases](https://github.com/peterdu1109/MediaCarousel/releases), unzip it into `plugins/MediaCarousel/`, restart Jellyfin.

## ⚙️ Configuration

Go to **Dashboard → Plugins → Media Carousel**. The page is in French or English, following the display language set in Jellyfin (otherwise the browser's). It opens on the key figures; click one to reach its setting.

| Setting | Default | Description |
|---------|---------|-------------|
| **Home rows** | All but Worldwide Top and Most watched of all time | One checkbox per row, and arrows to set their order. |
| **Period (days)** | `30` | Server Top period. `7` for the week, `0` for all time. |
| **Row title**, **Number of titles** and other counts | `10` per ranking, `20` elsewhere, `6` genres | Row by row: its title (except genre rows) and how many titles, series, movies, studios or genres it shows. |
| **Episodes added in the last (days)** | `7` | **Back this week**: how recent a new episode must be for its series to show. The card gives the season and episode that arrived. |
| **Minimum rating (out of 10)** | `7` | **Never watched**: movies rated lower are left out. |
| **Worldwide Top** | `off` | Source (TMDB or Trakt), list and **API key**. The key stays on the server. |
| **Media types** (Worldwide Top) | `Movies` | **Movies**, **Series** or **Movies and series**. For a series row next to the movie row, choose **Movies and series** and tick the box below. |
| **One row for movies, one for series** | `off` | Offered with **Movies and series**. Each row has its own title. |
| **Keep only titles already in the library** | `on` | Untick it to show missing titles, and their Seerr button. |
| **Offer requests to Seerr** | `off` | With the **Seerr address** (as seen from the Jellyfin server) and the **Seerr API key**. |
| **Public Seerr address (optional)** | empty | The address your users open in their browser. It adds a Seerr link to the details window of a missing title (not on TV). |
| **Offer the server, quality profile and folder** | `off` | Lets users pick them for each Seerr request. |
| **Test the connection** | | Button that checks the Seerr address and key from the Jellyfin server. Then click **Save**. |
| **Accent color** | `#775BF4` | Color of the numbers on hover and of the selection. |
| **Number size (%)** | `100` | From 40 to 100. Below 100, the row gets narrower. The posters don't change. |
| **Ranked row size (%)** | `100` | From 70 to 120: posters and numbers of the ranked rows grow or shrink together. At 100, the posters match the other rows. |
| **Let each account set up its home page** | `on` | The first plugin row carries the **Customize** button: it shows when the mouse hovers that row, and is always there on touch screens. On TV, a **Customize my rows** tile sits at the end of that row. Both open **My rows**, which can also **Hide Jellyfin sections**. **Reset every account to the server settings** erases the choices of every account. |
| **Also create a collection per ranking** | `off` | Server Top and Worldwide Top only. For apps without the rows, such as Kodi. The rank order is kept. |
| **Excluded accounts** | none | Their plays don't count. |
| **Excluded libraries** | none | Left out of every row. |
| **Plays counted per account** | `3` | For **Most watched of all time**, and for the Server Top with **Period (days)** at `0`: the most plays of one title counted for an account. `0`: no limit. |
| **Order them with the plugin rows** (Jellyfin sections) | `off` | **Continue Watching**, **Next Up**… join the row list. This order then replaces the arrangement each account made in Jellyfin. |
| **Hide them** (Jellyfin sections) | `off` | Only your libraries and the plugin rows remain. |

Collections, exclusions, play counting and Jellyfin sections are under **Advanced settings**.

The Worldwide Top uses Jellyfin's **Preferred Metadata Language**. By default, the rankings are computed at startup and every 6 hours: change this in **Dashboard → Scheduled Tasks → Refresh MediaCarousel rankings**.

API keys are free: **TMDB** on [themoviedb.org → Settings → API](https://www.themoviedb.org/settings/api), **Trakt** on [trakt.tv → Applications](https://trakt.tv/oauth/applications) (the Client ID).

## ⚠️ Known Limits

*   **Samsung TVs:** the official app carries its own copy of the web interface and doesn't load the server's. Apps2Samsung can add the rows: see [Installation](#-installation). LG (webOS): not tested.
*   **Never watched** only covers movies: Jellyfin only marks a series as watched once all its episodes are. It shows other movies each day, when enough of them qualify.
*   **Because you watched** depends on the last movie or episode each account finished.
*   **Other plugins:** Media Carousel adds its own script tag without touching the others, and **Hide them** (Jellyfin sections) only hides sections built by Jellyfin, never the rows of other plugins.

## ❓ Troubleshooting

| Issue | Solution |
|-------|----------|
| **No rows on the home page** | If the settings page says the rows are hidden, click **Show them**, then **Save**. Otherwise restart Jellyfin, then `Ctrl+Shift+R`: the browser keeps the old page. |
| **No rows, and the server log says “Accès refusé” (access denied) about `index.html`** | Install the **File Transformation** plugin, then restart Jellyfin. |
| **Every row fails on Jellyfin 12** | A 3.x version is installed. Update Media Carousel from **Dashboard → Plugins**, then restart Jellyfin: 4.x is the Jellyfin 12 line. |
| **The worldwide Top is empty** | Check the API key. With **Keep only titles already in the library**, only the titles you have show. |
| **No Request button** | It only shows on titles you don't have, and needs all of this: **Worldwide Top** on, **Offer requests to Seerr** ticked, **Seerr address** and **Seerr API key** filled in, **Keep only titles already in the library** unticked, and your Jellyfin users imported into Seerr. Then click **Save**. Still nothing: use **Test the connection** on the settings page (Seerr unreachable, key refused, or an address that redirects, for instance http instead of https); check that the account is imported into Seerr; and note that accounts under parental control (a maximum parental rating, blocked or allowed tags, or blocked unrated items; limiting libraries is not enough to trigger this) never see absent titles, so never get the button. |
| **The server Top counts titles marked as watched** | Install **Playback Reporting** to count real viewing. It has no effect with **Period (days)** at `0`, nor on **Most watched of all time**: both use Jellyfin's counters. |
| **No rows on a Samsung TV** | Expected with the official app. With Apps2Samsung, check the settings given in [Installation](#-installation), then reinstall the TV app. LG (webOS): not tested. |

## 🔔 My Other Jellyfin Projects

| Project | What it brings |
|---|---|
| [**ElegantFin Cinema Edition**](https://github.com/ElieMFR/ElegantFin) | A streaming-inspired theme for PC, phone and TV (Jellyfin 12) |
| [**NotifySync**](https://github.com/ElieMFR/NotifySync) | A notification bell with the latest movies, series and music added |
| [**OpEdSync**](https://github.com/ElieMFR/OpEdSync) | The opening of your favorite anime, as soon as you open its page |
| [**Méduse TV**](https://github.com/ElieMFR/MeduseTV) | Your Jellyfin on Android TV, with your theme and plugins, driven with the remote |

Media Carousel fits naturally into ElegantFin Cinema Edition. You can change the rows' colors and side margin from Jellyfin's custom CSS:

```css
.mc-row { --mc-accent: #e50914; --mc-rank-stroke: rgba(255, 255, 255, .6); --mc-side-padding: 2%; }
```

On the rows, this CSS takes precedence over the accent color set in the plugin (settings page and **My rows**).

## 👥 Authors & Credits

Media Carousel is maintained by **[ElieMFR](https://github.com/ElieMFR)** and **[Peterdu1109](https://github.com/peterdu1109)**.

Bug reports and ideas are welcome on [GitHub Issues](https://github.com/peterdu1109/MediaCarousel/issues). Please give your Jellyfin version, the client (browser, app, TV), the plugin version, your other plugins and theme, and the server log lines that mention `MediaCarousel`.

Released under the [MIT License](./LICENSE).

---

<a name="français"></a>
# Français

Media Carousel ajoute sous tes bibliothèques des rangées classées, comme sur les plateformes de streaming : un Top 10 de ce que tes utilisateurs regardent vraiment, un Top 10 mondial, et des rangées tirées de ta bibliothèque. Les classements sont calculés par le serveur, en tâche de fond.

> 📖 **Historique des versions :** voir les [versions sur GitHub](https://github.com/peterdu1109/MediaCarousel/releases) pour les nouveautés de chaque version.

## 📑 Sommaire

- [✨ Fonctionnalités](#-fonctionnalités)
- [📦 Installation](#-installation-1)
- [⚙️ Réglages](#️-réglages)
- [⚠️ Limites connues](#️-limites-connues)
- [❓ Dépannage](#-dépannage)
- [🔔 Mes autres projets Jellyfin](#-mes-autres-projets-jellyfin)
- [👥 Auteurs et remerciements](#-auteurs-et-remerciements)

## ✨ Fonctionnalités

*   **Top 10 du serveur** : ce que tes utilisateurs regardent vraiment. Avec le plugin **Playback Reporting**, une personne compte après 5 minutes de visionnage. Les épisodes comptent pour leur série.
*   **Top 10 mondial** : les tendances de **TMDB** ou de **Trakt**, rapprochées de ta bibliothèque. Une rangée pour les films et une pour les séries si tu veux.
*   **Demandes à Seerr** : un bouton **Demander** sur les titres que tu n'as pas encore (Jellyseerr, Overseerr). La demande part au nom du compte Seerr de chacun, comme dans Jellyfin Enhanced.
*   **Rangées tirées de ta bibliothèque** : les plus regardés de tous les temps, de retour cette semaine, jamais vu, parce que tu as regardé, par studio, par genre. Le contenu des plugins de chaînes en reste exclu.
*   **Rangées par compte** : chacun choisit ses rangées, leur ordre, la couleur, la taille des chiffres et celle des rangées classées. L'administrateur peut le désactiver.
*   **S'accorde à ton thème** : de vraies cartes Jellyfin, avec la taille, les marges et la police des rangées natives, ElegantFin compris. Rien de natif n'est masqué sans ton choix.
*   **À la télécommande** : sur la télé, un arrêt par carte, la sélection bien visible, Retour ferme les fenêtres.
*   **Droits respectés** : chacun ne voit que les bibliothèques et les classifications qui lui sont permises.
*   **Des réglages qui montrent l'essentiel** : la page de réglages s'ouvre sur les chiffres clés (qui a regardé, titres du Top mondial déjà présents, titres à demander, comptes qui ont fait leurs propres choix), en français ou en anglais.

## 📦 Installation

> [!IMPORTANT]
> **Prérequis :**
> * Jellyfin **12.x**
> * Facultatif : le plugin **File Transformation** (nécessaire si Jellyfin ne peut pas modifier sa page web) et **Playback Reporting** (le Top du serveur est alors classé d'après les vraies lectures)
>
> Sur Jellyfin 10.11 (10.11.11 au minimum), Media Carousel reste à la version 3.15.1 et n'est plus mis à jour.
>
> 📺 **Sur la télé :** les rangées apparaissent dans les applis qui chargent l'interface web du serveur. L'appli Samsung (Tizen) officielle ne le fait pas : pour les avoir (Tizen 4.0 ou plus), installe Jellyfin avec la version pour ordinateur d'Apps2Samsung (3.0 ou plus), indique ton serveur et un compte administrateur dans ses réglages Jellyfin, et active **Télécharger les plugins Jellyfin**. Réinstalle l'appli de la télé après chaque mise à jour de Media Carousel. LG (webOS) : non testé.

### Étapes
1.  Ouvre **Tableau de bord → Extensions → Gérer les dépôts**.
2.  Ajoute ce dépôt :
    ```
    https://raw.githubusercontent.com/peterdu1109/MediaCarousel/main/manifest.json
    ```
3.  De retour sur la page **Extensions**, choisis le filtre **Disponible** et installe **Media Carousel**.
4.  Redémarre Jellyfin.
5.  Dans **Tableau de bord → Extensions → Media Carousel**, coche les rangées voulues et clique sur **Enregistrer**.
6.  Ouvre ta page d'accueil. Si les rangées n'apparaissent pas, fais `Ctrl+Maj+R` une fois.

Rien d'autre à installer : le plugin ajoute lui-même son script à l'interface web, par le plugin **File Transformation** si tu l'as (il résiste alors aux mises à jour de Jellyfin), sinon en modifiant `index.html`.

**À la main :** télécharge le ZIP depuis les [versions](https://github.com/peterdu1109/MediaCarousel/releases), décompresse-le dans `plugins/MediaCarousel/`, redémarre Jellyfin.

## ⚙️ Réglages

Va dans **Tableau de bord → Extensions → Media Carousel**. La page est en français ou en anglais, selon la langue d'affichage réglée dans Jellyfin (à défaut, celle du navigateur). Elle s'ouvre sur les chiffres clés ; un clic sur l'un d'eux mène à son réglage.

| Réglage | Défaut | À quoi ça sert |
|---------|--------|----------------|
| **Rangées de l'accueil** | Toutes sauf Top mondial et Les plus regardés de tous les temps | Une case par rangée, et des flèches pour les ranger. |
| **Période (jours)** | `30` | Période du Top du serveur. `7` pour la semaine, `0` depuis toujours. |
| **Titre de la rangée**, **Nombre de titres** et autres quantités | `10` par classement, `20` ailleurs, `6` genres | Rangée par rangée : son titre (sauf les rangées de genres) et combien de titres, séries, films, studios ou genres elle montre. |
| **Épisodes ajoutés depuis (jours)** | `7` | **De retour cette semaine** : ancienneté maximale d'un nouvel épisode pour que sa série apparaisse. La carte indique la saison et l'épisode arrivés. |
| **Note minimale (sur 10)** | `7` | **Jamais vu** : les films moins bien notés sont écartés. |
| **Top mondial** | `désactivé` | Source (TMDB ou Trakt), liste et **Clé d'API**. La clé reste sur le serveur. |
| **Types de médias** (Top mondial) | `Films` | **Films**, **Séries** ou **Films et séries**. Pour une rangée de séries à côté de celle des films, choisis **Films et séries** et coche la case ci-dessous. |
| **Une rangée pour les films, une pour les séries** | `désactivé` | Proposé avec **Films et séries**. Chaque rangée a son titre. |
| **Ne garder que les titres présents dans la bibliothèque** | `activé` | À décocher pour voir les titres absents, et leur bouton Seerr. |
| **Proposer les demandes à Seerr** | `désactivé` | Avec l'**Adresse de Seerr** (vue depuis le serveur Jellyfin) et la **Clé d'API de Seerr**. |
| **Adresse publique de Seerr (facultatif)** | vide | L'adresse que tes utilisateurs ouvrent dans leur navigateur. Elle ajoute un lien vers Seerr sur la fiche d'un titre absent (pas sur télé). |
| **Proposer le serveur, le profil de qualité et le dossier** | `désactivé` | Permet de les choisir à chaque demande à Seerr. |
| **Tester la connexion** | | Bouton qui vérifie l'adresse et la clé de Seerr depuis le serveur Jellyfin. Clique ensuite sur **Enregistrer**. |
| **Couleur d'accentuation** | `#775BF4` | Couleur des chiffres au survol et de la sélection. |
| **Taille du chiffre (%)** | `100` | De 40 à 100. En dessous de 100, la rangée se resserre. Les affiches ne changent pas. |
| **Taille des rangées classées (%)** | `100` | De 70 à 120 : affiches et chiffres des rangées classées grandissent ou rétrécissent ensemble. À 100, les affiches ont la taille des autres rangées. |
| **Laisser chaque compte régler son accueil** | `activé` | La première rangée du plugin porte le bouton **Personnaliser** : il apparaît au survol de cette rangée à la souris, et reste toujours visible au tactile. Sur télé, une tuile **Personnaliser mes rangées** se trouve au bout de cette rangée. Les deux ouvrent **Mes rangées**, qui permet aussi de **Masquer les sections de Jellyfin**. **Remettre tous les comptes aux réglages du serveur** efface les choix de tous les comptes. |
| **Créer aussi une collection par classement** | `désactivé` | Top du serveur et Top mondial seulement. Pour les applis sans les rangées, comme Kodi. L'ordre du classement est gardé. |
| **Comptes exclus** | aucun | Leurs lectures ne comptent pas. |
| **Bibliothèques exclues** | aucune | Écartées de toutes les rangées. |
| **Lectures comptées par compte** | `3` | Pour **Les plus regardés de tous les temps**, et pour le Top du serveur avec **Période (jours)** à `0` : nombre maximal de lectures d'un même titre comptées pour un compte. `0` : sans limite. |
| **Les ranger avec les rangées du plugin** (Sections de Jellyfin) | `désactivé` | **Continuer de regarder**, **À suivre**… rejoignent la liste des rangées. Cet ordre remplace alors la disposition que chaque compte a choisie dans Jellyfin. |
| **Les masquer** (Sections de Jellyfin) | `désactivé` | Ne restent que tes bibliothèques et les rangées du plugin. |

Les collections, les exclusions, le comptage des lectures et les sections de Jellyfin sont sous **Réglages avancés**.

Le Top mondial prend la **Langue de métadonnées préférée** de Jellyfin. Par défaut, les classements sont recalculés au démarrage et toutes les 6 heures : pour changer ce rythme, va dans **Tableau de bord → Tâches planifiées → Recalcul des classements MediaCarousel**.

Les clés d'API sont gratuites : **TMDB** sur [themoviedb.org → Paramètres → API](https://www.themoviedb.org/settings/api), **Trakt** sur [trakt.tv → Applications](https://trakt.tv/oauth/applications) (le Client ID).

## ⚠️ Limites connues

*   **Télés Samsung :** l'appli officielle embarque sa propre copie de l'interface web et ne charge pas celle du serveur. Apps2Samsung peut ajouter les rangées : voir [Installation](#-installation-1). LG (webOS) : non testé.
*   **Jamais vu** ne concerne que les films : Jellyfin ne marque une série comme vue que lorsque tous ses épisodes le sont. La rangée propose d'autres films chaque jour, quand il y en a assez.
*   **Parce que tu as regardé** dépend du dernier film ou épisode terminé par chaque compte.
*   **Autres plugins :** Media Carousel ajoute son propre script sans toucher aux autres, et **Les masquer** (sections de Jellyfin) ne masque que les sections construites par Jellyfin, jamais les rangées d'autres plugins.

## ❓ Dépannage

| Problème | Solution |
|----------|----------|
| **Aucune rangée sur l'accueil** | Si la page de réglages indique que les rangées sont masquées, clique sur **Les afficher**, puis sur **Enregistrer**. Sinon, redémarre Jellyfin, puis `Ctrl+Maj+R` : le navigateur garde l'ancienne page. |
| **Aucune rangée, et « Accès refusé » sur `index.html` dans le journal du serveur** | Installe le plugin **File Transformation**, puis redémarre Jellyfin. |
| **Toutes les rangées échouent sur Jellyfin 12** | Une version 3.x est installée. Mets Media Carousel à jour depuis **Tableau de bord → Extensions**, puis redémarre Jellyfin : la 4.x est la ligne Jellyfin 12. |
| **Le Top mondial est vide** | Vérifie la clé d'API. Avec **Ne garder que les titres présents dans la bibliothèque**, seuls tes titres apparaissent. |
| **Pas de bouton Demander** | Il n'apparaît que sur les titres que tu n'as pas, et il faut réunir tout ceci : **Top mondial** activé, **Proposer les demandes à Seerr** coché, **Adresse de Seerr** et **Clé d'API de Seerr** remplies, **Ne garder que les titres présents dans la bibliothèque** décoché, et tes utilisateurs Jellyfin importés dans Seerr. Clique ensuite sur **Enregistrer**. Toujours rien : lance **Tester la connexion** dans la page de réglages (Seerr injoignable, clé refusée, ou adresse qui redirige, par exemple http au lieu de https) ; vérifie que le compte est importé dans Seerr ; et sache que les comptes sous contrôle parental (classification parentale maximale, étiquette bloquée ou autorisée, ou blocage des non classés ; limiter les bibliothèques ne suffit pas à déclencher ce blocage) ne voient jamais les titres absents, donc jamais le bouton. |
| **Le Top du serveur compte les titres marqués comme vus** | Installe **Playback Reporting** pour compter les vrais visionnages. Il est sans effet avec **Période (jours)** à `0`, et pour **Les plus regardés de tous les temps** : les deux s'appuient sur les compteurs de Jellyfin. |
| **Pas de rangées sur une télé Samsung** | Normal avec l'appli officielle. Avec Apps2Samsung, vérifie les réglages donnés dans [Installation](#-installation-1), puis réinstalle l'appli de la télé. LG (webOS) : non testé. |

## 🔔 Mes autres projets Jellyfin

| Projet | Ce qu'il apporte |
|---|---|
| [**ElegantFin Cinema Edition**](https://github.com/ElieMFR/ElegantFin) | Un thème inspiré du streaming, sur PC, téléphone et TV (Jellyfin 12) |
| [**NotifySync**](https://github.com/ElieMFR/NotifySync) | Une cloche de notifications avec les derniers films, séries et musiques ajoutés |
| [**OpEdSync**](https://github.com/ElieMFR/OpEdSync) | Le générique de tes animés préférés, dès que tu ouvres leur page |
| [**Méduse TV**](https://github.com/ElieMFR/MeduseTV) | Ton Jellyfin sur Android TV, avec ton thème et tes plugins, à la télécommande |

Media Carousel s'intègre naturellement à ElegantFin Cinema Edition. Tu peux changer les couleurs et la marge latérale des rangées dans le CSS personnalisé de Jellyfin :

```css
.mc-row { --mc-accent: #e50914; --mc-rank-stroke: rgba(255, 255, 255, .6); --mc-side-padding: 2%; }
```

Sur les rangées, ce CSS passe avant la couleur réglée dans le plugin (page de réglages et **Mes rangées**).

## 👥 Auteurs et remerciements

Media Carousel est maintenu par **[ElieMFR](https://github.com/ElieMFR)** et **[Peterdu1109](https://github.com/peterdu1109)**.

Bugs et idées sont les bienvenus dans les [issues GitHub](https://github.com/peterdu1109/MediaCarousel/issues). Indique ta version de Jellyfin, le client (navigateur, appli, télé), la version du plugin, tes autres plugins et ton thème, et les lignes du journal du serveur qui mentionnent `MediaCarousel`.

Publié sous [licence MIT](./LICENSE).

---

<details>
<summary><b>For developers / Pour les développeurs</b></summary>

All routes require Jellyfin authentication, except the script and the poster relay. / Toutes les routes exigent une authentification Jellyfin, sauf le script et le relais d'affiches.

**Main routes / Principales routes**

| Method | Route | Access |
|---|---|---|
| `GET` | `/MediaCarousel/Top/Local?limit=10` | Authenticated |
| `GET` | `/MediaCarousel/Top/Global?limit=10` | Authenticated |
| `GET` | `/MediaCarousel/Rows/Returning?limit=20` | Authenticated |
| `GET` | `/MediaCarousel/Rows/NeverPlayed?limit=20` | Authenticated |
| `GET` | `/MediaCarousel/Studios?limit=20` | Authenticated |
| `GET` | `/MediaCarousel/Genres?limit=6` | Authenticated |
| `GET` | `/MediaCarousel/Status` | Administrator |

Reads never trigger a computation: they return the last published ranking, filtered for the caller. Build: `dotnet build -c Release` on the `main` branch (.NET 10). Tests: [tests/README.md](tests/README.md).

</details>
