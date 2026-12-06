using JellyfinCarouselPlugin.Providers;
using JellyfinCarouselPlugin.Services;
using MediaBrowser.Controller;
using MediaBrowser.Controller.Plugins;
using Microsoft.Extensions.DependencyInjection;

namespace JellyfinCarouselPlugin;

/// <summary>
/// Enregistre les services du plugin dans le conteneur d'injection de dépendances de Jellyfin.
/// </summary>
public class PluginServiceRegistrator : IPluginServiceRegistrator
{
    /// <inheritdoc />
    public void RegisterServices(IServiceCollection serviceCollection, IServerApplicationHost applicationHost)
    {
        // L'instantané des classements doit survivre entre deux requêtes : singleton obligatoire.
        serviceCollection.AddSingleton<SnapshotStorage>();
        serviceCollection.AddSingleton<ITopListStore, TopListStore>();
        serviceCollection.AddSingleton<ICatalogStore, CatalogStore>();

        serviceCollection.AddSingleton<PlaybackReportingReader>();
        serviceCollection.AddSingleton<ActivityStats>();
        serviceCollection.AddSingleton<LocalTopListBuilder>();
        serviceCollection.AddSingleton<GlobalTopListBuilder>();
        serviceCollection.AddSingleton<CatalogBuilder>();
        serviceCollection.AddSingleton<LibraryRowBuilder>();
        serviceCollection.AddSingleton<CollectionSynchronizer>();
        serviceCollection.AddSingleton<TopListRefreshService>();
        serviceCollection.AddSingleton<RefreshHealth>();

        // Les préférences sont lues à chaque chargement de la page d'accueil de chaque
        // compte : elles vivent en mémoire, donc le service doit être unique.
        serviceCollection.AddSingleton<UserPreferenceStore>();

        // Le client HTTP de Seerr ne suit pas les redirections : la clé d'API n'a pas à les suivre.
        serviceCollection.AddHttpClient(SeerrHttp.ClientName).ConfigurePrimaryHttpMessageHandler(SeerrHttp.CreateHandler);

        // Garde en mémoire l'association des comptes et l'état des titres : un singleton.
        serviceCollection.AddSingleton<SeerrClient>();

        // Un titre du Top mondial qui arrive dans la bibliothèque — une demande Seerr servie —
        // y passe « présent » sans attendre le recalcul suivant.
        serviceCollection.AddHostedService<GlobalTopLibraryWatcher>();

        // Un réglage enregistré prend effet tout de suite, pas au recalcul suivant.
        serviceCollection.AddHostedService<RefreshOnSettingsChange>();

        // Les sources externes sont injectées en liste ; le fournisseur actif est choisi à l'exécution.
        serviceCollection.AddSingleton<ITrendingProvider, TmdbTrendingProvider>();
        serviceCollection.AddSingleton<ITrendingProvider, TraktTrendingProvider>();
    }
}
