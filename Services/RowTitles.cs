using System;

namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Titres de rangées transmis au script.
/// </summary>
public static class RowTitles
{
    /// <summary>
    /// Titre à transmettre : vide quand il est celui par défaut, écrit en français.
    /// </summary>
    /// <remarks>
    /// Le réglage naît avec un titre français, alors que le script traduit les siens quand le
    /// titre reçu est vide. Sans cette règle, un compte en anglais voyait « Top 10 mondial ».
    /// Un titre que l'administrateur a modifié passe tel quel.
    /// </remarks>
    /// <param name="title">Le titre réglé.</param>
    /// <param name="defaultTitle">Le titre par défaut du réglage.</param>
    /// <returns>Le titre, ou une chaîne vide s'il suit la langue du compte.</returns>
    public static string ForClient(string? title, string? defaultTitle)
        => string.IsNullOrWhiteSpace(title)
            || string.Equals(title.Trim(), defaultTitle?.Trim(), StringComparison.Ordinal)
                ? string.Empty
                : title;
}
