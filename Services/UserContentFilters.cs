using Jellyfin.Data;
using Jellyfin.Database.Implementations.Entities;
using Jellyfin.Database.Implementations.Enums;

namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Dit si un compte est soumis à un filtre de contenu : plafond de classification, étiquettes
/// ou éléments non classés.
/// </summary>
/// <remarks>
/// Ne pas utiliser <c>HasContentRestrictions</c> de Jellyfin pour décider des titres absents : il
/// compte aussi « accès à toutes les bibliothèques » décoché et les bibliothèques bloquées. Un
/// titre absent n'est dans aucune bibliothèque, donc une limite de bibliothèques ne le concerne
/// pas : un compte limité à ses films et séries n'en voyait aucun à demander (constaté sur le
/// serveur réel, 2026-12-15).
/// </remarks>
internal static class UserContentFilters
{
    /// <summary>
    /// Indique si le compte a un plafond de classification, des étiquettes ou bloque les non classés.
    /// </summary>
    /// <param name="user">Le compte.</param>
    /// <returns>Vrai si un titre sans classification ni étiquettes ne peut lui être montré sans risque.</returns>
    public static bool Has(User user)
        => GlobalTopFallback.HasContentFilters(
            user.MaxParentalRatingScore.HasValue,
            user.GetPreference(PreferenceKind.BlockedTags).Length,
            user.GetPreference(PreferenceKind.AllowedTags).Length,
            user.GetPreference(PreferenceKind.BlockUnratedItems).Length);
}
