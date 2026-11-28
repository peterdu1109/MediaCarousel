using System;
using MediaBrowser.Model.Plugins;

namespace JellyfinCarouselPlugin.Configuration;

/// <summary>
/// Fournisseur de tendances externes utilisable pour le Top global.
/// </summary>
public enum TrendingProviderKind
{
    /// <summary>The Movie Database (https://www.themoviedb.org).</summary>
    Tmdb = 0,

    /// <summary>Trakt (https://trakt.tv).</summary>
    Trakt = 1
}

/// <summary>
/// Type de médias pris en compte par un classement.
/// </summary>
public enum TopListMediaKind
{
    /// <summary>Films uniquement.</summary>
    Movies = 0,

    /// <summary>Séries uniquement.</summary>
    Series = 1,

    /// <summary>Films et séries.</summary>
    Both = 2
}

/// <summary>
/// Configuration du plugin MediaCarousel.
/// </summary>
public class PluginConfiguration : BasePluginConfiguration
{
    // ------------------------------------------------------------------
    // Top 10 local (statistiques de lecture du serveur)
    // ------------------------------------------------------------------

    /// <summary>
    /// Obtient ou définit une valeur indiquant si le Top local est calculé.
    /// </summary>
    public bool EnableLocalTop { get; set; } = true;

    /// <summary>
    /// Obtient ou définit le nombre d'entrées conservées dans le Top local.
    /// </summary>
    public int LocalTopSize { get; set; } = 10;

    /// <summary>
    /// Obtient ou définit les types de médias classés dans le Top local.
    /// </summary>
    public TopListMediaKind LocalTopMediaKind { get; set; } = TopListMediaKind.Both;

    /// <summary>
    /// Obtient ou définit la fenêtre d'observation en jours (0 = depuis toujours).
    /// Une fenêtre courte produit un classement « tendance », une fenêtre nulle un palmarès historique.
    /// </summary>
    public int LocalTopWindowDays { get; set; } = 30;

    /// <summary>
    /// Obtient ou définit le nombre maximal de lectures comptabilisées par utilisateur et par titre.
    /// Empêche qu'un seul utilisateur qui revoit un film 40 fois écrase le classement. 0 = pas de plafond.
    /// </summary>
    public int MaxPlaysCountedPerUser { get; set; } = 3;

    /// <summary>
    /// Obtient ou définit le nombre de titres candidats extraits par utilisateur avant agrégation.
    /// Plus la valeur est haute, plus le classement est exact et plus le calcul est long.
    /// </summary>
    public int CandidatesPerUser { get; set; } = 100;

    /// <summary>
    /// Obtient ou définit les identifiants des utilisateurs exclus du calcul (comptes de service, invités).
    /// </summary>
    public string[] ExcludedUserIds { get; set; } = Array.Empty<string>();

    /// <summary>
    /// Obtient ou définit les identifiants des bibliothèques exclues de toutes les rangées :
    /// Top du serveur, « jamais vu », « de retour », studios, genres, et le rapprochement du
    /// Top mondial.
    /// </summary>
    /// <remarks>
    /// Les classements les honorent directement ; les catalogues les sautent lors de leur
    /// balayage par bibliothèque ; <see cref="Services.LibraryTitleIndex"/> ne les indexe pas,
    /// si bien qu'un titre externe d'une bibliothèque exclue apparaît « absent » plutôt que d'y
    /// mener. Le nom de la propriété est historique et conservé : le changer perdrait
    /// silencieusement les valeurs déjà enregistrées dans <c>MediaCarousel.xml</c>.
    /// </remarks>
    public string[] ExcludedLibraryIds { get; set; } = Array.Empty<string>();

    /// <summary>
    /// Obtient ou définit une valeur indiquant si le contenu servi par les plugins de chaîne
    /// (passerelles IPTV, par exemple) est écarté de toutes les rangées.
    /// </summary>
    /// <remarks>
    /// <para>
    /// Toujours actif depuis la 4.5.1. La case a quitté la page de réglages en 4.5.0 ; un serveur
    /// qui l'avait décochée gardait alors ces catalogues dans ses rangées sans pouvoir les en
    /// retirer. Une valeur <c>false</c> enregistrée par une version antérieure est donc lue puis
    /// ignorée. Sur un serveur sans plugin de chaîne, rien ne change.
    /// </para>
    /// <para>
    /// Un catalogue IPTV compte couramment plus de titres que toute la bibliothèque locale, et il
    /// est reconstruit à chaque rafraîchissement du fournisseur : ses dates d'ajout sont
    /// donc perpétuellement récentes, ce qui suffit à remplir « de retour cette semaine »
    /// à lui seul, et ses studios et genres écrasent les catalogues locaux. Ces éléments
    /// arrivent en base comme des <c>Movie</c> et des <c>Episode</c> ordinaires : rien ne
    /// les distingue en dehors de leur <c>ChannelId</c>.
    /// </para>
    /// </remarks>
    public bool ExcludeChannelContent
    {
        get => true;
        set { /* lue pour la compatibilité du fichier, jamais appliquée */ }
    }

    // ------------------------------------------------------------------
    // Top 10 global (base de données externe)
    // ------------------------------------------------------------------

    /// <summary>
    /// Obtient ou définit une valeur indiquant si le Top global est récupéré.
    /// </summary>
    public bool EnableGlobalTop { get; set; }

    /// <summary>
    /// Obtient ou définit le fournisseur de tendances externe.
    /// </summary>
    public TrendingProviderKind GlobalTopProvider { get; set; } = TrendingProviderKind.Tmdb;

    /// <summary>
    /// Obtient ou définit la clé d'API du fournisseur.
    /// TMDB : clé v3 ou jeton d'accès v4. Trakt : identifiant client.
    /// </summary>
    public string GlobalTopApiKey { get; set; } = string.Empty;

    /// <summary>
    /// Obtient ou définit les types de médias classés dans le Top global.
    /// </summary>
    public TopListMediaKind GlobalTopMediaKind { get; set; } = TopListMediaKind.Movies;

    /// <summary>
    /// Obtient ou définit la liste demandée à la source externe.
    /// </summary>
    /// <remarks>
    /// Seul TMDB distingue ces listes ; Trakt ne publie que les tendances et ignore ce
    /// réglage. « Prochaines sorties » n'existe que pour les films chez TMDB.
    /// </remarks>
    public Providers.TrendingFeed GlobalTopFeed { get; set; } = Providers.TrendingFeed.Trending;

    /// <summary>
    /// Obtient ou définit le nombre d'entrées conservées dans le Top global.
    /// </summary>
    public int GlobalTopSize { get; set; } = 10;

    /// <summary>
    /// Obtient ou définit une valeur indiquant si seuls les titres présents dans la bibliothèque
    /// sont conservés dans le Top global.
    /// </summary>
    public bool GlobalTopLibraryOnly { get; set; } = true;

    /// <summary>
    /// Obtient ou définit une valeur indiquant si films et séries ont chacun leur rangée,
    /// au lieu d'un classement mêlé. Sans effet si les types de médias ne sont pas « Films et séries ».
    /// </summary>
    public bool GlobalTopSplitByType { get; set; }

    /// <summary>
    /// Obtient ou définit le titre de la rangée des films, quand films et séries sont séparés.
    /// </summary>
    public string GlobalMoviesRowTitle { get; set; } = "Top 10 des films";

    /// <summary>
    /// Obtient ou définit le titre de la rangée des séries, quand films et séries sont séparés.
    /// </summary>
    public string GlobalSeriesRowTitle { get; set; } = "Top 10 des séries";

    /// <summary>
    /// Obtient une valeur indiquant si le Top mondial est calculé en deux listes séparées.
    /// </summary>
    /// <returns><c>true</c> si films et séries ont chacun leur rangée.</returns>
    public bool IsGlobalTopSplit() => GlobalTopSplitByType && GlobalTopMediaKind == TopListMediaKind.Both;

    /// <summary>
    /// Obtient ou définit la langue des métadonnées demandées au fournisseur (code BCP-47).
    /// </summary>
    public string MetadataLanguage { get; set; } = "fr-FR";

    // ------------------------------------------------------------------
    // Rangées par studio et par genre
    // ------------------------------------------------------------------

    /// <summary>
    /// Obtient ou définit une valeur indiquant si la rangée des studios est affichée.
    /// </summary>
    public bool EnableStudioRow { get; set; } = true;

    /// <summary>
    /// Obtient ou définit le titre de la rangée des studios.
    /// </summary>
    public string StudioRowTitle { get; set; } = "Par studio";

    /// <summary>
    /// Obtient ou définit le nombre de studios affichés.
    /// </summary>
    public int StudioRowSize { get; set; } = 20;

    /// <summary>
    /// Obtient ou définit le nombre minimal de titres pour qu'un studio soit retenu.
    /// </summary>
    public int MinItemsPerStudio { get; set; } = 3;

    /// <summary>
    /// Obtient ou définit une valeur indiquant si des rangées par genre sont affichées.
    /// </summary>
    public bool EnableGenreRows { get; set; } = true;

    /// <summary>
    /// Obtient ou définit le nombre de genres affichés, du plus fourni au moins fourni.
    /// </summary>
    public int GenreRowCount { get; set; } = 6;

    /// <summary>
    /// Obtient ou définit le nombre de titres affichés par rangée de genre.
    /// </summary>
    public int GenreRowItemCount { get; set; } = 20;

    /// <summary>
    /// Obtient ou définit le nombre minimal de titres pour qu'un genre soit retenu.
    /// </summary>
    public int MinItemsPerGenre { get; set; } = 5;

    // ------------------------------------------------------------------
    // Rangées dérivées de la bibliothèque
    // ------------------------------------------------------------------

    /// <summary>
    /// Obtient ou définit une valeur indiquant si la rangée « jamais vu » est affichée :
    /// les films bien notés que personne n'a encore lancés sur le serveur.
    /// </summary>
    public bool EnableNeverPlayedRow { get; set; } = true;

    /// <summary>
    /// Obtient ou définit le titre de la rangée « jamais vu ».
    /// </summary>
    public string NeverPlayedRowTitle { get; set; } = "Jamais vu";

    /// <summary>
    /// Obtient ou définit le nombre de films affichés dans la rangée « jamais vu ».
    /// </summary>
    public int NeverPlayedRowSize { get; set; } = 20;

    /// <summary>
    /// Obtient ou définit la note minimale pour qu'un film jamais lu soit proposé.
    /// </summary>
    public double NeverPlayedMinRating { get; set; } = 7.0;

    /// <summary>
    /// Obtient ou définit une valeur indiquant si la rangée « de retour » est affichée :
    /// les séries dont des épisodes viennent d'être ajoutés.
    /// </summary>
    public bool EnableReturningRow { get; set; } = true;

    /// <summary>
    /// Obtient ou définit le titre de la rangée « de retour ».
    /// </summary>
    public string ReturningRowTitle { get; set; } = "De retour cette semaine";

    /// <summary>
    /// Obtient ou définit la fenêtre, en jours, pendant laquelle un ajout d'épisode
    /// fait remonter sa série.
    /// </summary>
    public int ReturningRowDays { get; set; } = 7;

    /// <summary>
    /// Obtient ou définit le nombre de séries affichées dans la rangée « de retour ».
    /// </summary>
    public int ReturningRowSize { get; set; } = 20;

    /// <summary>
    /// Obtient ou définit une valeur indiquant si le classement de toujours est affiché,
    /// en plus de celui de la fenêtre d'observation.
    /// </summary>
    /// <remarks>
    /// Même calcul que le Top du serveur, sans fenêtre : le premier montre la tendance du
    /// moment, celui-ci le fond de catalogue. Les deux ensemble ont plus de sens que le
    /// réglage caché qui obligeait à choisir.
    /// </remarks>
    public bool EnableAllTimeRow { get; set; }

    /// <summary>
    /// Obtient ou définit le titre de la rangée du classement de toujours.
    /// </summary>
    public string AllTimeRowTitle { get; set; } = "Les plus regardés de tous les temps";

    /// <summary>
    /// Obtient ou définit le nombre d'entrées du classement de toujours.
    /// </summary>
    public int AllTimeRowSize { get; set; } = 10;

    /// <summary>
    /// Obtient ou définit la hauteur du chiffre de rang, en pourcentage de la hauteur
    /// d'affiche.
    /// </summary>
    /// <remarks>
    /// La valeur par défaut est 100 : le chiffre fait toute la hauteur de l'affiche, la
    /// proportion de Netflix, et c'est le rendu validé à l'écran. Le prix à payer est
    /// qu'une rangée classée occupe près du double d'une rangée ordinaire — sur un
    /// téléphone, une seule carte tient à l'écran. Descendre à 75 ou 55 resserre la rangée
    /// d'autant, le chevauchement suivant l'échelle.
    /// L'affiche ne change pas avec ce réglage : seul le chiffre bouge.
    /// </remarks>
    public int RankNumberScale { get; set; } = 100;

    /// <summary>
    /// Obtient ou définit la taille des rangées classées, affiche et chiffre ensemble, en
    /// pourcentage de la taille des autres affiches.
    /// </summary>
    /// <remarks>
    /// De 70 à 120, 100 par défaut : les affiches classées ont alors la taille de toutes les
    /// autres. S'en écarter est un choix explicite.
    /// </remarks>
    public int RankRowScale { get; set; } = 100;

    /// <summary>
    /// Obtient ou définit une valeur indiquant si la rangée « parce que tu as regardé »
    /// est affichée.
    /// </summary>
    /// <remarks>
    /// Contrairement aux autres rangées, celle-ci est propre à chaque compte et n'est pas
    /// précalculée : le client repère le dernier film terminé par l'utilisateur, puis
    /// demande à l'API native de Jellyfin d'autres titres du même genre.
    /// </remarks>
    public bool EnableBecauseRow { get; set; } = true;

    /// <summary>
    /// Obtient ou définit le gabarit du titre de la rangée « parce que tu as regardé ».
    /// </summary>
    /// <remarks>
    /// La séquence <c>{0}</c> est remplacée par le titre du film servant de point de départ.
    /// Un gabarit sans <c>{0}</c> reste affiché tel quel.
    /// </remarks>
    public string BecauseRowTitle { get; set; } = "Parce que tu as regardé {0}";

    /// <summary>
    /// Obtient ou définit le nombre de titres affichés dans la rangée « parce que tu as regardé ».
    /// </summary>
    public int BecauseRowSize { get; set; } = 20;

    // ------------------------------------------------------------------
    // Rafraîchissement et exposition
    // ------------------------------------------------------------------

    /// <summary>
    /// Obtient ou définit l'intervalle de recalcul automatique, en heures.
    /// </summary>
    public int RefreshIntervalHours { get; set; } = 6;

    /// <summary>
    /// Obtient ou définit l'ordre des rangées sur la page d'accueil, identifiants séparés
    /// par des virgules.
    /// </summary>
    /// <remarks>
    /// <para>
    /// Rangées du plugin : <c>local</c>, <c>global</c>, <c>returning</c>, <c>neverplayed</c>,
    /// <c>because</c>, <c>studios</c>, <c>genres</c>. Quand <see cref="ManageNativeSections"/>
    /// est actif, les sections de Jellyfin s'y ajoutent sous la forme <c>native:resume</c>,
    /// <c>native:latestmedia</c>… d'après <c>HomeSectionType</c>.
    /// </para>
    /// <para>
    /// Le client ignore les identifiants inconnus et réinsère les entrées absentes **à leur
    /// place par défaut**, pas à la fin : une configuration enregistrée avant qu'une rangée
    /// existe ne fait pas basculer la disposition le jour où elle apparaît.
    /// </para>
    /// </remarks>
    public string RowOrder { get; set; } = "local,global,returning,neverplayed,because,studios,genres";

    /// <summary>
    /// Obtient ou définit une valeur indiquant si l'ordre configuré porte aussi sur les
    /// sections natives de Jellyfin.
    /// </summary>
    /// <remarks>
    /// Désactivé par défaut, et volontairement : la disposition des sections natives est un
    /// réglage <b>par utilisateur</b> (<c>homesection{i}</c> dans ses préférences
    /// d'affichage), alors que cet ordre est global. L'activer signifie donc que l'ordre
    /// choisi ici l'emporte sur l'arrangement que chaque utilisateur s'est fait. Tant qu'il
    /// est inactif, le plugin insère ses rangées sous les bibliothèques et ne touche à rien
    /// d'autre.
    /// </remarks>
    public bool ManageNativeSections { get; set; }

    /// <summary>
    /// Obtient ou définit une valeur indiquant si les classements sont affichés directement
    /// sur la page d'accueil, sous les bibliothèques, sous forme de rangées façon Netflix.
    /// </summary>
    /// <remarks>
    /// Jellyfin ne propose aucun point d'extension serveur pour la page d'accueil : ses sections
    /// sont une énumération fermée rendue par le client web. Le plugin injecte donc un script
    /// autonome dans <c>index.html</c>, automatiquement, sans intervention de l'administrateur.
    /// </remarks>
    public bool EnableHomeRows { get; set; } = true;

    /// <summary>
    /// Obtient ou définit le titre de la rangée du Top local sur la page d'accueil.
    /// </summary>
    public string LocalRowTitle { get; set; } = "Top 10 sur ce serveur";

    /// <summary>
    /// Obtient ou définit le titre de la rangée du Top mondial sur la page d'accueil.
    /// </summary>
    public string GlobalRowTitle { get; set; } = "Top 10 mondial";

    /// <summary>
    /// Obtient ou définit la couleur d'accentuation des rangées (hexadécimal).
    /// </summary>
    public string HighlightColor { get; set; } = "#775BF4";

    /// <summary>
    /// Obtient ou définit une valeur indiquant si un titre du Top mondial absent de la
    /// bibliothèque peut être demandé à Seerr depuis son affiche.
    /// </summary>
    /// <remarks>
    /// Seerr désigne Jellyseerr, Overseerr et leur successeur, qui partagent la même API. Les
    /// titres absents ne s'affichent que si « ne garder que les titres présents dans la
    /// bibliothèque » est décoché. Chaque demande part au nom du compte Seerr de
    /// l'utilisateur, qui doit donc exister dans Seerr — importé depuis Jellyfin.
    /// </remarks>
    public bool EnableSeerrRequests { get; set; }

    /// <summary>
    /// Obtient ou définit l'adresse de Seerr, telle que le serveur Jellyfin l'atteint.
    /// </summary>
    public string SeerrUrl { get; set; } = string.Empty;

    /// <summary>
    /// Obtient ou définit l'adresse de Seerr telle que les navigateurs l'atteignent.
    /// </summary>
    /// <remarks>
    /// Distincte de <see cref="SeerrUrl"/>, qui est souvent une adresse interne. Vide : aucun
    /// lien vers Seerr n'est proposé. Elle n'est transmise qu'avec la fiche d'un titre absent.
    /// </remarks>
    public string SeerrPublicUrl { get; set; } = string.Empty;

    /// <summary>
    /// Obtient ou définit la clé d'API de Seerr. Elle n'est jamais transmise aux navigateurs.
    /// </summary>
    public string SeerrApiKey { get; set; } = string.Empty;

    /// <summary>
    /// Obtient ou définit une valeur indiquant si chaque demande propose les options avancées de
    /// Seerr : serveur de destination, profil de qualité, dossier racine.
    /// </summary>
    /// <remarks>
    /// L'équivalent de « Afficher les options avancées » dans Jellyfin Enhanced. Seerr ne filtre
    /// pas ces choix selon les droits du compte : le serveur les vérifie contre les listes que
    /// Seerr publie, pour qu'aucun dossier arbitraire n'arrive jusqu'à Sonarr ou Radarr.
    /// </remarks>
    public bool SeerrAdvancedRequests { get; set; }

    /// <summary>
    /// Obtient ou définit une valeur indiquant si chaque compte peut régler ses propres rangées.
    /// </summary>
    /// <remarks>
    /// <para>
    /// Les réglages de cette page valent pour tout le serveur. Quand cette case est cochée,
    /// ils ne sont plus qu'un <b>défaut</b> : chaque utilisateur peut choisir ses rangées,
    /// leur ordre et sa couleur depuis un panneau ouvert sur sa propre page d'accueil. Ce
    /// qu'il ne touche pas continue de suivre cette page — activer une rangée ici la fait
    /// donc apparaître chez tous ceux qui n'ont rien décidé à son sujet.
    /// </para>
    /// <para>
    /// Décocher n'efface rien : les choix déjà enregistrés sont simplement ignorés, et
    /// reprennent effet si la case est recochée.
    /// </para>
    /// </remarks>
    public bool AllowUserPreferences { get; set; } = true;

    /// <summary>
    /// Obtient ou définit une valeur indiquant si les sections natives de Jellyfin
    /// (derniers ajouts, reprise de lecture, prochainement…) sont masquées sur la page
    /// d'accueil, pour ne laisser que les bibliothèques et les rangées du plugin.
    /// </summary>
    /// <remarks>
    /// Désactivé par défaut : ce réglage modifie la page d'accueil de tous les comptes du
    /// serveur, et les sections natives restent configurables par utilisateur dans Jellyfin.
    /// </remarks>
    public bool HideNativeHomeSections { get; set; }

    /// <summary>
    /// Obtient ou définit une valeur indiquant si les classements sont aussi matérialisés
    /// en collections Jellyfin, pour les clients qui n'exécutent pas le script (Kodi, Android TV).
    /// </summary>
    public bool SyncCollections { get; set; }

    /// <summary>
    /// Obtient ou définit le nom de la collection du Top local.
    /// </summary>
    public string LocalCollectionName { get; set; } = "Top 10 du serveur";

    /// <summary>
    /// Obtient ou définit le nom de la collection du Top global.
    /// </summary>
    /// <remarks>
    /// Différent du titre de la rangée par défaut : identiques, la page de réglages annonçait un
    /// doublon dès qu'on cochait « créer aussi une collection ». Une installation existante
    /// garde le nom qu'elle a enregistré.
    /// </remarks>
    public string GlobalCollectionName { get; set; } = "Tendances mondiales";

    /// <summary>
    /// Obtient ou définit l'identifiant de la collection du Top local, mémorisé après création.
    /// Champ technique, non exposé dans la page de configuration.
    /// </summary>
    public string LocalCollectionId { get; set; } = string.Empty;

    /// <summary>
    /// Obtient ou définit l'identifiant de la collection du Top global, mémorisé après création.
    /// Champ technique, non exposé dans la page de configuration.
    /// </summary>
    public string GlobalCollectionId { get; set; } = string.Empty;
}
