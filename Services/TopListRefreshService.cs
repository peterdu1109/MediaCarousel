using System;
using System.Globalization;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using JellyfinCarouselPlugin.Configuration;
using JellyfinCarouselPlugin.Models;
using Microsoft.Extensions.Logging;

namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Orchestre le recalcul des classements : Top local, Top global, puis synchronisation
/// des collections. Point d'entrée unique de la tâche planifiée et du rafraîchissement manuel.
/// </summary>
public sealed class TopListRefreshService
{
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly LocalTopListBuilder _localBuilder;
    private readonly GlobalTopListBuilder _globalBuilder;
    private readonly CatalogBuilder _catalogBuilder;
    private readonly LibraryRowBuilder _libraryRowBuilder;
    private readonly CollectionSynchronizer _collectionSynchronizer;
    private readonly ITopListStore _store;
    private readonly ICatalogStore _catalogStore;
    private readonly RefreshHealth _health;
    private readonly ILogger<TopListRefreshService> _logger;

    /// <summary>
    /// Initialise une nouvelle instance de la classe <see cref="TopListRefreshService"/>.
    /// </summary>
    /// <param name="localBuilder">Calculateur du Top local.</param>
    /// <param name="globalBuilder">Calculateur du Top global.</param>
    /// <param name="catalogBuilder">Agrégateur des studios et des genres.</param>
    /// <param name="libraryRowBuilder">Constructeur des rangées dérivées de la bibliothèque.</param>
    /// <param name="collectionSynchronizer">Synchroniseur de collections.</param>
    /// <param name="store">Stockage des classements.</param>
    /// <param name="catalogStore">Stockage des catalogues.</param>
    /// <param name="health">Bilan du dernier recalcul.</param>
    /// <param name="logger">Journal.</param>
    public TopListRefreshService(
        LocalTopListBuilder localBuilder,
        GlobalTopListBuilder globalBuilder,
        CatalogBuilder catalogBuilder,
        LibraryRowBuilder libraryRowBuilder,
        CollectionSynchronizer collectionSynchronizer,
        ITopListStore store,
        ICatalogStore catalogStore,
        RefreshHealth health,
        ILogger<TopListRefreshService> logger)
    {
        _localBuilder = localBuilder;
        _globalBuilder = globalBuilder;
        _catalogBuilder = catalogBuilder;
        _libraryRowBuilder = libraryRowBuilder;
        _collectionSynchronizer = collectionSynchronizer;
        _store = store;
        _catalogStore = catalogStore;
        _health = health;
        _logger = logger;
    }

    /// <summary>
    /// Obtient une valeur indiquant si un recalcul est en cours : il a lu la configuration
    /// à son départ, et un nouvel appel serait ignoré.
    /// </summary>
    public bool IsRefreshing => _gate.CurrentCount == 0;

    /// <summary>
    /// Survient au départ d'un recalcul, juste avant qu'il lise la configuration.
    /// </summary>
    /// <remarks>
    /// Un recalcul qui part lit les derniers réglages : celui qu'un enregistrement avait mis
    /// en attente devient inutile. Sans cet avis, « Recalculer maintenant » après un réglage
    /// modifié faisait deux passages complets, appels TMDB et balayage compris.
    /// </remarks>
    public event EventHandler? RunStarting;

    /// <summary>
    /// Recalcule les classements activés.
    /// </summary>
    /// <remarks>
    /// Les deux classements sont indépendants : l'échec de la source externe ne doit pas
    /// invalider le Top local, et inversement. En cas d'échec, l'instantané précédent est conservé,
    /// ce qui évite qu'une coupure réseau vide la liste côté client.
    /// </remarks>
    /// <param name="progress">Rapport d'avancement, ou <c>null</c>.</param>
    /// <param name="cancellationToken">Jeton d'annulation.</param>
    /// <returns>Une tâche représentant l'opération.</returns>
    public async Task RefreshAsync(IProgress<double>? progress, CancellationToken cancellationToken)
    {
        var plugin = Plugin.Instance;
        if (plugin is null)
        {
            _logger.LogWarning("Plugin non initialisé : rafraîchissement ignoré.");
            return;
        }

        // Un seul recalcul à la fois : la tâche planifiée et l'appel manuel partagent ce verrou.
        if (!await _gate.WaitAsync(TimeSpan.Zero, cancellationToken).ConfigureAwait(false))
        {
            _logger.LogInformation("Un rafraîchissement est déjà en cours, celui-ci est ignoré.");
            return;
        }

        // Le bilan couvre tout le passage : chaque échec rattrapé plus bas y est consigné,
        // sans quoi la tolérance aux pannes rendrait les erreurs invisibles.
        _health.BeginRun();
        RunStarting?.Invoke(this, EventArgs.Empty);

        // Hors du try : un recalcul annulé après la création d'une collection doit tout de même
        // en garder l'identifiant, sans quoi le passage suivant en recrée une du même nom.
        string? localCollectionId = null;
        string? globalCollectionId = null;

        try
        {
            var config = plugin.Configuration;

            progress?.Report(0);

            if (config.EnableLocalTop)
            {
                localCollectionId = await RefreshLocalAsync(config, cancellationToken).ConfigureAwait(false);
            }

            if (config.EnableAllTimeRow)
            {
                // Fenêtre à zéro : le même calcul, sur toute l'histoire des lectures.
                TryPublish(
                    () => _localBuilder.Build(config, TopListKind.LocalAllTime, 0, config.AllTimeRowSize, cancellationToken),
                    "top de toujours",
                    cancellationToken);
            }

            progress?.Report(40);

            if (config.EnableGlobalTop)
            {
                globalCollectionId = await RefreshGlobalAsync(config, cancellationToken).ConfigureAwait(false);
            }

            progress?.Report(65);

            RefreshLibraryRows(config, cancellationToken);

            progress?.Report(85);

            RefreshCatalogs(config, cancellationToken);

            PurgePosterCache();

            progress?.Report(100);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            _health.RecordCancellation();
            throw;
        }
        finally
        {
            // Seuls les identifiants sont écrits, sur les réglages du moment : un enregistrement
            // fait pendant le recalcul n'est plus remplacé par les réglages lus à son départ.
            // Une écriture qui lève ne doit pas garder le verrou : plus aucun recalcul ne partirait
            // avant le redémarrage du serveur.
            try
            {
                if (localCollectionId is not null || globalCollectionId is not null)
                {
                    plugin.SaveCollectionIds(localCollectionId, globalCollectionId);
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Les identifiants des collections n'ont pas pu être enregistrés.");
            }
            finally
            {
                _health.EndRun();
                _gate.Release();
            }
        }
    }

    /// <summary>
    /// Rapproche de nouveau le Top mondial de la bibliothèque, sans rappeler la source :
    /// un titre arrivé depuis le calcul y passe « présent », un titre supprimé « absent ».
    /// </summary>
    /// <remarks>
    /// Rien à faire sous « ne garder que les titres présents » : la liste ne contient alors
    /// aucun absent, et un titre n'y entre qu'au recalcul.
    ///
    /// Pas de verrou commun avec <see cref="RefreshAsync"/> : un recalcul planifié qui le
    /// trouverait pris serait abandonné. La correction ne remplace l'instantané que s'il est
    /// toujours celui dont elle part (<see cref="ITopListStore.TryReplace"/>) : un recalcul
    /// publié entre-temps a le dernier mot, et il a rapproché tout seul. La collection, elle,
    /// suit au recalcul suivant.
    /// </remarks>
    /// <returns><c>true</c> si une présence a changé.</returns>
    public bool RematchGlobal()
    {
        var plugin = Plugin.Instance;
        if (plugin is null)
        {
            return false;
        }

        var config = plugin.Configuration;
        if (!config.EnableGlobalTop || config.GlobalTopLibraryOnly)
        {
            return false;
        }

        try
        {
            // Un seul index pour les trois listes : mêlée, ou films et séries séparés.
            var rematch = _globalBuilder.CreateRematcher(config);
            var changed = false;

            foreach (var kind in GlobalTopKinds.All)
            {
                var current = _store.Get(kind);
                if (current.Entries.Count == 0)
                {
                    continue;
                }

                var updated = rematch(current);
                if (updated is null || !_store.TryReplace(current, updated))
                {
                    continue;
                }

                changed = true;
                _logger.LogInformation(
                    "Top mondial ({Kind}) : présence dans la bibliothèque mise à jour sans recalcul, {Count} titre(s) présent(s) sur {Total}.",
                    kind,
                    updated.Entries.Count(e => e.IsInLibrary),
                    updated.Entries.Count);
            }

            return changed;
        }
        catch (Exception ex)
        {
            // Les instantanés publiés restent valables : ils attendront le recalcul suivant.
            _logger.LogWarning(ex, "Échec du rapprochement du Top mondial avec la bibliothèque.");
            return false;
        }
    }

    /// <summary>
    /// Construit les rangées dérivées de la bibliothèque. Elles ne dépendent d'aucune source
    /// externe : leur échec est isolé de celui des classements.
    /// </summary>
    private void RefreshLibraryRows(PluginConfiguration config, CancellationToken cancellationToken)
    {
        if (config.EnableNeverPlayedRow)
        {
            TryPublish(() => _libraryRowBuilder.BuildNeverPlayed(config, cancellationToken), "jamais vu", cancellationToken);
        }

        if (config.EnableReturningRow)
        {
            TryPublish(() => _libraryRowBuilder.BuildReturningSeries(config, cancellationToken), "de retour", cancellationToken);
        }
    }

    private void TryPublish(Func<Models.TopListSnapshot> build, string label, CancellationToken cancellationToken)
    {
        try
        {
            _store.Publish(build());
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            _health.RecordFailure(label, ex);
            _logger.LogError(ex, "Échec du calcul de la rangée « {Label} » ; la précédente est conservée.", label);
        }
    }

    /// <summary>
    /// Agrège les studios et les genres. Ces catalogues ne dépendent d'aucune source externe
    /// et sont peu coûteux : leur échec est isolé de celui des classements.
    /// </summary>
    private void RefreshCatalogs(PluginConfiguration config, CancellationToken cancellationToken)
    {
        try
        {
            if (!config.EnableStudioRow && !config.EnableGenreRows)
            {
                return;
            }

            // Les deux catalogues se comptent sur les mêmes titres : un seul balayage les produit.
            var (studios, genres) = _catalogBuilder.Build(config, cancellationToken);

            if (config.EnableStudioRow)
            {
                _catalogStore.Publish(studios);
            }

            if (config.EnableGenreRows)
            {
                _catalogStore.Publish(genres);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            _health.RecordFailure("studios et genres", ex);
            _logger.LogError(ex, "Échec de l'agrégation des catalogues ; les précédents sont conservés.");
        }
    }

    private async Task<string?> RefreshLocalAsync(PluginConfiguration config, CancellationToken cancellationToken)
    {
        try
        {
            var snapshot = _localBuilder.Build(config, cancellationToken);
            _store.Publish(snapshot);

            if (config.SyncCollections)
            {
                var id = await _collectionSynchronizer.SyncAsync(
                    snapshot,
                    config.LocalCollectionName,
                    ParseGuid(config.LocalCollectionId),
                    cancellationToken).ConfigureAwait(false);

                return NewCollectionId(id, config.LocalCollectionId);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            _health.RecordFailure("Top du serveur", ex);
            _logger.LogError(ex, "Échec du calcul du Top local ; l'instantané précédent est conservé.");
        }

        return null;
    }

    private async Task<string?> RefreshGlobalAsync(PluginConfiguration config, CancellationToken cancellationToken)
    {
        try
        {
            TopListSnapshot collection;

            if (config.IsGlobalTopSplit())
            {
                // Chaque moitié a ses propres places : un Top 10 des films et un Top 10 des
                // séries, et non les deux parts d'un classement mêlé.
                var index = _globalBuilder.CreateSharedIndex(config);
                var movies = await _globalBuilder.BuildAsync(
                    config, TopListKind.GlobalMovies, TopListMediaKind.Movies, cancellationToken, index).ConfigureAwait(false);
                _store.Publish(movies);

                var series = await _globalBuilder.BuildAsync(
                    config, TopListKind.GlobalSeries, TopListMediaKind.Series, cancellationToken, index).ConfigureAwait(false);
                _store.Publish(series);

                // La liste mêlée ne sert plus : vidée, elle ne peut plus autoriser de demande.
                _store.Publish(TopListSnapshot.Empty(TopListKind.Global));

                // La collection réunit les deux moitiés, films d'abord.
                collection = new TopListSnapshot(
                    TopListKind.Global,
                    movies.Source,
                    movies.Entries.Concat(series.Entries).ToArray());
            }
            else
            {
                collection = await _globalBuilder.BuildAsync(config, cancellationToken).ConfigureAwait(false);
                _store.Publish(collection);
                _store.Publish(TopListSnapshot.Empty(TopListKind.GlobalMovies));
                _store.Publish(TopListSnapshot.Empty(TopListKind.GlobalSeries));
            }

            if (config.SyncCollections)
            {
                var id = await _collectionSynchronizer.SyncAsync(
                    collection,
                    config.GlobalCollectionName,
                    ParseGuid(config.GlobalCollectionId),
                    cancellationToken).ConfigureAwait(false);

                return NewCollectionId(id, config.GlobalCollectionId);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            _health.RecordFailure("Top mondial", ex);
            _logger.LogError(ex, "Échec de la récupération du Top global ; l'instantané précédent est conservé.");
        }

        return null;
    }

    /// <summary>
    /// Purge les affiches en cache que plus personne ne demande.
    /// </summary>
    /// <remarks>
    /// Sans cela, le dossier <c>posters/</c> grossit sans limite : chaque affiche TMDB
    /// téléchargée y reste pour toujours, alors que le Top mondial en change à chaque
    /// tendance. <see cref="Api.PosterController"/> touche la date d'accès à chaque service
    /// — les systèmes montés en <c>noatime</c> ne la maintiennent pas d'eux-mêmes — et une
    /// affiche supprimée à tort se retélécharge simplement à la prochaine requête.
    /// </remarks>
    private void PurgePosterCache()
    {
        try
        {
            var folder = Plugin.Instance?.DataFolderPath;
            if (string.IsNullOrEmpty(folder))
            {
                return;
            }

            var posters = System.IO.Path.Combine(folder, "posters");
            if (!System.IO.Directory.Exists(posters))
            {
                return;
            }

            var removed = PosterCacheFile.PurgeOlderThan(posters, DateTime.UtcNow.AddDays(-30));

            if (removed > 0)
            {
                _logger.LogInformation("Cache d'affiches purgé : {Count} fichier(s) supprimé(s).", removed);
            }
        }
        catch (Exception ex)
        {
            // Un cache qui ne se purge pas n'est pas une panne du recalcul.
            _logger.LogDebug(ex, "Échec de la purge du cache d'affiches.");
        }
    }

    /// <summary>
    /// Donne l'identifiant à enregistrer, ou <c>null</c> s'il n'a pas changé.
    /// </summary>
    private static string? NewCollectionId(Guid id, string? current)
    {
        if (id == Guid.Empty)
        {
            return null;
        }

        var value = id.ToString("N", CultureInfo.InvariantCulture);
        return string.Equals(current, value, StringComparison.OrdinalIgnoreCase) ? null : value;
    }

    private static Guid ParseGuid(string? value)
        => Guid.TryParse(value, CultureInfo.InvariantCulture, out var guid) ? guid : Guid.Empty;
}
