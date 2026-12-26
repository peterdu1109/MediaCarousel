using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading;
using Jellyfin.Data;
using Jellyfin.Data.Enums;
using Jellyfin.Database.Implementations.Entities;
using Jellyfin.Database.Implementations.Enums;
using JellyfinCarouselPlugin.Configuration;
using JellyfinCarouselPlugin.Models;
using MediaBrowser.Controller.Dto;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Entities.TV;
using MediaBrowser.Controller.Library;
using MediaBrowser.Model.Entities;
using MediaBrowser.Model.Querying;
using Microsoft.Extensions.Logging;

namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Calcule le classement des titres les plus lus sur le serveur, tous utilisateurs confondus.
/// </summary>
/// <remarks>
/// Jellyfin ne stocke aucun compteur de lecture global : <c>UserItemData.PlayCount</c> est propre à
/// chaque couple (utilisateur, élément), et le tri SQL <see cref="ItemSortBy.PlayCount"/> est traduit par le
/// serveur en un filtre sur <c>UserData.UserId == query.User.Id</c>. Un classement « serveur » ne peut donc
/// pas être obtenu par une requête unique : il faut interroger la base une fois par utilisateur, en laissant
/// le tri et la limite au moteur SQL, puis agréger les N meilleurs candidats en mémoire.
/// Le coût est de <c>nbUtilisateurs</c> requêtes bornées, et non d'un balayage de toute la bibliothèque.
/// </remarks>
public sealed class LocalTopListBuilder
{
    private readonly ILibraryManager _libraryManager;
    private readonly IUserManager _userManager;
    private readonly IUserDataManager _userDataManager;
    private readonly PlaybackReportingReader _playback;
    private readonly ActivityStats _activity;
    private readonly RefreshHealth _health;
    private readonly ILogger<LocalTopListBuilder> _logger;

    /// <summary>
    /// Initialise une nouvelle instance de la classe <see cref="LocalTopListBuilder"/>.
    /// </summary>
    /// <param name="libraryManager">Gestionnaire de bibliothèque.</param>
    /// <param name="userManager">Gestionnaire d'utilisateurs.</param>
    /// <param name="userDataManager">Gestionnaire des données utilisateur.</param>
    /// <param name="playback">Historique de Playback Reporting, s'il est installé.</param>
    /// <param name="activity">Activité relevée pour la page de réglages.</param>
    /// <param name="health">Bilan du recalcul, où l'échec d'un compte est consigné.</param>
    /// <param name="logger">Journal.</param>
    public LocalTopListBuilder(
        ILibraryManager libraryManager,
        IUserManager userManager,
        IUserDataManager userDataManager,
        PlaybackReportingReader playback,
        ActivityStats activity,
        RefreshHealth health,
        ILogger<LocalTopListBuilder> logger)
    {
        _health = health;
        _libraryManager = libraryManager;
        _userManager = userManager;
        _userDataManager = userDataManager;
        _playback = playback;
        _activity = activity;
        _logger = logger;
    }

    /// <summary>
    /// Construit le classement local sur la fenêtre configurée.
    /// </summary>
    /// <param name="config">Configuration courante du plugin.</param>
    /// <param name="cancellationToken">Jeton d'annulation.</param>
    /// <returns>Un instantané classé par rang croissant.</returns>
    public TopListSnapshot Build(PluginConfiguration config, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(config);
        return Build(config, TopListKind.Local, config.LocalTopWindowDays, config.LocalTopSize, cancellationToken);
    }

    /// <summary>
    /// Construit un classement de lecture sur une fenêtre donnée.
    /// </summary>
    /// <remarks>
    /// La fenêtre est un paramètre plutôt qu'une lecture directe de la configuration : c'est
    /// ce qui permet de produire le classement du moment et celui de toujours à partir du
    /// même calcul, en changeant la seule chose qui les distingue.
    /// </remarks>
    /// <param name="config">Configuration courante du plugin.</param>
    /// <param name="kind">Nature de l'instantané produit.</param>
    /// <param name="windowDays">Fenêtre d'observation en jours ; zéro pour aucune.</param>
    /// <param name="size">Nombre d'entrées conservées.</param>
    /// <param name="cancellationToken">Jeton d'annulation.</param>
    /// <returns>Un instantané classé par rang croissant.</returns>
    public TopListSnapshot Build(
        PluginConfiguration config,
        TopListKind kind,
        int windowDays,
        int size,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(config);

        var excludedUsers = LibraryFilter.ParseGuids(config.ExcludedUserIds);
        var excludedLibraries = LibraryFilter.ParseGuids(config.ExcludedLibraryIds);
        var cutoffUtc = windowDays > 0
            ? DateTime.UtcNow.AddDays(-windowDays)
            : (DateTime?)null;
        // `UserItemData.PlayCount` est le cumul DEPUIS TOUJOURS : Jellyfin ne compte rien
        // par période. Sous une fenêtre, on ne sait donc qu'une chose de vrai — ce compte a
        // lancé ce titre au moins une fois pendant la fenêtre. Retenir son cumul reviendrait
        // à faire remonter un film vu cinquante fois il y a trois ans et une fois cette
        // semaine comme s'il avait été vu cinquante fois cette semaine. Le plafond vaut donc
        // 1 dès qu'une fenêtre est active : chaque compte pèse une voix, ce qui est
        // exactement ce que la donnée permet d'affirmer.
        var playCap = cutoffUtc.HasValue
            ? 1
            : (config.MaxPlaysCountedPerUser > 0 ? config.MaxPlaysCountedPerUser : int.MaxValue);
        var candidates = Math.Clamp(config.CandidatesPerUser, 10, 1000);
        var itemTypes = ResolveItemTypes(config.LocalTopMediaKind);

        if (itemTypes.Length == 0)
        {
            return TopListSnapshot.Empty(kind);
        }

        var seriesCache = new Dictionary<Guid, BaseItem?>();

        // Les vraies lectures d'abord, quand Playback Reporting les tient : voir PlaybackTop.
        // Le palmarès « de tous les temps » garde les compteurs de Jellyfin, dont l'histoire
        // remonte plus loin que celle que Playback Reporting conserve.
        if (kind == TopListKind.Local && windowDays <= 0)
        {
            // Depuis toujours : pas de fenêtre, donc pas d'activité « de la semaine » à montrer.
            _activity.Clear();
        }

        if (kind == TopListKind.Local && windowDays > 0)
        {
            var fromPlayback = BuildFromPlayback(
                config, kind, windowDays, size, excludedUsers, excludedLibraries, itemTypes, seriesCache, cancellationToken);
            if (fromPlayback is not null)
            {
                return fromPlayback;
            }
        }

        // Agrégats par titre. Pour un épisode, le score est reporté sur sa série.
        var accumulator = new TopListAccumulator(playCap);
        var usersCounted = 0;
        var reads = 0;
        var failedReads = 0;
        var libraries = LibraryFilter.AllowedLibraryIds(_libraryManager, excludedLibraries);

        foreach (var user in _userManager.GetUsers())
        {
            cancellationToken.ThrowIfCancellationRequested();

            if (excludedUsers.Contains(user.Id) || user.HasPermission(PermissionKind.IsDisabled))
            {
                continue;
            }

            usersCounted++;

            // Une requête PAR TYPE, chacune avec ses propres créneaux. Une requête unique
            // mêlant films et épisodes laissait un seul binge-watcher consommer ses cent
            // créneaux avec quatre saisons d'une même série : ses films n'atteignaient alors
            // jamais le classement, et les séries écrasaient structurellement les films.
            foreach (var itemType in itemTypes)
            {
                reads++;
                if (!AccumulateForUser(
                    user,
                    new[] { itemType },
                    candidates,
                    cutoffUtc,
                    libraries,
                    excludedLibraries,
                    config.ExcludeChannelContent,
                    accumulator,
                    seriesCache))
                {
                    failedReads++;
                }
            }
        }

        // Aucune lecture n'a abouti : lever garde le classement précédent, et sa collection, au
        // lieu d'en publier un vide.
        if (reads > 0 && failedReads == reads)
        {
            throw new InvalidOperationException("Lecture des statistiques en échec pour tous les comptes.");
        }

        var entries = accumulator.Rank(size)
            .Select(r => new TopListEntry
            {
                Rank = r.Rank,
                ItemId = r.ItemId,
                Name = r.Name,
                ProductionYear = r.ProductionYear,
                TmdbId = r.TmdbId,
                ImdbId = r.ImdbId
            })
            .ToArray();

        _logger.LogInformation(
            "Top local recalculé : {Count} entrées à partir de {Users} utilisateur(s) et {Candidates} titre(s) distincts (plafond {Cap} par compte).",
            entries.Length,
            usersCounted,
            accumulator.DistinctItems,
            playCap == int.MaxValue ? "aucun" : playCap.ToString(CultureInfo.InvariantCulture));

        return new TopListSnapshot(kind, "Jellyfin", entries);
    }

    /// <summary>
    /// Extrait les meilleurs candidats d'un utilisateur et les verse dans les agrégats.
    /// </summary>
    /// <returns><c>false</c> si la lecture a échoué.</returns>
    private bool AccumulateForUser(
        User user,
        BaseItemKind[] itemTypes,
        int candidates,
        DateTime? cutoffUtc,
        Guid[] libraries,
        IReadOnlyCollection<Guid> excludedLibraries,
        bool excludeChannelContent,
        TopListAccumulator accumulator,
        Dictionary<Guid, BaseItem?> seriesCache)
    {
        if (libraries.Length == 0)
        {
            return true;
        }

        // Le tri et la limite sont délégués à SQL ; seuls les meilleurs candidats remontent en mémoire.
        // La restriction aux bibliothèques aussi : filtrées après la limite, les lectures IPTV
        // d'un compte occupaient ses créneaux et ses titres locaux ne votaient plus.
        var query = new InternalItemsQuery(user)
        {
            IncludeItemTypes = itemTypes,
            AncestorIds = libraries,
            IsPlayed = true,
            IsFolder = false,
            Recursive = true,
            Limit = candidates,
            EnableTotalRecordCount = false,
            // InternalItemsQuery n'offre aucun filtre sur la date de lecture — MinDateLastSavedForUser
            // porte, malgré son nom, sur DateLastSaved de l'élément. La fenêtre ne peut donc être
            // appliquée qu'après coup, en mémoire. Trier par nombre de lectures laisserait alors la
            // limite se remplir des favoris de toujours, et les lectures récentes seraient écartées
            // avant même d'être datées : le tri suit la fenêtre.
            OrderBy = cutoffUtc.HasValue
                ? new[] { (ItemSortBy.DatePlayed, SortOrder.Descending) }
                : new[] { (ItemSortBy.PlayCount, SortOrder.Descending) },
            DtoOptions = new DtoOptions(false)
            {
                Fields = new[] { ItemFields.ProviderIds },
                EnableImages = false,
                EnableUserData = true
            }
        };

        IReadOnlyList<BaseItem> items;
        try
        {
            items = _libraryManager.GetItemList(query);
        }
        catch (Exception ex)
        {
            // Un utilisateur en erreur ne doit pas invalider tout le classement.
            _health.RecordFailure("Top du serveur", ex);
            _logger.LogError(ex, "Échec de la lecture des statistiques de l'utilisateur {UserId}.", user.Id);
            return false;
        }

        foreach (var item in items)
        {
            var userData = _userDataManager.GetUserData(user, item);
            if (userData is null || userData.PlayCount <= 0)
            {
                continue;
            }

            if (cutoffUtc.HasValue
                && (!userData.LastPlayedDate.HasValue
                    || PlaybackDate.AsUtc(userData.LastPlayedDate.Value) < cutoffUtc.Value))
            {
                continue;
            }

            // Un épisode compte pour sa série : c'est la série qui est classée, pas l'épisode isolé.
            var target = item is Episode episode && episode.SeriesId != Guid.Empty
                ? ResolveSeries(episode.SeriesId, seriesCache) ?? item
                : item;

            // Le filtre porte sur la SÉRIE une fois l'épisode reporté sur elle : c'est elle
            // qui sera classée, et c'est donc sa provenance qui compte.
            if (LibraryFilter.IsExcluded(_libraryManager, target, excludedLibraries, excludeChannelContent))
            {
                continue;
            }

            accumulator.Add(new TopListCandidate(
                target.Id,
                target.Name ?? string.Empty,
                target.ProductionYear,
                target.GetProviderId(MetadataProvider.Tmdb),
                target.GetProviderId(MetadataProvider.Imdb),
                user.Id,
                userData.PlayCount,
                userData.LastPlayedDate.HasValue
                    ? PlaybackDate.AsUtc(userData.LastPlayedDate.Value)
                    : (DateTime?)null));
        }

        return true;
    }

    /// <summary>
    /// Classe d'après les vraies lectures tenues par Playback Reporting : voir <see cref="PlaybackTop"/>.
    /// </summary>
    /// <returns>
    /// L'instantané, ou <c>null</c> quand Playback Reporting n'est pas installé, que sa base est
    /// illisible ou qu'aucune lecture n'y est retenue sur la fenêtre : le calcul sur les titres
    /// vus reprend alors la main.
    /// </returns>
    private TopListSnapshot? BuildFromPlayback(
        PluginConfiguration config,
        TopListKind kind,
        int windowDays,
        int size,
        IReadOnlyCollection<Guid> excludedUsers,
        IReadOnlyCollection<Guid> excludedLibraries,
        BaseItemKind[] itemTypes,
        Dictionary<Guid, BaseItem?> seriesCache,
        CancellationToken cancellationToken)
    {
        // Playback Reporting écrit l'heure locale du serveur.
        var rows = _playback.ReadSince(DateTime.Now.AddDays(-windowDays));
        if (rows is null)
        {
            if (kind == TopListKind.Local)
            {
                _activity.Clear();
            }

            return null;
        }

        var users = _userManager.GetUsers()
            .Where(u => !excludedUsers.Contains(u.Id) && !u.HasPermission(PermissionKind.IsDisabled))
            .Select(u => u.Id)
            .ToHashSet();
        var types = itemTypes.Select(t => t.ToString()).ToHashSet(StringComparer.Ordinal);
        var items = new Dictionary<Guid, BaseItem?>();
        var namesCache = new Dictionary<string, BaseItem?>(StringComparer.Ordinal);
        var titles = new Dictionary<Guid, BaseItem>();
        var views = new List<PlaybackView>();

        foreach (var row in rows)
        {
            cancellationToken.ThrowIfCancellationRequested();

            if (!types.Contains(row.ItemType)
                || !Guid.TryParse(row.UserId, out var userId)
                || !users.Contains(userId)
                || !Guid.TryParse(row.ItemId, out var itemId))
            {
                continue;
            }

            if (!items.TryGetValue(itemId, out var item))
            {
                item = _libraryManager.GetItemById(itemId);
                items[itemId] = item;
            }

            // Un élément disparu depuis la lecture — un fichier remplacé par une meilleure
            // qualité, typiquement — est retrouvé par son nom ; sinon, la lecture est écartée.
            var target = item is null
                ? ResolveByName(row, namesCache, candidate => !LibraryFilter.IsExcluded(_libraryManager, candidate, excludedLibraries, config.ExcludeChannelContent))
                : item is Episode episode && episode.SeriesId != Guid.Empty
                    ? ResolveSeries(episode.SeriesId, seriesCache) ?? item
                    : item;

            if (target is null)
            {
                continue;
            }

            if (LibraryFilter.IsExcluded(_libraryManager, target, excludedLibraries, config.ExcludeChannelContent))
            {
                continue;
            }

            titles[target.Id] = target;
            views.Add(new PlaybackView(target.Id, userId, row.Seconds, row.PlayedAt));
        }

        // La page de réglages montre l'activité de la fenêtre du Top, selon la même règle.
        if (kind == TopListKind.Local)
        {
            _activity.Record(PlaybackTop.Summarize(views), windowDays);
        }

        var ranked = PlaybackTop.Rank(views, size);
        if (ranked.Count == 0)
        {
            return null;
        }

        var entries = ranked
            .Select((title, index) =>
            {
                var item = titles[title.TitleId];
                return new TopListEntry
                {
                    Rank = index + 1,
                    ItemId = item.Id,
                    Name = item.Name ?? string.Empty,
                    ProductionYear = item.ProductionYear,
                    TmdbId = item.GetProviderId(MetadataProvider.Tmdb),
                    ImdbId = item.GetProviderId(MetadataProvider.Imdb)
                };
            })
            .ToArray();

        _logger.LogInformation(
            "Top local recalculé d'après Playback Reporting : {Count} entrées, {Plays} lecture(s) de films et d'épisodes sur {Days} jour(s), au moins {Minutes} min par spectateur.",
            entries.Length,
            views.Count,
            windowDays,
            PlaybackTop.MinSecondsPerViewer / 60);

        return new TopListSnapshot(kind, "PlaybackReporting", entries);
    }

    /// <summary>
    /// Retrouve le titre d'une lecture dont l'élément n'existe plus, d'après le nom que
    /// Playback Reporting a enregistré : voir <see cref="PlaybackNames"/>.
    /// </summary>
    /// <remarks>
    /// Constaté en prod le 2026-09-28 : One Piece s23e25, regardé par deux personnes, a été
    /// remplacé quelques heures plus tard par un autre fichier, sous un autre identifiant. Un
    /// épisode est retrouvé par série, saison et numéro — pas par son titre, que le nouveau
    /// fichier peut donner dans une autre langue. Deux séries du même nom (l'anime de 1999 et la
    /// série de 2023) : celle qui a cet épisode. Un film l'est par son nom, s'il est le seul.
    /// </remarks>
    /// <returns>La série ou le film, ou <c>null</c> si le nom ne désigne rien sans ambiguïté.</returns>
    // `kept` écarte les homonymes avant de les compter : une copie IPTV ou d'une bibliothèque
    // exclue rendait sinon le nom ambigu, et la lecture du titre local était perdue.
    private BaseItem? ResolveByName(PlaybackRow row, Dictionary<string, BaseItem?> cache, Func<BaseItem, bool> kept)
    {
        var key = row.ItemType + "|" + row.ItemName;
        if (cache.TryGetValue(key, out var cached))
        {
            return cached;
        }

        BaseItem? found = null;

        if (string.Equals(row.ItemType, nameof(BaseItemKind.Episode), StringComparison.Ordinal))
        {
            if (PlaybackNames.ParseEpisode(row.ItemName) is { } episode)
            {
                var candidates = _libraryManager.GetItemList(new InternalItemsQuery
                {
                    IncludeItemTypes = new[] { BaseItemKind.Series },
                    Name = episode.Series,
                    Recursive = true
                });

                var withEpisode = candidates
                    .Where(kept)
                    .Where(series => _libraryManager.GetItemList(new InternalItemsQuery
                    {
                        IncludeItemTypes = new[] { BaseItemKind.Episode },
                        AncestorIds = new[] { series.Id },
                        ParentIndexNumber = episode.Season,
                        IndexNumber = episode.Episode,
                        Recursive = true,
                        Limit = 1
                    }).Count > 0)
                    .ToArray();

                found = withEpisode.Length == 1 ? withEpisode[0] : null;
            }
        }
        else if (string.Equals(row.ItemType, nameof(BaseItemKind.Movie), StringComparison.Ordinal)
                 && !string.IsNullOrWhiteSpace(row.ItemName))
        {
            var movies = _libraryManager.GetItemList(new InternalItemsQuery
            {
                IncludeItemTypes = new[] { BaseItemKind.Movie },
                Name = row.ItemName.Trim(),
                Recursive = true
            });

            var local = movies.Where(kept).ToArray();
            found = local.Length == 1 ? local[0] : null;
        }

        cache[key] = found;
        return found;
    }

    /// <summary>
    /// Résout une série en mémorisant le résultat : plusieurs épisodes d'une même série
    /// partagent une seule lecture de la base.
    /// </summary>
    private BaseItem? ResolveSeries(Guid seriesId, Dictionary<Guid, BaseItem?> cache)
    {
        if (!cache.TryGetValue(seriesId, out var series))
        {
            series = _libraryManager.GetItemById(seriesId);
            cache[seriesId] = series;
        }

        return series;
    }

    private static BaseItemKind[] ResolveItemTypes(TopListMediaKind kind) => kind switch
    {
        // Les séries sont classées via leurs épisodes : c'est là que vivent les compteurs de lecture.
        TopListMediaKind.Movies => new[] { BaseItemKind.Movie },
        TopListMediaKind.Series => new[] { BaseItemKind.Episode },
        TopListMediaKind.Both => new[] { BaseItemKind.Movie, BaseItemKind.Episode },
        _ => Array.Empty<BaseItemKind>()
    };

}
