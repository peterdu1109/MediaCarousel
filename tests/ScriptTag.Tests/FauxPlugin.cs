namespace JellyfinCarouselPlugin;

/// <summary>
/// Remplace le plugin, qui ne se charge pas hors serveur : le relais d'affiches n'en lit que le
/// dossier de donnees, absent ici (pas de cache).
/// </summary>
public sealed class Plugin
{
    /// <summary>Obtient l'instance : aucune hors serveur.</summary>
    public static Plugin? Instance => null;

    /// <summary>Obtient le dossier de donnees.</summary>
    public string DataFolderPath => string.Empty;
}
