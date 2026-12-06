using System;
using System.Collections.Generic;

namespace JellyfinCarouselPlugin.Models;

/// <summary>
/// Résultat figé d'une agrégation de catalogue, publié en bloc pour être lu sans verrou.
/// </summary>
public sealed class CatalogSnapshot
{
    /// <summary>
    /// Initialise une nouvelle instance de la classe <see cref="CatalogSnapshot"/>.
    /// </summary>
    /// <param name="kind">Nature du catalogue.</param>
    /// <param name="entries">Entrées déjà triées par nombre de titres décroissant.</param>
    public CatalogSnapshot(CatalogKind kind, IReadOnlyList<CatalogEntry> entries)
        : this(kind, entries, DateTime.UtcNow, true)
    {
    }

    private CatalogSnapshot(CatalogKind kind, IReadOnlyList<CatalogEntry> entries, DateTime generatedUtc, bool computed)
    {
        Kind = kind;
        Entries = entries;
        GeneratedUtc = generatedUtc;
        Computed = computed;
    }

    /// <summary>
    /// Obtient la nature du catalogue.
    /// </summary>
    public CatalogKind Kind { get; }

    /// <summary>
    /// Obtient l'instant de génération (UTC).
    /// </summary>
    public DateTime GeneratedUtc { get; }

    /// <summary>
    /// Obtient une valeur indiquant si une agrégation a eu lieu : un catalogue calculé peut être vide.
    /// </summary>
    public bool Computed { get; }

    /// <summary>
    /// Obtient les entrées, classées par nombre de titres décroissant.
    /// </summary>
    public IReadOnlyList<CatalogEntry> Entries { get; }

    /// <summary>
    /// Obtient un catalogue vide, utilisé tant qu'aucune agrégation n'a eu lieu.
    /// </summary>
    /// <param name="kind">Nature du catalogue.</param>
    /// <returns>Un catalogue sans entrée.</returns>
    public static CatalogSnapshot Empty(CatalogKind kind) => new(kind, Array.Empty<CatalogEntry>(), DateTime.UtcNow, false);

    /// <summary>
    /// Reconstitue un catalogue lu depuis le disque, en conservant sa date d'agrégation d'origine.
    /// </summary>
    /// <param name="kind">Nature du catalogue.</param>
    /// <param name="entries">Entrées agrégées.</param>
    /// <param name="generatedUtc">Instant de l'agrégation d'origine.</param>
    /// <returns>Le catalogue reconstitué.</returns>
    public static CatalogSnapshot Restore(
        CatalogKind kind,
        IReadOnlyList<CatalogEntry> entries,
        DateTime generatedUtc) => new(kind, entries, generatedUtc, true);
}
