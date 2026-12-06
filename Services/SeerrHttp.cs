using System.Net;
using System.Net.Http;

namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Le client HTTP nommé des échanges avec Seerr.
/// </summary>
/// <remarks>
/// Il ne suit aucune redirection : la clé d'API part dans un en-tête que .NET ne retire pas
/// quand l'adresse change d'hôte, et une redirection la livrerait à n'importe quel serveur.
/// Une réponse 3xx est donc rendue telle quelle, et signalée à l'administrateur.
/// </remarks>
public static class SeerrHttp
{
    /// <summary>Nom du client dans la fabrique de clients HTTP.</summary>
    public const string ClientName = "MediaCarousel.Seerr";

    /// <summary>
    /// Crée le gestionnaire du client : décompression comme le client par défaut, sans suivi des redirections.
    /// </summary>
    /// <returns>Le gestionnaire.</returns>
    public static HttpMessageHandler CreateHandler()
        => new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            AutomaticDecompression = DecompressionMethods.All
        };
}
