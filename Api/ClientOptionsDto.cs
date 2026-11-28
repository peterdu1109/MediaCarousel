using System;
using System.Collections.Generic;

namespace JellyfinCarouselPlugin.Api;

/// <summary>
/// Réglages d'affichage transmis au script de la page d'accueil.
/// </summary>
/// <remarks>
/// Ce contrat est volontairement minimal : il ne contient que ce dont le rendu a besoin.
/// La configuration complète du plugin — clé d'API externe comprise — reste réservée aux
/// administrateurs via l'API de configuration de Jellyfin.
/// </remarks>
public sealed class ClientOptionsDto
{
    /// <summary>Obtient ou définit une valeur indiquant si les rangées doivent être affichées.</summary>
    public bool EnableHomeRows { get; set; }

    /// <summary>Obtient ou définit une valeur indiquant si la rangée du Top local est active.</summary>
    public bool ShowLocalRow { get; set; }

    /// <summary>Obtient ou définit une valeur indiquant si la rangée du Top mondial est active.</summary>
    public bool ShowGlobalRow { get; set; }

    /// <summary>Obtient ou définit le titre de la rangée du Top local.</summary>
    public string LocalRowTitle { get; set; } = string.Empty;

    /// <summary>Obtient ou définit le titre de la rangée du Top mondial.</summary>
    public string GlobalRowTitle { get; set; } = string.Empty;

    /// <summary>
    /// Obtient ou définit une valeur indiquant si le Top mondial se présente en deux rangées,
    /// une pour les films et une pour les séries.
    /// </summary>
    public bool GlobalSplit { get; set; }

    /// <summary>Obtient ou définit le titre de la rangée des films du Top mondial.</summary>
    public string GlobalMoviesRowTitle { get; set; } = string.Empty;

    /// <summary>Obtient ou définit le titre de la rangée des séries du Top mondial.</summary>
    public string GlobalSeriesRowTitle { get; set; } = string.Empty;

    /// <summary>Obtient ou définit la couleur d'accentuation.</summary>
    public string HighlightColor { get; set; } = string.Empty;

    /// <summary>Obtient ou définit le nombre d'entrées de la rangée du Top local.</summary>
    public int LocalRowSize { get; set; }

    /// <summary>Obtient ou définit le nombre d'entrées de la rangée du Top mondial.</summary>
    public int GlobalRowSize { get; set; }

    /// <summary>Obtient ou définit une valeur indiquant si la rangée des studios est active.</summary>
    public bool ShowStudioRow { get; set; }

    /// <summary>Obtient ou définit le titre de la rangée des studios.</summary>
    public string StudioRowTitle { get; set; } = string.Empty;

    /// <summary>Obtient ou définit le nombre de studios affichés.</summary>
    public int StudioRowSize { get; set; }

    /// <summary>Obtient ou définit une valeur indiquant si les rangées par genre sont actives.</summary>
    public bool ShowGenreRows { get; set; }

    /// <summary>Obtient ou définit le nombre de rangées de genre.</summary>
    public int GenreRowCount { get; set; }

    /// <summary>Obtient ou définit le nombre de titres par rangée de genre.</summary>
    public int GenreRowItemCount { get; set; }

    /// <summary>Obtient ou définit une valeur indiquant si la rangée « jamais vu » est active.</summary>
    public bool ShowNeverPlayedRow { get; set; }

    /// <summary>Obtient ou définit le titre de la rangée « jamais vu ».</summary>
    public string NeverPlayedRowTitle { get; set; } = string.Empty;

    /// <summary>Obtient ou définit le nombre d'entrées de la rangée « jamais vu ».</summary>
    public int NeverPlayedRowSize { get; set; }

    /// <summary>Obtient ou définit une valeur indiquant si la rangée « de retour » est active.</summary>
    public bool ShowReturningRow { get; set; }

    /// <summary>Obtient ou définit le titre de la rangée « de retour ».</summary>
    public string ReturningRowTitle { get; set; } = string.Empty;

    /// <summary>Obtient ou définit le nombre d'entrées de la rangée « de retour ».</summary>
    public int ReturningRowSize { get; set; }

    /// <summary>Obtient ou définit une valeur indiquant si le classement de toujours est actif.</summary>
    public bool ShowAllTimeRow { get; set; }

    /// <summary>Obtient ou définit le titre du classement de toujours.</summary>
    public string AllTimeRowTitle { get; set; } = string.Empty;

    /// <summary>Obtient ou définit le nombre d'entrées du classement de toujours.</summary>
    public int AllTimeRowSize { get; set; }

    /// <summary>Obtient ou définit la hauteur du chiffre, en pourcentage de l'affiche.</summary>
    public int RankNumberScale { get; set; } = 100;

    /// <summary>
    /// Obtient ou définit la taille des rangées classées, affiche et chiffre ensemble, en
    /// pourcentage de la taille des autres affiches.
    /// </summary>
    public int RankRowScale { get; set; } = 100;

    /// <summary>Obtient ou définit une valeur indiquant si la rangée « parce que tu as regardé » est active.</summary>
    public bool ShowBecauseRow { get; set; }

    /// <summary>Obtient ou définit le gabarit du titre de la rangée « parce que tu as regardé ».</summary>
    public string BecauseRowTitle { get; set; } = string.Empty;

    /// <summary>Obtient ou définit le nombre d'entrées de la rangée « parce que tu as regardé ».</summary>
    public int BecauseRowSize { get; set; }

    /// <summary>Obtient ou définit l'ordre des rangées, identifiants séparés par des virgules.</summary>
    public string RowOrder { get; set; } = string.Empty;

    /// <summary>Obtient ou définit une valeur indiquant si l'ordre porte aussi sur les sections natives.</summary>
    public bool ManageNativeSections { get; set; }

    /// <summary>
    /// Obtient ou définit une valeur indiquant si les sections natives de Jellyfin
    /// doivent être masquées sur la page d'accueil.
    /// </summary>
    public bool HideNativeSections { get; set; }

    /// <summary>
    /// Obtient ou définit une valeur indiquant si l'appelant peut régler ses propres rangées.
    /// </summary>
    /// <remarks>
    /// Les autres champs de ce contrat sont déjà fusionnés avec les choix de l'appelant :
    /// celui-ci ne sert qu'à décider si le bouton de personnalisation est proposé.
    /// </remarks>
    public bool AllowUserPreferences { get; set; }

    /// <summary>
    /// Obtient ou définit une valeur indiquant si les titres absents du Top mondial peuvent
    /// être demandés à Seerr.
    /// </summary>
    /// <remarks>
    /// Vrai seulement si l'intégration est activée ET complète — adresse et clé. Ni l'une ni
    /// l'autre ne sont publiées : les demandes passent par le serveur.
    /// </remarks>
    public bool SeerrRequests { get; set; }

    /// <summary>
    /// Obtient ou définit une valeur indiquant si les demandes proposent serveur, profil de
    /// qualité et dossier racine.
    /// </summary>
    public bool SeerrAdvanced { get; set; }

    /// <summary>
    /// Obtient ou définit les rangées que l'administrateur affiche, par nom de case
    /// (<c>ShowLocalRow</c>…).
    /// </summary>
    /// <remarks>
    /// Le panneau « Mes rangées » ne propose que celles-là : une rangée coupée par
    /// l'administrateur n'est plus recalculée, un compte qui la rallumait recevait un
    /// classement figé, parfois vieux de plusieurs mois.
    /// </remarks>
    public IReadOnlyList<string> ServerRows { get; set; } = Array.Empty<string>();

    /// <summary>
    /// Obtient ou définit les bibliothèques auxquelles le script restreint ses propres requêtes
    /// (genres, « Parce que tu as regardé »).
    /// </summary>
    /// <remarks>
    /// Toujours rempli : ces rangées interrogent <c>/Items</c> directement et montraient sinon les
    /// titres des bibliothèques exclues et des plugins de chaîne. Seules figurent les bibliothèques
    /// que le compte appelant voit et qui peuvent contenir des films ou des séries.
    /// </remarks>
    public IReadOnlyList<string> LibraryIds { get; set; } = Array.Empty<string>();
}
