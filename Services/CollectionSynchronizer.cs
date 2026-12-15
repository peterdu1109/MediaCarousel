using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using JellyfinCarouselPlugin.Models;
using MediaBrowser.Controller.Collections;
using MediaBrowser.Controller.Entities.Movies;
using MediaBrowser.Controller.Library;
using Microsoft.Extensions.Logging;

namespace JellyfinCarouselPlugin.Services;

/// <summary>
/// Matérialise un classement sous forme de collection Jellyfin.
/// C'est le seul moyen de rendre une liste générée visible dans les clients existants
/// sans toucher au frontend : une collection est un <c>BoxSet</c> pré-trié, l'ordre de ses
/// enfants liés est donc l'ordre du classement.
/// </summary>
public sealed class CollectionSynchronizer
{
    // Ordre d'affichage « tel quel » : celui des enfants liés, donc du classement. Jellyfin trie
    // sinon une collection par date de sortie.
    private const string RankOrder = "Default";

    private readonly ICollectionManager _collectionManager;
    private readonly ILibraryManager _libraryManager;
    private readonly ILogger<CollectionSynchronizer> _logger;

    /// <summary>
    /// Initialise une nouvelle instance de la classe <see cref="CollectionSynchronizer"/>.
    /// </summary>
    /// <param name="collectionManager">Gestionnaire de collections.</param>
    /// <param name="libraryManager">Gestionnaire de bibliothèque.</param>
    /// <param name="logger">Journal.</param>
    public CollectionSynchronizer(
        ICollectionManager collectionManager,
        ILibraryManager libraryManager,
        ILogger<CollectionSynchronizer> logger)
    {
        _collectionManager = collectionManager;
        _libraryManager = libraryManager;
        _logger = logger;
    }

    /// <summary>
    /// Aligne le contenu d'une collection sur un classement.
    /// </summary>
    /// <param name="snapshot">Classement source.</param>
    /// <param name="collectionName">Nom de la collection ; une collection existante est renommée s'il a changé.</param>
    /// <param name="existingCollectionId">Identifiant mémorisé de la collection, ou <see cref="Guid.Empty"/>.</param>
    /// <param name="cancellationToken">Jeton d'annulation.</param>
    /// <returns>L'identifiant de la collection, éventuellement nouvellement créée.</returns>
    public async Task<Guid> SyncAsync(
        TopListSnapshot snapshot,
        string collectionName,
        Guid existingCollectionId,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(snapshot);

        var desired = snapshot.Entries
            .Where(e => e.IsInLibrary)
            .Select(e => e.ItemId)
            .Distinct()
            .ToArray();

        if (desired.Length == 0)
        {
            return await ClearAsync(collectionName, existingCollectionId, cancellationToken).ConfigureAwait(false);
        }

        var boxSet = existingCollectionId == Guid.Empty
            ? null
            : _libraryManager.GetItemById(existingCollectionId) as BoxSet;

        if (boxSet is null)
        {
            // Collection absente ou supprimée par l'administrateur : on la recrée avec le bon contenu.
            var created = await _collectionManager.CreateCollectionAsync(new CollectionCreationOptions
            {
                Name = collectionName,
                IsLocked = true,
                ItemIdList = desired.Select(id => id.ToString("N", CultureInfo.InvariantCulture)).ToArray()
            }).ConfigureAwait(false);

            await KeepRankOrderAsync(created, cancellationToken).ConfigureAwait(false);
            _logger.LogInformation("Collection « {Name} » créée avec {Count} titre(s).", collectionName, desired.Length);
            return created.Id;
        }

        if (CollectionNaming.NeedsRename(boxSet.Name, collectionName))
        {
            var previousName = boxSet.Name;
            boxSet.Name = collectionName.Trim();
            await _libraryManager.UpdateItemAsync(boxSet, boxSet.GetParent(), ItemUpdateType.MetadataEdit, cancellationToken)
                .ConfigureAwait(false);
            _logger.LogInformation("Collection « {Previous} » renommée « {Name} ».", previousName, boxSet.Name);
        }

        // Aussi sur une collection créée par une version précédente.
        await KeepRankOrderAsync(boxSet, cancellationToken).ConfigureAwait(false);

        var current = boxSet.GetLinkedChildren().Select(i => i.Id).ToArray();

        if (current.SequenceEqual(desired))
        {
            _logger.LogDebug("Collection « {Name} » déjà à jour.", collectionName);
            return boxSet.Id;
        }

        cancellationToken.ThrowIfCancellationRequested();

        // Le rang fait partie du résultat : on réécrit l'ensemble pour garantir l'ordre,
        // plutôt que d'ajouter et retirer les seules différences.
        if (current.Length > 0)
        {
            await _collectionManager.RemoveFromCollectionAsync(boxSet.Id, current).ConfigureAwait(false);
        }

        try
        {
            await _collectionManager.AddToCollectionAsync(boxSet.Id, desired).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            // Retirer puis ajouter n'est pas atomique : un échec ici laisserait la collection
            // vide jusqu'au recalcul suivant. On remet l'ancien contenu avant de relayer l'erreur.
            _logger.LogError(ex, "Ajout à la collection « {Name} » en échec : l'ancien contenu est remis.", collectionName);
            await RestoreAsync(boxSet.Id, current).ConfigureAwait(false);
            throw;
        }

        _logger.LogInformation("Collection « {Name} » synchronisée : {Count} titre(s).", collectionName, desired.Length);
        return boxSet.Id;
    }

    /// <summary>
    /// Vide la collection d'un classement devenu vide, sans la supprimer : son identifiant reste connu
    /// et elle se remplit au prochain classement non vide.
    /// </summary>
    private async Task<Guid> ClearAsync(string collectionName, Guid existingCollectionId, CancellationToken cancellationToken)
    {
        var boxSet = existingCollectionId == Guid.Empty
            ? null
            : _libraryManager.GetItemById(existingCollectionId) as BoxSet;
        var current = boxSet?.GetLinkedChildren().Select(i => i.Id).ToArray() ?? Array.Empty<Guid>();

        if (boxSet is null || !CollectionRules.ShouldClearWhenEmpty(true, current.Length))
        {
            _logger.LogInformation("Collection « {Name} » : aucun titre du classement dans la bibliothèque, rien à vider.", collectionName);
            return existingCollectionId;
        }

        cancellationToken.ThrowIfCancellationRequested();
        await _collectionManager.RemoveFromCollectionAsync(boxSet.Id, current).ConfigureAwait(false);
        _logger.LogInformation("Collection « {Name} » vidée : le classement ne contient plus aucun titre de la bibliothèque.", collectionName);
        return boxSet.Id;
    }

    private async Task KeepRankOrderAsync(BoxSet boxSet, CancellationToken cancellationToken)
    {
        if (string.Equals(boxSet.DisplayOrder, RankOrder, StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        boxSet.DisplayOrder = RankOrder;
        await _libraryManager.UpdateItemAsync(boxSet, boxSet.GetParent(), ItemUpdateType.MetadataEdit, cancellationToken)
            .ConfigureAwait(false);
    }

    private async Task RestoreAsync(Guid collectionId, Guid[] previous)
    {
        if (previous.Length == 0)
        {
            return;
        }

        try
        {
            await _collectionManager.AddToCollectionAsync(collectionId, previous).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "L'ancien contenu de la collection {Id} n'a pas pu être remis ; le prochain recalcul la reconstruira.", collectionId);
        }
    }
}
