using System;

namespace JellyfinCarouselPlugin.Models;

/// <summary>
/// Une entrée classée d'un Top N. Immuable une fois publiée dans un <see cref="TopListSnapshot"/>.
/// </summary>
public sealed class TopListEntry
{
    /// <summary>
    /// Obtient ou définit le rang, à partir de 1.
    /// </summary>
    public int Rank { get; set; }

    /// <summary>
    /// Obtient ou définit l'identifiant de l'élément dans la bibliothèque Jellyfin.
    /// <see cref="Guid.Empty"/> quand le titre n'est pas présent localement (Top global uniquement).
    /// </summary>
    public Guid ItemId { get; set; }

    /// <summary>
    /// Obtient ou définit le titre affichable, utilisé quand l'élément n'est pas dans la bibliothèque.
    /// </summary>
    public string Name { get; set; } = string.Empty;

    /// <summary>
    /// Obtient ou définit l'année de production, si connue.
    /// </summary>
    public int? ProductionYear { get; set; }

    /// <summary>
    /// Obtient ou définit la saison du dernier épisode ajouté (rangée « de retour »).
    /// </summary>
    public int? SeasonNumber { get; set; }

    /// <summary>
    /// Obtient ou définit le numéro de ce dernier épisode dans sa saison.
    /// </summary>
    public int? EpisodeNumber { get; set; }

    /// <summary>
    /// Obtient ou définit l'identifiant TMDB, si connu.
    /// </summary>
    public string? TmdbId { get; set; }

    /// <summary>
    /// Obtient ou définit l'identifiant IMDb, si connu.
    /// </summary>
    public string? ImdbId { get; set; }

    /// <summary>
    /// Obtient ou définit l'affiche fournie par la source externe, utilisée quand le titre
    /// n'est pas présent dans la bibliothèque.
    /// </summary>
    public string? PosterUrl { get; set; }

    /// <summary>
    /// Obtient ou définit le type TMDB du titre, <c>movie</c> ou <c>tv</c> (Top mondial).
    /// </summary>
    /// <remarks>
    /// L'identifiant TMDB seul est ambigu : films et séries sont numérotés séparément, et le
    /// 1399 d'une série n'est pas le 1399 d'un film. Une demande à Seerr a besoin des deux.
    /// Un instantané antérieur n'en porte pas : aucun bouton jusqu'au prochain recalcul.
    /// </remarks>
    public string? MediaType { get; set; }

    /// <summary>
    /// Obtient une valeur indiquant si le titre existe dans la bibliothèque locale.
    /// </summary>
    public bool IsInLibrary => ItemId != Guid.Empty;
}
