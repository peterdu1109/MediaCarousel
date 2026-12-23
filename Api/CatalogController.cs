using System;
using System.Collections.Generic;
using System.Linq;
using Jellyfin.Data;
using Jellyfin.Data.Enums;
using Jellyfin.Database.Implementations.Entities;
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

namespace JellyfinCarouselPlugin.Api;

/// <summary>
/// Expose les catalogues agrégés : studios et genres de la bibliothèque.
/// </summary>
/// <remarks>
/// Comme pour les classements, aucun calcul n'a lieu ici : les agrégations sont produites
/// par la tâche planifiée et simplement lues.
/// </remarks>
[ApiController]
[Authorize]
[Route("MediaCarousel")]
[Produces("application/json")]
public class CatalogController : ControllerBase
{
    private const string UserIdClaim = "Jellyfin-UserId";

    private readonly ICatalogStore _store;
    private readonly ILibraryManager _libraryManager;
    private readonly IUserManager _userManager;
    private readonly IDtoService _dtoService;

    // Le total que voit un compte restreint pour un studio ou un genre : une requête par entrée,
    // gardée une minute pour que l'accueil de ce compte ne la refasse pas à chaque affichage.
    private static readonly BoundedCache<int> AccountTotals = new(TimeSpan.FromMinutes(1), 2000);

    /// <summary>
    /// Initialise une nouvelle instance de la classe <see cref="CatalogController"/>.
    /// </summary>
    /// <param name="store">Stockage des catalogues.</param>
    /// <param name="libraryManager">Gestionnaire de bibliothèque.</param>
    /// <param name="userManager">Gestionnaire d'utilisateurs.</param>
    /// <param name="dtoService">Service de conversion en DTO.</param>
    public CatalogController(
        ICatalogStore store,
        ILibraryManager libraryManager,
        IUserManager userManager,
        IDtoService dtoService)
    {
        _store = store;
        _libraryManager = libraryManager;
        _userManager = userManager;
        _dtoService = dtoService;
    }

    /// <summary>
    /// Renvoie les studios les mieux représentés dans la bibliothèque.
    /// </summary>
    /// <param name="limit">Nombre maximal d'entrées renvoyées.</param>
    /// <response code="200">Le catalogue des studios.</response>
    /// <returns>Le catalogue des studios.</returns>
    [HttpGet("Studios")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public ActionResult<CatalogResponseDto> GetStudios([FromQuery] int? limit)
        => Ok(BuildResponse(CatalogKind.Studios, limit));

    /// <summary>
    /// Renvoie les genres les mieux représentés dans la bibliothèque.
    /// </summary>
    /// <param name="limit">Nombre maximal d'entrées renvoyées.</param>
    /// <response code="200">Le catalogue des genres.</response>
    /// <returns>Le catalogue des genres.</returns>
    [HttpGet("Genres")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public ActionResult<CatalogResponseDto> GetGenres([FromQuery] int? limit)
        => Ok(BuildResponse(CatalogKind.Genres, limit));

    private CatalogResponseDto BuildResponse(CatalogKind kind, int? limit)
    {
        var snapshot = _store.Get(kind);
        var take = Math.Clamp(limit ?? snapshot.Entries.Count, 0, 100);
        var visibleLibraries = ResolveVisibleLibraries(out var restrictedUser);

        var entries = new List<CatalogEntryDto>(Math.Min(take, snapshot.Entries.Count));
        var items = new List<BaseItem>();
        var targets = new List<CatalogEntryDto>();

        // Le filtrage de visibilité change les décomptes, donc le classement : il faut
        // reclasser avant de tronquer, sans quoi la limite retiendrait les entrées d'après
        // un ordre calculé sur des titres que l'appelant n'a pas le droit de voir.
        var visible = new List<(CatalogEntry Entry, int Count)>(snapshot.Entries.Count);

        foreach (var entry in snapshot.Entries)
        {
            var count = CatalogVisibility.Count(entry, visibleLibraries);

            // Les bibliothèques ne disent pas tout : une limite d'âge ou une étiquette bloquée
            // cache des titres au sein d'une bibliothèque visible. Un nom qui n'existe que dans
            // ces titres ne doit pas apparaître, ni gonfler le classement.
            if (count > 0 && restrictedUser is not null)
            {
                count = CatalogVisibility.Limit(count, CountForAccount(restrictedUser, kind, entry.ItemId));
            }

            if (count > 0)
            {
                visible.Add((entry, count));
            }
        }

        foreach (var (entry, count) in visible.OrderByDescending(x => x.Count))
        {
            if (entries.Count == take)
            {
                break;
            }

            // Le studio ou le genre a pu être supprimé depuis la dernière agrégation.
            var item = _libraryManager.GetItemById(entry.ItemId);
            if (item is null)
            {
                continue;
            }

            var dto = new CatalogEntryDto
            {
                Id = entry.ItemId,
                Name = entry.Name,
                ItemCount = count
            };

            entries.Add(dto);
            items.Add(item);
            targets.Add(dto);
        }

        // `GetBaseItemDtos` FILTRE sur `IsVisible` et rend donc une liste potentiellement
        // plus courte que celle qu'on lui passe. Apparier sur la position ferait alors
        // glisser toutes les affiches d'un cran, sans que rien ne le signale et pour les
        // seuls comptes concernes. Aujourd'hui la boucle ci-dessus a deja ecarte les
        // elements invisibles, mais cette correspondance ne doit dependre de personne.
        if (items.Count > 0)
        {
            var dtos = _dtoService.GetBaseItemDtos(items, CreateDtoOptions());
            var byId = new Dictionary<Guid, BaseItemDto>(dtos.Count);

            foreach (var dto in dtos)
            {
                byId[dto.Id] = dto;
            }

            for (var i = 0; i < targets.Count; i++)
            {
                if (byId.TryGetValue(items[i].Id, out var match))
                {
                    targets[i].Item = match;
                }
            }
        }

        return new CatalogResponseDto
        {
            Kind = snapshot.Kind.ToString(),
            GeneratedUtc = snapshot.GeneratedUtc,
            Items = entries
        };
    }

    /// <summary>
    /// Énumère les bibliothèques que l'appelant a le droit de voir.
    /// </summary>
    /// <returns>
    /// Les identifiants des bibliothèques visibles, ou <see langword="null"/> si le filtrage ne
    /// s'applique pas : clé d'API, ou compte qu'aucune règle ne restreint.
    /// </returns>
    private IReadOnlyCollection<Guid>? ResolveVisibleLibraries(out User? restrictedUser)
    {
        restrictedUser = null;
        var claim = User.Claims.FirstOrDefault(c => string.Equals(c.Type, UserIdClaim, StringComparison.OrdinalIgnoreCase))?.Value;

        // Une clé d'API n'est rattachée à aucun utilisateur et vaut administrateur : rien à filtrer.
        if (!Guid.TryParse(claim, out var guid) || guid == Guid.Empty)
        {
            return null;
        }

        // Un jeton dont le compte est introuvable ne vaut pas une clé d'API : rien n'est publié.
        var user = _userManager.GetUserById(guid);
        if (user is null)
        {
            return Array.Empty<Guid>();
        }

        // Sans restriction, le total du serveur est le sien, y compris pour une entrée
        // agrégée avant la ventilation par bibliothèque.
        if (!user.HasContentRestrictions())
        {
            return null;
        }

        // Une limite de bibliothèques seule est couverte par la ventilation par bibliothèque : le
        // comptage par studio ou genre ne sert qu'aux filtres de contenu.
        restrictedUser = UserContentFilters.Has(user) ? user : null;

        try
        {
            return _libraryManager.GetUserRootFolder()
                .GetChildren(user, includeLinkedChildren: true)
                .Select(child => child.Id)
                .ToHashSet();
        }
        catch (Exception)
        {
            // Faute de pouvoir établir les droits, on ne publie rien plutôt que de publier trop.
            return Array.Empty<Guid>();
        }
    }

    /// <summary>
    /// Compte les films et séries d'un studio ou d'un genre que ce compte a le droit de voir.
    /// </summary>
    /// <returns>Le total vu par le compte, ou <see langword="null"/> si la requête échoue.</returns>
    private int? CountForAccount(User user, CatalogKind kind, Guid itemId)
    {
        var key = string.Concat(user.Id.ToString("N"), kind == CatalogKind.Studios ? "s" : "g", itemId.ToString("N"));
        if (AccountTotals.TryGet(key, DateTime.UtcNow, out var cached))
        {
            return cached;
        }

        try
        {
            var query = new InternalItemsQuery(user)
            {
                IncludeItemTypes = new[] { BaseItemKind.Movie, BaseItemKind.Series },
                Recursive = true,
                Limit = 1,
                EnableTotalRecordCount = true
            };

            if (kind == CatalogKind.Studios)
            {
                query.StudioIds = new[] { itemId };
            }
            else
            {
                query.GenreIds = new[] { itemId };
            }

            var total = _libraryManager.GetItemsResult(query).TotalRecordCount;
            AccountTotals.Set(key, total, DateTime.UtcNow);
            return total;
        }
        catch (Exception)
        {
            // Faute de pouvoir établir ce que le compte voit, on ne publie pas l'entrée.
            return 0;
        }
    }

    /// <summary>
    /// Les studios portent leur identité visuelle sur les images Logo et Thumb ;
    /// aucun autre champ n'est nécessaire au rendu d'une vignette.
    /// </summary>
    private static DtoOptions CreateDtoOptions() => new(false)
    {
        Fields = Array.Empty<ItemFields>(),
        EnableImages = true,
        ImageTypeLimit = 1,
        ImageTypes = new[] { ImageType.Logo, ImageType.Thumb },
        EnableUserData = false
    };
}
