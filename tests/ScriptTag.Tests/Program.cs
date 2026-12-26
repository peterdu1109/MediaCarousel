using System.Xml;
using System.Xml.Serialization;
using JellyfinCarouselPlugin.Api;
using JellyfinCarouselPlugin.Configuration;
using JellyfinCarouselPlugin.Models;
using JellyfinCarouselPlugin.Providers;
using JellyfinCarouselPlugin.Services;
using System.Reflection;
using Jellyfin.Database.Implementations.Entities;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Entities.Movies;
using MediaBrowser.Controller.Library;
using MediaBrowser.Model.Entities;
using Microsoft.Extensions.Logging.Abstractions;

// Vérifie l'insertion de la balise script dans index.html : idempotence, migration depuis
// les anciennes versions, et retrait complet. Une erreur ici laisse les navigateurs des
// utilisateurs demander un script disparu, ou duplique la balise a chaque demarrage.
var failed = 0;

void Check(string name, bool ok)
{
    Console.WriteLine((ok ? "OK    " : "ECHEC ") + name);
    if (!ok)
    {
        failed++;
    }
}

const string legacy = "<script FileTransformation=\"true\" plugin=\"MediaCarousel\" defer=\"defer\" src=\"/MediaCarousel/carousel-layout.js\"></script>";
const string html = "<html><head><title>x</title></head><body><div id=app></div></body></html>";

var once = ScriptTag.Apply(html);
Check("insertion avant </body>", once.Contains(ScriptTag.Tag) && once.IndexOf(ScriptTag.Tag, StringComparison.Ordinal) < once.IndexOf("</body>", StringComparison.Ordinal));
Check("idempotent", ScriptTag.Apply(once) == once);

var migrated = ScriptTag.Apply(html.Replace("</body>", legacy + "</body>", StringComparison.Ordinal));
Check("ancienne balise retiree", !migrated.Contains("carousel-layout.js", StringComparison.Ordinal) && migrated.Contains(ScriptTag.Tag, StringComparison.Ordinal));

// ------------------------------------------------------------------
// Chemin de base du serveur.
//
// Servi sous un sous-chemin — le cas courant derriere un reverse proxy — un `src`
// absolu tombe en 404 : aucune rangee n'apparait, alors que l'API du plugin repond
// parfaitement par ailleurs.
// ------------------------------------------------------------------

Check("BASE: une valeur vide ne prefixe rien", ScriptTag.Normalize(null).Length == 0
    && ScriptTag.Normalize("").Length == 0 && ScriptTag.Normalize("  ").Length == 0);
Check("BASE: les trois ecritures acceptees par Jellyfin donnent le meme prefixe",
    ScriptTag.Normalize("jellyfin") == "/jellyfin"
    && ScriptTag.Normalize("/jellyfin") == "/jellyfin"
    && ScriptTag.Normalize("/jellyfin/") == "/jellyfin");
Check("BASE: la balise porte le prefixe",
    ScriptTag.BuildTag("/jellyfin").Contains("src=\"/jellyfin/MediaCarousel/media-carousel.js\"", StringComparison.Ordinal));
Check("BASE: sans prefixe, la balise est inchangee",
    ScriptTag.BuildTag(null).Contains("src=\"/MediaCarousel/media-carousel.js\"", StringComparison.Ordinal));

// Regression : le retrait ne peut pas se faire par egalite de chaine. Si l'administrateur
// change le chemin de base entre deux demarrages, la balise en place ne ressemble plus a
// celle que nous produirions — elle resterait, et une seconde s'ajouterait a chaque fois.
ScriptTag.BaseUrl = "/jellyfin";
var prefixed = ScriptTag.Apply(html);
Check("BASE: la balise inseree porte le prefixe courant",
    prefixed.Contains("/jellyfin/MediaCarousel/media-carousel.js", StringComparison.Ordinal));

ScriptTag.BaseUrl = "/autre";
var reprefixed = ScriptTag.Apply(prefixed);
Check("BASE: un changement de prefixe remplace la balise au lieu d'en ajouter une",
    CountOccurrences(reprefixed, "plugin=\"MediaCarousel\"") == 1
    && reprefixed.Contains("/autre/MediaCarousel/", StringComparison.Ordinal)
    && !reprefixed.Contains("/jellyfin/MediaCarousel/", StringComparison.Ordinal));

Check("BASE: le retrait attrape une balise ecrite avec un autre prefixe",
    !ScriptTag.Remove(prefixed).Contains("MediaCarousel/media-carousel.js", StringComparison.Ordinal));

ScriptTag.BaseUrl = string.Empty;

static int CountOccurrences(string haystack, string needle)
{
    var count = 0;
    var index = 0;
    while ((index = haystack.IndexOf(needle, index, StringComparison.Ordinal)) >= 0)
    {
        count++;
        index += needle.Length;
    }

    return count;
}

var removed = ScriptTag.Remove(migrated);
Check("suppression complete", !removed.Contains(ScriptTag.Tag, StringComparison.Ordinal) && !removed.Contains("carousel-layout.js", StringComparison.Ordinal));
Check("suppression idempotente", ScriptTag.Remove(removed) == removed);

const string noAnchor = "<html><div>x</div>";
Check("sans </body> ni </head> : inchange", ScriptTag.Apply(noAnchor) == noAnchor);
Check("repli sur </head>", ScriptTag.Apply("<html><head><meta></head>").Contains(ScriptTag.Tag, StringComparison.Ordinal));
Check("html minifie", ScriptTag.Apply("<body>x</body>").Contains(ScriptTag.Tag, StringComparison.Ordinal));

// Cohabitation avec les autres plugins : chacun insere sa propre balise dans le meme
// index.html. La notre doit s'ajouter sans jamais toucher aux leurs, et disparaitre
// seule quand on la retire.
const string foreign = "<script plugin=\"AutrePlugin\" src=\"/AutrePlugin/script.js\"></script>";
var shared = html.Replace("</body>", foreign + "</body>", StringComparison.Ordinal);

var withBoth = ScriptTag.Apply(shared);
Console.WriteLine();
Check("la balise d'un autre plugin est preservee a l'insertion",
    withBoth.Contains(foreign, StringComparison.Ordinal) && withBoth.Contains(ScriptTag.Tag, StringComparison.Ordinal));
Check("insertion idempotente en presence d'un autre plugin", ScriptTag.Apply(withBoth) == withBoth);

var onlyForeign = ScriptTag.Remove(withBoth);
Check("le retrait n'emporte que la notre",
    onlyForeign.Contains(foreign, StringComparison.Ordinal) && !onlyForeign.Contains(ScriptTag.Tag, StringComparison.Ordinal));

// Regroupement des variantes de studios. Sans cela, la rangee affiche « Warner Bros. »,
// « Warner Bros. Pictures » et « Warner Bros. Animation » comme trois studios distincts.
string Key(string name) => StudioNameNormalizer.Normalize(name);

void Same(string a, string b) => Check($"« {a} » et « {b} » regroupes", Key(a) == Key(b) && Key(a).Length > 0);
void Distinct(string a, string b) => Check($"« {a} » et « {b} » distincts", Key(a) != Key(b));

Console.WriteLine();
Same("Warner Bros.", "Warner Bros");
Same("Warner Bros. Pictures", "Warner Bros. Animation");
Same("Twentieth Century Fox Film Corporation", "Twentieth Century Fox");
Same("Studio Ghibli", "STUDIO GHIBLI");
Same("Gaumont", "Gaumont Distribution");
Same("Canal+", "Canal +");
Same("Légendaire Films", "Legendaire Films");
Same("Netflix", "Netflix International Pictures");

Distinct("Warner Bros.", "Universal Pictures");
Distinct("Columbia Pictures", "Sony Pictures");
Distinct("Studio Ghibli", "Studio Canal");

// Un nom entierement compose de mots generiques ne doit pas produire une cle vide,
// sinon des societes sans rapport se retrouveraient fusionnees.
Check("« Studio » garde une cle non vide", Key("Studio") == "studio");
Check("« Films » garde une cle non vide", Key("Films") == "films");
Distinct("Studio", "Films");
Check("nom vide : cle vide", Key("").Length == 0 && Key("   ").Length == 0 && Key(null) .Length == 0);
Check("ponctuation seule : cle vide", Key("---").Length == 0);


// ---------------------------------------------------------------------------
// Comptage des catalogues.
//
// Ces tests existent parce que les decomptes de Jellyfin ne sont pas utilisables :
// dans BaseItemRepository.GetItemValues (v10.11.11), l'ItemCounts attache a chaque
// studio ou genre vient d'un itemCountQuery non correle a la ligne courante, donc
// identique pour toutes les entrees. Le comptage est refait ici, et verifie ici.
// ---------------------------------------------------------------------------

var filmotheque = Guid.NewGuid();
var jeunesse = Guid.NewGuid();

CatalogCounter NewStudioCounter() => new(StudioNameNormalizer.Normalize, StringComparer.Ordinal);
CatalogCounter NewGenreCounter() => new(name => name, StringComparer.OrdinalIgnoreCase);

// Les variantes d'un meme studio se regroupent et leurs titres s'additionnent.
var studios = NewStudioCounter();
studios.Add("Warner Bros.", filmotheque);
studios.Add("Warner Bros. Pictures", filmotheque);
studios.Add("Warner Bros. Animation", jeunesse);
studios.Add("Universal Pictures", filmotheque);

var warner = studios.Buckets[StudioNameNormalizer.Normalize("Warner Bros.")];
Check("STUDIOS: les trois variantes Warner comptent pour 3 titres", warner.Total == 3);
Check("STUDIOS: Universal reste distinct", studios.Buckets[StudioNameNormalizer.Normalize("Universal Pictures")].Total == 1);
Check("STUDIOS: deux groupes seulement", studios.Buckets.Count == 2);

// La ventilation par bibliotheque est ce qui permet le filtrage par droits.
Check("STUDIOS: 2 titres Warner en filmotheque", warner.ByLibrary[filmotheque] == 2);
Check("STUDIOS: 1 titre Warner en jeunesse", warner.ByLibrary[jeunesse] == 1);

// B2 : un utilisateur qui ne voit que la jeunesse ne compte que ce qu'il peut ouvrir. Le filtre
// est celui de la production, CatalogVisibility.Count, sur la ventilation du decompte.
int CountIn(CatalogCount bucket, IReadOnlyCollection<Guid> ids) =>
    CatalogVisibility.Count(
        new CatalogEntry { Name = "B2", ItemCount = bucket.Total, CountsByLibrary = new Dictionary<Guid, int>(bucket.ByLibrary) },
        ids);

Check("B2: vu de la jeunesse seule, Warner vaut 1", CountIn(warner, new[] { jeunesse }) == 1);
Check("B2: vu des deux bibliotheques, Warner vaut 3", CountIn(warner, new[] { filmotheque, jeunesse }) == 3);
Check("B2: sans aucune bibliotheque visible, Warner disparait", CountIn(warner, Array.Empty<Guid>()) == 0);
Check("B2: Universal est invisible depuis la jeunesse", CountIn(studios.Buckets[StudioNameNormalizer.Normalize("Universal Pictures")], new[] { jeunesse }) == 0);

// Synopsis Seerr : la langue vient du client, la memoire ne doit pas grossir sans limite.
var overviewCache = new BoundedCache<string?>(TimeSpan.FromHours(1), 100);
var cacheNow = new DateTime(2026, 11, 22, 12, 0, 0, DateTimeKind.Utc);
for (var i = 0; i < 10000; i++)
{
    overviewCache.Set("movie:1|l" + i, "x", cacheNow);
}

Check("CACHE: 10000 cles distinctes, la memoire reste au plafond", overviewCache.Count <= 100);
Check("CACHE: une entree gardee est servie", overviewCache.TryGet("movie:1|l0", cacheNow, out _));
Check("CACHE: une cle refusee faute de place n'est pas servie", !overviewCache.TryGet("movie:1|l9999", cacheNow, out _));
Check("CACHE: une entree expiree n'est pas servie", !overviewCache.TryGet("movie:1|l0", cacheNow.AddHours(2), out _));
overviewCache.Set("movie:2|fr", "y", cacheNow.AddHours(2));
Check("CACHE: les entrees expirees liberent la place", overviewCache.TryGet("movie:2|fr", cacheNow.AddHours(2), out _) && overviewCache.Count < 100);
// Temoin : le dictionnaire d'avant le correctif, sans plafond, atteignait 10000 entrees.
var unbounded = new System.Collections.Concurrent.ConcurrentDictionary<string, string>();
for (var i = 0; i < 10000; i++)
{
    unbounded["movie:1|l" + i] = "x";
}

Check("CACHE: temoin, sans plafond la memoire atteint 10000", unbounded.Count == 10000);

// Les genres se regroupent a la casse pres, et s'additionnent aussi (regression A2).
var genres = NewGenreCounter();
genres.Add("Science-Fiction", filmotheque);
genres.Add("science-fiction", filmotheque);
genres.Add("SCIENCE-FICTION", jeunesse);
genres.Add("Comédie", filmotheque);

Check("GENRES: les trois graphies comptent pour 3 titres", genres.Buckets["Science-Fiction"].Total == 3);
Check("GENRES: un seul groupe pour les trois graphies", genres.Buckets.Count == 2);
Check("GENRES: la ventilation suit aussi", genres.Buckets["science-fiction"].ByLibrary[jeunesse] == 1);

// Un nom vide ou reduit a rien par le normaliseur ne cree pas de groupe fourre-tout.
var ignore = NewStudioCounter();
ignore.Add(null, filmotheque);
ignore.Add("   ", filmotheque);
ignore.Add("---", filmotheque);
Check("COMPTAGE: noms vides ou sans lettre ignores", ignore.Buckets.Count == 0);

// Les espaces autour d'un nom ne creent pas une variante distincte.
var trimmed = NewGenreCounter();
trimmed.Add("Action", filmotheque);
trimmed.Add("  Action  ", filmotheque);
Check("COMPTAGE: espaces de bord ignores", trimmed.Buckets.Count == 1 && trimmed.Buckets["Action"].ByVariant.Count == 1);

// Un titre aux deux libelles d'un meme studio (ou d'un meme genre, a la casse pres) ne compte
// qu'une fois : le total, la ventilation par bibliotheque et le seuil en dependent.
var doublons = NewStudioCounter();
doublons.AddTitle(new[] { "Walt Disney Pictures", "Walt Disney Animation Studios" }, filmotheque);
doublons.AddTitle(new[] { "Walt Disney Pictures" }, jeunesse);
Check("COMPTAGE: deux libelles du meme studio sur un titre comptent une fois", doublons.Buckets["walt disney"].Total == 2);
Check("COMPTAGE: la ventilation ne double pas non plus", doublons.Buckets["walt disney"].ByLibrary[filmotheque] == 1 && doublons.Buckets["walt disney"].ByLibrary[jeunesse] == 1);
var genresDoubles = NewGenreCounter();
genresDoubles.AddTitle(new[] { "Action", "action", "Comédie" }, filmotheque);
Check("COMPTAGE: deux graphies d'un meme genre sur un titre comptent une fois", genresDoubles.Buckets["Action"].Total == 1 && genresDoubles.Buckets["Comédie"].Total == 1);

// ---------------------------------------------------------------------------
// Choix de la variante affichee.
//
// La rangee affiche des logos : une variante illustree doit l'emporter sur une
// variante mieux fournie, sinon un studio apparait comme un simple libelle au
// milieu d'images.
// ---------------------------------------------------------------------------

var sansLogo = new CatalogRepresentative(Guid.NewGuid(), "Warner Bros. Pictures", HasLogo: false, VariantCount: 40);
Check("VARIANTE: une variante avec logo bat une variante sans, meme moins fournie", sansLogo.IsBeatenBy(hasLogo: true, variantCount: 1));

var avecLogo = new CatalogRepresentative(Guid.NewGuid(), "Warner Bros.", HasLogo: true, VariantCount: 5);
Check("VARIANTE: une variante sans logo ne detrone pas une variante illustree", !avecLogo.IsBeatenBy(hasLogo: false, variantCount: 900));
Check("VARIANTE: a logo egal, la mieux fournie l'emporte", avecLogo.IsBeatenBy(hasLogo: true, variantCount: 6));
Check("VARIANTE: a logo egal, la moins fournie ne l'emporte pas", !avecLogo.IsBeatenBy(hasLogo: true, variantCount: 4));
Check("VARIANTE: a egalite parfaite, la premiere reste", !avecLogo.IsBeatenBy(hasLogo: true, variantCount: 5));


// ---------------------------------------------------------------------------
// Classement du Top du serveur.
//
// Le plafond par utilisateur, le decompte de spectateurs distincts et l'ordre de
// departage n'etaient couverts par aucun test alors qu'ils portent la fonction
// principale du plugin.
// ---------------------------------------------------------------------------

var alice = Guid.NewGuid();
var bob = Guid.NewGuid();
var carol = Guid.NewGuid();

var dune = Guid.NewGuid();
var matrix = Guid.NewGuid();

TopListCandidate Play(Guid item, string name, Guid user, int plays, DateTime? last = null)
    => new(item, name, 2021, null, null, user, plays, last);

// Le plafond borne la contribution au score, mais TotalPlays garde la valeur brute.
var capped = new TopListAccumulator(playCap: 3);
capped.Add(Play(dune, "Dune", alice, 10));
var duneRank = capped.Rank(10).Single();
Check("TOP: le plafond borne le score a 3", Math.Abs(duneRank.Score - 3) < 0.001);
Check("TOP: TotalPlays conserve les 10 lectures reelles", duneRank.TotalPlays == 10);

// Le Top mondial affichait deux fois la meme serie, a deux rangs consecutifs. Une liste
// « tendances » est recalculee en continu par TMDB : entre la requete de la page 1 et celle
// de la page 2, elle s'est reordonnee, et un titre qui a recule d'un rang reapparait sur la
// page suivante. Sans deduplication, il entre deux fois dans le classement.
var page1 = TrendingKey.For("12345", isMovie: false, "Rick et Morty", 2013);
var page2 = TrendingKey.For("12345", isMovie: false, "Rick et Morty", 2013);
Check("DOUBLON: le meme titre revu sur une autre page donne la MEME cle",
    page1 == page2);

// TMDB numerote films et series independamment : l'identifiant 42 designe deux oeuvres
// differentes selon le type. Les confondre masquerait un titre legitime.
Check("DOUBLON: meme identifiant, type different -> deux cles distinctes",
    TrendingKey.For("42", isMovie: true, "Ambigu", 2020)
        != TrendingKey.For("42", isMovie: false, "Ambigu", 2020));

// Sans identifiant, la cle retombe sur le nom normalise et l'annee.
Check("DOUBLON: sans identifiant, la casse et les espaces ne separent pas",
    TrendingKey.For(null, false, "  Rick ET Morty  ", 2013)
        == TrendingKey.For("", false, "rick et morty", 2013));
Check("DOUBLON: sans identifiant, deux annees differentes restent distinctes",
    TrendingKey.For(null, true, "Dune", 1984) != TrendingKey.For(null, true, "Dune", 2021));
Check("DOUBLON: une annee absente ne fusionne pas avec une annee connue",
    TrendingKey.For(null, true, "Dune", null) != TrendingKey.For(null, true, "Dune", 2021));

// Le filtrage lui-meme : cinq titres dont deux doublons doivent en laisser trois.
var flux = new[]
{
    ("1", false, "Rick et Morty", (int?)2013),
    ("2", false, "Severance", (int?)2022),
    ("1", false, "Rick et Morty", (int?)2013),
    (null, true, "Dune", (int?)2021),
    (null, true, "dune", (int?)2021)
};
var vus = new HashSet<string>(StringComparer.Ordinal);
var retenus = flux.Where(t => vus.Add(TrendingKey.For(t.Item1, t.Item2, t.Item3, t.Item4))).Count();
Check("DOUBLON: cinq titres dont deux repetitions en laissent trois", retenus == 3);

// Jellyfin ecrit ses dates en UTC mais EF Core sur SQLite les relit en Unspecified.
// `ToUniversalTime()` les traiterait alors comme LOCALES et les decalerait du fuseau du
// serveur : une lecture de 1 h du matin a Paris ressortait a 23 h la veille, donc un jour
// plus tot, ce qui deplace la frontiere de la fenetre d'observation.
var brute = new DateTime(2026, 3, 1, 1, 0, 0, DateTimeKind.Unspecified);
var ramenee = PlaybackDate.AsUtc(brute);
Check("FUSEAU: une date non qualifiee est lue comme de l UTC, sans decalage",
    ramenee.Kind == DateTimeKind.Utc && ramenee.Hour == 1 && ramenee.Day == 1);

var deja = new DateTime(2026, 3, 1, 1, 0, 0, DateTimeKind.Utc);
Check("FUSEAU: une date deja en UTC n est pas touchee",
    PlaybackDate.AsUtc(deja) == deja);

var locale = new DateTime(2026, 3, 1, 1, 0, 0, DateTimeKind.Local);
Check("FUSEAU: une date locale est bien convertie",
    PlaybackDate.AsUtc(locale) == locale.ToUniversalTime()
        && PlaybackDate.AsUtc(locale).Kind == DateTimeKind.Utc);

// Un plafond nul ou negatif signifie « pas de plafond ».
var uncapped = new TopListAccumulator(playCap: 0);
uncapped.Add(Play(dune, "Dune", alice, 10));
Check("TOP: un plafond nul ne borne rien", Math.Abs(uncapped.Rank(10).Single().Score - 10) < 0.001);

// Trois spectateurs a une lecture battent un seul spectateur qui revoit en boucle.
var audience = new TopListAccumulator(playCap: 3);
audience.Add(Play(dune, "Dune", alice, 1));
audience.Add(Play(dune, "Dune", bob, 1));
audience.Add(Play(dune, "Dune", carol, 1));
audience.Add(Play(matrix, "Matrix", alice, 99));
var ranked = audience.Rank(10);
Check("TOP: trois spectateurs comptent 3 comme un seul plafonne a 3", Math.Abs(ranked[0].Score - ranked[1].Score) < 0.001);
Check("TOP: a score egal, le plus partage passe devant", ranked[0].ItemId == dune);
Check("TOP: 3 spectateurs distincts sur Dune", ranked[0].DistinctViewers == 3);
Check("TOP: 1 seul spectateur sur Matrix", ranked[1].DistinctViewers == 1);

// Une SERIE recoit le score de chacun de ses episodes, chaque episode etant un element
// distinct. Le plafond doit porter sur la contribution totale de l'utilisateur au titre,
// sinon un seul binge-watcher place n'importe quelle serie en tete.
var serie = Guid.NewGuid();
var binge = new TopListAccumulator(playCap: 3);
for (var ep = 0; ep < 24; ep++)
{
    binge.Add(Play(serie, "Serie", alice, 1));
}

binge.Add(Play(dune, "Dune", alice, 1));
binge.Add(Play(dune, "Dune", bob, 1));
binge.Add(Play(dune, "Dune", carol, 1));
var bingeRank = binge.Rank(10);
Check("TOP: 24 episodes d'un seul compte plafonnent a 3, comme un film",
    Math.Abs(bingeRank.Single(r => r.ItemId == serie).Score - 3) < 0.001);
Check("TOP: trois spectateurs d'un film valent le binge d'une serie",
    Math.Abs(bingeRank.Single(r => r.ItemId == dune).Score - 3) < 0.001);
Check("TOP: les 24 lectures restent visibles dans TotalPlays",
    bingeRank.Single(r => r.ItemId == serie).TotalPlays == 24);

// Deux comptes qui suivent la meme serie doivent la faire monter, eux.
var partage = new TopListAccumulator(playCap: 3);
for (var ep = 0; ep < 24; ep++)
{
    partage.Add(Play(serie, "Serie", alice, 1));
    partage.Add(Play(serie, "Serie", bob, 1));
}

Check("TOP: deux spectateurs sur une serie valent deux fois le plafond",
    Math.Abs(partage.Rank(10).Single().Score - 6) < 0.001);

// Un meme compte qui rejoue ne gonfle pas le nombre de spectateurs.
var repeat = new TopListAccumulator(playCap: 10);
repeat.Add(Play(dune, "Dune", alice, 2));
repeat.Add(Play(dune, "Dune", alice, 3));
var repeated = repeat.Rank(10).Single();
Check("TOP: un compte qui revient reste 1 spectateur", repeated.DistinctViewers == 1);
Check("TOP: ses lectures s'additionnent quand meme", repeated.TotalPlays == 5);

// A score et audience egaux, la lecture la plus recente departage.
var ancien = new DateTime(2020, 1, 1, 0, 0, 0, DateTimeKind.Utc);
var recent = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
var tie = new TopListAccumulator(playCap: 3);
tie.Add(Play(dune, "Dune", alice, 1, ancien));
tie.Add(Play(matrix, "Matrix", bob, 1, recent));
Check("TOP: a egalite, le plus recemment lu passe devant", tie.Rank(10)[0].ItemId == matrix);

// La date retenue est la plus recente de tous les comptes.
var dates = new TopListAccumulator(playCap: 3);
dates.Add(Play(dune, "Dune", alice, 1, recent));
dates.Add(Play(dune, "Dune", bob, 1, ancien));
Check("TOP: la derniere lecture est celle du compte le plus recent", dates.Rank(10).Single().LastPlayedUtc == recent);

// Les rangs sont contigus et commencent a 1 ; la taille demandee est respectee.
var many = new TopListAccumulator(playCap: 3);
for (var i = 0; i < 25; i++)
{
    many.Add(Play(Guid.NewGuid(), "Titre " + i, alice, 25 - i));
}

var top5 = many.Rank(5);
Check("TOP: la taille demandee est respectee", top5.Count == 5);
Check("TOP: les rangs vont de 1 a 5", top5.Select(r => r.Rank).SequenceEqual(new[] { 1, 2, 3, 4, 5 }));
Check("TOP: les scores decroissent", top5.Zip(top5.Skip(1)).All(p => p.First.Score >= p.Second.Score));

// Une lecture a zero ou un identifiant vide n'entre pas au classement.
var noise = new TopListAccumulator(playCap: 3);
noise.Add(Play(dune, "Dune", alice, 0));
noise.Add(Play(Guid.Empty, "Fantome", alice, 5));
Check("TOP: zero lecture et identifiant vide sont ignores", noise.DistinctItems == 0 && noise.Rank(10).Count == 0);


// ---------------------------------------------------------------------------
// Proxy d'affiches.
//
// Le nom de fichier vient du client : c'est la seule entree non authentifiee du
// plugin. Il ne doit jamais pouvoir designer autre chose qu'une affiche TMDB.
// ---------------------------------------------------------------------------

Check("PROXY: une affiche TMDB est relayee",
    PosterProxy.ToLocalUrl("https://image.tmdb.org/t/p/w342/abc123.jpg") == "MediaCarousel/Poster/abc123.jpg");
Check("PROXY: l'adresse relayee est relative, pour suivre le chemin de base du serveur",
    !PosterProxy.ToLocalUrl("https://image.tmdb.org/t/p/w342/abc123.jpg")!.StartsWith('/'));
Check("PROXY: l'adresse distante est reconstruite chez TMDB",
    PosterProxy.BuildRemoteUrl("abc123.jpg") == "https://image.tmdb.org/t/p/w342/abc123.jpg");

// Ce que le plugin ne sait pas relayer passe tel quel : mieux vaut une affiche
// chargee depuis sa source qu'une vignette vide.
Check("PROXY: une adresse etrangere passe inchangee",
    PosterProxy.ToLocalUrl("https://exemple.test/x.jpg") == "https://exemple.test/x.jpg");
Check("PROXY: null reste null", PosterProxy.ToLocalUrl(null) is null);

// Validation du nom recu du client.
Check("PROXY: nom simple accepte", PosterProxy.IsValidFileName("abc123.jpg"));
Check("PROXY: png et webp acceptes", PosterProxy.IsValidFileName("a.png") && PosterProxy.IsValidFileName("a.webp"));
Check("PROXY: remontee de chemin refusee", !PosterProxy.IsValidFileName("../../etc/passwd"));
Check("PROXY: remontee deguisee refusee", !PosterProxy.IsValidFileName("..%2Fsecret.jpg"));
Check("PROXY: separateur refuse", !PosterProxy.IsValidFileName("sous/dossier.jpg"));
Check("PROXY: antislash refuse", !PosterProxy.IsValidFileName("sous\\dossier.jpg"));
Check("PROXY: chemin absolu refuse", !PosterProxy.IsValidFileName("/etc/passwd.jpg"));
Check("PROXY: extension inattendue refusee", !PosterProxy.IsValidFileName("charge.exe"));
Check("PROXY: extension absente refusee", !PosterProxy.IsValidFileName("abc123"));
Check("PROXY: chaine de requete refusee", !PosterProxy.IsValidFileName("abc.jpg?x=1"));
Check("PROXY: nom vide refuse", !PosterProxy.IsValidFileName("") && !PosterProxy.IsValidFileName(null));
Check("PROXY: nom demesure refuse", !PosterProxy.IsValidFileName(new string('a', 200) + ".jpg"));

// Une URL qui n'est pas chez TMDB ne doit pas produire de nom de fichier relayable,
// meme si elle se termine par un nom valide.
Check("PROXY: un hote etranger ne produit aucun nom",
    !PosterProxy.TryGetFileName("https://mechant.test/t/p/w342/abc123.jpg", out _));
Check("PROXY: un hote qui imite le prefixe est refuse",
    !PosterProxy.TryGetFileName("https://image.tmdb.org.mechant.test/t/p/w342/abc.jpg", out _));

// ----------------------------------------------------------------------------
// Preferences par compte : validation de ce qui vient du client, puis fusion.
// ----------------------------------------------------------------------------

Check("PREFS: des preferences vides valent aucune preference",
    UserPreferenceRules.Sanitize(new UserRowPreferences()) is null);
Check("PREFS: null reste null", UserPreferenceRules.Sanitize(null) is null);

// D35 / D36 : le panneau n'envoie que ce que le compte a change ; le reste garde son choix.
var enregistre = new UserRowPreferences { ShowStudioRow = false, HighlightColor = "#112233", RankNumberScale = 80 };
var fusion = UserPreferenceRules.Merge(enregistre, new UserRowPreferences { ShowLocalRow = false, Merge = true });
Check("FUSION: une rangée masquée que le panneau ne propose plus garde son masquage (D35)",
    fusion.ShowStudioRow == false);
Check("FUSION: une couleur et une taille non touchées gardent leur valeur (D36)",
    fusion.HighlightColor == "#112233" && fusion.RankNumberScale == 80);
Check("FUSION: la rangée modifiée est prise", fusion.ShowLocalRow == false);
var rallumee = UserPreferenceRules.Merge(enregistre, new UserRowPreferences { ShowStudioRow = true, Merge = true });
Check("FUSION: une rangée recochée redevient « suit le serveur » (rien d'enregistré à vrai)",
    rallumee.ShowStudioRow is null);
var recolore = UserPreferenceRules.Merge(enregistre, new UserRowPreferences { HighlightColor = "#445566", Merge = true });
Check("FUSION: un choix modifié remplace l'ancien", recolore.HighlightColor == "#445566" && recolore.RankNumberScale == 80);
Check("FUSION: sans rien d'enregistré, seul le changement est retenu",
    UserPreferenceRules.Sanitize(UserPreferenceRules.Merge(null, new UserRowPreferences { Merge = true, RankRowScale = 90 }))?.HighlightColor is null);
Check("FUSION: rien de modifié ni d'enregistré donne des choix vides",
    UserPreferenceRules.Sanitize(UserPreferenceRules.Merge(null, new UserRowPreferences { Merge = true })) is null);
Check("FUSION: Merge n'est jamais enregistré",
    UserPreferenceRules.Sanitize(new UserRowPreferences { Merge = true, HighlightColor = "#112233" })?.Merge is null);

// La couleur part dans une feuille de styles construite par concatenation.
Check("PREFS: une couleur valide est conservee",
    UserPreferenceRules.Sanitize(new UserRowPreferences { HighlightColor = "#ABCDEF" })?.HighlightColor == "#ABCDEF");
Check("PREFS: une couleur qui ferme la regle est ecartee",
    UserPreferenceRules.Sanitize(new UserRowPreferences { HighlightColor = "red;} body{display:none} .x{color:red" }) is null);
Check("PREFS: une couleur sans diese est ecartee",
    UserPreferenceRules.Sanitize(new UserRowPreferences { HighlightColor = "775BF4" }) is null);

// L'ordre pilote des selecteurs : seuls les identifiants connus passent.
Check("PREFS: un identifiant inconnu est ecarte",
    UserPreferenceRules.Sanitize(new UserRowPreferences { RowOrder = "local,inconnue,genres" })?.RowOrder == "local,genres");
Check("PREFS: un doublon est ecarte",
    UserPreferenceRules.Sanitize(new UserRowPreferences { RowOrder = "local,local,genres" })?.RowOrder == "local,genres");
Check("PREFS: les sections natives sont acceptees",
    UserPreferenceRules.Sanitize(new UserRowPreferences { RowOrder = "native:nextup,local" })?.RowOrder == "native:nextup,local");
Check("PREFS: un ordre entierement inconnu ne laisse rien",
    UserPreferenceRules.Sanitize(new UserRowPreferences { RowOrder = "aaa,bbb" }) is null);

// L'echelle a les bornes du rendu, 40 a 100 : au-dela, rien ne changerait a l'ecran.
Check("PREFS: une echelle demesuree est ramenee au plafond du rendu",
    UserPreferenceRules.Sanitize(new UserRowPreferences { RankNumberScale = 9000 })?.RankNumberScale == 100);
Check("PREFS: une echelle negative est ecartee",
    UserPreferenceRules.Sanitize(new UserRowPreferences { RankNumberScale = -5 }) is null);
// 25 est ce qu'enregistrait le panneau jusqu'en 3.14.1, sans que personne l'ait choisi :
// relevee a 40, elle figerait un chiffre reduit ; ecartee, le compte suit le serveur.
Check("PREFS: 25, la valeur du curseur defectueux, est ecartee",
    UserPreferenceRules.Sanitize(new UserRowPreferences { RankNumberScale = 25 }) is null);
Check("PREFS: le plancher du rendu est accepte",
    UserPreferenceRules.Sanitize(new UserRowPreferences { RankNumberScale = 40 })?.RankNumberScale == 40);

// La fusion : null ne doit RIEN ecraser, sinon un compte cesserait de suivre le serveur
// pour des reglages auxquels il n'a jamais touche.
var serveur = new ClientOptionsDto
{
    EnableHomeRows = true,
    ShowLocalRow = true,
    ShowGenreRows = true,
    HighlightColor = "#775BF4",
    RowOrder = "local,genres",
    RankNumberScale = 100
};

UserPreferenceRules.Apply(serveur, null);
Check("PREFS: aucune preference ne change rien",
    serveur.ShowLocalRow && serveur.HighlightColor == "#775BF4");

UserPreferenceRules.Apply(serveur, new UserRowPreferences { ShowGenreRows = false });
Check("PREFS: un choix explicite l'emporte", !serveur.ShowGenreRows);
Check("PREFS: le reste continue de suivre le serveur",
    serveur.ShowLocalRow && serveur.RowOrder == "local,genres" && serveur.RankNumberScale == 100);

UserPreferenceRules.Apply(serveur, new UserRowPreferences { HighlightColor = "#000000", RankNumberScale = 55 });
Check("PREFS: couleur et echelle sont reprises",
    serveur.HighlightColor == "#000000" && serveur.RankNumberScale == 55);

// AUDIT 2026-10-24 — une rangee coupee par l'administrateur n'est plus recalculee : un compte
// qui la rallumait recevait son dernier classement, fige.
var coupee = new ClientOptionsDto { EnableHomeRows = true, ShowLocalRow = true, ShowGlobalRow = false };
UserPreferenceRules.Apply(coupee, new UserRowPreferences { ShowGlobalRow = true, ShowLocalRow = false });
Check("PREFS: un compte ne rallume pas une rangee coupee par l'administrateur", !coupee.ShowGlobalRow);
Check("PREFS: mais il peut masquer une rangee affichee", !coupee.ShowLocalRow);
Check("PREFS: le panneau connait les rangees du serveur, avant les choix du compte",
    coupee.ServerRows.SequenceEqual(new[] { "ShowLocalRow" }));
// Un ordre enregistre AVANT que l'administrateur range les sections de Jellyfin n'en cite
// aucune : le script les renvoyait toutes sous les rangees.
string? Ordre(bool gere, string serveurOrdre, string compte)
{
    var options = new ClientOptionsDto { ManageNativeSections = gere, RowOrder = serveurOrdre };
    return UserPreferenceRules.Apply(options, new UserRowPreferences { RowOrder = compte }).RowOrder;
}

const string RangeAdmin = "native:resume,native:nextup,local,global,alltime,because,native:latestmedia";
Check("ORDRE: les sections de Jellyfin gardent la place du serveur",
    Ordre(true, RangeAdmin, "because,local,global") == "native:resume,native:nextup,because,local,global,native:latestmedia");
Check("ORDRE: une rangee du compte absente du serveur est conservee",
    Ordre(true, "native:resume,local", "genres,local") == "native:resume,genres,local");
Check("ORDRE: un compte qui place les sections garde son ordre",
    Ordre(true, RangeAdmin, "local,native:resume") == "local,native:resume");
Check("ORDRE: sans gestion des sections, l'ordre du compte passe tel quel",
    Ordre(false, RangeAdmin, "global,local") == "global,local");

// Taille des rangees classees : affiche et chiffre ensemble, de 70 a 120 %.
int? Taille(int? valeur) => UserPreferenceRules.Sanitize(
    new UserRowPreferences { ShowLocalRow = true, RankRowScale = valeur })?.RankRowScale;
Check("TAILLE: une valeur dans les bornes est conservee", Taille(80) == 80 && Taille(120) == 120);
Check("TAILLE: au-dela, ramenee a 120", Taille(300) == 120);
Check("TAILLE: sous 70, ecartee", Taille(10) is null);
Check("TAILLE: seule, elle suffit a faire une preference",
    UserPreferenceRules.Sanitize(new UserRowPreferences { RankRowScale = 80 }) is not null);
var tailles = new ClientOptionsDto();
Check("TAILLE: 100 par defaut", tailles.RankRowScale == 100);
UserPreferenceRules.Apply(tailles, new UserRowPreferences { RankRowScale = 80 });
Check("TAILLE: le choix du compte l'emporte", tailles.RankRowScale == 80);

var accueilCoupe = new ClientOptionsDto { EnableHomeRows = false };
UserPreferenceRules.Apply(accueilCoupe, new UserRowPreferences { EnableHomeRows = true });
Check("PREFS: rangees coupees sur tout le serveur, un compte ne les rallume pas", !accueilCoupe.EnableHomeRows);

// Le fichier des preferences peut porter une valeur enregistree sous les anciennes bornes.
var avecAncienneEchelle = new ClientOptionsDto { RankNumberScale = 100 };
UserPreferenceRules.Apply(avecAncienneEchelle, new UserRowPreferences { RankNumberScale = 25 });
Check("PREFS: un 25 deja enregistre n'est plus applique, le serveur reprend la main",
    avecAncienneEchelle.RankNumberScale == 100);
UserPreferenceRules.Apply(avecAncienneEchelle, new UserRowPreferences { RankNumberScale = 150 });
Check("PREFS: un 150 deja enregistre est ramene au plafond du rendu",
    avecAncienneEchelle.RankNumberScale == 100);

// DELAI — constate a l'audit du 2026-10-24 : une source muette deux fois de suite levait une
// annulation, prise pour un arret demande ; tout le recalcul s'arretait sans rien noter.
var essaisSource = 0;
var relances = 0;
Exception? echecDelai = null;
try
{
    await TrendingFetch.WithRetryAsync<int>(
        async token => { essaisSource++; await Task.Delay(Timeout.Infinite, token); return 0; },
        TimeSpan.FromMilliseconds(50), TimeSpan.FromMilliseconds(1), _ => relances++, CancellationToken.None);
}
catch (Exception ex)
{
    echecDelai = ex;
}
Check("DELAI: deux delais depasses deviennent un echec ordinaire, pas un arret",
    echecDelai is TimeoutException && echecDelai is not OperationCanceledException);
Check("DELAI: deux essais, une seule relance", essaisSource == 2 && relances == 1);

var reponseApresRelance = await TrendingFetch.WithRetryAsync(
    async token =>
    {
        if (++essaisSource == 3)
        {
            await Task.Delay(Timeout.Infinite, token);
        }

        return 42;
    },
    TimeSpan.FromMilliseconds(50), TimeSpan.FromMilliseconds(1), null, CancellationToken.None);
Check("DELAI: un premier delai depasse puis une reponse, la reponse est rendue", reponseApresRelance == 42);

using var arretDemande = new CancellationTokenSource();
arretDemande.Cancel();
Exception? echecArret = null;
try
{
    await TrendingFetch.WithRetryAsync<int>(
        async token => { await Task.Delay(Timeout.Infinite, token); return 0; },
        TimeSpan.FromSeconds(5), TimeSpan.FromMilliseconds(1), null, arretDemande.Token);
}
catch (Exception ex)
{
    echecArret = ex;
}
Check("DELAI: un arret demande reste un arret", echecArret is OperationCanceledException);

// Un 401/403/404 donne la meme reponse trois secondes plus tard ; un 429 annonce son attente.
var essais401 = 0;
Exception? echec401 = null;
try
{
    await TrendingFetch.WithRetryAsync<int>(
        _ => { essais401++; throw new TrendingHttpException(System.Net.HttpStatusCode.Unauthorized, null); },
        TimeSpan.FromSeconds(5), TimeSpan.FromMilliseconds(1), null, CancellationToken.None);
}
catch (Exception ex)
{
    echec401 = ex;
}
Check("RETRY: un 401 n'est pas relance", essais401 == 1 && echec401 is TrendingHttpException);
foreach (var code in new[] { System.Net.HttpStatusCode.Forbidden, System.Net.HttpStatusCode.NotFound })
{
    var essaisCode = 0;
    try
    {
        await TrendingFetch.WithRetryAsync<int>(
            _ => { essaisCode++; throw new TrendingHttpException(code, null); },
            TimeSpan.FromSeconds(5), TimeSpan.FromMilliseconds(1), null, CancellationToken.None);
    }
    catch (TrendingHttpException)
    {
    }

    Check("RETRY: un " + (int)code + " n'est pas relance", essaisCode == 1);
}

var essais500 = 0;
try
{
    await TrendingFetch.WithRetryAsync<int>(
        _ => { essais500++; throw new TrendingHttpException(System.Net.HttpStatusCode.BadGateway, null); },
        TimeSpan.FromSeconds(5), TimeSpan.FromMilliseconds(1), null, CancellationToken.None);
}
catch (TrendingHttpException)
{
}

Check("RETRY: un 502 est relance une fois", essais500 == 2);
var quota = new TrendingHttpException(System.Net.HttpStatusCode.TooManyRequests, TimeSpan.FromSeconds(10));
Check("RETRY: Retry-After plus long que le delai par defaut est respecte",
    TrendingFetch.DelayFor(quota, TimeSpan.FromSeconds(3)) == TimeSpan.FromSeconds(10));
Check("RETRY: Retry-After plus court laisse le delai par defaut",
    TrendingFetch.DelayFor(quota, TimeSpan.FromSeconds(20)) == TimeSpan.FromSeconds(20));
Check("RETRY: Retry-After est plafonne",
    TrendingFetch.DelayFor(new TrendingHttpException(System.Net.HttpStatusCode.TooManyRequests, TimeSpan.FromHours(1)), TimeSpan.FromSeconds(3)) == TrendingFetch.MaxRetryAfter);
using (var reponse429 = new System.Net.Http.HttpResponseMessage(System.Net.HttpStatusCode.TooManyRequests))
{
    reponse429.Headers.RetryAfter = new System.Net.Http.Headers.RetryConditionHeaderValue(TimeSpan.FromSeconds(7));
    TrendingHttpException? lue = null;
    try
    {
        TrendingFetch.EnsureSuccess(reponse429);
    }
    catch (TrendingHttpException ex)
    {
        lue = ex;
    }

    Check("RETRY: EnsureSuccess lit le Retry-After d'un 429", lue?.RetryAfter == TimeSpan.FromSeconds(7));
}

// Fiche d'un titre absent : synopsis, langue, liens.
Check("FICHE: le synopsis est lu", SeerrRules.ReadOverview("{\"overview\":\"  Un film.  \"}") == "Un film.");
Check("FICHE: un synopsis vide est absent", SeerrRules.ReadOverview("{\"overview\":\"  \"}") is null);
Check("FICHE: un synopsis absent est absent", SeerrRules.ReadOverview("{\"title\":\"x\"}") is null);
Check("FICHE: un synopsis qui n'est pas du texte est absent", SeerrRules.ReadOverview("{\"overview\":12}") is null);
var longSynopsis = SeerrRules.ReadOverview("{\"overview\":\"" + new string('a', 5000) + "\"}");
Check("FICHE: le synopsis est borne", longSynopsis is not null && longSynopsis.Length <= SeerrRules.MaxOverviewLength + 1 && longSynopsis.EndsWith('…'));
Check("FICHE: langue fr acceptee", SeerrRules.NormalizeLanguage("fr") == "fr");
Check("FICHE: langue pt-BR acceptee", SeerrRules.NormalizeLanguage("pt-BR") == "pt-BR");
Check("FICHE: langue avec injection refusee", SeerrRules.NormalizeLanguage("fr&x=1") is null);
Check("FICHE: langue vide refusee", SeerrRules.NormalizeLanguage("") is null && SeerrRules.NormalizeLanguage(null) is null);
Check("FICHE: langue en majuscules refusee", SeerrRules.NormalizeLanguage("FR") is null);
Check("FICHE: lien Seerr d'un film", SeerrRules.PublicTitleUrl("https://seerr.example.com/", "movie", 603) == "https://seerr.example.com/movie/603");
Check("FICHE: lien Seerr d'une serie", SeerrRules.PublicTitleUrl("https://seerr.example.com", "tv", 1399) == "https://seerr.example.com/tv/1399");
Check("FICHE: sans adresse publique, pas de lien Seerr", SeerrRules.PublicTitleUrl("", "movie", 603) is null);
Check("FICHE: adresse publique non http, pas de lien Seerr", SeerrRules.PublicTitleUrl("javascript:alert(1)", "movie", 603) is null);
Check("FICHE: type inconnu, pas de lien Seerr", SeerrRules.PublicTitleUrl("https://seerr.example.com", "person", 603) is null);
Check("FICHE: lien TMDB d'un film", SeerrRules.TmdbTitleUrl("movie", 603) == "https://www.themoviedb.org/movie/603");
Check("FICHE: identifiant invalide, pas de lien TMDB", SeerrRules.TmdbTitleUrl("tv", 0) is null);



Check("VIDE: TMDB sans prochaines sorties de series, le vide est normal", TrendingFetch.EmptyIsExpected(true, true, true));
Check("VIDE: une liste de tendances vide est une panne", !TrendingFetch.EmptyIsExpected(true, false, true));
Check("VIDE: des films a venir absents est une panne", !TrendingFetch.EmptyIsExpected(true, true, false));
Check("VIDE: Trakt vide est une panne", !TrendingFetch.EmptyIsExpected(false, true, true));

// LANGUE — reprise des metadonnees de Jellyfin depuis la 4.5.0 : plus de champ a saisir.
Check("LANGUE: la langue et le pays de Jellyfin donnent fr-FR", MetadataLanguage.Resolve("fr", "FR", "en-US") == "fr-FR");
Check("LANGUE: une forme complete est gardee telle quelle", MetadataLanguage.Resolve("pt-BR", "FR", null) == "pt-BR");
Check("LANGUE: sans pays, la langue seule", MetadataLanguage.Resolve("de", "", null) == "de");
Check("LANGUE: sans langue chez Jellyfin, l'ancien reglage du plugin", MetadataLanguage.Resolve(null, "FR", "it-IT") == "it-IT");
Check("LANGUE: sans rien, l'anglais", MetadataLanguage.Resolve(" ", null, "") == "en-US");

// SEERR — les demandes suivent le Top mondial : eteint, ou limite aux titres presents, rien a demander.
Check("SEERR: demandes proposees avec le Top mondial et ses titres absents", SeerrRules.RequestsApply(true, true, false));
Check("SEERR: Top mondial eteint, plus de demandes", !SeerrRules.RequestsApply(true, false, false));
Check("SEERR: titres presents seulement, plus de demandes", !SeerrRules.RequestsApply(true, true, true));
Check("SEERR: case decochee, plus de demandes", !SeerrRules.RequestsApply(false, true, false));

// SEERR — association des comptes, etats calques sur Jellyfin Enhanced, choix des saisons.
var jellyfinId = Guid.Parse("22ae9f6f-970a-4447-a5f7-02ae3fbeb896");
Check("SEERR: l'identifiant Jellyfin perd ses tirets, comme Seerr l'enregistre",
    SeerrRules.NormalizeJellyfinUserId(jellyfinId) == "22ae9f6f970a4447a5f702ae3fbeb896");
const string comptesSeerr = """
    {"pageInfo":{"results":3},"results":[
      {"id":1,"jellyfinUserId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
      {"id":2,"displayName":"compte local, sans lien Jellyfin"},
      {"id":7,"jellyfinUserId":"22AE9F6F970A4447A5F702AE3FBEB896"}]}
    """;
Check("SEERR: le compte lie est retrouve, casse ignoree",
    SeerrRules.FindSeerrAccount(comptesSeerr, jellyfinId)?.Id == 7);
Check("SEERR: un identifiant enregistre avec ses tirets est retrouve aussi",
    SeerrRules.FindSeerrAccount("""{"results":[{"id":9,"jellyfinUserId":"22ae9f6f-970a-4447-a5f7-02ae3fbeb896"}]}""", jellyfinId)?.Id == 9);
Check("SEERR: un compte absent de Seerr ne correspond a personne",
    SeerrRules.FindSeerrAccount(comptesSeerr, Guid.Parse("11111111-2222-3333-4444-555555555555")) is null);
Check("SEERR: une reponse sans liste de comptes ne correspond a personne",
    SeerrRules.FindSeerrAccount("""{"message":"Unauthorized"}""", jellyfinId) is null);

// Films : les etats de seerr-status.js.
string Film(string mediaInfo) => SeerrRules.ReadState("{\"id\":27205" + mediaInfo + "}", "movie");
Check("SEERR: un film que Seerr n'a jamais vu se demande", Film("") == "request");
Check("SEERR: un film en attente attend l'approbation", Film(""","mediaInfo":{"status":2}""") == "pending");
Check("SEERR: un film approuve sans telechargement est « Demande »",
    Film(""","mediaInfo":{"status":3,"downloadStatus":[]}""") == "requested");
Check("SEERR: un film qui se telecharge est « Traitement »",
    Film(""","mediaInfo":{"status":3,"downloadStatus":[{"size":10}]}""") == "processing");
Check("SEERR: partiellement disponible, disponible, bloque",
    Film(""","mediaInfo":{"status":4}""") == "partial" && Film(""","mediaInfo":{"status":5}""") == "available"
    && Film(""","mediaInfo":{"status":6}""") == "blocked");
Check("SEERR: un film supprime redevient demandable", Film(""","mediaInfo":{"status":7}""") == "request");

// Series : l'etat d'ensemble, puis sa deduction depuis les saisons.
string Serie(string mediaInfo) => SeerrRules.ReadState("{\"id\":1399" + mediaInfo + "}", "tv");
string Saisons(bool speciaux, params (int N, int S)[] saisons) => SeerrRules.ReadState("{\"id\":1399,\"mediaInfo\":{\"status\":1,\"seasons\":["
    + string.Join(",", saisons.Select(s => "{\"seasonNumber\":" + s.N + ",\"status\":" + s.S + "}")) + "]}}", "tv", speciaux);
Check("SEERR: une serie inconnue se demande", Serie("") == "request");
Check("SEERR: sans detail des saisons, une serie en attente reste « En attente d'approbation »",
    Serie(""","mediaInfo":{"status":2}""") == "pending");
Check("SEERR: sans detail des saisons, une serie en cours laisse demander les autres",
    Serie(""","mediaInfo":{"status":3}""") == "request");
Check("SEERR: sans detail des saisons, partiellement disponible propose « Demander manquant »",
    Serie(""","mediaInfo":{"status":4}""") == "request-missing");
Check("SEERR: toutes les saisons disponibles : « Disponible »", Saisons(false, (1, 5), (2, 5)) == "available");
Check("SEERR: des speciaux jamais demandes gardent la serie demandable, si Seerr les accepte",
    Saisons(true, (0, 1), (1, 5), (2, 5)) == "request-more" && Saisons(false, (0, 1), (1, 5), (2, 5)) == "available");
Check("SEERR: une saison disponible et une absente : « Demander manquant »", Saisons(false, (1, 5), (2, 1)) == "request-missing");
Check("SEERR: une saison demandee et une absente : « Demander »", Saisons(false, (1, 2), (2, 1)) == "request");
Check("SEERR: tout est demande et en attente : plus « Demander », mais « En attente d'approbation »",
    Saisons(false, (1, 2), (2, 2)) == "pending");
Check("SEERR: tout est demande, une saison approuvee : « Demande »", Saisons(false, (1, 2), (2, 3)) == "requested");
Check("SEERR: rien a demander, une partie disponible : « Partiellement disponible »",
    Saisons(false, (1, 5), (2, 3)) == "partial");
Check("SEERR: toutes les saisons bloquees : « Bloque »", Saisons(false, (1, 6), (2, 6)) == "blocked");
Check("SEERR: les speciaux seuls ne decident de rien", Saisons(true, (0, 5)) == "request");

// Choix des saisons.
const string serieDetaillee = """
    {"id":1399,"seasons":[
      {"seasonNumber":0,"name":"Specials","episodeCount":14,"airDate":"2010-12-05"},
      {"seasonNumber":1,"name":"Saison 1","episodeCount":10,"airDate":"2011-04-17"},
      {"seasonNumber":2,"name":"2","episodeCount":10,"airDate":"2012-04-01"},
      {"seasonNumber":3,"name":"","episodeCount":10,"airDate":null},
      {"seasonNumber":4,"name":"Saison 4","episodeCount":0},
      {"seasonNumber":5,"name":"Saison 5","episodeCount":10},
      {"seasonNumber":6,"name":"Saison 6","episodeCount":10}],
     "mediaInfo":{"status":4,
      "seasons":[{"seasonNumber":1,"status":5},{"seasonNumber":2,"status":3}],
      "requests":[
        {"status":1,"seasons":[{"seasonNumber":3,"status":1}]},
        {"status":3,"seasons":[{"seasonNumber":5,"status":3}]}],
      "downloadStatus":[{"episode":{"seasonNumber":2}}]}}
    """;
var sansSpeciaux = SeerrRules.ReadSeasons(serieDetaillee, includeSpecials: false);
var avecSpeciaux = SeerrRules.ReadSeasons(serieDetaillee, includeSpecials: true);
SeerrSeason Saison(int n) => sansSpeciaux.First(s => s.Number == n);
Check("SEERR: sans episodes, une saison n'est pas proposee ; les speciaux seulement si Seerr les accepte",
    string.Join(",", sansSpeciaux.Select(s => s.Number)) == "1,2,3,5,6"
    && string.Join(",", avecSpeciaux.Select(s => s.Number)) == "0,1,2,3,5,6");
Check("SEERR: une saison disponible ne se redemande pas", Saison(1).State == "available" && !Saison(1).Requestable);
Check("SEERR: une saison qui se telecharge est « Traitement »", Saison(2).State == "processing" && !Saison(2).Requestable);
Check("SEERR: une saison qui attend son approbation n'est plus demandable",
    Saison(3).State == "requested" && !Saison(3).Requestable);
Check("SEERR: une demande refusee laisse la saison demandable", Saison(5).State == "not-requested" && Saison(5).Requestable);
Check("SEERR: un nom qui n'est qu'un numero est laisse au client", Saison(1).Name == "Saison 1" && Saison(2).Name is null && Saison(3).Name is null);
Check("SEERR: l'annee vient de la premiere diffusion", Saison(1).Year == "2011" && Saison(3).Year is null);
Check("SEERR: le nombre d'episodes est transmis", Saison(6).Episodes == 10);

Check("SEERR: les reglages de Seerr sont lus", SeerrRules.ReadRequestSettings(
    """{"apiKey":"secret","partialRequestsEnabled":true,"enableSpecialEpisodes":true}""") == (true, true));
Check("SEERR: un reglage absent vaut faux", SeerrRules.ReadRequestSettings("""{"applicationTitle":"Seerr"}""") == (false, false));

Check("SEERR: les saisons demandees sont dedoublonnees et triees",
    string.Join(",", SeerrRules.NormalizeSeasons(new[] { 3, 1, 3, 2 })!) == "1,2,3");
Check("SEERR: une liste vide, negative ou demesuree est refusee",
    SeerrRules.NormalizeSeasons(Array.Empty<int>()) is null && SeerrRules.NormalizeSeasons(new[] { -1 }) is null
    && SeerrRules.NormalizeSeasons(Enumerable.Range(1, 201)) is null && SeerrRules.NormalizeSeasons(null) is null);

Check("SEERR: un film se demande sans saisons",
    SeerrRules.BuildRequestBody("movie", 27205) == """{"mediaType":"movie","mediaId":27205}""");
Check("SEERR: une serie se demande saison par saison, comme la fenetre de Jellyfin Enhanced",
    SeerrRules.BuildRequestBody("tv", 1399, new[] { 1, 2 }) == """{"mediaType":"tv","mediaId":1399,"seasons":[1,2]}""");
// Options avancees : serveurs, profils, dossiers, et le choix qu'on laisse passer.
const string serveursSonarr = """
    [{"id":0,"name":"Sonarr","is4k":false,"isDefault":true,"activeProfileId":4,"activeDirectory":"/series"},
     {"id":1,"name":"Sonarr 4K","is4k":true,"isDefault":true,"activeProfileId":7,"activeDirectory":"/series-4k"},
     {"name":"sans identifiant"}]
    """;
var lusServeurs = SeerrRules.ReadServers(serveursSonarr);
Check("SEERR: les serveurs sont lus, un serveur sans identifiant ecarte",
    lusServeurs.Count == 2 && lusServeurs[0].Name == "Sonarr" && lusServeurs[0].IsDefault && !lusServeurs[0].Is4k
    && lusServeurs[0].ActiveProfileId == 4 && lusServeurs[0].ActiveDirectory == "/series" && lusServeurs[1].Is4k);
var (profilsLus, dossiersLus) = SeerrRules.ReadServerDetails("""
    {"server":{"id":0},"profiles":[{"id":4,"name":"HD-1080p"},{"id":6,"name":"Ultra-HD"}],
     "rootFolders":[{"id":1,"path":"/series","freeSpace":4376499000000},{"id":2,"path":"/series2"}]}
    """);
Check("SEERR: le detail d'un serveur donne ses profils et ses dossiers, espace libre compris",
    profilsLus.Count == 2 && profilsLus[0].Name == "HD-1080p" && dossiersLus.Count == 2
    && dossiersLus[0].FreeSpace == 4376499000000 && dossiersLus[1].FreeSpace is null);
var detailles = new[]
{
    lusServeurs[0] with { Profiles = profilsLus, Folders = dossiersLus },
    lusServeurs[1] with { Profiles = new[] { new SeerrProfile(7, "4K") }, Folders = new[] { new SeerrFolder("/series-4k", null) } }
};
Check("SEERR: un choix publie par Seerr passe",
    SeerrRules.IsAllowedChoice(detailles, new SeerrChoice(0, 6, "/series2")));
Check("SEERR: un dossier invente ne passe pas — il finirait chez Sonarr",
    !SeerrRules.IsAllowedChoice(detailles, new SeerrChoice(0, 4, "C:/Windows")));
Check("SEERR: le profil d'un autre serveur ne passe pas",
    !SeerrRules.IsAllowedChoice(detailles, new SeerrChoice(0, 7, "/series")));
Check("SEERR: un serveur inconnu ne passe pas",
    !SeerrRules.IsAllowedChoice(detailles, new SeerrChoice(9, 4, "/series")));
Check("SEERR: les series vont a Sonarr, les films a Radarr",
    SeerrRules.ServiceFor("tv") == "sonarr" && SeerrRules.ServiceFor("movie") == "radarr");
Check("SEERR: le choix accompagne la demande",
    SeerrRules.BuildRequestBody("tv", 1399, new[] { 1 }, new SeerrChoice(0, 6, "/series2"))
        == """{"mediaType":"tv","mediaId":1399,"seasons":[1],"serverId":0,"profileId":6,"rootFolder":"/series2"}""");

Check("SEERR: seuls movie et tv sont des types de media",
    SeerrRules.IsMediaType("movie") && SeerrRules.IsMediaType("tv")
    && !SeerrRules.IsMediaType("Movie") && !SeerrRules.IsMediaType("series") && !SeerrRules.IsMediaType(null));
Check("SEERR: l'adresse perd sa barre finale",
    SeerrRules.NormalizeBaseUrl(" http://seerr.local:5055/ ") == "http://seerr.local:5055");
Check("SEERR: seules les adresses http et https sont acceptees",
    SeerrRules.NormalizeBaseUrl("ftp://seerr") is null && SeerrRules.NormalizeBaseUrl("javascript:alert(1)") is null
    && SeerrRules.NormalizeBaseUrl("") is null && SeerrRules.NormalizeBaseUrl(null) is null);

// ---------------------------------------------------------------------------
// Rapprochement du Top mondial sans recalcul : un titre demande qui arrive dans la
// bibliotheque passe « present », un titre supprime redevient absent.
// ---------------------------------------------------------------------------
var arrive = Guid.NewGuid();
var dejaPresent = Guid.NewGuid();
var calcul = TopListSnapshot.Restore(TopListKind.Global, "Tmdb", new[]
{
    new TopListEntry { Rank = 1, ItemId = dejaPresent, Name = "Present", TmdbId = "1", MediaType = "movie" },
    new TopListEntry { Rank = 2, Name = "Demande", TmdbId = "2", MediaType = "tv", PosterUrl = "p.jpg" },
    new TopListEntry { Rank = 3, Name = "Ancien", TmdbId = "3" }
}, new DateTime(2026, 9, 28, 18, 20, 0, DateTimeKind.Utc));

var biblio = new Dictionary<string, Guid> { ["movie:1"] = dejaPresent, ["tv:2"] = arrive, ["movie:3"] = Guid.NewGuid() };
Guid Resoudre(TrendingTitle t) => biblio.TryGetValue((t.IsMovie ? "movie:" : "tv:") + t.TmdbId, out var id) ? id : Guid.Empty;

var rapproche = GlobalTopRematch.Apply(calcul, Resoudre);
Check("REMATCH: le titre demande arrive dans la bibliotheque et passe present",
    rapproche is not null && rapproche.Entries[1].ItemId == arrive);
Check("REMATCH: rang, affiche et type sont conserves",
    rapproche is not null && rapproche.Entries[1].Rank == 2 && rapproche.Entries[1].PosterUrl == "p.jpg"
    && rapproche.Entries[1].MediaType == "tv");
Check("REMATCH: la date reste celle du calcul, la tuile ne pretend pas a un recalcul",
    rapproche is not null && rapproche.GeneratedUtc == calcul.GeneratedUtc && rapproche.Kind == TopListKind.Global);
Check("REMATCH: une entree calculee avant les types attend le recalcul",
    rapproche is not null && rapproche.Entries[2].ItemId == Guid.Empty);
Check("REMATCH: rien de change, rien a publier", GlobalTopRematch.Apply(rapproche!, Resoudre) is null);

biblio.Remove("movie:1");
var retire = GlobalTopRematch.Apply(rapproche!, Resoudre);
Check("REMATCH: un titre supprime de la bibliotheque redevient absent",
    retire is not null && retire.Entries[0].ItemId == Guid.Empty);

biblio["movie:9"] = arrive;
var doublon = GlobalTopRematch.Apply(TopListSnapshot.Restore(TopListKind.Global, "Tmdb", new[]
{
    new TopListEntry { Rank = 1, Name = "Film", TmdbId = "9", MediaType = "movie" },
    new TopListEntry { Rank = 2, Name = "Film bis", TmdbId = "9", MediaType = "movie" }
}, DateTime.UtcNow), Resoudre);
Check("REMATCH: deux entrees ne montrent jamais la meme affiche",
    doublon is not null && doublon.Entries[0].ItemId == arrive && doublon.Entries[1].ItemId == Guid.Empty);

Check("REMATCH: cles surveillees par type et par IMDb",
    string.Join(",", GlobalTopRematch.KeysFor("tv", "2", "tt123")) == "tv:2,imdb:tt123"
    && !GlobalTopRematch.KeysFor("movie", null, " ").Any());

// ---------------------------------------------------------------------------
// Passage d'une rangee melee a deux rangees separees : constate en prod le 2026-09-28, la
// case cochee faisait disparaitre le Top mondial jusqu'au recalcul suivant.
// ---------------------------------------------------------------------------
var stock = new Dictionary<TopListKind, TopListSnapshot>
{
    [TopListKind.Global] = new(TopListKind.Global, "Tmdb", new[]
    {
        new TopListEntry { Rank = 1, Name = "Serie A", MediaType = "tv", TmdbId = "1" },
        new TopListEntry { Rank = 2, Name = "Film A", MediaType = "movie", TmdbId = "2" },
        new TopListEntry { Rank = 3, Name = "Film B", MediaType = "movie", TmdbId = "3" }
    }),
    [TopListKind.GlobalMovies] = TopListSnapshot.Empty(TopListKind.GlobalMovies),
    [TopListKind.GlobalSeries] = TopListSnapshot.Empty(TopListKind.GlobalSeries)
};
TopListSnapshot Lire(TopListKind kind) => stock[kind];

var filmsTires = GlobalTopFallback.For(TopListKind.GlobalMovies, Lire);
Check("SECOURS: avant le recalcul, les films sont tires de la liste melee, renumerotes",
    string.Join(",", filmsTires.Entries.Select(e => e.Rank + e.Name)) == "1Film A,2Film B"
    && filmsTires.Kind == TopListKind.GlobalMovies);
Check("SECOURS: et les series de meme",
    string.Join(",", GlobalTopFallback.For(TopListKind.GlobalSeries, Lire).Entries.Select(e => e.Name)) == "Serie A");
Check("SECOURS: une liste deja calculee est servie telle quelle",
    ReferenceEquals(GlobalTopFallback.For(TopListKind.Global, Lire), stock[TopListKind.Global]));

// Titres du Top mondial deja dans la bibliotheque : on mesure les listes que l'accueil montre,
// sans additionner la liste melee et les listes separees (un reste du reglage precedent).
var dejaLa = new TopListEntry { Rank = 1, Name = "Present", MediaType = "movie", ItemId = Guid.NewGuid() };
var pasLa = new TopListEntry { Rank = 2, Name = "Absent", MediaType = "movie" };
var couverture = new Dictionary<TopListKind, TopListSnapshot>
{
    [TopListKind.Global] = new(TopListKind.Global, "Tmdb", new[] { dejaLa, pasLa, pasLa }),
    [TopListKind.GlobalMovies] = new(TopListKind.GlobalMovies, "Tmdb", new[] { dejaLa, pasLa }),
    [TopListKind.GlobalSeries] = new(TopListKind.GlobalSeries, "Tmdb", new[] { dejaLa })
};
Check("COUVERTURE: liste melee, ses titres seulement", GlobalTopCoverage.Measure(false, k => couverture[k]) == (1, 3));
Check("COUVERTURE: listes separees, films et series sans la melee", GlobalTopCoverage.Measure(true, k => couverture[k]) == (2, 3));
Check("COUVERTURE: listes separees pas encore calculees, la melee en attendant",
    GlobalTopCoverage.Measure(true, k => k == TopListKind.Global ? couverture[k] : TopListSnapshot.Empty(k)) == (1, 3));

stock[TopListKind.GlobalMovies] = filmsTires;
stock[TopListKind.Global] = TopListSnapshot.Empty(TopListKind.Global);
Check("SECOURS: au retour a la liste melee, elle est refaite des deux moities",
    GlobalTopFallback.For(TopListKind.Global, Lire).Entries.Count == 2);
Check("SECOURS: rien a tirer, la liste vide reste vide",
    GlobalTopFallback.For(TopListKind.GlobalSeries, Lire).Entries.Count == 0);

// Le recalcul relance par un enregistrement ne doit pas se relancer lui-meme : il ecrit
// les identifiants de ses collections dans la configuration.
var reglages = new System.Text.Json.Nodes.JsonObject
{
    ["GlobalTopSplitByType"] = false,
    ["GlobalCollectionId"] = "a"
};
var empreinte = SettingsSignature.Of(reglages);
reglages["GlobalCollectionId"] = "b";
Check("REGLAGES: les identifiants de collection ne comptent pas comme un changement",
    SettingsSignature.Of(reglages) == empreinte);
reglages["GlobalTopSplitByType"] = true;
Check("REGLAGES: cocher la case separee compte comme un changement",
    SettingsSignature.Of(reglages) != empreinte);

// Un reglage d'affichage (couleur, titres de rangee, Seerr) n'alimente aucun calcul : le
// modifier ne doit pas relancer un recalcul complet. Un reglage lu par un calcul, si.
var complets = new System.Text.Json.Nodes.JsonObject
{
    ["HighlightColor"] = "#775BF4",
    ["LocalRowTitle"] = "Top 10 sur ce serveur",
    ["SeerrUrl"] = "",
    ["RowOrder"] = "local,global",
    ["GlobalTopSize"] = 10,
    ["ExcludeChannelContent"] = true
};
var empreinteComplete = SettingsSignature.Of(complets);
var affichage = (System.Text.Json.Nodes.JsonObject)complets.DeepClone();
affichage["HighlightColor"] = "#FF0000";
affichage["LocalRowTitle"] = "Autre titre";
affichage["SeerrUrl"] = "http://seerr";
affichage["RowOrder"] = "global,local";
Check("REGLAGES: couleur, titres, ordre et Seerr ne relancent pas le recalcul",
    SettingsSignature.Of(affichage) == empreinteComplete);
var reglageCalcule = (System.Text.Json.Nodes.JsonObject)complets.DeepClone();
reglageCalcule["GlobalTopSize"] = 20;
Check("REGLAGES: la taille du Top mondial relance le recalcul",
    SettingsSignature.Of(reglageCalcule) != empreinteComplete);
var sansChaines = (System.Text.Json.Nodes.JsonObject)complets.DeepClone();
sansChaines["ExcludeChannelContent"] = false;
Check("REGLAGES: l'exclusion des chaines relance le recalcul",
    SettingsSignature.Of(sansChaines) != empreinteComplete);

// Purge du cache d'affiches : un fichier qui ne se supprime pas (verrouille, droits) ne doit pas
// arreter la purge des autres.
var dossierPurge = Path.Combine(Path.GetTempPath(), "mc-purge-" + Guid.NewGuid().ToString("N"));
Directory.CreateDirectory(dossierPurge);
foreach (var nom in new[] { "a.jpg", "b.jpg", "c.jpg" })
{
    var fichier = Path.Combine(dossierPurge, nom);
    File.WriteAllText(fichier, "x");
    File.SetLastAccessTimeUtc(fichier, DateTime.UtcNow.AddDays(-60));
}

var fichierRecent = Path.Combine(dossierPurge, "recent.jpg");
File.WriteAllText(fichierRecent, "x");
var purges = PosterCacheFile.PurgeOlderThan(
    dossierPurge,
    DateTime.UtcNow.AddDays(-30),
    f => { if (Path.GetFileName(f) == "a.jpg") { throw new IOException("verrouille"); } File.Delete(f); });
Check("PURGE: un fichier verrouille n'arrete pas la purge des suivants",
    purges == 2 && File.Exists(Path.Combine(dossierPurge, "a.jpg"))
    && !File.Exists(Path.Combine(dossierPurge, "b.jpg")) && !File.Exists(Path.Combine(dossierPurge, "c.jpg")));
Check("PURGE: un fichier recent est garde", File.Exists(fichierRecent));
Directory.Delete(dossierPurge, true);

// ---------------------------------------------------------------------------
// Top du serveur d'apres les vraies lectures (Playback Reporting). Les cas rejouent la
// prod du 2026-09-28 : un compte a 0 minute faisait gagner une voix, et 96 heures de
// visionnage ne pesaient pas plus que 25 minutes.
// ---------------------------------------------------------------------------
Guid Id(int n) => new Guid(n, 0, 0, new byte[8]);
var lundi = new DateTime(2026, 9, 21, 20, 0, 0);
var vues = new List<PlaybackView>
{
    // Mushoku : deux vrais spectateurs, et un compte qui n'a rien regarde.
    new(Id(1), Id(101), 1380, lundi), new(Id(1), Id(102), 1020, lundi), new(Id(1), Id(103), 0, lundi),
    // Rick et Morty : un seul spectateur, 96 heures.
    new(Id(2), Id(101), 345600, lundi),
    // Tempal : un seul spectateur, 25 minutes, mais plus recent.
    new(Id(3), Id(102), 1500, lundi.AddDays(3)),
    // Trois petites lectures de 2 minutes : 6 minutes en tout, le compte compte.
    new(Id(4), Id(104), 120, lundi), new(Id(4), Id(104), 120, lundi), new(Id(4), Id(104), 120, lundi),
    // Deux minutes seulement : personne ne l'a vraiment regarde.
    new(Id(5), Id(101), 120, lundi)
};
var reel = PlaybackTop.Rank(vues, 10);
Check("VRAIES LECTURES: un compte a 0 minute ne compte pas comme spectateur",
    reel.First(t => t.TitleId == Id(1)).Viewers == 2);
Check("VRAIES LECTURES: plusieurs courtes lectures s'additionnent, 6 min comptent",
    reel.Any(t => t.TitleId == Id(4) && t.Viewers == 1));
Check("VRAIES LECTURES: 2 minutes en tout ne font pas un spectateur, le titre disparait",
    reel.All(t => t.TitleId != Id(5)));
Check("VRAIES LECTURES: deux spectateurs passent devant un seul",
    reel[0].TitleId == Id(1));
Check("VRAIES LECTURES: entre spectateurs uniques, le temps passe departage, pas la recence",
    reel[1].TitleId == Id(2) && reel[2].TitleId == Id(3));
Check("VRAIES LECTURES: la taille est respectee", PlaybackTop.Rank(vues, 2).Count == 2);

// Chiffres de la page de reglages : la meme regle que le classement (5 minutes par compte
// et par titre), sur les memes lectures.
var activite = PlaybackTop.Summarize(vues);
Check("ACTIVITE: les comptes qui ont vraiment regarde, chacun une fois (3)", activite.Viewers == 3);
Check("ACTIVITE: un visionnage par compte et par titre, les courts et les nuls ecartes (5)", activite.Views == 5);
Check("ACTIVITE: le temps des seuls visionnages comptes", activite.Seconds == 349860);
Check("ACTIVITE: aucune lecture, aucun chiffre", PlaybackTop.Summarize(new List<PlaybackView>()) == new PlaybackActivity(0, 0, 0));

// Fichier remplace apres lecture : l'episode est retrouve par serie, saison et numero,
// lus dans le nom que Playback Reporting enregistre (noms releves sur la prod).
Check("NOMS: « One Piece - s23e25 - … » donne la serie, la saison et le numero",
    PlaybackNames.ParseEpisode("One Piece - s23e25 - Le désespoir envahit Elbaf") == new PlaybackEpisodeName("One Piece", 23, 25));
Check("NOMS: une serie dont le nom porte des tirets reste entiere",
    PlaybackNames.ParseEpisode("Re:ZERO -Starting Life in Another World- - s03e05 - Titre")
        == new PlaybackEpisodeName("Re:ZERO -Starting Life in Another World-", 3, 5));
Check("NOMS: un titre d'episode avec deux-points ne gene pas",
    PlaybackNames.ParseEpisode("The Mandalorian - s02e02 - Chapitre 10 : La passagère") == new PlaybackEpisodeName("The Mandalorian", 2, 2));
Check("NOMS: sans titre d'episode, en capitales",
    PlaybackNames.ParseEpisode("Lioness - S01E08") == new PlaybackEpisodeName("Lioness", 1, 8));
Check("NOMS: un nom de film n'est pas pris pour un episode",
    PlaybackNames.ParseEpisode("Transformers : Le Commencement") is null && PlaybackNames.ParseEpisode("") is null);

// ---------------------------------------------------------------------------
// Fichier des reglages. Rejoue la prod du 2026-09-29 : une ecriture tombee en panne en route
// avait deja vide le fichier, et Jellyfin remplace par les valeurs par defaut tout fichier
// qu'il n'arrive pas a lire. Tous les reglages etaient perdus.
// ---------------------------------------------------------------------------
var dossierReglages = Path.Combine(Path.GetTempPath(), "mc-reglages-" + Guid.NewGuid().ToString("N"));
var fichierReglages = Path.Combine(dossierReglages, "JellyfinCarouselPlugin.xml");

var absent = ConfigurationFile.Read<ReglagesDeTest>(fichierReglages, out var problemeAbsent);
Check("REGLAGES SURS: fichier absent, valeurs par defaut sans rien ecrire",
    absent.Titre == "defaut" && problemeAbsent is null && !File.Exists(fichierReglages));

ConfigurationFile.Write(fichierReglages, new ReglagesDeTest { Titre = "Top 10 des films", Taille = 20 });
var relu = ConfigurationFile.Read<ReglagesDeTest>(fichierReglages, out var problemeRelu);
Check("REGLAGES SURS: ce qui est ecrit se relit",
    relu.Titre == "Top 10 des films" && relu.Taille == 20 && problemeRelu is null);
Check("REGLAGES SURS: aucun fichier temporaire ne reste apres une ecriture",
    Directory.GetFiles(dossierReglages).Length == 1);

// Une ecriture qui tombe en panne en route laisse l'ancien fichier intact.
var avantPanne = File.ReadAllBytes(fichierReglages);
var panne = false;
try
{
    ConfigurationFile.Write(fichierReglages, new ReglagesPieges());
}
catch (InvalidOperationException)
{
    panne = true;
}

Check("REGLAGES SURS: une ecriture en panne laisse l'ancien fichier intact",
    panne && File.ReadAllBytes(fichierReglages).SequenceEqual(avantPanne));
Check("REGLAGES SURS: ni fichier temporaire apres la panne",
    Directory.GetFiles(dossierReglages).Length == 1);

// Temoin : ecrit comme Jellyfin (FileMode.Create), la meme panne perdait le fichier.
var temoin = Path.Combine(dossierReglages, "temoin.xml");
File.WriteAllBytes(temoin, avantPanne);
try
{
    using var fluxTemoin = new FileStream(temoin, FileMode.Create, FileAccess.Write);
    new XmlSerializer(typeof(ReglagesPieges)).Serialize(fluxTemoin, new ReglagesPieges());
}
catch (InvalidOperationException)
{
}

Check("REGLAGES SURS: temoin, l'ecriture de Jellyfin perdait le fichier sur la meme panne",
    !File.ReadAllBytes(temoin).SequenceEqual(avantPanne));
File.Delete(temoin);

// Le fichier vide que la prod a laisse : illisible, mais laisse tel quel.
File.WriteAllBytes(fichierReglages, Array.Empty<byte>());
var vide = ConfigurationFile.Read<ReglagesDeTest>(fichierReglages, out var problemeVide);
Check("REGLAGES SURS: fichier vide, valeurs par defaut et probleme signale",
    vide.Titre == "defaut" && problemeVide is not null);
Check("REGLAGES SURS: fichier vide, rien n'est reecrit", new FileInfo(fichierReglages).Length == 0);

var coupe = avantPanne.Take(avantPanne.Length / 2).ToArray();
File.WriteAllBytes(fichierReglages, coupe);
var tronque = ConfigurationFile.Read<ReglagesDeTest>(fichierReglages, out var problemeTronque);
Check("REGLAGES SURS: fichier coupe au milieu, valeurs par defaut et fichier laisse tel quel",
    tronque.Titre == "defaut" && problemeTronque is not null && File.ReadAllBytes(fichierReglages).SequenceEqual(coupe));

// Un fichier ecrit par Jellyfin lui-meme, celui de toutes les installations, se relit.
using (var fluxJellyfin = new FileStream(fichierReglages, FileMode.Create, FileAccess.Write))
using (var texte = new StreamWriter(fluxJellyfin, null, 1024, leaveOpen: true))
using (var xml = new XmlTextWriter(texte) { Formatting = Formatting.Indented })
{
    new XmlSerializer(typeof(ReglagesDeTest)).Serialize(xml, new ReglagesDeTest { Titre = "ecrit par Jellyfin", Taille = 7 });
}

var jellyfin = ConfigurationFile.Read<ReglagesDeTest>(fichierReglages, out var problemeJellyfin);
Check("REGLAGES SURS: un fichier ecrit par Jellyfin se relit",
    jellyfin.Titre == "ecrit par Jellyfin" && jellyfin.Taille == 7 && problemeJellyfin is null);

Directory.Delete(dossierReglages, recursive: true);

// ---------------------------------------------------------------------------
// Texte de la fiche de l'extension : francais sur un serveur en francais, anglais sinon
// (demande d'Elie le 2026-10-03).
// ---------------------------------------------------------------------------
Check("DESCRIPTION: un serveur en fr-FR lit le francais", PluginDescription.For("fr-FR") == PluginDescription.French);
Check("DESCRIPTION: toute variante du francais aussi (fr, FR-ca, fr_BE)",
    PluginDescription.For("fr") == PluginDescription.French
    && PluginDescription.For("FR-ca") == PluginDescription.French
    && PluginDescription.For("fr_BE") == PluginDescription.French);
Check("DESCRIPTION: l'anglais pour toute autre langue (en-US, de-DE, es)",
    PluginDescription.For("en-US") == PluginDescription.English
    && PluginDescription.For("de-DE") == PluginDescription.English
    && PluginDescription.For("es") == PluginDescription.English);
Check("DESCRIPTION: l'anglais sans langue connue, ni pour un code qui commence seulement par fr",
    PluginDescription.For(null) == PluginDescription.English
    && PluginDescription.For("") == PluginDescription.English
    && PluginDescription.For("fri") == PluginDescription.English);

// Taches planifiees : elles etaient en francais sur tous les serveurs (2026-12-26).
Check("TACHES: un serveur en francais lit les noms et descriptions en francais",
    TaskTexts.RefreshName("fr-FR") == "Recalcul des classements MediaCarousel"
    && TaskTexts.InjectionName("fr") == "Intégration de MediaCarousel à la page d'accueil"
    && TaskTexts.RefreshDescription("fr_BE").StartsWith("Recalcule ", StringComparison.Ordinal)
    && TaskTexts.InjectionDescription("FR-ca").StartsWith("Insère ", StringComparison.Ordinal));
Check("TACHES: l'anglais pour toute autre langue ou sans langue",
    TaskTexts.RefreshName("en-US") == "Refresh MediaCarousel rankings"
    && TaskTexts.InjectionName("de-DE") == "Add MediaCarousel to the home page"
    && TaskTexts.RefreshDescription(null).StartsWith("Rebuilds ", StringComparison.Ordinal)
    && TaskTexts.InjectionDescription("").StartsWith("Inserts ", StringComparison.Ordinal));

// AUDIT 2026-11 : corrections relevees par l'audit de la 4.5.1.
var bibA = Guid.NewGuid();
var bibB = Guid.NewGuid();
var portee = LibraryScope.Allowed(new[] { bibA, bibB, bibA, Guid.Empty }, new HashSet<Guid> { bibB });
Check("AUDIT: la portee des requetes retire les bibliotheques exclues", portee.Length == 1 && portee[0] == bibA);
Check("AUDIT: tout exclu donne une portee vide", LibraryScope.Allowed(new[] { bibA }, new HashSet<Guid> { bibA }).Length == 0);

// Un film d'une bibliotheque exclue restait classe : l'exclusion comparait l'identifiant de la
// bibliotheque a celui du dossier physique de l'element. Elle porte sur ses bibliotheques.
// Le branchement sur Jellyfin (GetCollectionFolders) n'est pas jouable ici : essaye sur serveur.
Check("EXCLUSION: un element d'une bibliotheque exclue est ecarte",
    LibraryScope.IsExcluded(new[] { bibB }, new HashSet<Guid> { bibB }));
Check("EXCLUSION: un element aussi present dans une bibliotheque gardee reste",
    !LibraryScope.IsExcluded(new[] { bibA, bibB }, new HashSet<Guid> { bibB }));
Check("EXCLUSION: un element sans bibliotheque n'est pas tenu pour exclu",
    !LibraryScope.IsExcluded(Array.Empty<Guid>(), new HashSet<Guid> { bibB }));

// Sans exclusion, le script interrogeait /Items sur tout le serveur : les titres des plugins de
// chaine entraient dans « Parce que tu as regarde » et les rangees de genre.
var bibs = new (Guid, string?)[] { (bibA, "movies"), (bibB, null) };
var pourScript = LibraryScope.ForClient(bibs, new HashSet<Guid>());
Check("CHAINES: sans exclusion, le script reste restreint aux bibliotheques", pourScript.SequenceEqual(new[] { bibA, bibB }));
Check("CHAINES: les exclusions s'appliquent toujours",
    LibraryScope.ForClient(bibs, new HashSet<Guid> { bibB }).SequenceEqual(new[] { bibA }));
var sansFilm = new[] { "music", "books", "playlists", "boxsets", "musicvideos", "photos" }
    .Select(kind => (Guid.NewGuid(), (string?)kind)).Append((bibA, "TvShows"));
Check("CHAINES: pas de requete vers une bibliotheque sans films ni series",
    LibraryScope.ForClient(sansFilm, new HashSet<Guid>()).SequenceEqual(new[] { bibA }));

Check("AUDIT: rallumer les rangees relance l'integration", ScriptTag.NeedsReintegration(false, true));
Check("AUDIT: couper les rangees relance l'integration", ScriptTag.NeedsReintegration(true, false));
Check("AUDIT: sans changement, pas de relance", !ScriptTag.NeedsReintegration(true, true));

// Regression EXG-009 : avec File Transformation, la transformation reste enregistree jusqu'au
// redemarrage et seul le rappel decide. Il inserait la balise sans lire l'interrupteur :
// couper les rangees ne retirait rien.
ScriptTag.BaseUrl = string.Empty;
var avecBalise = ScriptTag.Apply(html);
IndexHtmlTransformer.RowsEnabled = () => false;
Check("FT: rangees coupees, le rappel n'insere pas la balise",
    !IndexHtmlTransformer.InjectScript(new FileTransformationPayload { Contents = html }).Contains("media-carousel.js", StringComparison.Ordinal));
Check("FT: rangees coupees, le rappel retire une balise deja la",
    !IndexHtmlTransformer.InjectScript(new FileTransformationPayload { Contents = avecBalise }).Contains("media-carousel.js", StringComparison.Ordinal));
IndexHtmlTransformer.RowsEnabled = () => true;
Check("FT: rangees rallumees, le rappel insere la balise",
    IndexHtmlTransformer.InjectScript(new FileTransformationPayload { Contents = html }) == avecBalise);

// Regression : desinstalle sans File Transformation, le plugin laissait sa balise dans
// index.html, et chaque page demandait ensuite un script disparu (404).
var webTemp = Directory.CreateTempSubdirectory("mc-web-");
try
{
    var indexPath = Path.Combine(webTemp.FullName, "index.html");
    File.WriteAllText(indexPath, avecBalise);
    var reecrit = IndexHtmlFile.Uninstall(webTemp.FullName, webTemp.FullName);
    Check("DESINSTALLATION: la balise est retiree du disque",
        reecrit == indexPath && File.ReadAllText(indexPath) == html);
    Check("DESINSTALLATION: le rappel File Transformation n'insere plus rien",
        !IndexHtmlTransformer.InjectScript(new FileTransformationPayload { Contents = html }).Contains("media-carousel.js", StringComparison.Ordinal));
    Check("DESINSTALLATION: un second passage ne reecrit rien",
        IndexHtmlFile.Uninstall(webTemp.FullName, webTemp.FullName) is null && Directory.GetFiles(webTemp.FullName, "*.tmp").Length == 0);

    // Regression : la tache et la desinstallation reecrivaient index.html sans verrou, par le
    // meme fichier temporaire. Deux reecritures simultanees perdaient l'une des deux, ou
    // echouaient sur le deplacement du temporaire deja deplace par l'autre.
    File.WriteAllText(indexPath, string.Empty);
    var echecsConcurrents = 0;
    Parallel.For(0, 200, new ParallelOptions { MaxDegreeOfParallelism = 8 }, _ =>
    {
        try
        {
            IndexHtmlFile.Update(indexPath, contenu => contenu + "x");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Les deux exceptions que la tache et la desinstallation attrapent.
            Interlocked.Increment(ref echecsConcurrents);
        }
    });
    Check("CONCURRENCE: aucune reecriture simultanee n'echoue (" + echecsConcurrents + ")", echecsConcurrents == 0);
    Check("CONCURRENCE: aucune reecriture simultanee n'est perdue", File.ReadAllText(indexPath).Length == 200);
    Check("CONCURRENCE: aucun fichier temporaire ne reste", Directory.GetFiles(webTemp.FullName, "*.tmp").Length == 0);
}
finally
{
    webTemp.Delete(recursive: true);
    IndexHtmlTransformer.RowsEnabled = () => true;
}

Check("AUDIT: une collection renommee dans les reglages est renommee", CollectionNaming.NeedsRename("A", "B"));
Check("AUDIT: meme nom, pas de renommage", !CollectionNaming.NeedsRename("Top 10", " Top 10 "));
Check("AUDIT: nom vide, pas de renommage", !CollectionNaming.NeedsRename("Top 10", "  "));

Check("AUDIT: un compte restreint ne recoit aucun titre absent", !GlobalTopFallback.ShowsAbsentEntries(true));
Check("AUDIT: un compte sans restriction recoit les titres absents", GlobalTopFallback.ShowsAbsentEntries(false));

// Un compte limité à certaines bibliothèques ne voyait aucun titre absent (serveur réel, 2026-12-15) :
// HasContentRestrictions de Jellyfin compte aussi « toutes les bibliothèques » décoché.
Check("ABSENTS: un compte limite par bibliotheques seulement voit les titres absents",
    !GlobalTopFallback.HasContentFilters(false, 0, 0, 0));
Check("ABSENTS: un plafond de classification masque les titres absents", GlobalTopFallback.HasContentFilters(true, 0, 0, 0));
Check("ABSENTS: des etiquettes bloquees masquent les titres absents", GlobalTopFallback.HasContentFilters(false, 2, 0, 0));
Check("ABSENTS: des etiquettes autorisees masquent les titres absents", GlobalTopFallback.HasContentFilters(false, 0, 1, 0));
Check("ABSENTS: le blocage des non classes masque les titres absents", GlobalTopFallback.HasContentFilters(false, 0, 0, 3));

Check("AUDIT: le nom d'affiche est compare avec sa casse", !PosterProxy.IsSameFile("abc.jpg", "ABC.jpg"));
Check("AUDIT: le meme nom d'affiche est reconnu", PosterProxy.IsSameFile("abc.jpg", "abc.jpg"));

// VISIBILITE : `IsVisible` ne pese que la classification et les etiquettes, pas l'acces a la
// bibliotheque. Un compte limite a « Films » recevait les titres des autres bibliotheques
// (banc, suite `droits`, 2026-11-01). Les droits de Jellyfin ne se simulent pas hors serveur :
// ce controle porte sur le code, et refuse tout appel a `IsVisible(` hors commentaire.
var racine = new DirectoryInfo(AppContext.BaseDirectory);
while (racine is not null && !File.Exists(Path.Combine(racine.FullName, "JellyfinCarouselPlugin.csproj")))
{
    racine = racine.Parent;
}

var appelsIsVisible = new List<string>();
if (racine is not null)
{
    foreach (var dossier in new[] { "Api", "Services", "ScheduledTasks" })
    {
        foreach (var fichier in Directory.GetFiles(Path.Combine(racine.FullName, dossier), "*.cs"))
        {
            var lignes = File.ReadAllLines(fichier);
            for (var i = 0; i < lignes.Length; i++)
            {
                var code = lignes[i].TrimStart();
                if (!code.StartsWith("//", StringComparison.Ordinal)
                    && System.Text.RegularExpressions.Regex.IsMatch(code, @"\.IsVisible\("))
                {
                    appelsIsVisible.Add(Path.GetFileName(fichier) + ":" + (i + 1));
                }
            }
        }
    }
}

Check("VISIBILITE: sources du plugin trouvees", racine is not null);
Check("VISIBILITE: aucun IsVisible( (acces aux bibliotheques ignore) : " + string.Join(", ", appelsIsVisible), appelsIsVisible.Count == 0);

// INTEGRATION : l'interrupteur lu par le rappel File Transformation et par la tache ne se
// branche que dans le serveur. Sans la ligne de Plugin, la valeur par defaut (toujours vrai)
// ramenait EXG-009 sans qu'aucun test ne bouge ; et la tache, qui relisait les reglages
// elle-meme, remettait la balise sur le disque apres une desinstallation.
string CodeSansCommentaires(string relatif) => racine is null
    ? string.Empty
    : string.Join('\n', File.ReadAllLines(Path.Combine(racine.FullName, relatif))
        .Where(ligne => !ligne.TrimStart().StartsWith("//", StringComparison.Ordinal)));

var codePlugin = CodeSansCommentaires("Plugin.cs");
var codeTache = CodeSansCommentaires(Path.Combine("ScheduledTasks", "ScriptInjectionTask.cs"));
Check("INTEGRATION: Plugin branche l'interrupteur sur ses reglages",
    codePlugin.Contains("IndexHtmlTransformer.RowsEnabled = () => Configuration.EnableHomeRows;", StringComparison.Ordinal));
Check("INTEGRATION: la tache lit le meme interrupteur que le rappel",
    codeTache.Contains("IndexHtmlTransformer.RowsEnabled()", StringComparison.Ordinal)
    && !codeTache.Contains("EnableHomeRows", StringComparison.Ordinal));

// DROITS : audit du 2026-11-02. Le relais d'affiches est anonyme et le nom de fichier public
// chez TMDB : relayer un titre present repondait 200 a qui demandait si un titre en tendance
// est sur le serveur (GlobalTopLibraryOnly, actif par defaut, ne garde que ceux-la).
const string afficheTmdb = "https://image.tmdb.org/t/p/w500/abc123.jpg";
Check("DROITS: l'affiche d'un titre absent est relayee",
    PosterProxy.IsRelayed(new TopListEntry { PosterUrl = afficheTmdb }, "abc123.jpg"));
Check("DROITS: l'affiche d'un titre present n'est pas relayee",
    !PosterProxy.IsRelayed(new TopListEntry { ItemId = Guid.NewGuid(), PosterUrl = afficheTmdb }, "abc123.jpg"));
Check("DROITS: un autre nom n'est pas relaye",
    !PosterProxy.IsRelayed(new TopListEntry { PosterUrl = afficheTmdb }, "autre.jpg"));

// Catalogue agrege avant la ventilation : le total du serveur etait publie a tout compte,
// studio d'une bibliotheque interdite compris.
var bibliothequeVue = Guid.NewGuid();
var ancienneEntree = new CatalogEntry { Name = "Studio", ItemCount = 7 };
var ventilee = new CatalogEntry
{
    Name = "Studio",
    ItemCount = 7,
    CountsByLibrary = new Dictionary<Guid, int> { [bibliothequeVue] = 2, [Guid.NewGuid()] = 5 }
};
Check("DROITS: entree sans ventilation, compte filtre : rien",
    CatalogVisibility.Count(ancienneEntree, new[] { bibliothequeVue }) == 0);
Check("DROITS: entree sans ventilation, sans filtrage : total",
    CatalogVisibility.Count(ancienneEntree, null) == 7);
Check("DROITS: entree ventilee, compte filtre : ses bibliotheques seules",
    CatalogVisibility.Count(ventilee, new[] { bibliothequeVue }) == 2);

// D34 : une limite d'age ou une etiquette bloquee cache des titres dans une bibliotheque
// visible ; le total que voit le compte borne le decompte, et l'inconnu ne publie rien.
Check("DROITS: total du compte a zero (titres tous bloques) : l'entree disparait",
    CatalogVisibility.Limit(5, 0) == 0);
Check("DROITS: total du compte plus petit : il borne le decompte",
    CatalogVisibility.Limit(5, 2) == 2);
Check("DROITS: total du compte plus grand (autre bibliotheque exclue) : le decompte garde sa borne",
    CatalogVisibility.Limit(5, 40) == 5);
Check("DROITS: total inconnu : rien n'est publie",
    CatalogVisibility.Limit(5, null) == 0);
var codePrefs = CodeSansCommentaires(Path.Combine("Api", "UserPreferencesController.cs"));
Check("FUSION: la route fusionne avant de valider quand le client le demande",
    codePrefs.Contains("preferences?.Merge == true") && codePrefs.IndexOf("UserPreferenceRules.Merge", StringComparison.Ordinal)
        < codePrefs.IndexOf("UserPreferenceRules.Sanitize", StringComparison.Ordinal));
var codeCatalogue = CodeSansCommentaires(Path.Combine("Api", "CatalogController.cs"));
Check("DROITS: le catalogue borne le decompte d'un compte restreint par ce qu'il voit",
    codeCatalogue.Contains("CatalogVisibility.Limit(count, CountForAccount(restrictedUser, kind, entry.ItemId))"));

// Les routes Seerr suivent la regle du classement : aucun titre absent pour un compte
// restreint. Les droits ne se simulent pas hors serveur : le controle porte sur le code.
var codeSeerr = CodeSansCommentaires(Path.Combine("Api", "SeerrController.cs"));
Check("DROITS: Status refuse un compte restreint",
    System.Text.RegularExpressions.Regex.Matches(codeSeerr, @"if \(!ShowsAbsentTitles\(\)\)").Count == 1);
Check("DROITS: Seasons, Details, Request et Options refusent un compte restreint, avant le titre",
    System.Text.RegularExpressions.Regex.Matches(codeSeerr, @"SeerrRules\.RefusalStatus\(\s*ShowsAbsentTitles\(\)").Count == 4);

// Un recalcul annule apres la creation d'une collection garde son identifiant : l'ecriture
// est dans le finally, sinon le passage suivant recree une collection du meme nom.
var codeRecalculIds = CodeSansCommentaires(Path.Combine("Services", "TopListRefreshService.cs"));
var debutFinally = codeRecalculIds.IndexOf("finally", StringComparison.Ordinal);
var ecriture = codeRecalculIds.IndexOf("plugin.SaveCollectionIds(", StringComparison.Ordinal);
Check("COLLECTIONS: les identifiants sont enregistres dans le finally du recalcul",
    debutFinally >= 0 && ecriture > debutFinally && ecriture < codeRecalculIds.IndexOf("_gate.Release()", StringComparison.Ordinal));

// R3 : un Seerr muet n'est pas reinterroge a chaque titre pendant OfflineMemory.
var memoire = new OfflineMemory(TimeSpan.FromSeconds(45));
var t0 = new DateTime(2026, 11, 8, 12, 0, 0, DateTimeKind.Utc);
Check("HORS-LIGNE: rien de retenu au depart", !memoire.IsOffline("http://seerr", t0));
memoire.RecordFailure("http://seerr", t0);
Check("HORS-LIGNE: apres un echec, les lectures suivantes echouent aussitot", memoire.IsOffline("http://seerr", t0.AddSeconds(1)));
Check("HORS-LIGNE: le souvenir expire", !memoire.IsOffline("http://seerr", t0.AddSeconds(45)));
Check("HORS-LIGNE: une autre adresse repart de zero", !memoire.IsOffline("http://autre", t0.AddSeconds(1)));
memoire.Clear();
Check("HORS-LIGNE: une reponse efface le souvenir", !memoire.IsOffline("http://seerr", t0.AddSeconds(1)));

// LOT E 7 : une 500 sur un seul titre ne tient pas tout Seerr pour muet.
Check("HORS-LIGNE: sans reponse, 502, 503 et 504 sont retenus",
    OfflineMemory.Silences(null) && OfflineMemory.Silences(System.Net.HttpStatusCode.BadGateway)
    && OfflineMemory.Silences(System.Net.HttpStatusCode.ServiceUnavailable) && OfflineMemory.Silences(System.Net.HttpStatusCode.GatewayTimeout));
Check("HORS-LIGNE: une 500 ou une reponse ordinaire ne sont pas retenues",
    !OfflineMemory.Silences(System.Net.HttpStatusCode.InternalServerError) && !OfflineMemory.Silences(System.Net.HttpStatusCode.OK)
    && !OfflineMemory.Silences(System.Net.HttpStatusCode.NotFound));

// LOT E 9 : un recalcul annule ne passe pas pour reussi.
var santeAnnulee = new RefreshHealth();
santeAnnulee.BeginRun();
santeAnnulee.RecordCancellation();
santeAnnulee.EndRun();
Check("BILAN: un recalcul annule est marque",
    santeAnnulee.Snapshot().Report.Failures is [{ Code: "cancelled", SectionKey: "run" }]);
var codeAnnulation = CodeSansCommentaires(Path.Combine("Services", "TopListRefreshService.cs"));
Check("BILAN: le recalcul note son annulation", codeAnnulation.Contains("_health.RecordCancellation()", StringComparison.Ordinal));

// LOT E 4 et 5 : ces deux services dependent de Jellyfin, le controle porte sur leur texte.
var codeCollections = CodeSansCommentaires(Path.Combine("Services", "CollectionSynchronizer.cs"));
Check("COLLECTIONS: l ordre d affichage suit le classement, a la creation comme ensuite",
    System.Text.RegularExpressions.Regex.Matches(codeCollections, @"KeepRankOrderAsync\(").Count == 3
    && codeCollections.Contains("DisplayOrder = RankOrder", StringComparison.Ordinal));
// D48 : un classement devenu vide laissait l ancienne collection, visible de tous les comptes.
Check("COLLECTIONS: un classement vide vide la collection qui a du contenu", CollectionRules.ShouldClearWhenEmpty(true, 3));
Check("COLLECTIONS: rien a vider quand la collection est deja vide ou absente",
    !CollectionRules.ShouldClearWhenEmpty(true, 0) && !CollectionRules.ShouldClearWhenEmpty(false, 0)
    && !CollectionRules.ShouldClearWhenEmpty(false, 5));
Check("COLLECTIONS: la synchronisation d un classement vide passe par la regle, sans sortie anticipee",
    codeCollections.Contains("ShouldClearWhenEmpty(", StringComparison.Ordinal)
    && !codeCollections.Contains("non synchronisée", StringComparison.Ordinal));
var codeTopLists = CodeSansCommentaires(Path.Combine("Api", "TopListsController.cs"));
var codeSeerrAbsents = CodeSansCommentaires(Path.Combine("Api", "SeerrController.cs"));
Check("ABSENTS: classement et Seerr decident par les filtres de contenu, pas par HasContentRestrictions",
    codeTopLists.Contains("UserContentFilters.Has(", StringComparison.Ordinal)
    && codeSeerrAbsents.Contains("UserContentFilters.Has(", StringComparison.Ordinal)
    && !codeTopLists.Contains("HasContentRestrictions", StringComparison.Ordinal)
    && !codeSeerrAbsents.Contains("HasContentRestrictions", StringComparison.Ordinal));
var codeTopServeur = CodeSansCommentaires(Path.Combine("Services", "LocalTopListBuilder.cs"));
var corpsParNom = CorpsEntre(codeTopServeur, "private BaseItem? ResolveByName(", "private BaseItem? ResolveSeries(");
Check("LECTURES: un homonyme ecarte ne rend pas le nom ambigu",
    System.Text.RegularExpressions.Regex.Matches(corpsParNom, @"\.Where\(kept\)").Count == 2);
var codeClientSeerr = CodeSansCommentaires(Path.Combine("Services", "SeerrClient.cs"));
Check("HORS-LIGNE: la lecture d'etat et celle du synopsis consultent la memoire et la nourrissent",
    System.Text.RegularExpressions.Regex.Matches(codeClientSeerr, @"_offline\.IsOffline\(baseUrl").Count == 2
    && System.Text.RegularExpressions.Regex.Matches(codeClientSeerr, @"NoteReachability\(baseUrl, status\)").Count == 2);

// Accessibilite du script (audit F3 a F7). Le script ne se charge pas hors navigateur : le
// controle porte sur son texte. Les comportements sont aussi eprouves dans home-rows.test.mjs.
var scriptAccueil = racine is null ? string.Empty : File.ReadAllText(Path.Combine(racine.FullName, "Web", "media-carousel.js"));
var corpsDefilement = CorpsEntre(scriptAccueil, "function scrollBy(direction)", "previous.addEventListener");
Check("A11Y: le defilement par fleche respecte prefers-reduced-motion",
    corpsDefilement.Contains("!prefersReducedMotion()", StringComparison.Ordinal)
    && scriptAccueil.Contains("(prefers-reduced-motion: reduce)", StringComparison.Ordinal));
Check("A11Y: une rangee nommee par aria-labelledby a le role group",
    scriptAccueil.Contains("section.setAttribute('role', 'group');", StringComparison.Ordinal));
var corpsToast = CorpsEntre(scriptAccueil, "function showToast(text)", "function closeSeasonDialog");
Check("A11Y: la region vive du message est remplie apres son insertion",
    corpsToast.Contains("window.setTimeout(write, 60)", StringComparison.Ordinal));
Check("A11Y: une panne de liste ne se lit pas comme « aucun titre »",
    scriptAccueil.Contains("empty.failed = true;", StringComparison.Ordinal)
    && scriptAccueil.Contains("items.failed", StringComparison.Ordinal));
Check("A11Y: le bouton i a une zone tactile elargie",
    scriptAccueil.Contains(".mc-row .mc-info::after{content:\"\";position:absolute;left:-7px", StringComparison.Ordinal));
Check("A11Y: le bouton de personnalisation a une zone tactile elargie",
    scriptAccueil.Contains(".mc-prefs-open::after{content:\"\";position:absolute;left:-12px", StringComparison.Ordinal));

// EXG-071 : la fiche n'est servie que pour un titre du Top publie, et un compte restreint est
// refuse AVANT l'examen du titre (sinon le 400 lui apprendrait le contenu du Top).
var publies = new HashSet<string> { SeerrRules.TitleKey("movie", 603), SeerrRules.TitleKey("tv", 1399) };
Check("FICHE-PUBLIE: un film du Top est publie", SeerrRules.IsPublished(publies, "movie", 603));
Check("FICHE-PUBLIE: une serie du Top est publiee", SeerrRules.IsPublished(publies, "tv", 1399));
Check("FICHE-PUBLIE: un titre hors Top est rejete", !SeerrRules.IsPublished(publies, "movie", 604));
Check("FICHE-PUBLIE: le type compte (movie:1399 n'est pas tv:1399)", !SeerrRules.IsPublished(publies, "movie", 1399));
Check("FICHE-PUBLIE: un type inconnu est rejete", !SeerrRules.IsPublished(publies, "person", 603));

// Un compte restreint ne doit rien apprendre du Top publie : le refus 403 passe avant l'examen
// de la demande, que le titre soit publie ou non (Details, Request, Seasons, Options).
Check("REFUS: compte restreint et titre publie, 403",
    SeerrRules.RefusalStatus(showsAbsentTitles: false, requestIsValid: true) == 403);
Check("REFUS: compte restreint et titre inconnu, 403 et non 400",
    SeerrRules.RefusalStatus(showsAbsentTitles: false, requestIsValid: false) == 403);
Check("REFUS: compte ordinaire et titre inconnu, 400",
    SeerrRules.RefusalStatus(showsAbsentTitles: true, requestIsValid: false) == 400);
Check("REFUS: compte ordinaire et titre publie, aucun refus",
    SeerrRules.RefusalStatus(showsAbsentTitles: true, requestIsValid: true) is null);
Check("FICHE-PUBLIE: un type absent est rejete", !SeerrRules.IsPublished(publies, null, 603));
Check("FICHE-PUBLIE: un identifiant nul ou negatif est rejete",
    !SeerrRules.IsPublished(publies, "movie", 0) && !SeerrRules.IsPublished(publies, "movie", -603));
string CorpsEntre(string code, string depuis, string jusqua)
{
    var a = code.IndexOf(depuis, StringComparison.Ordinal);
    var b = a < 0 ? -1 : code.IndexOf(jusqua, a + depuis.Length, StringComparison.Ordinal);
    return b < 0 ? string.Empty : code[a..b];
}

var corpsFiche = CorpsEntre(codeSeerr, "GetDetails(", "[HttpPost(\"Test\")]");
var iRestreint = corpsFiche.IndexOf("RefusalStatus(ShowsAbsentTitles()", StringComparison.Ordinal);
var iNonPublie = corpsFiche.IndexOf("IsPublished(PublishedTitles(), item)", StringComparison.Ordinal);
Check("FICHE-PUBLIE: Details refuse un titre non publie (400)",
    iNonPublie >= 0 && corpsFiche.IndexOf("BadRequest()", iNonPublie, StringComparison.Ordinal) > iNonPublie);
Check("FICHE-PUBLIE: Details refuse le compte restreint (403) avant d'examiner le titre",
    iRestreint >= 0 && iNonPublie > iRestreint);

// EXG-073 : Top/Refresh repond 409 quand un recalcul tourne, avant de lancer quoi que ce soit.
// Le controleur ne se simule pas hors serveur : le controle porte sur le code, comme DROITS.
var codeRecalcul = CodeSansCommentaires(Path.Combine("Api", "TopListsController.cs"));
var corpsRecalcul = CorpsEntre(codeRecalcul, "ActionResult RefreshTopLists()", "private TopListResponseDto BuildResponse");
var iOccupe = corpsRecalcul.IndexOf("_refreshService.IsRefreshing", StringComparison.Ordinal);
var iConflit = corpsRecalcul.IndexOf("return Conflict();", StringComparison.Ordinal);
var iLancement = corpsRecalcul.IndexOf("Task.Run(", StringComparison.Ordinal);
Check("REFRESH: un recalcul en cours donne 409 avant tout lancement",
    iOccupe >= 0 && iConflit > iOccupe && iLancement > iConflit);
Check("REFRESH: le 409 est annonce au contrat de la route",
    codeRecalcul.Contains("StatusCodes.Status409Conflict", StringComparison.Ordinal));

// EXG-057 : le jeton prime sur le parametre `userId`. L'inverse laissait un compte standard
// demander le classement d'un administrateur et recevoir ses bibliotheques.
var compteJeton = Guid.NewGuid();
var compteDemande = Guid.NewGuid();
Check("DROITS: le jeton prime sur userId",
    RequestUser.Choose(compteJeton.ToString(), compteDemande) == compteJeton);
Check("DROITS: sans jeton de compte (cle d'API), userId choisit le point de vue",
    RequestUser.Choose(null, compteDemande) == compteDemande);
Check("DROITS: un jeton au compte vide ne vaut pas un compte",
    RequestUser.Choose(Guid.Empty.ToString(), compteDemande) == compteDemande);
Check("DROITS: ni jeton ni userId : aucun compte",
    RequestUser.Choose(null, Guid.Empty) is null && RequestUser.Choose(null, null) is null);
var codeTop = CodeSansCommentaires(Path.Combine("Api", "TopListsController.cs"));
Check("DROITS: le classement passe par RequestUser.Choose",
    codeTop.Contains("RequestUser.Choose(claim, userId)", StringComparison.Ordinal));

// EXG-056 : l'etat du plugin et le recalcul sont reserves aux administrateurs. Le controle
// d'acces vit dans le serveur : le test porte sur les attributs du code.
var codeStatus = CodeSansCommentaires(Path.Combine("Api", "StatusController.cs"));
Check("DROITS: StatusController reserve aux administrateurs",
    System.Text.RegularExpressions.Regex.IsMatch(codeStatus,
        @"\[Authorize\(Policy = ""RequiresElevation""\)\]\s*(\[[^\]]*\]\s*)*public class StatusController"));
Check("DROITS: Top/Refresh reserve aux administrateurs",
    System.Text.RegularExpressions.Regex.IsMatch(codeTop,
        @"\[HttpPost\(""Top/Refresh""\)\]\s*\[Authorize\(Policy = ""RequiresElevation""\)\]"));

// R1 : l'horodatage de date d'acces ne doit jamais priver l'appelant de l'image.
Check("ROBUSTESSE: TryTouch absorbe UnauthorizedAccessException",
    PosterCacheFile.TryTouch("x", (_, _) => throw new UnauthorizedAccessException()) == false);
Check("ROBUSTESSE: TryTouch absorbe IOException",
    PosterCacheFile.TryTouch("x", (_, _) => throw new IOException()) == false);
Check("ROBUSTESSE: TryTouch rend vrai quand l'horodatage est pose",
    PosterCacheFile.TryTouch("x", (_, _) => { }));

{
    // Le catch par compte de LocalTopListBuilder appelle RecordFailure pendant le passage :
    // l'echec doit figurer dans le bilan fige, et BeginRun doit repartir d'un bilan vide.
    var health = new RefreshHealth();
    health.BeginRun();
    health.RecordFailure("Top du serveur", new InvalidOperationException("compte en erreur"));
    health.EndRun();
    var report = health.Snapshot().Report;
    Check("ROBUSTESSE: un echec par compte figure dans le bilan",
        report.Failures.Count == 1 && report.Failures[0].Section == "Top du serveur"
        && report.Failures[0].Message == "compte en erreur");
    health.BeginRun();
    health.EndRun();
    Check("ROBUSTESSE: le passage suivant repart sans echec",
        health.Snapshot().Report.Failures.Count == 0);
}


// ------------------------------------------------------------------
// Lot C : options Seerr, redirections, adresse des caches, verrou, calculs vides.
// ------------------------------------------------------------------

// Options avancees : Seerr (3.5.2, MediaRequest.ts) les ignore sans MANAGE_REQUESTS, REQUEST_ADVANCED
// ou ADMIN, et ecarte un serveur 4K quand la demande n'envoie pas is4k.
Check("SEERR: le droit avance vient de ADMIN (2), MANAGE_REQUESTS (16) ou REQUEST_ADVANCED (8192)",
    SeerrRules.CanChooseDestination(2) && SeerrRules.CanChooseDestination(16) && SeerrRules.CanChooseDestination(8192)
    && SeerrRules.CanChooseDestination(32 | 8192));
Check("SEERR: sans ces droits, le choix est ignore par Seerr : rien n'est propose",
    !SeerrRules.CanChooseDestination(0) && !SeerrRules.CanChooseDestination(32 | 1024 | 262144));
var compteSeerr = SeerrRules.FindSeerrAccount(
    """{"results":[{"id":9,"permissions":8224,"jellyfinUserId":"22ae9f6f-970a-4447-a5f7-02ae3fbeb896"}]}""",
    Guid.Parse("22ae9f6f970a4447a5f702ae3fbeb896"));
Check("SEERR: le compte lie est lu avec ses droits", compteSeerr is { Id: 9, Permissions: 8224 }
    && SeerrRules.CanChooseDestination(compteSeerr.Permissions));
Check("SEERR: des droits absents valent aucun droit",
    SeerrRules.FindSeerrAccount("""{"results":[{"id":9,"jellyfinUserId":"22ae9f6f970a4447a5f702ae3fbeb896"}]}""",
        Guid.Parse("22ae9f6f970a4447a5f702ae3fbeb896")) is { Permissions: 0 });
Check("SEERR: un serveur 4K n'est pas propose",
    SeerrRules.OfferedServers(detailles).Count == 1 && !SeerrRules.OfferedServers(detailles)[0].Is4k);
Check("SEERR: un choix visant un serveur 4K ne passe pas — Seerr l'ecarterait",
    !SeerrRules.IsAllowedChoice(detailles, new SeerrChoice(1, 7, "/series-4k")));

// Redirections : la cle d'API est un en-tete personnalise, que .NET garde en changeant d'hote.
{
    using var cible = new System.Net.HttpListener();
    using var origine = new System.Net.HttpListener();
    int Libre() { var l = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0); l.Start(); var p = ((System.Net.IPEndPoint)l.LocalEndpoint).Port; l.Stop(); return p; }
    var portCible = Libre();
    var portOrigine = Libre();
    cible.Prefixes.Add($"http://127.0.0.1:{portCible}/");
    origine.Prefixes.Add($"http://127.0.0.1:{portOrigine}/");
    cible.Start();
    origine.Start();
    string? cleVueParLaCible = null;
    var cibleAtteinte = false;
    _ = Task.Run(async () =>
    {
        var contexte = await cible.GetContextAsync();
        cibleAtteinte = true;
        cleVueParLaCible = contexte.Request.Headers["X-Api-Key"];
        contexte.Response.Close();
    });
    _ = Task.Run(async () =>
    {
        var contexte = await origine.GetContextAsync();
        contexte.Response.StatusCode = 302;
        contexte.Response.RedirectLocation = $"http://127.0.0.1:{portCible}/vole";
        contexte.Response.Close();
    });
    using var client = new HttpClient(SeerrHttp.CreateHandler());
    using var requete = new HttpRequestMessage(HttpMethod.Get, $"http://127.0.0.1:{portOrigine}/api/v1/auth/me");
    requete.Headers.TryAddWithoutValidation("X-Api-Key", "secret");
    using var reponse = await client.SendAsync(requete);
    await Task.Delay(300);
    Check("SEERR: le client de Seerr rend la redirection telle quelle, sans la suivre", (int)reponse.StatusCode == 302);
    Check("SEERR: la cle d'API n'arrive jamais a l'adresse de la redirection", !cibleAtteinte && cleVueParLaCible is null);
    cible.Stop();
    origine.Stop();
}
var codeRegistrator = CodeSansCommentaires("PluginServiceRegistrator.cs");
var codeClientSeerr2 = CodeSansCommentaires(Path.Combine("Services", "SeerrClient.cs"));
Check("SEERR: le client nomme du plugin est enregistre et utilise, la 3xx est signalee",
    codeRegistrator.Contains("AddHttpClient(SeerrHttp.ClientName)", StringComparison.Ordinal)
    && codeRegistrator.Contains("SeerrHttp.CreateHandler", StringComparison.Ordinal)
    && codeClientSeerr2.Contains("CreateClient(SeerrHttp.ClientName)", StringComparison.Ordinal)
    && !codeClientSeerr2.Contains("NamedClient.Default", StringComparison.Ordinal)
    && codeClientSeerr2.Contains("SeerrFailure.Redirected", StringComparison.Ordinal));

// Changer de Seerr : l'adresse est dans toutes les cles des caches.
Check("SEERR: comptes, etats et synopsis sont gardes par adresse",
    codeClientSeerr2.Contains("var userKey = baseUrl + \"|\"", StringComparison.Ordinal)
    && !codeClientSeerr2.Contains("StateKey(mediaType", StringComparison.Ordinal)
    && !codeClientSeerr2.Contains("StateKey(SeerrRules", StringComparison.Ordinal)
    && !codeClientSeerr2.Contains("_users[jellyfinUserId]", StringComparison.Ordinal));
var codeControleurSeerr = CodeSansCommentaires(Path.Combine("Api", "SeerrController.cs"));
Check("SEERR: les options et le choix d'une demande passent par le droit avance du compte, sans serveur 4K",
    System.Text.RegularExpressions.Regex.Matches(codeControleurSeerr, @"CanChooseDestinationAsync\(").Count == 2
    && codeControleurSeerr.Contains("SeerrRules.OfferedServers(servers)", StringComparison.Ordinal));

// Verrou du recalcul : une ecriture qui leve ne doit pas le garder.
var codeRecalculVerrou = CodeSansCommentaires(Path.Combine("Services", "TopListRefreshService.cs"));
var apresFinallyVerrou = codeRecalculVerrou[codeRecalculVerrou.IndexOf("plugin.SaveCollectionIds(", StringComparison.Ordinal)..];
// Chaque repere doit exister : un IndexOf a -1 satisferait les comparaisons d'ordre sans rien prouver.
var posMessageVerrou = apresFinallyVerrou.IndexOf("Les identifiants des collections n'ont pas pu", StringComparison.Ordinal);
var posCatchVerrou = apresFinallyVerrou.IndexOf("catch (Exception ex)", StringComparison.Ordinal);
var posFinallyVerrou = apresFinallyVerrou.IndexOf("finally", StringComparison.Ordinal);
var posReleaseVerrou = apresFinallyVerrou.IndexOf("_gate.Release()", StringComparison.Ordinal);
Check("RECALCUL: l'ecriture des identifiants est rattrapee, le verrou est rendu quoi qu'il arrive",
    posMessageVerrou >= 0 && posCatchVerrou >= 0 && posFinallyVerrou >= 0 && posReleaseVerrou >= 0
    && posCatchVerrou < posFinallyVerrou && posFinallyVerrou < posReleaseVerrou);

// Calcul sans resultat : la date est gardee, la page ne dit plus « en attente du premier calcul ».
Check("ETAT: un instantane jamais calcule n'a pas de date",
    StatusRules.StampOf(TopListSnapshot.Empty(TopListKind.Global)) is null
    && StatusRules.StampOf(CatalogSnapshot.Empty(CatalogKind.Studios)) is null);
var calculVide = new TopListSnapshot(TopListKind.Global, "Tmdb", Array.Empty<TopListEntry>());
Check("ETAT: un calcul sans titre garde sa date",
    StatusRules.IsComputed(calculVide) && StatusRules.StampOf(calculVide) == calculVide.GeneratedUtc
    && StatusRules.StampOf(new CatalogSnapshot(CatalogKind.Studios, Array.Empty<CatalogEntry>())) is not null);


// Titres de rangees : le defaut francais part vide, le script le traduit.
Check("TITRES: un titre reste a sa valeur francaise par defaut part vide",
    RowTitles.ForClient("Top 10 mondial", "Top 10 mondial") == string.Empty
    && RowTitles.ForClient(" Top 10 mondial ", "Top 10 mondial") == string.Empty
    && RowTitles.ForClient(null, "Top 10 mondial") == string.Empty);
Check("TITRES: un titre modifie par l'administrateur passe tel quel",
    RowTitles.ForClient("Le meilleur du moment", "Top 10 mondial") == "Le meilleur du moment");
var codeOptionsClient = CodeSansCommentaires(Path.Combine("Api", "TopListsController.cs"));
Check("TITRES: les neuf titres des options passent par la regle",
    System.Text.RegularExpressions.Regex.Matches(codeOptionsClient, @"RowTitles\.ForClient\(config\.\w+RowTitle, defaults\.\w+RowTitle\)").Count == 9
    && !codeOptionsClient.Contains("= config.LocalRowTitle,", StringComparison.Ordinal));


// Echecs du recalcul : des codes que la page traduit.
Check("BILAN: une cle refusee (401, 403) a son code",
    RefreshErrors.CodeOf(new HttpRequestException("x", null, System.Net.HttpStatusCode.Unauthorized)) == "key-refused"
    && RefreshErrors.CodeOf(new HttpRequestException("x", null, System.Net.HttpStatusCode.Forbidden)) == "key-refused");
Check("BILAN: les autres pannes de la source ont chacune leur code",
    RefreshErrors.CodeOf(new HttpRequestException("x", null, System.Net.HttpStatusCode.NotFound)) == "not-found"
    && RefreshErrors.CodeOf(new HttpRequestException("x", null, System.Net.HttpStatusCode.TooManyRequests)) == "rate-limited"
    && RefreshErrors.CodeOf(new HttpRequestException("x", null, System.Net.HttpStatusCode.BadGateway)) == "source-down"
    && RefreshErrors.CodeOf(new HttpRequestException("x")) == "network"
    && RefreshErrors.CodeOf(new TimeoutException()) == "timeout"
    && RefreshErrors.CodeOf(new EmptySourceException("x")) == "empty-source"
    && RefreshErrors.CodeOf(new InvalidOperationException("x")) == "error");
var bilanCodes = new RefreshHealth();
bilanCodes.BeginRun();
bilanCodes.RecordFailure("Top mondial", new HttpRequestException("x", null, System.Net.HttpStatusCode.Unauthorized));
bilanCodes.EndRun();
Check("BILAN: l'echec garde son code et la cle de sa section",
    bilanCodes.Snapshot().Report.Failures is [{ Code: "key-refused", SectionKey: "globalTop" }]);

// Top mondial TMDB : l'ordre reçu est celui des tendances, la popularité n'y change rien. Ici
// elle croît avec la position, si bien qu'un tri dessus renverserait la liste.
static string PageTmdb(string champTitre, int premierId, int nombre) => "{\"total_pages\":1,\"results\":["
    + string.Join(",", Enumerable.Range(0, nombre).Select(i => $"{{\"id\":{premierId + i},\"{champTitre}\":\"T{premierId + i}\",\"popularity\":{i + 1}}}"))
    + "]}";
async Task<IReadOnlyList<TrendingTitle>> Tendances(TopListMediaKind types, int limite)
{
    var tmdb = new TmdbTrendingProvider(
        new FauxHttp(url => url.Contains("/movie/", StringComparison.Ordinal) ? PageTmdb("title", 100, 20) : PageTmdb("name", 200, 3)),
        NullLogger<TmdbTrendingProvider>.Instance);
    return await tmdb.GetTrendingAsync(new TrendingRequest(types, limite, "fr", "cle"), CancellationToken.None);
}

var filmsSeuls = await Tendances(TopListMediaKind.Movies, 10);
Check("TENDANCES: TMDB, un seul type : les 10 premiers recus, dans l'ordre",
    string.Join(",", filmsSeuls.Select(t => t.TmdbId)) == string.Join(",", Enumerable.Range(100, 10))
    && filmsSeuls.Select(t => t.Rank).SequenceEqual(Enumerable.Range(1, 10)));
var lesDeux = await Tendances(TopListMediaKind.Both, 8);
Check("TENDANCES: TMDB, films et series alternes selon le rang de chacun",
    string.Join(",", lesDeux.Select(t => t.TmdbId)) == "100,200,101,201,102,202,103,104"
    && lesDeux.Select(t => t.Rank).SequenceEqual(Enumerable.Range(1, 8)));

// Le bouton d'une serie suit les memes saisons que la fenetre de demande.
string SerieASaisons(string mediaInfo, int episodes = 10) => SeerrRules.ReadState("{\"id\":1399,\"seasons\":["
    + "{\"seasonNumber\":1,\"episodeCount\":" + episodes + "},{\"seasonNumber\":2,\"episodeCount\":" + episodes + "}],"
    + "\"mediaInfo\":" + mediaInfo + "}", "tv");
Check("SEERR: une serie demandee et approuvee est « Demande », meme sans saisons sur le media",
    SerieASaisons("""{"status":3,"seasons":[],"requests":[{"status":2,"seasons":[{"seasonNumber":1},{"seasonNumber":2}]}]}""") == "requested");
Check("SEERR: une saison que le media ignore se demande, comme dans la fenetre",
    SerieASaisons("""{"status":5,"seasons":[{"seasonNumber":1,"status":5}]}""") == "request-missing");
Check("SEERR: une serie bloquee le reste, saisons listees ou non",
    SerieASaisons("""{"status":6,"seasons":[]}""") == "blocked");
Check("SEERR: des saisons sans episode : l'etat du media fait foi",
    SerieASaisons("""{"status":2}""", episodes: 0) == "pending");

// « Jamais vu » : un film commence n'en est plus, meme s'il n'est pas marque lu.
var filmLu = new Movie { Id = Guid.NewGuid(), Name = "lu" };
var filmCommence = new Movie { Id = Guid.NewGuid(), Name = "commence" };
var filmAutreVersion = new Movie { Id = Guid.NewGuid(), Name = "commence dans une autre version" };
var filmNeuf = new Movie { Id = Guid.NewGuid(), Name = "neuf" };
// Le serveur rend la version reellement lancee, qui n'est pas celle des candidats.
var versionLancee = new Movie { Id = Guid.NewGuid(), Name = "4K", PrimaryVersionId = filmAutreVersion.Id };
var bibliotheque = Faux.Creer<ILibraryManager>((methode, arguments) => methode switch
{
    "GetItemIds" => new List<Guid> { filmLu.Id },
    "GetItemList" => arguments[0] is InternalItemsQuery { IsResumable: true, User: not null }
        ? new List<BaseItem> { filmCommence, versionLancee }
        : new List<BaseItem> { filmLu, filmCommence, filmAutreVersion, filmNeuf },
    "GetUserRootFolder" => new FauxRacine(),
    _ => throw new NotSupportedException(methode)
});
var comptes = Faux.Creer<IUserManager>((methode, _) => methode == "GetUsers"
    ? new[] { new User("a", "auth", "reset") }
    : throw new NotSupportedException(methode));
var jamaisVu = new LibraryRowBuilder(bibliotheque, comptes, NullLogger<LibraryRowBuilder>.Instance)
    .BuildNeverPlayed(new PluginConfiguration(), CancellationToken.None);
Check("JAMAIS VU: un film avec une position de reprise est ecarte, comme un film lu",
    string.Join(",", jamaisVu.Entries.Select(e => e.Name)) == "neuf");

// D72 : « Jamais vu » change de films chaque jour.
var reserve = Enumerable.Range(0, 14).ToArray();
string Tranche(int jour) => string.Join(",", DailyRotation.Order(reserve, 2, jour).Take(2));
Check("D72: le lendemain, deux autres films", Tranche(0) == "0,1" && Tranche(1) == "2,3");
Check("D72: sept jours sans redite, puis la reserve recommence",
    Enumerable.Range(0, 7).SelectMany(jour => DailyRotation.Order(reserve, 2, jour).Take(2)).Distinct().Count() == 14
    && Tranche(7) == Tranche(0));
Check("D72: le reste de la reserve reste derriere, pour remplacer un titre masque",
    DailyRotation.Order(reserve, 2, 6).OrderBy(n => n).SequenceEqual(reserve));
Check("D72: une reserve pas plus grande que la rangee ne bouge pas",
    DailyRotation.Order(reserve, 14, 3).SequenceEqual(reserve));
var trenteFilms = Enumerable.Range(0, 30)
    .Select(i => (BaseItem)new Movie { Id = Guid.NewGuid(), Name = "f" + i }).ToList();
var grandeBibliotheque = Faux.Creer<ILibraryManager>((methode, arguments) => methode switch
{
    "GetItemIds" => new List<Guid>(),
    "GetItemList" => arguments[0] is InternalItemsQuery { IsResumable: true } ? new List<BaseItem>() : trenteFilms,
    "GetUserRootFolder" => new FauxRacine(),
    _ => throw new NotSupportedException(methode)
});
var reserveBatie = new LibraryRowBuilder(grandeBibliotheque, comptes, NullLogger<LibraryRowBuilder>.Instance)
    .BuildNeverPlayed(new PluginConfiguration { NeverPlayedRowSize = 2 }, CancellationToken.None);
Check("D72: le calcul garde sept tranches en reserve", reserveBatie.Entries.Count == 14);

// D73 : « De retour » dit la saison et l'episode arrives, pas l'annee.
var serieRevenue = new MediaBrowser.Controller.Entities.TV.Series { Id = Guid.NewGuid(), Name = "revenue" };
BaseItem Arrive(int saison, int numero) => new MediaBrowser.Controller.Entities.TV.Episode
{
    Id = Guid.NewGuid(), SeriesId = serieRevenue.Id, ParentIndexNumber = saison, IndexNumber = numero
};
var episodesArrives = new List<BaseItem> { Arrive(2, 1), Arrive(0, 9), Arrive(2, 5), Arrive(1, 8) };
// Un episode annonce mais absent du serveur (virtuel) n'est pas arrive.
var annonce = (MediaBrowser.Controller.Entities.TV.Episode)Arrive(2, 10);
annonce.IsVirtualItem = true;
episodesArrives.Add(annonce);
var bibliothequeSeries = Faux.Creer<ILibraryManager>((methode, arguments) => methode switch
{
    "GetItemList" => arguments[0] is InternalItemsQuery { IsVirtualItem: false }
        ? episodesArrives.Where(e => !e.IsVirtualItem).ToList()
        : episodesArrives,
    "GetItemById" => serieRevenue,
    "GetUserRootFolder" => new FauxRacine(),
    _ => throw new NotSupportedException(methode)
});
var deRetour = new LibraryRowBuilder(bibliothequeSeries, comptes, NullLogger<LibraryRowBuilder>.Instance)
    .BuildReturningSeries(new PluginConfiguration(), CancellationToken.None);
Check("D73: le plus avance des episodes arrives (ni special ni simplement annonce)",
    deRetour.Entries.Single() is { SeasonNumber: 2, EpisodeNumber: 5 });

// C4 (2026-12-23) : une demande 4K ne dit rien de la saison normale.
const string serie4k = """
    {"id":1399,"seasons":[{"seasonNumber":1,"episodeCount":10},{"seasonNumber":2,"episodeCount":10}],
     "mediaInfo":{"status":1,"seasons":[],"requests":[
       {"status":2,"is4k":true,"seasons":[{"seasonNumber":1}]},
       {"status":2,"is4k":false,"seasons":[{"seasonNumber":2}]}]}}
    """;
var saisons4k = SeerrRules.ReadSeasons(serie4k, includeSpecials: false);
Check("C4: une saison demandee en 4K seulement reste demandable",
    saisons4k.First(s => s.Number == 1) is { State: "not-requested", Requestable: true });
Check("C4: une saison demandee en normal reste « Demande »", saisons4k.First(s => s.Number == 2).State == "requested");
Check("C4: une serie demandee en 4K seulement garde son bouton de demande",
    SerieASaisons("""{"status":1,"requests":[{"status":2,"is4k":true,"seasons":[{"seasonNumber":1},{"seasonNumber":2}]}]}""") != "requested");

// P1 (2026-12-23) : le comptage par studio ou genre ne sert qu'aux filtres de contenu ; une limite de
// bibliotheques seule se filtre sur la ventilation par bibliotheque. CatalogController depend de Jellyfin :
// le controle porte sur son texte.
var codeCatalogueP1 = CodeSansCommentaires(Path.Combine("Api", "CatalogController.cs"));
Check("P1: le comptage par compte est reserve aux comptes a filtres de contenu",
    codeCatalogueP1.Contains("restrictedUser = UserContentFilters.Has(user) ? user : null;", StringComparison.Ordinal));
Check("P1: le filtre par bibliotheque reste applique a tout compte restreint",
    codeCatalogueP1.Contains("!user.HasContentRestrictions()", StringComparison.Ordinal)
    && codeCatalogueP1.Contains("GetUserRootFolder()", StringComparison.Ordinal));

// C7 (2026-12-23) : limiter les bibliotheques ne masque pas les titres absents, le README doit le dire.
var lisezMoi = racine is null ? string.Empty : File.ReadAllText(Path.Combine(racine.FullName, "README.md"));
Check("C7: le README anglais dit que limiter les bibliotheques ne suffit pas",
    lisezMoi.Contains("limiting libraries is not enough", StringComparison.Ordinal));
Check("C7: le README francais dit que limiter les bibliotheques ne suffit pas",
    lisezMoi.Contains("limiter les bibliothèques ne suffit pas", StringComparison.Ordinal));

// C5 (2026-12-23) : un recalcul qui attend (reglages enregistres pendant un autre) est annonce « en
// cours », sinon la page cessait de suivre et gardait les anciens chiffres. Jamais bloque a vrai.
var suivi = new RefreshHealth();
suivi.BeginRun();
var premiere = suivi.Queue();
suivi.EndRun();
Check("C5: entre le recalcul fini et celui qui attend, l'etat reste « en cours »", suivi.Snapshot().Running);
suivi.BeginRun();
suivi.Unqueue();
suivi.EndRun();
Check("C5: le recalcul attendu passe, plus rien « en cours »", !suivi.Snapshot().Running);
var ancienne = suivi.Queue();
var recente = suivi.Queue();
suivi.Unqueue(ancienne);
Check("C5: un passage qui echoue ne retire pas une attente plus recente", suivi.Snapshot().Running);
suivi.Unqueue(recente);
Check("C5: un passage qui ne part pas (annulation, erreur) retire son attente",
    !suivi.Snapshot().Running && premiere < ancienne);
var codeSuivi = CodeSansCommentaires(Path.Combine("Services", "RefreshOnSettingsChange.cs"));
Check("C5: enregistrer annonce l'attente ; depart d'un recalcul, arret et echec la retirent",
    codeSuivi.Contains("_ticket = _health.Queue();", StringComparison.Ordinal)
    && codeSuivi.Contains("_health.Unqueue();", StringComparison.Ordinal)
    && codeSuivi.Contains("_health.Unqueue(ticket);", StringComparison.Ordinal)
    && System.Text.RegularExpressions.Regex.Matches(codeSuivi, @"CancelPending\(\)").Count == 3);
Check("C5: « Recalculer maintenant » reste refuse (409) seulement quand un recalcul tourne vraiment",
    CodeSansCommentaires(Path.Combine("Api", "TopListsController.cs")).Contains("_refreshService.IsRefreshing", StringComparison.Ordinal)
    && !CodeSansCommentaires(Path.Combine("Api", "TopListsController.cs")).Contains("_health", StringComparison.Ordinal));

// Top du serveur : une lecture en echec pour TOUS les comptes ne publie pas une liste vide.
var compteA = new User("a", "auth", "reset");
var compteB = new User("b", "auth", "reset");
var deuxComptes = Faux.Creer<IUserManager>((methode, _) => methode == "GetUsers"
    ? new[] { compteA, compteB }
    : throw new NotSupportedException(methode));
var sansPlayback = Faux.Creer<IApplicationPaths>((methode, _) => methode == "get_DataPath"
    ? Path.Combine(Path.GetTempPath(), "mc-sans-playback-" + Guid.NewGuid().ToString("N"))
    : throw new NotSupportedException(methode));
LocalTopListBuilder TopServeur(Func<User, bool> enPanne) => new(
    Faux.Creer<ILibraryManager>((methode, arguments) => methode switch
    {
        "GetItemList" => arguments[0] is InternalItemsQuery { User: { } qui } && enPanne(qui)
            ? throw new InvalidOperationException("base indisponible")
            : new List<BaseItem>(),
        "GetUserRootFolder" => new FauxRacine(),
        _ => throw new NotSupportedException(methode)
    }),
    deuxComptes,
    Faux.Creer<IUserDataManager>((methode, _) => throw new NotSupportedException(methode)),
    new PlaybackReportingReader(sansPlayback, NullLogger<PlaybackReportingReader>.Instance),
    new ActivityStats(),
    new RefreshHealth(),
    NullLogger<LocalTopListBuilder>.Instance);
bool Refuse(Action calcul)
{
    try
    {
        calcul();
        return false;
    }
    catch (InvalidOperationException)
    {
        return true;
    }
}

Check("TOP SERVEUR: lecture en echec pour tous les comptes : erreur, aucune liste vide publiee",
    Refuse(() => TopServeur(_ => true).Build(new PluginConfiguration(), CancellationToken.None)));
Check("TOP DE TOUJOURS: lecture en echec pour tous les comptes : erreur aussi",
    Refuse(() => TopServeur(_ => true).Build(new PluginConfiguration(), TopListKind.LocalAllTime, 0, 10, CancellationToken.None)));
Check("TOP SERVEUR: un seul compte en echec n'empeche pas le calcul",
    !Refuse(() => TopServeur(u => u == compteA).Build(new PluginConfiguration(), CancellationToken.None)));

// Rapprochement : le repli titre + annee ne vaut que pour un element local sans numero TMDB.
Movie FilmIndexe(string nom, int annee, string? tmdb = null, string? imdb = null)
{
    var film = new Movie { Id = Guid.NewGuid(), Name = nom, ProductionYear = annee };
    if (tmdb is not null)
    {
        film.SetProviderId(MetadataProvider.Tmdb, tmdb);
    }

    if (imdb is not null)
    {
        film.SetProviderId(MetadataProvider.Imdb, imdb);
    }

    return film;
}

var filmDune = FilmIndexe("Dune", 2021, tmdb: "1", imdb: "tt1");
var filmHeat = FilmIndexe("Heat", 1995);
var indexTitres = LibraryTitleIndex.Build(Faux.Creer<ILibraryManager>((methode, _) => methode == "GetItemList"
    ? new List<BaseItem> { filmDune, filmHeat }
    : throw new NotSupportedException(methode)));
TrendingTitle Externe(string nom, int annee, string tmdb, string? imdb = null) => new(1, nom, annee, tmdb, imdb, true, 0, null);
Check("RAPPROCHEMENT: meme titre et annee mais numero TMDB different : absent",
    !indexTitres.TryResolve(Externe("Dune", 2021, "999"), out _));
Check("RAPPROCHEMENT: le numero IMDb rapproche toujours",
    indexTitres.TryResolve(Externe("Dune", 2021, "999", "tt1"), out var parImdb) && parImdb == filmDune.Id);
Check("RAPPROCHEMENT: un element sans numero TMDB se rapproche par titre et annee",
    indexTitres.TryResolve(Externe("Heat", 1995, "5"), out var parTitre) && parTitre == filmHeat.Id);

// Relais d'affiches : un delai depasse du telechargement n'est pas une annulation du client.
var afficheDelai = new TopListEntry { Rank = 1, Name = "lent", PosterUrl = "https://image.tmdb.org/t/p/w342/lent.jpg" };
var magasin = Faux.Creer<ITopListStore>((_, arguments) =>
    new TopListSnapshot((TopListKind)arguments[0]!, "Tmdb", new[] { afficheDelai }));
var relais = new PosterController(new FauxHttpLent(), magasin, NullLogger<PosterController>.Instance);
object? reponseDelai = null;
try
{
    reponseDelai = await relais.GetPoster("lent.jpg", CancellationToken.None);
    reponseDelai = ((Microsoft.AspNetCore.Mvc.ActionResult)reponseDelai).GetType().Name;
}
catch (OperationCanceledException)
{
    reponseDelai = "annulation relancee";
}

Check("AFFICHE: un delai depasse rend « introuvable »", Equals(reponseDelai, "NotFoundResult"));
using var parti = new CancellationTokenSource();
parti.Cancel();
var annulationRelancee = false;
try
{
    await relais.GetPoster("lent.jpg", parti.Token);
}
catch (OperationCanceledException)
{
    annulationRelancee = true;
}

Check("AFFICHE: l'annulation du client est toujours relancee", annulationRelancee);

// Publication : le tag precedent se lit par son numero, jamais main-avant-fusion-2026-11-22.
var publication = racine is null ? string.Empty
    : File.ReadAllText(Path.Combine(racine.FullName, ".github", "workflows", "build.yml"));
Check("PUBLICATION: le tag precedent est toujours cherche par son numero X.Y.Z",
    System.Text.RegularExpressions.Regex.Matches(publication, @"git describe --tags --abbrev=0 --match '\[0-9\]\*\.\[0-9\]\*\.\[0-9\]\*'").Count == 3
    && System.Text.RegularExpressions.Regex.Matches(publication, @"LAST_TAG=\$\(git describe").Count == 3
    && !publication.Contains("--match \"*${TAG_SUFFIX}\"", StringComparison.Ordinal));

Console.WriteLine(failed == 0 ? "\nTous les tests passent." : $"\n{failed} echec(s).");
return failed;

/// <summary>
/// Reglages de test : deux champs et leurs valeurs par defaut.
/// </summary>
public class ReglagesDeTest
{
    /// <summary>Obtient ou definit un titre.</summary>
    public string Titre { get; set; } = "defaut";

    /// <summary>Obtient ou definit une taille.</summary>
    public int Taille { get; set; } = 10;
}

/// <summary>
/// Reglages dont l'ecriture tombe en panne en route, apres un premier champ.
/// </summary>
public class ReglagesPieges
{
    /// <summary>Obtient ou definit le champ ecrit avant la panne.</summary>
    public string Premier { get; set; } = "ecrit";

    /// <summary>Obtient ou definit le champ qui tombe en panne.</summary>
    public string Second
    {
        get => throw new InvalidOperationException("panne en route");
        set { }
    }
}

/// <summary>Source externe simulee : repond a chaque adresse par le JSON donne.</summary>
public sealed class FauxHttp(Func<string, string> reponse) : HttpMessageHandler, IHttpClientFactory
{
    /// <inheritdoc />
    public HttpClient CreateClient(string name) => new(this, disposeHandler: false);

    /// <inheritdoc />
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        => Task.FromResult(new HttpResponseMessage { Content = new StringContent(reponse(request.RequestUri!.ToString())) });
}

/// <summary>Source qui ne repond pas a temps : HttpClient leve alors une TaskCanceledException.</summary>
public sealed class FauxHttpLent : HttpMessageHandler, IHttpClientFactory
{
    /// <inheritdoc />
    public HttpClient CreateClient(string name) => new(this, disposeHandler: false);

    /// <inheritdoc />
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        => Task.FromException<HttpResponseMessage>(new TaskCanceledException("delai depasse"));
}

/// <summary>Interface du serveur simulee : seules les methodes attendues repondent.</summary>
public class Faux : DispatchProxy
{
    private Func<string, object?[], object?> _reponse = (_, _) => null;

    /// <summary>Cree une interface simulee.</summary>
    public static T Creer<T>(Func<string, object?[], object?> reponse)
        where T : class
    {
        var faux = Create<T, Faux>();
        ((Faux)(object)faux)._reponse = reponse;
        return faux;
    }

    /// <inheritdoc />
    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        => _reponse(targetMethod!.Name, args ?? Array.Empty<object?>());
}

/// <summary>Racine d'un serveur a une seule bibliotheque.</summary>
public sealed class FauxRacine : Folder
{
    /// <inheritdoc />
    protected override IReadOnlyList<BaseItem> LoadChildren() => new BaseItem[] { new Folder { Id = Guid.NewGuid() } };
}
