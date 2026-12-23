using System;
using System.Collections.Generic;

namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Bilan du dernier recalcul : durée, horodatage et échecs par section.
/// </summary>
/// <remarks>
/// <para>
/// Ce bilan existe parce que la tolérance aux pannes rend les échecs invisibles :
/// <see cref="TopListRefreshService"/> conserve volontairement l'instantané précédent quand
/// un calcul échoue, si bien qu'une clé TMDB expirée laisse une rangée d'apparence normale
/// dont la date vieillit sans que personne ne le remarque. Chaque échec rattrapé est donc
/// consigné ici, et la page de configuration le montre.
/// </para>
/// <para>
/// La durée sert aussi de mesure : avant d'optimiser le balayage des catalogues ou le
/// classement, on regarde ce que le recalcul coûte réellement — pas ce qu'on suppose.
/// </para>
/// <para>
/// Le bilan vit en mémoire : un redémarrage le remet à zéro, comme il remet à zéro tout ce
/// qu'il décrit. Les instantanés, eux, sont persistés par <see cref="SnapshotStorage"/>.
/// </para>
/// </remarks>
public sealed class RefreshHealth
{
    private readonly object _lock = new();
    private readonly List<RefreshFailure> _currentFailures = new();
    private RefreshReport _lastReport = RefreshReport.Never;
    private DateTime? _runningSinceUtc;
    private bool _queued;
    private long _queueTicket;

    /// <summary>
    /// Note qu'un recalcul attend son tour : il est annoncé « en cours » jusqu'à son départ.
    /// </summary>
    /// <returns>Le numéro de cette attente, pour <see cref="Unqueue(long)"/>.</returns>
    public long Queue()
    {
        lock (_lock)
        {
            _queued = true;
            return ++_queueTicket;
        }
    }

    /// <summary>
    /// Plus aucun recalcul n'attend : un passage part, ou le serveur s'arrête.
    /// </summary>
    public void Unqueue()
    {
        lock (_lock)
        {
            _queued = false;
        }
    }

    /// <summary>
    /// Retire une attente dont le passage n'est pas parti, sauf si une autre l'a remplacée.
    /// </summary>
    /// <param name="ticket">Le numéro rendu par <see cref="Queue"/>.</param>
    public void Unqueue(long ticket)
    {
        lock (_lock)
        {
            if (ticket == _queueTicket)
            {
                _queued = false;
            }
        }
    }

    /// <summary>
    /// Marque le début d'un recalcul.
    /// </summary>
    public void BeginRun()
    {
        lock (_lock)
        {
            _runningSinceUtc = DateTime.UtcNow;
            _currentFailures.Clear();
        }
    }

    /// <summary>
    /// Consigne l'échec d'une section pendant le recalcul en cours.
    /// </summary>
    /// <param name="section">Nom lisible de la section — « Top mondial », « catalogues »…</param>
    /// <param name="exception">Erreur rattrapée.</param>
    public void RecordFailure(string section, Exception exception)
    {
        lock (_lock)
        {
            // Le message suffit : la pile complète est déjà dans le journal du serveur.
            _currentFailures.Add(new RefreshFailure(
                section, exception.Message, RefreshErrors.CodeOf(exception), RefreshErrors.SectionKey(section)));
        }
    }

    /// <summary>
    /// Consigne que le recalcul en cours a été annulé avant la fin : sans cela, son bilan, sans
    /// aucun échec, passait pour un succès.
    /// </summary>
    public void RecordCancellation()
    {
        lock (_lock)
        {
            _currentFailures.Add(new RefreshFailure("Recalcul", "Recalcul annulé avant la fin.", "cancelled", "run"));
        }
    }

    /// <summary>
    /// Clôt le recalcul en cours et fige son bilan.
    /// </summary>
    public void EndRun()
    {
        lock (_lock)
        {
            var started = _runningSinceUtc ?? DateTime.UtcNow;
            _lastReport = new RefreshReport(
                started,
                (DateTime.UtcNow - started).TotalSeconds,
                _currentFailures.ToArray());
            _runningSinceUtc = null;
            _currentFailures.Clear();
        }
    }

    /// <summary>
    /// Renvoie le bilan du dernier recalcul achevé, et si un recalcul est en cours ou attendu.
    /// </summary>
    /// <returns>Le bilan figé et l'état d'exécution.</returns>
    public (RefreshReport Report, bool Running) Snapshot()
    {
        lock (_lock)
        {
            return (_lastReport, _runningSinceUtc.HasValue || _queued);
        }
    }
}

/// <summary>
/// L'échec d'une section pendant un recalcul.
/// </summary>
/// <param name="Section">Nom lisible de la section.</param>
/// <param name="Message">Message de l'erreur rattrapée.</param>
/// <param name="Code">Code stable de l'erreur, que la page traduit (voir <see cref="RefreshErrors"/>).</param>
/// <param name="SectionKey">Clé de la section, que la page traduit, ou <see langword="null"/>.</param>
public readonly record struct RefreshFailure(string Section, string Message, string Code = "error", string? SectionKey = null);

/// <summary>
/// Bilan figé d'un recalcul achevé.
/// </summary>
/// <param name="StartedUtc">Début du recalcul (UTC), ou <see langword="null"/> si aucun n'a eu lieu.</param>
/// <param name="DurationSeconds">Durée totale, en secondes.</param>
/// <param name="Failures">Sections en échec ; vide quand tout a réussi.</param>
public sealed record RefreshReport(
    DateTime? StartedUtc,
    double? DurationSeconds,
    IReadOnlyList<RefreshFailure> Failures)
{
    /// <summary>
    /// Obtient le bilan « aucun recalcul n'a encore eu lieu ».
    /// </summary>
    public static RefreshReport Never { get; } = new(null, null, Array.Empty<RefreshFailure>());
}
