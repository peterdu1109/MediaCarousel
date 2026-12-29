/*
 * Media Carousel — rangées d'accueil façon Netflix pour Jellyfin.
 *
 * Jellyfin ne propose aucun point d'extension serveur pour la page d'accueil : ses sections
 * sont une énumération fermée rendue par le client web. Ce script est donc la seule façon
 * d'y ajouter une rangée. Il reste volontairement minimal : il ne remplace pas la page
 * d'accueil, ne masque rien, et se contente d'insérer ses rangées sous les bibliothèques.
 *
 * Les classements et catalogues viennent du backend du plugin, déjà calculés et mis en cache.
 * Seules les rangées par genre interrogent l'API native de Jellyfin, page par page : ce sont
 * des requêtes indexées et filtrées par utilisateur, exactement ce que fait la page d'accueil
 * native pour ses propres rangées.
 */
(function () {
    'use strict';

    var LOG_PREFIX = '[MediaCarousel]';
    var ROW_CLASS = 'mc-row';
    var STYLE_ID = 'mc-styles';
    var RETRY_DELAYS = [0, 400, 1200, 3000];
    // Doit rester synchronisé avec PluginConfiguration.HighlightColor.
    var DEFAULT_ACCENT = '#775BF4';

    // Hauteur du chiffre, en fraction de la hauteur d'affiche. Doit rester synchronisé avec
    // PluginConfiguration.RankNumberScale. À 1, c'est la proportion de Netflix, et le rendu
    // validé à l'écran — au prix d'une rangée qui occupe près du double d'une rangée
    // ordinaire. Le réglage permet de la resserrer.
    var DEFAULT_RANK_SCALE = 1;

    // Échelle en vigueur, relue à chaque rendu depuis les réglages du serveur.
    var rankScale = DEFAULT_RANK_SCALE;
    // Les sections que Jellyfin construit lui-même : `<div class="verticalSection section0">`.
    var NATIVE_SECTION = /(^|\s)section\d+(\s|$)/;

    // Les classements ne sont recalculés que toutes les quelques heures côté serveur.
    // Sans ce cache, chaque retour sur l'accueil relancerait les quatre requêtes, alors que
    // jellyfin-web reconstruit le conteneur à chaque affichage.
    var CACHE_TTL = 5 * 60 * 1000;

    // Au-delà de CACHE_TTL, une liste encore récente s'affiche telle quelle pendant qu'on la renouvelle ;
    // passé ce délai, on attend le serveur comme avant.
    var STALE_MAX = 30 * 60 * 1000;

    // Premier délai avant de réessayer un accueil resté sans rangée. Il double à chaque
    // rendu vide, jusqu'à CACHE_TTL ; une navigation le lève — voir render().
    var EMPTY_RETRY_DELAY = 2000;
    // Durée de mémoire d'une liste vide du plugin : assez pour une reconstruction de l'accueil,
    // assez court pour qu'un ajout récent apparaisse vite.
    var EMPTY_LIST_TTL = 45 * 1000;
    // OK maintenu à la télécommande : voir isRepeatedEnter et isOpeningEnter.
    var ENTER_REPEAT_MS = 400;
    var TV_OPEN_GRACE_MS = 600;

    var cache = {};
    var HOME_CONTAINER_CLASS = 'homeSectionsContainer';
    var options = null;
    // Les réglages se relisent eux aussi après CACHE_TTL : gardés toute la session, un
    // changement de l'administrateur, ou un choix fait sur un autre appareil, n'arrivait
    // jamais sur une appli TV restée ouverte.
    var optionsTime = 0;
    // Compte auquel appartiennent `cache` et `options` : voir scopeMemoryToUser().
    var memoryUser = null;
    // Demandes à Seerr : proposées ou non par le serveur, et dernier état connu de chaque
    // titre absent, par clé `type:identifiant TMDB` — voir refreshSeerrStates().
    var seerrEnabled = false;
    var seerrAdvanced = false;
    var seerrStates = {};
    // Demandes réussies, comptées : un état parti avant l'une d'elles ne la défait pas.
    var seerrRequestCount = 0;
    var seerrRequestedAt = {};
    var rendering = false;
    var scheduled = null;
    // Rendus d'affilée qui n'ont posé aucune rangée, et heure avant laquelle ne pas en
    // relancer un sans navigation : voir render().
    var emptyStreak = 0;
    var emptyUntil = 0;
    // Rangées dont la liste a échoué au dernier rendu : « Mes rangées » ne les dit pas vides.
    var failedRows = {};
    var sequence = 0;
    var supportsSmoothScroll = typeof document.documentElement.style.scrollBehavior === 'string';

    // ------------------------------------------------------------------
    // Utilitaires
    // ------------------------------------------------------------------

    function log(message, error) {
        console.error(LOG_PREFIX + ' ' + message, error === undefined ? '' : error);
    }

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function ready() {
        return typeof window.ApiClient !== 'undefined'
            && window.ApiClient
            && typeof window.ApiClient.getUrl === 'function'
            && !!window.ApiClient.getCurrentUserId();
    }

    function getJson(path, params) {
        return window.ApiClient.getJSON(window.ApiClient.getUrl(path, params || {}));
    }

    function serverId() {
        return window.ApiClient.serverId ? window.ApiClient.serverId() : '';
    }

    /**
     * Types que `appRouter` ouvre sur une fiche, même lorsqu'ils sont des dossiers.
     * L'ordre reproduit celui de `getRouteUrl` pour que la comparaison reste lisible.
     */
    var DETAIL_TYPES = [
        'Series', 'Season', 'Episode',
        'Playlist', 'TvChannel', 'Program', 'BoxSet',
        'MusicAlbum', 'MusicArtist', 'Person', 'Recording'
    ];

    /**
     * Reproduit les règles de `appRouter.getRouteUrl` de jellyfin-web pour les types que
     * nos rangées affichent.
     *
     * Ces règles ne se devinent pas depuis le DTO. Une série porte `IsFolder: true`, mais
     * elle s'ouvre sur sa **fiche** — router au dossier menait à la liste nue de ses
     * saisons, sans synopsis, sans distribution, sans bouton de lecture. Un studio et un
     * genre, eux, s'ouvrent sur une liste filtrée par `studioId` ou `genreId` : `parentId`
     * n'a aucun sens pour eux, ils ne sont le parent de rien, et la page arrivait vide.
     *
     * Toute nouvelle rangée qui afficherait un type absent de cette fonction doit d'abord
     * être confrontée à `getRouteUrl` : le repli sur `IsFolder` n'est correct que pour les
     * vrais conteneurs.
     */
    function routeUrl(item) {
        var id = encodeURIComponent(item.Id);
        var suffix = '&serverId=' + encodeURIComponent(item.ServerId || serverId() || '');

        if (item.Type === 'Genre') {
            return '#/list?genreId=' + id + suffix;
        }

        if (item.Type === 'MusicGenre') {
            return '#/list?musicGenreId=' + id + suffix;
        }

        if (item.Type === 'Studio') {
            return '#/list?studioId=' + id + suffix;
        }

        if (DETAIL_TYPES.indexOf(item.Type) !== -1) {
            return '#/details?id=' + id + suffix;
        }

        if (item.IsFolder) {
            return '#/list?parentId=' + id + suffix;
        }

        return '#/details?id=' + id + suffix;
    }

    /**
     * Résout l'adresse d'une affiche du Top mondial.
     *
     * Le plugin relaie les affiches externes par sa propre route, et la renvoie **relative**
     * pour que `ApiClient.getUrl` y applique le chemin de base du serveur : une adresse
     * absolue commençant par une barre tombe en 404 dès que Jellyfin est servi sous un
     * sous-chemin. Une adresse déjà absolue — un instantané enregistré par une version
     * antérieure, ou une source que le relais ne prend pas en charge — passe telle quelle.
     */
    function posterUrl(value) {
        if (!value) {
            return null;
        }

        return /^https?:\/\//i.test(value) ? value : window.ApiClient.getUrl(value);
    }

    function imageUrl(item, type, maxWidth) {
        var tags = item.ImageTags || {};

        if (!tags[type]) {
            return null;
        }

        return window.ApiClient.getImageUrl(item.Id, {
            type: type,
            maxWidth: maxWidth,
            tag: tags[type]
        });
    }

    // ------------------------------------------------------------------
    // Styles
    // ------------------------------------------------------------------

    /* Vrai quand le theme hote peint un fond clair. Renseigne par render(). */
    var onLightBackground = false;

    /**
     * Determine si le fond effectif de la page est clair.
     *
     * Les chiffres du rang sont des blancs translucides : invisibles sur un theme
     * clair. Aucun media query ne peut le dire — les themes Jellyfin ne suivent pas
     * prefers-color-scheme — donc la couleur est lue sur la page elle-meme, en
     * remontant jusqu'au premier fond opaque.
     */
    function isLightBackground() {
        try {
            var el = document.body;
            while (el) {
                var raw = window.getComputedStyle(el).backgroundColor || '';
                var match = raw.match(/rgba?\(([^)]+)\)/);
                if (match) {
                    var parts = match[1].split(',');
                    var alpha = parts.length > 3 ? parseFloat(parts[3]) : 1;
                    if (alpha > 0.1) {
                        var luminance = 0.2126 * parseFloat(parts[0])
                            + 0.7152 * parseFloat(parts[1])
                            + 0.0722 * parseFloat(parts[2]);
                        return luminance > 140;
                    }
                }
                el = el.parentElement;
            }
        } catch (error) {
            // Une couleur illisible n'est pas une raison de casser le rendu.
        }

        // Le theme par defaut de Jellyfin est sombre.
        return false;
    }

    function injectStyles(accent, rankScale, rowScale) {
        var css = buildCss(accent, rankScale, rowScale);
        var existing = document.getElementById(STYLE_ID);

        if (existing) {
            if (existing.textContent !== css) {
                existing.textContent = css;
            }
            return;
        }

        var style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = css;
        document.head.appendChild(style);
    }

    /* La couleur est interpolée dans une feuille de style : une valeur inattendue y
       injecterait du CSS. Le champ de configuration est un sélecteur de couleur, mais
       l'API de configuration de Jellyfin accepte n'importe quelle chaîne. */
    function safeAccent(value) {
        return /^#[0-9a-fA-F]{3,8}$/.test(String(value || '')) ? value : DEFAULT_ACCENT;
    }

    /**
     * Feuille de style de nos rangées.
     *
     * Elle ne dimensionne RIEN. Nos cartes portent le balisage et les classes de
     * `cardBuilder` : `.card`, `.overflowPortraitCard`, `.cardBox`, `.cardScalable`,
     * `.cardPadder`, `.cardImageContainer`, `.cardText`. Leur largeur, leurs marges et
     * leur typographie viennent donc de jellyfin-web et du thème actif — ElegantFin
     * calcule `--cardWidth` à partir d'un `--cardCount` révisé sur une quinzaine de
     * paliers. Toute dimension réinventée ici finit par diverger du reste de la page
     * d'accueil : c'était le défaut de la version précédente, dont les affiches en
     * pixels fixes ne ressemblaient à aucune rangée native.
     *
     * Ne restent que les trois choses qui n'existent pas dans Jellyfin : le chiffre du
     * rang, la bande défilante, et les flèches de confort.
     */
    /**
     * Hauteur du chiffre, en fraction de la hauteur d'affiche.
     *
     * Bornée à l'intervalle utile : sous 40 % le chiffre passe entièrement derrière
     * l'affiche, au-delà de 100 % il dépasse du cadre de sa carte.
     */
    function normalizeRankScale(percent) {
        var value = Number(percent);

        if (!isFinite(value) || value <= 0) {
            return DEFAULT_RANK_SCALE;
        }

        return Math.min(100, Math.max(40, Math.round(value))) / 100;
    }

    /**
     * Taille des rangées classées, affiche et chiffre ensemble : 1 pour la taille des autres
     * affiches. Doit rester synchronisé avec PluginConfiguration.RankRowScale.
     */
    function normalizeRowScale(percent) {
        var value = Number(percent);

        if (!isFinite(value) || value <= 0) {
            return 1;
        }

        return Math.min(120, Math.max(70, Math.round(value))) / 100;
    }

    /**
     * Texte lisible sur la couleur d'accent : noir ou blanc, celui qui contraste le plus
     * (luminance relative WCAG). Un blanc fixe devenait illisible sur un accent clair, jaune
     * ou cyan par exemple. Valeur déjà validée par safeAccent : #rgb, #rgba, #rrggbb ou #rrggbbaa.
     */
    function onAccent(hex) {
        var h = String(hex).slice(1);

        if (h.length === 3 || h.length === 4) {
            h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
        }

        if (h.length < 6) {
            return '#fff';
        }

        var lum = [0, 2, 4].map(function (i) {
            var c = parseInt(h.substr(i, 2), 16) / 255;
            return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
        });
        var l = 0.2126 * lum[0] + 0.7152 * lum[1] + 0.0722 * lum[2];

        // Le blanc reste le choix tant qu'il tient le seuil AA (4,5:1) : c'est le rendu d'origine,
        // et le violet par défaut est presque à égalité avec le noir. Contraste du blanc :
        // 1,05 / (l + 0,05).
        return 1.05 / (l + 0.05) >= 4.5 ? '#fff' : '#000';
    }

    /**
     * Couleur d'accent lisible sur le fond sombre des fenêtres : l'accent lui-même, éclairci vers le
     * blanc seulement s'il manque de contraste. Le titre d'une fenêtre est écrit dans l'accent sur ce
     * même accent voilé de noir : un accent sombre le rendait invisible. Le seuil de 3:1 est celui du
     * grand texte et des éléments d'interface ; le violet par défaut (3,6) n'est donc pas touché.
     * Le gabarit sombre de référence est celui de Jellyfin (#151a24).
     */
    function accentOnDark(hex) {
        var h = String(hex).slice(1);

        if (h.length === 3 || h.length === 4) {
            h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
        }

        if (h.length < 6) {
            return hex;
        }

        var rgb = [0, 2, 4].map(function (i) { return parseInt(h.substr(i, 2), 16); });
        var floor = 0.0102;

        function luminance(channels) {
            var l = channels.map(function (v) {
                var c = v / 255;
                return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
            });
            return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
        }

        for (var step = 0; step <= 20; step++) {
            var mixed = rgb.map(function (v) { return Math.round(v + (255 - v) * step / 20); });

            if ((luminance(mixed) + 0.05) / (floor + 0.05) >= 3) {
                return step === 0
                    ? hex
                    : '#' + mixed.map(function (v) { return (v < 16 ? '0' : '') + v.toString(16); }).join('');
            }
        }

        return '#fff';
    }

    function buildCss(accent, rankScale, rowScale) {
        var scale = rankScale || DEFAULT_RANK_SCALE;

        return [
            /* Le panneau de personnalisation est accroché au corps du document, hors de
               toute rangée : sans lui dans ce sélecteur, il n'héritait d'aucune de ces
               couleurs, et son bouton « Enregistrer » perdait son fond tandis que ses
               contours de focus disparaissaient — invisibles à la télécommande. */
            '.mc-row,.mc-prefs-backdrop,.mc-seerr-backdrop{',
            '--mc-accent:' + safeAccent(accent) + ';',
            '--mc-on-accent:' + onAccent(safeAccent(accent)) + ';',
            '--mc-accent-text:' + accentOnDark(safeAccent(accent)) + ';',
            /* Repris du thème quand il l'expose ; sinon la valeur de `.padded-left`. */
            '--mc-side-padding:var(--sidePadding,3.3%);',
            '--mc-ease:cubic-bezier(.22,.61,.36,1);--mc-dur:.28s;',
            '--mc-rank-stroke:hsl(214,13%,40%);',
            /* Largeur d'affiche des rangees classees. Elle est MESUREE sur une affiche
               non classee de la page et publiee dans `--mc-measured` : la calculer depuis
               `--mc-cardWidth` supposerait de connaitre le modele de boite, le padding de
               `.card` et la marge de `.cardBox`, que chaque theme redefinit. Le repli ne
               sert que si la page ne contient aucune affiche de reference. */
            // La taille choisie s'applique à la mesure : à 1, l'affiche classée égale les autres.
            '--mc-poster-width:calc(var(--mc-measured,calc(var(--cardWidth,15.5vw) - 1.95em)) * '
                + (rowScale || 1) + ');',

            '--mc-scrim:rgba(0,0,0,.45);',
            '}',

            /* Aucune marge propre : `.verticalSection` est déjà espacée par Jellyfin et
               par le thème, exactement comme les sections natives voisines. */

            /* Entrée des rangées : opacité et translation seules — les deux propriétés
               que le compositeur traite sans repasser par la mise en page, donc les
               seules tenables sur le processeur d'un téléviseur. */
            '@keyframes mc-rise{from{opacity:0;transform:translate3d(0,16px,0);}',
            'to{opacity:1;transform:translate3d(0,0,0);}}',
            '.verticalSection.mc-row{animation:mc-rise .45s var(--mc-ease) both;}',
            '.verticalSection.mc-row.mc-entered{animation:none;}',

            '.mc-row .mc-strip-wrap{position:relative;}',
            /* La bande porte `scrollX` — la classe que `allowSwipe()` de jellyfin-web
               cherche pour ne pas prendre un défilement horizontal pour un changement
               d'onglet — et `itemsContainer`, pour hériter du `column-gap` du thème.
               Le retrait de .375em compense le padding que `.card` porte lui-même,
               exactement comme le fait `.emby-scroller` de Jellyfin. */
            '.mc-row .mc-strip{display:flex;flex-wrap:nowrap;align-items:flex-start;',
            'overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-ms-overflow-style:none;',
            'padding-left:calc(var(--mc-side-padding) - .375em);',
            'scroll-snap-type:x proximity;',
            'scroll-padding-left:calc(var(--mc-side-padding) - .375em);}',
            /* La respiration de fin de bande est une CALE, pas un `padding-right`.
               Deux raisons. D'abord `--cardWidth` contient un pourcentage (`3.3%`),
               qui se résout contre la boîte de CONTENU de la bande : un padding la
               rétrécit, et nos affiches sortaient alors un demi-pixel plus larges que
               celles des sections natives — les thèmes, ElegantFin compris, ne padent
               que le côté gauche. Ensuite un `padding-right` en fin de conteneur à
               défilement horizontal est ignoré par plusieurs moteurs ; une cale, elle,
               est une boîte, et tient partout. */
            '.mc-row .mc-strip::after{content:"";flex:0 0 var(--mc-side-padding);}',
            '.mc-row .mc-strip>*{scroll-snap-align:start;}',
            '.mc-row .mc-strip::-webkit-scrollbar{display:none;}',
            // TV : la position visée par Jellyfin est suivie en glissant (voir wireTvGlide()) ;
            // l'accroche ramènerait chaque image intermédiaire sur une carte.
            '.layout-tv .mc-row .mc-strip{scroll-snap-type:none;}',
            /* Une carte native a une largeur fixe ; sans cela, flexbox la comprime dès
               que la bande déborde. */
            '.mc-row .mc-strip>.card{flex:0 0 auto;}',
            /* --------------------------------------------------------------
               La bande peut deborder du document.

               En « version pour ordinateur » sur telephone, Chrome pose un
               document de 980 px et en AFFICHE 1645 : le reste de l'ecran
               montre ce qui deborde du document. Les rangees de Jellyfin ne
               rognent pas — leurs cartes debordent de leur conteneur et
               restent visibles jusqu'au bord de l'ecran. La notre, elle,
               porte `overflow-x:auto` pour son defilement, et ce reglage
               DECOUPE net a 980. Mesure sur l'appareil : nos rangees
               s'arretaient a 59,6 % de la largeur affichee pendant que
               celles de Jellyfin allaient au bord.

               La largeur cible est donc posee par le script, qui seul connait
               la largeur reellement affichee. Le repli `auto` garde le
               comportement normal partout ailleurs.
               -------------------------------------------------------------- */
            /* `border-box` avec la largeur : la valeur posee est une largeur
               EXTERIEURE. Sans cela le retrait lateral du theme — 92 px chez
               ElegantFin — s'y ajoute, et la bande depassait de 1737 px pour
               1645 demandes. Sur une largeur `auto`, le modele de boite ne
               change rien : la regle est donc sans effet partout ailleurs. */
            '.mc-row .mc-strip{width:var(--mc-strip-width,auto);box-sizing:border-box;}',

            /* --------------------------------------------------------------
               Bande sonde : l'etalon de mesure des rangees classees.

               `measurePosterWidth` a besoin d'une affiche NON classee pour
               relever la largeur que le theme donne aux cartes. Quand les
               seules rangees activees sont classees, cette affiche ne peut
               venir que d'une section native — qui se remplit par sa propre
               requete. Si notre rendu gagne la course, il n'y a rien a
               mesurer ; et comme la mesure n'avait lieu qu'une fois, plus
               rien ne rattrapait ensuite : les affiches gardaient le repli
               theorique jusqu'au rechargement de la page. C'est le defaut
               « la rangee apparait en petit, un rechargement la remet ».

               Chaque rangee classee emporte donc sa propre reference. Elle
               vit dans une bande JUMELLE de la vraie — memes classes, donc
               meme retrait et memes regles de theme — pour que le pourcentage
               contenu dans `--cardWidth` se resolve contre une boite de
               contenu identique. Une position absolue ne conviendrait pas :
               le pourcentage se resoudrait alors contre la boite de PADDING,
               soit une reference plus large que la vraie.

               `height:0` la retire de la page sans la retirer de la mise en
               page : les largeurs restent celles d'une vraie carte.
               `align-items:flex-start` n'est pas cosmetique — etiree par le
               `stretch` par defaut, la carte prendrait la hauteur nulle de sa
               bande, et le controle de proportion 2:3 rejetterait l'etalon.
               -------------------------------------------------------------- */
            '.mc-row .mc-probe-strip{display:flex;flex-wrap:nowrap;align-items:flex-start;',
            'height:0;overflow:hidden;pointer-events:none;',
            'padding-left:calc(var(--mc-side-padding) - .375em);}',
            '.mc-row .mc-probe-strip>.card{flex:0 0 auto;}',

            /* ------------------------------------------------------------------
               Chiffre du rang.

               En SVG, et non en `-webkit-text-stroke` sur du texte HTML : ce dernier
               donne un contour d'épaisseur FIXE en pixels, qui mangeait la hampe du
               « 1 » et resserrait le « 10 », et qui ne suivait pas la taille de la
               carte. Le SVG porte son propre repère — le glyphe et son contour
               grandissent ensemble avec l'affiche, du téléphone au téléviseur, sans un
               seul point de rupture.
               ------------------------------------------------------------------ */
            /* Le chiffre n'est plus une superposition : il vit dans sa propre colonne,
               en frère de `.cardScalable`. Il n'a donc plus rien à déborder, ni aucun
               z-index à arbitrer — ce qui règle du même coup le `contain: strict` de
               `.cardImageContainer`, qui rognait tout ce qu'on y plaçait. */
            /* Alignement par le HAUT, et non par le bas : la colonne contient l'affiche
               ET son libellé, alors que le chiffre doit se caler sur la seule affiche.
               Aligné par le bas, il descendait de toute la hauteur du libellé et venait
               le chevaucher. Par le haut, ses deux bords tombent sur ceux de l'affiche,
               puisqu'il en a exactement la hauteur. */
            '.mc-row .mc-rank-row{display:flex;align-items:flex-start;}',
            /* Au survol, les thèmes agrandissent l'affiche — ElegantFin la met à 1,06. Dans
               une rangée classée, les cartes sont JOINTIVES : leur largeur vaut exactement
               celle de leur contenu, sans marge de manœuvre. Ce débordement tombe donc pile
               sur la carte voisine qui, peinte après, recouvre l'affiche agrandie et la
               rogne sur sa droite.
               Les thèmes posent bien un `z-index` sur `.cardBox`, mais il ne vaut que si
               cet élément est positionné, ce que rien ne garantit. On pose donc le plan
               nous-mêmes, sur notre propre carte. `:focus-within` couvre la télécommande,
               qui déplace le focus sans jamais survoler. */
            /* `contain: content` — la valeur que jellyfin-web pose sur `.card` — inclut le
               confinement de PEINTURE, qui découpe net tout ce qui dépasse de la carte. Une
               carte classée fait exactement la largeur de son contenu : l'agrandissement au
               survol tombe donc pile sur cette lame et l'affiche est tranchée sur sa droite.
               On retire la peinture et on garde le reste : `layout` et `style` apportent
               l'essentiel du gain, sans rien découper. */
            '.mc-row .mc-ranked{contain:layout style;}',
            /* Et la carte survolée passe devant ses voisines : elles sont jointives, donc
               l'agrandissement empiète sur elles. `:focus-within` couvre la télécommande,
               qui déplace le focus sans jamais survoler. */
            '.mc-row .mc-ranked:hover,.mc-row .mc-ranked:focus-within{',
            'position:relative;z-index:3;}',
            /* L'affiche garde EXACTEMENT la largeur d'une affiche non classee. */
            '.mc-row .mc-rank-col{flex:0 0 var(--mc-poster-width);min-width:0;}',
            /* Marge negative : l'affiche mord sur le chiffre, comme chez Netflix. */
            /* Le chevauchement suit l'échelle. À valeur fixe, un chiffre réduit finirait
               presque entièrement caché derrière l'affiche : la part visible fondrait deux
               fois plus vite que le chiffre lui-même. Proportionnel, le rendu garde ses
               proportions à toutes les tailles.
               La marge du haut recale le chiffre réduit sur le BAS de l'affiche : sans
               elle, il resterait accroché en haut, l'alignement de la ligne se faisant par
               le haut pour ne pas suivre la hauteur du libellé. */
            '.mc-row .mc-rank{flex:0 0 auto;',
            'height:calc(var(--mc-poster-width) * ' + (1.5 * scale) + ');',
            'margin-top:calc(var(--mc-poster-width) * ' + (1.5 * (1 - scale)) + ');',
            'margin-right:calc(var(--mc-poster-width) * ' + (-0.46 * scale) + ');',
            'overflow:visible;pointer-events:none;user-select:none;}',
            /* La police est posée EXPLICITEMENT, jamais héritée. Un texte SVG dont aucun
               ancêtre ne déclare `font-family` retombe sur la police par défaut du moteur,
               qui est un SERIF : les chiffres se couvraient alors d'empattements — une barre
               sous le « 1 », des talons sur le « 4 » et le « 10 » — qu'on prend pour un
               défaut de tracé. Jellyfin pose bien une police sur `body`, mais rien ne le
               garantit sous tous les thèmes, et le défaut ne se voit qu'à ce moment-là. */
            '.mc-row .mc-rank text{font-family:"Noto Sans",-apple-system,BlinkMacSystemFont,',
            '"Segoe UI",Roboto,Helvetica,Arial,sans-serif;',
            'font-size:' + rankFontSize() + 'px;font-weight:900;',
            'font-variant-numeric:tabular-nums;font-feature-settings:"tnum";}',

            /* Chiffre evide : contour seul, sans remplissage. Il n'est plus pose SUR
               l'affiche mais a cote, donc il n'a plus rien a contraster — le fond de la
               page suffit, et le voile degrade qui l'accompagnait devient inutile. */
            '.mc-row .mc-rank-glyph{fill:none;stroke:var(--mc-rank-stroke);stroke-width:5;',
            'stroke-linejoin:round;transition:stroke var(--mc-dur) var(--mc-ease);}',
            '.mc-row .card:hover .mc-rank-glyph,.mc-row .card:focus .mc-rank-glyph{',
            'stroke:var(--mc-accent);}',
            /* TV : le fondu de ce contour faisait saccader la Samsung au déplacement. */
            '.layout-tv .mc-row .mc-rank-glyph{transition:none;}',

            /* Titre présent chez la source externe mais absent du serveur : la carte
               n'est pas cliquable, l'affiche est atténuée, la seconde ligne le dit. */
            '.mc-row .mc-unavailable .cardImageContainer{opacity:.55;}',
            /* Jellyfin et ElegantFin coupent cette ligne : sur téléphone elle passe à la ligne. */
            '.mc-row .mc-unavailable .cardText-secondary{white-space:normal;}',

            /* Sur ordinateur, ElegantFin masque la seconde ligne de toute carte survolable
               (`.layout-desktop .card-hoverable .cardText-secondary`, opacité 0) jusqu'au
               survol : « Absent de la bibliothèque » resterait invisible au repos. Quatre
               classes, donc gagnant quel que soit l'ordre des feuilles. */
            '.layout-desktop .mc-row .mc-unavailable .cardText-secondary{max-height:3em;opacity:1;}',
            '.mc-row .mc-state-line{display:none;}',
            '.layout-desktop .mc-row .mc-has-state .cardText-secondary bdi{display:none;}',
            '.layout-desktop .mc-row .mc-has-state .cardText-secondary .mc-state-line{display:inline;}',

            /* Bouton de demande à Seerr, à la manière de Jellyfin Enhanced : même voile en
               dégradé au bas de l'affiche, mêmes couleurs, mêmes icônes, et un ▼ quand une
               série ouvre le choix des saisons. Comme chez lui, il n'apparaît qu'au survol ou
               au focus — et en permanence sur un écran sans survol, tactile ou téléviseur. Le
               tout est posé DANS l'affiche, et non dessous : la carte garde la hauteur de ses
               voisines, et la rangée celle des rangées natives. Masqué tant que l'état du
               titre n'est pas connu — proposer « Demander » pour un titre déjà demandé serait
               faux. */
            '.mc-row .mc-unavailable .cardScalable{position:relative;}',
            '.mc-row .mc-seerr-zone{position:absolute;left:0;top:0;right:0;bottom:0;z-index:2;',
            'display:flex;flex-direction:column;justify-content:flex-end;align-items:stretch;',
            'box-sizing:border-box;padding:0 7% 7%;pointer-events:none;border-radius:inherit;',
            'background:linear-gradient(180deg,rgba(0,0,0,0) 40%,rgba(0,0,0,.78) 80%,rgba(0,0,0,.92) 100%);',
            'opacity:0;transition:opacity .18s ease;}',
            '.mc-row .cardScalable:hover .mc-seerr-zone,.mc-row .cardScalable:focus-within .mc-seerr-zone{opacity:1;}',
            '.mc-row .mc-seerr-zone[data-state="loading"]{visibility:hidden;}',
            '.mc-row .mc-seerr{pointer-events:auto;display:flex;align-items:center;justify-content:center;',
            'box-sizing:border-box;width:100%;margin:0;padding:.55em .5em;border:0;border-radius:8px;',
            'font:inherit;font-size:.8em;font-weight:600;line-height:1.2;text-align:center;',
            'white-space:normal;overflow-wrap:break-word;color:#fff;cursor:pointer;background:#5a3fb8;',
            /* Seul le soulèvement au survol s'anime : une transition sur le fond ferait passer
               chaque bouton par le violet avant sa vraie couleur, à chaque affichage. */
            'transition:transform .2s;}',
            /* Pas de `gap` : les moteurs Tizen d'avant Chromium 84 l'ignorent en flexbox. */
            '.mc-row .mc-seerr .material-icons{font-size:1.25em;line-height:1;margin-right:.35em;flex:0 0 auto;}',
            '.mc-row .mc-seerr[aria-haspopup="dialog"]::after{content:"▼";margin-left:.45em;font-size:.7em;opacity:.8;}',
            '.mc-row .mc-seerr-spinner{flex:0 0 auto;width:.9em;height:.9em;margin-left:.45em;',
            'box-sizing:border-box;border:2px solid rgba(255,255,255,.35);border-top-color:#fff;',
            'border-radius:50%;animation:mc-spin .8s linear infinite;}',
            '@keyframes mc-spin{to{transform:rotate(360deg);}}',
            '.mc-row .mc-seerr[aria-disabled="true"]{cursor:default;}',
            '.mc-row .mc-seerr[aria-disabled="false"]:hover{transform:translate3d(0,-2px,0);',
            'box-shadow:0 4px 12px rgba(90,63,184,.4);}',
            /* Un anneau blanc cerné de noir : lisible sur n'importe quelle affiche. */
            '.mc-row .mc-seerr:focus{outline:none;box-shadow:0 0 0 2px #fff,0 0 0 4px rgba(0,0,0,.7);}',
            /* Carte d'un titre absent choisie à la télécommande : son bouton est ce que OK
               actionne, il se montre et se marque comme un bouton choisi. */
            '.layout-tv .mc-row .card:focus .mc-seerr-zone{opacity:1;}',
            '.layout-tv .mc-row .card:focus .mc-seerr{box-shadow:0 0 0 3px #fff;}',
            '.mc-row .mc-seerr:focus:not(:focus-visible){box-shadow:none;}',
            /* Les teintes de Jellyfin Enhanced, état par état ; les deux verts sont assombris (blanc
               dessus : 5,2:1 et 5,0:1, contre 3,1:1 et 3,3:1 à l'origine) pour atteindre le seuil
               AA de 4,5:1 d'un texte de cette taille. */
            /* Bouton « fiche » : en haut à droite de l'affiche, dans le même voile que « Demander ». */
            '.mc-row .mc-info{position:absolute;top:6%;right:6%;pointer-events:auto;box-sizing:border-box;',
            'width:2.6em;height:2.6em;margin:0;padding:0;border:0;border-radius:50%;font:inherit;font-size:.8em;',
            'font-weight:700;line-height:2.6em;text-align:center;color:#fff;background:rgba(0,0,0,.62);cursor:pointer;}',
            /* Zone tactile d'environ 45 px (le bouton en fait 31) : un cadre invisible déborde. */
            '.mc-row .mc-info::after{content:"";position:absolute;left:-7px;right:-7px;top:-7px;bottom:-7px;}',
            '.mc-row .mc-info:hover{background:rgba(0,0,0,.88);}',
            '.mc-row .mc-info:focus{outline:none;box-shadow:0 0 0 2px #fff,0 0 0 4px rgba(0,0,0,.7);}',
            '.mc-row .mc-info:focus:not(:focus-visible){box-shadow:none;}',
            '.mc-row .mc-seerr[data-tone="request"]{background:#5a3fb8;}',
            '.mc-row .mc-seerr[data-tone="pending"]{background:#b45309;}',
            '.mc-row .mc-seerr[data-tone="processing"]{background:#581c87;}',
            '.mc-row .mc-seerr[data-tone="partial"]{background:#357a50;}',
            '.mc-row .mc-seerr[data-tone="available"]{background:#15803d;}',
            '.mc-row .mc-seerr[data-tone="blocked"]{background:#78350f;}',
            '.mc-row .mc-seerr[data-tone="error"]{background:#dc3545;}',

            /* Fenêtre de demande : celle de Jellyfin Enhanced, relevée règle par règle — voile
               flouté, en-tête illustré sous un voile sombre, titre en dégradé, une carte par
               saison avec son interrupteur et sa pastille, options avancées, pied « Annuler /
               Demander ». En HTML nu, comme le panneau de personnalisation, et pour la même
               raison. Pas de `gap` en flexbox (Tizen) : des marges ; la grille, elle, porte le sien.
               z-index 10000, comme chez Jellyfin Enhanced : jellyfin-web 12.1 place son en-tête
               dans un conteneur `sticky` à z-index 1099, qui cachait le haut d'un voile à 1000. */
            '.mc-seerr-backdrop{position:fixed;left:0;right:0;top:0;bottom:0;z-index:10000;',
            'display:flex;align-items:center;justify-content:center;background:rgba(0,10,20,.85);',
            '-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);}',
            '.mc-seerr-dialog{display:flex;flex-direction:column;box-sizing:border-box;width:90%;max-width:700px;',
            'max-height:80vh;overflow:hidden;color:#e2e8f0;border-radius:16px;',
            'background:linear-gradient(145deg,#1e293b 0%,#0f172a 100%);border:1px solid rgba(148,163,184,.1);',
            'box-shadow:0 25px 80px rgba(0,0,0,.8),0 0 0 1px rgba(148,163,184,.05);}',
            '.mc-seerr-dialog:focus{outline:none;}',
            '.mc-seerr-head{position:relative;flex:0 0 auto;box-sizing:border-box;min-height:8em;',
            'padding:24px;padding:min(24px,5vw);',
            'overflow:hidden;border-radius:16px 16px 0 0;background-color:var(--mc-accent);',
            'background-size:cover;background-position:center;}',
            '.mc-seerr-head::before{content:"";position:absolute;left:0;top:0;right:0;bottom:0;',
            'background:rgba(0,0,0,.8);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px);}',
            '.mc-seerr-title{position:relative;margin:0 0 6px;font-size:1.8rem;font-weight:700;line-height:1.2;',
            'color:var(--mc-accent-text);}',
            /* Un titre long passe sur deux lignes, l'en-tête grandit au besoin. */
            '.mc-seerr-subtitle{position:relative;margin:0;font-size:1.4rem;font-weight:500;',
            'color:rgba(255,255,255,.9);overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;',
            '-webkit-box-orient:vertical;}',
            /* Sur un écran étroit, marges et colonnes se resserrent : `min()` plutôt qu'un point
               de rupture, la valeur de Jellyfin Enhanced d'abord pour les moteurs qui l'ignorent. */
            '.mc-seerr-body{flex:1 1 auto;overflow-y:auto;padding:24px;padding:min(24px,5vw);}',
            '.mc-seerr-seasons{display:block;display:grid;grid-row-gap:4px;margin-bottom:24px;}',
            /* `1fr` : la colonne du nom ne descend jamais sous son plus long mot ; sur un écran
               étroit, c'est la pastille qui passe sur deux lignes. */
            /* Repli flex : Chromium 56 (Tizen 4) ignore `grid`, la déclaration suivante l'écrase ailleurs. */
            '.mc-seerr-season{display:flex;align-items:center;display:grid;grid-template-columns:40px 1fr auto auto;',
            'grid-column-gap:16px;grid-column-gap:min(16px,3vw);align-items:center;',
            'padding:16px 20px;padding:16px min(20px,4vw);border-radius:12px;cursor:pointer;',
            'background:rgba(30,41,59,.4);border:1px solid rgba(51,65,85,.3);',
            'transition:background-color .2s ease,border-color .2s ease;}',
            '.mc-seerr-season:not(.mc-seerr-season-locked):hover{background:rgba(30,41,59,.7);',
            'border-color:rgba(59,130,246,.3);}',
            /* Verrouillée : fond plus sombre et nom grisé, sans voile — le texte reste lisible. */
            '.mc-seerr-season.mc-seerr-season-locked{cursor:default;background:rgba(15,23,42,.6);',
            'border-color:rgba(51,65,85,.2);}',
            '.mc-seerr-season-locked .mc-seerr-season-name{color:#94a3b8;}',
            '.mc-seerr-season.mc-seerr-all-row{grid-template-columns:40px 1fr;margin-bottom:8px;',
            'padding:12px 20px;padding:12px min(20px,4vw);',
            'background:rgba(51,65,85,.3);border-color:rgba(71,85,105,.4);}',
            '.mc-seerr-all-label{font-size:.95rem;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:#cbd5e1;}',
            '.mc-seerr-toggle{-webkit-appearance:none;appearance:none;position:relative;box-sizing:border-box;',
            'width:40px;min-width:40px;height:22px;margin:0;border:0;border-radius:999px;cursor:pointer;',
            /* Éteint : un anneau clair, sans quoi l'interrupteur se confond avec le fond (1,5:1). */
            'background:rgba(71,85,105,.6);box-shadow:inset 0 0 0 2px #94a3b8;transition:background-color .2s ease;}',
            '.mc-seerr-toggle::before{content:"";position:absolute;top:2px;left:2px;width:18px;height:18px;',
            'border-radius:50%;background:#fff;transition:transform .2s ease;}',
            '.mc-seerr-toggle:checked{background:var(--mc-accent);box-shadow:none;}',
            '.mc-seerr-toggle:checked::before{transform:translateX(18px);}',
            '.mc-seerr-toggle:disabled{opacity:.4;cursor:not-allowed;}',
            '.mc-seerr-toggle:focus{outline:2px solid var(--mc-accent-text);outline-offset:2px;}',
            '.mc-seerr-toggle:focus:not(:focus-visible){outline:none;}',
            /* Sans le `min-width:0` de Jellyfin Enhanced : c'est lui qui laisse, sur un écran
               étroit, un mot long déborder sur la colonne des épisodes. */
            '.mc-seerr-season-info{display:flex;flex-direction:column;flex:1 1 auto;}',
            '.mc-seerr-season-name{font-size:1rem;font-weight:600;color:#e2e8f0;}',
            '.mc-seerr-season-year{margin-top:4px;font-size:.875rem;color:#94a3b8;}',
            '.mc-seerr-season-episodes{min-width:70px;min-width:min(70px,11vw);text-align:right;font-size:.875rem;',
            'font-weight:500;color:#94a3b8;}',
            '.mc-seerr-season-state{box-sizing:border-box;min-width:110px;min-width:min(110px,22vw);',
            'padding:6px 12px;border-radius:20px;',
            'text-align:center;font-size:.75rem;font-weight:700;letter-spacing:.5px;text-transform:uppercase;',
            /* « Non demandé » : gris neutre, ni l'indigo de Jellyfin Enhanced ni l'accent, réservé à « Demandé ». */
            'color:#94a3b8;background:rgba(148,163,184,.15);border:1px solid rgba(148,163,184,.3);}',
            '.mc-seerr-season-state[data-state="requested"],.mc-seerr-season-state[data-state="processing"]{',
            'color:var(--mc-on-accent);background:var(--mc-accent);border-color:transparent;}',
            '.mc-seerr-season-state[data-state="available"],.mc-seerr-season-state[data-state="partial"]{',
            'color:#4ade80;background:rgba(34,197,94,.15);border-color:rgba(34,197,94,.3);}',
            '.mc-seerr-season-state[data-state="blocked"]{color:#f87171;background:rgba(239,68,68,.15);',
            'border-color:rgba(239,68,68,.3);}',
            '.mc-seerr-overview{margin:0 0 1em;line-height:1.5;white-space:pre-line;color:#e2e8f0;}',
            '.mc-seerr-overview[hidden]{display:none;}',
            /* Pas de `gap` : les liens se séparent par des marges. */
            '.mc-seerr-links{margin:0 0 .4em;}',
            '.mc-seerr-link{display:inline-block;margin:0 12px 8px 0;padding:10px 18px;border-radius:8px;',
            'color:#fff;background:rgba(71,85,105,.8);border:1px solid rgba(148,163,184,.2);text-decoration:none;',
            'font-size:.875rem;font-weight:600;}',
            '.mc-seerr-link:hover{background:rgba(71,85,105,1);}',
            '.mc-seerr-link:focus{outline:2px solid var(--mc-accent-text);outline-offset:2px;}',
            '.mc-seerr-link:focus:not(:focus-visible){outline:none;}',
            '.mc-seerr-dialog .mc-seerr-note{margin:.6em 0;font-size:.9em;color:#94a3b8;}',
            /* Panne : en rouge, comme le message d'erreur de la fenêtre. */
            '.mc-seerr-dialog .mc-seerr-note.mc-seerr-note-error{color:#f87171;}',
            '.mc-seerr-advanced{margin-top:1em;padding-top:1em;border-top:1px solid rgba(148,163,184,.1);}',
            '.mc-seerr-advanced[hidden]{display:none;}',
            '.mc-seerr-advanced h3{margin:0 0 1em;font-size:1.17em;}',
            '.mc-seerr-row{display:flex;margin:0 -.5em 1em;}',
            '.mc-seerr-field{flex:1 1 0;min-width:0;margin:0 .5em;}',
            '.mc-seerr-field label{display:block;margin-bottom:.5em;font-weight:600;color:#e2e8f0;}',
            '.mc-seerr-field select{box-sizing:border-box;width:100%;padding:12px 40px 12px 16px;border-radius:8px;',
            'border:1px solid rgba(51,65,85,.5);background-color:rgba(30,41,59,.7);color:#e2e8f0;font:inherit;',
            'font-size:.95rem;cursor:pointer;-webkit-appearance:none;appearance:none;',
            'background-image:url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22',
            ' viewBox=%220 0 16 16%22%3E%3Cpath fill=%22none%22 stroke=%22%2394a3b8%22 stroke-width=%222%22',
            ' d=%22M3 6l5 5 5-5%22/%3E%3C/svg%3E");background-repeat:no-repeat;',
            'background-position:right 14px center;background-size:14px;}',
            '.mc-seerr-field select:hover{border-color:rgba(59,130,246,.4);background-color:#1e293b;}',
            '.mc-seerr-field select:focus{outline:2px solid var(--mc-accent-text);outline-offset:2px;',
            'border-color:var(--mc-accent);}',
            '.mc-seerr-field option{background:#1e293b;color:#e2e8f0;}',
            '.mc-seerr-dialog .mc-seerr-message{min-height:1.2em;margin:.8em 0 0;font-size:.9em;color:#f87171;}',
            '.mc-seerr-foot{flex:0 0 auto;display:flex;justify-content:flex-end;padding:20px 24px;',
            'background:rgba(15,23,42,.3);border-top:1px solid rgba(51,65,85,.3);}',
            '.mc-seerr-foot button{min-width:120px;margin-left:12px;padding:12px 24px;border:0;border-radius:8px;',
            'font:inherit;font-size:.875rem;font-weight:600;cursor:pointer;transition:transform .2s ease;}',
            '.mc-seerr-foot .mc-seerr-send,.mc-seerr-foot .mc-seerr-next{background:var(--mc-accent);color:var(--mc-on-accent);',
            'box-shadow:0 4px 12px rgba(0,0,0,.3);}',
            '.mc-seerr-foot .mc-seerr-send:hover:not([disabled]):not([aria-disabled="true"]),.mc-seerr-foot .mc-seerr-next:hover{box-shadow:inset 0 0 0 999px rgba(0,0,0,.18),0 4px 12px rgba(0,0,0,.3);',
            'transform:translate3d(0,-1px,0);}',
            '.mc-seerr-foot .mc-seerr-send[disabled],.mc-seerr-foot .mc-seerr-send[aria-disabled="true"]{opacity:.6;cursor:not-allowed;}',
            /* Désactivé pour de bon (Seerr hors ligne, rien à demander) : gris, non plus l'accent. */
            '.mc-seerr-foot .mc-seerr-send[disabled]{background:#475569;color:#cbd5e1;box-shadow:none;}',
            /* Contraste forcé de Windows : couleurs système, contours visibles. */
            '@media (forced-colors:active){.mc-seerr-title{color:CanvasText;}',
            '.mc-seerr-toggle,.mc-seerr-season-state{border:1px solid CanvasText;forced-color-adjust:auto;}}',
            '.mc-seerr-foot .mc-seerr-cancel{color:#e2e8f0;background:rgba(71,85,105,.8);',
            'border:1px solid rgba(148,163,184,.2);}',
            '.mc-seerr-foot .mc-seerr-cancel:hover{background:rgba(71,85,105,1);}',
            '.mc-seerr-foot button:focus{outline:2px solid var(--mc-accent-text);outline-offset:2px;}',
            '.mc-seerr-foot button:focus:not(:focus-visible){outline:none;}',
            /* Téléphone : trois colonnes (interrupteur, nom et année avec les épisodes dessous,
               pastille), fenêtre presque pleine largeur. Sans cela le nom d'une saison était
               écrasé entre le nombre d'épisodes et la pastille. */
            '@media (max-width:480px){.mc-seerr-dialog{width:96%;}',
            '.mc-seerr-season{grid-template-columns:40px 1fr auto;grid-column-gap:10px;padding:12px;}',
            '.mc-seerr-season .mc-seerr-toggle{grid-row:1 / 3;grid-column:1;}',
            '.mc-seerr-season-info{grid-column:2;grid-row:1;}',
            '.mc-seerr-season-episodes{grid-column:2;grid-row:2;min-width:0;text-align:left;}',
            '.mc-seerr-season-state{grid-column:3;grid-row:1 / 3;min-width:0;}',
            '.mc-seerr-season.mc-seerr-all-row{grid-template-columns:40px 1fr;}',
            '.mc-seerr-all-row .mc-seerr-all-label{grid-column:2;}}',
            /* Écran bas (téléphone à l'horizontale) : l'en-tête et le pied prenaient les deux tiers de la
               fenêtre, et le corps qui défile n'en gardait qu'une centaine de pixels. La TV (540 px de haut
               au plus bas) reste au-dessus du seuil. */
            '@media (max-height:500px){.mc-seerr-dialog{max-height:94vh;}',
            '.mc-seerr-head{min-height:0;padding:10px 16px;}',
            '.mc-seerr-title{margin:0;font-size:1.25rem;}',
            '.mc-seerr-subtitle{font-size:.95rem;-webkit-line-clamp:1;}',
            '.mc-seerr-body{padding:12px 16px;}',
            '.mc-seerr-foot{padding:8px 16px;}',
            '.mc-seerr-foot button{padding:9px 18px;}}',
            '.mc-toast{position:fixed;left:50%;bottom:2em;z-index:10001;width:max-content;max-width:90vw;box-sizing:border-box;',
            'padding:.7em 1.1em;border-radius:8px;background:#1c1c1f;color:#fff;',
            'box-shadow:0 6px 24px rgba(0,0,0,.5);opacity:0;pointer-events:none;',
            'transform:translate3d(-50%,1em,0);transition:opacity .2s,transform .2s;}',
            '.mc-toast.mc-toast-visible{opacity:1;transform:translate3d(-50%,0,0);}',

            /* Logo de studio : contenu dans la vignette, jamais recadré. */
            '.mc-row .mc-tile-logo{max-width:82%;max-height:74%;object-fit:contain;',
            'display:block;opacity:0;transition:opacity .35s var(--mc-ease);}',
            '.mc-row .mc-tile-logo.mc-ready{opacity:1;}',

            /* Silhouettes d attente : la pulsation ne touche que l opacité, seule
               animation qu un téléviseur encaisse sans broncher. */
            '@keyframes mc-pulse{0%,100%{opacity:.45;}50%{opacity:.9;}}',
            '.mc-row .mc-skeleton .cardPadder{animation:mc-pulse 1.4s ease-in-out infinite;}',

            '.mc-row .mc-empty{padding:0 var(--mc-side-padding) 1em;opacity:.6;font-size:.85em;}',

            /* Seule règle hors de notre arbre : elle vise les sections de Jellyfin et
               doit primer sur le `display` du thème. */
            '.mc-hidden-native{display:none!important;}',

            /* ------------------------------------------------------------------
               Panneau de personnalisation.

               Il ne réutilise aucun composant de jellyfin-web : `dialogHelper` et
               `emby-checkbox` attendent d'être enregistrés par le client, ce qui n'est
               garanti sur aucune page. Tout est donc en HTML nu, stylé ici.
               ------------------------------------------------------------------ */
            /* Le bouton règle tout l'accueil : à droite de l'en-tête, pas collé au titre d'une
               rangée. Montré au survol de la rangée et au clavier ; toujours là au doigt, et
               quand il est le seul accès. Zone tactile d'au moins 44 px : un cadre déborde. */
            '.mc-row .mc-row-header{display:flex;align-items:center;}',
            '.mc-prefs-open{position:relative;display:inline-flex;align-items:center;flex:0 0 auto;',
            'margin:0 var(--mc-side-padding) 0 auto;border:1px solid rgba(255,255,255,.75);',
            'background:transparent;color:#fff;cursor:pointer;font:inherit;font-size:.85em;',
            'line-height:1;padding:.45em .9em;border-radius:999px;',
            'opacity:0;transition:opacity var(--mc-dur) var(--mc-ease);}',
            '.mc-prefs-open svg{margin-right:.45em;}',
            '.mc-prefs-open::after{content:"";position:absolute;left:-12px;right:-12px;top:-12px;bottom:-12px;}',
            '.mc-row:hover .mc-prefs-open,.mc-row.mc-prefs-only .mc-prefs-open{opacity:1;}',
            '.mc-row.mc-on-light .mc-prefs-open{color:#111;border-color:rgba(0,0,0,.6);}',
            '.mc-row .mc-prefs-open:hover,.mc-row .mc-prefs-open:focus{opacity:1;}',
            '.mc-row.mc-prefs-only .sectionTitle{opacity:.6;font-size:1em;}',
            '.mc-prefs-open:focus{outline:2px solid var(--mc-accent-text);outline-offset:2px;}',
            /* Panneau refermé au doigt ou à la souris : le bouton reprend le focus, sans cadre. */
            '.mc-prefs-open:focus:not(:focus-visible){outline:none;}',
            /* Pas de `gap` (Tizen) : des marges. */
            '.mc-row .mc-prefs-tile{flex:0 0 auto;align-self:center;width:var(--mc-poster-width,10em);',
            'margin:0 0 0 1em;padding:1em .6em;border:0;border-radius:8px;cursor:pointer;',
            'background:rgba(255,255,255,.08);color:#fff;font:inherit;text-align:center;line-height:1.3;}',
            '.mc-row .mc-prefs-tile-icon{display:block;font-size:2.4em;margin-bottom:.3em;opacity:.8;}',
            /* Le libellé passe à la ligne dans la tuile (sinon il sort du contour). */
            '.mc-row .mc-prefs-tile{box-sizing:border-box;white-space:normal;overflow-wrap:break-word;}',
            '.mc-row .mc-prefs-tile-label{display:block;white-space:normal;overflow-wrap:break-word;}',
            '.mc-row .mc-prefs-tile:focus{outline:3px solid #fff;outline-offset:2px;',
            'background:rgba(255,255,255,.18);}',

            /* Même langage visuel que la fenêtre de demande à Seerr : voile bleu nuit flouté, carte en
               dégradé, en-tête teinté par l'accent, cartes de réglage, pied à trois boutons. */
            '.mc-prefs-backdrop{position:fixed;left:0;right:0;top:0;bottom:0;z-index:10000;box-sizing:border-box;',
            'background:rgba(0,10,20,.85);display:flex;align-items:center;justify-content:center;',
            '-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);padding:1em;}',
            '.layout-tv .mc-prefs-backdrop{-webkit-backdrop-filter:none;backdrop-filter:none;}',
            '.mc-prefs{display:flex;flex-direction:column;box-sizing:border-box;color:#e2e8f0;border-radius:16px;',
            'width:100%;max-width:560px;max-height:88vh;overflow:hidden;',
            'background:linear-gradient(145deg,#1e293b 0%,#0f172a 100%);border:1px solid rgba(148,163,184,.1);',
            'box-shadow:0 25px 80px rgba(0,0,0,.8),0 0 0 1px rgba(148,163,184,.05);}',
            /* Télé : en rem, 560px n'en valaient que 20 sur la Freebox et les noms ne tenaient pas sur une ligne. */
            '.layout-tv .mc-prefs{max-width:34rem;}',
            '.mc-prefs:focus{outline:none;}',
            '.mc-prefs-head{flex:0 0 auto;box-sizing:border-box;padding:20px 24px;padding:20px min(24px,5vw);',
            'background:linear-gradient(rgba(0,0,0,.8),rgba(0,0,0,.8)),var(--mc-accent);}',
            '.mc-prefs h2{margin:0 0 6px;font-size:1.8rem;font-weight:700;line-height:1.2;color:var(--mc-accent-text);}',
            '.mc-prefs .mc-prefs-hint{margin:0;font-size:.9rem;line-height:1.4;color:rgba(255,255,255,.85);}',
            '.mc-prefs-body{flex:1 1 auto;overflow-y:auto;padding:16px 24px;padding:16px min(24px,5vw);}',
            '.mc-prefs h3{margin:18px 0 8px;font-size:.75rem;font-weight:700;letter-spacing:.5px;',
            'text-transform:uppercase;color:#94a3b8;}',
            '.mc-prefs h3:first-child{margin-top:0;}',
            '.mc-prefs ul{list-style:none;margin:0;padding:0;}',
            /* Une carte par rangée et par réglage, comme une saison dans la fenêtre Seerr. */
            '.mc-prefs li,.mc-prefs .mc-prefs-field{box-sizing:border-box;border-radius:12px;',
            'background:rgba(30,41,59,.4);border:1px solid rgba(51,65,85,.3);}',
            '.mc-prefs li{display:flex;align-items:center;margin-bottom:4px;padding:8px 12px;}',
            '.mc-prefs .mc-prefs-field{margin-bottom:8px;padding:12px 16px;}',
            '.mc-prefs li label,.mc-prefs .mc-prefs-switch{flex:1 1 auto;display:flex;align-items:center;cursor:pointer;',
            'min-width:0;}',
            /* Le nom passe à la ligne au lieu d'être coupé : « Jellyfin — Mes médias (… » ne se distinguait plus. */
            '.mc-prefs li label span{min-width:0;overflow-wrap:break-word;font-weight:600;}',
            '.mc-prefs .mc-prefs-switch span{font-weight:600;}',
            '.mc-prefs-field-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;',
            'font-weight:600;}',
            '.mc-prefs-field-head output{color:#94a3b8;font-weight:500;}',
            /* Interrupteur : celui de la fenêtre Seerr, anneau clair éteint pour rester visible. */
            '.mc-prefs-toggle{-webkit-appearance:none;appearance:none;position:relative;box-sizing:border-box;',
            'flex:0 0 auto;width:40px;min-width:40px;height:22px;margin:0 12px 0 0;border:0;border-radius:999px;',
            'cursor:pointer;background:rgba(71,85,105,.6);box-shadow:inset 0 0 0 2px #94a3b8;',
            'transition:background-color .2s ease;}',
            '.mc-prefs-toggle::before{content:"";position:absolute;top:2px;left:2px;width:18px;height:18px;',
            'border-radius:50%;background:#fff;transition:transform .2s ease;}',
            '.mc-prefs-toggle:checked{background:var(--mc-accent);box-shadow:none;}',
            '.mc-prefs-toggle:checked::before{transform:translateX(18px);}',
            '.mc-prefs-toggle:disabled{opacity:.4;cursor:default;}',
            '.mc-prefs .mc-prefs-move{flex:0 0 auto;margin-left:6px;width:40px;height:34px;padding:0;',
            'border:1px solid rgba(148,163,184,.2);border-radius:8px;background:rgba(71,85,105,.8);color:#e2e8f0;',
            'cursor:pointer;font-size:.8rem;line-height:1;}',
            '.mc-prefs .mc-prefs-move:hover:not([disabled]){background:rgba(71,85,105,1);}',
            '.mc-prefs .mc-prefs-move[disabled]{opacity:.3;cursor:default;}',
            /* Pas de `gap` (Tizen) : des marges. */
            '.mc-prefs-swatches{display:flex;flex-wrap:wrap;align-items:center;}',
            '.mc-prefs-swatch{position:relative;box-sizing:border-box;flex:0 0 auto;width:34px;height:34px;',
            'margin:0 12px 8px 0;padding:0;border:0;border-radius:50%;cursor:pointer;font:inherit;',
            'box-shadow:inset 0 0 0 2px rgba(255,255,255,.25);}',
            '.mc-prefs-swatch[aria-pressed="true"]{box-shadow:0 0 0 2px #0f172a,0 0 0 4px #fff;}',
            '.mc-prefs-swatch[aria-pressed="true"]::after{content:"\\2713";position:absolute;left:0;right:0;top:0;',
            'bottom:0;line-height:34px;text-align:center;font-weight:700;}',
            '.mc-prefs .mc-prefs-swatches input[type=color]{width:34px;height:34px;margin:0 0 8px;padding:0;',
            'border:0;border-radius:50%;background:transparent;cursor:pointer;}',
            '.layout-tv .mc-prefs .mc-prefs-swatches input[type=color]{display:none;}',
            '.mc-prefs input[type=range]{display:block;width:100%;margin:0;accent-color:var(--mc-accent);}',
            '.mc-prefs-foot{flex:0 0 auto;display:flex;flex-wrap:wrap;justify-content:flex-end;padding:16px 24px;',
            'padding:16px min(24px,5vw);background:rgba(15,23,42,.3);border-top:1px solid rgba(51,65,85,.3);}',
            '.mc-prefs-foot button{min-width:100px;margin:4px 0 4px 12px;padding:12px 20px;border-radius:8px;',
            'font:inherit;font-size:.875rem;font-weight:600;cursor:pointer;color:#e2e8f0;',
            'background:rgba(71,85,105,.8);border:1px solid rgba(148,163,184,.2);}',
            '.mc-prefs-foot button:hover{background:rgba(71,85,105,1);}',
            '.mc-prefs-foot .mc-prefs-reset{margin-left:0;margin-right:auto;}',
            '.mc-prefs-foot .mc-prefs-reset.mc-prefs-confirm{background:#b91c1c;color:#fff;}',
            '.mc-prefs-empty{display:block;font-size:.8em;font-weight:400;color:#94a3b8;}',
            // Vide, l'avertissement ne prend aucune place ; rempli, il tient sa ligne au-dessus des boutons.
            '.mc-prefs .mc-prefs-warning{flex:1 0 100%;margin:0;text-align:right;font-size:.9rem;color:#fbbf24;}',
            '.mc-prefs .mc-prefs-warning:not(:empty){margin-bottom:8px;}',
            '.mc-prefs-foot .mc-prefs-save{background:var(--mc-accent);color:var(--mc-on-accent);',
            'border-color:transparent;box-shadow:0 4px 12px rgba(0,0,0,.3);}',
            '.mc-prefs-foot .mc-prefs-save:hover{background:var(--mc-accent);box-shadow:inset 0 0 0 999px rgba(0,0,0,.18),0 4px 12px rgba(0,0,0,.3);}',
            /* Téléphone : les boutons du pied ne s'imposent plus 100 px chacun, l'en-tête se resserre. */
            '@media (max-width:480px){',
            '.mc-prefs-foot{padding:10px 12px;}',
            '.mc-prefs-foot button{min-width:0;margin-left:8px;padding:12px;}',
            '.mc-prefs-head{padding:14px 16px;}',
            '.mc-prefs h2{font-size:1.4rem;}}',
            '.mc-prefs button:focus,.mc-prefs input:focus{outline:2px solid var(--mc-accent-text);outline-offset:2px;}',
            /* Après un clic ou un appui, pas de cadre qui reste. Deux règles : un moteur sans
               :focus-visible écarte la règle entière et garde le cadre. */
            '.mc-prefs button:focus:not(:focus-visible),.mc-prefs input:focus:not(:focus-visible){outline:none;}',
            /* À la télécommande, le réglage sélectionné doit se voir de loin : cadre blanc épais
               (règle plus bas) et carte du réglage éclairée. Mesuré sur une TV Samsung : le trait
               bleu d'un pixel du navigateur ne se voyait pas, et le cadre violet d'« Enregistrer »
               se fondait dans son fond violet. */
            '.layout-tv .mc-prefs li:focus-within,.layout-tv .mc-prefs .mc-prefs-field:focus-within{',
            'background:rgba(255,255,255,.12);}',
            /* TV : html.layout-tv met 1rem à 20 px, le minimum de Jellyfin pour une télévision
               (fonts.scss). Les petits textes de la fenêtre de demande montent à 1rem, et une saison
               verrouillée reste lisible (le contraste à .6 tombait vers 3:1). */
            '.layout-tv .mc-seerr-season-year,.layout-tv .mc-seerr-season-episodes,',
            '.layout-tv .mc-seerr-season-state,.layout-tv .mc-seerr-link,.layout-tv .mc-seerr-foot button{font-size:1rem;}',
            '.layout-tv .mc-seerr-dialog .mc-seerr-message,.layout-tv .mc-seerr-dialog .mc-seerr-note{font-size:1rem;}',
            '.layout-tv .mc-seerr-season.mc-seerr-season-locked{opacity:.8;}',
            /* « Mes rangées » aussi : aide, sous-titres, mention sous une rangée et pied à 1rem. */
            '.layout-tv .mc-prefs .mc-prefs-hint,.layout-tv .mc-prefs h3,.layout-tv .mc-prefs .mc-prefs-empty,',
            '.layout-tv .mc-prefs .mc-prefs-foot button,.layout-tv .mc-prefs .mc-prefs-warning{font-size:1rem;}',
            /* La pastille sélectionnée se distinguait mal de la pastille choisie : elle grossit. */
            '.layout-tv .mc-prefs .mc-prefs-swatch:focus{transform:scale(1.25);}',
            // Le panneau qui défile jusqu'à elle lui garde la place de grossir : sinon son bas était rogné.
            '.layout-tv .mc-prefs-body{scroll-padding:16px 0;}',
            '.layout-tv .mc-seerr-season.mc-seerr-season-locked:focus{outline:3px solid #fff;outline-offset:2px;}',
            /* Liste à nous à la télécommande : la liste d'Android est blanche et ne se colore pas. */
            '.layout-tv .mc-seerr-field select{display:none;}',
            '.mc-seerr-choice{position:relative;box-sizing:border-box;width:100%;padding:12px 40px 12px 16px;',
            'text-align:left;font:inherit;color:#e2e8f0;background:#0f172a;border:1px solid rgba(71,85,105,.8);',
            'border-radius:8px;cursor:pointer;}',
            '.mc-seerr-choice[disabled]{opacity:.6;cursor:default;}',
            '.mc-seerr-choice::after{content:"";position:absolute;right:16px;top:50%;margin-top:-3px;',
            'border:6px solid transparent;border-top-color:#94a3b8;border-bottom:0;}',
            '.mc-seerr-choices{margin-top:4px;max-height:40vh;overflow-y:auto;background:#0f172a;',
            'border:1px solid rgba(71,85,105,.8);border-radius:8px;}',
            '.mc-seerr-choices[hidden]{display:none;}',
            '.mc-seerr-opt{display:block;box-sizing:border-box;width:100%;margin:0;padding:12px 16px;border:0;',
            'text-align:left;font:inherit;color:#e2e8f0;background:transparent;cursor:pointer;}',
            '.mc-seerr-opt[aria-selected="true"]{background:var(--mc-accent);color:var(--mc-on-accent);}',
            '.layout-tv .mc-prefs input:focus,.layout-tv .mc-prefs button:focus,',
            '.layout-tv .mc-seerr-dialog input:focus,.layout-tv .mc-seerr-dialog select:focus,',
            '.layout-tv .mc-seerr-dialog button:focus{outline:3px solid #fff!important;outline-offset:2px;}',
            /* Focus d'une option : fond clair, texte sombre (le plus net à 3 m), choisie ou non ; la coche dit le choix. */
            '.layout-tv .mc-seerr-dialog .mc-seerr-opt:focus{outline:0!important;background:#f8fafc;color:#0f172a;font-weight:600;}',
            '.layout-tv .mc-seerr-opt[aria-selected="true"]::before{content:"\\2713\\00a0";}',
            '.layout-tv .mc-seerr-overview[tabindex]:focus{outline:3px solid #fff;outline-offset:4px;}',

            /* Flèches de défilement : confort souris, masquées au clavier et au tactile. */
            '.mc-row .mc-arrow{position:absolute;top:0;bottom:0;width:3.2vw;min-width:34px;max-width:72px;',
            'border:0;cursor:pointer;background:var(--mc-scrim);color:#fff;font-size:1.5em;line-height:1;',
            'opacity:0;transition:opacity var(--mc-dur) var(--mc-ease),transform var(--mc-dur) var(--mc-ease);',
            'z-index:3;}',
            /* Fondu seul, sans glissement : décalée de 6 px vers l'extérieur au repos, la
               flèche « suivant » dépassait du bord de la page, invisible mais comptée dans
               sa largeur défilable — 6 px de défilement horizontal sur tout thème qui ne le
               masque pas, comme le fait `body{overflow-x:hidden}` de jellyfin-web. */
            '.mc-row .mc-arrow-prev{left:0;}',
            '.mc-row .mc-arrow-next{right:0;}',
            '.mc-row .mc-strip-wrap:hover .mc-arrow{opacity:1;transform:translate3d(0,0,0);}',
            '.mc-row .mc-arrow:disabled{opacity:0!important;pointer-events:none;}',

            /* Repli clavier : jellyfin-web ne stylise le focus que sur les cartes
               marquées `show-focus`, posées uniquement en mode téléviseur. */
            '.mc-row .card:focus{outline:none;}',
            '.mc-row .card:not(.show-focus):focus .cardScalable{outline:3px solid var(--mc-accent-text);outline-offset:3px;}',
            '.mc-row .card:not(.show-focus):focus:not(:focus-visible) .cardScalable{outline:none;}',

            /* Fond clair, détecté en JS sur la couleur réelle de la page : les blancs
               translucides du chiffre y sont invisibles, tout passe en sombre. */
            '.mc-row.mc-on-light{',
            /* Sur fond clair, le gris du contour disparaitrait : il fonce. */
            '--mc-rank-stroke:hsl(214,13%,62%);',
            '--mc-scrim:rgba(0,0,0,.55);',
            '}',

            '@media (hover:none){.mc-row .mc-arrow{display:none;}.mc-row .mc-seerr-zone,.mc-row .mc-prefs-open{opacity:1;}}',

            '@media (prefers-reduced-motion:reduce){',
            '.verticalSection.mc-row,.mc-row .mc-skeleton .cardPadder{animation:none;}',
            '.mc-row .mc-rank-glyph,.mc-row .mc-tile-logo,.mc-row .mc-seerr,.mc-row .mc-seerr-zone,.mc-toast{',
            'transition:none;}',
            '.mc-row .mc-seerr-spinner{animation:none;}',
            '.mc-row .mc-strip{scroll-behavior:auto;}',
            '}',

            '@media (prefers-contrast:more){',
            '.mc-row{--mc-rank-stroke:hsl(214,13%,58%);}',
            '}'
        ].join('');
    }

    // ------------------------------------------------------------------
    // Cartes
    // ------------------------------------------------------------------

    /**
     * Classes que jellyfin-web pose sur ses propres cartes selon la plateforme.
     *
     * `card-hoverable` porte l'effet de survol du bureau, `show-focus` le cadre de
     * focus du mode téléviseur. Les reprendre telles quelles est ce qui fait que nos
     * cartes réagissent exactement comme leurs voisines — y compris sous un thème,
     * ElegantFin stylant `.card-hoverable:hover .cardScalable`.
     */
    function layoutCardClass() {
        if (isTvLayout()) {
            return ' show-focus';
        }

        return layoutFlags().indexOf('layout-mobile') !== -1 ? '' : ' card-hoverable';
    }

    function layoutFlags() {
        return document.documentElement.className + ' ' + (document.body ? document.body.className : '');
    }

    function isTvLayout() {
        return layoutFlags().indexOf('layout-tv') !== -1;
    }

    /**
     * Repère que jellyfin-web pose sur ses bandes en mode téléviseur.
     *
     * C'est lui qui fixe la largeur des affiches sur TV (`card.scss` :
     * `.itemsContainer-tv > .overflowPortraitCard`). Sans lui, nos cartes prenaient la largeur du
     * bureau : sans thème, à 1920 de large, 176 px contre 276 pour les rangées natives.
     */
    function tvStripClass() {
        return isTvLayout() ? ' itemsContainer-tv' : '';
    }

    /**
     * Prépare une URL destinée à `url('…')` dans un attribut `style` : guillemets et
     * parenthèses y refermeraient la fonction CSS.
     */
    function cssUrl(value) {
        return String(value == null ? '' : value).replace(/["'()\\]/g, encodeURIComponent);
    }

    /**
     * Carte au format natif de Jellyfin.
     *
     * Le balisage reproduit celui de `cardBuilder.buildCard` : mêmes classes, même
     * imbrication. C'est la seule façon d'obtenir exactement la taille, les marges et
     * la typographie des rangées natives — elles sont pilotées par `.card`,
     * `.overflowPortraitCard` et `.cardText`, que jellyfin-web dimensionne et que les
     * thèmes redéfinissent. Une géométrie réinventée ici finirait par diverger.
     *
     * L'affiche est un fond CSS et non une balise `img`, comme chez Jellyfin :
     * `.cardImageContainer` est déjà en `background-size:cover`, et le rapport
     * hauteur/largeur vient de `.cardPadder`, pas de l'image.
     */
    function nativeCard(opts) {
        var shape = opts.shape || 'overflowPortrait';
        var label = opts.ariaLabel || opts.name || '';
        var imageClasses = 'cardImageContainer cardContent' + (opts.contain ? '' : ' coveredImage');
        var style = opts.imageUrl
            ? ' data-mc-bg="' + escapeHtml(cssUrl(opts.imageUrl)) + '"'
            : '';

        var inner = opts.inner || '';

        if (!inner && !opts.imageUrl && opts.name) {
            inner = '<div class="cardText cardDefaultText">' + escapeHtml(opts.name) + '</div>';
        }

        // La décoration s'ajoute toujours, sans jamais tenir lieu de contenu : le voile
        // d'une carte classée ne doit pas empêcher le repli textuel quand l'affiche
        // manque, ni s'ajouter au logo d'un studio comme un second libellé.
        inner += opts.decoration || '';

        // À la télécommande, c'est la CARTE qui prend le focus, comme les cartes natives :
        // Jellyfin et les thèmes ne dessinent le cadre de sélection que sur `.card:focus`.
        // Mesuré sur une TV Samsung, le focus posé sur le lien intérieur ne montrait rien.
        // Le lien sort alors du parcours ; OK sur la carte l'ouvre (voir wireTvCards()).
        // Un titre absent n'a pas de lien mais peut porter le bouton de demande à Seerr : la
        // carte prend alors le focus de la même façon, et OK actionne le bouton (voir
        // wireCardLinks()). Mesuré sur une box Android TV et une TV Samsung : posé seul sur
        // l'affiche, ce petit bouton attrapait le focus en descendant depuis la rangée du
        // dessus, à la place de la carte.
        var tvStop = (!!opts.href || !!opts.tvAction) && layoutCardClass() === ' show-focus';

        var body = opts.href
            ? '<a href="' + escapeHtml(opts.href) + '" data-action="link" class="' + imageClasses
                + ' itemAction"' + style + ' aria-label="' + escapeHtml(label) + '"'
                + (tvStop ? ' tabindex="-1"' : '') + '>' + inner + '</a>'
            : '<div class="' + imageClasses + '"' + style + '>' + inner + '</div>';

        // Une seconde ligne vide plutôt qu'absente : deux cartes voisines dont l'une
        // porte une année et l'autre non finiraient sinon à des hauteurs différentes.
        var footer = opts.showText === false
            ? ''
            : '<div class="cardFooter cardFooter-transparent">'
                + '<div class="cardText cardTextCentered cardText-first"><bdi>'
                + escapeHtml(opts.name || '') + '</bdi></div>'
                + '<div class="cardText cardTextCentered cardText-secondary"><bdi>'
                + (opts.secondary ? escapeHtml(opts.secondary) : '&#160;') + '</bdi></div>'
                + '</div>';

        var scalable = '<div class="cardScalable">'
            + '<div class="cardPadder cardPadder-' + shape + '"></div>'
            + body
            + (opts.overlay || '')
            + '</div>';

        // `beside` place un element en frere de l'affiche, dans une ligne flex : c'est la
        // geometrie des rangees classees, ou le chiffre occupe sa propre colonne.
        //
        // Le libelle entre dans la colonne de l'affiche, pas sous la carte entiere : la
        // carte etant elargie par le chiffre, un libelle centre sur elle se retrouverait
        // decale, a cheval sur le chiffre.
        var inlineStyle = '';

        if (opts.beside) {
            scalable = '<div class="mc-rank-row">' + opts.beside
                + '<div class="mc-rank-col">' + scalable + footer + '</div></div>';
            footer = '';

            // La largeur est posée EN LIGNE, et pas par une règle de notre feuille.
            //
            // Une carte classée doit s'élargir pour loger son chiffre. Or les thèmes posent
            // `width: var(--cardWidth) !important` sur `.card`, et il suffit qu'un thème le
            // fasse depuis un sélecteur un peu plus spécifique que le nôtre pour qu'il
            // l'emporte : la carte reste alors à la largeur d'une affiche pendant que son
            // contenu en réclame le double. L'affiche déborde de sa carte, la carte suivante
            // est peinte par-dessus, et il ne reste qu'une lamelle de chaque affiche —
            // mesuré sur un serveur réel : carte de 200 px pour un contenu de 430.
            //
            // Un style en ligne marqué `!important` prime sur TOUTE feuille de style de la
            // page, quelle que soit sa spécificité. C'est la seule façon de ne pas dépendre
            // de ce qu'un thème présent ou futur voudra imposer.
            // `box-sizing` est imposé en même temps que la largeur, et pas par hasard :
            // la valeur calculée est une largeur de CONTENU. Sous `border-box`, le padding
            // de `.card` la rognerait par l'intérieur, et l'affiche ressortirait de sa
            // carte de la valeur de ce padding — le défaut qu'on vient de corriger, en
            // plus petit. ElegantFin déclare bien `content-box`, mais rien ne dit que le
            // thème suivant le fera.
            // `border-box` : la valeur posée est la largeur EXTÉRIEURE de la carte. Elle
            // vaut la place du chiffre et de l'affiche, plus l'habillage mesuré — padding de
            // la carte et marges de son `.cardBox`. Sans ce dernier terme, le contenu
            // dépassait de la carte et la voisine venait le recouvrir : c'est ce qui rognait
            // les affiches sur leur droite.
            inlineStyle = ' style="box-sizing:border-box !important;'
                + 'width:calc(var(--mc-poster-width) * '
                + (opts.besideFactor || rankCardFactor(1, rankScale))
                + ' + var(--mc-card-chrome, 0px)) !important"';
        }

        return '<div class="card ' + shape + 'Card' + layoutCardClass() + ' card-withuserdata'
            + (opts.cardClass ? ' ' + opts.cardClass : '') + (tvStop ? ' focusable' : '') + '"'
            + (tvStop ? ' tabindex="0" aria-label="' + escapeHtml(label) + '"' : '')
            + (opts.ariaHidden ? ' aria-hidden="true"' : ' role="listitem"')
            + (opts.itemId ? ' data-id="' + escapeHtml(opts.itemId) + '"' : '')
            + (opts.serverId ? ' data-serverid="' + escapeHtml(opts.serverId) + '"' : '')
            + (opts.itemType ? ' data-type="' + escapeHtml(opts.itemType) + '"' : '')
            + ' data-isfolder="' + (opts.isFolder ? 'true' : 'false') + '"'
            + inlineStyle + '>'
            + '<div class="cardBox' + (footer ? ' cardBox-bottompadded' : '') + '">'
            + scalable
            + footer
            + '</div></div>';
    }

    /**
     * Chiffre du rang, dessiné en SVG.
     *
     * Un `-webkit-text-stroke` sur du texte HTML donnait un contour d'épaisseur fixe en
     * pixels : il rongeait la hampe du « 1 », resserrait le « 10 », et ne suivait pas
     * la taille de la carte, qui varie d'un facteur quatre entre un téléphone et un
     * téléviseur. Le SVG porte son propre repère : une seule règle CSS et le glyphe
     * garde exactement les mêmes proportions partout.
     *
     * Le repere est resserre sur le glyphe. Un viewBox de 128 unites de haut, hauteur
     * d'em habituelle, laisse pres de quarante pour cent de vide au-dessus des capitales
     * et sous la ligne de base : le chiffre ne remplissait alors jamais la hauteur qu'on
     * lui donnait, et paraissait deux fois plus petit que demande.
     *
     * La largeur du repère suit le nombre de chiffres, pour que « 1 » et « 10 »
     * occupent la même hauteur sans que le second soit comprimé.
     */
    /**
     * Largeur du repère SVG du chiffre, en unités de ce repère.
     *
     * Le repère est resserré sur le glyphe : sa hauteur vaut 84, sa largeur suit le nombre
     * de chiffres. C'est de ce rapport que découle toute la largeur de la carte.
     */
    function rankViewBoxWidth(rank) {
        return 8 + String(rank).length * 62;
    }

    // Hauteur des chiffres, au-dessus de la ligne de base, dans la police du PC où le rendu
    // a été validé (Noto Sans graissé à 900, corps 108) : 79 unités du repère.
    var RANK_DIGIT_ASCENT = 79;
    var rankFontCache = null;

    /**
     * Corps du chiffre, ramené à la hauteur validée quand la police de l'appareil dessine
     * ses chiffres plus haut.
     *
     * Le repère du chiffre est resserré sur la hauteur des chiffres du PC. Une télévision
     * Samsung (Tizen 9) n'a pas Noto Sans et retombe sur sa propre police, dont les chiffres
     * montent à 84 unités : mesuré sur la TV, le haut du chiffre dépassait alors l'affiche
     * d'une vingtaine de pixels et venait mordre sur le titre de la rangée. On mesure donc
     * la police réellement utilisée, et on ne fait jamais que réduire.
     */
    function rankFontSize() {
        if (rankFontCache !== null) {
            return rankFontCache;
        }

        rankFontCache = 108;

        try {
            var context = document.createElement('canvas').getContext('2d');
            context.font = '900 108px "Noto Sans",-apple-system,BlinkMacSystemFont,'
                + '"Segoe UI",Roboto,Helvetica,Arial,sans-serif';
            var ascent = context.measureText('0123456789').actualBoundingBoxAscent;

            if (ascent > RANK_DIGIT_ASCENT + 1) {
                rankFontCache = Math.round(108 * RANK_DIGIT_ASCENT / ascent * 10) / 10;
            }
        } catch (error) {
            // Sans mesure possible, le corps d'origine.
        }

        return rankFontCache;
    }

    /**
     * Largeur d'une carte classée, en multiples de la largeur d'affiche.
     *
     * Elle est CALCULÉE, et non laissée à `width: auto`. Le navigateur doit alors deviner
     * la largeur « max-content » de la carte, et la marge négative du chiffre le trompe :
     * mesuré sur un serveur réel, il proposait 342 px pour un contenu qui en réclamait 433,
     * et l'affiche se retrouvait rognée de 91 px sur sa droite par la carte suivante.
     *
     * Les trois termes sont pourtant connus : le chiffre, haut d'une affiche entière donc
     * large de `1,5 × largeurDuRepère / 84` ; le chevauchement, qui retire 0,46 ; et
     * l'affiche elle-même, soit 1.
     */
    function rankCardFactor(rank, scale) {
        var s = scale || DEFAULT_RANK_SCALE;
        return Math.round((s * (1.5 * (rankViewBoxWidth(rank) / 84) - 0.46) + 1) * 1000) / 1000;
    }

    function rankBadge(rank) {
        var text = String(rank);
        var width = rankViewBoxWidth(rank);

        return '<svg class="mc-rank" viewBox="0 30 ' + width + ' 84" aria-hidden="true"'
            + ' focusable="false" preserveAspectRatio="xMaxYMax meet">'
            + '<text class="mc-rank-glyph" x="' + (width / 2) + '" y="110" text-anchor="middle">'
            + text + '</text></svg>';
    }

    function buildRankedCard(entry) {
        var item = entry.Item;
        var inLibrary = !!item;
        var name = (inLibrary ? item.Name : entry.Name) || '';
        var year = (inLibrary ? item.ProductionYear : entry.ProductionYear) || entry.ProductionYear;

        return nativeCard({
            name: name,
            // Un titre que la source externe classe mais que le serveur n'a pas : la
            // seconde ligne le dit, plutôt qu'un lien mort ou une carte muette.
            secondary: inLibrary ? (year ? String(year) : '') : t('rank.absent'),
            imageUrl: inLibrary ? imageUrl(item, 'Primary', 400) : posterUrl(entry.PosterUrl),
            href: inLibrary ? routeUrl(item) : null,
            itemId: inLibrary ? item.Id : null,
            serverId: inLibrary ? (item.ServerId || serverId()) : null,
            itemType: inLibrary ? item.Type : null,
            isFolder: inLibrary && item.IsFolder,
            ariaLabel: t('rank.aria', [entry.Rank, name]) + (year ? ' (' + year + ')' : '')
                + (inLibrary ? '' : t('rank.absentSuffix')),
            cardClass: 'mc-ranked' + (inLibrary ? '' : ' mc-unavailable'),
            overlay: inLibrary ? '' : seerrButton(entry),
            // Sans bouton Seerr, un titre absent reste atteignable : OK n'y fait rien (voir wireCardLinks()),
            // mais la liste ne saute plus la carte.
            tvAction: !inLibrary,
            beside: rankBadge(entry.Rank),
            besideFactor: rankCardFactor(entry.Rank, rankScale)
        });
    }

    /**
     * Carte de studio : format paysage, logo contenu et non recadré — c'est ce que
     * fait Jellyfin pour ses propres vignettes de chaîne.
     */
    function buildTileCard(entry) {
        var item = entry.Item;
        var name = entry.Name || (item && item.Name) || '';
        var logo = item ? (imageUrl(item, 'Logo', 400) || imageUrl(item, 'Thumb', 400)) : null;

        // Le décompte n'est pas affiché : il agrège toutes les variantes du studio,
        // alors que le lien ne mène qu'à l'une d'elles. Il sert au classement.
        return nativeCard({
            shape: 'overflowBackdrop',
            name: name,
            contain: true,
            inner: logo
                ? '<img class="mc-tile-logo" loading="lazy" alt="" src="' + escapeHtml(logo) + '">'
                : '<div class="cardText cardDefaultText">' + escapeHtml(name) + '</div>',
            href: item ? routeUrl(item) : null,
            itemId: item ? item.Id : null,
            serverId: item ? (item.ServerId || serverId()) : null,
            itemType: item ? item.Type : null,
            isFolder: !!(item && item.IsFolder),
            cardClass: 'mc-tile'
        });
    }

    // `latest` : le dernier épisode ajouté (« De retour »), dit à la place de l'année.
    function buildPlainCard(item, latest) {
        var episode = latest && latest.SeasonNumber != null && latest.EpisodeNumber != null
            ? t('card.episode', [latest.SeasonNumber, latest.EpisodeNumber])
            : '';

        return nativeCard({
            name: item.Name || '',
            secondary: episode || (item.ProductionYear ? String(item.ProductionYear) : ''),
            imageUrl: imageUrl(item, 'Primary', 400),
            href: routeUrl(item),
            itemId: item.Id,
            serverId: item.ServerId || serverId(),
            itemType: item.Type,
            isFolder: item.IsFolder
        });
    }

    /**
     * Bande jumelle portant une seule affiche non classée, invisible.
     *
     * Elle sert d'étalon à `measurePosterWidth`. Les classes reprennent celles de la
     * vraie bande — `itemsContainer` et `scrollX` — parce que ce sont elles que les
     * thèmes visent : ElegantFin pose son retrait sur `.scrollX`, et une règle du
     * genre `.itemsContainer .card{width:…}` doit mordre ici exactement comme sur une
     * carte native. Un étalon soustrait aux règles du thème mentirait.
     */
    function probeStrip() {
        return '<div class="mc-probe-strip itemsContainer scrollX' + tvStripClass() + '" aria-hidden="true">'
            + nativeCard({ name: '', ariaHidden: true, cardClass: 'mc-probe' })
            + '</div>';
    }

    // ------------------------------------------------------------------
    // Demandes à Seerr
    // ------------------------------------------------------------------

    /**
     * États du bouton, repris de Jellyfin Enhanced : mêmes libellés, mêmes couleurs, mêmes
     * icônes, pour qu'un serveur qui l'utilise retrouve le même bouton au même geste.
     *
     * `tone` choisit la couleur et `icon` l'icône Material que jellyfin-web fournit déjà.
     * `acts` dit pour quels types le bouton agit : un film se demande d'un clic, une série
     * ouvre le choix des saisons. « En attente d'approbation » n'agit pas : le serveur ne
     * l'annonce, pour une série, que lorsqu'il ne reste plus aucune saison à demander. Une
     * erreur marquée `retry` rend la main au bout de SEERR_RETRY_DELAY ; les autres
     * persistent, puisqu'un nouvel essai échouerait de la même façon.
     */
    var SEERR_STATES = {
        loading: { label: '', tone: 'request' },
        request: { label: 'state.request', tone: 'request', icon: 'file_download', acts: 'movie tv' },
        'request-more': { label: 'state.request-more', tone: 'request', icon: 'file_download', acts: 'tv' },
        'request-missing': { label: 'state.request-missing', tone: 'partial', icon: 'file_download', acts: 'tv' },
        sending: { label: 'state.sending', tone: 'request', spinner: true },
        // `told` : l'état se dit aussi sous l'affiche ; `short` : libellé qui tient sur une carte.
        pending: { label: 'state.pending', short: 'state.pendingShort', tone: 'pending', icon: 'pending', told: true },
        requested: { label: 'state.requested', tone: 'pending', icon: 'schedule', told: true },
        processing: { label: 'state.processing', tone: 'processing', spinner: true, told: true },
        partial: { label: 'state.partial', tone: 'partial', icon: 'task_alt', told: true },
        available: { label: 'state.available', tone: 'available', icon: 'download_done', told: true },
        blocked: { label: 'state.blocked', tone: 'blocked', icon: 'cancel', told: true },
        offline: { label: 'state.offline', tone: 'error', icon: 'cloud_off', retry: true },
        error: { label: 'state.error', tone: 'error', icon: 'error', retry: true },
        'user-not-found': {
            label: 'state.user-not-found',
            tone: 'error',
            icon: 'person_off',
            hint: 'state.user-not-found.hint'
        },
        forbidden: {
            label: 'state.forbidden',
            tone: 'error',
            icon: 'error',
            hint: 'state.forbidden.hint'
        }
    };

    // État d'une saison dans le choix des saisons, avec les libellés de Jellyfin Enhanced.
    var SEASON_STATES = {
        'not-requested': 'season.not-requested',
        requested: 'season.requested',
        processing: 'season.processing',
        partial: 'season.partial',
        available: 'season.available',
        blocked: 'season.blocked'
    };

    /*
     * Textes visibles du script, en français et en anglais. La langue vient de l'attribut
     * `lang` de <html>, où jellyfin-web met la culture effective : `fr` (avec ou sans région)
     * ou attribut absent = français, comportement d'origine ; toute autre langue = anglais.
     * Chaque clé doit exister dans les deux tables, un test le vérifie. Les arguments se
     * glissent dans {0}, {1}… Les titres de rangées par défaut viennent du serveur
     * (PluginConfiguration) ; les clés `fb.*` ne servent que s'il n'en envoie pas.
     */
    var L10N = {
        fr: {
            'rank.absent': 'Absent de la bibliothèque',
            'rank.aria': 'Numéro {0} : {1}',
            'rank.absentSuffix': ' — absent de la bibliothèque',
            'seerr.aria': '{0} : {1}',
            'state.request': 'Demander',
            'state.request-more': 'Demander plus',
            'state.request-missing': 'Demander manquant',
            'state.sending': 'Demande en cours',
            'state.pending': 'En attente d\'approbation',
            'state.pendingShort': 'En attente',
            'state.requested': 'Demandé',
            'state.processing': 'Traitement',
            'state.partial': 'Partiellement disponible',
            'state.available': 'Disponible',
            'state.blocked': 'Bloqué',
            'state.offline': 'Seerr hors ligne',
            'state.error': 'Erreur',
            'state.user-not-found': 'Utilisateur non trouvé',
            'state.user-not-found.hint': 'Ce compte n\'existe pas dans Seerr : l\'administrateur doit l\'importer depuis Jellyfin.',
            'state.forbidden': 'Droits ou quota insuffisants',
            'state.forbidden.hint': 'Ce compte Seerr n\'a pas le droit de faire des demandes, ou son quota est atteint.',
            'season.not-requested': 'Non demandé',
            'season.requested': 'Demandé',
            'season.processing': 'Traitement',
            'season.partial': 'Partiel',
            'season.available': 'Disponible',
            'season.blocked': 'Bloqué',
            'season.special': 'Épisodes spéciaux',
            'season.n': 'Saison {0}',
            'info.aria': 'Fiche : {0}',
            'info.title': 'Fiche',
            'dialog.tv': 'Demander une série',
            'dialog.movie': 'Demander un film',
            'dialog.send': 'Demander',
            'details.choose': 'Choisir les saisons',
            'seasons.loading': 'Chargement des saisons…',
            'seasons.failed': 'Impossible de charger les informations de saison',
            'seasons.all': 'Sélectionner toutes les saisons',
            'seasons.episodes': '{0} ép.',
            'seasons.none': 'Toutes les saisons sont déjà demandées ou disponibles.',
            'seasons.nothing': 'Il n’y a rien à demander.',
            'server.unreadable': 'Profils ou dossiers de « {0} » indisponibles : aucune demande possible sur ce serveur.',
            'seasons.pick': 'Sélectionne au moins une saison',
            'advanced': 'Options avancées',
            'field.server': 'Serveur de destination',
            'field.profile': 'Profil de qualité',
            'field.folder': 'Dossier racine',
            'cancel': 'Annuler',
            'close': 'Fermer',
            'loading': 'Chargement…',
            'sending': 'Demande en cours…',
            'toast.seasons': 'Demandé {0} saison(s) de « {1} »',
            'request.failedSeasons': 'Échec de la demande de saisons',
            'details.none': 'Pas de résumé disponible.',
            'details.failed': 'Le résumé n\'a pas pu être chargé.',
            'link.seerr': 'Voir sur Seerr',
            'link.tmdb': 'Voir sur TMDB',
            'type.tv': 'Série',
            'type.movie': 'Film',
            'genre.failed': 'Les titres n\'ont pas pu être chargés.',
            'genre.empty': 'Aucun titre dans ce genre.',
            'fb.because': 'Parce que tu as regardé {0}',
            'fb.local': 'Top 10 sur ce serveur',
            'fb.alltime': 'Les plus regardés de tous les temps',
            'fb.movies': 'Top 10 des films',
            'fb.series': 'Top 10 des séries',
            'fb.global': 'Top 10 mondial',
            'fb.returning': 'De retour cette semaine',
            'fb.never': 'Jamais vu',
            'fb.studio': 'Par studio',
            'prefs.open': 'Personnaliser mes rangées',
            'prefs.openShort': 'Personnaliser',
            'prefs.title': 'Mes rangées',
            'prefs.hint': 'Ces choix ne valent que pour ce compte. « Réinitialiser » les efface et te ramène aux réglages du serveur.',
            'prefs.saveFailed': 'Enregistrement impossible. Réessaie dans un instant.',
            'prefs.resetFailed': 'Réinitialisation impossible. Réessaie dans un instant.',
            'prefs.show': 'Afficher : {0}',
            'prefs.up': 'Monter : {0}',
            'prefs.down': 'Descendre : {0}',
            'prefs.color': 'Couleur d’accentuation',
            'prefs.scale': 'Taille du chiffre',
            'prefs.rowScale': 'Taille des rangées classées',
            'prefs.hide': 'Masquer les sections de Jellyfin',
            'prefs.save': 'Enregistrer',
            'prefs.reset': 'Réinitialiser',
            'prefs.confirm': 'Confirmer',
            'prefs.unsaved': 'Changements non enregistrés. Ferme à nouveau pour les abandonner.',
            'prefs.empty': 'Rien à montrer pour l\'instant',
            'prefs.empty.because': 'Part du dernier film ou épisode terminé',
            'prefs.empty.returning': 'Séries ayant reçu un épisode récemment',
            'prefs.failed': 'Indisponible pour l\'instant',
            'prefs.rows': 'Rangées',
            'prefs.look': 'Apparence',
            'prefs.custom': 'Couleur personnalisée',
            'prefs.color.current': 'Couleur actuelle',
            'prefs.color.violet': 'Violet',
            'prefs.color.blue': 'Bleu',
            'prefs.color.cyan': 'Turquoise',
            'prefs.color.green': 'Vert',
            'prefs.color.amber': 'Ambre',
            'prefs.color.orange': 'Orange',
            'prefs.color.red': 'Rouge',
            'prefs.color.pink': 'Rose',
            'row.local': 'Top du serveur',
            'row.alltime': 'Les plus regardés de tous les temps',
            'row.global': 'Top mondial',
            'row.returning': 'De retour cette semaine',
            'card.episode': 'S{0} É{1}',
            'row.neverplayed': 'Jamais vu',
            'row.because': 'Parce que tu as regardé…',
            'row.studios': 'Par studio',
            'row.genres': 'Par genre',
            'row.native:smalllibrarytiles': 'Jellyfin — Mes médias',
            'row.native:librarybuttons': 'Jellyfin — Mes médias (petit)',
            'row.native:activerecordings': 'Jellyfin — Enregistrements actifs',
            'row.native:resume': 'Jellyfin — Continuer de regarder',
            'row.native:resumeaudio': 'Jellyfin — Reprendre l’écoute',
            'row.native:resumebook': 'Jellyfin — Reprendre la lecture',
            'row.native:livetv': 'Jellyfin — TV en direct',
            'row.native:nextup': 'Jellyfin — À suivre',
            'row.native:latestmedia': 'Jellyfin — Médias récemment ajoutés'
        },
        en: {
            'rank.absent': 'Not in library',
            'rank.aria': 'Number {0}: {1}',
            'rank.absentSuffix': ' — not in library',
            'seerr.aria': '{0}: {1}',
            'state.request': 'Request',
            'state.request-more': 'Request more',
            'state.request-missing': 'Request missing',
            'state.sending': 'Requesting',
            'state.pending': 'Pending approval',
            'state.pendingShort': 'Pending',
            'state.requested': 'Requested',
            'state.processing': 'Processing',
            'state.partial': 'Partially available',
            'state.available': 'Available',
            'state.blocked': 'Blocked',
            'state.offline': 'Seerr offline',
            'state.error': 'Error',
            'state.user-not-found': 'User not found',
            'state.user-not-found.hint': 'This account does not exist in Seerr: the administrator must import it from Jellyfin.',
            'state.forbidden': 'Missing rights or quota reached',
            'state.forbidden.hint': 'This Seerr account is not allowed to make requests, or its quota is reached.',
            'season.not-requested': 'Not requested',
            'season.requested': 'Requested',
            'season.processing': 'Processing',
            'season.partial': 'Partial',
            'season.available': 'Available',
            'season.blocked': 'Blocked',
            'season.special': 'Specials',
            'season.n': 'Season {0}',
            'info.aria': 'Details: {0}',
            'info.title': 'Details',
            'dialog.tv': 'Request a series',
            'dialog.movie': 'Request a movie',
            'dialog.send': 'Request',
            'details.choose': 'Choose seasons',
            'seasons.loading': 'Loading seasons…',
            'seasons.failed': 'Could not load season information',
            'seasons.all': 'Select all seasons',
            'seasons.episodes': '{0} ep.',
            'seasons.none': 'All seasons are already requested or available.',
            'seasons.nothing': 'There is nothing to request.',
            'server.unreadable': 'Profiles or folders of “{0}” are unavailable: nothing can be requested on this server.',
            'seasons.pick': 'Please select at least one season',
            'advanced': 'Advanced options',
            'field.server': 'Destination server',
            'field.profile': 'Quality profile',
            'field.folder': 'Root folder',
            'cancel': 'Cancel',
            'close': 'Close',
            'loading': 'Loading…',
            'sending': 'Requesting…',
            'toast.seasons': 'Requested {0} season(s) of "{1}"',
            'request.failedSeasons': 'Season request failed',
            'details.none': 'No overview available.',
            'details.failed': 'The overview could not be loaded.',
            'link.seerr': 'View on Seerr',
            'link.tmdb': 'View on TMDB',
            'type.tv': 'Series',
            'type.movie': 'Movie',
            'genre.failed': 'The titles could not be loaded.',
            'genre.empty': 'No titles in this genre.',
            'fb.because': 'Because you watched {0}',
            'fb.local': 'Top 10 on this server',
            'fb.alltime': 'Most watched of all time',
            'fb.movies': 'Top 10 movies',
            'fb.series': 'Top 10 series',
            'fb.global': 'Global top 10',
            'fb.returning': 'Back this week',
            'fb.never': 'Never watched',
            'fb.studio': 'By studio',
            'prefs.open': 'Customize my rows',
            'prefs.openShort': 'Customize',
            'prefs.title': 'My rows',
            'prefs.hint': 'These choices only apply to this account. "Reset" clears them and returns you to the server settings.',
            'prefs.saveFailed': 'Could not save. Try again in a moment.',
            'prefs.resetFailed': 'Could not reset. Try again in a moment.',
            'prefs.show': 'Show: {0}',
            'prefs.up': 'Move up: {0}',
            'prefs.down': 'Move down: {0}',
            'prefs.color': 'Accent color',
            'prefs.scale': 'Number size',
            'prefs.rowScale': 'Ranked row size',
            'prefs.hide': 'Hide Jellyfin sections',
            'prefs.save': 'Save',
            'prefs.reset': 'Reset',
            'prefs.confirm': 'Confirm',
            'prefs.unsaved': 'Unsaved changes. Close again to discard them.',
            'prefs.empty': 'Nothing to show yet',
            'prefs.empty.because': 'Based on the last movie or episode you finished',
            'prefs.empty.returning': 'Series that recently got a new episode',
            'prefs.failed': 'Unavailable for now',
            'prefs.rows': 'Rows',
            'prefs.look': 'Appearance',
            'prefs.custom': 'Custom color',
            'prefs.color.current': 'Current color',
            'prefs.color.violet': 'Violet',
            'prefs.color.blue': 'Blue',
            'prefs.color.cyan': 'Teal',
            'prefs.color.green': 'Green',
            'prefs.color.amber': 'Amber',
            'prefs.color.orange': 'Orange',
            'prefs.color.red': 'Red',
            'prefs.color.pink': 'Pink',
            'row.local': 'Server top',
            'row.alltime': 'Most watched of all time',
            'row.global': 'Global top',
            'row.returning': 'Back this week',
            'card.episode': 'S{0} E{1}',
            'row.neverplayed': 'Never watched',
            'row.because': 'Because you watched…',
            'row.studios': 'By studio',
            'row.genres': 'By genre',
            'row.native:smalllibrarytiles': 'Jellyfin — My Media',
            'row.native:librarybuttons': 'Jellyfin — My Media (small)',
            'row.native:activerecordings': 'Jellyfin — Active Recordings',
            'row.native:resume': 'Jellyfin — Continue Watching',
            'row.native:resumeaudio': 'Jellyfin — Continue Listening',
            'row.native:resumebook': 'Jellyfin — Continue Reading',
            'row.native:livetv': 'Jellyfin — Live TV',
            'row.native:nextup': 'Jellyfin — Next Up',
            'row.native:latestmedia': 'Jellyfin — Recently Added Media'
        }
    };

    /** Roue dessinée : un emoji change d'aspect d'un téléphone à l'autre. Suit la couleur du texte. */
    // Des réglettes : un écrou à côté d'un titre semblait ne régler que cette rangée.
    var TUNE_ICON = '<svg viewBox="0 0 16 16" width="1.25em" height="1.25em" fill="currentColor" aria-hidden="true" focusable="false">'
        // Traits de 2 unités sur 16 : plus fins, ils paraissaient gris à côté du libellé blanc.
        + '<path d="M1 2h8v2H1zm10-1h2v4h-2zm2 1h2v2h-2zM1 7h2v2H1zm4-1h2v4H5zm2 1h8v2H7zM1 12h8v2H1zm10-1h2v4h-2zm2 1h2v2h-2z"/></svg>';

    function uiLanguage() {
        var tag = (document.documentElement.getAttribute('lang') || '').toLowerCase();
        return !tag || tag.split(/[-_]/)[0] === 'fr' ? 'fr' : 'en';
    }

    /** Texte d'interface dans la langue du client ; `args` remplace {0}, {1}… */
    function t(key, args) {
        var table = L10N[uiLanguage()];
        var text = has(table, key) ? table[key] : (has(L10N.fr, key) ? L10N.fr[key] : key);

        return args ? text.replace(/\{(\d+)\}/g, function (match, index) {
            return args[index] === undefined ? match : String(args[index]);
        }) : text;
    }

    // Taille maximale d'un lot côté serveur : au-delà, les titres sont répartis en plusieurs.
    var SEERR_BATCH = 20;
    var SEERR_RETRY_DELAY = 4000;
    var TOAST_DELAY = 4000;
    var toastTimer = null;

    function has(table, key) {
        return Object.prototype.hasOwnProperty.call(table, key);
    }

    function seerrKey(mediaType, tmdbId) {
        return mediaType + ':' + parseInt(tmdbId, 10);
    }

    /**
     * Bouton d'un titre absent, dans son voile, ou rien.
     *
     * Il faut le type ET l'identifiant TMDB : films et séries sont numérotés séparément, le
     * 1399 d'une série n'est pas celui d'un film. Un classement calculé avant cette version
     * ne porte pas le type — pas de bouton jusqu'au recalcul suivant.
     */
    function seerrButton(entry) {
        var tmdbId = parseInt(entry.TmdbId, 10);

        if (!seerrEnabled || !(tmdbId > 0) || (entry.MediaType !== 'movie' && entry.MediaType !== 'tv')) {
            return '';
        }

        // À la télécommande, le bouton n'est pas un arrêt à part : c'est sa carte qui l'est.
        var tvOnly = layoutCardClass() === ' show-focus' ? ' tabindex="-1"' : '';

        // La fiche n'a pas de place à la télécommande, où la carte entière est le bouton :
        // la fenêtre de demande y montre le synopsis (hors télécommande, c'est le « i » qui le donne).
        var info = tvOnly
            ? ''
            : '<button type="button" class="mc-info" aria-haspopup="dialog" aria-label="' + escapeHtml(t('info.aria', [entry.Name || '']))
                + '" title="' + escapeHtml(t('info.title')) + '" data-media="' + entry.MediaType
                + '" data-tmdb="' + tmdbId + '" data-name="' + escapeHtml(entry.Name || '') + '">i</button>';

        return '<div class="mc-seerr-zone" data-state="loading">' + info
            + '<button type="button" class="mc-seerr" data-state="loading" data-tone="request"' + tvOnly
            + ' aria-disabled="true" data-media="' + entry.MediaType + '" data-tmdb="' + tmdbId + '"'
            + ' data-name="' + escapeHtml(entry.Name || '') + '"></button></div>';
    }

    /** États d'un titre déjà demandé : la fiche s'ouvre à la télécommande, faute de bouton « i ». */
    var DETAILS_STATES = { pending: true, requested: true, processing: true, partial: true };

    function seerrActs(button, state) {
        var spec = has(SEERR_STATES, state) ? SEERR_STATES[state] : null;

        return !!(spec && spec.acts
            && (' ' + spec.acts + ' ').indexOf(' ' + button.getAttribute('data-media') + ' ') !== -1);
    }

    function applySeerrState(button, state) {
        var known = has(SEERR_STATES, state) ? state : 'loading';
        var spec = SEERR_STATES[known];
        var name = button.getAttribute('data-name') || '';
        var acts = seerrActs(button, known);
        var zone = button.parentNode;

        button.setAttribute('data-state', known);
        button.setAttribute('data-tone', spec.tone);

        if (zone && zone.classList && zone.classList.contains('mc-seerr-zone')) {
            zone.setAttribute('data-state', known);
        }

        var shown = spec.label ? t(spec.short || spec.label) : '';

        tellStateOnCard(button, spec.told ? shown : '');

        // L'icône vient de la police Material de jellyfin-web, comme dans tout le client.
        button.innerHTML = (spec.icon ? '<span class="material-icons ' + spec.icon + '" aria-hidden="true"></span>' : '')
            + '<span class="mc-seerr-label">' + escapeHtml(shown) + '</span>'
            + (spec.spinner ? '<span class="mc-seerr-spinner" aria-hidden="true"></span>' : '');

        // `aria-disabled` et non `disabled` : un bouton désactivé perd le focus, et la
        // télécommande qui venait de le presser ne serait plus nulle part.
        button.setAttribute('aria-disabled', acts ? 'false' : 'true');
        button.setAttribute('aria-label', spec.label ? t('seerr.aria', [t(spec.label), name]) : name);

        // Une série ouvre le choix des saisons : le bouton l'annonce, et le montre par un ▼,
        // comme chez Jellyfin Enhanced.
        if (acts && button.getAttribute('data-media') === 'tv') {
            button.setAttribute('aria-haspopup', 'dialog');
        } else {
            button.removeAttribute('aria-haspopup');
        }

        if (spec.hint) {
            button.setAttribute('title', t(spec.hint));
        } else {
            button.removeAttribute('title');
        }
    }

    /**
     * Sur ordinateur, le bouton n'apparaît qu'au survol : une demande en cours se lit aussi sous
     * l'affiche, à la place de « Absent de la bibliothèque ».
     */
    function tellStateOnCard(button, text) {
        var card = button.closest ? button.closest('.card') : null;
        var second = card && card.querySelector('.cardText-secondary');

        if (!second) {
            return;
        }

        var line = second.querySelector('.mc-state-line');

        if (!line) {
            line = document.createElement('bdi');
            line.className = 'mc-state-line';
            second.appendChild(line);
        }

        line.textContent = text;
        card.classList[text ? 'add' : 'remove']('mc-has-state');
    }

    function seerrButtons(root) {
        return Array.prototype.slice.call(root.querySelectorAll('.mc-seerr'));
    }

    function seerrButtonKey(button) {
        return seerrKey(button.getAttribute('data-media'), button.getAttribute('data-tmdb'));
    }

    /** Pose l'état déjà connu de chaque titre : un retour sur l'accueil ne clignote pas. */
    function showKnownSeerrStates(root) {
        seerrButtons(root).forEach(function (button) {
            applySeerrState(button, seerrStates[seerrButtonKey(button)] || 'loading');
        });
    }

    function seerrPost(action, body, params) {
        return window.ApiClient.ajax({
            type: 'POST',
            url: window.ApiClient.getUrl('MediaCarousel/Seerr/' + action, params),
            data: JSON.stringify(body),
            contentType: 'application/json',
            dataType: 'json'
        });
    }

    /**
     * Relit l'état des titres absents auprès de Seerr, par lots, puis met les boutons à jour.
     *
     * Un titre dont l'état n'a pas pu être lu — Seerr injoignable, clé refusée, titre sorti
     * du classement — perd son bouton. L'accueil est la page la plus vue du serveur : une
     * panne de Seerr ne doit pas le couvrir d'erreurs. Une erreur ne s'affiche qu'en réponse
     * à un geste, sur le bouton qui l'a provoquée.
     */
    function refreshSeerrStates(root) {
        var buttons = seerrButtons(root);
        var seen = {};
        var items = [];
        var batches = [];

        buttons.forEach(function (button) {
            var key = seerrButtonKey(button);

            if (!seen[key]) {
                seen[key] = true;
                items.push({
                    MediaType: button.getAttribute('data-media'),
                    TmdbId: parseInt(button.getAttribute('data-tmdb'), 10)
                });
            }
        });

        for (var i = 0; i < items.length; i += SEERR_BATCH) {
            batches.push(items.slice(i, i + SEERR_BATCH));
        }

        var since = seerrRequestCount;
        // Une réponse partie avant une demande réussie est plus ancienne qu'elle pour ce titre.
        var outdated = function (key) {
            return seerrRequestedAt[key] > since;
        };

        return Promise.all(batches.map(function (batch) {
            return seerrPost('Status', batch).then(function (answers) {
                var fresh = {};

                (answers || []).forEach(function (answer) {
                    if (answer && answer.State && !answer.Error) {
                        fresh[seerrKey(answer.MediaType, answer.TmdbId)] = answer.State;
                    }
                });

                batch.forEach(function (item) {
                    var key = seerrKey(item.MediaType, item.TmdbId);

                    if (outdated(key)) {
                        return;
                    }

                    if (fresh[key]) {
                        seerrStates[key] = fresh[key];
                    } else {
                        delete seerrStates[key];
                    }
                });
            }, function () {
                batch.forEach(function (item) {
                    var key = seerrKey(item.MediaType, item.TmdbId);

                    if (!outdated(key)) {
                        delete seerrStates[key];
                    }
                });
            });
        })).then(function () {
            buttons.forEach(function (button) {
                // Une demande partie entre-temps a le dernier mot : sa réponse est plus récente.
                if (button.getAttribute('data-state') !== 'sending') {
                    applySeerrState(button, seerrStates[seerrButtonKey(button)] || 'loading');
                }
            });
        });
    }

    /** Retient l'état rendu par une demande réussie, et l'affiche sur le bouton. */
    function noteRequested(button, key, answer) {
        var state = answer && answer.State;

        seerrStates[key] = has(SEERR_STATES, state) ? state : 'requested';
        seerrRequestedAt[key] = ++seerrRequestCount;
        applySeerrState(button, seerrStates[key]);
    }

    /**
     * Traduit un refus du serveur en état du bouton. `ApiClient.ajax` rejette avec la
     * réponse elle-même ; une panne réseau, elle, n'a pas de statut.
     */
    function seerrFailure(response) {
        var status = response && response.status;

        if (status === 404) {
            return Promise.resolve('user-not-found');
        }

        if (status === 403) {
            return Promise.resolve('forbidden');
        }

        // 502 : Seerr a mal répondu ou pas du tout, et le serveur précise lequel des deux.
        if (status === 502 && typeof response.json === 'function') {
            return response.json().then(function (body) {
                return body && body.Error === 'offline' ? 'offline' : 'error';
            }, function () {
                return 'error';
            });
        }

        // 503 : l'intégration a été désactivée depuis l'affichage de la page.
        return Promise.resolve(status === 503 ? 'offline' : 'error');
    }

    function showSeerrFailure(button, failure) {
        applySeerrState(button, failure);

        // L'explication d'un refus ne tenait que dans un `title`, invisible à la télécommande et au tactile.
        if (SEERR_STATES[failure].hint) {
            showToast(t(SEERR_STATES[failure].hint));
        }

        if (SEERR_STATES[failure].retry) {
            window.setTimeout(function () {
                if (button.getAttribute('data-state') === failure) {
                    applySeerrState(button, 'request');
                }
            }, SEERR_RETRY_DELAY);
        }
    }

    /** Un film se demande d'un clic ; il est alors « Demandé », comme chez Jellyfin Enhanced. */
    function requestMovie(button) {
        var tmdbId = parseInt(button.getAttribute('data-tmdb'), 10);
        var key = seerrKey('movie', tmdbId);

        applySeerrState(button, 'sending');

        return seerrPost('Request', { MediaType: 'movie', TmdbId: tmdbId }).then(function (answer) {
            noteRequested(button, key, answer);
        }, function (response) {
            return seerrFailure(response).then(function (failure) {
                showSeerrFailure(button, failure);
            });
        });
    }

    /** Vrai si le compte a demandé à réduire les animations. */
    function prefersReducedMotion() {
        try {
            return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
        } catch (error) {
            return false;
        }
    }

    /** Message bref en bas de l'écran, comme les confirmations de Jellyfin Enhanced. */
    function showToast(text) {
        var toast = document.querySelector('.mc-toast');
        var fresh = !toast;

        if (fresh) {
            toast = document.createElement('div');
            toast.className = 'mc-toast';
            toast.setAttribute('role', 'status');
            toast.setAttribute('aria-live', 'polite');
            document.body.appendChild(toast);
        }

        // Une région vive annonce ce qui change APRÈS son insertion : créée et remplie dans le
        // même tour, elle restait muette pour les lecteurs d'écran.
        var write = function () {
            toast.textContent = text;
            toast.classList.add('mc-toast-visible');
        };

        if (fresh) {
            window.setTimeout(write, 60);
        } else {
            write();
        }

        window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(function () {
            toast.classList.remove('mc-toast-visible');
        }, TOAST_DELAY + (fresh ? 60 : 0));
    }

    function closeSeasonDialog(reopen) {
        var open = document.querySelector('.mc-seerr-backdrop');

        if (!open) {
            return;
        }

        // Retour (historique) pendant qu'une de nos listes est dépliée : elle seule se ferme.
        if (reopen && reopen.type === 'popstate') {
            if (open.mcIgnorePop) {
                open.mcIgnorePop = false;
                return;
            }

            if (open.mcCloseList) {
                open.mcCloseList(true);
                return;
            }
        }

        var origin = open.mcOrigin;
        open.parentNode.removeChild(open);

        if (reopen !== true) {
            unmarkDialogInHistory();
        }

        // Le focus revient au bouton qui a ouvert la fenêtre : la télécommande reprend là où
        // elle en était, au lieu de repartir du haut de la page.
        // À la télécommande, c'est la carte qui porte le focus, pas son bouton.
        if (origin && document.body.contains(origin)) {
            var card = origin.closest('.card.focusable');
            (card || origin).focus();
        }
    }

    function seasonLabel(season) {
        if (season.Name) {
            return season.Name;
        }

        return season.Number === 0 ? t('season.special') : t('season.n', [season.Number]);
    }

    /** Espace libre d'un dossier, écrit comme chez Jellyfin Enhanced : « 3.98 TB ». */
    function formatBytes(bytes) {
        var units = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB'];
        var value = bytes;
        var unit = 0;

        if (!(bytes > 0)) {
            return '0 Bytes';
        }

        while (value >= 1024 && unit < units.length - 1) {
            value /= 1024;
            unit++;
        }

        return parseFloat(value.toFixed(2)) + ' ' + units[unit];
    }

    function advancedField(id, label, className) {
        return '<div class="mc-seerr-field"><label for="' + id + '">' + label + '</label>'
            + '<select id="' + id + '" class="' + className + '"></select></div>';
    }

    /**
     * Fenêtre de demande, celle de Jellyfin Enhanced : en-tête illustré, choix des saisons pour
     * une série, options avancées quand l'administrateur les propose, puis « Annuler » et
     * « Demander ». Un film ne l'ouvre qu'avec les options avancées ; sans elles, il se
     * demande d'un clic, comme chez lui.
     *
     * Le choix des saisons suit deux réglages de Seerr, lus par le serveur : sans demandes
     * partielles, la série se demande en entier — les interrupteurs montrent ce qui partira,
     * sans pouvoir être changés ; les épisodes spéciaux n'apparaissent que si Seerr les accepte.
     */
    function openRequestDialog(button) {
        closeSeasonDialog(true);
        closePreferences(true);

        var mediaType = button.getAttribute('data-media');
        var isTv = mediaType === 'tv';
        var name = button.getAttribute('data-name') || '';
        var tmdbId = parseInt(button.getAttribute('data-tmdb'), 10);
        var id = 'mc-seerr-' + (++sequence);
        var poster = button.closest('.cardScalable').querySelector('.cardImageContainer');
        var backdrop = document.createElement('div');
        var loads = [];

        backdrop.className = 'mc-seerr-backdrop';
        backdrop.mcOrigin = button;
        backdrop.innerHTML = '<div class="mc-seerr-dialog mc-seerr-request focuscontainer" role="dialog" aria-modal="true"'
            + ' aria-labelledby="' + id + '-title" tabindex="-1">'
            + '<div class="mc-seerr-head">'
            + '<h2 id="' + id + '-title" class="mc-seerr-title">'
            + t(isTv ? 'dialog.tv' : 'dialog.movie') + '</h2>'
            + '<p class="mc-seerr-subtitle">' + escapeHtml(name) + '</p></div>'
            + '<div class="mc-seerr-body">'
            + '<p class="mc-seerr-overview" hidden></p>'
            + (isTv ? '<div class="mc-seerr-seasons" aria-busy="true">'
                + '<p class="mc-seerr-note">' + t('seasons.loading') + '</p></div>' : '')
            + (seerrAdvanced ? '<div class="mc-seerr-advanced" hidden><h3>' + t('advanced') + '</h3>'
                + '<div class="mc-seerr-row">'
                + advancedField(id + '-server', t('field.server'), 'mc-seerr-server')
                + advancedField(id + '-profile', t('field.profile'), 'mc-seerr-profile')
                + '</div><div class="mc-seerr-row">'
                + advancedField(id + '-folder', t('field.folder'), 'mc-seerr-folder')
                + '</div></div>' : '')
            + '<p class="mc-seerr-message" role="alert"></p>'
            + '</div>'
            + '<div class="mc-seerr-foot">'
            + '<button type="button" class="mc-seerr-cancel">' + t('cancel') + '</button>'
            + '<button type="button" class="mc-seerr-send"' + (isTv ? ' disabled' : '')
            // Options avancées en route : envoyer maintenant partirait sans le serveur ni le dossier à choisir.
            + (seerrAdvanced ? ' aria-disabled="true"' : '') + '>' + t('dialog.send') + '</button>'
            + '</div></div>';

        // L'affiche du titre sert de fond à l'en-tête, sous le même voile sombre que chez
        // Jellyfin Enhanced : elle est déjà relayée par le serveur, TMDB ne voit pas le visiteur.
        if (poster) {
            revealPoster(poster);
        }

        if (poster && poster.style.backgroundImage) {
            backdrop.querySelector('.mc-seerr-head').style.backgroundImage = poster.style.backgroundImage;
        }

        document.body.appendChild(backdrop);
        markDialogInHistory(backdrop);
        wireRequestDialog(backdrop, button, mediaType, tmdbId, name);
        enhanceSelectsForTv(backdrop);
        var opening = focusOnOpen(backdrop);

        // Pas de synopsis ici : le bouton « i » de la carte le donne, et à la télécommande la fiche
        // qui précède cette fenêtre. Le répéter serait un doublon.
        if (isTv) {
            loads.push(loadSeasons(backdrop, tmdbId));
        }

        if (seerrAdvanced) {
            loads.push(loadAdvanced(backdrop, mediaType));
        }

        return Promise.all(loads).then(function () {
            if (backdrop.parentNode && !focusMoved(backdrop, opening)) {
                focusFirst(backdrop);
            }
        });
    }

    /** Langue d'affichage du compte, au format que le serveur accepte (« fr », « pt-BR »). */
    function displayLanguage() {
        var raw = '';

        try {
            raw = window.localStorage.getItem(window.ApiClient.getCurrentUserId() + '-language') || '';
        } catch (error) {
            raw = '';
        }

        raw = raw || navigator.language || '';
        var parts = String(raw).split('-');
        var language = parts[0].toLowerCase();

        if (!/^[a-z]{2}$/.test(language)) {
            return undefined;
        }

        return /^[A-Za-z]{2}$/.test(parts[1] || '') ? language + '-' + parts[1].toUpperCase() : language;
    }

    /** Un lien n'est posé que s'il est une adresse http(s) : le serveur le garantit, le client le vérifie. */
    function safeLink(url, label) {
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
            return '';
        }

        return '<a class="mc-seerr-link" href="' + escapeHtml(url) + '" target="_blank"'
            + ' rel="noopener noreferrer">' + escapeHtml(label) + '</a>';
    }

    /**
     * Écrit le synopsis (et, dans la fiche seule, les liens) d'un titre absent.
     *
     * Une panne de Seerr ne coûte que le texte : la fenêtre sert d'abord à demander.
     */
    function loadDetails(backdrop, mediaType, tmdbId, withLinks) {
        var language = displayLanguage();

        return seerrPost('Details', { MediaType: mediaType, TmdbId: tmdbId },
            language ? { language: language } : undefined).then(function (details) {
            if (!backdrop.parentNode || !details) {
                return;
            }

            var overview = backdrop.querySelector('.mc-seerr-overview');
            var links = backdrop.querySelector('.mc-seerr-links');

            if (overview) {
                overview.textContent = details.Overview || (withLinks ? t('details.none') : '');
                overview.hidden = !overview.textContent;
                makeOverviewReadable(backdrop);
            }

            // Pas de lien externe à la télécommande : sur Android TV et Tizen il s'ouvre dans une page
            // cachée (essai du 2026-11-14), sans rien montrer ni rendre la main.
            if (links && withLinks && layoutCardClass() !== ' show-focus') {
                links.innerHTML = safeLink(details.SeerrUrl, t('link.seerr')) + safeLink(details.TmdbUrl, t('link.tmdb'));
            }
        }, function () {
            var overview = backdrop.querySelector('.mc-seerr-overview');

            if (withLinks && overview && backdrop.parentNode) {
                overview.textContent = t('details.failed');
                overview.hidden = false;
            }
        });
    }

    /**
     * À la télécommande, un synopsis plus haut que la fenêtre prend le focus et fait défiler le corps
     * par pages sur Bas/Haut : le texte n'a ni lien ni bouton où poser le focus, donc rien d'autre ne
     * le faisait défiler. En bout de course, la touche passe à la navigation de Jellyfin.
     */
    function makeOverviewReadable(backdrop) {
        var overview = backdrop.querySelector('.mc-seerr-overview');
        var body = backdrop.querySelector('.mc-seerr-body');

        if (!overview || !body || layoutCardClass() !== ' show-focus') {
            return;
        }

        if (overview.hidden || body.scrollHeight <= body.clientHeight + 1) {
            overview.removeAttribute('tabindex');
            return;
        }

        overview.setAttribute('tabindex', '0');
        overview.classList.add('focusable');

        if (overview.mcReadable) {
            return;
        }

        overview.mcReadable = true;
        overview.addEventListener('keydown', function (event) {
            var down = event.keyCode === 40;
            var max = body.scrollHeight - body.clientHeight;

            if ((!down && event.keyCode !== 38) || (down ? body.scrollTop >= max - 1 : body.scrollTop <= 0)) {
                return;
            }

            overview.mcMoved = true;
            event.preventDefault();
            event.stopPropagation();
            body.scrollTop = Math.max(0, Math.min(max, body.scrollTop
                + (down ? 1 : -1) * Math.max(40, Math.round(body.clientHeight * 0.8))));
            backdrop.mcKeep = body.scrollTop;
        });
    }

    /** Fenêtre « fiche » d'un titre absent : affiche, résumé, liens. Ne demande rien. */
    function openDetailsDialog(info, withNext) {
        closeSeasonDialog(true);
        closePreferences(true);

        var mediaType = info.getAttribute('data-media');
        var name = info.getAttribute('data-name') || '';
        var tmdbId = parseInt(info.getAttribute('data-tmdb'), 10);
        var id = 'mc-seerr-' + (++sequence);
        var poster = info.closest('.cardScalable').querySelector('.cardImageContainer');
        var backdrop = document.createElement('div');

        backdrop.className = 'mc-seerr-backdrop';
        backdrop.mcOrigin = info;
        backdrop.innerHTML = '<div class="mc-seerr-dialog focuscontainer" role="dialog" aria-modal="true"'
            + ' aria-labelledby="' + id + '-title" tabindex="-1">'
            + '<div class="mc-seerr-head">'
            + '<h2 id="' + id + '-title" class="mc-seerr-title">' + escapeHtml(name) + '</h2>'
            + '<p class="mc-seerr-subtitle">' + t(mediaType === 'tv' ? 'type.tv' : 'type.movie') + '</p></div>'
            + '<div class="mc-seerr-body">'
            + '<p class="mc-seerr-overview" aria-busy="true">' + t('loading') + '</p>'
            + '<p class="mc-seerr-links"></p>'
            + '</div>'
            + '<div class="mc-seerr-foot">'
            + '<button type="button" class="mc-seerr-cancel">' + t('close') + '</button>'
            + (withNext ? '<button type="button" class="mc-seerr-next">'
                + t(mediaType === 'tv' ? 'details.choose' : 'dialog.send') + '</button>' : '')
            + '</div></div>';

        if (poster) {
            revealPoster(poster);
        }

        if (poster && poster.style.backgroundImage) {
            backdrop.querySelector('.mc-seerr-head').style.backgroundImage = poster.style.backgroundImage;
        }

        document.body.appendChild(backdrop);
        markDialogInHistory(backdrop);
        wireRequestDialog(backdrop, info, mediaType, tmdbId, name);

        if (withNext) {
            backdrop.addEventListener('click', function (event) {
                if (event.target.classList && event.target.classList.contains('mc-seerr-next')) {
                    if (mediaType === 'tv' || seerrAdvanced) {
                        openRequestDialog(info).catch(function (error) {
                            log('fenêtre de demande impossible', error);
                        });
                    } else {
                        // Film sans options avancées : « Demander » envoie, comme le bouton de la carte.
                        closeSeasonDialog();
                        requestMovie(info).catch(function (error) {
                            log('demande à Seerr impossible', error);
                        });
                    }
                }
            });
        }
        var opening = focusOnOpen(backdrop);

        loadDetails(backdrop, mediaType, tmdbId, true).then(function () {
            var overview = backdrop.querySelector('.mc-seerr-overview');

            if (overview) {
                overview.removeAttribute('aria-busy');
            }

            if (backdrop.parentNode && !focusMoved(backdrop, opening)) {
                focusFirst(backdrop);
            }
        });
    }

    /**
     * Focus d'une fenêtre qui vient de s'ouvrir. À la télécommande, le conteneur de la fenêtre ne
     * dessine aucun cadre : pendant le chargement (saisons, synopsis) rien n'était sélectionné. Le
     * bouton Annuler/Fermer, déjà là, prend donc le focus tout de suite ; ailleurs, le conteneur
     * comme avant. Renvoie l'élément focalisé à la télécommande, `null` sinon.
     */
    function focusOnOpen(backdrop) {
        var cancel = layoutCardClass() === ' show-focus' ? backdrop.querySelector('.mc-seerr-cancel') : null;

        (cancel || backdrop.querySelector('.mc-seerr-dialog')).focus();

        return cancel;
    }

    /** Vrai si, depuis l'ouverture, le focus est allé ailleurs dans la fenêtre : on ne le lui reprend pas. */
    function focusMoved(backdrop, opening) {
        return !!opening && document.activeElement !== opening && backdrop.contains(document.activeElement);
    }

    /** Premier contrôle visible et actif de la fenêtre, pour le clavier et la télécommande. */
    function focusFirst(backdrop) {
        var candidates = backdrop.querySelectorAll('.mc-seerr-overview[tabindex], .mc-seerr-body input:not([disabled]),'
            + ' .mc-seerr-body select, .mc-seerr-body .mc-seerr-choice:not([disabled]), .mc-seerr-link, .mc-seerr-send:not([disabled]), .mc-seerr-cancel');

        for (var i = 0; i < candidates.length; i++) {
            if (candidates[i].offsetParent !== null) {
                // Un synopsis plus haut que le corps : focus() le ferait défiler vers sa fin ; on lit depuis le haut.
                if (candidates[i].classList.contains('mc-seerr-overview')) {
                    holdAtTop(candidates[i]);
                } else {
                    candidates[i].focus();
                }

                return;
            }
        }
    }

    /**
     * Donne le focus au synopsis sans le faire défiler vers sa fin : sur la Freebox, jellyfin-web ramène
     * le corps au bas du synopsis à l'image suivante (essai du 2026-11-21). On remet donc le haut tant
     * que personne n'a fait défiler.
     */
    function holdAtTop(overview) {
        var body = overview.parentNode;
        var reset = function () {
            if (!overview.mcMoved) {
                body.scrollTop = 0;
            }
        };

        overview.focus({ preventScroll: true });
        reset();
        window.requestAnimationFrame(function () {
            reset();
            window.setTimeout(reset, 150);
        });
    }

    function loadSeasons(backdrop, tmdbId) {
        return seerrPost('Seasons', { MediaType: 'tv', TmdbId: tmdbId }).then(function (choice) {
            if (backdrop.parentNode) {
                renderSeasons(backdrop, choice);
            }
        }, function (response) {
            return seerrFailure(response).then(function (failure) {
                if (!backdrop.parentNode) {
                    return;
                }

                var list = backdrop.querySelector('.mc-seerr-seasons');
                list.removeAttribute('aria-busy');
                list.innerHTML = '<p class="mc-seerr-note mc-seerr-note-error">' + (failure === 'offline'
                    ? t('state.offline') : t('seasons.failed')) + '</p>';
                backdrop.querySelector('.mc-seerr-send').disabled = true;
            });
        });
    }

    function renderSeasons(backdrop, choice) {
        var partial = !!(choice && choice.PartialRequests);
        var seasons = (choice && choice.Seasons) || [];
        var list = backdrop.querySelector('.mc-seerr-seasons');
        var send = backdrop.querySelector('.mc-seerr-send');
        var requestable = seasons.filter(function (season) { return season.Requestable; });
        // Sans demandes partielles, les spéciaux ne partent pas : seuls, ils ne laissent rien à demander.
        var sendable = requestable.filter(function (season) { return partial || season.Number > 0; });
        var html = '';

        if (partial && requestable.length) {
            html += '<label class="mc-seerr-season mc-seerr-all-row">'
                + '<input type="checkbox" class="mc-seerr-toggle mc-seerr-all">'
                + '<span class="mc-seerr-all-label">' + t('seasons.all') + '</span></label>';
        }

        seasons.forEach(function (season) {
            var state = has(SEASON_STATES, season.State) ? season.State : 'not-requested';
            var enabled = partial && season.Requestable;
            // Sans demandes partielles, partent toutes les saisons ordinaires encore
            // demandables — jamais les spéciaux, comme chez Jellyfin Enhanced.
            var checked = !partial && season.Requestable && season.Number > 0;

            // À la télécommande, une saison verrouillée se parcourt aussi (sans action) : sinon la liste
            // semblait s'arrêter à la dernière saison demandable, avec des lignes visibles inatteignables.
            html += '<label class="mc-seerr-season' + (enabled ? '' : ' mc-seerr-season-locked'
                + (layoutCardClass() === ' show-focus' ? ' focusable' : '')) + '"'
                + (!enabled && layoutCardClass() === ' show-focus' ? ' tabindex="0"' : '') + '>'
                + '<input type="checkbox" class="mc-seerr-toggle mc-seerr-pick" value="' + parseInt(season.Number, 10) + '"'
                + (season.Number === 0 ? ' data-special="true"' : '')
                + (checked ? ' checked' : '') + (enabled ? '' : ' disabled') + '>'
                + '<span class="mc-seerr-season-info">'
                + '<span class="mc-seerr-season-name">' + escapeHtml(seasonLabel(season)) + '</span>'
                + (season.Year ? '<span class="mc-seerr-season-year">' + escapeHtml(season.Year) + '</span>' : '')
                + '</span>'
                + '<span class="mc-seerr-season-episodes">' + t('seasons.episodes', [parseInt(season.Episodes, 10)]) + '</span>'
                + '<span class="mc-seerr-season-state" data-state="' + state + '">'
                + t(SEASON_STATES[state]) + '</span></label>';
        });

        if (!seasons.length) {
            html = '<p class="mc-seerr-note mc-seerr-note-error">' + t('seasons.failed') + '</p>';
        } else if (!sendable.length) {
            html += '<p class="mc-seerr-note">' + t(requestable.length ? 'seasons.nothing' : 'seasons.none') + '</p>';
        }

        list.removeAttribute('aria-busy');
        list.innerHTML = html;
        send.disabled = !sendable.length;
    }

    function loadAdvanced(backdrop, mediaType) {
        // `aria-disabled` : la télécommande peut rester sur « Demander » pendant le chargement.
        function ready() {
            if (!backdrop.mcNoServer) {
                backdrop.querySelector('.mc-seerr-send').removeAttribute('aria-disabled');
            }
        }

        return seerrPost('Options', { MediaType: mediaType }).then(function (options) {
            if (backdrop.parentNode) {
                fillServers(backdrop, (options && options.Servers) || []);
            }

            ready();
        }, function () {
            // Sans options, la section reste cachée : la demande part avec les réglages par
            // défaut de Seerr, comme lorsque l'administrateur ne les propose pas.
            ready();
        });
    }

    function fillServers(backdrop, servers) {
        var section = backdrop.querySelector('.mc-seerr-advanced');
        var sorted = servers.slice().sort(function (a, b) {
            return String(a.Name || '').localeCompare(String(b.Name || ''));
        });

        if (!sorted.length) {
            return;
        }

        // Seerr désigne un serveur par défaut pour les demandes ordinaires, un autre pour la
        // 4K : c'est le premier qui est présélectionné, comme chez Jellyfin Enhanced.
        var preferred = sorted.filter(function (server) { return server.IsDefault && !server.Is4k; })[0] || sorted[0];

        section.querySelector('.mc-seerr-server').innerHTML = sorted.map(function (server) {
            return '<option value="' + parseInt(server.Id, 10) + '"' + (server === preferred ? ' selected' : '') + '>'
                + escapeHtml(server.Name) + '</option>';
        }).join('');

        backdrop.mcServers = sorted;
        fillServerDetails(backdrop);
        section.hidden = false;
    }

    function fillServerDetails(backdrop) {
        var section = backdrop.querySelector('.mc-seerr-advanced');
        var id = parseInt(section.querySelector('.mc-seerr-server').value, 10);
        var server = (backdrop.mcServers || []).filter(function (candidate) { return candidate.Id === id; })[0];
        var profiles = (server && server.Profiles) || [];
        var folders = (server && server.RootFolders) || [];

        section.querySelector('.mc-seerr-profile').innerHTML = profiles.map(function (profile) {
            return '<option value="' + parseInt(profile.Id, 10) + '"'
                + (profile.Id === server.ActiveProfileId ? ' selected' : '') + '>' + escapeHtml(profile.Name) + '</option>';
        }).join('');

        section.querySelector('.mc-seerr-folder').innerHTML = folders.map(function (folder) {
            var label = typeof folder.FreeSpace === 'number'
                ? folder.Path + ' (' + formatBytes(folder.FreeSpace) + ')' : folder.Path;

            return '<option value="' + escapeHtml(folder.Path) + '"'
                + (folder.Path === server.ActiveDirectory ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
        }).join('');

        // Détail illisible : sans profil ni dossier, la demande partirait sans ce serveur, donc vers
        // un autre. « Demander » reste grisé tant qu'il est choisi.
        var blocked = !!server && !(profiles.length && folders.length);
        var send = backdrop.querySelector('.mc-seerr-send');
        var message = backdrop.querySelector('.mc-seerr-message');

        if (blocked) {
            send.setAttribute('aria-disabled', 'true');
            message.textContent = t('server.unreadable', [server.Name]);
        } else if (backdrop.mcNoServer) {
            if (!backdrop.mcSending) {
                send.removeAttribute('aria-disabled');
            }

            message.textContent = '';
        }

        backdrop.mcNoServer = blocked;
    }

    /** Serveur, profil et dossier choisis, ou rien si la section n'a pas pu se remplir. */
    function chosenOptions(backdrop) {
        var section = backdrop.querySelector('.mc-seerr-advanced');

        if (!section || section.hidden) {
            return null;
        }

        var server = section.querySelector('.mc-seerr-server').value;
        var profile = section.querySelector('.mc-seerr-profile').value;
        var folder = section.querySelector('.mc-seerr-folder').value;

        return server !== '' && profile !== '' && folder !== ''
            ? { ServerId: parseInt(server, 10), ProfileId: parseInt(profile, 10), RootFolder: folder }
            : null;
    }

    // Cases que l'utilisateur peut cocher ; `regular` écarte les épisodes spéciaux, que
    // « tout sélectionner » ne coche pas, comme chez Jellyfin Enhanced.
    function seasonPicks(backdrop, regular) {
        return Array.prototype.slice.call(backdrop.querySelectorAll('.mc-seerr-pick:not([disabled])'))
            .filter(function (box) { return !regular || box.getAttribute('data-special') !== 'true'; });
    }

    function syncSelectAll(backdrop) {
        var all = backdrop.querySelector('.mc-seerr-all');

        if (!all) {
            return;
        }

        var boxes = seasonPicks(backdrop, true);
        var checked = boxes.filter(function (box) { return box.checked; }).length;

        all.checked = checked > 0 && checked === boxes.length;
        all.indeterminate = checked > 0 && checked < boxes.length;
    }

    /**
     * À la télécommande, le focus ne doit pas quitter la fenêtre. tvfocus.js (appli Android TV) envoie sur
     * la barre du haut tout Haut qui ne déplace pas le focus, sauf depuis un dialogue de jellyfin, ce que
     * notre fenêtre n'est pas (essai du 2026-11-21 : Haut depuis le haut de la fiche tombait sur les onglets).
     * Un focus qui arrive hors de la fenêtre, et hors d'un dialogue de jellyfin, revient au dernier
     * contrôle de la fenêtre. Le garde s'efface avec la fenêtre.
     */
    function keepFocusInside(backdrop) {
        if (layoutCardClass() !== ' show-focus') {
            return;
        }

        var last = null;
        var top = 0;
        var body = backdrop.querySelector('.mc-seerr-body, .mc-prefs-body');
        // Le défilement du corps au moment de la touche : l'aller-retour du focus ne doit pas le déplacer.
        var restore = function () {
            if (body) {
                body.scrollTop = backdrop.mcKeep != null ? backdrop.mcKeep : top;
            }
        };
        var guard = function (event) {
            if (!backdrop.parentNode) {
                document.removeEventListener('focusin', guard, true);
                return;
            }

            if (backdrop.contains(event.target)) {
                last = event.target;
            } else if (last && !(event.target.closest && event.target.closest('.dialogContainer, .dialog'))) {
                last.focus({ preventScroll: true });
                restore();
                window.requestAnimationFrame(function () {
                    restore();
                    window.setTimeout(restore, 150);
                });
            }
        };

        backdrop.addEventListener('keydown', function () {
            top = body ? body.scrollTop : 0;
            backdrop.mcKeep = null;
        }, true);

        document.addEventListener('focusin', guard, true);
    }

    function wireRequestDialog(backdrop, button, mediaType, tmdbId, name) {
        backdrop.mcOpenedAt = Date.now();
        keepFocusInside(backdrop);

        backdrop.addEventListener('click', function (event) {
            // Un clic hors de la fenêtre la ferme, comme n'importe quelle boîte de dialogue.
            if (event.target === backdrop || event.target.classList.contains('mc-seerr-cancel')) {
                closeSeasonDialog();
                return;
            }

            if (event.target.classList.contains('mc-seerr-send')) {
                sendRequest(backdrop, button, mediaType, tmdbId, name);
            }
        });

        backdrop.addEventListener('change', function (event) {
            if (event.target.classList.contains('mc-seerr-server')) {
                fillServerDetails(backdrop);
                return;
            }

            if (event.target.classList.contains('mc-seerr-all')) {
                seasonPicks(backdrop, true).forEach(function (box) {
                    box.checked = event.target.checked;
                });
            }

            syncSelectAll(backdrop);
        });

        backdrop.addEventListener('keydown', function (event) {
            if (isCloseKey(event)) {
                event.preventDefault();

                if (backdrop.mcCloseList) {
                    backdrop.mcCloseList(false);
                    return;
                }

                closeSeasonDialog();
                return;
            }

            // Annuler/Fermer/Demander et la case : un OK maintenu n'agit qu'une fois, et pas dans la
            // foulée de l'appui qui a ouvert la fenêtre.
            if (swallowEnter(event, backdrop)) {
                return;
            }

            toggleOnEnter(event);
        });
    }

    /**
     * À la télécommande, la liste déroulante native est la liste système d'Android : blanche,
     * impossible à colorer par le CSS (essai du 2026-11-15 sur une Freebox Pop). Chaque liste du
     * serveur, du profil et du dossier est donc doublée d'un bouton et d'une liste aux couleurs de
     * la fenêtre ; le select d'origine reste dans la page, caché, et garde la valeur choisie.
     */
    function enhanceSelectsForTv(backdrop) {
        if (layoutCardClass() !== ' show-focus') {
            return;
        }

        Array.prototype.forEach.call(backdrop.querySelectorAll('.mc-seerr-field select'), function (select) {
            tvSelect(backdrop, select);
        });
    }

    function tvSelect(backdrop, select) {
        var field = select.parentNode;
        var title = field.querySelector('label');
        var button = document.createElement('button');
        var list = document.createElement('div');

        button.type = 'button';
        button.className = 'mc-seerr-choice';
        button.setAttribute('aria-haspopup', 'listbox');
        button.setAttribute('aria-expanded', 'false');
        list.className = 'mc-seerr-choices';
        list.setAttribute('role', 'listbox');
        list.hidden = true;
        select.setAttribute('tabindex', '-1');
        select.setAttribute('aria-hidden', 'true');
        field.appendChild(button);
        field.appendChild(list);

        function sync() {
            var current = select.options[select.selectedIndex];

            // Serveur sans profils ou sans dossiers : un bouton vide ne doit pas être sélectionnable.
            button.textContent = current ? current.text : '—';
            button.disabled = !current;
            button.setAttribute('aria-label', (title ? title.textContent + ' : ' : '') + button.textContent);
        }

        function close(fromHistory) {
            if (list.hidden) {
                return;
            }

            list.hidden = true;
            button.setAttribute('aria-expanded', 'false');
            backdrop.mcCloseList = null;

            // Fermée autrement que par Retour : on rend l'étape d'historique prise à l'ouverture.
            if (fromHistory !== true) {
                try {
                    if (window.history.state && window.history.state.mcList) {
                        backdrop.mcIgnorePop = true;
                        window.history.back();
                    }
                } catch (error) {
                    backdrop.mcIgnorePop = false;
                }
            }

            if (document.activeElement && list.contains(document.activeElement)) {
                button.focus();
            }
        }

        function open() {
            var options = Array.prototype.slice.call(select.options);

            if (!options.length) {
                return;
            }

            list.innerHTML = '';
            options.forEach(function (option, index) {
                var item = document.createElement('button');

                item.type = 'button';
                item.className = 'mc-seerr-opt';
                item.setAttribute('role', 'option');
                item.setAttribute('aria-selected', index === select.selectedIndex ? 'true' : 'false');
                item.setAttribute('data-index', String(index));
                item.textContent = option.text;
                list.appendChild(item);
            });

            if (backdrop.mcCloseList) {
                backdrop.mcCloseList(false);
            }

            list.hidden = false;
            button.setAttribute('aria-expanded', 'true');
            backdrop.mcCloseList = close;

            try {
                var copy = {};
                var state = window.history.state;

                for (var key in state || {}) {
                    if (has(state, key)) {
                        copy[key] = state[key];
                    }
                }

                copy.mcDialog = true;
                copy.mcList = true;
                window.history.pushState(copy, '');
            } catch (error) {
                // Sans historique, Retour et Échap ferment toujours la liste par le clavier.
            }

            (list.querySelector('[aria-selected="true"]') || list.firstChild).focus();
        }

        button.addEventListener('click', function () {
            if (list.hidden) {
                open();
            } else {
                close(false);
            }
        });

        list.addEventListener('click', function (event) {
            var item = event.target.closest ? event.target.closest('.mc-seerr-opt') : null;

            if (!item) {
                return;
            }

            select.selectedIndex = parseInt(item.getAttribute('data-index'), 10);
            select.dispatchEvent(new Event('change', { bubbles: true }));
            sync();
            close(false);
            button.focus();
        });

        // Le focus qui quitte la liste (en descendant vers « Demander », par exemple) la referme.
        list.addEventListener('focusout', function (event) {
            var next = event.relatedTarget;

            if (next && (list.contains(next) || next === button)) {
                return;
            }

            close(false);
        });

        select.addEventListener('change', sync);

        if (window.MutationObserver) {
            new MutationObserver(sync).observe(select, { childList: true });
        }

        sync();
    }

    /** Le message est sous la liste des saisons : sur une fenêtre basse, il faut défiler jusqu'à lui. */
    function revealMessage(backdrop) {
        var body = backdrop.querySelector('.mc-seerr-body');
        body.scrollTop = body.scrollHeight;
    }

    function sendRequest(backdrop, button, mediaType, tmdbId, name) {
        var send = backdrop.querySelector('.mc-seerr-send');
        var message = backdrop.querySelector('.mc-seerr-message');
        var key = seerrKey(mediaType, tmdbId);
        var body = { MediaType: mediaType, TmdbId: tmdbId };

        // Pas de double envoi : le bouton reste atteignable (voir plus bas), c'est donc ici qu'on le garde.
        if (send.getAttribute('aria-disabled') === 'true') {
            return;
        }

        var options = chosenOptions(backdrop);
        var seasons = null;

        if (mediaType === 'tv') {
            seasons = Array.prototype.slice.call(backdrop.querySelectorAll('.mc-seerr-pick:checked'))
                .map(function (box) { return parseInt(box.value, 10); });

            if (!seasons.length) {
                message.textContent = t('seasons.pick');
                revealMessage(backdrop);
                return;
            }

            body.Seasons = seasons;
        }

        if (options) {
            body.ServerId = options.ServerId;
            body.ProfileId = options.ProfileId;
            body.RootFolder = options.RootFolder;
        }

        message.textContent = '';
        // `aria-disabled` et non `disabled` : un bouton désactivé perd le focus, et la fenêtre
        // n'avait plus de sélection à la télécommande pendant l'envoi.
        send.setAttribute('aria-disabled', 'true');
        send.textContent = t('sending');
        backdrop.mcSending = true;

        seerrPost('Request', body).then(function (answer) {
            noteRequested(button, key, answer);

            // La fenêtre d'un autre titre a pu s'ouvrir pendant l'envoi : celle-ci seule se ferme.
            if (backdrop.parentNode) {
                closeSeasonDialog();
            }

            if (seasons) {
                showToast(t('toast.seasons', [seasons.length, name]));
            }
        }, function (response) {
            return seerrFailure(response).then(function (failure) {
                var spec = SEERR_STATES[failure];

                // Fenêtre refermée avant la réponse : l'échec se dit sur la carte et en message.
                if (!backdrop.parentNode) {
                    showSeerrFailure(button, failure);
                    showToast(t('seerr.aria', [t(spec.label), name]) + (spec.hint ? '. ' + t(spec.hint) : ''));
                    return;
                }

                var known = failure === 'user-not-found' || failure === 'forbidden' || failure === 'offline';

                // Un refus s'explique dans la fenêtre même (le libellé seul ne dit pas quoi faire),
                // et en message temporaire, comme sur la carte.
                message.textContent = known
                    ? t(spec.label) + (spec.hint ? ' ' + t(spec.hint) : '')
                    : t(seasons ? 'request.failedSeasons' : 'state.error');

                if (known && spec.hint) {
                    showToast(t(spec.hint));
                }

                backdrop.mcSending = false;

                if (!backdrop.mcNoServer) {
                    send.removeAttribute('aria-disabled');
                }

                send.textContent = t('dialog.send');
                revealMessage(backdrop);
            });
        }).catch(function (error) {
            log('demande impossible', error);
        });
    }

    // Touche Retour des télécommandes : Tizen (Samsung), webOS (LG).
    var TV_BACK_KEYS = [10009, 461];

    /**
     * Échap, ou Retour d'une télécommande. Sans cela, Retour sur une fenêtre ouverte passait
     * à Jellyfin, qui quittait la page derrière elle ; `preventDefault` le lui retire, son
     * écouteur ignorant les touches déjà traitées.
     */
    function isCloseKey(event) {
        return event.key === 'Escape' || TV_BACK_KEYS.indexOf(event.keyCode) !== -1;
    }

    /**
     * Une fenêtre ouverte prend une étape dans l'historique, comme les fenêtres de Jellyfin
     * (`dialogHelper`). Dans une appli Android TV, la touche Retour n'arrive jamais à la page
     * comme une touche : l'appli revient en arrière dans l'historique, ou se ferme quand il
     * n'y a plus rien. Mesuré sur une box Freebox Pop : Retour laissait la fenêtre ouverte,
     * puis quittait l'appli. Avec cette étape, il la ferme (écouteur `popstate` de watch()).
     * L'état du routeur de Jellyfin est recopié tel quel : il ne voit aucun changement.
     *
     * L'appli Android ne revient en arrière que si `appRouter.canGoBack()` l'y autorise ; sur
     * l'accueil, il ne le fait que si un `.dialogContainer` existe (lu dans jellyfin-web 12.1),
     * sinon l'appli se ferme. La fenêtre en porte donc un, vide et caché : les autres usages de
     * cette classe chez Jellyfin cherchent un `.dialog.opened` dedans et ne le voient pas.
     */
    function markDialogInHistory(backdrop) {
        var marker = document.createElement('div');
        marker.className = 'dialogContainer';
        marker.setAttribute('aria-hidden', 'true');
        marker.style.setProperty('display', 'none', 'important');
        backdrop.appendChild(marker);
        takeHistoryStep();
    }

    /** L'étape d'historique d'une fenêtre ; rien à faire si elle est déjà là. */
    function takeHistoryStep() {
        try {
            var state = window.history.state;

            if (state && state.mcDialog) {
                return;
            }

            var copy = {};
            for (var key in state || {}) {
                if (has(state, key)) {
                    copy[key] = state[key];
                }
            }

            copy.mcDialog = true;
            window.history.pushState(copy, '');
        } catch (error) {
            // Sans historique, Échap et le Retour d'une télécommande ferment toujours.
        }
    }

    /**
     * Fermée autrement que par Retour (Échap, Retour d'une TV Samsung, un bouton), la fenêtre
     * rend son étape : sinon le Retour suivant tomberait dans le vide.
     */
    function unmarkDialogInHistory() {
        try {
            if (window.history.state && window.history.state.mcDialog) {
                window.history.back();
            }
        } catch (error) {
            // Rien à rendre.
        }
    }

    // Dernier Entrée vu : son heure, s'il a été relâché depuis, et le verdict rendu pour CET évènement.
    var lastEnter = { event: null, at: 0, released: true, repeated: false };

    /**
     * Vrai si cet Entrée n'est que la suite d'un OK maintenu. Mesuré sur une Freebox Pop (WebView
     * Android 156, `input keyevent --longpress KEYCODE_DPAD_CENTER`) : le maintien envoie DEUX keydown
     * Entrée dont aucun n'a `repeat` à vrai, le second sur la tuile « Mes rangées » quand le premier
     * a fermé le panneau, puis UN SEUL keyup. `event.repeat` ne suffit donc pas : est aussi répété, quelle
     * que soit sa cible, un Entrée reçu sans keyup depuis le précédent et à moins de ENTER_REPEAT_MS
     * (ce délai couvre un keyup perdu). Le verdict est mémorisé par évènement, pour que plusieurs écouteurs
     * (fenêtre, case) en rendent le même ; l'heure se met à jour même quand l'Entrée est ignoré, si bien
     * qu'un maintien long reste ignoré.
     */
    function isRepeatedEnter(event) {
        if (lastEnter.event === event) {
            return lastEnter.repeated;
        }

        var now = Date.now();
        var gap = now - lastEnter.at;
        var repeated = !!event.repeat
            || (!lastEnter.released && gap >= 0 && gap < ENTER_REPEAT_MS);

        lastEnter = { event: event, at: now, released: false, repeated: repeated };

        return repeated;
    }

    /** La touche OK est relâchée : le prochain Entrée est un nouvel appui (voir isRepeatedEnter). */
    function releaseEnter(event) {
        if (event.keyCode === 13) {
            lastEnter.released = true;
        }
    }

    /**
     * Vrai si, à la télécommande, cet Entrée tombe dans les TV_OPEN_GRACE_MS qui suivent l'ouverture
     * de la fenêtre : c'est l'appui qui l'a ouverte, maintenu, et il arrive sur son premier bouton
     * (Annuler), qui la fermerait aussitôt.
     */
    function isOpeningEnter(event, backdrop) {
        return event.keyCode === 13 && !!backdrop.mcOpenedAt && layoutCardClass() === ' show-focus'
            && Date.now() - backdrop.mcOpenedAt < TV_OPEN_GRACE_MS;
    }

    /**
     * Écarte l'Entrée d'un OK maintenu avant qu'il n'agisse sur un bouton ou une case de la fenêtre.
     * `preventDefault` retire au bouton son clic natif. Renvoie vrai quand l'évènement est écarté.
     */
    function swallowEnter(event, backdrop) {
        if (event.keyCode !== 13) {
            return false;
        }

        // Les deux sont évalués : l'heure de cet Entrée doit être retenue même dans la période d'ouverture.
        var repeated = isRepeatedEnter(event);

        if (repeated || isOpeningEnter(event, backdrop)) {
            event.preventDefault();
            return true;
        }

        return false;
    }

    /**
     * OK de la télécommande sur une case à cocher : la coche, comme les cases de Jellyfin.
     * Un navigateur ne coche qu'à la barre d'espace ; la télécommande n'envoie qu'Entrée.
     */
    function toggleOnEnter(event) {
        var target = event.target;

        // OK maintenu : seul l'appui initial agit, sinon la case clignotait à chaque répétition.
        if (event.keyCode === 13 && target.tagName === 'INPUT' && target.type === 'checkbox'
            && !isRepeatedEnter(event)) {
            event.preventDefault();
            target.click();
        }
    }

    function wireSeerr(section) {
        section.addEventListener('click', function (event) {
            var info = event.target.closest ? event.target.closest('.mc-info') : null;

            if (info) {
                event.preventDefault();
                event.stopPropagation();
                openDetailsDialog(info);
                return;
            }

            var button = event.target.closest ? event.target.closest('.mc-seerr') : null;

            if (!button) {
                return;
            }

            // La carte d'un titre absent n'a pas de lien, mais jellyfin-web écoute les clics
            // de toute la page : celui-ci ne doit rien déclencher d'autre.
            event.preventDefault();
            event.stopPropagation();

            if (!seerrActs(button, button.getAttribute('data-state'))) {
                // À la télécommande, il n'y a pas de bouton « i » (il ne serait pas atteint) : OK sur
                // un titre déjà demandé ouvre la fiche, en lecture seule. Un titre disponible reste inerte.
                if (layoutCardClass() === ' show-focus' && has(DETAILS_STATES, button.getAttribute('data-state'))) {
                    openDetailsDialog(button);
                }

                return;
            }

            // Une série ouvre toujours la fenêtre ; un film, avec les options avancées ou à la
            // télécommande (où rien ne part sans avoir pu lire le synopsis, et sans OK accidentel).
            if (layoutCardClass() === ' show-focus') {
                // À la télécommande, un titre à demander s'ouvre en deux étapes : le synopsis d'abord
                // (rien ne part), puis les saisons ou les options seules, ou l'envoi direct d'un film.
                openDetailsDialog(button, true);
            } else if (button.getAttribute('data-media') === 'tv' || seerrAdvanced) {
                openRequestDialog(button).catch(function (error) {
                    log('fenêtre de demande impossible', error);
                });
            } else {
                requestMovie(button).catch(function (error) {
                    log('demande à Seerr impossible', error);
                });
            }
        });
    }

    // ------------------------------------------------------------------
    // Rangées
    // ------------------------------------------------------------------

    function buildRow(title, cardsHtml, withProbe) {
        var section = document.createElement('div');
        var headingId = 'mc-row-title-' + (++sequence);

        section.className = 'verticalSection ' + ROW_CLASS + (onLightBackground ? ' mc-on-light' : '');
        // Un nom accessible n'est lu que sur un élément qui a un rôle : sans lui, `aria-labelledby`
        // d'un simple <div> est ignoré.
        section.setAttribute('role', 'group');
        section.setAttribute('aria-labelledby', headingId);

        section.innerHTML =
            // En-tête au format natif : le thème stylise `.sectionTitleContainer` et
            // `.sectionTitle-cards`, pas un conteneur inventé pour l'occasion.
            '<div class="sectionTitleContainer sectionTitleContainer-cards padded-left mc-row-header">'
            + '<h2 id="' + headingId + '" class="sectionTitle sectionTitle-cards">' + escapeHtml(title) + '</h2>'
            + '</div>'
            + '<div class="mc-strip-wrap">'
            // L'étalon d'abord : il doit exister avant même que la bande soit remplie.
            + (withProbe ? probeStrip() : '')
            + '<button type="button" class="mc-arrow mc-arrow-prev" tabindex="-1" aria-hidden="true">&#10094;</button>'
            // `scrollX` est la classe que `allowSwipe()` de Jellyfin cherche pour ne pas
            // interpréter un défilement horizontal comme un changement d'onglet ;
            // `itemsContainer` apporte la gouttière entre cartes définie par le thème.
            + '<div class="mc-strip itemsContainer scrollSlider focuscontainer-x scrollX hiddenScrollX smoothScrollX'
            + tvStripClass() + '" role="list">' + (cardsHtml || '') + '</div>'
            + '<button type="button" class="mc-arrow mc-arrow-next" tabindex="-1" aria-hidden="true">&#10095;</button>'
            + '</div>';

        // En quittant l'accueil, jellyfin-web 12.1 appelle `pause()` sur chaque `.itemsContainer`
        // qu'il contient, sans vérifier qu'elle existe (`homeSections.pause`, lu dans son code) :
        // sur nos bandes, simples `div`, l'exception remontait jusqu'à React, qui remplaçait la
        // page par son écran d'erreur. Elles n'ont rien à suspendre ni à reprendre.
        var containers = section.querySelectorAll('.itemsContainer');
        for (var i = 0; i < containers.length; i++) {
            containers[i].pause = pauseNothing;
            containers[i].resume = resumeNothing;
        }

        wireArrows(section);
        wireCardLinks(section);
        wireTvGlide(section.querySelector('.mc-strip'));
        watchImages(section.querySelector('.mc-strip'));
        return section;
    }

    // Le contrat d'un `emby-itemscontainer` qui n'a rien à faire : voir buildRow().
    function pauseNothing() {
    }

    function resumeNothing() {
        return Promise.resolve();
    }

    /**
     * Ouvre les cartes par le routeur de Jellyfin, comme ses propres cartes.
     *
     * Nos liens sont relatifs (`#/details?…`). Dans un navigateur, la page vient de
     * `/web/` et le lien reste sur elle. Dans l'appli d'une TV, la page est
     * `file:///www/index.html` et le lien se résout en `file:///www/#/details…`, une autre
     * adresse : mesuré sur une TV Samsung, l'appli quittait sa page et restait sur un écran
     * vide, sans retour possible. Jellyfin passe toujours par `appRouter.show`, que le client
     * expose sous `Emby.Page` ; un clic modifié (nouvel onglet) garde le lien.
     */
    function wireCardLinks(section) {
        section.addEventListener('click', function (event) {
            var link = event.target.closest ? event.target.closest('a.itemAction') : null;
            var router = window.Emby && window.Emby.Page;

            if (!link || !router || typeof router.show !== 'function' || event.defaultPrevented
                || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
                return;
            }

            event.preventDefault();
            router.show(link.getAttribute('href'));
        });

        // OK de la télécommande sur une carte focalisée : ouvre son lien, comme un clic.
        section.addEventListener('keydown', function (event) {
            var card = event.target;

            // OK maintenu : seul l'appui initial agit, sinon chaque répétition rouvre la fenêtre
            // (la WebView d'une box n'y met pas toujours `repeat` : voir isRepeatedEnter).
            if (event.keyCode !== 13 || !card.classList || !card.classList.contains('focusable')
                || !card.classList.contains('card') || isRepeatedEnter(event)) {
                return;
            }

            // Le lien de la carte, ou à défaut son bouton de demande à Seerr.
            var target = card.querySelector('a.itemAction') || card.querySelector('.mc-seerr');

            if (target) {
                event.preventDefault();
                target.click();
            }
        });
    }

    // Durée du glissement d'une bande à la télécommande : à 270 ms, comme Jellyfin, il paraissait lent.
    var TV_GLIDE_MS = 150;

    /**
     * À la télécommande, le défileur de jellyfin-web place la bande par
     * `scrollTo({ left, behavior: 'instant' })` : elle sautait d'une carte à l'autre alors que les
     * rangées natives coulissent (mesuré sur une box Freebox). `behavior` l'emporte sur la règle
     * CSS `scroll-behavior`, on anime donc ici la position demandée.
     */
    function wireTvGlide(strip) {
        var direct = strip.scrollTo;
        var frame = 0;

        if (typeof direct !== 'function' || typeof window.requestAnimationFrame !== 'function') {
            return;
        }

        strip.scrollTo = function (options) {
            // Le nouvel appel l'emporte : un appui répété repart de là où la bande en est.
            window.cancelAnimationFrame(frame);

            if (!options || typeof options.left !== 'number' || layoutCardClass() !== ' show-focus'
                || prefersReducedMotion()) {
                direct.apply(strip, arguments);
                return;
            }

            var from = strip.scrollLeft;
            var to = Math.max(0, Math.min(options.left, strip.scrollWidth - strip.clientWidth));
            var start = Date.now();

            (function step() {
                var rest = 1 - Math.min(1, (Date.now() - start) / TV_GLIDE_MS);

                strip.scrollLeft = to - (to - from) * rest * rest;

                if (rest > 0) {
                    frame = window.requestAnimationFrame(step);
                }
            }());
        };
    }

    function wireArrows(section) {
        var strip = section.querySelector('.mc-strip');
        var previous = section.querySelector('.mc-arrow-prev');
        var next = section.querySelector('.mc-arrow-next');

        function refresh() {
            previous.disabled = strip.scrollLeft <= 4;
            next.disabled = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 4;
        }

        function scrollBy(direction) {
            var amount = direction * Math.round(strip.clientWidth * 0.8);

            // Les moteurs anciens exposent scrollBy(x, y) sans accepter d'objet d'options :
            // passer un objet y produirait un défilement NaN plutôt qu'une erreur.
            // Un défilement animé ignore la règle CSS `scroll-behavior` dès qu'on le demande par
            // script : on respecte donc ici la préférence « réduire les animations ».
            if (supportsSmoothScroll && !prefersReducedMotion()) {
                strip.scrollBy({ left: amount, behavior: 'smooth' });
            } else {
                strip.scrollLeft += amount;
            }
        }

        previous.addEventListener('click', function () { scrollBy(-1); });
        next.addEventListener('click', function () { scrollBy(1); });
        strip.addEventListener('scroll', refresh, { passive: true });

        section.refreshArrows = refresh;

        // Après un redimensionnement, la bande et les cartes peuvent changer de largeur plus tard
        // (mise en page de Jellyfin, animation du thème) : le débordement n'est connu qu'à la fin.
        // Les cartes ont toutes la même largeur, observer la première suffit. Les anciens moteurs
        // n'ont pas cet observateur, et leur fenêtre ne change pas de taille.
        if (window.ResizeObserver) {
            var observateur = new window.ResizeObserver(refresh);
            var carte = strip.querySelector('.card');

            observateur.observe(strip);
            if (carte) {
                observateur.observe(carte);
            }
        }

        // Les images arrivent après coup : l'état des flèches doit être recalculé.
        window.setTimeout(refresh, 0);
        window.setTimeout(refresh, 800);
    }

    /**
     * Fait apparaitre chaque image en fondu une fois chargee, au lieu de la laisser
     * surgir. L'evenement load ne remonte pas en bulle mais se capture ; une image
     * deja en cache est marquee immediatement, une image en erreur aussi — une
     * vignette cassee vaut mieux qu'une vignette invisible pour toujours.
     */
    function revealPoster(node) {
        var url = node.getAttribute('data-mc-bg');

        if (url) {
            node.removeAttribute('data-mc-bg');
            node.style.backgroundImage = "url('" + url + "')";
        }
    }

    /**
     * Une affiche n'est demandée qu'à l'approche de sa carte : posée en fond dès l'insertion, elle
     * était téléchargée même hors écran (environ 70 affiches à l'accueil par défaut, dont une
     * quinzaine visibles). Les cartes natives de Jellyfin sont différées de la même façon.
     */
    function deferPosters(root, attempt) {
        var pending = root.querySelectorAll('[data-mc-bg]');

        if (!pending.length) {
            return;
        }

        // Observée avant d'être dans la page, une carte ne reçoit jamais de notification
        // (constaté dans Chromium) : la rangée est construite hors du document, puis placée.
        // On attend qu'elle y soit : la pose suit aussitôt le plus souvent, d'où un premier essai
        // immédiat, puis un toutes les 200 ms ; au bout d'environ dix secondes, on charge tout.
        if (!root.isConnected) {
            if ((attempt || 0) < 50) {
                window.setTimeout(function () {
                    deferPosters(root, (attempt || 0) + 1);
                }, attempt ? 200 : 0);
                return;
            }

            for (var m = 0; m < pending.length; m++) {
                revealPoster(pending[m]);
            }
            return;
        }

        if (typeof window.IntersectionObserver !== 'function') {
            for (var i = 0; i < pending.length; i++) {
                revealPoster(pending[i]);
            }
            return;
        }

        // Un observateur par bande, relâché dès que sa dernière affiche est chargée.
        if (!root.mcPosterObserver) {
            root.mcPosterObserver = new window.IntersectionObserver(function (entries) {
                for (var j = 0; j < entries.length; j++) {
                    if (entries[j].isIntersecting) {
                        root.mcPosterObserver.unobserve(entries[j].target);
                        revealPoster(entries[j].target);
                    }
                }
            }, { rootMargin: '300px 500px' });
        }

        for (var k = 0; k < pending.length; k++) {
            root.mcPosterObserver.observe(pending[k]);
        }
    }

    // Affiches chargées d'avance au-delà de la carte qui prend le focus.
    var POSTERS_AHEAD = 5;

    /**
     * La marge de l'observateur n'agit pas dans une bande qui défile : à la télécommande, chaque
     * affiche n'arrivait qu'avec sa carte. Le focus d'une carte charge les suivantes.
     */
    function revealAhead(event) {
        var card = event.target.closest ? event.target.closest('.card') : null;

        for (var i = 0; card && i < POSTERS_AHEAD; i++) {
            card = card.nextElementSibling;
            var poster = card && card.querySelector('[data-mc-bg]');

            if (poster) {
                revealPoster(poster);
            }
        }
    }

    function watchImages(root) {
        deferPosters(root);

        function ready(img) {
            img.className += img.className.indexOf('mc-ready') === -1 ? ' mc-ready' : '';
        }

        var images = root.querySelectorAll('img');
        for (var i = 0; i < images.length; i++) {
            if (images[i].complete) {
                ready(images[i]);
            }
        }

        if (!root.mcWatchesImages) {
            root.mcWatchesImages = true;
            root.addEventListener('focusin', revealAhead);
            root.addEventListener('load', function (event) {
                if (event.target && event.target.tagName === 'IMG') {
                    ready(event.target);
                }
            }, true);
            root.addEventListener('error', function (event) {
                if (event.target && event.target.tagName === 'IMG') {
                    ready(event.target);
                }
            }, true);
        }
    }

    function fillRow(section, cardsHtml, emptyMessage) {
        var strip = section.querySelector('.mc-strip');
        // À la télécommande, la tuile « Personnaliser » est le dernier enfant de la bande de la
        // première rangée : elle reste en place (et son focus avec elle), seules les cartes changent.
        var tile = strip.querySelector('.mc-prefs-tile');

        if (tile) {
            while (tile.previousSibling) {
                strip.removeChild(tile.previousSibling);
            }
        } else {
            strip.innerHTML = '';
        }

        if (cardsHtml) {
            if (tile) {
                tile.insertAdjacentHTML('beforebegin', cardsHtml);
            } else {
                strip.innerHTML = cardsHtml;
            }

            watchImages(strip);
        } else {
            var empty = document.createElement('p');
            empty.className = 'mc-empty';
            empty.textContent = emptyMessage;
            section.appendChild(empty);
        }

        if (section.refreshArrows) {
            section.refreshArrows();
        }
    }

    // ------------------------------------------------------------------
    // Insertion dans la page d'accueil
    // ------------------------------------------------------------------

    /**
     * Vue que jellyfin-web garde dans le DOM en la cachant : `viewContainer.js` pose `hide` sur
     * son `.mainAnimatedPage`. Après accueil, fiche, bouton Accueil, l'ancien accueil y reste.
     */
    function inHiddenView(node) {
        return !!node.closest('.mainAnimatedPage.hide');
    }

    /** Le premier élément répondant au sélecteur hors des vues cachées. */
    function queryShown(selector) {
        var nodes = document.querySelectorAll(selector);

        for (var i = 0; i < nodes.length; i++) {
            if (!inHiddenView(nodes[i])) {
                return nodes[i];
            }
        }

        return null;
    }

    /**
     * Repère le conteneur des sections de l'onglet Accueil visible.
     * Jellyfin construit `.homeSectionsContainer` avec un div `.section{N}` par section.
     */
    function findSectionsContainer() {
        var candidates = document.querySelectorAll('#homeTab .homeSectionsContainer, .homeSectionsContainer');

        for (var i = 0; i < candidates.length; i++) {
            var candidate = candidates[i];

            // Ignore l'onglet Favoris et les vues cachées.
            if (candidate.closest('#favoritesTab') || inHiddenView(candidate)) {
                continue;
            }

            if (candidate.offsetParent !== null || candidate.children.length > 0) {
                return candidate;
            }
        }

        return null;
    }

    /**
     * Repère la section « Mes médias » : elle contient soit les boutons de bibliothèque,
     * soit des cartes de type CollectionFolder / UserView.
     */
    function findLibrarySection(container) {
        var sections = container.children;

        for (var i = 0; i < sections.length; i++) {
            var section = sections[i];

            if (section.classList.contains(ROW_CLASS)) {
                continue;
            }

            if (section.querySelector('.homeLibraryButton, .card[data-type="CollectionFolder"], .card[data-type="UserView"]')) {
                return section;
            }
        }

        return null;
    }

    /**
     * Masque les sections natives de Jellyfin pour ne laisser que les bibliothèques et nos
     * rangées. N'est appliqué qu'une fois nos rangées en place : si elles n'ont pas pu être
     * chargées, la page d'accueil reste celle de Jellyfin plutôt que de se retrouver vide.
     *
     * Seuls les conteneurs `.section{N}` construits par `loadSections()` sont visés. Un
     * autre plugin qui insère son propre élément dans ce conteneur n'est jamais masqué :
     * ce réglage sert à écarter les sections de Jellyfin, pas celles des voisins.
     */
    function hideNativeSections(container, librarySection) {
        var sections = container.children;

        for (var i = 0; i < sections.length; i++) {
            var section = sections[i];

            if (section === librarySection
                || section.classList.contains(ROW_CLASS)
                || !NATIVE_SECTION.test(section.className)) {
                continue;
            }

            section.classList.add('mc-hidden-native');
        }
    }


    /**
     * Décalage entre l'index d'une section dans les préférences du compte et l'index
     * de l'élément qui la porte dans le DOM.
     *
     * `getAllSectionsToShow` de jellyfin-web ajoute une section de bibliothèques EN TÊTE
     * sur les interfaces téléviseur quand l'ordre du compte n'en contient aucune : tout
     * glisse alors d'un cran, et `native:nextup` désignait la section voisine. Le
     * conteneur porte onze `.section{N}` sur ces interfaces contre dix ailleurs, ce qui
     * suffit à les reconnaître.
     */
    function nativeOffset(container, nativeLayout) {
        if (!container.querySelector('.section10')) {
            return 0;
        }

        var libraries = Object.prototype.hasOwnProperty.call(nativeLayout, 'smalllibrarytiles')
            || Object.prototype.hasOwnProperty.call(nativeLayout, 'librarybuttons');

        return libraries ? 0 : 1;
    }

    /**
     * Place nos rangées et les sections natives dans l'ordre configuré.
     *
     * Les nœuds concernés sont regroupés en un bloc contigu, à l'emplacement du premier
     * d'entre eux. Ce qui n'est pas géré — la rangée d'un autre plugin, par exemple — n'est
     * jamais déplacé ni supprimé, mais se retrouve après ce bloc s'il était intercalé :
     * dès lors que l'administrateur fixe un ordre, il faut bien que cet ordre soit contigu.
     *
     * Déplacer une section native est sans risque : `loadSection` de jellyfin-web la
     * retrouve par `querySelector('.section' + i)` sur le conteneur, où qu'elle s'y trouve.
     */
    /**
     * Déplace un nœud du conteneur en préservant la liaison aux données des sections
     * natives qu'il contient.
     *
     * `emby-itemscontainer.detachedCallback` met `fetchData`, `getItemsHtml` et
     * `parentContainer` à **null**. Or `loadSection` de jellyfin-web ne les assigne qu'une
     * seule fois, au montage de la page : rien ne les réassigne jamais. Un simple
     * `insertBefore`, qui détache puis rattache le nœud, suffit donc à rendre la section
     * définitivement incapable de se charger — elle reste avec sa classe `hide` et aucune
     * carte, et `resume()` n'y peut rien puisqu'il commence par `if (!this.fetchData)`.
     *
     * C'est ce qui vidait « À suivre » dès que l'ordre configuré la déplaçait.
     */
    function moveSection(container, node, before) {
        var containers = node.querySelectorAll('.itemsContainer');
        var saved = [];
        var i;

        for (i = 0; i < containers.length; i++) {
            saved.push({
                element: containers[i],
                fetchData: containers[i].fetchData,
                getItemsHtml: containers[i].getItemsHtml,
                parentContainer: containers[i].parentContainer
            });
        }

        container.insertBefore(node, before);

        for (i = 0; i < saved.length; i++) {
            var entry = saved[i];

            // Rien à restaurer si la liaison n'existait pas encore : la section n'avait pas
            // fini d'être montée, et jellyfin-web la renseignera lui-même.
            if (!entry.fetchData || entry.element.fetchData) {
                continue;
            }

            entry.element.fetchData = entry.fetchData;
            entry.element.getItemsHtml = entry.getItemsHtml;
            entry.element.parentContainer = entry.parentContainer;

            // La section n'avait peut-être jamais eu le temps de charger avant d'être
            // déplacée : `resume` relance la récupération, et ne fait rien si elle a
            // déjà eu lieu.
            if (typeof entry.element.resume === 'function') {
                entry.element.resume();
            }
        }
    }

    /**
     * Mesure la largeur d'une affiche NON classée et la publie dans `--mc-measured`.
     *
     * Les rangées classées placent leur chiffre à côté de l'affiche, et cette affiche
     * doit garder très exactement la taille de toutes les autres de la page. La calculer
     * est un piège : elle vaut la largeur de carte moins le padding de `.card`, moins la
     * marge de `.cardBox`, le tout dépendant du modèle de boîte — que le thème bascule
     * de `content-box` à `border-box` selon la présence de `aspect-ratio`. Trois valeurs
     * qu'un thème peut redéfinir, et une formule fausse d'un thème à l'autre.
     *
     * On lit donc la vraie valeur dans la page, sur une carte non classée : les nôtres
     * comme celles de Jellyfin conviennent, elles ont toutes la largeur native.
     *
     * C'est `.cardScalable` qui est mesuré, et non l'affiche elle-même : notre colonne
     * de rang tient la place d'un `.cardScalable`, et c'est donc SA largeur qu'il faut
     * reproduire. ElegantFin borde `.cardScalable` d'un pixel — mesurer l'affiche, qui
     * vit à l'intérieur, aurait rendu chaque affiche classée deux pixels trop étroite.
     */
    function measurePosterWidth(container) {
        var reference = findReference(container);

        if (!reference) {
            return false;
        }

        publishMetrics(reference, container);
        observePoster(reference, container);
        return true;
    }

    /**
     * Choisit l'affiche qui servira d'étalon.
     *
     * Notre propre sonde passe EN PREMIER. Elle est posée par la rangée classée
     * elle-même, donc présente dès l'insertion, alors qu'une carte native dépend d'une
     * requête qui peut n'avoir pas encore abouti — c'est cette course qui faisait
     * apparaître les rangées en petit une fois sur deux.
     *
     * La référence doit avoir la MÊME FORME que nos cartes classées. Prendre la
     * première carte venue ne marche pas : nos rangées sont insérées juste après
     * « Mes médias », dont les vignettes de bibliothèque sont au format PAYSAGE et
     * précèdent donc tout le reste dans le DOM. Leur largeur, copiée sur une affiche
     * 2:3, la gonflait de moitié — et le chiffre, qui se calcule à partir d'elle,
     * d'autant. « Continuer à regarder » pose le même piège.
     */
    function findReference(container) {
        var groupes = [
            container.querySelectorAll('.mc-probe .cardScalable'),
            container.querySelectorAll(
                '.overflowPortraitCard:not(.mc-ranked):not(.mc-probe) .cardScalable')
        ];

        for (var g = 0; g < groupes.length; g++) {
            for (var i = 0; i < groupes[g].length; i++) {
                var boite = groupes[g][i].getBoundingClientRect();

                // Une carte encore masquée mesure zéro : mieux vaut garder le repli que
                // publier une largeur nulle, qui ferait disparaître toutes les affiches.
                if (boite.width <= 0) {
                    continue;
                }

                // Second barrage, au cas où un thème réutiliserait la classe pour autre
                // chose : une affiche est haute d'une fois et demie sa largeur.
                var rapport = boite.height / boite.width;

                if (rapport > 1.3 && rapport < 1.7) {
                    return groupes[g][i];
                }
            }
        }

        return null;
    }

    /**
     * Mesure, et réessaie tant que rien n'a pu être relevé.
     *
     * La sonde rend l'échec très improbable, mais elle ne le rend pas impossible : une
     * feuille de thème qui arrive après nous, une rangée encore masquée, et le relevé
     * tombe à côté. Abandonner en silence, comme le faisait la version précédente,
     * condamnait la page entière jusqu'à son rechargement — la mesure n'ayant lieu
     * qu'une fois et `render()` refusant de rejouer tant qu'une rangée est en place.
     *
     * Les délais sont courts puis espacés : on rattrape la trame suivante sans faire
     * travailler un téléviseur pendant plusieurs secondes.
     */
    function ensureMeasured(container) {
        if (measureRetry !== null) {
            window.clearTimeout(measureRetry);
            measureRetry = null;
        }

        if (measurePosterWidth(container)) {
            return;
        }

        var restants = MEASURE_RETRIES.slice();

        (function reessayer() {
            if (!restants.length) {
                return;
            }

            measureRetry = window.setTimeout(function () {
                measureRetry = null;
                var cible = findSectionsContainer();

                if (!cible || !measurePosterWidth(cible)) {
                    reessayer();
                }
            }, restants.shift());
        })();
    }

    /**
     * Publie les deux mesures dont dépendent les rangées classées.
     *
     * `--mc-measured` est la largeur d'affiche. `--mc-card-chrome` est tout ce qui, dans une
     * carte, sépare son bord extérieur de l'affiche : le padding de `.card` et les marges de
     * `.cardBox`. Ces valeurs appartiennent au thème — ElegantFin met 0,375 em et 0,6 em, un
     * autre thème mettra autre chose — et les oublier suffit à faire ressortir l'affiche de
     * sa carte, où la carte voisine vient la recouvrir.
     */
    function publishMetrics(reference, container) {
        var carte = reference.closest('.card');
        var poster = reference.getBoundingClientRect().width;
        var chrome = carte ? carte.getBoundingClientRect().width - poster : 0;

        container.style.setProperty('--mc-measured', (Math.round(poster * 100) / 100) + 'px');
        container.style.setProperty(
            '--mc-card-chrome', (Math.round(Math.max(chrome, 0) * 100) / 100) + 'px');
    }

    var posterObserver = null;
    var posterObserved = null;
    var measureRetry = null;
    /* Délais de reprise de la mesure, en millisecondes. */
    var MEASURE_RETRIES = [80, 300, 900, 2500];

    /**
     * Surveille la carte de référence, et remesure dès que SA taille change.
     *
     * Le redimensionnement de fenêtre ne suffit pas. La feuille du thème est chargée par le
     * Custom CSS de Jellyfin, et rien ne garantit qu'elle soit arrivée quand nous mesurons :
     * si elle atterrit après, elle change la taille des cartes sans qu'aucun événement de
     * fenêtre ne se produise, et les rangées classées gardent la largeur d'avant. Une police
     * qui finit de charger, un panneau latéral qu'on replie, un changement d'onglet
     * produisent le même décalage.
     *
     * `ResizeObserver` manque sur les moteurs les plus anciens ; l'écouteur de
     * redimensionnement reste alors le seul filet, ce qui était le comportement précédent.
     */
    function observePoster(reference, container) {
        if (!window.ResizeObserver || posterObserved === reference) {
            return;
        }

        if (posterObserver) {
            posterObserver.disconnect();
        }

        posterObserved = reference;
        posterObserver = new ResizeObserver(function () {
            var boite = reference.getBoundingClientRect();

            // La référence n'est pas classée : les valeurs qu'on publie ne peuvent pas la
            // modifier en retour, donc pas de boucle à craindre.
            if (boite.width > 0) {
                publishMetrics(reference, container);
            }
        });
        posterObserver.observe(reference);
    }

    /**
     * Étend la bande jusqu'au bord réellement affiché, quand le navigateur montre
     * plus large que le document.
     *
     * Le critère n'est pas une comparaison de fenêtres — `window.innerWidth` contre
     * `documentElement.clientWidth` — mais le symptôme lui-même : notre bande
     * s'arrête-t-elle avant le bord visible ? C'est ce qui se mesure, et c'est ce que
     * l'utilisateur voit. La marge de 8 px évite de réagir à un arrondi ou à une barre
     * de défilement, et laisse donc une page ordinaire strictement inchangée.
     *
     * Seules les bandes CLASSÉES sont étendues. Leurs cartes portent une largeur en
     * pixels, posée en ligne : élargir leur conteneur ne les redimensionne pas. Une
     * carte ordinaire, elle, tient sa largeur d'un pourcentage que le thème résout
     * contre ce conteneur — l'élargir la ferait grossir et diverger des rangées
     * natives, soit l'inverse du but recherché.
     */
    function stretchStrips(container) {
        var bandes = container.querySelectorAll('.mc-row .mc-strip');

        for (var i = 0; i < bandes.length; i++) {
            var bande = bandes[i];

            if (!bande.querySelector('.mc-ranked')) {
                continue;
            }

            var boite = bande.getBoundingClientRect();
            // `visualViewport` et non `innerWidth` : ce dernier compte la barre de
            // défilement verticale, et les ~15 px qu'elle occupe sur un PC suffisaient à
            // étirer la bande sur une page ordinaire. `visualViewport` l'exclut, tout en
            // rendant bien la largeur affichée en « version pour ordinateur » sur
            // téléphone. Faute de mieux, la largeur du document : aucune extension.
            var affichee = window.visualViewport
                ? window.visualViewport.width
                : document.documentElement.clientWidth;
            var visible = affichee - boite.left;
            var rangee = bande.closest('.mc-row');

            if (!rangee) {
                continue;
            }

            if (visible - boite.width > 8) {
                rangee.style.setProperty('--mc-strip-width', Math.round(visible) + 'px');
            } else {
                rangee.style.removeProperty('--mc-strip-width');
            }
        }
    }

    function placeRows(container, rows, order, nativeLayout) {
        var byId = {};

        rows.forEach(function (row) {
            byId[row.mcRowId] = byId[row.mcRowId] || [];
            byId[row.mcRowId].push(row);
        });

        var managed = [];
        var offset = nativeOffset(container, nativeLayout);

        order.forEach(function (id) {
            if (byId[id]) {
                managed = managed.concat(byId[id]);
                return;
            }

            if (id.indexOf(NATIVE_PREFIX) !== 0) {
                return;
            }

            var type = id.substring(NATIVE_PREFIX.length);
            if (!Object.prototype.hasOwnProperty.call(nativeLayout, type)) {
                return;
            }

            // Absente de la page de cet utilisateur : simplement ignorée.
            var section = container.querySelector('.section' + (nativeLayout[type] + offset));
            if (section && section.parentNode === container) {
                managed.push(section);
            }
        });

        if (!managed.length) {
            return null;
        }

        // Le bloc prend la place du nœud géré qui vient en PREMIER DANS LE DOM — pas du
        // premier de l'ordre demandé. Le bloc occupe alors l'espace qu'il occupe déjà, et
        // ce nœud-là n'a pas à bouger : ancrer sur le premier de l'ordre le ferait au
        // contraire glisser derrière tous ceux qui le précèdent. Comme la section des
        // bibliothèques est presque toujours la première de la page, c'est elle que cela
        // laisse tranquille — et c'est celle que les autres plugins surveillent.
        var anchor = null;
        var kids = container.children;
        for (var i = 0; i < kids.length && !anchor; i++) {
            if (managed.indexOf(kids[i]) !== -1) {
                anchor = kids[i];
            }
        }

        if (!anchor) {
            // Aucune native identifiée : on retombe sur la disposition historique, juste
            // APRÈS les bibliothèques — les placer avant les ferait descendre.
            var library = findLibrarySection(container);
            anchor = library ? library.nextSibling : container.firstChild;
        }

        // Placement à déplacement minimal : un nœud déjà à sa place n'est pas touché.
        //
        // Ce n'est pas une optimisation, c'est une correction. Un MutationObserver rapporte
        // un nœud DÉPLACÉ dans addedNodes, comme s'il venait d'apparaître. Le plugin
        // Editor's Choice relance son injection dès qu'un nœud portant « section0 » est
        // ajouté ; réinsérer la section des bibliothèques alors qu'elle était déjà bien
        // placée lui faisait donc afficher une deuxième bannière.
        var before = anchor;

        managed.forEach(function (node) {
            if (node === before) {
                before = before.nextSibling;
                return;
            }

            moveSection(container, node, before);
        });

        // Décalage d'entrée : nos rangées arrivent l'une après l'autre plutôt que toutes
        // d'un bloc. Plafonné, sinon la dernière attendrait trop longtemps.
        rows.forEach(function (row, index) {
            row.style.animationDelay = Math.min(index * 55, 400) + 'ms';
        });

        ensureMeasured(container);
        stretchStrips(container);

        return findLibrarySection(container);
    }

    // ------------------------------------------------------------------
    // Chargement des données
    // ------------------------------------------------------------------

    /* Les réglages en cours de renouvellement, pour ne pas les redemander deux fois. */
    var optionsRefreshing = null;

    function loadOptions() {
        var current = options;
        var age = Date.now() - optionsTime;

        if (current && age < CACHE_TTL) {
            return Promise.resolve(current);
        }

        // Comme loadCached : périmés depuis peu, ils servent aussitôt et se renouvellent derrière.
        if (current && age < STALE_MAX) {
            if (optionsRefreshing !== current) {
                optionsRefreshing = current;
                getJson('MediaCarousel/ClientOptions').then(function (result) {
                    // Oubliés entre-temps (compte, préférences) : la réponse ne vaut plus.
                    if (options === current) {
                        options = result || {};
                        optionsTime = Date.now();
                    }
                }, function () {
                    optionsRefreshing = null;
                });
            }

            return Promise.resolve(current);
        }

        return getJson('MediaCarousel/ClientOptions').then(function (result) {
            options = result || {};
            optionsTime = Date.now();
            return options;
        });
    }

    function loadList(path, params) {
        return getJson(path, params).then(function (result) {
            return (result && result.Items) || [];
        }, function () {
            // Une section indisponible ne doit pas empêcher les autres de s'afficher. La liste
            // vide porte `failed` : une panne ne doit pas se lire comme « aucun titre ».
            var empty = [];
            empty.failed = true;
            return empty;
        });
    }

    /**
     * Mémorise le résultat d'une requête pendant CACHE_TTL. Un échec n'est jamais mémorisé :
     * une panne passagère ne doit pas condamner la rangée pour cinq minutes. Une réponse vide
     * de /Items l'est (genre sans titre dans une bibliothèque, aucun historique) : sans cela,
     * chaque retour sur l'accueil la redemandait. Une liste vide du plugin (« De retour »
     * sans ajout récent) n'est gardée que EMPTY_LIST_TTL : le serveur peut être en train de
     * la calculer, mais la redemander à chaque reconstruction de l'accueil coûtait une
     * requête de plus à chaque visite. Un rendu qui ne pose rien les oublie (voir
     * noteRenderOutcome) : le réessai de render() les redemande. Il oublie de même une réponse
     * vide de /Items (marque `forget`, durée de vie inchangée) : bibliothèque en cours d'analyse
     * ou compte neuf, tout est vide au premier essai et les réessais ne devaient pas rester
     * sourds cinq minutes. Une réponse non vide n'est jamais touchée.
     */
    function loadCached(path, params) {
        // Le compte fait partie de la clé : ces listes sont filtrées pour chaque appelant.
        var key = (window.ApiClient.getCurrentUserId() || '') + '|' + path + '|'
            + JSON.stringify(params || {});
        var entry = cache[key];
        var now = Date.now();

        if (entry && now - entry.time < (entry.ttl || CACHE_TTL)) {
            return Promise.resolve(entry.value);
        }

        // Une liste périmée depuis peu s'affiche aussitôt et se renouvelle derrière : le retour sur
        // l'accueil n'attend plus le serveur, qui répondait en plusieurs vagues. Une liste vide du
        // plugin aussi : sinon tout l'accueil l'attendait toutes les 45 s (un rendu qui ne pose rien
        // l'oublie, on attend alors le serveur). Pas pour une réponse de /Items mise de côté, ni
        // au-delà de STALE_MAX, où elle serait trop vieille.
        if (entry && !entry.forget && now - entry.time < STALE_MAX) {
            if (!entry.refreshing) {
                entry.refreshing = true;
                fetchCached(key, path, params, now).then(null, function () { /* garde l'ancienne */ }).then(function () {
                    entry.refreshing = false;
                });
            }

            return Promise.resolve(entry.value);
        }

        return fetchCached(key, path, params, now);
    }

    function fetchCached(key, path, params, now) {
        return loadList(path, params).then(function (value) {
            if (value.length) {
                cache[key] = { time: now, value: value };
            } else if (path === 'Items' && !value.failed) {
                cache[key] = { time: now, value: value, forget: true };
            } else if (!value.failed && path.indexOf('MediaCarousel/') === 0) {
                cache[key] = { time: now, value: value, ttl: EMPTY_LIST_TTL };
            }
            return value;
        });
    }

    /**
     * Interroge /Items en se restreignant aux bibliothèques publiées par le serveur.
     *
     * Sans restriction, /Items renvoie aussi le contenu des plugins de chaîne : le serveur
     * publie donc toujours les bibliothèques du compte. Une requête par bibliothèque
     * (`ParentId`, seul filtre d'ancêtre de /Items), fusionnées : triées par `compare` s'il
     * est fourni, sinon alternées pour que chaque bibliothèque soit représentée.
     */
    function loadScopedItems(params, compare) {
        // Liste vide : le compte n'a aucune bibliothèque de films ou de séries publiée. La lire
        // comme « pas de restriction » cherchait partout, chaînes et bibliothèques exclues comprises.
        if (options && options.LibraryIds && !options.LibraryIds.length) {
            return Promise.resolve([]);
        }

        var libraries = (options && options.LibraryIds) || [];

        if (!libraries.length) {
            return loadCached('Items', params);
        }

        return Promise.all(libraries.map(function (id) {
            var scoped = {};
            Object.keys(params).forEach(function (key) {
                scoped[key] = params[key];
            });
            scoped.ParentId = id;
            return loadCached('Items', scoped);
        })).then(function (lists) {
            var merged = [];

            if (compare) {
                merged = Array.prototype.concat.apply([], lists).sort(compare);
            } else {
                for (var round = 0; merged.length < params.Limit; round++) {
                    var added = false;
                    for (var i = 0; i < lists.length; i++) {
                        if (round < lists[i].length) {
                            merged.push(lists[i][round]);
                            added = true;
                        }
                    }
                    if (!added) {
                        break;
                    }
                }
            }

            var result = merged.slice(0, params.Limit);
            // Rien à montrer et au moins une bibliothèque en panne : le dire.
            result.failed = !result.length && lists.some(function (list) { return list.failed; });
            return result;
        });
    }

    /** Rejette une réponse en panne : la rangée « Parce que » doit la distinguer d'un historique vide. */
    function failWith(items) {
        if (items.failed) {
            throw new Error('/Items indisponible');
        }
    }

    function lastPlayedTime(item) {
        var date = item && item.UserData && item.UserData.LastPlayedDate;
        var time = date ? Date.parse(date) : NaN;
        return isNaN(time) ? 0 : time;
    }

    /**
     * Charge les titres d'un genre depuis l'API native de Jellyfin : requête indexée,
     * paginée et déjà filtrée selon les droits de l'utilisateur courant.
     */
    function loadCachedGenreItems(genreId, limit) {
        return loadScopedItems({
            UserId: window.ApiClient.getCurrentUserId(),
            GenreIds: genreId,
            IncludeItemTypes: 'Movie,Series',
            Recursive: true,
            Limit: limit,
            SortBy: 'Random',
            ImageTypeLimit: 1,
            EnableImageTypes: 'Primary',
            EnableTotalRecordCount: false
        });
    }

    /**
     * Repère le dernier film ou épisode terminé par l'utilisateur courant.
     *
     * On part du film ou de l'épisode, jamais de la série : Jellyfin ne considère une série lue
     * que si tous ses épisodes le sont, si bien qu'une série entamée puis abandonnée passerait
     * pour le dernier titre regardé. Un épisode ne porte pas de genres : on remonte alors à sa
     * série, qui sert de point de départ. Le tri par DatePlayed exige un utilisateur, qui est
     * bien fourni.
     */
    function loadLastWatched() {
        // Les données utilisateur portent la date de lecture : sous restriction, c'est elle
        // qui départage les bibliothèques.
        return loadScopedItems({
            UserId: window.ApiClient.getCurrentUserId(),
            IncludeItemTypes: 'Movie,Episode',
            IsPlayed: true,
            Recursive: true,
            Limit: 1,
            SortBy: 'DatePlayed',
            SortOrder: 'Descending',
            Fields: 'Genres,SeriesId',
            EnableImages: false,
            EnableUserData: true,
            EnableTotalRecordCount: false
        }, function (a, b) {
            return lastPlayedTime(b) - lastPlayedTime(a);
        }).then(function (items) {
            failWith(items);
            var item = items[0];

            if (item && item.Type === 'Episode') {
                return item.SeriesId ? loadSeriesSeed(item.SeriesId) : null;
            }

            return item && item.Genres && item.Genres.length ? item : null;
        });
    }

    /**
     * Charge la série d'un épisode regardé, pour ses genres. Une seule requête, sans
     * `ParentId` : l'épisode vient déjà d'une bibliothèque autorisée (loadLastWatched), et
     * sa série est dans la même. Une requête par bibliothèque n'y ajoutait que du bruit.
     */
    function loadSeriesSeed(seriesId) {
        return loadCached('Items', {
            UserId: window.ApiClient.getCurrentUserId(),
            Ids: seriesId,
            Recursive: true,
            Limit: 1,
            Fields: 'Genres',
            EnableImages: false,
            EnableTotalRecordCount: false
        }).then(function (items) {
            failWith(items);
            var series = items[0];
            return series && series.Genres && series.Genres.length ? series : null;
        });
    }

    /**
     * Charge d'autres titres partageant les genres du film indiqué.
     *
     * Deux genres au plus : au-delà, le filtre devient si large qu'il ne recommande plus
     * rien de particulier. Le titre de départ est exclu de sa propre rangée, et ne sont
     * proposés que des titres pas encore vus : une recommandation de ce qu'on a déjà regardé
     * n'en est pas une. Une série entamée reste proposée, Jellyfin ne la comptant lue que
     * lorsque tous ses épisodes le sont.
     */
    function loadBecauseItems(seed, limit) {
        return loadScopedItems({
            UserId: window.ApiClient.getCurrentUserId(),
            Genres: seed.Genres.slice(0, 2).join('|'),
            ExcludeItemIds: seed.Id,
            IsPlayed: false,
            IncludeItemTypes: 'Movie,Series',
            Recursive: true,
            Limit: limit,
            SortBy: 'Random',
            ImageTypeLimit: 1,
            EnableImageTypes: 'Primary',
            EnableTotalRecordCount: false
        });
    }

    /**
     * Compose le titre de la rangée à partir du gabarit configuré.
     * Un gabarit sans {0} est laissé tel quel.
     */
    function becauseTitle(template, name) {
        var pattern = template || t('fb.because');
        return pattern.indexOf('{0}') === -1 ? pattern : pattern.replace('{0}', name);
    }

    /** Silhouettes d'attente, aux dimensions exactes des cartes qu'elles précèdent. */
    function skeletonCards(count) {
        var html = '';
        for (var i = 0; i < count; i++) {
            html += nativeCard({ name: '', cardClass: 'mc-skeleton', ariaHidden: true });
        }
        return html;
    }

    /**
     * Les rangées de genre sont remplies quand elles approchent du champ de vision,
     * pour ne pas déclencher toutes les requêtes au chargement de la page.
     */
    /* Observateurs des rangées de genre pas encore chargées. Une rangée retirée avant d'avoir
       été vue gardait le sien, jamais déconnecté : sur une longue session TV, ils
       s'accumulaient. Ceux des rangées disparues sont relâchés au rendu suivant : une
       rangée neuve n'est pas encore dans la page quand son observateur est créé. */
    var genreObservers = [];

    function releaseDetachedGenreObservers() {
        genreObservers = genreObservers.filter(function (entry) {
            if (entry.section.isConnected) {
                return true;
            }
            entry.observer.disconnect();
            return false;
        });
    }

    function deferGenreRow(section, genre, limit) {
        var loaded = false;

        function load() {
            if (loaded) {
                return;
            }
            loaded = true;

            loadCachedGenreItems(genre.Id, limit).then(function (items) {
                fillRow(section, items.map(buildPlainCard).join(''), items.failed
                    ? t('genre.failed')
                    : t('genre.empty'));
            });
        }

        if (typeof window.IntersectionObserver !== 'function') {
            load();
            return;
        }

        var observer = new window.IntersectionObserver(function (entries) {
            for (var i = 0; i < entries.length; i++) {
                if (entries[i].isIntersecting) {
                    observer.disconnect();
                    genreObservers = genreObservers.filter(function (entry) { return entry.observer !== observer; });
                    load();
                    return;
                }
            }
        }, { rootMargin: '400px 0px' });

        observer.observe(section);
        genreObservers.push({ section: section, observer: observer });
    }

    // ------------------------------------------------------------------
    // Rendu
    // ------------------------------------------------------------------

    /**
     * Enchaîne les deux requêtes de la rangée personnalisée. Renvoie null dès que l'une
     * des deux ne donne rien : la rangée est alors simplement absente. Une panne renvoie
     * `{ failed: true }`.
     */
    function loadBecause(opts) {
        return loadLastWatched().then(function (seed) {
            if (!seed) {
                return null;
            }

            return loadBecauseItems(seed, opts.BecauseRowSize || 20).then(function (items) {
                failWith(items);
                return items.length ? { seed: seed, items: items } : null;
            });
        }).then(null, function () {
            return { failed: true };
        });
    }

    function collectRows(opts) {
        var globalSize = { limit: opts.GlobalRowSize || 10 };
        // Films et séries séparés : deux classements, chacun avec ses propres places.
        var globalSplit = opts.ShowGlobalRow && opts.GlobalSplit === true;
        var requests = [
            opts.ShowLocalRow ? loadCached('MediaCarousel/Top/Local', { limit: opts.LocalRowSize || 10 }) : [],
            opts.ShowAllTimeRow ? loadCached('MediaCarousel/Top/AllTime', { limit: opts.AllTimeRowSize || 10 }) : [],
            opts.ShowGlobalRow
                ? loadCached(globalSplit ? 'MediaCarousel/Top/GlobalMovies' : 'MediaCarousel/Top/Global', globalSize)
                : [],
            opts.ShowReturningRow ? loadCached('MediaCarousel/Rows/Returning', { limit: opts.ReturningRowSize || 20 }) : [],
            opts.ShowNeverPlayedRow ? loadCached('MediaCarousel/Rows/NeverPlayed', { limit: opts.NeverPlayedRowSize || 20 }) : [],
            opts.ShowStudioRow ? loadCached('MediaCarousel/Studios', { limit: opts.StudioRowSize || 20 }) : [],
            opts.ShowGenreRows ? loadCached('MediaCarousel/Genres', { limit: opts.GenreRowCount || 6 }) : [],
            opts.ShowBecauseRow ? loadBecause(opts) : null,
            globalSplit ? loadCached('MediaCarousel/Top/GlobalSeries', globalSize) : []
        ];

        return Promise.all(requests).then(function (results) {
            var rows = [];

            failedRows = {
                local: results[0].failed,
                alltime: results[1].failed,
                global: results[2].failed || results[8].failed,
                returning: results[3].failed,
                neverplayed: results[4].failed,
                studios: results[5].failed,
                genres: results[6].failed,
                because: !!results[7] && results[7].failed
            };

            function addRanked(entries, title) {
                if (entries.length) {
                    // `true` : une rangée classée emporte son propre étalon de mesure.
                    var row = buildRow(title, entries.map(buildRankedCard).join(''), true);

                    if (row.querySelector('.mc-seerr')) {
                        wireSeerr(row);
                        showKnownSeerrStates(row);
                    }

                    rows.push(row);
                }
            }

            function addPlain(entries, title) {
                if (entries.length) {
                    rows.push(buildRow(title, entries.map(function (entry) {
                        return entry.Item ? buildPlainCard(entry.Item, entry) : '';
                    }).join('')));
                }
            }

            // Un constructeur par identifiant de rangée : l'ordre d'affichage vient de la
            // configuration, plus du code.
            var builders = {
                local: function () {
                    addRanked(results[0], opts.LocalRowTitle || t('fb.local'));
                },
                alltime: function () {
                    addRanked(results[1], opts.AllTimeRowTitle || t('fb.alltime'));
                },
                // Séparés, films et séries restent une seule rangée pour l'ordre et pour le
                // panneau de personnalisation : ils se suivent, films d'abord.
                global: function () {
                    if (globalSplit) {
                        addRanked(results[2], opts.GlobalMoviesRowTitle || t('fb.movies'));
                        addRanked(results[8], opts.GlobalSeriesRowTitle || t('fb.series'));
                    } else {
                        addRanked(results[2], opts.GlobalRowTitle || t('fb.global'));
                    }
                },
                returning: function () {
                    addPlain(results[3], opts.ReturningRowTitle || t('fb.returning'));
                },
                neverplayed: function () {
                    addPlain(results[4], opts.NeverPlayedRowTitle || t('fb.never'));
                },
                // Rangée personnalisée : absente tant que l'utilisateur n'a terminé aucun
                // film, ou si aucun autre titre ne partage ses genres.
                because: function () {
                    if (results[7] && results[7].items && results[7].items.length) {
                        rows.push(buildRow(
                            becauseTitle(opts.BecauseRowTitle, results[7].seed.Name),
                            results[7].items.map(buildPlainCard).join('')));
                    }
                },
                studios: function () {
                    if (results[5].length) {
                        rows.push(buildRow(
                            opts.StudioRowTitle || t('fb.studio'),
                            results[5].map(buildTileCard).join('')));
                    }
                },
                genres: function () {
                    results[6].forEach(function (genre) {
                        // Des silhouettes occupent la bande en attendant le chargement
                        // differe : une rangee titree mais vide ressemble a une panne.
                        var row = buildRow(genre.Name, skeletonCards(6));
                        rows.push(row);
                        deferGenreRow(row, genre, opts.GenreRowItemCount || 20);
                    });
                }
            };

            var order = rowOrder(opts.RowOrder, opts.ManageNativeSections === true);

            order.forEach(function (id) {
                if (!Object.prototype.hasOwnProperty.call(builders, id)) {
                    // Une section native : elle existe déjà dans la page, rien à construire.
                    return;
                }

                var before = rows.length;
                builders[id]();

                // Les rangées de genre sont plusieurs sous un même identifiant.
                for (var i = before; i < rows.length; i++) {
                    rows[i].mcRowId = id;
                }
            });

            return { rows: rows, order: order };
        });
    }

    /* Préfixe des sections construites par Jellyfin lui-même. */
    var NATIVE_PREFIX = 'native:';

    /* Nos rangées seules : l'ordre de référence quand les natives ne sont pas gérées. */
    var PLUGIN_ROW_ORDER = ['local', 'alltime', 'global', 'returning', 'neverplayed', 'because', 'studios', 'genres'];

    /**
     * Ordre de référence quand les natives sont gérées : les bibliothèques, nos rangées,
     * puis les autres sections. C'est la disposition par défaut de Jellyfin, complétée.
     */
    var FULL_ROW_ORDER = [
        'native:smalllibrarytiles', 'native:librarybuttons',
        'local', 'alltime', 'global', 'returning', 'neverplayed', 'because', 'studios', 'genres',
        'native:activerecordings', 'native:resume', 'native:resumeaudio', 'native:resumebook',
        'native:livetv', 'native:nextup', 'native:latestmedia'
    ];

    /* Ce que Jellyfin place dans homesection{i} quand l'utilisateur n'a rien choisi : les
       dix entrées de DEFAULT_SECTIONS (jellyfin-web 12.1, src/constants/homeSectionType.ts). */
    var NATIVE_DEFAULT_LAYOUT = [
        'smalllibrarytiles', 'resume', 'resumeaudio', 'resumebook',
        'livetv', 'nextup', 'latestmedia', 'none', 'none', 'none'
    ];

    /* jellyfin-web rend DIX sections (`userSectionCount = 10` dans homesections.js),
       alors que l'ordre par défaut n'en nomme que huit : un compte qui a descendu
       « À suivre » en neuvième ou dixième position l'a bien dans ses préférences, et
       s'arrêter à huit revenait à ne pas la voir du tout. */
    var NATIVE_SECTION_COUNT = 10;

    /**
     * Normalise l'ordre configuré : les identifiants inconnus sont ignorés, et les entrées
     * absentes sont réinsérées **à leur place par défaut**, pas à la fin.
     *
     * C'est ce qui rend les mises à jour indolores : une configuration enregistrée avant
     * que les sections natives soient déplaçables ne cite aucune d'elles, et les remettre
     * à la fin les ferait toutes basculer sous nos rangées — la disposition de
     * l'utilisateur changerait sans qu'il ait rien demandé.
     */
    function rowOrder(configured, manageNatives) {
        var reference = manageNatives ? FULL_ROW_ORDER : PLUGIN_ROW_ORDER;
        var order = [];
        var parts = String(configured || '').toLowerCase().split(',');
        var i;

        for (i = 0; i < parts.length; i++) {
            var id = parts[i].replace(/^\s+|\s+$/g, '');
            if (reference.indexOf(id) !== -1 && order.indexOf(id) === -1) {
                order.push(id);
            }
        }

        for (i = 0; i < reference.length; i++) {
            if (order.indexOf(reference[i]) === -1) {
                order.splice(Math.min(i, order.length), 0, reference[i]);
            }
        }

        return order;
    }

    /**
     * Associe chaque type de section native à son indice dans la page de l'utilisateur.
     *
     * `.section0`, `.section1`… sont purement positionnels : jellyfin-web n'écrit aucun
     * type dans le DOM. Le type vit dans les préférences d'affichage du compte
     * (`homesection{i}`), qui sont propres à chaque utilisateur — d'où cette requête.
     *
     * La disposition est mémorisée comme les listes : sans cela, chaque retour sur l'accueil
     * attendait la requête. Au-delà de CACHE_TTL elle sert encore et se renouvelle derrière.
     * Un échec n'est pas mémorisé.
     */
    function loadNativeLayout() {
        if (typeof window.ApiClient.getDisplayPreferences !== 'function') {
            return Promise.resolve({});
        }

        var key = nativeLayoutKey();
        var entry = cache[key];
        var now = Date.now();

        if (entry && now - entry.time < STALE_MAX) {
            if (now - entry.time >= CACHE_TTL && !entry.refreshing) {
                entry.refreshing = true;
                fetchNativeLayout().then(function (map) {
                    // Oubliée pendant la requête (réglages d'accueil, compte) : rien à garder.
                    if (cache[key] === entry) {
                        cache[key] = { time: Date.now(), value: map };
                    }
                }, function () {
                    entry.refreshing = false;
                });
            }

            return Promise.resolve(entry.value);
        }

        return fetchNativeLayout().then(function (map) {
            cache[key] = { time: now, value: map };
            return map;
        }, function () {
            // Sans préférences lisibles, les natives restent où Jellyfin les a mises.
            return {};
        });
    }

    function nativeLayoutKey() {
        return (window.ApiClient.getCurrentUserId() || '') + '|displayPreferences';
    }

    function fetchNativeLayout() {
        return window.ApiClient
            .getDisplayPreferences('usersettings', window.ApiClient.getCurrentUserId(), 'emby')
            .then(function (prefs) {
                var custom = (prefs && prefs.CustomPrefs) || {};
                var map = {};

                for (var i = 0; i < NATIVE_SECTION_COUNT; i++) {
                    var type = custom['homesection' + i] || NATIVE_DEFAULT_LAYOUT[i] || '';

                    // Valeur héritée d'anciennes versions de Jellyfin. `homesections.js` la
                    // traduit en la section 0 par défaut avant de rendre quoi que ce soit ;
                    // sans la même traduction ici, l'entrée `native:smalllibrarytiles` de
                    // l'ordre ne désigne aucune section et les bibliothèques ne sont pas
                    // placées — pour ce compte-là seulement, donc sans rien de reproductible.
                    if (type === 'folders') {
                        type = NATIVE_DEFAULT_LAYOUT[0];
                    }

                    // Un type répété ne peut désigner qu'une section : la première gagne.
                    if (type && type !== 'none' && !Object.prototype.hasOwnProperty.call(map, type)) {
                        map[type] = i;
                    }
                }

                return map;
            });
    }

    // ------------------------------------------------------------------
    // Panneau de personnalisation
    //
    // La page de configuration du plugin vit dans le tableau de bord : elle est réservée
    // aux administrateurs. Ce panneau est donc le seul endroit où un compte ordinaire peut
    // régler ses propres rangées, et c'est pour cela qu'il vit ici plutôt que là-bas.
    //
    // Ce qu'il montre est déjà la valeur EFFECTIVE de ce compte : le serveur a fusionné ses
    // choix avec les réglages de l'administrateur avant de répondre. Enregistrer fige donc
    // ce qui est affiché ; « Réinitialiser » efface tout et rend le compte au serveur.
    // ------------------------------------------------------------------

    // Libellés des rangées dans le panneau : clés `row.<id>` de L10N.
    function rowLabel(id) {
        return has(L10N.fr, 'row.' + id) ? t('row.' + id) : id;
    }


    /* Rangée du plugin -> champ de ClientOptions qui décide de son affichage. Les entrées
       natives n'y figurent pas : leur visibilité ne dépend pas de nous. */
    var ROW_TOGGLES = {
        local: 'ShowLocalRow',
        alltime: 'ShowAllTimeRow',
        global: 'ShowGlobalRow',
        returning: 'ShowReturningRow',
        neverplayed: 'ShowNeverPlayedRow',
        because: 'ShowBecauseRow',
        studios: 'ShowStudioRow',
        genres: 'ShowGenreRows'
    };

    function sendPreferences(method, body) {
        var request = {
            type: method,
            url: window.ApiClient.getUrl('MediaCarousel/UserPreferences')
        };

        if (body) {
            request.data = JSON.stringify(body);
            request.contentType = 'application/json';
        }

        return window.ApiClient.ajax(request);
    }

    /**
     * Rejoue un rendu complet après un changement de préférences.
     *
     * Les réglages et les listes sont mémorisés : sans cette remise à zéro, le panneau
     * enregistrerait le choix et la page continuerait d'afficher l'ancien.
     */
    function rerender() {
        options = null;
        cache = {};
        emptyUntil = 0;

        // Toutes les vues, cachées comprises : un ancien accueil réaffiché garderait sinon les
        // rangées d'avant, que render() ne remplace pas.
        var rows = document.querySelectorAll('.' + HOME_CONTAINER_CLASS + ' .' + ROW_CLASS);
        for (var i = 0; i < rows.length; i++) {
            rows[i].parentNode.removeChild(rows[i]);
        }

        // Une section masquée au rendu précédent doit réapparaître si le compte vient
        // de décocher le masquage : sinon elle resterait invisible jusqu'au prochain
        // rechargement de la page.
        var hidden = document.querySelectorAll('.mc-hidden-native');
        for (var j = 0; j < hidden.length; j++) {
            hidden[j].classList.remove('mc-hidden-native');
        }

        render();
    }

    function closePreferences(reopen) {
        var open = document.querySelector('.mc-prefs-backdrop');
        if (open) {
            // Retour d'une appli Android : son étape d'historique est consommée, elle se repose si le
            // panneau reste. À une autre adresse, c'est une vraie navigation : rien ne la retient.
            if (reopen && reopen.type === 'popstate' && window.location.href === open.mcHref && holdUnsaved(open)) {
                takeHistoryStep();
                return;
            }

            // Le focus était dans le panneau : il revient sur le bouton qui l'a ouvert. Sans
            // cela, il tombait dans le vide, et la télécommande ne déplaçait plus rien.
            var hadFocus = open.contains(document.activeElement);
            open.parentNode.removeChild(open);

            if (reopen !== true) {
                unmarkDialogInHistory();
            }
            var opener = hadFocus
                ? (queryShown('.mc-prefs-tile') || queryShown('.mc-prefs-open'))
                : null;

            if (opener) {
                opener.focus();
            }
        }
    }

    /**
     * Retour, « Fermer » ou clic à côté avec des changements non enregistrés : la première fois, le
     * panneau reste, le dit et place le focus sur « Enregistrer » ; la suivante les abandonne.
     * Renvoie vrai quand le panneau doit rester.
     */
    function holdUnsaved(backdrop) {
        // `Merge` est toujours envoyé : seul, rien n'a changé.
        if (backdrop.mcWarned || Object.keys(collectPreferences(backdrop)).length === 1) {
            return false;
        }

        backdrop.mcWarned = true;
        backdrop.querySelector('.mc-prefs-warning').textContent = t('prefs.unsaved');
        backdrop.querySelector('.mc-prefs-save').focus();
        return true;
    }

    /** Un réglage touché après l'avertissement : la prochaine fermeture le redira s'il le faut. */
    function settleWarning(backdrop) {
        backdrop.mcWarned = false;
        backdrop.querySelector('.mc-prefs-warning').textContent = '';
    }

    function requestClosePreferences(backdrop) {
        if (!holdUnsaved(backdrop)) {
            closePreferences();
        }
    }

    // Rangée cochée mais absente : pour celles-ci, dire d'où viennent leurs titres explique pourquoi.
    var EMPTY_NOTES = { because: 'prefs.empty.because', returning: 'prefs.empty.returning' };

    /**
     * Construit le panneau à partir des valeurs effectives du compte.
     */
    function openPreferences(opts) {
        closePreferences(true);

        // Seules les rangées que le serveur affiche se proposent : une rangée coupée par
        // l'administrateur n'est plus recalculée, et le serveur refuse de la rallumer. Un
        // serveur plus ancien, sans cette liste, laisse tout proposer comme avant.
        var serverRows = opts.ServerRows;
        var order = rowOrder(opts.RowOrder, opts.ManageNativeSections === true).filter(function (id) {
            var toggle = ROW_TOGGLES[id];
            return !toggle || !serverRows || serverRows.indexOf(toggle) !== -1;
        });
        var backdrop = document.createElement('div');
        var current = safeAccent(opts.HighlightColor);
        var html = '<div class="mc-prefs focuscontainer" role="dialog" aria-modal="true"'
            + ' aria-labelledby="mc-prefs-title" tabindex="-1">'
            + '<div class="mc-prefs-head">'
            + '<h2 id="mc-prefs-title">' + t('prefs.title') + '</h2>'
            + '<p class="mc-prefs-hint">' + t('prefs.hint') + '</p>'
            + '</div>'
            + '<div class="mc-prefs-body">'
            + '<h3>' + t('prefs.rows') + '</h3>'
            + '<ul>';

        // Rangées réellement construites : une rangée cochée qui n'en fait pas partie n'a rien à montrer.
        var built = {};
        Array.prototype.forEach.call(document.querySelectorAll('.' + ROW_CLASS), function (row) {
            if (!inHiddenView(row)) {
                built[row.mcRowId] = true;
            }
        });

        order.forEach(function (id, index) {
            var label = rowLabel(id);
            var toggle = ROW_TOGGLES[id];
            // Une section native est déplaçable mais pas masquable ici : c'est Jellyfin
            // qui décide de sa présence, dans les préférences du compte.
            var checked = toggle ? (opts[toggle] !== false) : true;
            var note = toggle && checked && !built[id]
                ? t(failedRows[id] ? 'prefs.failed' : EMPTY_NOTES[id] || 'prefs.empty') : '';

            // `mc-prefs-band` : une ligne d'arrêts de la télécommande (voir `wirePrefsKeys`).
            html += '<li class="mc-prefs-band" data-row="' + escapeHtml(id) + '">'
                + '<label>'
                + '<input type="checkbox" class="mc-prefs-toggle"' + (checked ? ' checked' : '')
                + (toggle ? '' : ' disabled')
                + ' aria-label="' + escapeHtml(t('prefs.show', [label]) + (note ? ' (' + note + ')' : '')) + '">'
                + '<span>' + escapeHtml(label)
                + (note ? '<small class="mc-prefs-empty">' + escapeHtml(note) + '</small>' : '') + '</span>'
                + '</label>'
                + '<button type="button" class="mc-prefs-move mc-prefs-up"'
                + ' aria-label="' + escapeHtml(t('prefs.up', [label])) + '"'
                + (index === 0 ? ' disabled' : '') + '>&#9650;</button>'
                + '<button type="button" class="mc-prefs-move mc-prefs-down"'
                + ' aria-label="' + escapeHtml(t('prefs.down', [label])) + '"'
                + (index === order.length - 1 ? ' disabled' : '') + '>&#9660;</button>'
                + '</li>';
        });

        // Une couleur déjà choisie hors de la liste (page de configuration, autre appareil) garde
        // sa pastille : sans elle, la télécommande ne la montrerait plus.
        var swatches = ACCENT_PRESETS.slice();
        if (!ACCENT_PRESETS.some(function (preset) { return sameColor(preset.hex, current); })) {
            swatches.unshift({ hex: current, key: 'prefs.color.current' });
        }

        html += '</ul>'
            + '<h3>' + t('prefs.look') + '</h3>'
            + '<div class="mc-prefs-field">'
            + '<div class="mc-prefs-field-head"><label for="mc-prefs-color">' + t('prefs.color') + '</label></div>'
            + '<div class="mc-prefs-swatches mc-prefs-band" role="group" aria-label="' + escapeHtml(t('prefs.color')) + '">'
            + swatches.map(function (swatch) {
                var name = t(swatch.key);

                return '<button type="button" class="mc-prefs-swatch" data-color="' + escapeHtml(swatch.hex) + '"'
                    + ' style="background-color:' + escapeHtml(swatch.hex) + ';color:' + onAccent(swatch.hex) + '"'
                    + ' aria-label="' + escapeHtml(name) + '" title="' + escapeHtml(name) + '"'
                    + ' aria-pressed="' + (sameColor(swatch.hex, current) ? 'true' : 'false') + '"></button>';
            }).join('')
            // Le sélecteur du navigateur : un réglage à la souris. Une télécommande n'en tire rien.
            + '<input type="color" id="mc-prefs-color" title="' + escapeHtml(t('prefs.custom')) + '"'
            + ' aria-label="' + escapeHtml(t('prefs.custom')) + '" value="' + escapeHtml(colorInputValue(current)) + '">'
            + '</div>'
            + '</div>'
            + '<div class="mc-prefs-field mc-prefs-band">'
            // La valeur s'affiche hors de l'étiquette : elle reste le nom du champ.
            + '<div class="mc-prefs-field-head"><label for="mc-prefs-scale">' + t('prefs.scale') + '</label>'
            + '<output id="mc-prefs-scale-value" for="mc-prefs-scale"></output></div>'
            // `normalizeRankScale` rend une FRACTION (1 pour 100 %) : donnée telle quelle à
            // un curseur borné à partir de 25, elle était ramenée à 25, et enregistrer le
            // panneau sans y toucher réduisait le chiffre au plancher. Les bornes sont
            // celles du rendu : au-delà, le curseur bougeait sans rien changer.
            // `focusable` : Jellyfin écarte les curseurs de sa navigation à la télécommande ;
            // avec cette classe, il s'y arrête, et gauche/droite en changent la valeur.
            + '<input type="range" id="mc-prefs-scale" class="focusable" min="40" max="100" step="5" value="'
            + Math.round(normalizeRankScale(opts.RankNumberScale) * 100) + '">'
            + '</div>'
            + '<div class="mc-prefs-field mc-prefs-band">'
            + '<div class="mc-prefs-field-head"><label for="mc-prefs-row-scale">' + t('prefs.rowScale') + '</label>'
            + '<output id="mc-prefs-row-scale-value" for="mc-prefs-row-scale"></output></div>'
            + '<input type="range" id="mc-prefs-row-scale" class="focusable" min="70" max="120" step="10" value="'
            + Math.round(normalizeRowScale(opts.RankRowScale) * 100) + '">'
            + '</div>'
            + '<div class="mc-prefs-field mc-prefs-band">'
            + '<label class="mc-prefs-switch">'
            + '<input type="checkbox" class="mc-prefs-toggle" id="mc-prefs-hide"'
            + (opts.HideNativeSections ? ' checked' : '') + '>'
            + '<span>' + t('prefs.hide') + '</span>'
            + '</label>'
            + '</div>'
            + '</div>'
            + '<div class="mc-prefs-foot mc-prefs-band">'
            + '<p class="mc-prefs-warning" role="alert"></p>'
            + '<button type="button" class="mc-prefs-reset">' + t('prefs.reset') + '</button>'
            + '<button type="button" class="mc-prefs-close">' + t('close') + '</button>'
            + '<button type="button" class="mc-prefs-save">' + t('prefs.save') + '</button>'
            + '</div>'
            + '</div>';

        backdrop.className = 'mc-prefs-backdrop';
        backdrop.innerHTML = html;
        document.body.appendChild(backdrop);
        markDialogInHistory(backdrop);
        backdrop.mcHref = window.location.href;
        // Sans ce garde, Haut depuis la première case envoie le focus derrière le panneau (tvfocus.js).
        keepFocusInside(backdrop);
        backdrop.mcOpenedAt = Date.now();

        wirePreferences(backdrop, order);
        wirePrefsKeys(backdrop);
        showScale(backdrop);
        // Ce que le panneau montrait à l'ouverture : « Enregistrer » n'envoie que la différence.
        backdrop.mcInitial = readPreferenceControls(backdrop);

        var dialog = backdrop.querySelector('.mc-prefs');
        if (dialog) {
            dialog.focus();

            // À la télécommande, la navigation de Jellyfin part de l'élément focalisé : posée
            // sur le panneau entier, elle ne trouvait rien à atteindre et les flèches ne
            // faisaient plus rien (mesuré sur une TV Samsung). Le focus va au premier réglage.
            var first = layoutCardClass() === ' show-focus'
                ? dialog.querySelector('input:not([type="range"]):not([disabled]), button:not([disabled])')
                : null;

            if (first) {
                first.focus();
            }
        }
    }

    /**
     * Couleurs proposées : la télécommande n'a pas de sélecteur de couleur, donc des pastilles.
     * Le violet est la valeur par défaut du plugin.
     */
    var ACCENT_PRESETS = [
        { hex: '#775BF4', key: 'prefs.color.violet' },
        { hex: '#3B82F6', key: 'prefs.color.blue' },
        { hex: '#06B6D4', key: 'prefs.color.cyan' },
        { hex: '#22C55E', key: 'prefs.color.green' },
        { hex: '#F59E0B', key: 'prefs.color.amber' },
        { hex: '#F97316', key: 'prefs.color.orange' },
        { hex: '#EF4444', key: 'prefs.color.red' },
        { hex: '#EC4899', key: 'prefs.color.pink' }
    ];

    /**
     * `input[type=color]` n'accepte que `#rrggbb` : `safeAccent` laisse passer `#abc` et `#rrggbbaa`,
     * que le sélecteur ramenait à noir.
     */
    function colorInputValue(hex) {
        var value = String(hex).toLowerCase();

        if (value.length === 4) {
            return '#' + value.charAt(1) + value.charAt(1) + value.charAt(2) + value.charAt(2)
                + value.charAt(3) + value.charAt(3);
        }

        return value.length >= 7 ? value.slice(0, 7) : DEFAULT_ACCENT.toLowerCase();
    }

    function sameColor(a, b) {
        return colorInputValue(a) === colorInputValue(b);
    }

    /** La valeur du curseur, en clair à côté de son nom. */
    function showScale(backdrop) {
        ['mc-prefs-scale', 'mc-prefs-row-scale'].forEach(function (id) {
            var range = backdrop.querySelector('#' + id);
            var output = backdrop.querySelector('#' + id + '-value');

            if (range && output) {
                output.textContent = range.value + ' %';
            }
        });
    }

    /**
     * Choisit une couleur : le sélecteur (lu à l'enregistrement), les pastilles et l'aperçu — le
     * panneau prend la couleur tout de suite, comme le fera le reste de la page à l'enregistrement.
     */
    function pickAccent(backdrop, hex) {
        var value = colorInputValue(hex);
        var input = backdrop.querySelector('#mc-prefs-color');
        var buttons = backdrop.querySelectorAll('.mc-prefs-swatch');

        if (input) {
            input.value = value;
        }

        for (var i = 0; i < buttons.length; i++) {
            buttons[i].setAttribute('aria-pressed', sameColor(buttons[i].getAttribute('data-color'), value) ? 'true' : 'false');
        }

        backdrop.style.setProperty('--mc-accent', value);
        backdrop.style.setProperty('--mc-on-accent', onAccent(value));
        backdrop.style.setProperty('--mc-accent-text', accentOnDark(value));
    }

    /**
     * Les arrêts du panneau à la télécommande, par bandes : une rangée de la liste, les pastilles,
     * le curseur, la case « Masquer », le pied. La navigation géométrique de jellyfin-web sautait
     * des bandes entières (mesuré sur une box Android TV : Bas depuis « Top mondial » tombait sur
     * Enregistrer, car la couleur, le curseur et la case, plus étroits et décalés à droite, étaient
     * moins proches que le pied). Haut et Bas passent donc à la bande voisine et choisissent
     * dedans l'arrêt le plus proche à l'horizontale ; Gauche et Droite se déplacent dans la bande.
     * Seule exception, le curseur : Gauche et Droite y changent la valeur.
     */
    function wirePrefsKeys(backdrop) {
        if (layoutCardClass() !== ' show-focus') {
            return;
        }

        var stops = function (band) {
            return Array.prototype.filter.call(band.querySelectorAll('input, button'), function (el) {
                return !el.disabled && el.type !== 'color' && el.offsetParent !== null;
            });
        };
        var centre = function (el) {
            var box = el.getBoundingClientRect();
            return box.left + box.width / 2;
        };

        backdrop.addEventListener('keydown', function (event) {
            var key = event.key;
            var code = event.keyCode;
            var dir = key === 'ArrowUp' || code === 38 ? 'up'
                : key === 'ArrowDown' || code === 40 ? 'down'
                : key === 'ArrowLeft' || code === 37 ? 'left'
                : key === 'ArrowRight' || code === 39 ? 'right' : '';
            var from = event.target;

            if (!dir || event.altKey || event.ctrlKey || event.metaKey || (from.type === 'range' && (dir === 'left' || dir === 'right'))) {
                return;
            }

            var bands = Array.prototype.filter.call(backdrop.querySelectorAll('.mc-prefs-band'), function (band) {
                return stops(band).length > 0;
            });
            var at = -1;

            for (var i = 0; i < bands.length; i++) {
                if (bands[i].contains(from)) {
                    at = i;
                }
            }

            if (at === -1) {
                return;
            }

            // Rien ne sort du panneau, aux extrémités non plus.
            event.preventDefault();
            event.stopPropagation();

            var target = null;
            var items = stops(bands[at]);

            if (dir === 'left' || dir === 'right') {
                target = items[items.indexOf(from) + (dir === 'left' ? -1 : 1)];
            } else if (bands[at + (dir === 'up' ? -1 : 1)]) {
                var next = stops(bands[at + (dir === 'up' ? -1 : 1)]);
                var x = centre(from);

                target = next.reduce(function (best, el) {
                    return !best || Math.abs(centre(el) - x) < Math.abs(centre(best) - x) ? el : best;
                }, null);

                // En descendant sur le pied, « Enregistrer » d'abord : « Réinitialiser », plus proche
                // à gauche, efface les réglages.
                if (dir === 'down') {
                    target = next.filter(function (el) {
                        return el.classList.contains('mc-prefs-save');
                    })[0] || target;
                }
            }

            if (target) {
                target.focus();
            }
        });
    }

    function disarmReset(backdrop) {
        var reset = backdrop.querySelector('.mc-prefs-reset');

        if (reset && reset.mcArmedAt) {
            reset.mcArmedAt = 0;
            reset.classList.remove('mc-prefs-confirm');
            reset.textContent = t('prefs.reset');
        }
    }

    /**
     * Un seul écouteur sur le panneau : les lignes sont réordonnées par déplacement de
     * nœuds, des écouteurs posés par bouton survivraient mal à ce remaniement.
     */
    function wirePreferences(backdrop, order) {
        backdrop.addEventListener('click', function (event) {
            if (!event.target.classList.contains('mc-prefs-reset')) {
                disarmReset(backdrop);
            }

            // Un clic hors du panneau le ferme, comme n'importe quelle boîte de dialogue.
            if (event.target === backdrop) {
                requestClosePreferences(backdrop);
                return;
            }

            var move = event.target.closest ? event.target.closest('.mc-prefs-move') : null;

            if (move && !move.disabled) {
                moveRow(backdrop, move);
                settleWarning(backdrop);
                return;
            }

            var swatch = event.target.closest ? event.target.closest('.mc-prefs-swatch') : null;

            if (swatch) {
                pickAccent(backdrop, swatch.getAttribute('data-color'));
                settleWarning(backdrop);
                return;
            }

            if (event.target.classList.contains('mc-prefs-close')) {
                requestClosePreferences(backdrop);
                return;
            }

            if (event.target.classList.contains('mc-prefs-reset')) {
                // Effacer les réglages du compte ne se défait pas : un premier appui arme, le second agit.
                // Le délai écarte un double appui involontaire.
                if (!event.target.mcArmedAt) {
                    event.target.mcArmedAt = Date.now();
                    event.target.classList.add('mc-prefs-confirm');
                    event.target.textContent = t('prefs.confirm');
                    return;
                }

                if (Date.now() - event.target.mcArmedAt < 500) {
                    return;
                }

                sendPreferences('DELETE').then(function () {
                    var hadFocus = backdrop.contains(document.activeElement);
                    closePreferences();
                    rerender();
                    if (hadFocus) {
                        focusPrefsTileLater();
                    }
                }, function (error) {
                    log('réinitialisation impossible', error);
                    // Le panneau reste ouvert : sans message, rien n'indiquait que le geste avait échoué.
                    showToast(t('prefs.resetFailed'));
                });
                return;
            }

            if (event.target.classList.contains('mc-prefs-save')) {
                sendPreferences('POST', collectPreferences(backdrop)).then(function () {
                    var hadFocus = backdrop.contains(document.activeElement);
                    closePreferences();
                    rerender();
                    if (hadFocus) {
                        focusPrefsTileLater();
                    }
                }, function (error) {
                    log('enregistrement impossible', error);
                    showToast(t('prefs.saveFailed'));
                });
            }
        });

        // Le focus qui quitte « Confirmer » annule la confirmation.
        backdrop.addEventListener('focusout', function (event) {
            if (event.target.classList.contains('mc-prefs-reset')) {
                disarmReset(backdrop);
            }
        });

        // `change` en plus d'`input` : un vieux moteur n'envoie pas `input` pour une case.
        backdrop.addEventListener('change', function () {
            settleWarning(backdrop);
        });

        backdrop.addEventListener('input', function (event) {
            settleWarning(backdrop);

            if (event.target.id === 'mc-prefs-color') {
                pickAccent(backdrop, event.target.value);
            } else if (event.target.type === 'range') {
                showScale(backdrop);
            }
        });

        backdrop.addEventListener('keydown', function (event) {
            if (isCloseKey(event)) {
                event.preventDefault();

                // Retour maintenu : ses répétitions ne valent pas une seconde fois.
                if (!event.repeat) {
                    requestClosePreferences(backdrop);
                }

                return;
            }

            // Fermer/Enregistrer et les cases : voir wireRequestDialog.
            if (swallowEnter(event, backdrop)) {
                return;
            }

            toggleOnEnter(event);
        });

        // `order` n'est utile qu'à la construction ; le DOM porte l'ordre courant ensuite.
        void order;
    }

    /**
     * Les rangées sont reconstruites après un enregistrement : la tuile « Mes rangées » en cache
     * l'ancienne, qui portait le focus. Dès que la nouvelle existe, le focus y revient, si rien
     * d'autre ne l'a pris entre-temps.
     */
    function focusPrefsTileLater() {
        var tries = 0;
        var timer = window.setInterval(function () {
            tries++;
            // Toutes les rangées décochées : aucune tuile ne viendra, le bouton d'en-tête reste seul.
            var tile = queryShown('.mc-prefs-tile')
                || (tries >= 10 ? queryShown('.mc-prefs-open') : null);
            var active = document.activeElement;
            var free = !active || active === document.body;

            if (tile && free) {
                tile.focus();
            }

            if ((tile && free) || !free || tries >= 25) {
                window.clearInterval(timer);
            }
        }, 200);
    }

    function moveRow(backdrop, button) {
        var item = button.closest('li');
        var up = button.classList.contains('mc-prefs-up');
        var sibling = up ? item.previousElementSibling : item.nextElementSibling;

        if (!sibling) {
            return;
        }

        if (up) {
            item.parentNode.insertBefore(item, sibling);
        } else {
            item.parentNode.insertBefore(sibling, item);
        }

        refreshMoveButtons(backdrop);
        var same = item.querySelector(up ? '.mc-prefs-up' : '.mc-prefs-down');
        // En bout de liste la flèche cliquée se désactive : le focus passe à l'autre flèche de la
        // ligne, sinon il tombait sur le corps de la page.
        var other = item.querySelector(up ? '.mc-prefs-down' : '.mc-prefs-up');
        if (same && !same.disabled) {
            same.focus();
        } else if (other && !other.disabled) {
            other.focus();
        }
    }

    /**
     * Les extrémités ne peuvent pas se déplacer plus loin : leurs boutons sont désactivés.
     */
    function refreshMoveButtons(backdrop) {
        var items = backdrop.querySelectorAll('.mc-prefs li');

        for (var i = 0; i < items.length; i++) {
            items[i].querySelector('.mc-prefs-up').disabled = i === 0;
            items[i].querySelector('.mc-prefs-down').disabled = i === items.length - 1;
        }
    }

    /**
     * Lit l'état des réglages du panneau : l'ordre, les rangées cochées, la couleur, les tailles.
     */
    function readPreferenceControls(backdrop) {
        var items = backdrop.querySelectorAll('.mc-prefs li');
        var state = {
            ids: [],
            checked: {},
            color: backdrop.querySelector('#mc-prefs-color').value,
            scale: parseInt(backdrop.querySelector('#mc-prefs-scale').value, 10),
            rowScale: parseInt(backdrop.querySelector('#mc-prefs-row-scale').value, 10),
            hide: backdrop.querySelector('#mc-prefs-hide').checked
        };

        for (var i = 0; i < items.length; i++) {
            var id = items[i].getAttribute('data-row');

            state.ids.push(id);

            if (ROW_TOGGLES[id]) {
                state.checked[ROW_TOGGLES[id]] = items[i].querySelector('input[type=checkbox]').checked;
            }
        }

        return state;
    }

    /**
     * Lit le panneau et n'en garde que ce que le compte a CHANGÉ depuis son ouverture.
     *
     * Le serveur fusionne ces changements avec les choix déjà enregistrés (`Merge`). Un réglage
     * touché devient un choix explicite ; un réglage laissé tel quel ne se fige pas, et reste
     * ce qu'il était : suivre le serveur, ou un choix fait plus tôt. Une rangée recochée est
     * envoyée à vrai, que le serveur range de nouveau sous « suit le serveur ». Une rangée que
     * le panneau ne propose plus (coupée par l'administrateur) n'est jamais envoyée : son
     * masquage enregistré survit à la coupure. C'est « Réinitialiser » qui rend tout au serveur.
     */
    function collectPreferences(backdrop) {
        var now = readPreferenceControls(backdrop);
        var then = backdrop.mcInitial || {};
        var preferences = { Merge: true };

        if (now.ids.join(',') !== (then.ids || []).join(',')) {
            preferences.RowOrder = now.ids.join(',');
        }

        if (now.color !== then.color) {
            preferences.HighlightColor = now.color;
        }

        if (now.scale !== then.scale) {
            preferences.RankNumberScale = now.scale;
        }

        if (now.rowScale !== then.rowScale) {
            preferences.RankRowScale = now.rowScale;
        }

        if (now.hide !== then.hide) {
            preferences.HideNativeSections = now.hide;
        }

        Object.keys(now.checked).forEach(function (toggle) {
            if (now.checked[toggle] !== (then.checked || {})[toggle]) {
                preferences[toggle] = now.checked[toggle];
            }
        });

        return preferences;
    }

    /**
     * Pose le bouton d'ouverture dans l'en-tête de la première rangée du plugin.
     *
     * Une seule fois, et sur une rangée à nous : l'en-tête d'une section native appartient
     * à Jellyfin, qui la reconstruit quand bon lui semble.
     */
    function attachPreferencesButton(row, opts) {
        var header = row && row.querySelector('.mc-row-header');

        if (!header) {
            return;
        }

        if (header.querySelector('.mc-prefs-open')) {
            // La bande a pu être remplie à nouveau : la tuile de fin de rangée revient.
            var filled = row.querySelector('.mc-strip');

            if (filled && layoutCardClass() === ' show-focus') {
                attachPreferencesTile(filled, opts);
            }

            return;
        }

        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'mc-prefs-open';
        button.title = t('prefs.open');
        button.setAttribute('aria-label', t('prefs.open'));
        button.innerHTML = TUNE_ICON + '<span>' + t('prefs.openShort') + '</span>';
        wirePreferencesOpener(button, opts);

        header.appendChild(button);

        // À la télécommande, le petit bouton de l'en-tête attrapait le focus en descendant
        // depuis les bibliothèques (mesuré sur une box Android TV et une TV Samsung). Sorti du
        // parcours, il restait affiché sans pouvoir être atteint : il est donc masqué, et le
        // panneau s'ouvre depuis une tuile au bout de la rangée, atteinte en allant vers la
        // droite comme n'importe quelle carte. Une rangée sans bande (toutes
        // masquées) garde le bouton : c'est alors le seul accès au panneau.
        var strip = row.querySelector('.mc-strip');

        if (strip && layoutCardClass() === ' show-focus') {
            button.style.display = 'none';
            attachPreferencesTile(strip, opts);
        }
    }

    /**
     * Bouton qui ouvre « Mes rangées ». Fermer, Enregistrer et Confirmer lui rendent le focus :
     * la suite d'un OK maintenu y arrivait alors et rouvrait le panneau.
     */
    function wirePreferencesOpener(button, opts) {
        button.addEventListener('click', function () {
            openPreferences(opts);
        });
        button.addEventListener('keydown', function (event) {
            if (event.keyCode === 13 && isRepeatedEnter(event)) {
                event.preventDefault();
            }
        });
    }

    /** Tuile « Personnaliser mes rangées » au bout d'une bande, pour la télécommande. */
    function attachPreferencesTile(strip, opts) {
        if (strip.querySelector('.mc-prefs-tile')) {
            return;
        }

        var tile = document.createElement('button');
        tile.type = 'button';
        tile.className = 'mc-prefs-tile';
        tile.innerHTML = '<span class="mc-prefs-tile-icon" aria-hidden="true">' + TUNE_ICON + '</span>'
            + '<span class="mc-prefs-tile-label">' + t('prefs.open') + '</span>';
        wirePreferencesOpener(tile, opts);

        strip.appendChild(tile);
    }

    /**
     * Rattache la mémoire du script au compte connecté, et l'oublie quand il change.
     *
     * jellyfin-web est une application d'une seule page : sa déconnexion NAVIGUE vers
     * l'écran de connexion au lieu de recharger (lu dans le code de jellyfin-web 12.1), si
     * bien que le script survit d'un compte à l'autre. Or les classements sont filtrés pour
     * chaque appelant — visibilité, contrôle parental — et les réglages portent les choix
     * personnels du compte. Servis depuis la mémoire, ils montraient au compte suivant ce
     * qui avait été calculé pour le précédent : titres et affiches d'une bibliothèque qui
     * lui est interdite pendant cinq minutes, réglages d'autrui jusqu'au rechargement.
     */
    function scopeMemoryToUser() {
        var user = window.ApiClient.getCurrentUserId();

        if (user !== memoryUser) {
            memoryUser = user;
            options = null;
            cache = {};
            seerrStates = {};
            emptyStreak = 0;
            emptyUntil = 0;
        }
    }

    /** Les rangées du plugin posées, sans l'entrée de secours du panneau (voir insertPreferencesEntry). */
    var REAL_ROWS = '.' + ROW_CLASS + ':not(.mc-prefs-only)';

    /**
     * Seul point d'entrée restant quand aucune rangée n'a pu être posée (toutes masquées par le
     * compte ou le serveur, ou listes en panne) : un en-tête discret qui porte le bouton du
     * panneau, à l'endroit où les rangées apparaîtraient. Il ne compte pas comme une rangée :
     * les nouveaux essais de rendu ne le voient pas (REAL_ROWS), et il cède la place aux
     * vraies rangées dès qu'elles reviennent.
     */
    function insertPreferencesEntry(container, opts) {
        if (container.querySelector('.mc-prefs-only')) {
            return;
        }

        var section = document.createElement('div');
        section.className = 'verticalSection ' + ROW_CLASS + ' mc-prefs-only';
        section.innerHTML = '<div class="sectionTitleContainer sectionTitleContainer-cards'
            + ' padded-left mc-row-header">'
            + '<h2 class="sectionTitle sectionTitle-cards">' + t('prefs.title') + '</h2></div>';

        var library = findLibrarySection(container);
        container.insertBefore(section, library ? library.nextSibling : container.firstChild);
        attachPreferencesButton(section, opts);
    }

    function render() {
        if (rendering || !ready()) {
            return Promise.resolve();
        }

        releaseDetachedGenreObservers();

        scopeMemoryToUser();

        var container = findSectionsContainer();
        if (!container || container.querySelector(REAL_ROWS)) {
            return Promise.resolve();
        }

        // Toute mutation de la page relance un rendu tant qu'aucune rangée n'est posée.
        // Sans ce délai, un serveur en échec recevait une salve de requêtes à chacune, sans
        // fin : 4 388 erreurs en une journée sur une prod passée en Jellyfin 12 avec la
        // build 10.11. Une navigation repart aussitôt ; sur le même affichage, les essais
        // s'espacent.
        if (Date.now() < emptyUntil) {
            return Promise.resolve();
        }

        rendering = true;

        return loadOptions().then(function (opts) {
            if (!opts.EnableHomeRows) {
                return null;
            }

            rankScale = normalizeRankScale(opts.RankNumberScale);
            seerrEnabled = opts.SeerrRequests === true;
            seerrAdvanced = seerrEnabled && opts.SeerrAdvanced === true;
            injectStyles(opts.HighlightColor, rankScale, normalizeRowScale(opts.RankRowScale));
            onLightBackground = isLightBackground();

            var natives = opts.ManageNativeSections === true
                ? loadNativeLayout()
                : Promise.resolve({});

            return Promise.all([collectRows(opts), natives]).then(function (results) {
                var collected = results[0];
                var nativeLayout = results[1];
                var target = findSectionsContainer();

                // La page a pu être reconstruite pendant le chargement des données.
                if (!target || target.querySelector(REAL_ROWS)) {
                    return null;
                }

                if (!collected.rows.length) {
                    // Le bouton du panneau vit sur une rangée du plugin : un compte qui n'en a
                    // plus aucune (toutes masquées, ou listes en panne) n'avait plus aucun moyen
                    // de revenir sur son choix.
                    if (opts.AllowUserPreferences) {
                        insertPreferencesEntry(target, opts);
                    }

                    return null;
                }

                var entry = target.querySelector('.mc-prefs-only');

                if (entry) {
                    entry.parentNode.removeChild(entry);
                }

                var librarySection = placeRows(target, collected.rows, collected.order, nativeLayout);

                if (opts.HideNativeSections) {
                    hideNativeSections(target, librarySection);
                }

                if (opts.AllowUserPreferences) {
                    attachPreferencesButton(collected.rows[0], opts);
                }

                // Sans attendre : les rangées sont déjà là, seuls les boutons attendent Seerr.
                if (seerrEnabled) {
                    refreshSeerrStates(target).catch(function (error) {
                        log('état des demandes Seerr illisible', error);
                    });
                }

                return null;
            });
        }).catch(function (error) {
            log('rendu impossible', error);
        }).then(function () {
            rendering = false;
            noteRenderOutcome();
        });
    }

    /** Espace les rendus suivants quand celui-ci n'a posé aucune rangée : voir render(). */
    function noteRenderOutcome() {
        var container = findSectionsContainer();

        if (!container) {
            return;
        }

        if (container.querySelector(REAL_ROWS)) {
            emptyStreak = 0;
            emptyUntil = 0;
            return;
        }

        // Rien de posé : les listes vides mémorisées (plugin ou /Items) sont redemandées au prochain essai.
        Object.keys(cache).forEach(function (key) {
            if (cache[key].ttl || cache[key].forget) {
                delete cache[key];
            }
        });

        emptyStreak += 1;
        emptyUntil = Date.now()
            + Math.min(EMPTY_RETRY_DELAY * Math.pow(2, emptyStreak - 1), CACHE_TTL);
    }

    function schedule() {
        // Une minuterie déjà en attente n'est pas repoussée : une page qui mute en continu
        // (carrousel natif, compte à rebours) ne doit pas retarder le rendu indéfiniment.
        if (scheduled) {
            return;
        }

        scheduled = window.setTimeout(function () {
            scheduled = null;
            render();
        }, 250);
    }

    function holdsHome(node) {
        return node.nodeType === 1
            && (node.classList.contains(HOME_CONTAINER_CLASS) || !!node.querySelector('.' + HOME_CONTAINER_CLASS));
    }

    /**
     * Vrai si une rafale de mutations concerne l'accueil : dans ses sections, ou en ajoutant
     * ou retirant le conteneur lui-même.
     *
     * L'observateur suit tout le document : sans ce tri, chaque mise à jour de l'affichage
     * pendant une vidéo relançait un rendu, qui lit `offsetParent` et force un calcul de mise
     * en page — un coût réel sur une TV modeste. Le tri lui-même ne lit aucune géométrie.
     */
    function touchesHome(mutations) {
        for (var i = 0; i < mutations.length; i++) {
            var mutation = mutations[i];
            var target = mutation.target;

            if (target.nodeType === 1 && target.closest('.' + HOME_CONTAINER_CLASS)) {
                return true;
            }

            var lists = [mutation.addedNodes, mutation.removedNodes];
            for (var l = 0; l < lists.length; l++) {
                for (var n = 0; n < lists[l].length; n++) {
                    if (holdsHome(lists[l][n])) {
                        return true;
                    }
                }
            }
        }

        return false;
    }

    var onHomeSettings = false;

    /** Un nouvel affichage a droit à son essai, quel qu'ait été le sort du précédent. */
    function onNavigation() {
        emptyUntil = 0;

        // Les réglages d'accueil de Jellyfin changent la disposition des sections : la mémoire
        // est oubliée à l'entrée et à la sortie de cet écran.
        var settings = window.location.hash.indexOf('mypreferenceshome') !== -1;

        if ((settings || onHomeSettings) && window.ApiClient) {
            delete cache[nativeLayoutKey()];
        }

        onHomeSettings = settings;
        schedule();
    }

    // ------------------------------------------------------------------
    // Cycle de vie
    // ------------------------------------------------------------------

    function watch() {
        // Jellyfin reconstruit entièrement `.homeSectionsContainer` à chaque affichage
        // de l'accueil : on réagit aux mutations plutôt qu'à un évènement de navigation
        // dont le nom change selon les versions.
        var observer = new MutationObserver(function (mutations) {
            if (touchesHome(mutations)) {
                schedule();
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });

        // Une animation CSS rejoue à chaque retour de display:none : une rangée entrée la perd.
        document.addEventListener('animationend', function (event) {
            if (event.animationName === 'mc-rise') {
                event.target.classList.add('mc-entered');
            }
        });

        // En capture sur la fenêtre : aucun écouteur de la page ne peut le retenir avant.
        window.addEventListener('keyup', releaseEnter, true);

        window.addEventListener('hashchange', onNavigation);
        document.addEventListener('viewshow', onNavigation);

        // Le panneau est accroché au corps du document : sans cela, un retour arrière le
        // laissait au-dessus de la page suivante.
        window.addEventListener('hashchange', closePreferences);
        window.addEventListener('popstate', closePreferences);
        window.addEventListener('hashchange', closeSeasonDialog);
        window.addEventListener('popstate', closeSeasonDialog);

        // La largeur d'affiche change à chaque palier de la grille : elle doit être
        // remesurée, sinon les rangées classées gardent celle du palier précédent.
        //
        // Le regroupement se fait sur la trame d'affichage plutôt que sur un délai :
        // la rafale d'événements d'un redimensionnement est absorbée de la même façon,
        // mais la nouvelle taille est en place dès la première image rendue — un délai,
        // lui, laisserait voir la taille de l'ancien palier le temps qu'il s'écoule.
        var scheduled = false;
        window.addEventListener('resize', function () {
            if (scheduled) {
                return;
            }

            scheduled = true;
            requestAnimationFrame(function () {
                scheduled = false;
                var container = findSectionsContainer();

                if (container) {
                    measurePosterWidth(container);
                    stretchStrips(container);
                    Array.prototype.forEach.call(container.querySelectorAll('.' + ROW_CLASS), function (row) {
                        if (row.refreshArrows) {
                            row.refreshArrows();
                        }
                    });
                }
            });
        }, { passive: true });
    }

    function start() {
        RETRY_DELAYS.forEach(function (delay) {
            window.setTimeout(render, delay);
        });
        watch();
    }


    // L'observation démarre tout de suite, connecté ou non : `render()` attend lui-même
    // qu'un compte soit connecté. L'ancienne attente cessait au bout de trente secondes,
    // et quiconque se connectait plus tard — l'écran de connexion est la première page de
    // tout utilisateur non connecté — n'avait aucune rangée jusqu'au rechargement.
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();
