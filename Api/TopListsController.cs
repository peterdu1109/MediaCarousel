using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Jellyfin.Data;
using JellyfinCarouselPlugin.Configuration;
using JellyfinCarouselPlugin.Models;
using JellyfinCarouselPlugin.Services;
using MediaBrowser.Controller.Dto;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Library;
using MediaBrowser.Model.Dto;
using MediaBrowser.Model.Entities;
using MediaBrowser.Model.Querying;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;

namespace JellyfinCarouselPlugin.Api;

/// <summary>
/// Expose les classements calculés par le plugin.
/// Aucun calcul n'a lieu ici : les points d'accès lisent l'instantané publié par la tâche planifiée.
/// </summary>
[ApiController]
[Authorize]
[Route("MediaCarousel")]
[Produces("application/json")]
public class TopListsController : ControllerBase
{
    /// <summary>Nom du claim portant l'identifiant de l'utilisateur authentifié.</summary>
    private const string UserIdClaim = "Jellyfin-UserId";

    private readonly ITopListStore _store;
    private readonly ILibraryManager _libraryManager;
    private readonly IUserManager _userManager;
    private readonly IDtoService _dtoService;
    private readonly TopListRefreshService _refreshService;
    private readonly UserPreferenceStore _preferences;
    private readonly ILogger<TopListsController> _logger;

    /// <summary>
    /// Initialise une nouvelle instance de la classe <see cref="TopListsController"/>.
    /// </summary>
    /// <param name="store">Stockage des instantanés.</param>
    /// <param name="libraryManager">Gestionnaire de bibliothèque.</param>
    /// <param name="userManager">Gestionnaire d'utilisateurs.</param>
    /// <param name="dtoService">Service de conversion en DTO.</param>
    /// <param name="refreshService">Service de rafraîchissement.</param>
    /// <param name="preferences">Préférences propres à chaque compte.</param>
    /// <param name="logger">Journal.</param>
    public TopListsController(
        ITopListStore store,
        ILibraryManager libraryManager,
        IUserManager userManager,
        IDtoService dtoService,
        TopListRefreshService refreshService,
        UserPreferenceStore preferences,
        ILogger<TopListsController> logger)
    {
        _store = store;
        _libraryManager = libraryManager;
        _userManager = userManager;
        _dtoService = dtoService;
        _refreshService = refreshService;
        _preferences = preferences;
        _logger = logger;
    }

    /// <summary>
    /// Renvoie le classement des titres les plus lus sur le serveur.
    /// </summary>
    /// <param name="limit">Nombre maximal d'entrées renvoyées.</param>
    /// <param name="userId">Utilisateur pour lequel filtrer la visibilité. Par défaut, l'appelant.</param>
    /// <response code="200">Le classement local.</response>
    /// <returns>Le classement local.</returns>
    [HttpGet("Top/Local")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public ActionResult<TopListResponseDto> GetLocalTop([FromQuery] int? limit, [FromQuery] Guid? userId)
        => Ok(BuildResponse(TopListKind.Local, limit, userId));

    /// <summary>
    /// Renvoie le classement des titres les plus populaires selon la source externe configurée.
    /// </summary>
    /// <param name="limit">Nombre maximal d'entrées renvoyées.</param>
    /// <param name="userId">Utilisateur pour lequel filtrer la visibilité. Par défaut, l'appelant.</param>
    /// <response code="200">Le classement mondial.</response>
    /// <returns>Le classement mondial.</returns>
    [HttpGet("Top/Global")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public ActionResult<TopListResponseDto> GetGlobalTop([FromQuery] int? limit, [FromQuery] Guid? userId)
        => Ok(BuildResponse(TopListKind.Global, limit, userId));

    /// <summary>
    /// Renvoie les films du classement mondial, quand films et séries ont chacun leur rangée.
    /// </summary>
    /// <param name="limit">Nombre maximal d'entrées renvoyées.</param>
    /// <param name="userId">Utilisateur pour lequel filtrer la visibilité. Par défaut, l'appelant.</param>
    /// <response code="200">Les films du classement mondial.</response>
    /// <returns>Les films du classement mondial.</returns>
    [HttpGet("Top/GlobalMovies")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public ActionResult<TopListResponseDto> GetGlobalMoviesTop([FromQuery] int? limit, [FromQuery] Guid? userId)
        => Ok(BuildResponse(TopListKind.GlobalMovies, limit, userId));

    /// <summary>
    /// Renvoie les séries du classement mondial, quand films et séries ont chacun leur rangée.
    /// </summary>
    /// <param name="limit">Nombre maximal d'entrées renvoyées.</param>
    /// <param name="userId">Utilisateur pour lequel filtrer la visibilité. Par défaut, l'appelant.</param>
    /// <response code="200">Les séries du classement mondial.</response>
    /// <returns>Les séries du classement mondial.</returns>
    [HttpGet("Top/GlobalSeries")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public ActionResult<TopListResponseDto> GetGlobalSeriesTop([FromQuery] int? limit, [FromQuery] Guid? userId)
        => Ok(BuildResponse(TopListKind.GlobalSeries, limit, userId));

    /// <summary>
    /// Renvoie le classement des titres les plus lus depuis toujours.
    /// </summary>
    /// <param name="limit">Nombre maximal d'entrées renvoyées.</param>
    /// <param name="userId">Utilisateur pour lequel filtrer la visibilité. Par défaut, l'appelant.</param>
    /// <response code="200">Le classement de toujours.</response>
    /// <returns>Le classement de toujours.</returns>
    [HttpGet("Top/AllTime")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public ActionResult<TopListResponseDto> GetAllTimeTop([FromQuery] int? limit, [FromQuery] Guid? userId)
        => Ok(BuildResponse(TopListKind.LocalAllTime, limit, userId));

    /// <summary>
    /// Renvoie les films bien notés que personne n'a encore lancés sur le serveur.
    /// </summary>
    /// <param name="limit">Nombre maximal d'entrées renvoyées.</param>
    /// <param name="userId">Utilisateur pour lequel filtrer la visibilité. Par défaut, l'appelant.</param>
    /// <response code="200">La rangée « jamais vu ».</response>
    /// <returns>La rangée « jamais vu ».</returns>
    [HttpGet("Rows/NeverPlayed")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public ActionResult<TopListResponseDto> GetNeverPlayed([FromQuery] int? limit, [FromQuery] Guid? userId)
        => Ok(BuildResponse(TopListKind.NeverPlayed, limit, userId));

    /// <summary>
    /// Renvoie les séries dont des épisodes viennent d'être ajoutés.
    /// </summary>
    /// <param name="limit">Nombre maximal d'entrées renvoyées.</param>
    /// <param name="userId">Utilisateur pour lequel filtrer la visibilité. Par défaut, l'appelant.</param>
    /// <response code="200">La rangée « de retour ».</response>
    /// <returns>La rangée « de retour ».</returns>
    [HttpGet("Rows/Returning")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public ActionResult<TopListResponseDto> GetReturningSeries([FromQuery] int? limit, [FromQuery] Guid? userId)
        => Ok(BuildResponse(TopListKind.ReturningSeries, limit, userId));

    /// <summary>
    /// Renvoie les réglages d'affichage nécessaires au script de la page d'accueil.
    /// </summary>
    /// <remarks>
    /// Point d'accès distinct de la configuration du plugin, qui exige des droits
    /// d'administrateur : un utilisateur standard doit pouvoir afficher les rangées
    /// sans jamais voir la clé d'API de la source externe.
    /// </remarks>
    /// <response code="200">Les réglages d'affichage.</response>
    /// <returns>Les réglages d'affichage.</returns>
    [HttpGet("ClientOptions")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public ActionResult<ClientOptionsDto> GetClientOptions()
    {
        var config = Plugin.Instance?.Configuration;

        if (config is null)
        {
            return Ok(new ClientOptionsDto());
        }

        // Un titre resté à sa valeur d'origine (française) part vide : le script le traduit.
        var defaults = new Configuration.PluginConfiguration();

        var options = new ClientOptionsDto
        {
            EnableHomeRows = config.EnableHomeRows,
            ShowLocalRow = config.EnableLocalTop,
            ShowGlobalRow = config.EnableGlobalTop,
            LocalRowTitle = RowTitles.ForClient(config.LocalRowTitle, defaults.LocalRowTitle),
            GlobalRowTitle = RowTitles.ForClient(config.GlobalRowTitle, defaults.GlobalRowTitle),
            GlobalSplit = config.IsGlobalTopSplit(),
            GlobalMoviesRowTitle = RowTitles.ForClient(config.GlobalMoviesRowTitle, defaults.GlobalMoviesRowTitle),
            GlobalSeriesRowTitle = RowTitles.ForClient(config.GlobalSeriesRowTitle, defaults.GlobalSeriesRowTitle),
            HighlightColor = config.HighlightColor,
            LocalRowSize = config.LocalTopSize,
            GlobalRowSize = config.GlobalTopSize,
            ShowStudioRow = config.EnableStudioRow,
            StudioRowTitle = RowTitles.ForClient(config.StudioRowTitle, defaults.StudioRowTitle),
            StudioRowSize = config.StudioRowSize,
            ShowGenreRows = config.EnableGenreRows,
            GenreRowCount = config.GenreRowCount,
            GenreRowItemCount = config.GenreRowItemCount,
            ShowNeverPlayedRow = config.EnableNeverPlayedRow,
            NeverPlayedRowTitle = RowTitles.ForClient(config.NeverPlayedRowTitle, defaults.NeverPlayedRowTitle),
            NeverPlayedRowSize = config.NeverPlayedRowSize,
            ShowReturningRow = config.EnableReturningRow,
            ReturningRowTitle = RowTitles.ForClient(config.ReturningRowTitle, defaults.ReturningRowTitle),
            ReturningRowSize = config.ReturningRowSize,
            ShowAllTimeRow = config.EnableAllTimeRow,
            AllTimeRowTitle = RowTitles.ForClient(config.AllTimeRowTitle, defaults.AllTimeRowTitle),
            AllTimeRowSize = config.AllTimeRowSize,
            RankNumberScale = config.RankNumberScale,
            RankRowScale = config.RankRowScale,
            ShowBecauseRow = config.EnableBecauseRow,
            BecauseRowTitle = RowTitles.ForClient(config.BecauseRowTitle, defaults.BecauseRowTitle),
            BecauseRowSize = config.BecauseRowSize,
            RowOrder = config.RowOrder,
            ManageNativeSections = config.ManageNativeSections,
            HideNativeSections = config.HideNativeHomeSections,
            AllowUserPreferences = config.AllowUserPreferences,
            SeerrRequests = SeerrController.IsConfigured(config),
            SeerrAdvanced = SeerrController.IsAdvanced(config)
        };

        var claim = User.Claims
            .FirstOrDefault(c => string.Equals(c.Type, UserIdClaim, StringComparison.OrdinalIgnoreCase))?.Value;
        var hasOwn = Guid.TryParse(claim, out var own);

        options.LibraryIds = ScopedLibraryIds(config, ResolveUser(null));

        // Les réglages de l'administrateur ne sont qu'un défaut dès que la personnalisation
        // est ouverte : ce que ce compte a choisi passe par-dessus, le reste suit le serveur.
        // La fusion a lieu ici pour que le rendu n'ait rien à savoir de tout cela.
        if (!config.AllowUserPreferences)
        {
            return Ok(options);
        }

        return hasOwn
            ? Ok(UserPreferenceRules.Apply(options, _preferences.Get(own)))
            : Ok(options);
    }

    /// <summary>
    /// Déclenche un recalcul immédiat des classements.
    /// </summary>
    /// <remarks>
    /// Le recalcul est lancé en arrière-plan : il peut durer plusieurs minutes sur une grande
    /// bibliothèque et ne doit pas maintenir la requête HTTP ouverte.
    /// </remarks>
    /// <response code="204">Le recalcul a été lancé.</response>
    /// <response code="409">Un recalcul est déjà en cours : cet appel n'en lance pas un second.</response>
    /// <returns>Un statut sans contenu, ou un conflit.</returns>
    [HttpPost("Top/Refresh")]
    [Authorize(Policy = "RequiresElevation")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public ActionResult RefreshTopLists()
    {
        // RefreshAsync ignore l'appel quand un recalcul tourne : sans ce refus, la page
        // annonçait « lancé » pour un passage qui n'avait pas eu lieu.
        if (_refreshService.IsRefreshing)
        {
            return Conflict();
        }

        _ = Task.Run(async () =>
        {
            try
            {
                await _refreshService.RefreshAsync(null, CancellationToken.None).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Échec du rafraîchissement manuel des classements.");
            }
        });

        return NoContent();
    }

    private TopListResponseDto BuildResponse(TopListKind kind, int? limit, Guid? userId)
    {
        // Entre un changement de forme du Top mondial et le recalcul qui la produit, la liste
        // demandée est tirée de celle qui existe : la rangée ne disparaît plus.
        var snapshot = GlobalTopFallback.For(kind, _store.Get);
        var user = ResolveUser(userId);

        // Un jeton dont le compte est introuvable ne vaut pas une clé d'API : sans utilisateur,
        // rien ne serait filtré. Rien n'est publié.
        if (user is null && HasUserClaim())
        {
            return new TopListResponseDto
            {
                Kind = snapshot.Kind.ToString(),
                Source = snapshot.Source,
                GeneratedUtc = snapshot.GeneratedUtc,
                Items = Array.Empty<TopListItemDto>()
            };
        }
        var take = Math.Clamp(limit ?? snapshot.Entries.Count, 0, 100);

        var items = new List<TopListItemDto>(Math.Min(take, snapshot.Entries.Count));
        var libraryItems = new List<BaseItem>();
        var libraryTargets = new List<TopListItemDto>();
        var showAbsent = GlobalTopFallback.ShowsAbsentEntries(user is not null && UserContentFilters.Has(user));

        // « Jamais vu » publie une réserve : sa tranche du jour passe devant.
        var entries = kind == TopListKind.NeverPlayed
            ? DailyRotation.Order(snapshot.Entries, take, DateOnly.FromDateTime(DateTime.Now).DayNumber)
            : snapshot.Entries;

        foreach (var entry in entries)
        {
            if (items.Count == take)
            {
                break;
            }

            BaseItem? item = null;
            if (!entry.IsInLibrary && !showAbsent)
            {
                continue;
            }

            if (entry.IsInLibrary)
            {
                item = _libraryManager.GetItemById(entry.ItemId);

                // L'élément a pu être supprimé, ou être invisible pour cet utilisateur : on
                // l'omet du classement. `IsVisibleStandalone` et non `IsVisible` : ce dernier ne
                // pèse que la classification et les étiquettes, pas l'accès à la bibliothèque.
                // Un compte limité à « Films » recevait sinon les titres des autres
                // bibliothèques (banc, suite `droits`, 2026-11-01).
                if (item is null || (user is not null && !item.IsVisibleStandalone(user)))
                {
                    continue;
                }
            }

            var dto = new TopListItemDto
            {
                Rank = items.Count + 1,
                Name = entry.Name,
                ProductionYear = entry.ProductionYear,
                SeasonNumber = entry.SeasonNumber,
                EpisodeNumber = entry.EpisodeNumber,
                TmdbId = entry.TmdbId,
                ImdbId = entry.ImdbId,
                // Relayée par le plugin : sans cela, chaque navigateur irait chercher
                // l'affiche chez TMDB et lui livrerait son adresse IP. Absents seulement :
                // un titre présent s'affiche avec les images de Jellyfin, et le relais ne
                // sert plus son affiche (voir PosterProxy.IsRelayed).
                PosterUrl = entry.IsInLibrary ? null : PosterProxy.ToLocalUrl(entry.PosterUrl),
                MediaType = entry.MediaType
            };

            items.Add(dto);

            if (item is not null)
            {
                libraryItems.Add(item);
                libraryTargets.Add(dto);
            }
        }

        // Une seule conversion groupée plutôt qu'un appel par élément.
        // `GetBaseItemDtos` FILTRE sur `IsVisible` et rend donc une liste potentiellement
        // plus courte que celle qu'on lui passe. Apparier sur la position ferait alors
        // glisser toutes les affiches d'un cran, sans que rien ne le signale et pour les
        // seuls comptes concernes. Aujourd'hui la boucle ci-dessus a deja ecarte les
        // elements invisibles, mais cette correspondance ne doit dependre de personne.
        if (libraryItems.Count > 0)
        {
            var dtos = _dtoService.GetBaseItemDtos(libraryItems, CreateDtoOptions(), user);
            var byId = new Dictionary<Guid, BaseItemDto>(dtos.Count);

            foreach (var dto in dtos)
            {
                byId[dto.Id] = dto;
            }

            for (var i = 0; i < libraryTargets.Count; i++)
            {
                if (byId.TryGetValue(libraryItems[i].Id, out var match))
                {
                    libraryTargets[i].Item = match;
                }
            }
        }

        return new TopListResponseDto
        {
            Kind = snapshot.Kind.ToString(),
            Source = snapshot.Source,
            GeneratedUtc = snapshot.GeneratedUtc,
            Items = items
        };
    }

    /// <summary>
    /// Donne les bibliothèques auxquelles le script doit restreindre ses requêtes.
    /// </summary>
    private string[] ScopedLibraryIds(PluginConfiguration config, Jellyfin.Database.Implementations.Entities.User? user)
    {
        // Les bibliothèques ouvertes à ce compte, comme `CatalogController` : `IsVisible` sur
        // une bibliothèque ne pèse pas l'accès, et publierait celles qui lui sont interdites.
        var libraries = user is null
            ? _libraryManager.GetUserRootFolder().Children
            : _libraryManager.GetUserRootFolder().GetChildren(user, includeLinkedChildren: true);

        return LibraryScope.ForClient(
                libraries.Select(library => (library.Id, (library as ICollectionFolder)?.CollectionType?.ToString())),
                LibraryFilter.ParseGuids(config.ExcludedLibraryIds))
            .Select(id => id.ToString("N", CultureInfo.InvariantCulture))
            .ToArray();
    }

    private bool HasUserClaim()
    {
        var claim = User.Claims.FirstOrDefault(c => string.Equals(c.Type, UserIdClaim, StringComparison.OrdinalIgnoreCase))?.Value;
        return RequestUser.FromClaim(claim).HasValue;
    }

    private Jellyfin.Database.Implementations.Entities.User? ResolveUser(Guid? userId)
    {
        var claim = User.Claims.FirstOrDefault(c => string.Equals(c.Type, UserIdClaim, StringComparison.OrdinalIgnoreCase))?.Value;

        // Le jeton prime toujours sur le paramètre (EXG-057) : la règle et sa raison sont
        // dans `RequestUser`, où les tests la tiennent.
        return RequestUser.Choose(claim, userId) is { } id
            ? _userManager.GetUserById(id)
            : null;
    }

    /// <summary>
    /// Le rendu n'a besoin que de l'identité de l'élément et de son affiche. Chaque champ
    /// supplémentaire est une jointure SQL de plus et des octets inutiles sur le réseau :
    /// le résumé seul pèse souvent plus que tout le reste de la réponse.
    /// </summary>
    private static DtoOptions CreateDtoOptions() => new(false)
    {
        Fields = Array.Empty<ItemFields>(),
        EnableImages = true,
        ImageTypeLimit = 1,
        ImageTypes = new[] { ImageType.Primary },
        EnableUserData = false
    };
}
