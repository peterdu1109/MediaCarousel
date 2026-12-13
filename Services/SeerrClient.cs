using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.Logging;

namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Ce qui a empêché un échange avec Seerr d'aboutir.
/// </summary>
public enum SeerrFailure
{
    /// <summary>L'échange a abouti.</summary>
    None,

    /// <summary>Seerr ne répond pas, ou pas en JSON — un proxy qui renvoie sa propre page, par exemple.</summary>
    Offline,

    /// <summary>L'adresse répond par une redirection, que la clé d'API ne suit jamais.</summary>
    Redirected,

    /// <summary>Seerr refuse la clé d'API.</summary>
    Unauthorized,

    /// <summary>Le compte Seerr n'a pas le droit de demander, ou a épuisé son quota.</summary>
    Forbidden,

    /// <summary>Aucun compte Seerr n'est lié à ce compte Jellyfin.</summary>
    UserNotFound,

    /// <summary>Tout autre refus.</summary>
    Error
}

/// <summary>
/// Issue d'un échange avec Seerr : un état du bouton, ou la raison de l'échec.
/// </summary>
/// <param name="State">L'état du bouton, quand l'échange a abouti.</param>
/// <param name="Failure">La raison de l'échec, ou <see cref="SeerrFailure.None"/>.</param>
public readonly record struct SeerrOutcome(string? State, SeerrFailure Failure)
{
    /// <summary>Un échange abouti.</summary>
    /// <param name="state">L'état du bouton.</param>
    /// <returns>L'issue.</returns>
    public static SeerrOutcome Ok(string state) => new(state, SeerrFailure.None);

    /// <summary>Un échange en échec.</summary>
    /// <param name="failure">La raison.</param>
    /// <returns>L'issue.</returns>
    public static SeerrOutcome Fail(SeerrFailure failure) => new(null, failure);
}

/// <summary>
/// Le choix des saisons d'une série : les saisons, et si Seerr accepte d'en demander une partie.
/// </summary>
/// <param name="PartialRequests">Vrai si Seerr accepte une demande qui ne couvre pas toutes les saisons.</param>
/// <param name="Seasons">Les saisons proposées.</param>
public sealed record SeerrSeasonChoice(bool PartialRequests, IReadOnlyList<SeerrSeason> Seasons);

/// <summary>
/// Dialogue avec Seerr, depuis le serveur.
/// </summary>
/// <remarks>
/// <para>
/// La clé d'API ne quitte jamais le serveur : les navigateurs parlent à nos routes, jamais
/// à Seerr. Chaque demande part au nom du compte Seerr lié à l'utilisateur Jellyfin,
/// désigné par <c>X-Api-User</c> — Seerr applique alors ses droits et ses quotas.
/// </para>
/// <para>
/// L'association des comptes est gardée dix minutes — une minute quand elle échoue, pour
/// qu'un compte importé entre-temps dans Seerr n'attende pas —, et le statut d'un titre une
/// minute : la page d'accueil ne doit pas solliciter Seerr à chaque affichage.
/// </para>
/// </remarks>
public sealed class SeerrClient
{
    private static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(15);
    private static readonly TimeSpan UserHit = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan UserMiss = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan StateLifetime = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan OverviewLifetime = TimeSpan.FromHours(1);
    private const int OverviewCapacity = 2000;
    private static readonly TimeSpan OfflineLifetime = TimeSpan.FromSeconds(45);
    private static readonly TimeSpan SettingsLifetime = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan ServersLifetime = TimeSpan.FromMinutes(5);

    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ILogger<SeerrClient> _logger;
    private readonly ConcurrentDictionary<string, (SeerrAccount? Account, DateTime At)> _users = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, (string State, DateTime At)> _states = new(StringComparer.Ordinal);
    private readonly BoundedCache<string?> _overviews = new(OverviewLifetime, OverviewCapacity);
    private readonly OfflineMemory _offline = new(OfflineLifetime);
    private (string BaseUrl, bool PartialRequests, bool SpecialEpisodes, DateTime At)? _settings;
    private readonly ConcurrentDictionary<string, (IReadOnlyList<SeerrServer> Servers, DateTime At)> _servers = new(StringComparer.Ordinal);

    /// <summary>
    /// Initialise une nouvelle instance de la classe <see cref="SeerrClient"/>.
    /// </summary>
    /// <param name="httpClientFactory">Fabrique de clients HTTP de Jellyfin.</param>
    /// <param name="logger">Journal.</param>
    public SeerrClient(IHttpClientFactory httpClientFactory, ILogger<SeerrClient> logger)
    {
        _httpClientFactory = httpClientFactory;
        _logger = logger;
    }

    /// <summary>
    /// Renvoie l'état d'un titre dans Seerr.
    /// </summary>
    /// <param name="baseUrl">Adresse de Seerr.</param>
    /// <param name="apiKey">Clé d'API.</param>
    /// <param name="mediaType"><c>movie</c> ou <c>tv</c>.</param>
    /// <param name="tmdbId">Identifiant TMDB.</param>
    /// <param name="cancellationToken">Jeton d'annulation.</param>
    /// <returns>L'état du bouton, ou la raison de l'échec.</returns>
    public async Task<SeerrOutcome> GetStateAsync(
        string baseUrl,
        string apiKey,
        string mediaType,
        int tmdbId,
        CancellationToken cancellationToken)
    {
        var key = StateKey(baseUrl, mediaType, tmdbId);

        if (_states.TryGetValue(key, out var cached) && DateTime.UtcNow - cached.At < StateLifetime)
        {
            return SeerrOutcome.Ok(cached.State);
        }

        // Un Seerr muet coûte son délai complet à chaque titre : après un échec de connexion, les
        // lectures suivantes échouent aussitôt pendant quelques secondes (voir OfflineMemory).
        if (_offline.IsOffline(baseUrl, DateTime.UtcNow))
        {
            return SeerrOutcome.Fail(SeerrFailure.Offline);
        }

        // Les épisodes spéciaux ne comptent, pour une série, que si Seerr les accepte.
        var specials = string.Equals(mediaType, SeerrRules.Tv, StringComparison.Ordinal)
            && (await GetSettingsAsync(baseUrl, apiKey, cancellationToken).ConfigureAwait(false)).SpecialEpisodes;

        var (status, body) = await SendAsync(
            HttpMethod.Get,
            baseUrl + "/api/v1/" + mediaType + "/" + tmdbId.ToString(CultureInfo.InvariantCulture),
            apiKey,
            null,
            null,
            cancellationToken).ConfigureAwait(false);

        var failure = Classify(status, body);
        NoteReachability(baseUrl, status);
        if (failure != SeerrFailure.None)
        {
            return SeerrOutcome.Fail(failure);
        }

        string state;
        try
        {
            state = SeerrRules.ReadState(body!, mediaType, specials);
        }
        catch (JsonException)
        {
            // Annoncé comme du JSON, illisible pourtant : ce n'est pas une réponse de Seerr. Sans
            // cette garde, l'exception faisait échouer tout le lot, et non ce seul titre.
            return SeerrOutcome.Fail(SeerrFailure.Error);
        }

        _states[key] = (state, DateTime.UtcNow);
        return SeerrOutcome.Ok(state);
    }

    /// <summary>
    /// Lit le synopsis d'un titre dans Seerr.
    /// </summary>
    /// <remarks>
    /// Seerr renvoie le texte dans la langue demandée, celle du navigateur ; sans elle, dans la
    /// sienne. Gardé une heure : un synopsis ne change pas, et chaque ouverture de fiche
    /// ne doit pas coûter un appel à TMDB via Seerr.
    /// </remarks>
    /// <param name="baseUrl">Adresse de Seerr.</param>
    /// <param name="apiKey">Clé d'API.</param>
    /// <param name="mediaType"><c>movie</c> ou <c>tv</c>.</param>
    /// <param name="tmdbId">Identifiant TMDB.</param>
    /// <param name="language">Langue souhaitée, déjà validée, ou <see langword="null"/>.</param>
    /// <param name="cancellationToken">Jeton d'annulation.</param>
    /// <returns>Le synopsis (absent s'il est vide), ou la raison de l'échec.</returns>
    public async Task<(string? Overview, SeerrFailure Failure)> GetOverviewAsync(
        string baseUrl,
        string apiKey,
        string mediaType,
        int tmdbId,
        string? language,
        CancellationToken cancellationToken)
    {
        var key = StateKey(baseUrl, mediaType, tmdbId) + "|" + (language ?? string.Empty);

        if (_overviews.TryGet(key, DateTime.UtcNow, out var cached))
        {
            return (cached, SeerrFailure.None);
        }

        if (_offline.IsOffline(baseUrl, DateTime.UtcNow))
        {
            return (null, SeerrFailure.Offline);
        }

        var url = baseUrl + "/api/v1/" + mediaType + "/" + tmdbId.ToString(CultureInfo.InvariantCulture)
            + (language is null ? string.Empty : "?language=" + Uri.EscapeDataString(language));

        var (status, body) = await SendAsync(HttpMethod.Get, url, apiKey, null, null, cancellationToken)
            .ConfigureAwait(false);

        var failure = Classify(status, body);
        NoteReachability(baseUrl, status);
        if (failure != SeerrFailure.None)
        {
            return (null, failure);
        }

        try
        {
            var overview = SeerrRules.ReadOverview(body!);
            _overviews.Set(key, overview, DateTime.UtcNow);
            return (overview, SeerrFailure.None);
        }
        catch (JsonException)
        {
            return (null, SeerrFailure.Error);
        }
    }

    /// <summary>
    /// Demande un titre à Seerr, au nom d'un compte Jellyfin.
    /// </summary>
    /// <param name="baseUrl">Adresse de Seerr.</param>
    /// <param name="apiKey">Clé d'API.</param>
    /// <param name="jellyfinUserId">Compte Jellyfin à l'origine de la demande.</param>
    /// <param name="mediaType"><c>movie</c> ou <c>tv</c>.</param>
    /// <param name="tmdbId">Identifiant TMDB.</param>
    /// <param name="seasons">Saisons demandées, pour une série ; <see langword="null"/> pour un film.</param>
    /// <param name="choice">Serveur, profil et dossier choisis, déjà vérifiés ; <see langword="null"/> sinon.</param>
    /// <param name="cancellationToken">Jeton d'annulation.</param>
    /// <returns>L'état du bouton après la demande, ou la raison de l'échec.</returns>
    public async Task<SeerrOutcome> RequestAsync(
        string baseUrl,
        string apiKey,
        Guid jellyfinUserId,
        string mediaType,
        int tmdbId,
        IReadOnlyList<int>? seasons,
        SeerrChoice? choice,
        CancellationToken cancellationToken)
    {
        var (account, lookupFailure) = await FindUserAsync(baseUrl, apiKey, jellyfinUserId, cancellationToken)
            .ConfigureAwait(false);

        if (lookupFailure != SeerrFailure.None)
        {
            return SeerrOutcome.Fail(lookupFailure);
        }

        if (account is null)
        {
            return SeerrOutcome.Fail(SeerrFailure.UserNotFound);
        }

        var seerrUserId = account.Id;

        var (status, body) = await SendAsync(
            HttpMethod.Post,
            baseUrl + "/api/v1/request",
            apiKey,
            seerrUserId,
            SeerrRules.BuildRequestBody(mediaType, tmdbId, seasons, choice),
            cancellationToken).ConfigureAwait(false);

        var key = StateKey(baseUrl, mediaType, tmdbId);
        _states.TryRemove(key, out _);

        // Le titre a été demandé entre-temps, par ce compte ou un autre : ce n'est pas un
        // échec, l'utilisateur voit simplement où en est la demande existante.
        if (status == HttpStatusCode.Conflict)
        {
            return await GetStateAsync(baseUrl, apiKey, mediaType, tmdbId, cancellationToken).ConfigureAwait(false);
        }

        var failure = Classify(status, body);
        if (failure != SeerrFailure.None)
        {
            if (failure == SeerrFailure.Forbidden)
            {
                _logger.LogInformation(
                    "Seerr a refusé la demande du compte {SeerrUserId} : droits ou quota.",
                    seerrUserId);
            }

            return SeerrOutcome.Fail(failure);
        }

        // Un film demandé est « Demandé », comme chez Jellyfin Enhanced, qu'il attende ou non
        // une approbation. Une série, elle, se relit : selon les saisons demandées, elle peut
        // rester demandable.
        if (!string.Equals(mediaType, SeerrRules.Tv, StringComparison.Ordinal))
        {
            _states[key] = (SeerrRules.StateRequested, DateTime.UtcNow);
            return SeerrOutcome.Ok(SeerrRules.StateRequested);
        }

        var reread = await GetStateAsync(baseUrl, apiKey, mediaType, tmdbId, cancellationToken).ConfigureAwait(false);

        // La demande est partie : si seule la relecture échoue, l'annoncer comme un échec
        // pousserait à redemander des saisons déjà demandées.
        return reread.Failure == SeerrFailure.None ? reread : SeerrOutcome.Ok(SeerrRules.StateRequested);
    }

    /// <summary>
    /// Lit les saisons d'une série et les réglages de Seerr qui décident de leur choix.
    /// </summary>
    /// <remarks>
    /// Jamais servi depuis le cache : la fenêtre s'ouvre pour demander, elle doit montrer ce
    /// qui est demandé à cet instant.
    /// </remarks>
    /// <param name="baseUrl">Adresse de Seerr.</param>
    /// <param name="apiKey">Clé d'API de Seerr.</param>
    /// <param name="tmdbId">Identifiant TMDB de la série.</param>
    /// <param name="cancellationToken">Jeton d'annulation.</param>
    /// <returns>Les saisons, ou la raison de l'échec.</returns>
    public async Task<(SeerrSeasonChoice? Choice, SeerrFailure Failure)> GetSeasonsAsync(
        string baseUrl,
        string apiKey,
        int tmdbId,
        CancellationToken cancellationToken)
    {
        var settings = await GetSettingsAsync(baseUrl, apiKey, cancellationToken).ConfigureAwait(false);

        var (status, body) = await SendAsync(
            HttpMethod.Get,
            baseUrl + "/api/v1/tv/" + tmdbId.ToString(CultureInfo.InvariantCulture),
            apiKey,
            null,
            null,
            cancellationToken).ConfigureAwait(false);

        var failure = Classify(status, body);
        if (failure != SeerrFailure.None)
        {
            return (null, failure);
        }

        try
        {
            var seasons = SeerrRules.ReadSeasons(body!, settings.SpecialEpisodes);
            _states[StateKey(baseUrl, SeerrRules.Tv, tmdbId)] = (SeerrRules.ReadState(body!, SeerrRules.Tv, settings.SpecialEpisodes), DateTime.UtcNow);
            return (new SeerrSeasonChoice(settings.PartialRequests, seasons), SeerrFailure.None);
        }
        catch (JsonException)
        {
            return (null, SeerrFailure.Error);
        }
    }

    /// <summary>
    /// Lit les serveurs Sonarr ou Radarr déclarés dans Seerr, avec leurs profils et leurs dossiers.
    /// </summary>
    /// <remarks>
    /// Gardés cinq minutes : ils servent à chaque fenêtre de demande, et à vérifier chaque
    /// choix reçu, alors qu'ils ne changent qu'avec la configuration de Seerr.
    /// </remarks>
    /// <param name="baseUrl">Adresse de Seerr.</param>
    /// <param name="apiKey">Clé d'API de Seerr.</param>
    /// <param name="mediaType"><c>movie</c> ou <c>tv</c>.</param>
    /// <param name="cancellationToken">Jeton d'annulation.</param>
    /// <returns>Les serveurs, ou la raison de l'échec.</returns>
    public async Task<(IReadOnlyList<SeerrServer>? Servers, SeerrFailure Failure)> GetServersAsync(
        string baseUrl,
        string apiKey,
        string mediaType,
        CancellationToken cancellationToken)
    {
        var service = SeerrRules.ServiceFor(mediaType);
        var key = baseUrl + "|" + service;

        if (_servers.TryGetValue(key, out var cached) && DateTime.UtcNow - cached.At < ServersLifetime)
        {
            return (cached.Servers, SeerrFailure.None);
        }

        var (status, body) = await SendAsync(HttpMethod.Get, baseUrl + "/api/v1/service/" + service, apiKey, null, null, cancellationToken)
            .ConfigureAwait(false);

        var failure = Classify(status, body);
        if (failure != SeerrFailure.None)
        {
            return (null, failure);
        }

        IReadOnlyList<SeerrServer> servers;
        try
        {
            servers = SeerrRules.ReadServers(body!);
        }
        catch (JsonException)
        {
            return (null, SeerrFailure.Error);
        }

        var detailed = new List<SeerrServer>(servers.Count);
        foreach (var server in servers)
        {
            var (detailStatus, detailBody) = await SendAsync(
                HttpMethod.Get,
                baseUrl + "/api/v1/service/" + service + "/" + server.Id.ToString(CultureInfo.InvariantCulture),
                apiKey,
                null,
                null,
                cancellationToken).ConfigureAwait(false);

            // Un serveur dont le détail manque reste proposé sans profils ni dossiers, comme chez
            // Jellyfin Enhanced — et aucun choix ne peut alors le viser.
            if (Classify(detailStatus, detailBody) == SeerrFailure.None)
            {
                try
                {
                    var (profiles, folders) = SeerrRules.ReadServerDetails(detailBody!);
                    detailed.Add(server with { Profiles = profiles, Folders = folders });
                    continue;
                }
                catch (JsonException)
                {
                    // Le serveur reste proposé, sans détail.
                }
            }

            detailed.Add(server);
        }

        _servers[key] = (detailed, DateTime.UtcNow);
        return (detailed, SeerrFailure.None);
    }

    /// <summary>
    /// Indique si le compte Seerr lié à un compte Jellyfin peut choisir le serveur, le profil et le dossier.
    /// </summary>
    /// <remarks>
    /// Seerr ignore ces choix sans le droit avancé (voir <see cref="SeerrRules.CanChooseDestination"/>) :
    /// les proposer à qui ne l'a pas ferait croire à une destination qui ne sera pas suivie.
    /// </remarks>
    /// <param name="baseUrl">Adresse de Seerr.</param>
    /// <param name="apiKey">Clé d'API de Seerr.</param>
    /// <param name="jellyfinUserId">Compte Jellyfin de l'appelant.</param>
    /// <param name="cancellationToken">Jeton d'annulation.</param>
    /// <returns>Vrai si le choix sera suivi, sinon la raison : compte non lié, ou Seerr en échec.</returns>
    public async Task<(bool Allowed, SeerrFailure Failure)> CanChooseDestinationAsync(
        string baseUrl,
        string apiKey,
        Guid jellyfinUserId,
        CancellationToken cancellationToken)
    {
        var (account, failure) = await FindUserAsync(baseUrl, apiKey, jellyfinUserId, cancellationToken).ConfigureAwait(false);

        if (failure != SeerrFailure.None)
        {
            return (false, failure);
        }

        return account is null
            ? (false, SeerrFailure.UserNotFound)
            : (SeerrRules.CanChooseDestination(account.Permissions), SeerrFailure.None);
    }

    /// <summary>
    /// Vérifie qu'une adresse et une clé permettent de parler à Seerr.
    /// </summary>
    /// <param name="baseUrl">Adresse à vérifier.</param>
    /// <param name="apiKey">Clé à vérifier.</param>
    /// <param name="cancellationToken">Jeton d'annulation.</param>
    /// <returns><see cref="SeerrFailure.None"/> si Seerr accepte la clé.</returns>
    public async Task<SeerrFailure> TestAsync(string baseUrl, string apiKey, CancellationToken cancellationToken)
    {
        var (status, body) = await SendAsync(
            HttpMethod.Get,
            baseUrl + "/api/v1/auth/me",
            apiKey,
            null,
            null,
            cancellationToken).ConfigureAwait(false);

        return Classify(status, body);
    }

    private async Task<(SeerrAccount? Account, SeerrFailure Failure)> FindUserAsync(
        string baseUrl,
        string apiKey,
        Guid jellyfinUserId,
        CancellationToken cancellationToken)
    {
        var userKey = baseUrl + "|" + jellyfinUserId.ToString("N", CultureInfo.InvariantCulture);

        if (_users.TryGetValue(userKey, out var cached)
            && DateTime.UtcNow - cached.At < (cached.Account is not null ? UserHit : UserMiss))
        {
            return (cached.Account, SeerrFailure.None);
        }

        var (status, body) = await SendAsync(
            HttpMethod.Get,
            baseUrl + "/api/v1/user?take=1000",
            apiKey,
            null,
            null,
            cancellationToken).ConfigureAwait(false);

        var failure = Classify(status, body);
        if (failure != SeerrFailure.None)
        {
            return (null, failure);
        }

        SeerrAccount? account;
        try
        {
            account = SeerrRules.FindSeerrAccount(body!, jellyfinUserId);
        }
        catch (JsonException)
        {
            return (null, SeerrFailure.Offline);
        }

        if (account is null)
        {
            _logger.LogInformation(
                "Aucun compte Seerr n'est lié au compte Jellyfin {UserId} : importez-le depuis Seerr.",
                jellyfinUserId);
        }

        _users[userKey] = (account, DateTime.UtcNow);
        return (account, SeerrFailure.None);
    }

    // Demandes partielles et épisodes spéciaux, lus comme le fait Jellyfin Enhanced. Faute de
    // réponse, les deux sont faux — la même prudence que lui : on demande alors toutes les
    // saisons ordinaires, jamais les spéciaux.
    private async Task<(bool PartialRequests, bool SpecialEpisodes)> GetSettingsAsync(
        string baseUrl,
        string apiKey,
        CancellationToken cancellationToken)
    {
        if (_settings is { } cached && cached.BaseUrl == baseUrl && DateTime.UtcNow - cached.At < SettingsLifetime)
        {
            return (cached.PartialRequests, cached.SpecialEpisodes);
        }

        var (status, body) = await SendAsync(
            HttpMethod.Get,
            baseUrl + "/api/v1/settings/main",
            apiKey,
            null,
            null,
            cancellationToken).ConfigureAwait(false);

        if (Classify(status, body) != SeerrFailure.None)
        {
            return (false, false);
        }

        try
        {
            var (partial, specials) = SeerrRules.ReadRequestSettings(body!);
            _settings = (baseUrl, partial, specials, DateTime.UtcNow);
            return (partial, specials);
        }
        catch (JsonException)
        {
            return (false, false);
        }
    }

    // Seul un Seerr qui ne répond pas est retenu ; un refus de clé, un titre inconnu ou une 500
    // prouvent au contraire qu'il répond, et effacent le souvenir d'une panne.
    private void NoteReachability(string baseUrl, HttpStatusCode? status)
    {
        if (OfflineMemory.Silences(status))
        {
            _offline.RecordFailure(baseUrl, DateTime.UtcNow);
        }
        else
        {
            _offline.Clear();
        }
    }

    private SeerrFailure Classify(HttpStatusCode? status, string? body)
    {
        switch (status)
        {
            case null:
                return SeerrFailure.Offline;
            case HttpStatusCode.Unauthorized:
                _logger.LogWarning("Seerr refuse la clé d'API configurée dans Media Carousel.");
                return SeerrFailure.Unauthorized;
            case HttpStatusCode.Forbidden:
                return SeerrFailure.Forbidden;
        }

        var code = (int)status.Value;

        // Le client ne suit pas les redirections : le plus souvent http au lieu de https, ou un
        // proxy qui renvoie vers sa page de connexion.
        if (code >= 300 && code < 400)
        {
            _logger.LogWarning("Seerr répond par une redirection ({Status}) : corrigez l'adresse dans les réglages.", code);
            return SeerrFailure.Redirected;
        }

        if (code >= 500)
        {
            return SeerrFailure.Offline;
        }

        if (code >= 400)
        {
            return SeerrFailure.Error;
        }

        // Un succès sans JSON n'est pas Seerr : typiquement un proxy qui intercepte la requête
        // pour afficher sa propre page de connexion.
        return body is null ? SeerrFailure.Offline : SeerrFailure.None;
    }

    private async Task<(HttpStatusCode? Status, string? Body)> SendAsync(
        HttpMethod method,
        string url,
        string apiKey,
        int? seerrUserId,
        string? jsonBody,
        CancellationToken cancellationToken)
    {
        var client = _httpClientFactory.CreateClient(SeerrHttp.ClientName);

        using var request = new HttpRequestMessage(method, url);
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        request.Headers.TryAddWithoutValidation("X-Api-Key", apiKey);

        if (seerrUserId.HasValue)
        {
            request.Headers.TryAddWithoutValidation("X-Api-User", seerrUserId.Value.ToString(CultureInfo.InvariantCulture));
        }

        if (jsonBody is not null)
        {
            request.Content = new StringContent(jsonBody, Encoding.UTF8, "application/json");
        }

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(RequestTimeout);

        try
        {
            using var response = await client.SendAsync(request, timeout.Token).ConfigureAwait(false);
            var mediaType = response.Content.Headers.ContentType?.MediaType;
            var body = mediaType is not null && mediaType.Contains("json", StringComparison.OrdinalIgnoreCase)
                ? await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false)
                : null;
            return (response.StatusCode, body);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            _logger.LogWarning("Seerr n'a pas répondu en {Seconds} s.", RequestTimeout.TotalSeconds);
            return (null, null);
        }
        catch (HttpRequestException ex)
        {
            _logger.LogWarning(ex, "Seerr est injoignable.");
            return (null, null);
        }
    }

    // L'adresse fait partie de toutes les clés : l'administrateur qui change de Seerr ne doit pas
    // retrouver les comptes, les états ni les synopsis de l'ancien.
    private static string StateKey(string baseUrl, string mediaType, int tmdbId)
        => baseUrl + "|" + mediaType + ":" + tmdbId.ToString(CultureInfo.InvariantCulture);
}
