namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Nom et description des tâches planifiées, dans la langue d'affichage du serveur : français
/// pour un serveur en français, anglais sinon, comme <see cref="PluginDescription"/>.
/// </summary>
public static class TaskTexts
{
    /// <summary>Nom de la tâche qui recalcule les classements.</summary>
    /// <param name="uiCulture">La langue du serveur, ou <c>null</c>.</param>
    /// <returns>Le texte dans cette langue.</returns>
    public static string RefreshName(string? uiCulture) => Pick(
        uiCulture,
        "Recalcul des classements MediaCarousel",
        "Refresh MediaCarousel rankings");

    /// <summary>Description de la tâche qui recalcule les classements.</summary>
    /// <param name="uiCulture">La langue du serveur, ou <c>null</c>.</param>
    /// <returns>Le texte dans cette langue.</returns>
    public static string RefreshDescription(string? uiCulture) => Pick(
        uiCulture,
        "Recalcule le Top du serveur à partir des statistiques de lecture et récupère le Top mondial auprès de la source externe configurée.",
        "Rebuilds the server Top from playback statistics and fetches the worldwide Top from the configured external source.");

    /// <summary>Nom de la tâche qui insère le script dans l'interface web.</summary>
    /// <param name="uiCulture">La langue du serveur, ou <c>null</c>.</param>
    /// <returns>Le texte dans cette langue.</returns>
    public static string InjectionName(string? uiCulture) => Pick(
        uiCulture,
        "Intégration de MediaCarousel à la page d'accueil",
        "Add MediaCarousel to the home page");

    /// <summary>Description de la tâche qui insère le script dans l'interface web.</summary>
    /// <param name="uiCulture">La langue du serveur, ou <c>null</c>.</param>
    /// <returns>Le texte dans cette langue.</returns>
    public static string InjectionDescription(string? uiCulture) => Pick(
        uiCulture,
        "Insère le script d'affichage des rangées Top 10 dans l'interface web de Jellyfin.",
        "Inserts the script that displays the Top 10 rows into the Jellyfin web interface.");

    private static string Pick(string? uiCulture, string french, string english)
        => PluginDescription.IsFrench(uiCulture) ? french : english;
}
