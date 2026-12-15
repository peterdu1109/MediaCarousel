namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Règles de décision des collections, sans dépendance Jellyfin pour rester testables seules.
/// </summary>
public static class CollectionRules
{
    /// <summary>
    /// Indique si une collection doit être vidée parce que son classement ne contient plus aucun titre
    /// de la bibliothèque.
    /// </summary>
    /// <remarks>
    /// Un échec de la source ne passe jamais ici : le calcul lève alors une exception avant la
    /// synchronisation, et le classement précédent reste. Arriver avec zéro titre signifie que le
    /// classement est vraiment vide ; laisser l'ancien contenu le montrerait à tous les comptes
    /// alors que les rangées de l'accueil sont déjà vides.
    /// </remarks>
    /// <param name="collectionExists">Vrai si la collection existe déjà.</param>
    /// <param name="currentChildren">Le nombre de titres qu'elle contient.</param>
    /// <returns>Vrai s'il y a quelque chose à retirer.</returns>
    public static bool ShouldClearWhenEmpty(bool collectionExists, int currentChildren)
        => collectionExists && currentChildren > 0;
}
