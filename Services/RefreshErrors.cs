using System;
using System.Net;
using System.Net.Http;

namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Codes stables des échecs d'un recalcul : la page de configuration les traduit, dans la
/// langue de l'administrateur, au lieu d'afficher le message français du serveur.
/// </summary>
public static class RefreshErrors
{
    /// <summary>
    /// Le code d'une erreur rattrapée.
    /// </summary>
    /// <param name="exception">L'erreur.</param>
    /// <returns><c>key-refused</c>, <c>not-found</c>, <c>rate-limited</c>, <c>source-down</c>,
    /// <c>network</c>, <c>timeout</c>, <c>empty-source</c> ou <c>error</c>.</returns>
    public static string CodeOf(Exception exception)
    {
        ArgumentNullException.ThrowIfNull(exception);

        return exception switch
        {
            EmptySourceException => "empty-source",
            TimeoutException => "timeout",
            HttpRequestException { StatusCode: HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden } => "key-refused",
            HttpRequestException { StatusCode: HttpStatusCode.NotFound } => "not-found",
            HttpRequestException { StatusCode: HttpStatusCode.TooManyRequests } => "rate-limited",
            HttpRequestException { StatusCode: { } status } when (int)status >= 500 => "source-down",
            HttpRequestException => "network",
            _ => "error"
        };
    }

    /// <summary>
    /// La clé de section que la page traduit, d'après le nom lisible donné au bilan.
    /// </summary>
    /// <param name="section">Le nom lisible de la section.</param>
    /// <returns>La clé, ou <see langword="null"/> pour une section inconnue.</returns>
    public static string? SectionKey(string section) => section switch
    {
        "Top du serveur" => "localTop",
        "Top mondial" => "globalTop",
        "top de toujours" => "allTime",
        "jamais vu" => "neverPlayed",
        "de retour" => "returning",
        "studios et genres" => "catalogs",
        _ => null
    };
}

/// <summary>
/// La source externe a répondu sans aucun titre, ce qui n'est pas sa réponse normale.
/// </summary>
public sealed class EmptySourceException : InvalidOperationException
{
    /// <summary>
    /// Initialise une nouvelle instance de la classe <see cref="EmptySourceException"/>.
    /// </summary>
    /// <param name="message">Le message pour le journal.</param>
    public EmptySourceException(string message)
        : base(message)
    {
    }
}
