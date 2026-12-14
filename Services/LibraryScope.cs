using System;
using System.Collections.Generic;
using System.Linq;

namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Calcule les bibliothèques auxquelles une requête de classement doit se restreindre.
/// </summary>
/// <remarks>
/// Filtrer après une requête limitée ne suffit pas : un catalogue IPTV ou une bibliothèque
/// exclue peut occuper toutes les places de la limite, et la rangée sort vide. La restriction
/// doit donc porter sur la requête elle-même, par ses ancêtres. Sans dépendance Jellyfin pour
/// rester testable seule.
/// </remarks>
public static class LibraryScope
{
    private static readonly HashSet<string> WithoutTitles = new(StringComparer.OrdinalIgnoreCase)
    {
        "music", "books", "playlists", "boxsets", "musicvideos", "photos"
    };

    /// <summary>
    /// Retire les bibliothèques exclues de la liste des bibliothèques du serveur.
    /// </summary>
    /// <param name="libraries">Les identifiants des bibliothèques du serveur.</param>
    /// <param name="excludedLibraries">Les identifiants des bibliothèques exclues.</param>
    /// <returns>Les bibliothèques à interroger, sans doublon, dans l'ordre reçu.</returns>
    public static Guid[] Allowed(IEnumerable<Guid> libraries, IReadOnlyCollection<Guid> excludedLibraries)
    {
        ArgumentNullException.ThrowIfNull(libraries);
        ArgumentNullException.ThrowIfNull(excludedLibraries);

        return libraries
            .Where(id => id != Guid.Empty && !excludedLibraries.Contains(id))
            .Distinct()
            .ToArray();
    }

    /// <summary>
    /// Dit si un élément est écarté d'après les bibliothèques qui le contiennent : il l'est quand
    /// elles sont toutes exclues, comme une requête restreinte par <see cref="Allowed"/>.
    /// </summary>
    /// <param name="itemLibraries">Les bibliothèques qui contiennent l'élément.</param>
    /// <param name="excludedLibraries">Les identifiants des bibliothèques exclues.</param>
    /// <returns>Vrai si l'élément doit être ignoré ; faux s'il n'est dans aucune bibliothèque.</returns>
    public static bool IsExcluded(IEnumerable<Guid> itemLibraries, IReadOnlyCollection<Guid> excludedLibraries)
    {
        ArgumentNullException.ThrowIfNull(itemLibraries);
        ArgumentNullException.ThrowIfNull(excludedLibraries);

        var libraries = itemLibraries.ToArray();
        return libraries.Length > 0 && libraries.All(excludedLibraries.Contains);
    }

    /// <summary>
    /// Donne les bibliothèques auxquelles le script restreint ses propres requêtes, avec ou sans
    /// exclusion : sans restriction, <c>/Items</c> renvoie aussi le contenu des plugins de chaîne.
    /// </summary>
    /// <param name="libraries">Les bibliothèques du compte, avec leur type s'il est connu.</param>
    /// <param name="excludedLibraries">Les identifiants des bibliothèques exclues.</param>
    /// <returns>Les bibliothèques pouvant contenir des films ou des séries.</returns>
    public static Guid[] ForClient(
        IEnumerable<(Guid Id, string? CollectionType)> libraries,
        IReadOnlyCollection<Guid> excludedLibraries)
    {
        ArgumentNullException.ThrowIfNull(libraries);

        return Allowed(
            libraries
                .Where(library => library.CollectionType is null || !WithoutTitles.Contains(library.CollectionType))
                .Select(library => library.Id),
            excludedLibraries);
    }
}
