using System;
using JellyfinCarouselPlugin.Models;

namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Règles de l'état affiché dans la page de configuration.
/// </summary>
public static class StatusRules
{
    /// <summary>Source d'un instantané qu'aucun calcul n'a produit (<see cref="TopListSnapshot.Empty"/>).</summary>
    public const string NoSource = "None";

    /// <summary>
    /// Dit si un calcul a produit cet instantané, même sans aucun titre.
    /// </summary>
    /// <param name="snapshot">L'instantané publié.</param>
    /// <returns>Vrai s'il vient d'un calcul.</returns>
    public static bool IsComputed(TopListSnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        return snapshot.Entries.Count > 0 || !string.Equals(snapshot.Source, NoSource, StringComparison.Ordinal);
    }

    /// <summary>
    /// Date à montrer pour un classement : celle de son calcul, même vide.
    /// </summary>
    /// <remarks>
    /// Un calcul sans résultat — « Prochaines sorties » sur la seule bibliothèque, par exemple —
    /// passait pour « en attente du premier calcul » : la page ne montrait pas de date.
    /// </remarks>
    /// <param name="snapshot">L'instantané publié.</param>
    /// <returns>La date du calcul, ou <see langword="null"/> si aucun n'a eu lieu.</returns>
    public static DateTime? StampOf(TopListSnapshot snapshot)
        => IsComputed(snapshot) ? snapshot.GeneratedUtc : null;

    /// <summary>
    /// Date à montrer pour un catalogue : celle de son agrégation, même vide.
    /// </summary>
    /// <param name="snapshot">Le catalogue publié.</param>
    /// <returns>La date de l'agrégation, ou <see langword="null"/> si aucune n'a eu lieu.</returns>
    public static DateTime? StampOf(CatalogSnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        return snapshot.Computed ? snapshot.GeneratedUtc : null;
    }
}
