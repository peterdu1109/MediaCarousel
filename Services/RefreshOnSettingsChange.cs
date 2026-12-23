using System;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using JellyfinCarouselPlugin.Configuration;
using JellyfinCarouselPlugin.ScheduledTasks;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Tasks;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Relance le recalcul des rangées dès qu'un enregistrement change les réglages.
/// </summary>
/// <remarks>
/// Sans lui, un réglage enregistré n'agissait qu'au recalcul suivant, parfois des heures plus
/// tard. Constaté en prod le 2026-09-28 : cocher « une rangée pour les films, une pour les
/// séries » faisait disparaître le Top mondial en attendant, et Elie a décoché. Le délai
/// regroupe les enregistrements rapprochés ; un recalcul déjà en cours a lu l'ancienne
/// configuration, on attend donc qu'il finisse pour relancer.
/// </remarks>
public sealed class RefreshOnSettingsChange : IHostedService, IDisposable
{
    private static readonly TimeSpan Delay = TimeSpan.FromSeconds(3);
    private static readonly TimeSpan BusyRetry = TimeSpan.FromSeconds(15);

    private readonly TopListRefreshService _refreshService;
    private readonly RefreshHealth _health;
    private readonly ITaskManager _taskManager;
    private readonly ILogger<RefreshOnSettingsChange> _logger;
    private readonly Timer _timer;
    private readonly CancellationTokenSource _stopping = new();
    private readonly object _lock = new();
    private EventHandler<BasePluginConfiguration>? _handler;
    private string? _signature;
    private bool _homeRowsEnabled;
    private long _ticket;

    /// <summary>
    /// Initialise une nouvelle instance de la classe <see cref="RefreshOnSettingsChange"/>.
    /// </summary>
    /// <param name="refreshService">Service de recalcul.</param>
    /// <param name="health">Bilan du recalcul, qui annonce aussi celui qui attend.</param>
    /// <param name="taskManager">Gestionnaire des tâches planifiées, pour relancer l'intégration.</param>
    /// <param name="logger">Journal.</param>
    public RefreshOnSettingsChange(
        TopListRefreshService refreshService,
        RefreshHealth health,
        ITaskManager taskManager,
        ILogger<RefreshOnSettingsChange> logger)
    {
        _refreshService = refreshService;
        _health = health;
        _taskManager = taskManager;
        _logger = logger;
        _timer = new Timer(OnTimer, null, Timeout.Infinite, Timeout.Infinite);
    }

    /// <inheritdoc />
    /// <remarks>
    /// Rien ici ne doit lever : une exception d'un service hébergé arrête le démarrage de tout
    /// le serveur. C'est arrivé en prod le 2026-09-29 — la lecture des réglages y échouait,
    /// voir ConfigurationFile. Sans empreinte de départ, le premier enregistrement relance
    /// simplement un recalcul.
    /// </remarks>
    public Task StartAsync(CancellationToken cancellationToken)
    {
        try
        {
            var plugin = Plugin.Instance;
            if (plugin is null)
            {
                return Task.CompletedTask;
            }

            _handler = (_, configuration) => OnChanged(configuration as PluginConfiguration ?? plugin.Configuration);
            plugin.ConfigurationChanged += _handler;
            _refreshService.RunStarting += OnRunStarting;

            lock (_lock)
            {
                _signature = Signature(plugin.Configuration);
                _homeRowsEnabled = plugin.Configuration.EnableHomeRows;
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Suivi des enregistrements de réglages indisponible au démarrage.");
        }

        return Task.CompletedTask;
    }

    /// <inheritdoc />
    public Task StopAsync(CancellationToken cancellationToken)
    {
        if (_handler is not null && Plugin.Instance is not null)
        {
            Plugin.Instance.ConfigurationChanged -= _handler;
            _handler = null;
        }

        _refreshService.RunStarting -= OnRunStarting;
        CancelPending();

        // Un recalcul lancé par un enregistrement s'interrompt à l'arrêt du serveur
        // au lieu de tenir le processus jusqu'au bout des appels externes.
        _stopping.Cancel();
        return Task.CompletedTask;
    }

    /// <summary>
    /// Un recalcul part avec les derniers réglages : celui qui attendait n'a plus lieu d'être.
    /// </summary>
    private void OnRunStarting(object? sender, EventArgs e) => CancelPending();

    private void CancelPending()
    {
        lock (_lock)
        {
            _timer.Change(Timeout.Infinite, Timeout.Infinite);
            _health.Unqueue();
        }
    }

    /// <inheritdoc />
    public void Dispose()
    {
        _timer.Dispose();
        _stopping.Dispose();
    }

    private static string Signature(PluginConfiguration configuration)
        => SettingsSignature.Of(JsonSerializer.SerializeToNode(configuration) as JsonObject);

    private void OnChanged(PluginConfiguration configuration)
    {
        ReintegrateIfNeeded(configuration.EnableHomeRows);

        string signature;

        try
        {
            signature = Signature(configuration);
        }
        catch (Exception ex)
        {
            // L'enregistrement a déjà eu lieu : il ne doit pas échouer pour autant.
            _logger.LogError(ex, "Réglages enregistrés, mais leur comparaison a échoué : pas de recalcul immédiat.");
            return;
        }

        lock (_lock)
        {
            // Un enregistrement qui ne change que les identifiants des collections ne relance
            // rien : c'est le recalcul lui-même qui les écrit.
            if (string.Equals(signature, _signature, StringComparison.Ordinal))
            {
                return;
            }

            _signature = signature;
        }

        _logger.LogInformation("Réglages enregistrés : recalcul des rangées dans {Delay}.", Delay);
        // Annoncé « en cours » dès maintenant : entre deux passages, la page cessait de suivre
        // et gardait les anciens chiffres.
        lock (_lock)
        {
            _ticket = _health.Queue();
            _timer.Change(Delay, Timeout.InfiniteTimeSpan);
        }
    }

    private void ReintegrateIfNeeded(bool enabled)
    {
        lock (_lock)
        {
            if (!ScriptTag.NeedsReintegration(_homeRowsEnabled, enabled))
            {
                return;
            }

            _homeRowsEnabled = enabled;
        }

        try
        {
            _taskManager.QueueScheduledTask<ScriptInjectionTask>();
            _logger.LogInformation("Rangées {State:l} : intégration à la page d'accueil relancée.", enabled ? "rallumées" : "coupées");
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Intégration à la page d'accueil non relancée : elle le sera au prochain démarrage.");
        }
    }

    private void OnTimer(object? state)
    {
        if (_refreshService.IsRefreshing)
        {
            _timer.Change(BusyRetry, Timeout.InfiniteTimeSpan);
            return;
        }

        long ticket;

        lock (_lock)
        {
            ticket = _ticket;
        }

        _ = RunAsync(ticket);
    }

    private async Task RunAsync(long ticket)
    {
        try
        {
            await _refreshService.RefreshAsync(null, _stopping.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (_stopping.IsCancellationRequested)
        {
            _logger.LogInformation("Recalcul lancé par l'enregistrement des réglages interrompu par l'arrêt du serveur.");
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Échec du recalcul lancé par l'enregistrement des réglages.");
        }
        finally
        {
            // Sans effet après un passage parti. S'il n'est pas parti (annulation, erreur au
            // départ), rien ne doit rester annoncé « en cours ».
            _health.Unqueue(ticket);
        }
    }
}
