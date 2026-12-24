using System;
using System.Collections.Generic;
using System.Linq;

namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Fait tourner une réserve de titres : chaque jour commence une tranche plus loin.
/// </summary>
public static class DailyRotation
{
    /// <summary>Nombre de tranches gardées en réserve : une semaine sans redite.</summary>
    public const int Days = 7;

    /// <summary>
    /// Renvoie toute la réserve, en commençant par la tranche du jour. La suite reste
    /// derrière : un titre masqué à un compte est remplacé par le suivant.
    /// </summary>
    /// <typeparam name="T">Nature des éléments.</typeparam>
    /// <param name="pool">Réserve classée.</param>
    /// <param name="size">Nombre d'éléments affichés.</param>
    /// <param name="day">Numéro du jour.</param>
    /// <returns>La réserve décalée.</returns>
    public static IReadOnlyList<T> Order<T>(IReadOnlyList<T> pool, int size, int day)
    {
        ArgumentNullException.ThrowIfNull(pool);

        if (size <= 0 || pool.Count <= size)
        {
            return pool;
        }

        var offset = (int)((long)day * size % pool.Count);
        return pool.Skip(offset).Concat(pool.Take(offset)).ToArray();
    }
}
