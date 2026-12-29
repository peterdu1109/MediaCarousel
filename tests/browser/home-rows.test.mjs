import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');

const script = fs.readFileSync(path.join(repo, 'Web', 'media-carousel.js'), 'utf8');
const browser = await chromium.launch(process.env.MC_CHROMIUM ? { executablePath: process.env.MC_CHROMIUM } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

const errors = [];
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('console', m => {
  // Les URL d'images de la fixture sont factices : on ignore leurs echecs de chargement.
  if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text());
});

await page.goto('file://' + path.join(here, 'home.html'));

const stub = () => {
  window.__calls = [];
  const ranked = (n) => Array.from({ length: n }, (_, i) => ({
    Rank: i + 1, Score: 30 - i, Name: 'Film <' + (i + 1) + '>', ProductionYear: 2020,
    Item: { Id: 'id' + (i + 1), Name: 'Film <' + (i + 1) + '>', ServerId: 'server-1', Type: 'Movie', IsFolder: false, ImageTags: { Primary: 'tag' } }
  }));

  window.ApiClient = {
    getCurrentUserId: () => 'user-1',
    // Enregistrement des preferences : on retient la requete telle qu'elle part.
    ajax: (request) => {
      window.__ajax = window.__ajax || [];
      window.__ajax.push({
        type: request.type,
        url: request.url,
        body: request.data ? JSON.parse(request.data) : null
      });
      return Promise.resolve({});
    },
    // Disposition native de CE compte : section0 bibliotheques, 1 reprise,
    // 2 derniers ajouts, 3 prochainement.
    getDisplayPreferences: () => {
      window.__prefsCalls = (window.__prefsCalls || 0) + 1;
      return Promise.resolve({
      CustomPrefs: window.__customPrefs || {
        homesection0: 'smalllibrarytiles',
        homesection1: 'resume',
        homesection2: 'latestmedia',
        homesection3: 'nextup'
        }
      });
    },
    serverId: () => 'server-1',
    getUrl: (path, params) => path + '?' + new URLSearchParams(params || {}).toString(),
    getImageUrl: (id, o) => 'img://' + id + '/' + o.type,
    getJSON: (url) => {
      window.__calls.push(url);
      if (url.includes('ClientOptions')) {
        return Promise.resolve({
          EnableHomeRows: true, ShowLocalRow: true, ShowGlobalRow: true,
          ShowStudioRow: true, ShowGenreRows: true,
          ShowReturningRow: true, ShowNeverPlayedRow: true,
          ShowBecauseRow: true, BecauseRowTitle: 'Parce que tu as regardé {0}', BecauseRowSize: 12,
          ShowAllTimeRow: true, AllTimeRowTitle: 'Les plus regardés de tous les temps', AllTimeRowSize: 10,
          ReturningRowTitle: 'De retour cette semaine', ReturningRowSize: 20,
          NeverPlayedRowTitle: 'Jamais vu', NeverPlayedRowSize: 20,
          AllowUserPreferences: window.__allowPrefs === true,
          RowOrder: window.__rowOrder,
          ManageNativeSections: window.__manageNatives === true,
          LibraryIds: window.__libraryIds,
          HideNativeSections: window.__hideNative === true,
          LocalRowTitle: 'Top 10 sur ce serveur', GlobalRowTitle: 'Top 10 mondial',
          GlobalSplit: window.__globalSplit === true,
          GlobalMoviesRowTitle: 'Top 10 des films', GlobalSeriesRowTitle: 'Top 10 des séries',
          StudioRowTitle: 'Par studio',
          HighlightColor: window.__accent === undefined ? '#775BF4' : window.__accent,
          LocalRowSize: 10, GlobalRowSize: 10, StudioRowSize: 20,
          GenreRowCount: 3, GenreRowItemCount: 12
        });
      }
      if (url.includes('Top/AllTime')) return Promise.resolve({ Items: ranked(3) });
      // Dix entrees, pour que le rang « 10 » — le cas ou le chiffre change de largeur — soit couvert.
      if (url.includes('Top/Local')) return Promise.resolve({ Items: ranked(10) });
      // Avant « Top/Global », qui les engloberait : films et series separes.
      if (url.includes('Top/GlobalMovies')) return Promise.resolve({
        Items: [
          { Rank: 1, Name: 'Film absent', ProductionYear: 2026, PosterUrl: 'https://img/f.jpg', Item: null },
          { Rank: 2, Name: 'Film present', Item: { Id: 'gm', Name: 'Film present', ServerId: 'server-1', Type: 'Movie', IsFolder: false, ImageTags: { Primary: 't' } } }
        ]
      });
      if (url.includes('Top/GlobalSeries')) return Promise.resolve({
        Items: [
          { Rank: 1, Name: 'Serie presente', Item: { Id: 'gs', Name: 'Serie presente', ServerId: 'server-1', Type: 'Series', IsFolder: true, ImageTags: { Primary: 't' } } }
        ]
      });
      if (url.includes('Top/Global')) return Promise.resolve({
        Items: [
          { Rank: 1, Name: 'Absent & "cité"', ProductionYear: 2024, PosterUrl: 'https://img/x.jpg', Item: null },
          { Rank: 2, Name: 'Present', Item: { Id: 'idg', Name: 'Present', ServerId: 'server-1', IsFolder: false, ImageTags: { Primary: 't' } } }
        ]
      });
      if (url.includes('Rows/Returning') && window.__returningFail) return Promise.reject(new Error('panne'));
      if (url.includes('Rows/Returning') && window.__returningEmpty) return Promise.resolve({ Items: [] });
      if (url.includes('Rows/Returning')) return Promise.resolve({
        Items: [1, 2].map(i => ({
          Rank: i, Name: 'Serie ' + i,
          // D73 : la seconde a son dernier episode, la premiere vient d'un instantane d'avant.
          ...(i === 2 ? { SeasonNumber: 2, EpisodeNumber: 5 } : {}),
          // Une serie est un DOSSIER qui s'ouvre pourtant sur sa fiche : c'est cette
          // combinaison, absente du banc jusqu'ici, qui revelait le mauvais routage.
          Item: {
            Id: 'r' + i, Name: 'Serie ' + i, ServerId: 'server-1',
            Type: 'Series', IsFolder: true, ImageTags: { Primary: 'p' }
          }
        }))
      });
      if (url.includes('Rows/NeverPlayed') && window.__neverEmpty) return Promise.resolve({ Items: [] });
      if (url.includes('Rows/NeverPlayed')) return Promise.resolve({
        Items: [1, 2, 3].map(i => ({
          Rank: i, Score: 8.5, Name: 'Pepite ' + i,
          Item: { Id: 'n' + i, Name: 'Pepite ' + i, ServerId: 'server-1', IsFolder: false, ImageTags: { Primary: 'p' } }
        }))
      });
      if (url.includes('MediaCarousel/Studios')) return Promise.resolve({
        Items: [
          { Id: 's1', Name: 'A24', ItemCount: 12, Item: { Id: 's1', Name: 'A24', ServerId: 'server-1', Type: 'Studio', IsFolder: false, ImageTags: { Logo: 'lg' } } },
          { Id: 's2', Name: 'Studio <sans logo>', ItemCount: 5, Item: { Id: 's2', Name: 'Studio <sans logo>', ServerId: 'server-1', Type: 'Studio', IsFolder: false, ImageTags: {} } }
        ]
      });
      if (url.includes('MediaCarousel/Genres')) return Promise.resolve({
        Items: [
          { Id: 'g1', Name: 'Science-fiction', ItemCount: 40 },
          { Id: 'g2', Name: 'Comédie', ItemCount: 30 },
          { Id: 'g3', Name: 'Vide', ItemCount: 6 }
        ]
      });
      if (url.startsWith('Items?')) {
        if (window.__itemsFail) return Promise.reject(new Error('panne'));
        const q = new URLSearchParams(url.split('?')[1]);

        // Dernier film termine par l'utilisateur, point de depart de la recommandation.
        if (q.get('SortBy') === 'DatePlayed') {
          return Promise.resolve({
            Items: window.__noHistory
              ? []
              : window.__seedEpisode
              ? [{ Id: 'ep1', Name: 'Episode 3', Type: 'Episode', SeriesId: 'ser1' }]
              : [{ Id: 'seed1', Name: 'Blade <Runner>', Genres: ['Science-fiction', 'Thriller', 'Drame'] }]
          });
        }

        // La serie d'un episode regarde : ses genres servent de depart.
        if (q.get('Ids') === 'ser1') {
          return Promise.resolve({ Items: [{ Id: 'ser1', Name: 'Serie <Test>', Type: 'Series', Genres: ['Drame', 'Mystere', 'Crime'] }] });
        }

        // Titres partageant les genres du film de depart.
        if (q.get('Genres')) {
          return Promise.resolve({
            Items: Array.from({ length: 5 }, (_, i) => ({
              Id: 'b' + i, Name: 'Voisin ' + i, ServerId: 'server-1',
              IsFolder: false, ImageTags: { Primary: 'p' }
            }))
          });
        }

        const genre = q.get('GenreIds');
        if (genre === 'g3') return Promise.resolve({ Items: [] });
        return Promise.resolve({
          Items: Array.from({ length: 6 }, (_, i) => ({
            Id: genre + '-' + i, Name: 'Titre ' + genre + ' ' + i, ServerId: 'server-1',
            IsFolder: false, ImageTags: { Primary: 'p' }
          }))
        });
      }
      return Promise.reject(new Error('route inattendue ' + url));
    }
  };
};

await page.evaluate(stub);
// Compte les observateurs encore actifs : une rangee de genre retiree avant d'avoir ete vue
// gardait le sien (audit du 2026-10-24).
await page.evaluate(() => {
  const Natif = window.IntersectionObserver;
  window.__observateursActifs = 0;
  window.IntersectionObserver = function (cb, opts) {
    const o = new Natif(cb, opts);
    // L'observateur des affiches est unique et permanent par conception : il ne compte pas ici.
    if (opts && opts.rootMargin === '300px 500px') { return o; }
    let actif = false;
    const observe = o.observe.bind(o);
    const disconnect = o.disconnect.bind(o);
    o.observe = (el) => { if (!actif) { actif = true; window.__observateursActifs++; } observe(el); };
    o.disconnect = () => { if (actif) { actif = false; window.__observateursActifs--; } disconnect(); };
    return o;
  };
});
await page.evaluate(script);
await page.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });

// Affiches differees : celles qui sont a l'ecran se chargent, celles qui sont loin a droite ou en bas attendent.
await page.waitForFunction(
  () => Array.from(document.querySelectorAll('.mc-row .cardImageContainer')).some(n => n.style.backgroundImage),
  { timeout: 4000 });
const differees = await page.evaluate(() => {
  const toutes = Array.from(document.querySelectorAll('.mc-row .cardImageContainer'));
  return {
    chargees: toutes.filter(n => n.style.backgroundImage).length,
    enAttente: toutes.filter(n => n.hasAttribute('data-mc-bg')).length,
    total: toutes.length
  };
});
// Avant tout defilement, les rangees de genre differees montrent des silhouettes.
const beforeScroll = await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('.mc-row'));
  const genreRow = rows[rows.length - 1];
  return {
    skeletons: genreRow.querySelectorAll('.mc-skeleton').length,
    skeletonHidden: genreRow.querySelector('.mc-skeleton')?.getAttribute('aria-hidden')
  };
});

// Les rangees de genre se remplissent au defilement : on parcourt la page.
await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await page.waitForFunction(
  () => document.querySelectorAll('.mc-row .card').length >= 12
     || document.querySelectorAll('.mc-empty').length >= 1,
  { timeout: 8000 });
await page.waitForTimeout(600);

const result = await page.evaluate(() => {
  const container = document.querySelector('#homeTab .homeSectionsContainer');
  const rows = Array.from(container.querySelectorAll('.mc-row'));

  // Reproduction fidele de allowSwipe() de jellyfin-web/src/components/maintabsmanager.js
  function allowSwipe(target) {
    let parent = target;
    while (parent != null) {
      const cl = parent.classList;
      if (cl && (cl.contains('scrollX') || cl.contains('animatedScrollX'))) return false;
      parent = parent.parentNode;
    }
    return true;
  }

  const card = rows[0].querySelector('.mc-ranked');

  const measure = (el) => {
    const r = el.getBoundingClientRect();
    return [Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10];
  };

  return {
    order: Array.from(container.children).map(k =>
      k.className.split(' ').filter(c => c.startsWith('section') || c === 'mc-row').join('')),
    titles: rows.map(r => r.querySelector('.sectionTitle-cards').textContent),
    swipeBlocked: allowSwipe(card) === false,
    stripClasses: rows[0].querySelector('.mc-strip').className,
    noBadges: document.querySelectorAll('.mc-row-badge').length,
    noTileCounts: document.querySelectorAll('.mc-tile-count').length,
    allTimeCards: rows[1].querySelectorAll('.mc-ranked').length,
    returningCards: rows[3].querySelectorAll('.card').length,
    neverPlayedCards: rows[4].querySelectorAll('.card').length,
    becauseTitle: rows[5].querySelector('.sectionTitle-cards').textContent,
    becauseCards: rows[5].querySelectorAll('.card').length,
    becauseExcludesSeed: window.__calls.some(c => c.startsWith('Items?') && c.includes('ExcludeItemIds=seed1')),
    becauseGenreCount: (() => {
      const call = window.__calls.find(c => c.startsWith('Items?') && c.includes('Genres='));
      return call ? new URLSearchParams(call.split('?')[1]).get('Genres').split('|').length : 0;
    })(),
    studioLogo: !!rows[6].querySelector('.mc-tile-logo'),
    studioFallbackName: rows[6].querySelectorAll('.mc-tile .cardDefaultText').length,
    studioEscaped: rows[6].querySelector('.mc-tile .cardDefaultText')?.textContent,
    genreCards: rows[7].querySelectorAll('.card').length,
    genreEmptyMessage: rows[9].querySelector('.mc-empty')?.textContent,
    nativeVisible: Array.from(container.children)
      .filter(c => !c.classList.contains('mc-row') && !c.classList.contains('mc-hidden-native')).length,
    labelledBy: rows.every(r => {
      const id = r.getAttribute('aria-labelledby');
      return id && r.querySelector('#' + id);
    }),
    cardAria: card.querySelector('[aria-label]').getAttribute('aria-label'),
    // Routage : `appRouter.getRouteUrl` ouvre une serie sur sa FICHE bien qu'elle soit un
    // dossier, et un studio sur une liste filtree par `studioId`, jamais par `parentId`.
    movieHref: card.querySelector('a').getAttribute('href'),
    seriesHref: rows[3].querySelector('.card a').getAttribute('href'),
    studioHref: rows[6].querySelector('.mc-tile a').getAttribute('href'),
    arrowsHidden: Array.from(rows[0].querySelectorAll('.mc-arrow'))
      .every(a => a.getAttribute('tabindex') === '-1' && a.getAttribute('aria-hidden') === 'true'),
    listRoles: rows[0].querySelector('.mc-strip').getAttribute('role') === 'list'
      && card.getAttribute('role') === 'listitem',
    unavailableIsLink: !!rows[2].querySelector('.mc-unavailable a'),
    skeletonsLeft: document.querySelectorAll('.mc-row .mc-skeleton').length,
    // Parite avec une carte NATIVE presente sur la page. C'est le seul invariant
    // de dimension qui vaille desormais : la geometrie vient entierement de
    // jellyfin-web et du theme, plus d'un jeu de pixels que nous inventions.
    // La parite porte sur l'AFFICHE, plus sur la carte : une carte classee est
    // volontairement plus large, le chiffre occupant sa propre colonne a cote.
    box: measure(rows[0].querySelector('.mc-ranked .cardImageContainer')),
    nativeBox: measure(document.querySelector('#nativeReference .cardImageContainer')),
    textBox: measure(rows[0].querySelector('.mc-ranked .cardText-first')),
    nativeTextBox: measure(document.querySelector('#nativeReference .cardText-first')),
    rankStroke: getComputedStyle(rows[0]).getPropertyValue('--mc-rank-stroke').trim(),
    // Le chiffre est a COTE de l'affiche : il la chevauche par une marge negative,
    // et sa hauteur vaut celle de l'affiche.
    rankOverlap: (() => {
      const g = rows[0].querySelector('.mc-rank').getBoundingClientRect();
      const p = rows[0].querySelector('.mc-ranked .cardImageContainer').getBoundingClientRect();
      return { chevauche: Math.round(g.right - p.left) > 0, aGauche: Math.round(g.left) < Math.round(p.left) };
    })(),
    accentDefault: getComputedStyle(rows[0]).getPropertyValue('--mc-accent').trim(),
    genreBox: measure(rows[7].querySelector('.cardImageContainer')),
    // La largeur publiee dans `--mc-measured`, et les deux formes en presence.
    mesuree: getComputedStyle(document.querySelector('.sections'))
      .getPropertyValue('--mc-measured').trim(),
    afficheNativePortrait: Math.round(document.querySelector(
      '#nativeReference .cardScalable').getBoundingClientRect().width * 100) / 100,
    // Le piege : une carte PAYSAGE, native, placee AVANT nos rangees dans le DOM.
    piegePaysage: (() => {
      const b = document.querySelector('.overflowBackdropCard .cardScalable');
      const r = document.querySelector('.mc-row');
      if (!b || !r) return null;
      const avant = b.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING;
      return { present: !!avant,
        largeur: Math.round(b.getBoundingClientRect().width * 100) / 100 };
    })(),
    // Les vignettes de studio prennent la forme paysage native, pas un format maison.
    tileIsBackdrop: rows[6].querySelector('.mc-tile').classList.contains('overflowBackdropCard'),
    shapeClasses: rows[0].querySelector('.card').className.indexOf('overflowPortraitCard') !== -1
  };
});

// Compte les seules requetes des rangees de genre : la rangee personnalisee passe
// aussi par Items?, et la confondre avec elles laisserait passer une regression du
// chargement differe.
const genreCallsAtRest = await page.evaluate(
  () => window.__calls.filter(c => c.startsWith('Items?') && c.includes('GenreIds=')).length);
const becauseCallsAtRest = await page.evaluate(
  () => window.__calls.filter(c => c.startsWith('Items?') && !c.includes('GenreIds=')).length);
const callsBeforeRebuild = await page.evaluate(() => window.__calls.slice());

await page.evaluate(() => { document.body.appendChild(document.createElement('div')); });
await page.waitForTimeout(900);
const afterMutation = await page.evaluate(() => document.querySelectorAll('.mc-row').length);

await page.evaluate(() => {
  const c = document.querySelector('#homeTab .homeSectionsContainer');
  c.innerHTML = '<div class="verticalSection section0"><div class="card" data-type="CollectionFolder">Films</div></div>'
              + '<div class="verticalSection section1"></div>';
});
await page.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
// Deux reconstructions de plus : les observateurs des rangees disparues sont relaches.
for (let tour = 0; tour < 2; tour++) {
  await page.evaluate(() => {
    const c = document.querySelector('#homeTab .homeSectionsContainer');
    c.innerHTML = '<div class="verticalSection section0"><div class="card" data-type="CollectionFolder">Films</div></div>'
                + '<div class="verticalSection section1"></div>';
  });
  await page.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
}
await page.waitForTimeout(400);
const observateurs = await page.evaluate(() => ({
  actifs: window.__observateursActifs,
  // Une rangee de genre encore en silhouettes attend son observateur ; les autres n'en ont plus.
  enAttente: Array.from(document.querySelectorAll('.mc-row')).filter(r => r.querySelector('.mc-skeleton')).length
}));
const afterRebuild = await page.evaluate(() => document.querySelectorAll('.mc-row').length);

// PAUSE 12.1 — en quittant l'accueil, jellyfin-web 12.1 appelle pause() sur chaque
// .itemsContainer, sans verifier (homeSections.pause, lu dans son code). Sur une simple div,
// l'exception remontait jusqu'a React : ecran d'erreur en prod le 2026-09-28. Les sections
// natives du banc sont de simples div : elles recoivent le pause() d'un vrai
// emby-itemscontainer, pour ne mettre a l'epreuve que les notres.
const pause121 = await page.evaluate(() => {
  const accueil = document.querySelector('#homeTab .homeSectionsContainer');
  const notres = accueil.querySelectorAll('.mc-row .itemsContainer').length;
  accueil.querySelectorAll('.itemsContainer').forEach((e) => {
    if (!e.closest('.mc-row')) { e.pause = () => {}; }
  });
  try {
    for (const e of accueil.querySelectorAll('.itemsContainer')) { e.pause(); }
    return { notres, resultat: 'ok' };
  } catch (e) {
    return { notres, resultat: String(e) };
  }
});
await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await page.waitForTimeout(900);
const callsAfterRebuild = await page.evaluate(() => window.__calls.slice());

await page.evaluate(() => {
  document.body.style.background = '#101010';
  document.body.style.color = '#fff';
  document.body.style.fontFamily = 'Noto Sans, sans-serif';
});

// D1 : une couleur invalide ne doit pas atterrir telle quelle dans la feuille de style.
const injection = await browser.newPage({ viewport: { width: 1280, height: 900 } });
injection.on('pageerror', e => errors.push('pageerror(injection): ' + e.message));
await injection.addInitScript(() => {
  window.__accent = 'red;} body{display:none} .x{color:red';
});
await injection.goto('file://' + path.join(here, 'home.html'));
await injection.evaluate(stub);
await injection.evaluate(script);
await injection.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });

// D19 : le texte du bouton « Enregistrer » suit la luminance de l'accent choisi (noir sur jaune
// ou cyan clair, blanc sur le violet par defaut), jamais un blanc fixe.
const surAccent = {};
for (const couleur of ['#ffeb3b', '#00e5ff', '#775BF4', '#102a43', '#fe0']) {
  const pageAccent = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  pageAccent.on('pageerror', e => errors.push('pageerror(accent): ' + e.message));
  await pageAccent.addInitScript((c) => { window.__accent = c; }, couleur);
  await pageAccent.goto('file://' + path.join(here, 'home.html'));
  await pageAccent.evaluate(stub);
  await pageAccent.evaluate(script);
  await pageAccent.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
  surAccent[couleur] = await pageAccent.evaluate(() => {
    const css = document.getElementById('mc-styles').textContent;
    return {
      jeton: getComputedStyle(document.querySelector('.mc-row')).getPropertyValue('--mc-on-accent').trim(),
      regle: /\.mc-prefs-save\{[^}]*color:var\(--mc-on-accent\)/.test(css)
    };
  });
  await pageAccent.close();
}

const accent = await injection.evaluate(() => {
  const row = document.querySelector('.mc-row');
  return {
    css: document.getElementById('mc-styles').textContent,
    applied: getComputedStyle(row).getPropertyValue('--mc-accent').trim(),
    bodyVisible: getComputedStyle(document.body).display !== 'none'
  };
});
await injection.close();

// AUDIT 2026-11 : bibliotheques exclues. Les rangees qui interrogent /Items elles-memes
// (genres, « Parce que ») se restreignent alors aux bibliotheques publiees, une requete par
// bibliotheque ; sans exclusion, elles gardent une seule requete.
const scoped = await browser.newPage({ viewport: { width: 1280, height: 900 } });
scoped.on('pageerror', e => errors.push('pageerror(scoped): ' + e.message));
await scoped.addInitScript(() => {
  window.__libraryIds = ['libA', 'libB'];
});
await scoped.goto('file://' + path.join(here, 'home.html'));
await scoped.evaluate(stub);
await scoped.evaluate(script);
await scoped.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
await scoped.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await scoped.waitForTimeout(900);
const scopedCalls = await scoped.evaluate(() => window.__calls.filter(c => c.startsWith('Items?')));
await scoped.close();
const unscopedCalls = await page.evaluate(() => window.__calls.filter(c => c.startsWith('Items?')));

// Plusieurs bibliotheques, toutes en panne : la rangee de genre doit dire la panne, pas « aucun titre ».
const bibsPanne = await browser.newPage({ viewport: { width: 1280, height: 900 } });
bibsPanne.on('pageerror', e => errors.push('pageerror(panne bibliotheques): ' + e.message));
await bibsPanne.addInitScript(() => { window.__libraryIds = ['libA', 'libB']; window.__itemsFail = true; });
await bibsPanne.goto('file://' + path.join(here, 'home.html'));
await bibsPanne.evaluate(stub);
await bibsPanne.evaluate(script);
await bibsPanne.waitForSelector('.mc-row', { timeout: 8000 });
await bibsPanne.waitForTimeout(500);
await bibsPanne.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await bibsPanne.waitForTimeout(900);
const textePanne = await bibsPanne.evaluate(() => document.body.innerText);
// La panne levee, l'accueil reconstruit redemande les titres au lieu de servir la liste vide.
const avantRetour = await bibsPanne.evaluate(() => {
  window.__itemsFail = false;
  const n = window.__calls.filter(c => c.startsWith('Items?')).length;
  document.querySelector('#homeTab .homeSectionsContainer').innerHTML =
    '<div class="verticalSection section0"><div class="card" data-type="CollectionFolder">Films</div></div>'
    + '<div class="verticalSection section1"></div>';
  window.scrollTo(0, 0);
  return n;
});
await bibsPanne.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
await bibsPanne.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await bibsPanne.waitForTimeout(900);
const apresPanne = await bibsPanne.evaluate((n) => ({
  appels: window.__calls.filter(c => c.startsWith('Items?')).length - n,
  titres: Array.from(document.querySelectorAll('.mc-row .card')).filter(c => c.textContent.includes('Titre g1')).length
}), avantRetour);
await bibsPanne.close();

// Les rangees sont construites hors du document puis placees : leurs affiches doivent etre
// observees des la pose. Un minuteur de 100 ms arme a la pose sert d'echeance (ordre des
// minuteurs, pas de mesure de duree).
const pose = await browser.newPage({ viewport: { width: 1280, height: 900 } });
pose.on('pageerror', e => errors.push('pageerror(pose): ' + e.message));
await pose.goto('file://' + path.join(here, 'home.html'));
await pose.evaluate(stub);
await pose.evaluate(() => {
  let observees = 0;
  const observe = window.IntersectionObserver.prototype.observe;
  window.IntersectionObserver.prototype.observe = function (el) {
    if (el.hasAttribute('data-mc-bg')) { observees++; }
    return observe.call(this, el);
  };
  window.__pose = new Promise((resolve) => {
    const guet = new MutationObserver(() => {
      if (!document.querySelector('.mc-row')) { return; }
      guet.disconnect();
      window.setTimeout(() => resolve({ observees }), 100);
    });
    guet.observe(document.body, { childList: true, subtree: true });
  });
});
await pose.evaluate(script);
const poseRapide = await pose.evaluate(() => window.__pose);
await pose.close();

// Troisieme passage : un theme charge APRES nos styles, comme le Custom CSS de Jellyfin.
const themed = await browser.newPage({ viewport: { width: 1280, height: 900 } });
themed.on('pageerror', e => errors.push('pageerror(theme): ' + e.message));
await themed.goto('file://' + path.join(here, 'home.html'));
await themed.evaluate(stub);
await themed.evaluate(script);
await themed.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
await themed.evaluate(() => document.documentElement.classList.add('layout-desktop'));
await themed.addStyleTag({ path: path.join(here, 'theme-excerpt.css') });
await themed.waitForTimeout(300);

const theme = await themed.evaluate(() => {
  const row = document.querySelector('.mc-row');
  const strip = row.querySelector('.mc-strip');
  const poster = row.querySelector('.cardScalable');
  const styleTag = document.getElementById('mc-styles');
  const themeTag = document.querySelector('style:last-of-type');
  return {
    themeLoadedAfter: styleTag.compareDocumentPosition(themeTag) & Node.DOCUMENT_POSITION_FOLLOWING ? true : false,
    // Le jeton du theme doit etre adopte : 10 % de la largeur de la bande.
    stripPadding: getComputedStyle(strip).paddingLeft,
    // Le retrait de .375em (6 px) compense le padding porte par `.card`.
    expectedPadding: (strip.clientWidth * 0.10 - 6).toFixed(0),
    // Notre rangee SUIT desormais la regle .verticalSection du theme, comme les
    // sections natives : c'est ce qui la fait respirer au meme rythme qu'elles.
    rowMarginBottom: getComputedStyle(row).marginBottom,
    // Sous un theme aussi, nos cartes restent identiques aux cartes natives.
    cardWidth: Math.round(
      row.querySelector('.card .cardImageContainer').getBoundingClientRect().width * 10) / 10,
    nativeCardWidth: Math.round(
      document.querySelector('#nativeReference .cardImageContainer').getBoundingClientRect().width * 10) / 10,
    cardRadius: getComputedStyle(poster.querySelector('.cardImageContainer')).borderTopLeftRadius,
    nativeCardRadius: getComputedStyle(
      document.querySelector('#nativeReference .cardImageContainer')).borderTopLeftRadius,
    nativeRowMargin: getComputedStyle(document.getElementById('nativeReference')).marginBottom,
    // `--cardWidth` de Jellyfin contient un POURCENTAGE, resolu contre la boite de
    // contenu de la bande. Les themes ne padent qu'a gauche : la moindre respiration
    // ajoutee a droite retrecit notre boite et elargit toutes nos affiches. La
    // respiration de fin doit donc etre une cale, jamais un padding.
    // Une carte classee doit s'ELARGIR pour loger son chiffre, et son affiche ne doit
    // jamais deborder de sa carte : la carte suivante serait peinte par-dessus.
    carteClassee: Math.round(row.querySelector('.mc-ranked').getBoundingClientRect().width),
    carteNative: Math.round(
      document.querySelector('#nativeReference .card').getBoundingClientRect().width),
    afficheDeborde: (() => {
      const c = row.querySelector('.mc-ranked').getBoundingClientRect();
      const p = row.querySelector('.mc-ranked .cardImageContainer').getBoundingClientRect();
      return Math.round(p.right - c.right) > 1;
    })(),
    stripPaddingRight: getComputedStyle(strip).paddingRight,
    // « Absent de la bibliotheque » doit se lire au repos, malgre la regle du theme qui masque la seconde ligne.
    absentAuRepos: (() => {
      const ligne = document.querySelector('.mc-row .mc-unavailable .cardText-secondary');
      const g = getComputedStyle(ligne);
      return { opacite: g.opacity, hauteurMax: g.maxHeight, hauteur: Math.round(ligne.getBoundingClientRect().height),
        carteSurvolable: !!ligne.closest('.card-hoverable') };
    })(),
    caleDeFin: getComputedStyle(strip, '::after').content,
    // Et le bord gauche de la premiere carte doit tomber sur celui de la reference.
    bordGauche: (() => {
      const n = document.querySelector('#nativeReference .card').getBoundingClientRect().left;
      const o = strip.querySelector('.card').getBoundingClientRect().left;
      return Math.round(Math.abs(n - o) * 100) / 100;
    })()
  };
});
await themed.close();

// Les cartes classees sont JOINTIVES : leur largeur vaut exactement celle de leur
// contenu. L'agrandissement au survol — 1,06 chez ElegantFin — deborde donc sur la carte
// voisine, qui est peinte apres et recouvrait l'affiche agrandie en la rognant a droite.
const survol = await browser.newPage({ viewport: { width: 1280, height: 900 } });
survol.on('pageerror', e => errors.push('pageerror(survol): ' + e.message));
await survol.goto('file://' + path.join(here, 'home.html'));
await survol.evaluate(stub);
await survol.evaluate(script);
await survol.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
await survol.addStyleTag({ path: path.join(here, 'theme-excerpt.css') });
// Le theme d'essai agrandit l'affiche au survol, comme le font les vrais.
await survol.addStyleTag({
  content: '.card-hoverable:hover .cardScalable{transform:scale(1.06);}'
});
await survol.waitForTimeout(250);
await survol.hover('.mc-row .mc-ranked');
await survol.waitForTimeout(250);

const hover = await survol.evaluate(() => {
  const carte = document.querySelector('.mc-row .mc-ranked');
  const cs = getComputedStyle(carte);
  const voisine = carte.nextElementSibling;
  return {
    // La carte survolee doit passer DEVANT ses voisines, sinon l'agrandissement est rogne.
    zIndex: cs.zIndex,
    positionnee: cs.position !== 'static',
    agrandie: getComputedStyle(carte.querySelector('.cardScalable')).transform !== 'none',
    // Et la voisine ne doit pas, elle, se hisser au meme plan.
    zIndexVoisine: voisine ? getComputedStyle(voisine).zIndex : 'aucune',
    // `contain: content` inclut la PEINTURE, qui decoupe net ce qui depasse de la carte.
    // Une carte classee fait exactement la largeur de son contenu : l'agrandissement au
    // survol est alors tranche sur sa droite.
    confinement: cs.contain,
    peintureConfinee: cs.contain.split(' ').some(v => v === 'paint' || v === 'content'
      || v === 'strict')
  };
});
await survol.close();


// Un theme qui declare la gouttiere « 0 », SANS UNITE. La valeur reste valide pour
// `margin-right` mais elle est invalide dans un `calc()` : tant que notre gouttiere
// large en dependait, la marge des rangees sans rang retombait a zero, en silence.
const zeroGapPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
zeroGapPage.on('pageerror', e => errors.push('pageerror(zerogap): ' + e.message));
await zeroGapPage.goto('file://' + path.join(here, 'home.html'));
await zeroGapPage.evaluate(stub);
await zeroGapPage.evaluate(script);
await zeroGapPage.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
await zeroGapPage.addStyleTag({ content: ':root{--itemColumnGap:0;--sidePadding:0}' });
await zeroGapPage.waitForTimeout(200);
const zeroGap = await zeroGapPage.evaluate(() => ({
  // Plus aucune de nos regles ne lit `--itemColumnGap` : un theme qui le declare
  // « 0 », sans unite, ne peut plus rendre un `calc()` invalide chez nous.
  readsColumnGapToken: document.getElementById('mc-styles').textContent.indexOf('--itemColumnGap') !== -1,
  cardWidth: document.querySelector('.mc-row .card').getBoundingClientRect().width,
  stripPadding: parseFloat(getComputedStyle(document.querySelector('.mc-row .mc-strip')).paddingLeft)
}));
await zeroGapPage.close();

// Un compte sans historique : la rangee personnalisee doit simplement ne pas exister,
// plutot que d'afficher un titre vide ou une bande sans carte.
const fresh = await browser.newPage({ viewport: { width: 1280, height: 900 } });
fresh.on('pageerror', e => errors.push('pageerror(fresh): ' + e.message));
await fresh.addInitScript(() => { window.__noHistory = true; });
await fresh.goto('file://' + path.join(here, 'home.html'));
await fresh.evaluate(stub);
await fresh.evaluate(script);
await fresh.waitForFunction(() => document.querySelectorAll('.mc-row').length === 9, { timeout: 8000 });

const freshRows = await fresh.evaluate(() => ({
  titles: Array.from(document.querySelectorAll('.mc-row .sectionTitle-cards')).map(t => t.textContent),
  // Les rangees de genre sont volontairement vides tant qu'elles n'ont pas defile ;
  // ce qui compte ici est qu'aucune rangee ne porte un titre vide ou tronque.
  blankTitles: Array.from(document.querySelectorAll('.mc-row .sectionTitle-cards'))
    .filter(t => !t.textContent.trim()).length
}));
await fresh.close();

// « Parce que tu as regarde » : seuls des titres pas encore vus sont proposes (IsPlayed=false),
// et le dernier titre vu peut etre un episode, dont la serie sert alors de depart.
const requetesBecause = await page.evaluate(() => window.__calls.filter(c => c.startsWith('Items?') && c.includes('Genres=')));
const depuisSerie = await browser.newPage({ viewport: { width: 1280, height: 900 } });
depuisSerie.on('pageerror', e => errors.push('pageerror(depuis serie): ' + e.message));
await depuisSerie.addInitScript(() => { window.__seedEpisode = true; });
await depuisSerie.goto('file://' + path.join(here, 'home.html'));
await depuisSerie.evaluate(stub);
await depuisSerie.evaluate(script);
await depuisSerie.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
const becauseSerie = await depuisSerie.evaluate(() => {
  const appels = window.__calls.filter(c => c.startsWith('Items?'));
  const voisins = appels.find(c => c.includes('Genres='));
  const q = voisins ? new URLSearchParams(voisins.split('?')[1]) : null;
  return {
    titre: Array.from(document.querySelectorAll('.mc-row .sectionTitle-cards')).map(t => t.textContent)
      .find(t => t.indexOf('Parce que') === 0),
    exclut: q ? q.get('ExcludeItemIds') : null,
    genres: q ? q.get('Genres') : null,
    nonVus: q ? q.get('IsPlayed') : null
  };
});
await depuisSerie.close();

// Ordre configure : le rendu doit le suivre, ignorer les identifiants inconnus et
// ajouter en fin les rangees absentes de la liste.
const ordered = await browser.newPage({ viewport: { width: 1280, height: 900 } });
ordered.on('pageerror', e => errors.push('pageerror(ordered): ' + e.message));
await ordered.addInitScript(() => {
  window.__rowOrder = 'genres,local,global,returning,neverplayed,because,studios,inconnue';
});
await ordered.goto('file://' + path.join(here, 'home.html'));
await ordered.evaluate(stub);
await ordered.evaluate(script);
await ordered.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
const orderedTitles = await ordered.evaluate(
  () => Array.from(document.querySelectorAll('.mc-row .sectionTitle-cards')).map(t => t.textContent));
// Sans gestion des natives, celles-ci gardent leur place et nos rangees restent groupees.
const orderedNative = await ordered.evaluate(() => {
  const kids = Array.from(document.querySelector('#homeTab .homeSectionsContainer').children);
  const seen = [];
  kids.forEach(k => {
    const tag = k.classList.contains('mc-row') ? 'mc-row'
      : (k.className.match(/section\d+/) || [null])[0];
    if (tag && (tag !== 'mc-row' || seen[seen.length - 1] !== 'mc-row')) seen.push(tag);
  });
  return seen;
});
await ordered.close();

// Gestion des natives : l'ordre configure vaut pour tout le monde.
//
// On installe AVANT le rendu le meme observateur qu'Editor's Choice : il relance son
// injection des qu'un noeud portant « section0 » est ajoute, et un MutationObserver
// rapporte un noeud DEPLACE comme ajoute. Reinserer une section deja bien placee lui
// faisait donc afficher une deuxieme banniere.
const nativePage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
nativePage.on('pageerror', e => errors.push('pageerror(native): ' + e.message));
await nativePage.addInitScript(() => {
  window.__section0Readds = 0;
  document.addEventListener('DOMContentLoaded', () => {
    new MutationObserver(records => {
      records.forEach(r => {
        Array.prototype.forEach.call(r.addedNodes, n => {
          if (n.classList && n.classList.contains('section0')) {
            window.__section0Readds++;
          }
        });
      });
    }).observe(document.body, { childList: true, subtree: true });
  });
  window.__manageNatives = true;
  // Reprise en tete, puis les bibliotheques, nos rangees, prochainement, derniers ajouts.
  window.__rowOrder = 'native:resume,local,native:smalllibrarytiles,global,returning,'
    + 'neverplayed,because,studios,genres,native:nextup,native:latestmedia';
});
await nativePage.goto('file://' + path.join(here, 'home.html'));
await nativePage.evaluate(stub);
await nativePage.evaluate(script);
await nativePage.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
await nativePage.evaluate(() => {
  const c = document.querySelector('#homeTab .homeSectionsContainer');
  const foreign = document.createElement('div');
  foreign.className = 'verticalSection otherPluginRow';
  c.appendChild(foreign);
});
// Un second rendu ne doit produire aucun deplacement : les mutations du conteneur
// font reagir d'autres plugins, qui reinjectent alors leur contenu pour rien.
const movesOnSecondRender = await nativePage.evaluate(() => new Promise(resolve => {
  const c = document.querySelector('#homeTab .homeSectionsContainer');
  let moves = 0;
  const observer = new MutationObserver(records => {
    records.forEach(r => { moves += r.addedNodes.length + r.removedNodes.length; });
  });
  observer.observe(c, { childList: true });
  // Force un nouveau passage du script sans reconstruire le conteneur.
  window.dispatchEvent(new Event('hashchange'));
  setTimeout(() => { observer.disconnect(); resolve(moves); }, 1200);
}));

const nativeOrder = await nativePage.evaluate(() => ({
  layout: Array.from(document.querySelector('#homeTab .homeSectionsContainer').children)
    .map(k => k.classList.contains('mc-row') ? 'mc-row'
      : (k.className.match(/section\d+/) || ['autre'])[0])
    .filter(t => t !== 'autre'),
  prefsRequested: window.__prefsCalls === 1,
  foreignSurvives: !!document.querySelector('.otherPluginRow'),
  section0Readds: window.__section0Readds
}));
nativeOrder.movesOnSecondRender = movesOnSecondRender;
await nativePage.close();

// jellyfin-web rend DIX sections, pas huit : une section descendue en neuvieme
// position existe bel et bien dans les preferences du compte.
const deepPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
deepPage.on('pageerror', e => errors.push('pageerror(deep): ' + e.message));
await deepPage.addInitScript(() => {
  window.__manageNatives = true;
  window.__customPrefs = {
    homesection0: 'smalllibrarytiles', homesection1: 'resume', homesection2: 'resumeaudio',
    homesection3: 'resumebook', homesection4: 'livetv', homesection5: 'latestmedia',
    homesection6: 'none', homesection7: 'none', homesection8: 'nextup', homesection9: 'none'
  };
  window.__rowOrder = 'native:nextup,native:smalllibrarytiles,local,alltime,global,'
    + 'returning,neverplayed,because,studios,genres';
});
await deepPage.goto('file://' + path.join(here, 'home.html'));
await deepPage.evaluate(() => {
  const c = document.querySelector('#homeTab .homeSectionsContainer');
  for (let i = 4; i < 10; i++) {
    const d = document.createElement('div');
    d.className = 'verticalSection section' + i;
    c.appendChild(d);
  }
});
await deepPage.evaluate(stub);
await deepPage.evaluate(script);
await deepPage.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
const deepFirst = await deepPage.evaluate(() =>
  document.querySelector('#homeTab .homeSectionsContainer').firstElementChild.className);
await deepPage.close();

// Une section native DEPLACEE doit conserver sa liaison aux donnees.
//
// `emby-itemscontainer.detachedCallback` met `fetchData` a null, et `loadSection` de
// jellyfin-web ne la reassigne jamais : un simple insertBefore rendait la section
// definitivement incapable de se charger. C'est ce qui vidait « A suivre ».
const bindingPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
bindingPage.on('pageerror', e => errors.push('pageerror(binding): ' + e.message));
await bindingPage.addInitScript(() => {
  window.__manageNatives = true;
  window.__customPrefs = { homesection0: 'smalllibrarytiles', homesection1: 'resume', homesection2: 'nextup' };
  // « nextup » est demande en DERNIER : la section doit donc etre deplacee.
  window.__rowOrder = 'native:smalllibrarytiles,local,alltime,global,returning,'
    + 'neverplayed,because,studios,genres,native:resume,native:nextup';
});
await bindingPage.goto('file://' + path.join(here, 'home.html'));
// `disconnectedCallback` est SYNCHRONE : un MutationObserver ne le simule pas
// fidelement. Un vrai element personnalise est le seul moyen de reproduire l'ordre
// des operations que subit `emby-itemscontainer` pendant un insertBefore.
await bindingPage.evaluate(() => {
  window.__resumed = 0;
  class FakeItemsContainer extends HTMLDivElement {
    disconnectedCallback() {
      this.fetchData = null;
      this.getItemsHtml = null;
      this.parentContainer = null;
    }
    resume() { window.__resumed++; }
  }
  customElements.define('mc-fake-itemscontainer', FakeItemsContainer, { extends: 'div' });

  const section = document.querySelector('#homeTab .homeSectionsContainer .section2');
  section.innerHTML = '<h2 class="sectionTitle">A suivre</h2>'
    + '<div is="mc-fake-itemscontainer" class="itemsContainer"></div>';
  const ic = section.querySelector('.itemsContainer');
  ic.fetchData = () => Promise.resolve({ Items: [] });
  ic.getItemsHtml = () => '';
  ic.parentContainer = section;
});
await bindingPage.evaluate(stub);
await bindingPage.evaluate(script);
await bindingPage.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
await bindingPage.waitForTimeout(300);
const binding = await bindingPage.evaluate(() => {
  const ic = document.querySelector('#homeTab .homeSectionsContainer .section2 .itemsContainer');
  return { deplacee: !!ic, liaison: typeof (ic && ic.fetchData), relancee: window.__resumed > 0 };
});
await bindingPage.close();

// Valeur heritee : un compte ancien peut porter `folders` la ou Jellyfin ecrit
// aujourd'hui `smalllibrarytiles`. jellyfin-web la traduit avant de rendre
// (`homesections.js`) ; nous devons faire de meme, sinon `native:smalllibrarytiles`
// ne designe aucune section et les bibliotheques ne sont jamais placees.
// L'ordre place les bibliotheques APRES deux de nos rangees : il faut donc que la
// section soit reellement DEPLACEE. Un ordre qui la laisserait en tete passerait
// aussi bien avec qu'sans la traduction, et ne prouverait rien.
const legacyOrder = 'local,alltime,native:smalllibrarytiles,global,returning,'
  + 'neverplayed,because,studios,genres';

async function nativeOrderWith(section0) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', e => errors.push('pageerror(legacy): ' + e.message));
  await page.addInitScript(([first, order]) => {
    window.__manageNatives = true;
    window.__customPrefs = { homesection0: first, homesection1: 'resume', homesection2: 'latestmedia' };
    window.__rowOrder = order;
  }, [section0, legacyOrder]);
  await page.goto('file://' + path.join(here, 'home.html'));
  await page.evaluate(stub);
  await page.evaluate(script);
  await page.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
  const shape = await page.evaluate(() =>
    Array.from(document.querySelector('#homeTab .homeSectionsContainer').children)
      .map(k => k.classList.contains('mc-row') ? 'mc-row' : (k.className.match(/section\d+/) || ['?'])[0])
      .join(','));
  await page.close();
  return shape;
}

const modernFolders = await nativeOrderWith('smalllibrarytiles');
const legacyFolders = await nativeOrderWith('folders');

// Interface televiseur : getAllSectionsToShow prepend une section de bibliotheques
// quand l'ordre du compte n'en contient aucune, et tout glisse d'un cran. Onze
// `.section{N}` au lieu de dix : c'est ce qui permet de le reconnaitre.
const tvPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
tvPage.on('pageerror', e => errors.push('pageerror(tv): ' + e.message));
await tvPage.addInitScript(() => {
  window.__manageNatives = true;
  window.__customPrefs = { homesection0: 'resume', homesection1: 'nextup' };
  window.__rowOrder = 'native:nextup,local,alltime,global,returning,neverplayed,'
    + 'because,studios,genres,native:resume';
});
await tvPage.goto('file://' + path.join(here, 'home.html'));
await tvPage.evaluate(() => {
  const c = document.querySelector('#homeTab .homeSectionsContainer');
  for (let i = 4; i < 11; i++) {
    const d = document.createElement('div');
    d.className = 'verticalSection section' + i;
    c.appendChild(d);
  }
});
await tvPage.evaluate(stub);
await tvPage.evaluate(script);
await tvPage.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
const tvLayout = await tvPage.evaluate(() =>
  Array.from(document.querySelector('#homeTab .homeSectionsContainer').children)
    .map(k => k.classList.contains('mc-row') ? 'mc-row' : (k.className.match(/section\d+/) || ['autre'])[0]));
await tvPage.close();

// Personnalisation par compte. La page de configuration du plugin est reservee aux
// administrateurs : ce panneau est le seul endroit ou un compte ordinaire peut regler
// ses rangees, il doit donc s'ouvrir depuis la page d'accueil elle-meme.
const prefsPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
prefsPage.on('pageerror', e => errors.push('pageerror(prefs): ' + e.message));
await prefsPage.addInitScript(() => { window.__allowPrefs = true; });
await prefsPage.goto('file://' + path.join(here, 'home.html'));
await prefsPage.evaluate(stub);
await prefsPage.evaluate(script);
await prefsPage.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });

const prefs = await prefsPage.evaluate(() => ({
  boutons: document.querySelectorAll('.mc-prefs-open').length,
  surNotreRangee: !!document.querySelector('.mc-row .mc-row-header .mc-prefs-open'),
  panneauAvant: document.querySelectorAll('.mc-prefs').length,
  // D11 : la roue est une icone dessinee, pas un emoji dont l'aspect change d'un telephone a l'autre.
  roueSvg: !!document.querySelector('.mc-prefs-open svg'),
  roueEmoji: /[⚙]/.test(document.querySelector('.mc-prefs-open').textContent),
  css: document.getElementById('mc-styles').textContent
}));

// EN-TETE — le bouton regle tout l'accueil : a droite de l'en-tete, nomme, montre au survol.
const etatBouton = () => prefsPage.evaluate(() => {
  const b = document.querySelector('.mc-prefs-open');
  const entete = b.parentElement.getBoundingClientRect();
  const titre = b.parentElement.querySelector('h2').getBoundingClientRect();
  const r = b.getBoundingClientRect();
  const icone = b.querySelector('svg').getBoundingClientRect().height / parseFloat(getComputedStyle(b).fontSize);
  return { icone, couleur: getComputedStyle(b).color, opacite: Number(getComputedStyle(b).opacity), texte: b.textContent.trim(),
    aDroite: entete.right - r.right < entete.width * 0.08 && r.left - titre.right > 100,
    nom: b.getAttribute('aria-label') };
});
await prefsPage.mouse.move(0, 0);
await prefsPage.waitForTimeout(400);
const boutonRepos = await etatBouton();
await prefsPage.hover('.mc-row .mc-strip');
await prefsPage.waitForTimeout(400);
const boutonSurvol = await etatBouton();
await prefsPage.mouse.move(0, 0);
await prefsPage.focus('.mc-prefs-open');
await prefsPage.waitForTimeout(400);
const boutonFocus = await etatBouton();
await prefsPage.evaluate(() => document.activeElement.blur());

const doigt = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const doigtPage = await doigt.newPage();
await doigtPage.addInitScript(() => { window.__allowPrefs = true; });
await doigtPage.goto('file://' + path.join(here, 'home.html'));
await doigtPage.evaluate(stub);
await doigtPage.evaluate(script);
await doigtPage.waitForSelector('.mc-prefs-open', { state: 'attached', timeout: 8000 });
await doigtPage.waitForTimeout(500);
const boutonTactile = await doigtPage.evaluate(() => Number(getComputedStyle(document.querySelector('.mc-prefs-open')).opacity));
await doigt.close();

// Ouverture, puis une ligne par rangee ordonnee.
await prefsPage.click('.mc-prefs-open');
const ouvert = await prefsPage.evaluate(() => {
  const items = Array.from(document.querySelectorAll('.mc-prefs li'));
  return {
    lignes: items.length,
    premiere: items[0].getAttribute('data-row'),
    monterDesactive: items[0].querySelector('.mc-prefs-up').disabled,
    descendreDesactive: items[items.length - 1].querySelector('.mc-prefs-down').disabled,
    modal: document.querySelector('.mc-prefs').getAttribute('aria-modal')
  };
});

// Foyer en bout de liste : la derniere place desactive la fleche cliquee, le focus passe a
// l'autre fleche de la ligne au lieu de tomber sur le corps de la page.
const focusBout = await prefsPage.evaluate(() => {
  const items = Array.from(document.querySelectorAll('.mc-prefs li'));
  const bouton = items[items.length - 2].querySelector('.mc-prefs-down');
  bouton.focus();
  bouton.click();
  const actif = document.activeElement;
  const resultat = {
    surLaLigne: !!actif && actif.closest('li') === document.querySelectorAll('.mc-prefs li')[items.length - 1],
    surUneFleche: !!actif && actif.classList.contains('mc-prefs-up'),
    pasLeCorps: actif !== document.body
  };
  actif.click();
  return resultat;
});

// On decoche la premiere rangee, on descend la deuxieme, puis on enregistre.
await prefsPage.evaluate(() => {
  document.querySelector('.mc-prefs li input[type=checkbox]').checked = false;
  document.querySelectorAll('.mc-prefs li')[1].querySelector('.mc-prefs-down').click();
});
await prefsPage.click('.mc-prefs-save');
await prefsPage.waitForFunction(() => (window.__ajax || []).length === 1, { timeout: 4000 });

const enregistre = await prefsPage.evaluate(() => {
  const call = window.__ajax[0];
  return {
    methode: call.type,
    route: call.url,
    premiereMasquee: call.body.ShowLocalRow,
    ordre: call.body.RowOrder,
    couleur: call.body.HighlightColor,
    echelle: call.body.RankNumberScale,
    ferme: document.querySelectorAll('.mc-prefs').length === 0
  };
});

// Reinitialisation : le compte revient aux reglages du serveur.
await prefsPage.waitForSelector('.mc-prefs-open');
await prefsPage.click('.mc-prefs-open');
await prefsPage.click('.mc-prefs-reset');
await prefsPage.waitForTimeout(600);
await prefsPage.click('.mc-prefs-reset');
await prefsPage.waitForFunction(() => (window.__ajax || []).length === 2, { timeout: 4000 });
const reinitialise = await prefsPage.evaluate(() => window.__ajax[1].type);

// Sans l'autorisation du serveur, aucun bouton n'est propose.
const sansPrefs = await browser.newPage({ viewport: { width: 1280, height: 900 } });
sansPrefs.on('pageerror', e => errors.push('pageerror(sansprefs): ' + e.message));
await sansPrefs.goto('file://' + path.join(here, 'home.html'));
await sansPrefs.evaluate(stub);
await sansPrefs.evaluate(script);
await sansPrefs.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
const prefsInterdites = await sansPrefs.evaluate(() => document.querySelectorAll('.mc-prefs-open').length);
await sansPrefs.close();
await prefsPage.close();

// Un theme clair : la couleur est lue sur la page, pas sur un media query que les
// themes Jellyfin ne declenchent jamais.
const light = await browser.newPage({ viewport: { width: 1280, height: 900 } });
light.on('pageerror', e => errors.push('pageerror(light): ' + e.message));
await light.goto('file://' + path.join(here, 'home.html'));
await light.evaluate(() => { document.body.style.background = '#f2f2f2'; });
await light.evaluate(stub);
await light.evaluate(script);
await light.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
const lightMode = await light.evaluate(() => {
  const row = document.querySelector('.mc-row');
  return {
    flagged: document.querySelectorAll('.mc-row.mc-on-light').length,
    // Le chiffre est pose sur le voile, pas sur la page : il reste blanc quel que soit
    // le theme. C'est tout l'interet du voile, et ce que les anciens contour et halo,
    // qui devaient s'inverser, ne savaient pas faire.
    contourFonce: (() => {
      const v = getComputedStyle(row).getPropertyValue('--mc-rank-stroke');
      const m = v.match(/hsl\(\s*\d+\s*,\s*\d+%\s*,\s*(\d+)%/);
      return m ? Number(m[1]) > 50 : false;
    })(),
    // Seule la COULEUR du contour suit la page claire. La geometrie, elle, ne bouge
    // pas : l'affiche garde sa taille native et le chiffre son chevauchement. C'est ce
    // qui distingue un reglage de teinte d'une mise en page qui se reorganise.
    aucunVoileResiduel: document.querySelectorAll('.mc-rank-scrim').length === 0,
    afficheIntacte: (() => {
      const a = row.querySelector('.mc-ranked .cardImageContainer').getBoundingClientRect();
      const n = document.querySelector('#nativeReference .cardImageContainer').getBoundingClientRect();
      return Math.abs(a.width - n.width) < 0.5;
    })()
  };
});
await light.close();

// SEPARES — demande d'Elie le 2026-09-28 : le Top mondial en deux rangees, films puis
// series, chacune avec ses propres places. Elles suivent la meme rangee « global ».
const separes = await browser.newPage({ viewport: { width: 1280, height: 900 } });
separes.on('pageerror', e => errors.push('pageerror(separes): ' + e.message));
await separes.addInitScript(() => { window.__globalSplit = true; });
await separes.goto('file://' + path.join(here, 'home.html'));
await separes.evaluate(stub);
await separes.evaluate(script);
await separes.waitForFunction(() => document.querySelectorAll('.mc-row').length === 11, { timeout: 8000 });
const topSepare = await separes.evaluate(() => {
  const titres = Array.from(document.querySelectorAll('.mc-row .sectionTitle')).map(h => h.textContent);
  const films = titres.indexOf('Top 10 des films');
  return {
    titres,
    aLaSuite: films >= 0 && titres[films + 1] === 'Top 10 des séries',
    melange: titres.includes('Top 10 mondial'),
    classees: Array.from(document.querySelectorAll('.mc-row'))
      .filter(r => /Top 10 des (films|séries)/.test(r.textContent) && r.querySelector('.mc-ranked')).length,
    appels: [...new Set(window.__calls.filter(u => u.includes('Top/Global')).map(u => u.split('?')[0]))].sort()
  };
});
await separes.close();

// Second passage, sections natives masquees.
const hidePage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
hidePage.on('pageerror', e => errors.push('pageerror(hide): ' + e.message));
await hidePage.addInitScript(() => { window.__hideNative = true; });
await hidePage.goto('file://' + path.join(here, 'home.html'));
await hidePage.evaluate(stub);
await hidePage.evaluate(script);
await hidePage.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });

// Un autre plugin insere son propre element dans le conteneur de l'accueil.
await hidePage.evaluate(() => {
  const container = document.querySelector('#homeTab .homeSectionsContainer');
  const foreign = document.createElement('div');
  foreign.className = 'verticalSection otherPluginRow';
  foreign.textContent = 'Rangee d un autre plugin';
  container.appendChild(foreign);
});
await hidePage.evaluate(() => {
  // Force un nouveau rendu pour que le masquage soit reapplique.
  document.querySelector('#homeTab .homeSectionsContainer').appendChild(document.createElement('span'));
});
await hidePage.waitForTimeout(700);

const hidden = await hidePage.evaluate(() => {
  const container = document.querySelector('#homeTab .homeSectionsContainer');
  const kids = Array.from(container.children);
  const library = kids.find(k => k.querySelector('.card[data-type="CollectionFolder"]'));
  return {
    libraryVisible: !library.classList.contains('mc-hidden-native'),
    libraryDisplayed: getComputedStyle(library).display !== 'none',
    nativeHidden: kids.filter(k => k.classList.contains('mc-hidden-native')).length,
    ourRowsVisible: kids.filter(k => k.classList.contains('mc-row')
      && !k.classList.contains('mc-hidden-native')).length,
    foreignVisible: !document.querySelector('.otherPluginRow').classList.contains('mc-hidden-native')
  };
});

// ---------------------------------------------------------------------------
// Dimensionnement adaptatif et compatibilite Tizen.
//
// La feuille de styles est un tableau de chaines JS assemble par join('') : une
// accolade oubliee la casse entierement, sans erreur visible. Ces controles la
// font parser par le navigateur et verifient qu'elle produit bien des regles.
// ---------------------------------------------------------------------------

const sizing = await browser.newPage({ viewport: { width: 1280, height: 900 } });
sizing.on('pageerror', e => errors.push('pageerror(sizing): ' + e.message));
await sizing.goto('file://' + path.join(here, 'home.html'));
await sizing.evaluate(stub);
await sizing.evaluate(script);
await sizing.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });

// Largeur d'affiche reellement rendue a chaque palier.
const widths = {};
for (const [label, size] of [
  ['phonePortrait', { width: 380, height: 800 }],
  ['phoneLandscape', { width: 700, height: 500 }],
  ['desktop', { width: 1280, height: 900 }],
  ['wide', { width: 1600, height: 1000 }],
  ['tv1080', { width: 1920, height: 1080 }],
  ['tv4k', { width: 2560, height: 1440 }]
]) {
  await sizing.setViewportSize(size);
  await sizing.waitForTimeout(120);
  widths[label] = await sizing.evaluate(() => [
    document.querySelector('.mc-row .card .cardImageContainer').getBoundingClientRect().width,
    document.querySelector('#nativeReference .cardImageContainer').getBoundingClientRect().width
  ]);
}

// Ecran large mais bas : un televiseur 720p, ou une fenetre aplatie.
await sizing.setViewportSize({ width: 1280, height: 560 });
await sizing.waitForTimeout(120);
widths.shortScreen = await sizing.evaluate(() => [
  document.querySelector('.mc-row .card .cardImageContainer').getBoundingClientRect().width,
  document.querySelector('#nativeReference .cardImageContainer').getBoundingClientRect().width
]);

await sizing.setViewportSize({ width: 1280, height: 900 });
await sizing.waitForTimeout(120);

// Les logos de studio sont en `loading="lazy"` et la rangee est sous la ligne de
// flottaison : sans cela, l'image n'est jamais demandee, donc jamais marquee prete,
// et la mesure suivante tombe sur un element inexistant. On force le chargement
// plutot que de dependre de la position du defilement.
await sizing.evaluate(() => {
  Array.prototype.forEach.call(document.querySelectorAll('.mc-row img'), img => {
    img.loading = 'eager';
    img.src = img.src;
  });
});
await sizing.waitForTimeout(800);

const styling = await sizing.evaluate(() => {
  const sheet = document.getElementById('mc-styles');
  const css = sheet.textContent;
  const strip = document.querySelector('.mc-row .mc-strip');
  const cards = strip.querySelectorAll('.mc-ranked');
  const poster = document.querySelector('.mc-row .cardScalable');

  return {
    // Une accolade manquante ferait chuter ce nombre sans rien signaler.
    ruleCount: sheet.sheet ? sheet.sheet.cssRules.length : 0,
    mediaCount: sheet.sheet
      ? Array.prototype.filter.call(sheet.sheet.cssRules, r => r.type === CSSRule.MEDIA_RULE).length
      : 0,
    bracesBalanced: (css.match(/{/g) || []).length === (css.match(/}/g) || []).length,

    // Tizen <= 6.0 est en Chromium 76 : `gap` en flexbox n'y existe pas.
    stripUsesGapProperty: /\.mc-strip\{[^}]*gap:/.test(css),
    // L'espacement entre cartes vient du padding que `.card` porte lui-meme, chez
    // Jellyfin comme chez nous : rien a mesurer de notre cote.
    cardPadding: parseFloat(getComputedStyle(cards[0]).paddingRight),
    nativeCardPadding: parseFloat(
      getComputedStyle(document.querySelector('#nativeReference .card')).paddingRight),

    // Tizen n'a pas `:focus-visible` : le contour doit tenir sur `:focus` seul.
    hasPlainFocusRule: /\.mc-row \.card:focus[^{]*\{[^}]*outline:/.test(css),
    focusVisibleOnlyGuard: css.indexOf(':focus:not(:focus-visible)') !== -1,

    posterRatio: poster.getBoundingClientRect().height / poster.getBoundingClientRect().width,

    // Fondu des images : meme en erreur (les src de ce banc sont factices), chaque
    // image doit etre marquee prete, sinon elle resterait transparente a jamais.
    // Les affiches sont des fonds CSS, comme chez Jellyfin ; seuls les logos de
    // studio restent des balises `img`, et ce sont eux qui se fondent.
    imagesTotal: document.querySelectorAll('.mc-row img').length,
    imagesReady: document.querySelectorAll('.mc-row img.mc-ready').length,
    readyOpacity: getComputedStyle(document.querySelector('.mc-row img.mc-ready')).opacity,
    postersAreBackgrounds: Array.prototype.every.call(
      document.querySelectorAll('.mc-row .mc-ranked .cardImageContainer'),
      el => getComputedStyle(el).backgroundImage !== 'none' || el.hasAttribute('data-mc-bg')),

    snapType: getComputedStyle(document.querySelector('.mc-row .mc-strip')).scrollSnapType,

    // Fond sombre : pas de mode clair.
    lightRows: document.querySelectorAll('.mc-row.mc-on-light').length
  };
});

// Le chiffre du rang doit rester entierement visible, « 1 » compris.
const rank = await sizing.evaluate(() => {
  const cards = document.querySelectorAll('.mc-row .mc-ranked');
  const one = cards[0].querySelector('.mc-rank');
  const two = cards[1].querySelector('.mc-rank');
  const ten = (function () {
    const glyphs = document.querySelectorAll('.mc-row .mc-rank-glyph');
    for (let i = 0; i < glyphs.length; i++) {
      if (glyphs[i].textContent === '10') return glyphs[i].parentNode;
    }
    return null;
  })();
  const oneBox = one.getBoundingClientRect();
  const twoBox = two.getBoundingClientRect();
  const tenBox = ten && ten.getBoundingClientRect();
  const cardBox = cards[0].getBoundingClientRect();
  const posterBox = cards[0].querySelector('.cardScalable').getBoundingClientRect();
  const glyphBox = cards[0].querySelector('.mc-rank-glyph').getBoundingClientRect();

  return {
    text: one.querySelector('.mc-rank-glyph').textContent,
    tenText: ten ? ten.querySelector('.mc-rank-glyph').textContent : null,
    isSvg: one.tagName.toLowerCase() === 'svg',
    // Le repere SVG ne depend que du nombre de chiffres : « 1 » et « 2 » ont donc
    // exactement la meme boite, ce que `-webkit-text-stroke` ne garantissait pas.
    sameWidth: Math.abs(oneBox.width - twoBox.width) < 0.5,
    // « 10 » est plus large, mais exactement aussi haut : il n'est pas comprime.
    tenWider: tenBox ? tenBox.width > oneBox.width + 8 : false,
    tenSameHeight: tenBox ? Math.abs(tenBox.height - oneBox.height) < 0.5 : false,
    // Le chiffre ne deborde pas sur la carte voisine.
    withinCard: oneBox.left >= cardBox.left - 1 && oneBox.right <= cardBox.right + 1,
    // Il couvre le bas de l'affiche sans l'avaler.
    coverage: Math.round((oneBox.height / posterBox.height) * 100) / 100,
    // Position REELLE du glyphe, en pourcentage de l'affiche. C'est la seule qui
    // compte : le repere SVG porte sa propre marge, si bien que les valeurs CSS ne
    // disent rien de ce qu'on voit. Le chiffre etant desormais A COTE de l'affiche,
    // l'ecart de gauche est NEGATIF — il commence avant elle — et celui du bas doit
    // tomber a zero, les deux bords du glyphe epousant ceux de l'affiche.
    encartGauche: +(((glyphBox.left - posterBox.left) / posterBox.width) * 100).toFixed(1),
    // Le pied se mesure sur la boite SVG, pas sur celle du `<text>` : cette derniere
    // reserve la place des jambages sous la ligne de base, que les chiffres n'occupent
    // pas — elle depasse donc de pres de 30 % ce que l'oeil voit. Le `viewBox` etant
    // resserre sur le glyphe et ancre en `yMax`, le bas de la boite SVG, lui, tombe sur
    // le pied du chiffre.
    encartBas: +(((posterBox.bottom - oneBox.bottom) / posterBox.height) * 100).toFixed(1),
    // Le chiffre occupe sa propre colonne, en frere de l'affiche.
    colonnes: cards[0].querySelectorAll('.mc-rank-row > .mc-rank').length,
    // Le rang 10 porte DEUX chiffres : son repere est deux fois plus large, donc sa carte
    // aussi. C'est le cas ou une largeur de carte calculee de travers se voit le plus —
    // l'affiche y ressortirait de sa carte, et la voisine la recouvrirait.
    dixieme: (() => {
      const dix = cards[9];
      if (!dix) { return null; }
      const p1 = cards[0].querySelector('.cardImageContainer').getBoundingClientRect();
      const p10 = dix.querySelector('.cardImageContainer').getBoundingClientRect();
      const c10 = dix.getBoundingClientRect();
      return {
        memeAffiche: Math.abs(p10.width - p1.width) < 0.5,
        carteElargie: c10.width > cards[0].getBoundingClientRect().width * 1.3,
        afficheDedans: Math.round(p10.right - c10.right) <= 1
      };
    })(),
    // La police doit etre posee explicitement. Un texte SVG dont aucun ancetre ne
    // declare `font-family` retombe sur le defaut du moteur, qui est un SERIF : les
    // chiffres se couvrent alors d'empattements qu'on prend pour un defaut de trace.
    fontFamily: getComputedStyle(one.querySelector('.mc-rank-glyph')).fontFamily,
    declaresFont: /\.mc-rank text\{[^}]*font-family:/.test(
      document.getElementById('mc-styles').textContent)
  };
});

// Animations : presence, decalage par rangee, et arret complet si le systeme le demande.
const motion = await sizing.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('.mc-row'));
  // Une rangee entree perd son animation (C3) : on lit la regle d'entree.
  rows[0].classList.remove('mc-entered');
  return {
    name: getComputedStyle(rows[0]).animationName,
    delays: rows.slice(0, 4).map(r => r.style.animationDelay),
    glyphTransition: getComputedStyle(document.querySelector('.mc-row .mc-rank-glyph')).transitionProperty
  };
});
await sizing.close();

const calm = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
calm.on('pageerror', e => errors.push('pageerror(calm): ' + e.message));
await calm.goto('file://' + path.join(here, 'home.html'));
await calm.evaluate(stub);
await calm.evaluate(script);
await calm.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
const reduced = await calm.evaluate(() => {
  const row = document.querySelector('.mc-row');
  return {
    animationName: getComputedStyle(row).animationName,
    glyphTransition: getComputedStyle(row.querySelector('.mc-rank-glyph')).transitionProperty,
    // Une rangee figee sur l'image de depart de l'animation serait invisible.
    rowOpacity: getComputedStyle(row).opacity,
    rowVisible: row.getBoundingClientRect().height > 0
  };
});
await calm.close();

// TV : le fondu de couleur des grands chiffres faisait saccader la Samsung (images de plus de
// 50 ms mesurees avec et sans, 2026-12-22). La couleur change toujours au focus, mais d'un coup.
const tvChiffre = await browser.newPage({ viewport: { width: 1280, height: 900 } });
tvChiffre.on('pageerror', e => errors.push('pageerror(tv chiffre): ' + e.message));
await tvChiffre.goto('file://' + path.join(here, 'home.html'));
await tvChiffre.evaluate(() => document.documentElement.classList.add('layout-tv'));
await tvChiffre.evaluate(stub);
await tvChiffre.evaluate(script);
await tvChiffre.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
const chiffreTv = await tvChiffre.evaluate(() => {
  const s = getComputedStyle(document.querySelector('.mc-row .mc-rank-glyph'));
  return { duree: s.transitionDuration, propriete: s.transitionProperty };
});
// TV : jellyfin-web fixe la largeur de ses affiches par `.itemsContainer-tv > .overflowPortraitCard`
// (card.scss). Sans ce repere, nos bandes prenaient la largeur du bureau : sans theme, a 1920,
// 176 px contre 276 pour les rangees natives.
await tvChiffre.addStyleTag({ content: '.overflowPortraitCard{width:120px}.itemsContainer-tv>.overflowPortraitCard{width:200px}' });
const largeurTv = await tvChiffre.evaluate(() => ({
  sonde: document.querySelector('.mc-probe').getBoundingClientRect().width,
  cartes: [...document.querySelectorAll('.mc-row .mc-strip > .overflowPortraitCard:not(.mc-ranked):not(.mc-prefs-card)')]
    .map(c => Math.round(c.getBoundingClientRect().width))
}));
await tvChiffre.close();

// ---------------------------------------------------------------------------
// COURSE : la mesure ne doit pas dependre de l'arrivee des sections natives.
//
// Configuration reelle d'un serveur ou SEULES les rangees classees sont activees :
// aucune de nos rangees ne fournit alors d'affiche non classee, et les seules
// references possibles sont les cartes des sections natives, qui se remplissent
// par leur propre requete. Quand notre rendu gagnait cette course, la mesure
// n'avait pas lieu, ne se rejouait jamais, et les affiches gardaient le repli
// theorique jusqu'au rechargement de la page — le defaut « la rangee apparait
// en petit ». La sonde embarquee doit rendre le resultat identique dans les
// deux sens de la course.
// ---------------------------------------------------------------------------
const CARTE_NATIVE = '<div class="card overflowPortraitCard card-hoverable">'
  + '<div class="cardBox cardBox-bottompadded"><div class="cardScalable">'
  + '<div class="cardPadder cardPadder-overflowPortrait"></div>'
  + '<div class="cardImageContainer coveredImage cardContent"></div></div>'
  + '<div class="cardFooter cardFooter-transparent">'
  + '<div class="cardText cardTextCentered cardText-first"><bdi>x</bdi></div>'
  + '<div class="cardText cardTextCentered cardText-secondary"><bdi>2024</bdi></div>'
  + '</div></div></div>';

async function courseDeMesure(referenceAvantLeRendu) {
  const vue = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  vue.on('pageerror', e => errors.push('pageerror(course): ' + e.message));
  await vue.goto('file://' + path.join(here, 'home.html'));
  await vue.addStyleTag({ path: path.join(here, 'theme-excerpt.css') });

  const remplirNative = () => vue.evaluate((carte) => {
    document.querySelector('#homeTab .homeSectionsContainer .section2').innerHTML =
      '<h2 class="sectionTitle">Derniers films</h2>'
      + '<div is="emby-scroller" class="emby-scroller scrollX">'
      + '<div class="itemsContainer scrollSlider">' + carte.repeat(6) + '</div></div>';
  }, CARTE_NATIVE);

  if (referenceAvantLeRendu) { await remplirNative(); }

  // Seules les deux rangees classees sont activees.
  await vue.addInitScript(() => { window.__seulementClassees = true; });
  await vue.evaluate(() => {
    const r = n => Array.from({ length: n }, (_, i) => ({
      Rank: i + 1, Name: 'Film ' + (i + 1), ProductionYear: 2020,
      Item: { Id: 'c' + i, Name: 'Film', ServerId: 'server-1', Type: 'Movie', IsFolder: false, ImageTags: { Primary: 't' } }
    }));
    window.ApiClient = {
      getCurrentUserId: () => 'user-1', serverId: () => 'server-1',
      getUrl: (p, q) => p + '?' + new URLSearchParams(q || {}).toString(),
      getImageUrl: (id) => 'img://' + id,
      getJSON: (url) => url.includes('ClientOptions')
        ? Promise.resolve({
            EnableHomeRows: true, ShowLocalRow: true, ShowGlobalRow: true,
            ShowAllTimeRow: false, ShowStudioRow: false, ShowGenreRows: false,
            ShowReturningRow: false, ShowNeverPlayedRow: false, ShowBecauseRow: false,
            LocalRowTitle: 'Top 10 sur ce serveur', GlobalRowTitle: 'Top 10 mondial',
            LocalRowSize: 10, GlobalRowSize: 10, RankNumberScale: 100
          })
        : url.includes('Top/') ? Promise.resolve({ Items: r(10) }) : Promise.resolve({ Items: [] })
    };
  });
  await vue.evaluate(script);
  await vue.waitForSelector('.mc-ranked', { timeout: 8000 });
  await vue.waitForTimeout(400);

  if (!referenceAvantLeRendu) { await remplirNative(); await vue.waitForTimeout(1200); }

  const releve = await vue.evaluate(() => {
    const c = document.querySelector('#homeTab .homeSectionsContainer');
    const classee = document.querySelector('.mc-ranked .mc-rank-col .cardScalable');
    const native = document.querySelector('.section2 .overflowPortraitCard .cardScalable');
    const bande = document.querySelector('.mc-row .mc-strip');
    const sonde = document.querySelector('.mc-row .mc-probe-strip');
    return {
      mesuree: c.style.getPropertyValue('--mc-measured') || '',
      affiche: classee ? classee.getBoundingClientRect().width : null,
      native: native ? native.getBoundingClientRect().width : null,
      // La sonde ne doit ni occuper de hauteur, ni entrer dans la bande visible.
      // Tolerant a l'absence : ce test doit ECHOUER proprement si la sonde
      // disparait, pas exploser sur un null et masquer les autres verdicts.
      hauteurSonde: sonde ? sonde.getBoundingClientRect().height : null,
      cartesVisibles: bande.querySelectorAll('.card').length,
      sondeMasquee: sonde ? sonde.getAttribute('aria-hidden') === 'true' : false,
      sondeHorsBande: bande.querySelector('.mc-probe') === null
    };
  });
  await vue.close();
  return releve;
}

const coursePerdue = await courseDeMesure(false);
const courseGagnee = await courseDeMesure(true);

// ---------------------------------------------------------------------------
// DEBORDEMENT : la bande doit aller jusqu'au bord REELLEMENT affiche.
//
// En « version pour ordinateur » sur telephone, Chrome pose un document plus
// etroit que ce qu'il affiche : mesure sur l'appareil, document 980 px pour
// 1645 px montres. Les rangees de Jellyfin ne rognent pas — leurs cartes
// debordent du conteneur et restent visibles jusqu'au bord de l'ecran. La
// notre porte `overflow-x:auto` pour son defilement, ce qui DECOUPE net a 980 :
// elle s'arretait a 59,6 % de la largeur affichee, trois cartes au lieu de huit.
//
// On reproduit le symptome — bande plus etroite que la fenetre — et on verifie
// que l'extension ne touche NI la taille d'affiche, NI la mesure, NI les
// rangees ordinaires, dont les cartes tiennent leur largeur d'un pourcentage
// resolu contre ce meme conteneur.
// ---------------------------------------------------------------------------
async function debordement(documentEtroit) {
  const ctx = await browser.newContext({ viewport: { width: 1645, height: 900 }, hasTouch: true });
  const vue = await ctx.newPage();
  vue.on('pageerror', e => errors.push('pageerror(debordement): ' + e.message));
  await vue.goto('file://' + path.join(here, 'home.html'));
  if (documentEtroit) { await vue.addStyleTag({ content: 'body{width:980px;overflow-x:hidden}' }); }
  await vue.addStyleTag({ path: path.join(here, 'theme-excerpt.css') });
  await vue.evaluate(() => {
    const r = n => Array.from({ length: n }, (_, i) => ({
      Rank: i + 1, Name: 'Titre ' + (i + 1), ProductionYear: 2020,
      Item: { Id: 'd' + i, Name: 'Titre', ServerId: 'server-1', Type: 'Movie', IsFolder: false, ImageTags: { Primary: 't' } }
    }));
    window.ApiClient = {
      getCurrentUserId: () => 'user-1', serverId: () => 'server-1',
      getUrl: (p, q) => p + '?' + new URLSearchParams(q || {}).toString(),
      getImageUrl: (id) => 'img://' + id,
      getJSON: (url) => url.includes('ClientOptions')
        ? Promise.resolve({
            EnableHomeRows: true, ShowLocalRow: true, ShowGlobalRow: false,
            ShowAllTimeRow: false, ShowStudioRow: false, ShowGenreRows: false,
            ShowReturningRow: false, ShowNeverPlayedRow: true, ShowBecauseRow: false,
            LocalRowTitle: 'Top 10 sur ce serveur', NeverPlayedRowTitle: 'Jamais vu',
            LocalRowSize: 10, NeverPlayedRowSize: 10, RankNumberScale: 100
          })
        : (url.includes('Top/') || url.includes('NeverPlayed'))
          ? Promise.resolve({ Items: r(10) }) : Promise.resolve({ Items: [] })
    };
  });
  await vue.evaluate(script);
  await vue.waitForSelector('.mc-ranked', { timeout: 8000 });
  await vue.waitForTimeout(500);
  const releve = await vue.evaluate(() => {
    const bande = document.querySelector('.mc-row .mc-strip');
    const rb = bande.getBoundingClientRect();
    const ordinaire = [...document.querySelectorAll('.mc-row')].find(r => !r.querySelector('.mc-ranked'));
    const poster = document.querySelector('.mc-ranked .mc-rank-col .cardScalable');
    let visibles = 0;
    bande.querySelectorAll(':scope > .card').forEach(c => {
      const r = c.getBoundingClientRect();
      if (r.left < rb.right && r.right > rb.left) { visibles++; }
    });
    return {
      fenetre: window.innerWidth,
      finitA: rb.right,
      cartesVisibles: visibles,
      affiche: poster.getBoundingClientRect().width,
      mesuree: document.querySelector('#homeTab .homeSectionsContainer')
        .style.getPropertyValue('--mc-measured'),
      bandeOrdinaire: ordinaire
        ? ordinaire.querySelector('.mc-strip').getBoundingClientRect().width : null
    };
  });
  await vue.close(); await ctx.close();
  return releve;
}

const etroit = await debordement(true);
const large = await debordement(false);

// ---------------------------------------------------------------------------
// AUDIT DU 2026-09-25. Chaque scenario rejoue un defaut constate — au banc ou sur un
// vrai serveur 12.1 — et a ete vu echouer contre le code d'avant son correctif.
//
// Le faux serveur est au plus pres du vrai : il FILTRE chaque liste pour l'appelant,
// borne l'echelle comme UserPreferenceRules et fusionne les preferences enregistrees.
// ---------------------------------------------------------------------------
const serveurParCompte = () => {
  window.__appels = [];
  window.__prefs = {};
  const listes = {
    A: ['Film reserve aux adultes', 'Serie interdite -12', 'Horreur 18+'],
    B: ['Dessin anime', 'Film famille', 'Documentaire animaux']
  };
  const bascules = ['ShowLocalRow', 'ShowAllTimeRow', 'ShowGlobalRow', 'ShowReturningRow',
    'ShowNeverPlayedRow', 'ShowBecauseRow', 'ShowStudioRow', 'ShowGenreRows'];
  window.ApiClient = {
    getCurrentUserId: () => window.__user,
    serverId: () => 'server-1',
    getUrl: (p, q) => p + '?' + new URLSearchParams(q || {}).toString(),
    getImageUrl: (id) => 'img://' + id,
    getJSON: (url) => {
      window.__appels.push(window.__user + ' ' + url.split('?')[0]);
      if (url.includes('ClientOptions')) {
        const o = {
          EnableHomeRows: true, ShowLocalRow: true, LocalRowTitle: 'Top 10 du serveur',
          LocalRowSize: 10, RankNumberScale: 100, AllowUserPreferences: true,
          RankRowScale: window.__tailleServeur,
          HighlightColor: window.__user === 'A' ? '#ff0000' : '#775BF4'
        };
        // Comme UserPreferenceRules.Apply : un compte masque, il ne rallume pas.
        // Le vrai serveur envoie chaque case, cochee ou non.
        bascules.forEach((b) => { if (o[b] === undefined) { o[b] = false; } });
        o.ServerRows = bascules.filter((b) => o[b] === true);
        if (window.__adminTitre) { o.LocalRowTitle = window.__adminTitre; }
        const choix = window.__prefs[window.__user];
        if (choix) {
          bascules.forEach((b) => { if (choix[b] != null) { o[b] = o[b] === true && choix[b]; } });
          if (choix.RankRowScale != null) { o.RankRowScale = choix.RankRowScale; }
          if (choix.RankNumberScale != null && choix.RankNumberScale >= 40) {
            o.RankNumberScale = Math.min(choix.RankNumberScale, 100);
          }
        }
        return Promise.resolve(o);
      }
      if (url.includes('Top/Local')) {
        return Promise.resolve({ Items: (listes[window.__user] || []).map((nom, i) => ({
          Rank: i + 1, Name: nom,
          Item: { Id: window.__user + i, Name: nom, ServerId: 'server-1', Type: 'Movie', IsFolder: false, ImageTags: { Primary: 't' } }
        })) });
      }
      return Promise.resolve({ Items: [] });
    },
    ajax: (req) => {
      const corps = req.data ? JSON.parse(req.data) : null;
      window.__appels.push(window.__user + ' ' + req.type + ' ' + req.url.split('?')[0]);
      if (req.type === 'POST') {
        // Comme UserPreferenceRules.Merge : les choix modifies se fondent dans ceux deja
        // enregistres ; une rangee renvoyee a vrai redevient « suit le serveur ».
        if (corps && corps.Merge === true) {
          const fusion = Object.assign({}, window.__prefs[window.__user] || {});
          Object.keys(corps).forEach((k) => {
            if (k === 'Merge') { return; }
            if (corps[k] === true && bascules.indexOf(k) !== -1) { delete fusion[k]; } else { fusion[k] = corps[k]; }
          });
          window.__prefs[window.__user] = fusion;
          window.__dernierEnvoi = corps;
        } else { window.__prefs[window.__user] = corps; }
      }
      if (req.type === 'DELETE') { delete window.__prefs[window.__user]; }
      return Promise.resolve({});
    }
  };
};

async function pageAudit(reglages = {}) {
  const vue = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  vue.on('pageerror', e => errors.push('pageerror(audit): ' + e.message));
  if (reglages.horloge) { await vue.clock.install(); }
  await vue.goto('file://' + path.join(here, 'home.html'));
  await vue.evaluate((compte) => { window.__user = compte; }, reglages.compte === undefined ? 'A' : reglages.compte);
  await vue.evaluate(serveurParCompte);
  // L'horloge simulee continue de s'ecouler seule : ce qui doit preceder le premier rendu
  // passe ici, avant le script.
  if (reglages.avant) { await vue.evaluate(reglages.avant); }
  await vue.evaluate(script);
  return vue;
}

const titresClasses = (vue) => vue.evaluate(() =>
  Array.from(document.querySelectorAll('.mc-ranked .cardText-first')).map(e => e.textContent));

// BASCULE — jellyfin-web 12.1 deconnecte en NAVIGUANT vers l'ecran de connexion, sans
// recharger : le script survit d'un compte a l'autre, avec sa memoire.
const bascule = await pageAudit();
await bascule.waitForSelector('.mc-ranked');
const vuParA = await titresClasses(bascule);
await bascule.evaluate(() => { window.__user = null; document.querySelectorAll('.mc-row').forEach(r => r.remove()); });
await bascule.waitForTimeout(400);
await bascule.evaluate(() => {
  window.__user = 'B';
  window.__appels = [];
  document.querySelector('.homeSectionsContainer').appendChild(document.createElement('div'));
});
await bascule.waitForSelector('.mc-ranked', { timeout: 5000 });
await bascule.waitForTimeout(300);
const vuParB = await titresClasses(bascule);
const basculeB = await bascule.evaluate(() => ({
  accent: getComputedStyle(document.querySelector('.mc-row')).getPropertyValue('--mc-accent').trim(),
  reglagesDemandes: window.__appels.filter(a => a === 'B MediaCarousel/ClientOptions').length,
  classementDemande: window.__appels.filter(a => a === 'B MediaCarousel/Top/Local').length
}));
await bascule.close();

// CURSEUR — enregistrer le panneau sans toucher au curseur ne doit rien changer.
const curseur = await pageAudit();
await curseur.waitForSelector('.mc-prefs-open');
const chiffreAvant = await curseur.evaluate(() => document.querySelector('.mc-ranked .mc-rank').getBoundingClientRect().height);
await curseur.click('.mc-prefs-open');
const curseurOuvert = await curseur.evaluate(() => {
  const c = document.querySelector('#mc-prefs-scale');
  return { valeur: c.value, min: c.min, max: c.max };
});
await curseur.click('.mc-prefs-save');
await curseur.waitForFunction(() => window.__appels.filter(a => a === 'A MediaCarousel/ClientOptions').length >= 2, { timeout: 5000 });
await curseur.waitForSelector('.mc-ranked', { timeout: 5000 });
await curseur.waitForTimeout(400);
const curseurApres = await curseur.evaluate(() => ({
  envoye: window.__prefs.A.RankNumberScale,
  chiffre: document.querySelector('.mc-ranked .mc-rank').getBoundingClientRect().height
}));
await curseur.close();

// TAILLE DES RANGEES CLASSEES — affiche et chiffre ensemble, le reste de la page ne bouge pas.
async function mesureTaille(valeur) {
  const vue = await pageAudit({ avant: valeur === undefined ? undefined : `window.__tailleServeur = ${valeur}` });
  await vue.waitForSelector('.mc-ranked');
  await vue.waitForTimeout(400);
  const mesure = await vue.evaluate(() => {
    const boite = (s) => document.querySelector(s).getBoundingClientRect();
    const col = boite('.mc-ranked .mc-rank-col');
    const carte = boite('.mc-ranked');
    return { affiche: col.width, chiffre: boite('.mc-ranked .mc-rank').height,
      dedans: col.right <= carte.right + 0.5, temoin: boite('.mc-probe .cardScalable').width };
  });
  return { vue, mesure };
}
const taille100 = await mesureTaille(undefined);
const taille80 = await mesureTaille(80);
const taille120 = await mesureTaille(120);
const tailleHors = await mesureTaille(500);
await taille80.vue.click('.mc-prefs-open');
const tailleCurseur = await taille80.vue.evaluate(() => {
  const c = document.querySelector('#mc-prefs-row-scale');
  if (!c) { return null; }
  const lu = { valeur: c.value, min: c.min, max: c.max, affichee: document.querySelector('#mc-prefs-row-scale-value').textContent };
  c.value = '90';
  c.dispatchEvent(new Event('input', { bubbles: true }));
  lu.apres = document.querySelector('#mc-prefs-row-scale-value').textContent;
  lu.pas = c.step;
  return lu;
});
await taille80.vue.click('.mc-prefs-save');
await taille80.vue.waitForTimeout(600);
const tailleEnvoyee = await taille80.vue.evaluate(() => window.__prefs.A && window.__prefs.A.RankRowScale);
for (const t of [taille100, taille80, taille120, tailleHors]) { await t.vue.close(); }

// D35 / D36 : le panneau n'envoie que ce que le compte a change, et une rangee masquee que le
// panneau ne propose plus (coupee par l'administrateur) garde son masquage enregistre.
const fusionPage = await pageAudit({ avant: "window.__prefs.A = { ShowStudioRow: false, HighlightColor: '#123456', RankNumberScale: 60 };" });
await fusionPage.waitForSelector('.mc-prefs-open');
await fusionPage.click('.mc-prefs-open');
await fusionPage.evaluate(() => {
  const c = document.querySelector('#mc-prefs-row-scale');
  c.value = '90';
  c.dispatchEvent(new Event('input', { bubbles: true }));
});
await fusionPage.click('.mc-prefs-save');
await fusionPage.waitForFunction(() => window.__dernierEnvoi, { timeout: 4000 });
const fusionRes = await fusionPage.evaluate(() => ({ envoye: window.__dernierEnvoi, garde: window.__prefs.A }));
await fusionPage.close();

// Une rangee recochee repart a vrai : le serveur la range sous « suit le serveur ».
const recochePage = await pageAudit({ avant: "window.__prefs.A = { ShowLocalRow: false };" });
await recochePage.waitForSelector('.mc-prefs-open');
await recochePage.click('.mc-prefs-open');
const recocheAvant = await recochePage.evaluate(() => document.querySelector('.mc-prefs li input[type=checkbox]').checked);
await recochePage.evaluate(() => { document.querySelector('.mc-prefs li input[type=checkbox]').checked = true; });
await recochePage.click('.mc-prefs-save');
await recochePage.waitForFunction(() => window.__dernierEnvoi, { timeout: 4000 });
const recocheRes = await recochePage.evaluate(() => ({ envoye: window.__dernierEnvoi, garde: window.__prefs.A }));
await recochePage.close();

// CONNEXION TARDIVE — l'ecran de connexion reste affiche une minute avant que le compte
// se connecte. L'horloge est simulee : la minute passe en un instant. `runFor` et non
// `fastForward` : ce dernier saute dans le temps en declenchant chaque minuterie une
// seule fois, alors que l'ancienne attente etait une CHAINE de trois cents minuteries —
// avec lui, ce test passait sur le code defectueux.
const tardive = await pageAudit({ horloge: true, compte: null });
await tardive.clock.runFor(60000);
await tardive.evaluate(() => {
  window.__user = 'A';
  document.querySelector('.homeSectionsContainer').appendChild(document.createElement('div'));
});
await tardive.clock.runFor(2000);
await tardive.waitForSelector('.mc-ranked', { timeout: 3000 }).catch(() => {});
const connexionTardive = await tardive.evaluate(() => document.querySelectorAll('.mc-ranked').length);
await tardive.close();

// CUL-DE-SAC — un compte qui masque toutes ses rangees doit pouvoir revenir en arriere.
const culDeSac = await pageAudit();
await culDeSac.waitForSelector('.mc-prefs-open');
await culDeSac.click('.mc-prefs-open');
await culDeSac.evaluate(() => {
  document.querySelectorAll('.mc-prefs li input[type=checkbox]:not([disabled])').forEach((c) => { c.checked = false; });
});
// En mode televiseur au moment de reconstruire : sans bande, le bouton d'en-tete est le seul acces.
await culDeSac.evaluate(() => document.documentElement.classList.add('layout-tv'));
await culDeSac.click('.mc-prefs-save');
await culDeSac.waitForFunction(() => window.__appels.filter(a => a === 'A MediaCarousel/ClientOptions').length >= 2, { timeout: 5000 });
await culDeSac.waitForTimeout(600);
const seulAccesTv = await culDeSac.evaluate(() => {
  const b = document.querySelector('.mc-prefs-only .mc-prefs-open');
  const etat = b && { affiche: getComputedStyle(b).display !== 'none', tabindex: b.getAttribute('tabindex') };
  document.documentElement.classList.remove('layout-tv');
  return etat;
});
const toutMasque = await culDeSac.evaluate(() => ({
  rangees: document.querySelectorAll('.mc-row:not(.mc-prefs-only)').length,
  boutons: document.querySelectorAll('.mc-prefs-open').length
}));
let rangeesRevenues = 0;
if (toutMasque.boutons === 1) {
  await culDeSac.click('.mc-prefs-open');
  await culDeSac.evaluate(() => { document.querySelector('.mc-prefs li[data-row="local"] input[type=checkbox]').checked = true; });
  await culDeSac.click('.mc-prefs-save');
  await culDeSac.waitForSelector('.mc-ranked', { timeout: 5000 }).catch(() => {});
  rangeesRevenues = await culDeSac.evaluate(() => document.querySelectorAll('.mc-ranked').length);
}
await culDeSac.close();

// AUDIT 2026-10-24 — le panneau ne propose que les rangees du serveur, et n'enregistre une
// rangee que masquee : enregistree a vrai, une rangee coupee puis rallumee par
// l'administrateur ne revenait jamais chez ce compte.
const panneauServeur = await pageAudit();
await panneauServeur.waitForSelector('.mc-prefs-open');
await panneauServeur.click('.mc-prefs-open');
const rangeesProposees = await panneauServeur.evaluate(() =>
  Array.from(document.querySelectorAll('.mc-prefs li')).map(li => li.dataset.row));
await panneauServeur.click('.mc-prefs-save');
await panneauServeur.waitForFunction(() => window.__prefs.A, { timeout: 5000 });
const enregistreSansRangee = await panneauServeur.evaluate(() =>
  Object.keys(window.__prefs.A).filter(k => /^Show/.test(k)));
await panneauServeur.close();

// REGLAGES — gardes toute la session, un changement de l'administrateur n'arrivait jamais
// sur une appli TV restee ouverte. Ils se relisent apres CACHE_TTL, a la navigation suivante.
const reglagesFrais = await pageAudit({ horloge: true });
await reglagesFrais.clock.runFor(2000);
await reglagesFrais.waitForSelector('.mc-ranked', { timeout: 5000 }).catch(() => {});
await reglagesFrais.evaluate(() => { window.__adminTitre = 'Nouveau titre du serveur'; });
await reglagesFrais.clock.runFor(6 * 60 * 1000);
await reglagesFrais.evaluate(() => {
  document.querySelectorAll('.mc-row').forEach(r => r.remove());
  document.querySelector('.homeSectionsContainer').appendChild(document.createElement('div'));
});
await reglagesFrais.clock.runFor(3000);
// Le premier retour sert les reglages en memoire et les renouvelle derriere : le suivant les montre.
await reglagesFrais.evaluate(() => {
  document.querySelectorAll('.mc-row').forEach(r => r.remove());
  document.querySelector('.homeSectionsContainer').appendChild(document.createElement('div'));
});
await reglagesFrais.clock.runFor(3000);
const titreApresDelai = await reglagesFrais.evaluate(() =>
  Array.from(document.querySelectorAll('.mc-row [id^=mc-row-title]')).map(e => e.textContent).join('|'));
await reglagesFrais.close();

// BOUCLE — constate en prod le 2026-09-27 : la build 10.11 sur Jellyfin 12.1 repondait 500 a
// chaque liste, et chaque accueil ouvert relancait ses requetes a CHAQUE mutation de la page,
// sans fin (4 388 erreurs en une journee). Horloge simulee : douze secondes de mutations,
// une toutes les 400 ms, passent en un instant.
const enPanne = () => {
  const repondre = window.ApiClient.getJSON;
  window.__panne = true;
  window.ApiClient.getJSON = (url) => {
    if (window.__panne && url.includes('Top/')) {
      window.__appels.push(window.__user + ' ' + url.split('?')[0]);
      return Promise.reject({ status: 500 });
    }
    return repondre(url);
  };
};
const secouer = async (vue, fois) => {
  for (let i = 0; i < fois; i++) {
    await vue.evaluate(() => { document.body.appendChild(document.createElement('div')); });
    await vue.clock.runFor(400);
  }
};
const boucle = await pageAudit({ horloge: true, avant: enPanne });
await secouer(boucle, 30);
const enBoucle = await boucle.evaluate(() => ({
  appels: window.__appels.filter(a => a === 'A MediaCarousel/Top/Local').length,
  rangees: document.querySelectorAll('.mc-row:not(.mc-prefs-only)').length,
  // Les listes en panne, le compte garde un acces au panneau (LOT A, point 2).
  entrees: document.querySelectorAll('.mc-prefs-only .mc-prefs-open').length
}));
// Nouvel affichage : l'essai part aussitot, quel que soit le delai en cours.
await boucle.evaluate(() => { window.__panne = false; window.dispatchEvent(new HashChangeEvent('hashchange')); });
await boucle.clock.runFor(1000);
enBoucle.apresNavigation = await boucle.evaluate(() => document.querySelectorAll('.mc-ranked').length);
enBoucle.entreesApres = await boucle.evaluate(() => document.querySelectorAll('.mc-prefs-only').length);
await boucle.close();

// Le meme affichage, sans navigation, se remet seul une fois le serveur retabli.
const reprise = await pageAudit({ horloge: true, avant: enPanne });
await secouer(reprise, 5);
await reprise.evaluate(() => { window.__panne = false; });
await secouer(reprise, 20);
const repriseSeule = await reprise.evaluate(() => document.querySelectorAll('.mc-ranked').length);
await reprise.close();

// NAVIGATION — le panneau ne doit pas survivre a un changement de page.
const navigation = await pageAudit();
await navigation.waitForSelector('.mc-prefs-open');
await navigation.click('.mc-prefs-open');
// Une touche d'abord, comme a la telecommande : apres un simple clic, aucun cadre (LOT F 11).
await navigation.keyboard.press('Tab');
await navigation.focus('.mc-prefs-save');
const panneauStyle = await navigation.evaluate(() => {
  const enregistrer = getComputedStyle(document.querySelector('.mc-prefs-save'));
  return {
    accent: getComputedStyle(document.querySelector('.mc-prefs')).getPropertyValue('--mc-accent').trim(),
    fondEnregistrer: enregistrer.backgroundColor,
    contourFocus: enregistrer.outlineStyle
  };
});
await navigation.evaluate(() => { location.hash = '#/details?id=abc'; });
await navigation.waitForTimeout(300);
const panneauApresNavigation = await navigation.evaluate(() => !!document.querySelector('.mc-prefs-backdrop'));
await navigation.close();

// BARRE DE DEFILEMENT — un PC ordinaire, barre verticale classique de 15 px. Le style
// `::-webkit-scrollbar` la rend deterministe sur tous les systemes, CI Linux comprise.
const avecBarres = await chromium.launch({
  ignoreDefaultArgs: ['--hide-scrollbars'],
  ...(process.env.MC_CHROMIUM ? { executablePath: process.env.MC_CHROMIUM } : {})
});
const pc = await avecBarres.newPage({ viewport: { width: 1280, height: 700 } });
pc.on('pageerror', e => errors.push('pageerror(barre): ' + e.message));
await pc.goto('file://' + path.join(here, 'home.html'));
await pc.addStyleTag({ content: 'html{overflow-y:scroll}::-webkit-scrollbar{width:15px;height:15px}' });
await pc.evaluate(() => { window.__user = 'A'; });
await pc.evaluate(serveurParCompte);
await pc.evaluate(script);
await pc.waitForSelector('.mc-ranked');
await pc.waitForTimeout(400);
const barreClassique = await pc.evaluate(() => ({
  barre: window.innerWidth - document.documentElement.clientWidth,
  etiree: document.querySelector('.mc-ranked').closest('.mc-row').style.getPropertyValue('--mc-strip-width') || '',
  pageDeborde: document.documentElement.scrollWidth > document.documentElement.clientWidth
}));
await avecBarres.close();

// DOCUMENTATION — l'exemple de Custom CSS du README est applique TEL QUEL.
const readme = fs.readFileSync(path.join(repo, 'README.md'), 'utf8');
const variablesDocumentees = [...new Set(readme.match(/--mc-[a-z-]+/g) || [])];
const variablesFantomes = variablesDocumentees.filter(v => !script.includes(v));
const blocReadme = (readme.split('**Vous pouvez tout ajuster**')[1] || '').match(/```css\n([\s\S]*?)```/);
const exempleReadme = blocReadme ? blocReadme[1] : '';
const doc = await browser.newPage({ viewport: { width: 1280, height: 900 } });
doc.on('pageerror', e => errors.push('pageerror(doc): ' + e.message));
await doc.goto('file://' + path.join(here, 'home.html'));
await doc.addStyleTag({ path: path.join(here, 'theme-excerpt.css') });
await doc.evaluate(() => { window.__user = 'A'; });
await doc.evaluate(serveurParCompte);
await doc.evaluate(script);
await doc.waitForSelector('.mc-ranked');
// Le Custom CSS de Jellyfin est charge APRES notre feuille.
if (exempleReadme) { await doc.addStyleTag({ content: exempleReadme }); }
await doc.waitForTimeout(400);
const exempleApplique = await doc.evaluate(() => ({
  afficheClassee: document.querySelector('.mc-ranked .mc-rank-col .cardScalable').getBoundingClientRect().width,
  afficheNative: document.querySelector('#nativeReference .cardScalable').getBoundingClientRect().width,
  contourAuRepos: getComputedStyle(document.querySelector('.mc-ranked .mc-rank-glyph')).stroke
}));
await doc.close();

// ---------------------------------------------------------------------------
// SEERR — le bouton « Demander » des titres absents du Top mondial, a la maniere de
// Jellyfin Enhanced : un film se demande d'un clic, une serie ouvre le choix des saisons.
//
// Le faux serveur repond comme SeerrController : l'etat d'un lot de titres sous la forme
// { MediaType, TmdbId, State, Error }, et une demande refusee REJETTE avec la reponse,
// comme le fait `ApiClient.ajax` sur un statut d'erreur.
// ---------------------------------------------------------------------------
const serveurSeerr = () => {
  window.__appels = [];
  window.__clicsDocument = 0;
  document.addEventListener('click', () => { window.__clicsDocument++; });
  const absent = (rang, nom, type, tmdb) =>
    ({ Rank: rang, Name: nom, ProductionYear: 2024, TmdbId: tmdb, MediaType: type, PosterUrl: null, Item: null });
  window.__global = window.__global || [
    absent(1, 'Inception', 'movie', '27205'),
    {
      Rank: 2, Name: 'Present', TmdbId: '603', MediaType: 'movie',
      Item: { Id: 'p1', Name: 'Present', ServerId: 'server-1', Type: 'Movie', IsFolder: false, ImageTags: { Primary: 't' } }
    },
    absent(3, 'Game of Thrones', 'tv', '1399'),
    // Classement calcule avant cette version : pas de type, donc pas de bouton.
    absent(4, 'Ancien classement', null, '680'),
    absent(5, 'Chernobyl', 'tv', '87108'),
    absent(6, 'Fight Club', 'movie', '550'),
    absent(7, 'Interstellar', 'movie', '157336'),
    Object.assign(absent(8, 'Stranger Things', 'tv', '66732'), { PosterUrl: 'MediaCarousel/Poster/st.jpg' }),
    absent(9, 'Severance', 'tv', '95396')
  ];
  // `null` : Seerr n'a pas pu repondre pour ce titre.
  window.__etats = window.__etats || {
    'movie:27205': 'request', 'tv:1399': 'request-missing', 'tv:87108': 'available', 'movie:550': null,
    'movie:157336': 'pending', 'tv:66732': 'request', 'tv:95396': 'pending'
  };
  window.ApiClient = {
    getCurrentUserId: () => 'user-1',
    serverId: () => 'server-1',
    getUrl: (p, q) => p + '?' + new URLSearchParams(q || {}).toString(),
    getImageUrl: (id) => 'img://' + id,
    getJSON: (url) => {
      if (url.includes('ClientOptions')) {
        return Promise.resolve({
          EnableHomeRows: true, ShowGlobalRow: true, GlobalRowTitle: 'Top 10 mondial', GlobalRowSize: 30,
          RankNumberScale: 100, HighlightColor: window.__accentSeerr || '#775BF4', SeerrRequests: window.__seerr !== false,
          SeerrAdvanced: window.__avance === true
        });
      }
      if (url.includes('Top/Global')) { return Promise.resolve({ Items: window.__global }); }
      return Promise.resolve({ Items: [] });
    },
    ajax: (req) => {
      const route = req.url.split('?')[0];
      const corps = req.data ? JSON.parse(req.data) : null;
      window.__appels.push({ type: req.type, route, corps, dataType: req.dataType });
      if (route === 'MediaCarousel/Seerr/Status') {
        const reponse = corps.map((t) => {
          const etat = window.__etats[t.MediaType + ':' + t.TmdbId];
          return { MediaType: t.MediaType, TmdbId: t.TmdbId, State: etat || null, Error: etat ? null : 'offline' };
        });
        return new Promise((resolve) => setTimeout(() => resolve(reponse), window.__lenteur || 0));
      }
      if (route === 'MediaCarousel/Seerr/Options') {
        if (window.__refusOptions) {
          return Promise.reject({ status: 502, json: () => Promise.resolve({ Error: 'offline' }) });
        }
        // Dans le desordre de Seerr, le serveur 4K en tete : le tri et la preselection sont testes.
        return Promise.resolve({ Servers: corps.MediaType === 'tv' ? [
          { Id: 1, Name: 'Sonarr 4K', Is4k: true, IsDefault: true, ActiveProfileId: 7, ActiveDirectory: '/series-4k',
            Profiles: [{ Id: 7, Name: 'Ultra-HD' }], RootFolders: [{ Path: '/series-4k', FreeSpace: null }] },
          { Id: 0, Name: 'Sonarr', Is4k: false, IsDefault: true, ActiveProfileId: 4, ActiveDirectory: '/series',
            Profiles: [{ Id: 4, Name: 'HD-1080p' }, { Id: 6, Name: 'HD-720p' }],
            RootFolders: [{ Path: '/series', FreeSpace: 4376499000000 }, { Path: '/series2', FreeSpace: null }] }
        ] : [
          { Id: 0, Name: 'Radarr', Is4k: false, IsDefault: true, ActiveProfileId: 4, ActiveDirectory: '/films',
            Profiles: [{ Id: 4, Name: 'HD-1080p' }], RootFolders: [{ Path: '/films', FreeSpace: 1099511627776 }] }
        ].concat(window.__deuxServeurs ? [
          { Id: 1, Name: 'Radarr 4K', Is4k: true, IsDefault: false, ActiveProfileId: 9, ActiveDirectory: '/films-4k',
            Profiles: [{ Id: 9, Name: 'Ultra-HD' }, { Id: 10, Name: 'Remux' }], RootFolders: [{ Path: '/films-4k', FreeSpace: null }] }
        ] : []) });
      }
      if (route === 'MediaCarousel/Seerr/Seasons') {
        if (window.__refusSaisons) {
          return Promise.reject({ status: 502, json: () => Promise.resolve({ Error: 'offline' }) });
        }
        return new Promise((resolve) => setTimeout(() => resolve({
          PartialRequests: window.__partiel !== false,
          Seasons: [
            { Number: 0, Name: null, Year: '2016', Episodes: 3, State: 'not-requested', Requestable: true },
            { Number: 1, Name: null, Year: '2016', Episodes: 8, State: 'available', Requestable: false },
            { Number: 2, Name: 'Stranger Things 2', Year: '2017', Episodes: 9, State: 'requested', Requestable: false },
            { Number: 3, Name: null, Year: '2019', Episodes: 8, State: 'not-requested', Requestable: true },
            { Number: 4, Name: null, Year: null, Episodes: 9, State: 'not-requested', Requestable: true }
          ]
        }), 60));
      }
      if (route === 'MediaCarousel/Seerr/Details') {
        if (window.__refusFiche) {
          return Promise.reject({ status: 502, json: () => Promise.resolve({ Error: 'offline' }) });
        }
        return Promise.resolve({
          MediaType: corps.MediaType, TmdbId: corps.TmdbId, Overview: window.__synopsisLong ? Array(60).join('Un voleur entre dans les reves. ') : 'Un voleur entre dans les reves.',
          SeerrUrl: window.__sansLienSeerr ? null : 'https://seer.example.org/' + corps.MediaType + '/' + corps.TmdbId,
          TmdbUrl: 'https://www.themoviedb.org/' + corps.MediaType + '/' + corps.TmdbId
        });
      }
      if (route === 'MediaCarousel/Seerr/Request') {
        return new Promise((resolve, reject) => setTimeout(() => {
          if (window.__refus === 404) { reject({ status: 404 }); return; }
          if (window.__refus === 403) { reject({ status: 403 }); return; }
          if (window.__refus === 'hors-ligne') {
            reject({ status: 502, json: () => Promise.resolve({ Error: 'offline' }) });
            return;
          }
          resolve({
            MediaType: corps.MediaType, TmdbId: corps.TmdbId, Error: null,
            State: corps.MediaType === 'tv' ? 'pending' : 'requested'
          });
        }, 150));
      }
      return Promise.resolve({});
    }
  };
};

async function pageSeerr(reglages = {}) {
  const vue = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  vue.on('pageerror', e => errors.push('pageerror(seerr): ' + e.message));
  await vue.goto('file://' + path.join(here, 'home.html'));
  await vue.evaluate((r) => { Object.assign(window, r); }, reglages);
  if (reglages.__lang) await vue.evaluate((l) => { document.documentElement.lang = l; }, reglages.__lang);
  await vue.evaluate(serveurSeerr);
  await vue.evaluate(script);
  await vue.waitForSelector('.mc-ranked');
  return vue;
}

const etatSeerr = (tmdb, etat) =>
  `document.querySelector('.mc-seerr[data-tmdb="${tmdb}"]')`
  + ` && document.querySelector('.mc-seerr[data-tmdb="${tmdb}"]').getAttribute('data-state') === '${etat}'`;

const seerr = await pageSeerr();
await seerr.waitForFunction(etatSeerr('27205', 'request'));
const seerrVu = await seerr.evaluate(() => {
  const bouton = (tmdb) => document.querySelector('.mc-seerr[data-tmdb="' + tmdb + '"]');
  const vu = (b) => b && {
    etat: b.getAttribute('data-state'), texte: b.textContent, inerte: b.getAttribute('aria-disabled'),
    visible: getComputedStyle(b).visibility, fond: getComputedStyle(b).backgroundColor,
    nom: b.getAttribute('aria-label'), popup: b.getAttribute('aria-haspopup'),
    icone: (b.querySelector('.material-icons') || { className: '' }).className
  };
  const carteAbsente = bouton('27205').closest('.card');
  const affiche = carteAbsente.querySelector('.cardScalable').getBoundingClientRect();
  const zone = bouton('27205').getBoundingClientRect();
  const statuts = window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Status');
  return {
    boutons: document.querySelectorAll('.mc-seerr').length,
    surPresent: document.querySelectorAll('.mc-ranked:not(.mc-unavailable) .mc-seerr').length,
    ancien: document.querySelectorAll('.mc-seerr[data-tmdb="680"]').length,
    demander: vu(bouton('27205')),
    filmEnAttente: vu(bouton('157336')),
    serieManquante: vu(bouton('1399')),
    serieEnAttente: vu(bouton('95396')),
    serieADemander: vu(bouton('66732')),
    disponible: vu(bouton('87108')),
    illisible: vu(bouton('550')),
    dansAffiche: bouton('27205').closest('.cardScalable') === carteAbsente.querySelector('.cardScalable')
      && zone.left >= affiche.left && zone.right <= affiche.right
      && zone.top >= affiche.top && zone.bottom <= affiche.bottom,
    voile: getComputedStyle(bouton('27205').parentNode).backgroundImage.indexOf('linear-gradient') !== -1,
    hauteurAbsente: carteAbsente.getBoundingClientRect().height,
    hauteurPresente: document.querySelector('.mc-ranked:not(.mc-unavailable)').getBoundingClientRect().height,
    hauteurRangee: document.querySelector('.mc-row').getBoundingClientRect().height,
    lots: statuts.map(a => a.corps.length),
    json: statuts.length > 0 && statuts.every(a => a.dataType === 'json' && a.type === 'POST'),
    identifiantsNumeriques: statuts.length > 0 && statuts[0].corps.every(t => typeof t.TmdbId === 'number')
  };
});
// Capture pour relecture a l'oeil, seulement si on la demande : jamais dans le depot.
if (process.env.MC_SHOTS) {
  await seerr.screenshot({ path: path.join(process.env.MC_SHOTS, 'seerr-rangee.png'), clip: { x: 0, y: 0, width: 1280, height: 520 } });
}

// Comme chez Jellyfin Enhanced : sur ordinateur, le bouton n'apparait qu'au survol ou au
// focus ; sur un ecran sans survol, tactile ou televiseur, il est toujours la.
const opaciteVoile = (vue) => vue.evaluate(() =>
  getComputedStyle(document.querySelector('.mc-seerr[data-tmdb="27205"]').parentNode).opacity);
await seerr.mouse.move(5, 5);
await seerr.waitForTimeout(300);
const voileAuRepos = await opaciteVoile(seerr);
await seerr.hover('.mc-seerr[data-tmdb="27205"]');
await seerr.waitForTimeout(300);
const voileAuSurvol = await opaciteVoile(seerr);
const tactile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const telephone = await tactile.newPage();
telephone.on('pageerror', e => errors.push('pageerror(seerr tactile): ' + e.message));
await telephone.goto('file://' + path.join(here, 'home.html'));
await telephone.evaluate(serveurSeerr);
await telephone.evaluate(script);
await telephone.waitForFunction(etatSeerr('27205', 'request'));
await telephone.waitForTimeout(300);
const voileTactile = await opaciteVoile(telephone);
await tactile.close();

// Film : « Demande en cours » le temps de la requete, puis « Demande ».
await seerr.click('.mc-seerr[data-tmdb="27205"]');
const pendantDemande = await seerr.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="27205"]').textContent);
await seerr.waitForFunction(etatSeerr('27205', 'requested'));
const apresDemande = await seerr.evaluate(() => {
  const demandes = window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request');
  return {
    demandes: demandes.length,
    corps: demandes[0] && demandes[0].corps,
    texte: document.querySelector('.mc-seerr[data-tmdb="27205"]').textContent,
    fenetre: document.querySelectorAll('.mc-seerr-backdrop').length,
    clicsDocument: window.__clicsDocument,
    hash: location.hash
  };
});
// Un bouton qui n'agit plus n'envoie rien. `force` : Playwright refuse de cliquer un
// bouton `aria-disabled`, une souris ou un doigt ne s'en privent pas.
await seerr.click('.mc-seerr[data-tmdb="27205"]', { force: true });
await seerr.click('.mc-seerr[data-tmdb="157336"]', { force: true });
await seerr.waitForTimeout(300);
const demandesInertes = await seerr.evaluate(() => ({
  demandes: window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').length,
  fenetres: document.querySelectorAll('.mc-seerr-backdrop').length
}));
await seerr.close();

// Clavier et telecommande : Entree sur le bouton, et le focus ne s'evanouit pas.
const clavier = await pageSeerr();
await clavier.waitForFunction(etatSeerr('27205', 'request'));
await clavier.focus('.mc-seerr[data-tmdb="27205"]');
await clavier.keyboard.press('Enter');
await clavier.waitForFunction(etatSeerr('27205', 'requested'));
const auClavier = await clavier.evaluate(() => {
  const bouton = document.querySelector('.mc-seerr[data-tmdb="27205"]');
  return {
    demandes: window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').length,
    focus: document.activeElement === bouton,
    anneau: getComputedStyle(bouton).boxShadow
  };
});
await clavier.close();

// Refus : un compte absent de Seerr le reste ; une panne passe.
const inconnu = await pageSeerr({ __refus: 404 });
const panne = await pageSeerr({ __refus: 'hors-ligne' });
for (const vue of [inconnu, panne]) {
  await vue.waitForFunction(etatSeerr('27205', 'request'));
  await vue.click('.mc-seerr[data-tmdb="27205"]');
}
await inconnu.waitForFunction(etatSeerr('27205', 'user-not-found'));
await panne.waitForFunction(etatSeerr('27205', 'offline'));
const refus = {
  inconnu: await inconnu.evaluate(() => {
    const b = document.querySelector('.mc-seerr[data-tmdb="27205"]');
    return { texte: b.textContent, titre: b.getAttribute('title'), inerte: b.getAttribute('aria-disabled') };
  }),
  panne: await panne.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="27205"]').textContent)
};
await panne.waitForTimeout(4300);
refus.inconnuEnsuite = await inconnu.evaluate(() =>
  document.querySelector('.mc-seerr[data-tmdb="27205"]').getAttribute('data-state'));
refus.panneEnsuite = await panne.evaluate(() =>
  document.querySelector('.mc-seerr[data-tmdb="27205"]').getAttribute('data-state'));
await inconnu.close();
await panne.close();

// SERIE — le choix des saisons.
const saisons = await pageSeerr();
await saisons.waitForFunction(etatSeerr('66732', 'request'));
await saisons.click('.mc-seerr[data-tmdb="66732"]');
await saisons.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
const fenetre = await saisons.evaluate(() => {
  const d = document.querySelector('.mc-seerr-dialog');
  const lignes = Array.from(d.querySelectorAll('.mc-seerr-pick')).map(box => ({
    saison: box.value, active: !box.disabled, nom: box.closest('label').querySelector('.mc-seerr-season-name').textContent,
    etat: box.closest('label').querySelector('.mc-seerr-season-state').textContent,
    annee: (box.closest('label').querySelector('.mc-seerr-season-year') || { textContent: '' }).textContent,
    episodes: box.closest('label').querySelector('.mc-seerr-season-episodes').textContent
  }));
  const toggles = Array.from(d.querySelectorAll('input[type=checkbox]'));
  const pastille = d.querySelector('.mc-seerr-season-state');
  return {
    role: d.getAttribute('role'), modale: d.getAttribute('aria-modal'),
    titre: d.querySelector('h2').textContent, sousTitre: d.querySelector('.mc-seerr-subtitle').textContent,
    tout: !!d.querySelector('.mc-seerr-all'), envoyer: d.querySelector('.mc-seerr-send').textContent,
    lignes, focus: !!document.activeElement && document.activeElement.matches('.mc-seerr-seasons input:not([disabled])'),
    interrupteurs: toggles.length > 0 && toggles.every(t => t.classList.contains('mc-seerr-toggle')
      && getComputedStyle(t).appearance === 'none' && getComputedStyle(t).width === '40px'),
    fondEntete: getComputedStyle(d.querySelector('.mc-seerr-head')).backgroundImage,
    titreAccent: getComputedStyle(d.querySelector('h2')).color === 'rgb(119, 91, 244)',
    capitales: getComputedStyle(pastille).textTransform === 'uppercase',
    avancees: d.querySelectorAll('.mc-seerr-advanced').length,
    demandes: window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').length
  };
});
await saisons.click('.mc-seerr-send');
const sansChoix = await saisons.evaluate(() => ({
  message: document.querySelector('.mc-seerr-message').textContent,
  demandes: window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').length
}));
await saisons.click('.mc-seerr-all');
const toutCoche = await saisons.evaluate(() =>
  Array.from(document.querySelectorAll('.mc-seerr-pick:checked')).map(b => b.value).join(','));
await saisons.click('.mc-seerr-send');
await saisons.waitForFunction(() => !document.querySelector('.mc-seerr-backdrop'));
// La region vive du message est remplie 60 ms apres son insertion (lecteurs d'ecran) : on l'attend.
await saisons.waitForFunction(() => ((document.querySelector('.mc-toast') || {}).textContent || '').length > 0);
const apresSaisons = await saisons.evaluate(() => {
  const demande = window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').pop();
  const b = document.querySelector('.mc-seerr[data-tmdb="66732"]');
  return {
    corps: demande && demande.corps, etat: b.getAttribute('data-state'), texte: b.textContent,
    agit: b.getAttribute('aria-disabled') === 'false', focus: document.activeElement === b,
    toast: (document.querySelector('.mc-toast') || { textContent: '' }).textContent
  };
});
// Echap ferme, et le focus revient au bouton.
await saisons.click('.mc-seerr[data-tmdb="1399"]');
await saisons.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
await saisons.keyboard.press('Escape');
const echap = await saisons.evaluate(() => ({
  fenetre: document.querySelectorAll('.mc-seerr-backdrop').length,
  focus: document.activeElement === document.querySelector('.mc-seerr[data-tmdb="1399"]')
}));
// Quitter la page ferme la fenetre, comme le panneau de personnalisation.
await saisons.click('.mc-seerr[data-tmdb="1399"]');
await saisons.waitForSelector('.mc-seerr-dialog');
await saisons.evaluate(() => { location.hash = '#/details?id=ailleurs'; });
await saisons.waitForTimeout(200);
const apresNavigation = await saisons.evaluate(() => document.querySelectorAll('.mc-seerr-backdrop').length);
await saisons.close();

// EN-TETE 12.1 — releve sur le 12.1 du PC le 2026-09-27 : `.skinHeader` (fixe, z-index 999)
// vit dans un conteneur `sticky` a z-index 1099, qui forme son propre contexte d'empilement.
// Un voile a 1000 passait dessous : l'en-tete cachait le haut de la fenetre. Il est pose
// APRES le clic, sinon il intercepterait ceux de Playwright.
const enteteJellyfin12 = () => {
  const conteneur = document.createElement('div');
  conteneur.style.cssText = 'position:sticky;top:0;z-index:1099';
  conteneur.innerHTML = '<div class="skinHeader" style="position:fixed;top:0;left:0;right:0;'
    + 'height:122px;z-index:999;background:#101010"></div>';
  document.body.insertBefore(conteneur, document.body.firstChild);
};
const couvreEntete = (voile) => {
  const el = document.elementFromPoint(innerWidth / 2, 60);
  return !!(el && el.closest(voile));
};
const sousEntete = await pageSeerr();
await sousEntete.waitForFunction(etatSeerr('66732', 'request'));
await sousEntete.click('.mc-seerr[data-tmdb="66732"]');
await sousEntete.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
await sousEntete.evaluate(enteteJellyfin12);
const enTete = { seerr: await sousEntete.evaluate(couvreEntete, '.mc-seerr-backdrop') };
await sousEntete.close();
const prefsSousEntete = await pageAudit();
await prefsSousEntete.waitForSelector('.mc-prefs-open');
await prefsSousEntete.click('.mc-prefs-open');
await prefsSousEntete.evaluate(enteteJellyfin12);
enTete.preferences = await prefsSousEntete.evaluate(couvreEntete, '.mc-prefs-backdrop');
await prefsSousEntete.close();

// Sans demandes partielles dans Seerr : la serie part en entier, specials exceptes.
const entiere = await pageSeerr({ __partiel: false });
await entiere.waitForFunction(etatSeerr('66732', 'request'));
await entiere.click('.mc-seerr[data-tmdb="66732"]');
await entiere.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
const serieEntiere = await entiere.evaluate(() => ({
  toutes: document.querySelectorAll('.mc-seerr-pick:not([disabled])').length,
  cochees: Array.from(document.querySelectorAll('.mc-seerr-pick:checked')).map(b => b.value).join(','),
  tout: !!document.querySelector('.mc-seerr-all'),
  envoyer: document.querySelector('.mc-seerr-send').textContent
}));
await entiere.click('.mc-seerr-send');
await entiere.waitForFunction(() => !document.querySelector('.mc-seerr-backdrop'));
serieEntiere.envoye = await entiere.evaluate(() =>
  window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').pop().corps.Seasons.join(','));
await entiere.close();

// Refus dans la fenetre : le message s'y affiche et elle reste ouverte.
const refusSaisons = await pageSeerr({ __refus: 404 });
await refusSaisons.waitForFunction(etatSeerr('66732', 'request'));
await refusSaisons.click('.mc-seerr[data-tmdb="66732"]');
await refusSaisons.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
await refusSaisons.click('.mc-seerr-all');
await refusSaisons.click('.mc-seerr-send');
await refusSaisons.waitForFunction(() => document.querySelector('.mc-seerr-message').textContent !== '');
const refusDansFenetre = await refusSaisons.evaluate(() => ({
  message: document.querySelector('.mc-seerr-message').textContent,
  ouverte: document.querySelectorAll('.mc-seerr-backdrop').length === 1,
  rendue: !document.querySelector('.mc-seerr-send').disabled
}));
await refusSaisons.close();

// Seerr injoignable a l'ouverture : la fenetre le dit.
const saisonsIllisibles = await pageSeerr({ __refusSaisons: true });
await saisonsIllisibles.waitForFunction(etatSeerr('66732', 'request'));
await saisonsIllisibles.click('.mc-seerr[data-tmdb="66732"]');
await saisonsIllisibles.waitForFunction(() => /Seerr hors ligne/.test(document.querySelector('.mc-seerr-seasons').textContent));
const saisonsHorsLigne = await saisonsIllisibles.evaluate(() => ({
  envoi: document.querySelector('.mc-seerr-send').disabled,
  couleurNote: getComputedStyle(document.querySelector('.mc-seerr-seasons .mc-seerr-note')).color,
  fondEnvoi: getComputedStyle(document.querySelector('.mc-seerr-send')).backgroundColor
}));
await saisonsIllisibles.close();

// OPTIONS AVANCEES — serveur, profil et dossier, comme chez Jellyfin Enhanced.
const avancee = await pageSeerr({ __avance: true });
await avancee.waitForFunction(etatSeerr('66732', 'request'));
await avancee.click('.mc-seerr[data-tmdb="66732"]');
await avancee.waitForSelector('.mc-seerr-advanced:not([hidden]) .mc-seerr-server option', { state: 'attached' });
const optionsSerie = await avancee.evaluate(() => {
  const section = document.querySelector('.mc-seerr-advanced');
  const choisi = (sel) => section.querySelector(sel).selectedOptions[0].textContent;
  return {
    titre: section.querySelector('h3').textContent,
    serveurs: Array.from(section.querySelectorAll('.mc-seerr-server option')).map(o => o.textContent).join(','),
    serveur: choisi('.mc-seerr-server'), profil: choisi('.mc-seerr-profile'), dossier: choisi('.mc-seerr-folder')
  };
});
await avancee.selectOption('.mc-seerr-server', '1');
const apres4k = await avancee.evaluate(() => ({
  profil: document.querySelector('.mc-seerr-profile').value,
  dossier: document.querySelector('.mc-seerr-folder').value
}));
await avancee.selectOption('.mc-seerr-server', '0');
await avancee.selectOption('.mc-seerr-profile', '6');
await avancee.selectOption('.mc-seerr-folder', '/series2');
await avancee.click('.mc-seerr-all');
await avancee.click('.mc-seerr-send');
await avancee.waitForFunction(() => !document.querySelector('.mc-seerr-backdrop'));
const demandeAvancee = await avancee.evaluate(() =>
  window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').pop().corps);
// Avec les options avancees, un film ouvre lui aussi sa fenetre.
await avancee.click('.mc-seerr[data-tmdb="27205"]');
await avancee.waitForSelector('.mc-seerr-advanced:not([hidden]) .mc-seerr-server option', { state: 'attached' });
const fenetreFilm = await avancee.evaluate(() => ({
  titre: document.querySelector('.mc-seerr-dialog h2').textContent,
  saisons: document.querySelectorAll('.mc-seerr-dialog .mc-seerr-seasons').length,
  envoiActif: !document.querySelector('.mc-seerr-send').disabled,
  dossier: document.querySelector('.mc-seerr-folder').selectedOptions[0].textContent
}));
await avancee.click('.mc-seerr-send');
await avancee.waitForFunction(() => !document.querySelector('.mc-seerr-backdrop'));
const demandeFilm = await avancee.evaluate(() => ({
  corps: window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').pop().corps,
  etat: document.querySelector('.mc-seerr[data-tmdb="27205"]').getAttribute('data-state')
}));
await avancee.close();

// FICHE — le bouton « i » d'un titre absent ouvre le synopsis et les liens, sans rien demander.
const fiche = await pageSeerr();
await fiche.waitForFunction(etatSeerr('27205', 'request'));
await fiche.click('.mc-info[data-tmdb="27205"]');
await fiche.waitForSelector('.mc-seerr-link');
const ficheVue = await fiche.evaluate(() => {
  const d = document.querySelector('.mc-seerr-dialog');
  return {
    titre: d.querySelector('h2').textContent, resume: d.querySelector('.mc-seerr-overview').textContent,
    liens: Array.from(d.querySelectorAll('.mc-seerr-link')).map(a => ({
      href: a.getAttribute('href'), cible: a.getAttribute('target'), rel: a.getAttribute('rel') })),
    demandes: window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').length,
    envoyer: !!d.querySelector('.mc-seerr-send'), bouton: document.querySelector('.mc-info[data-tmdb="27205"]').getAttribute('aria-label')
  };
});
await fiche.click('.mc-seerr-cancel');
await fiche.waitForFunction(() => !document.querySelector('.mc-seerr-backdrop'));
// La fenetre des saisons d'une serie montre aussi le synopsis.
await fiche.click('.mc-seerr[data-tmdb="66732"]');
await fiche.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
const resumeSerie = await fiche.evaluate(() => {
  const o = document.querySelector('.mc-seerr-dialog .mc-seerr-overview');
  return { texte: o.textContent, cache: o.hidden };
});
await fiche.close();
const sansLien = await pageSeerr({ __sansLienSeerr: true });
await sansLien.waitForFunction(etatSeerr('27205', 'request'));
await sansLien.click('.mc-info[data-tmdb="27205"]');
await sansLien.waitForSelector('.mc-seerr-link');
const liensSansSeerr = await sansLien.evaluate(() =>
  Array.from(document.querySelectorAll('.mc-seerr-link')).map(a => a.textContent));
await sansLien.close();
const fichePanne = await pageSeerr({ __refusFiche: true });
await fichePanne.waitForFunction(etatSeerr('27205', 'request'));
await fichePanne.click('.mc-info[data-tmdb="27205"]');
await fichePanne.waitForFunction(() => (document.querySelector('.mc-seerr-overview') || {}).textContent
  === 'Le résumé n\'a pas pu être chargé.');
const fichePanneVue = await fichePanne.evaluate(() => ({
  fermer: !!document.querySelector('.mc-seerr-cancel'), liens: document.querySelectorAll('.mc-seerr-link').length }));
// Contraste : le texte blanc de chaque etat du bouton atteint le seuil AA (4,5:1).
const contrastes = await fichePanne.evaluate(() => {
  const luminance = (rgb) => {
    const [r, g, b] = rgb.match(/\d+/g).slice(0, 3).map(Number).map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ligne = document.querySelector('.mc-row');
  return ['request', 'pending', 'processing', 'partial', 'available', 'blocked', 'error'].map((ton) => {
    const bouton = document.createElement('button');
    bouton.className = 'mc-seerr';
    bouton.setAttribute('data-tone', ton);
    ligne.appendChild(bouton);
    const fond = getComputedStyle(bouton).backgroundColor;
    ligne.removeChild(bouton);
    return { ton, rapport: Math.round(1.05 / (luminance(fond) + 0.05) * 100) / 100 };
  });
});
const contrastesFiche = await fichePanne.evaluate(() => {
  const canaux = (c) => (c.match(/[\d.]+/g) || []).map(Number);
  const lin = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const poser = (fond, c) => { const a = c.length > 3 ? c[3] : 1; return [0, 1, 2].map((k) => c[k] * a + fond[k] * (1 - a)); };
  const rapport = (x, y) => Math.round((Math.max(lum(x), lum(y)) + 0.05) / (Math.min(lum(x), lum(y)) + 0.05) * 100) / 100;
  const fondDe = (el) => {
    const chaine = [];
    for (let n = el; n; n = n.parentElement) chaine.unshift(canaux(getComputedStyle(n).backgroundColor));
    return chaine.reduce((fond, c) => (c.length ? poser(fond, c) : fond), [0, 0, 0]);
  };
  const fenetre = document.createElement('div');
  fenetre.className = 'mc-seerr-dialog';
  fenetre.innerHTML = '<div class="mc-seerr-season"><span class="mc-seerr-season-episodes">8</span>'
    + '<span class="mc-seerr-season-state" data-state="requested">Demande</span></div>';
  document.body.appendChild(fenetre);
  const episodes = fenetre.querySelector('.mc-seerr-season-episodes');
  const pastille = fenetre.querySelector('.mc-seerr-season-state');
  const res = {
    episodes: rapport(canaux(getComputedStyle(episodes).color), fondDe(episodes)),
    demande: rapport(canaux(getComputedStyle(pastille).color), fondDe(pastille))
  };
  fenetre.remove();
  return res;
});
const survolFiltre = await fichePanne.evaluate(() => {
  const b = document.querySelector('.mc-seerr[data-tmdb="27205"]');
  return b ? getComputedStyle(b).filter : 'absent';
});
const sourceScript = fs.readFileSync(path.join(here, '..', '..', 'Web', 'media-carousel.js'), 'utf8');
await fichePanne.close();

// Options illisibles : la section reste cachee, et la demande part sans elles.
const sansOptions = await pageSeerr({ __avance: true, __refusOptions: true });
await sansOptions.waitForFunction(etatSeerr('27205', 'request'));
await sansOptions.click('.mc-seerr[data-tmdb="27205"]');
await sansOptions.waitForSelector('.mc-seerr-dialog');
await sansOptions.waitForTimeout(200);
const optionsIllisibles = await sansOptions.evaluate(() => ({
  cachee: document.querySelector('.mc-seerr-advanced').hidden
}));
await sansOptions.click('.mc-seerr-send');
await sansOptions.waitForFunction(() => !document.querySelector('.mc-seerr-backdrop'));
optionsIllisibles.corps = await sansOptions.evaluate(() =>
  window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').pop().corps);
await sansOptions.close();

// Integration non configuree : ni bouton, ni appel — et la rangee a la meme hauteur.
const sansSeerr = await pageSeerr({ __seerr: false });
await sansSeerr.waitForTimeout(300);
const sansSeerrVu = await sansSeerr.evaluate(() => ({
  boutons: document.querySelectorAll('.mc-seerr').length,
  appels: window.__appels.length,
  hauteurRangee: document.querySelector('.mc-row').getBoundingClientRect().height
}));
await sansSeerr.close();

// Plus de titres qu'un lot n'en accepte.
const vingtCinq = Array.from({ length: 25 }, (_, i) =>
  ({ Rank: i + 1, Name: 'Absent ' + i, TmdbId: String(1000 + i), MediaType: 'movie', Item: null }));
const lot = await pageSeerr({
  __global: vingtCinq,
  __etats: Object.fromEntries(vingtCinq.map(e => ['movie:' + e.TmdbId, 'request']))
});
await lot.waitForFunction(() => document.querySelectorAll('.mc-seerr[data-state="request"]').length === 25);
const lotsDecoupes = await lot.evaluate(() =>
  window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Status').map(a => a.corps.length));
await lot.close();

// L'accueil est reconstruit a chaque affichage : l'etat deja connu revient aussitot,
// sans attendre une reponse de Seerr ralentie a trois secondes.
const memoire = await pageSeerr();
await memoire.waitForFunction(etatSeerr('27205', 'request'));
await memoire.evaluate(() => {
  window.__lenteur = 3000;
  document.querySelectorAll('.mc-row').forEach(r => r.remove());
});
// `attached` : par defaut, Playwright attend qu'un element soit VISIBLE — donc, ici, que
// Seerr ait repondu. C'est l'etat a l'insertion qu'il faut lire.
await memoire.waitForSelector('.mc-seerr', { state: 'attached' });
const etatAuRetour = await memoire.evaluate(() =>
  document.querySelector('.mc-seerr[data-tmdb="27205"]').getAttribute('data-state'));
await memoire.close();

// ---------------------------------------------------------------------------------------
// Appli TV (mesure sur une TV Samsung, Tizen 9, appli Jellyfin empaquetee).
// La classe `layout-tv` est posee avant le script, comme le fait jellyfin-web en mode TV.
// La police de la TV dessine ses chiffres a 84 unites de haut (79 sur le PC) : on la simule
// par la mesure du canevas. Retour de la telecommande : code 10009 (Tizen).
const touche = (vue, code, cle) => vue.evaluate(([c, k]) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
  Object.defineProperty(e, 'keyCode', { get: () => c });
  (document.activeElement || document.body).dispatchEvent(e);
  // Un appui complet : la touche est relachee (voir releaseEnter). Un appui maintenu passe par `toucheRep`.
  const relache = new KeyboardEvent('keyup', { key: k, bubbles: true });
  Object.defineProperty(relache, 'keyCode', { get: () => c });
  (document.activeElement || document.body).dispatchEvent(relache);
  return e.defaultPrevented;
}, [code, cle]);
const enTv = async (vue) => {
  await vue.addInitScript(() => {
    const mesure = CanvasRenderingContext2D.prototype.measureText;
    CanvasRenderingContext2D.prototype.measureText = function (t) {
      const m = mesure.call(this, t);
      return /108px/.test(this.font) ? { width: m.width, actualBoundingBoxAscent: 84 } : m;
    };
    window.__routes = [];
    window.Emby = { Page: { show: (chemin) => { window.__routes.push(chemin); return Promise.resolve(); } } };
  });
};

const tvPrefs = await browser.newPage({ viewport: { width: 1280, height: 900 } });
tvPrefs.on('pageerror', e => errors.push('pageerror(tv): ' + e.message));
await enTv(tvPrefs);
await tvPrefs.addInitScript(() => { window.__allowPrefs = true; });
await tvPrefs.goto('file://' + path.join(here, 'home.html'));
await tvPrefs.evaluate(() => document.documentElement.classList.add('layout-tv'));
await tvPrefs.evaluate(stub);
await tvPrefs.evaluate(script);
await tvPrefs.waitForSelector('.mc-ranked');
const tvCartes = await tvPrefs.evaluate(() => {
  const carte = document.querySelector('.mc-ranked');
  const lien = carte.querySelector('a.itemAction');
  carte.focus();
  return {
    carteFocalisee: document.activeElement === carte,
    focusable: carte.classList.contains('focusable') && carte.getAttribute('tabindex') === '0',
    lienHorsParcours: lien.getAttribute('tabindex') === '-1',
    nom: carte.getAttribute('aria-label') === lien.getAttribute('aria-label'),
    corps: parseFloat(getComputedStyle(document.querySelector('.mc-rank text')).fontSize)
  };
});
const okSurCarte = await touche(tvPrefs, 13, 'Enter');
const routeOk = await tvPrefs.evaluate(() => ({ routes: window.__routes.slice(), hash: location.hash }));
// Le bouton de l'en-tete sort du parcours ; le panneau s'ouvre depuis une tuile au bout de
// la rangee (mesure sur une box Android TV et une TV Samsung : le petit bouton attrapait le
// focus en descendant depuis les bibliotheques).
const tvRoue = await tvPrefs.evaluate(() => {
  const tuiles = document.querySelectorAll('.mc-strip .mc-prefs-tile');
  const bande = tuiles[0] && tuiles[0].parentNode;
  return {
    enTete: getComputedStyle(document.querySelector('.mc-row-header .mc-prefs-open')).display,
    tuiles: tuiles.length, auBout: !!bande && bande.lastElementChild === tuiles[0]
  };
});
// Ouverture du panneau a la telecommande : focus sur le premier reglage, dans un conteneur.
await tvPrefs.focus('.mc-prefs-tile');
await tvPrefs.keyboard.press('Enter');
await tvPrefs.waitForSelector('.mc-prefs');
const tvPanneau = await tvPrefs.evaluate(() => ({
  conteneur: document.querySelector('.mc-prefs').classList.contains('focuscontainer'),
  premier: document.activeElement === document.querySelector('.mc-prefs input[type=checkbox]'),
  coche: document.activeElement.checked
}));
// Chaque reglage du panneau se voit de loin a la telecommande, curseur compris.
const tvCadres = await tvPrefs.evaluate(() => {
  const cadre = (el) => { el.focus(); const s = getComputedStyle(el); return s.outlineStyle + ' ' + s.outlineWidth + ' ' + s.outlineColor; };
  const curseur = document.getElementById('mc-prefs-scale');
  const fleche = document.querySelector('.mc-prefs .mc-prefs-down');
  const res = {
    curseurAtteignable: curseur.classList.contains('focusable'),
    curseur: cadre(curseur), fleche: cadre(fleche),
    ligne: getComputedStyle(fleche.closest('li')).backgroundColor,
    enregistrer: cadre(document.querySelector('.mc-prefs-save'))
  };
  document.querySelector('.mc-prefs input[type=checkbox]').focus();
  return res;
});
await tvPrefs.waitForTimeout(650); // l'appui qui a ouvert la fenetre n'est plus maintenu (voir isOpeningEnter)
const okCase = await touche(tvPrefs, 13, 'Enter');
const caseApres = await tvPrefs.evaluate(() => document.activeElement.checked);
// Recochee : sans changement en attente, un seul Retour ferme (voir holdUnsaved).
await touche(tvPrefs, 13, 'Enter');
const retourPanneau = await touche(tvPrefs, 10009, '');
const apresRetour = await tvPrefs.evaluate(() => ({
  panneau: document.querySelectorAll('.mc-prefs-backdrop').length,
  focus: document.activeElement === document.querySelector('.mc-prefs-tile')
}));
// Fermee par la touche Retour d'une TV Samsung, la fenetre a rendu son etape d'historique.
await tvPrefs.waitForTimeout(300);
const etapeRendue = await tvPrefs.evaluate(() => !(history.state && history.state.mcDialog));
// Appli Android TV : Retour n'arrive pas comme une touche, l'appli revient en arriere dans
// l'historique (mesure sur une box Freebox Pop). L'ouverture a pris une etape : le retour ferme.
await tvPrefs.focus('.mc-prefs-tile');
await tvPrefs.keyboard.press('Enter');
await tvPrefs.waitForSelector('.mc-prefs');
const etapePrise = await tvPrefs.evaluate(() => !!(history.state && history.state.mcDialog));
await tvPrefs.evaluate(() => history.back());
await tvPrefs.waitForTimeout(400);
const retourAndroid = await tvPrefs.evaluate(() => ({
  panneau: document.querySelectorAll('.mc-prefs-backdrop').length,
  focus: document.activeElement === document.querySelector('.mc-prefs-tile'),
  hash: location.hash
}));

// Panneau « Mes rangees » a la telecommande. Constat sur une box Android TV : depuis « Top mondial »,
// Bas tombait sur Enregistrer, la couleur, le curseur et la case « Masquer » etaient sautes (navigation
// geometrique de jellyfin-web, champs decales a droite). Haut/Bas visitent donc chaque bande dans l'ordre,
// Gauche/Droite se deplacent dans la bande, et rien ne sort du panneau.
const tvNav = await browser.newPage({ viewport: { width: 1280, height: 900 } });
tvNav.on('pageerror', e => errors.push('pageerror(tv nav): ' + e.message));
await enTv(tvNav);
await tvNav.addInitScript(() => { window.__allowPrefs = true; });
await tvNav.goto('file://' + path.join(here, 'home.html'));
await tvNav.evaluate(() => document.documentElement.classList.add('layout-tv'));
await tvNav.evaluate(stub);
await tvNav.evaluate(script);
await tvNav.waitForSelector('.mc-prefs-tile');
await tvNav.focus('.mc-prefs-tile');
await tvNav.keyboard.press('Enter');
await tvNav.waitForSelector('.mc-prefs');
const arret = () => tvNav.evaluate(() => {
  const a = document.activeElement;
  if (!a || a === document.body) return 'corps';
  if (a.id) return a.id;
  if (a.classList.contains('mc-prefs-swatch')) return 'pastille';
  if (a.closest('.mc-prefs-foot')) return a.className.replace(/^mc-prefs-/, 'pied:');
  const li = a.closest('.mc-prefs li');
  if (li) return 'rangee:' + li.dataset.row + ':' + (a.type === 'checkbox' ? 'case' : /up/.test(a.className) ? 'haut' : 'bas');
  return a.className || a.tagName;
});
const nbRangees = await tvNav.evaluate(() => document.querySelectorAll('.mc-prefs li').length);
const descente = [await arret()];
for (let i = 0; i < nbRangees + 4; i++) { await tvNav.keyboard.press('ArrowDown'); descente.push(await arret()); }
const montee = [];
for (let i = 0; i < 5; i++) { await tvNav.keyboard.press('ArrowUp'); montee.push(await arret()); }
// Gauche/Droite dans la bande des pastilles, sans en sortir.
await tvNav.focus('.mc-prefs-swatch');
const nbPastilles = await tvNav.evaluate(() => document.querySelectorAll('.mc-prefs-swatch').length);
const droite = [];
for (let i = 0; i < nbPastilles + 1; i++) {
  await tvNav.keyboard.press('ArrowRight');
  droite.push(await tvNav.evaluate(() => Array.from(document.querySelectorAll('.mc-prefs-swatch')).indexOf(document.activeElement)));
}
await tvNav.keyboard.press('ArrowLeft');
const gaucheIdx = await tvNav.evaluate(() => Array.from(document.querySelectorAll('.mc-prefs-swatch')).indexOf(document.activeElement));
// OK sur une pastille la choisit ; Gauche/Droite sur le curseur changent sa valeur sans quitter le champ.
await tvNav.focus('.mc-prefs-swatch:nth-of-type(2)');
await tvNav.waitForTimeout(650);
await tvNav.keyboard.press('Enter');
const pastille = await tvNav.evaluate(() => {
  const p = document.activeElement;
  return {
    pressee: p.getAttribute('aria-pressed'), couleur: document.getElementById('mc-prefs-color').value,
    accent: getComputedStyle(document.querySelector('.mc-prefs')).getPropertyValue('--mc-accent').trim(), voulue: p.dataset.color,
    uneSeule: document.querySelectorAll('.mc-prefs-swatch[aria-pressed="true"]').length
  };
});
await tvNav.focus('#mc-prefs-scale');
const echelleAvant = await tvNav.evaluate(() => document.getElementById('mc-prefs-scale').value);
await tvNav.keyboard.press('ArrowLeft');
const echelle = await tvNav.evaluate((avant) => ({
  avant, apres: document.getElementById('mc-prefs-scale').value, surCurseur: document.activeElement.id,
  affichee: document.getElementById('mc-prefs-scale-value').textContent
}), echelleAvant);
// Aux extremites rien ne s'echappe : Haut depuis la premiere case, Bas depuis le pied.
await tvNav.focus('.mc-prefs li input[type=checkbox]');
await tvNav.keyboard.press('ArrowUp');
const hautBout = await arret();
await tvNav.focus('.mc-prefs-save');
await tvNav.keyboard.press('ArrowDown');
const basBout = await arret();
// Enregistrer envoie la couleur choisie a la telecommande.
await tvNav.focus('.mc-prefs-save');
await tvNav.waitForTimeout(650); // l'appui qui a ouvert la fenetre n'est plus maintenu (voir isOpeningEnter)
await tvNav.keyboard.press('Enter');
await tvNav.waitForFunction(() => (window.__ajax || []).length === 1, { timeout: 4000 });
const envoye = await tvNav.evaluate(() => window.__ajax[0].body);
await tvNav.close();

// Sur ordinateur : un clic passe par le routeur, un clic modifie garde le lien.
const routeur = await browser.newPage({ viewport: { width: 1280, height: 900 } });
routeur.on('pageerror', e => errors.push('pageerror(routeur): ' + e.message));
await routeur.addInitScript(() => {
  window.__routes = [];
  window.Emby = { Page: { show: (chemin) => { window.__routes.push(chemin); return Promise.resolve(); } } };
});
await routeur.goto('file://' + path.join(here, 'home.html'));
await routeur.evaluate(stub);
await routeur.evaluate(script);
await routeur.waitForSelector('.mc-ranked a.itemAction');
const bureau = await routeur.evaluate(() => {
  const lien = document.querySelector('.mc-ranked a.itemAction');
  const clic = (o) => {
    const e = new MouseEvent('click', Object.assign({ bubbles: true, cancelable: true }, o));
    lien.dispatchEvent(e);
    return e.defaultPrevented;
  };
  const simple = clic({});
  const modifie = clic({ ctrlKey: true });
  const carte = lien.closest('.card');
  return {
    simple, modifie, routes: window.__routes.slice(), href: lien.getAttribute('href'),
    pasDeTabindex: !carte.hasAttribute('tabindex') && !lien.hasAttribute('tabindex'),
    corps: parseFloat(getComputedStyle(document.querySelector('.mc-rank text')).fontSize)
  };
});

// Fenetre Seerr a la telecommande : conteneur de focus, OK coche, Retour ferme.
const tvSeerr = await browser.newPage({ viewport: { width: 1280, height: 900 } });
tvSeerr.on('pageerror', e => errors.push('pageerror(tv seerr): ' + e.message));
await enTv(tvSeerr);
await tvSeerr.goto('file://' + path.join(here, 'home.html'));
await tvSeerr.evaluate(() => document.documentElement.classList.add('layout-tv'));
await tvSeerr.evaluate(serveurSeerr);
await tvSeerr.evaluate(script);
await tvSeerr.waitForFunction(etatSeerr('66732', 'request'));
// Le titre absent : sa carte prend le focus, son bouton non ; OK sur la carte ouvre la demande.
const tvAbsent = await tvSeerr.evaluate(() => {
  const bouton = document.querySelector('.mc-seerr[data-tmdb="66732"]');
  const carte = bouton.closest('.card');
  carte.focus();
  return {
    carte: document.activeElement === carte && carte.classList.contains('focusable')
      && carte.getAttribute('tabindex') === '0',
    bouton: bouton.getAttribute('tabindex')
  };
});
const okAbsent = await touche(tvSeerr, 13, 'Enter');
// Une serie s'ouvre en deux etapes a la telecommande : le synopsis, puis les saisons.
await tvSeerr.waitForSelector('.mc-seerr-next');
await tvSeerr.focus('.mc-seerr-next');
await tvSeerr.waitForTimeout(650); // l'appui qui a ouvert la fenetre n'est plus maintenu (voir isOpeningEnter)
await tvSeerr.keyboard.press('Enter');
await tvSeerr.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
await tvSeerr.focus('.mc-seerr-pick');
const tvFenetre = await tvSeerr.evaluate(() => ({
  conteneur: document.querySelector('.mc-seerr-dialog').classList.contains('focuscontainer'),
  coche: document.activeElement.checked
}));
// Jellyfin met 1rem a 20 px en TV (fonts.scss : .layout-tv { font-size: 125% }) : les petits textes
// de la fenetre ne descendent pas sous ce minimum.
const tvTailles = await tvSeerr.evaluate(() => {
  document.documentElement.style.fontSize = '125%';
  const taille = (sel) => { const n = document.querySelector(sel); return n ? parseFloat(getComputedStyle(n).fontSize) : null; };
  return {
    annee: taille('.mc-seerr-season-year'),
    episodes: taille('.mc-seerr-season-episodes'),
    etat: taille('.mc-seerr-season-state'),
    pied: taille('.mc-seerr-foot button'),
    css: document.getElementById('mc-styles').textContent
  };
});
await tvSeerr.waitForTimeout(650); // l'appui qui a ouvert la fenetre n'est plus maintenu (voir isOpeningEnter)
await touche(tvSeerr, 13, 'Enter');
const saisonCochee = await tvSeerr.evaluate(() => document.activeElement.checked);
const retourSeerr = await touche(tvSeerr, 10009, '');
const apresRetourSeerr = await tvSeerr.evaluate(() => ({
  fenetre: document.querySelectorAll('.mc-seerr-backdrop').length,
  focus: document.activeElement === document.querySelector('.mc-seerr[data-tmdb="66732"]').closest('.card'),
  demandes: window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').length
}));

// TV, serie sans demandes partielles : a l'ouverture, le focus ne doit pas tomber sur « Demander »
// (action definitive, a un OK de l'envoi) ; et un OK maintenu (touche repetee) ne rouvre ni ne
// declenche rien : seul l'appui initial agit.
const tvEntiere = await browser.newPage({ viewport: { width: 1280, height: 900 } });
tvEntiere.on('pageerror', e => errors.push('pageerror(tv entiere): ' + e.message));
await enTv(tvEntiere);
await tvEntiere.goto('file://' + path.join(here, 'home.html'));
await tvEntiere.evaluate(() => { document.documentElement.classList.add('layout-tv'); window.__partiel = false; });
await tvEntiere.evaluate(serveurSeerr);
await tvEntiere.evaluate(script);
await tvEntiere.waitForFunction(etatSeerr('66732', 'request'));
const reperage = () => {
  const carte = document.querySelector('.mc-seerr[data-tmdb="66732"]').closest('.card');
  carte.focus();
  const envoi = (repeat) => {
    const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat });
    Object.defineProperty(e, 'keyCode', { get: () => 13 });
    carte.dispatchEvent(e);
  };
  window.__okCarte = envoi;
};
await tvEntiere.evaluate(reperage);
await tvEntiere.evaluate(() => window.__okCarte(true));
await tvEntiere.waitForTimeout(500); // plus de 400 ms : le nouvel appui n est plus pris pour la suite du maintien
const toucheRepetee = await tvEntiere.evaluate(() => ({
  fenetres: document.querySelectorAll('.mc-seerr-backdrop').length,
  appels: window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Seasons').length
}));
await tvEntiere.evaluate(() => window.__okCarte(false));
await tvEntiere.waitForSelector('.mc-seerr-next');
await tvEntiere.focus('.mc-seerr-next');
await tvEntiere.waitForTimeout(650); // l'appui qui a ouvert la fenetre n'est plus maintenu (voir isOpeningEnter)
await tvEntiere.keyboard.press('Enter');
await tvEntiere.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
await tvEntiere.waitForTimeout(300);
const focusEntiere = await tvEntiere.evaluate(() => ({
  classe: document.activeElement.className,
  surEnvoi: !!document.activeElement.closest('.mc-seerr-send')
}));
await tvEntiere.close();

// TV : pas de bouton « i », la fiche s'ouvre sur OK quand le titre est deja demande ; elle reste
// fermee pour un titre disponible ; la fenetre de demande porte les liens avant de demander.
const tvFiche = await browser.newPage({ viewport: { width: 1280, height: 900 } });
tvFiche.on('pageerror', e => errors.push('pageerror(tv fiche): ' + e.message));
await enTv(tvFiche);
// Un titre « partiellement disponible » (Interstellar) : il doit s'ouvrir comme un titre demande.
await tvFiche.addInitScript(() => {
  window.__etats = {
    'movie:27205': 'request', 'tv:1399': 'request-missing', 'tv:87108': 'available', 'movie:550': null,
    'movie:157336': 'partial', 'tv:66732': 'request', 'tv:95396': 'pending'
  };
});
await tvFiche.goto('file://' + path.join(here, 'home.html'));
await tvFiche.evaluate(() => document.documentElement.classList.add('layout-tv'));
await tvFiche.evaluate(serveurSeerr);
await tvFiche.evaluate(script);
await tvFiche.waitForFunction(etatSeerr('95396', 'pending'));
await tvFiche.waitForFunction(etatSeerr('87108', 'available'));
await tvFiche.waitForFunction(etatSeerr('157336', 'partial'));
const okSur = async (tmdb) => {
  await tvFiche.evaluate((t) => document.querySelector('.mc-seerr[data-tmdb="' + t + '"]').closest('.card').focus(), tmdb);
  await touche(tvFiche, 13, 'Enter');
  await tvFiche.waitForTimeout(500);
  const etat = await tvFiche.evaluate(() => {
    const f = document.querySelector('.mc-seerr-backdrop');
    return {
      fenetre: !!f, liens: f ? f.querySelectorAll('.mc-seerr-link').length : 0,
      synopsis: f ? f.querySelector('.mc-seerr-overview').textContent : '',
      envoyer: f ? !!f.querySelector('.mc-seerr-send') : false,
      suite: f ? !!f.querySelector('.mc-seerr-next') : false
    };
  });
  await touche(tvFiche, 10009, '');
  await tvFiche.waitForTimeout(200);
  etat.retour = await tvFiche.evaluate((t) => document.activeElement === document.querySelector('.mc-seerr[data-tmdb="' + t + '"]').closest('.card')
    && !document.querySelector('.mc-seerr-backdrop'), tmdb);
  return etat;
};
const ficheDemandee = await okSur('95396');
const ficheDisponible = await okSur('87108');
const fichePartielle = await okSur('157336');
const ficheAvantDemande = await okSur('66732');
const etapeSerie = await (async () => {
  await tvFiche.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="66732"]').closest('.card').focus());
  await touche(tvFiche, 13, 'Enter');
  await tvFiche.waitForSelector('.mc-seerr-next', { timeout: 4000 });
  await tvFiche.waitForTimeout(700);
  const premiere = await tvFiche.evaluate(() => ({ synopsis: document.querySelector('.mc-seerr-overview').textContent, envoyer: !!document.querySelector('.mc-seerr-send') }));
  await tvFiche.focus('.mc-seerr-next');
  await tvFiche.keyboard.press('Enter');
  await tvFiche.waitForSelector('.mc-seerr-pick', { timeout: 4000 });
  await tvFiche.waitForTimeout(500);
  const seconde = await tvFiche.evaluate(() => { const o = document.querySelector('.mc-seerr-overview'); return { saisons: document.querySelectorAll('.mc-seerr-pick').length, synopsis: o ? (o.hidden ? '' : o.textContent) : '', envoyer: !!document.querySelector('.mc-seerr-send') }; });
  await touche(tvFiche, 10009, '');
  await tvFiche.waitForTimeout(300);
  seconde.retour = await tvFiche.evaluate(() => !document.querySelector('.mc-seerr-backdrop') && document.activeElement.classList.contains('card'));
  return { premiere, seconde };
})();
const demandesAvant = await tvFiche.evaluate(() => window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').length);
const ficheFilmADemander = await okSur('27205');
const demandesApres = await tvFiche.evaluate(() => window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').length);
const envoiFilm = await (async () => {
  await tvFiche.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="27205"]').closest('.card').focus());
  await touche(tvFiche, 13, 'Enter');
  await tvFiche.waitForSelector('.mc-seerr-next', { timeout: 4000 });
  const avant = await tvFiche.evaluate(() => window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').length);
  await tvFiche.focus('.mc-seerr-next');
  await tvFiche.waitForTimeout(650);
  await tvFiche.keyboard.press('Enter');
  await tvFiche.waitForTimeout(600);
  return tvFiche.evaluate((n) => ({
    demandes: window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').length - n,
    fermee: !document.querySelector('.mc-seerr-backdrop'),
    libelle: null
  }), avant);
})();

// TV : un titre long et un synopsis long ne cachent rien (titre sur deux lignes, premiere case visible).
const longTitre = 'Les chroniques extraordinaires et peu connues du royaume lointain de Westeros et au-dela';
const longSynopsis = Array.from({ length: 180 }, (_, i) => 'mot' + i).join(' ');
await tvFiche.setViewportSize({ width: 1280, height: 720 });
const mesureFiche = async (tmdb) => {
  await tvFiche.evaluate((t) => document.querySelector('.mc-seerr[data-tmdb="' + t + '"]').closest('.card').focus(), tmdb);
  await touche(tvFiche, 13, 'Enter');
  await tvFiche.waitForSelector('.mc-seerr-overview:not([hidden])', { timeout: 4000 });
  await tvFiche.waitForTimeout(900);
  const m = await tvFiche.evaluate(([titre, synopsis]) => {
    const f = document.querySelector('.mc-seerr-backdrop');
    const sub = f.querySelector('.mc-seerr-subtitle'), head = f.querySelector('.mc-seerr-head');
    const body = f.querySelector('.mc-seerr-body');
    sub.textContent = titre;
    f.querySelector('.mc-seerr-title').textContent = titre;
    f.querySelector('.mc-seerr-overview').textContent = synopsis;
    const dedans = (el) => {
      const b = el.getBoundingClientRect(), c = body.getBoundingClientRect();
      return b.top >= c.top - 1 && b.bottom <= c.bottom + 1;
    };
    const premiere = f.querySelector('.mc-seerr-body input:not([disabled])');
    return {
      titreCoupe: sub.scrollWidth > sub.clientWidth + 1,
      titreRogne: sub.getBoundingClientRect().bottom > head.getBoundingClientRect().bottom + 1
        || f.querySelector('.mc-seerr-title').getBoundingClientRect().bottom > head.getBoundingClientRect().bottom + 1,
      premiereCase: premiere ? dedans(premiere) : null,
      envoyerVisible: (() => { const e = f.querySelector('.mc-seerr-send'); if (!e) return null; const b = e.getBoundingClientRect(); return b.bottom <= window.innerHeight && b.top >= 0; })()
    };
  }, [longTitre, longSynopsis]);
  await touche(tvFiche, 10009, '');
  await tvFiche.waitForTimeout(200);
  return m;
};
const tvLongFiche = await mesureFiche('95396');
const tvLongDemande = await mesureFiche('27205');
await tvFiche.close();

// LANGUE — `lang` de <html> : anglais pour toute langue autre que le francais, francais si
// l'attribut est absent ou en `fr` (avec region). Meme fixture, memes gestes que plus haut.
const enSeerr = await pageSeerr({ __lang: 'en' });
await enSeerr.waitForFunction(etatSeerr('27205', 'request'));
const enBouton = await enSeerr.evaluate(() => {
  const b = document.querySelector('.mc-seerr[data-tmdb="27205"]');
  const i = document.querySelector('.mc-info[data-tmdb="27205"]');
  return {
    texte: b.textContent, nom: b.getAttribute('aria-label'),
    absent: document.querySelector('.mc-unavailable .cardText-secondary').textContent,
    fiche: i && i.getAttribute('title'), ficheNom: i && i.getAttribute('aria-label')
  };
});
await enSeerr.waitForFunction(etatSeerr('66732', 'request'));
await enSeerr.click('.mc-seerr[data-tmdb="66732"]');
await enSeerr.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
await enSeerr.click('.mc-seerr-send');
const enFenetre = await enSeerr.evaluate(() => {
  const d = document.querySelector('.mc-seerr-dialog');
  return {
    titre: d.querySelector('h2').textContent, envoyer: d.querySelector('.mc-seerr-send').textContent,
    annuler: d.querySelector('.mc-seerr-cancel').textContent,
    message: d.querySelector('.mc-seerr-message').textContent,
    etats: Array.from(d.querySelectorAll('.mc-seerr-season-state')).map(e => e.textContent),
    noms: Array.from(d.querySelectorAll('.mc-seerr-season-name')).map(e => e.textContent),
    episodes: Array.from(d.querySelectorAll('.mc-seerr-season-episodes')).map(e => e.textContent)
  };
});
await enSeerr.close();

const enRefus = await pageSeerr({ __lang: 'en-GB', __refus: 404 });
await enRefus.waitForFunction(etatSeerr('27205', 'request'));
await enRefus.click('.mc-seerr[data-tmdb="27205"]');
await enRefus.waitForFunction(etatSeerr('27205', 'user-not-found'));
const enErreur = await enRefus.evaluate(() => {
  const b = document.querySelector('.mc-seerr[data-tmdb="27205"]');
  return { texte: b.textContent, titre: b.getAttribute('title') };
});
await enRefus.close();

const autreLangue = await pageSeerr({ __lang: 'de-DE' });
await autreLangue.waitForFunction(etatSeerr('27205', 'request'));
const deTexte = await autreLangue.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="27205"]').textContent);
await autreLangue.close();
const frRegion = await pageSeerr({ __lang: 'fr-CA' });
await frRegion.waitForFunction(etatSeerr('27205', 'request'));
const frTexte = await frRegion.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="27205"]').textContent);
await frRegion.close();

const enPrefs = await browser.newPage({ viewport: { width: 1280, height: 900 } });
enPrefs.on('pageerror', e => errors.push('pageerror(prefs en): ' + e.message));
await enPrefs.addInitScript(() => { window.__allowPrefs = true; });
await enPrefs.goto('file://' + path.join(here, 'home.html'));
await enPrefs.evaluate(() => { document.documentElement.lang = 'en'; });
await enPrefs.evaluate(stub);
await enPrefs.evaluate(script);
await enPrefs.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
const enOuverture = await enPrefs.evaluate(() => {
  const o = document.querySelector('.mc-prefs-open');
  return { titre: o.title, nom: o.getAttribute('aria-label') };
});
await enPrefs.click('.mc-prefs-open');
const enPanneau = await enPrefs.evaluate(() => {
  const p = document.querySelector('.mc-prefs');
  const premiere = p.querySelector('li');
  return {
    titre: p.querySelector('h2').textContent,
    boutons: ['.mc-prefs-save', '.mc-prefs-reset', '.mc-prefs-close'].map(s => p.querySelector(s).textContent),
    etiquettes: Array.from(p.querySelectorAll('.mc-prefs-field label')).map(l => l.textContent),
    indice: p.querySelector('.mc-prefs-hint').textContent,
    rangee: premiere.querySelector('span').textContent,
    afficher: premiere.querySelector('input').getAttribute('aria-label'),
    monter: premiere.querySelector('.mc-prefs-up').getAttribute('aria-label')
  };
});
await enPrefs.close();

// TV : la liste systeme d'Android (blanche, impossible a colorer) est remplacee par une liste aux
// couleurs de la fenetre pour le serveur, le profil et le dossier.
const tvListe = await browser.newPage({ viewport: { width: 1280, height: 900 } });
tvListe.on('pageerror', e => errors.push('pageerror(tv liste): ' + e.message));
await enTv(tvListe);
await tvListe.addInitScript(() => { window.__avance = true; window.__deuxServeurs = true; });
await tvListe.goto('file://' + path.join(here, 'home.html'));
await tvListe.evaluate(() => document.documentElement.classList.add('layout-tv'));
await tvListe.evaluate(serveurSeerr);
await tvListe.evaluate(script);
await tvListe.waitForFunction(etatSeerr('27205', 'request'));
await tvListe.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="27205"]').closest('.card').focus());
await touche(tvListe, 13, 'Enter');
await tvListe.waitForSelector('.mc-seerr-next');
await tvListe.focus('.mc-seerr-next');
await tvListe.waitForTimeout(650);
await tvListe.keyboard.press('Enter');
await tvListe.waitForSelector('.mc-seerr-choice');
await tvListe.waitForTimeout(400);
const listeAvant = await tvListe.evaluate(() => ({
  boutons: document.querySelectorAll('.mc-seerr-choice').length,
  natifCache: getComputedStyle(document.querySelector('.mc-seerr-server')).display === 'none',
  texte: document.querySelector('.mc-seerr-field .mc-seerr-choice').textContent,
  listeOuverte: !!document.querySelector('.mc-seerr-choices:not([hidden])'),
  focus: document.activeElement.className
}));
await tvListe.click('.mc-seerr-field .mc-seerr-choice');
await tvListe.waitForSelector('.mc-seerr-choices:not([hidden]) .mc-seerr-opt');
const listeOuverte = await tvListe.evaluate(() => {
  const o = Array.from(document.querySelectorAll('.mc-seerr-choices:not([hidden]) .mc-seerr-opt'));
  const fond = getComputedStyle(document.querySelector('.mc-seerr-choices:not([hidden])')).backgroundColor;
  return { options: o.map(x => x.textContent), choisie: o.map(x => x.getAttribute('aria-selected')), fond, focus: document.activeElement.className };
});
const listeFocus = await tvListe.evaluate(() => {
  const o = Array.from(document.querySelectorAll('.mc-seerr-choices:not([hidden]) .mc-seerr-opt'));
  const choisie = o.find(x => x.getAttribute('aria-selected') === 'true');
  const autre = o.find(x => x !== choisie);
  const avant = getComputedStyle(autre).backgroundColor;
  autre.focus();
  const style = getComputedStyle(autre);
  return { avant, apres: style.backgroundColor, accent: getComputedStyle(choisie).backgroundColor,
    coche: getComputedStyle(choisie, '::before').content, contour: style.outlineWidth };
});
await tvListe.click('.mc-seerr-choices:not([hidden]) .mc-seerr-opt:nth-child(2)');
await tvListe.waitForTimeout(300);
const listeChoix = await tvListe.evaluate(() => ({
  valeur: document.querySelector('.mc-seerr-server').value,
  texte: document.querySelector('.mc-seerr-field .mc-seerr-choice').textContent,
  fermee: !document.querySelector('.mc-seerr-choices:not([hidden])'),
  profil: document.querySelectorAll('.mc-seerr-field')[1].querySelector('.mc-seerr-choice').textContent,
  profils: document.querySelector('.mc-seerr-profile').options.length,
  focus: document.activeElement.className
}));
// Retour (historique d'Android TV) : ferme la liste, pas la fenetre.
await tvListe.click('.mc-seerr-field .mc-seerr-choice');
await tvListe.waitForSelector('.mc-seerr-choices:not([hidden])');
await tvListe.evaluate(() => window.history.back());
await tvListe.waitForTimeout(400);
const retourListe = await tvListe.evaluate(() => ({
  fenetre: !!document.querySelector('.mc-seerr-backdrop'), liste: !!document.querySelector('.mc-seerr-choices:not([hidden])')
}));
// Retour d'une TV Samsung (touche 10009) : meme chose, puis la fenetre se ferme au Retour suivant.
await tvListe.click('.mc-seerr-field .mc-seerr-choice');
await tvListe.waitForSelector('.mc-seerr-choices:not([hidden])');
await touche(tvListe, 10009, '');
await tvListe.waitForTimeout(300);
const touchesListe = await tvListe.evaluate(() => ({
  fenetre: !!document.querySelector('.mc-seerr-backdrop'), liste: !!document.querySelector('.mc-seerr-choices:not([hidden])')
}));
await touche(tvListe, 10009, '');
await tvListe.waitForTimeout(300);
const fermeApres = await tvListe.evaluate(() => !document.querySelector('.mc-seerr-backdrop'));
await tvListe.close();

// Synopsis plus haut que la fenetre : il prend le focus, Bas/Haut font defiler le corps par pages,
// en bout de course la touche passe a la navigation (essai demande par Elie, 2026-11-21).
const tvLong = await browser.newPage({ viewport: { width: 960, height: 540 } });
await enTv(tvLong);
await tvLong.addInitScript(() => { window.__synopsisLong = true; window.__etats = { 'movie:27205': 'request' }; });
await tvLong.goto('file://' + path.join(here, 'home.html'));
await tvLong.evaluate(() => document.documentElement.classList.add('layout-tv'));
await tvLong.evaluate(serveurSeerr);
await tvLong.evaluate(script);
await tvLong.waitForFunction(etatSeerr('27205', 'request'));
await tvLong.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="27205"]').closest('.card').focus());
await touche(tvLong, 13, 'Enter');
await tvLong.waitForSelector('.mc-seerr-overview[tabindex]', { timeout: 4000 });
await tvLong.waitForTimeout(400);
const longAvant = await tvLong.evaluate(() => {
  const b = document.querySelector('.mc-seerr-body');
  return { focus: document.activeElement.className, haut: b.scrollTop, deborde: b.scrollHeight > b.clientHeight };
});
const longHors = await tvLong.evaluate(() => {
  const b = document.createElement('button'); b.className = 'emby-tab-button'; document.body.appendChild(b);
  b.focus();
  return !!document.activeElement.closest('.mc-seerr-backdrop');
});
const longBas = await touche(tvLong, 40, 'ArrowDown');
const longApres = await tvLong.evaluate(() => document.querySelector('.mc-seerr-body').scrollTop);
for (let i = 0; i < 40; i++) { await touche(tvLong, 40, 'ArrowDown'); }
const longFin = await tvLong.evaluate(() => {
  const b = document.querySelector('.mc-seerr-body');
  return { bout: b.scrollTop >= b.scrollHeight - b.clientHeight - 1, focus: document.activeElement.className };
});
const longBoutRepris = await touche(tvLong, 40, 'ArrowDown');
await tvLong.close();

// ---------------------------------------------------------------------------------------
// LOT A (2026-12-06) — rangees et fenetre de demande a la telecommande, refus expliques.
const toucheRep = (vue, code, cle, repetee) => vue.evaluate(([c, k, r]) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, repeat: r });
  Object.defineProperty(e, 'keyCode', { get: () => c });
  (document.activeElement || document.body).dispatchEvent(e);
  return e.defaultPrevented;
}, [code, cle, repetee]);
const ouvrirFicheTv = (vue) => vue.evaluate(() => {
  const carte = document.querySelector('.mc-seerr[data-tmdb="66732"]').closest('.card');
  carte.focus();
  const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  Object.defineProperty(e, 'keyCode', { get: () => 13 });
  carte.dispatchEvent(e);
  return document.activeElement.className;
});
async function pageTvSeerr(avant, etat) {
  const vue = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  vue.on('pageerror', e => errors.push('pageerror(lot A tv): ' + e.message));
  await enTv(vue);
  if (avant) { await vue.addInitScript(avant); }
  await vue.goto('file://' + path.join(here, 'home.html'));
  await vue.evaluate(() => document.documentElement.classList.add('layout-tv'));
  await vue.evaluate(serveurSeerr);
  await vue.evaluate(script);
  await vue.waitForFunction(etatSeerr('66732', etat || 'request'));
  return vue;
}

// Point 1 : la tuile « Personnaliser » survit au remplissage de la premiere rangee, genre plein ou vide.
const ordreGenres = () => { window.__allowPrefs = true; window.__rowOrder = 'genres,local,alltime,global,returning,neverplayed,because,studios'; };
async function pageTvGenres(seulementVide) {
  const vue = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  vue.on('pageerror', e => errors.push('pageerror(lot A genres): ' + e.message));
  await enTv(vue);
  await vue.addInitScript(ordreGenres);
  await vue.goto('file://' + path.join(here, 'home.html'));
  await vue.evaluate(() => document.documentElement.classList.add('layout-tv'));
  await vue.evaluate(stub);
  if (seulementVide) {
    await vue.evaluate(() => {
      const lire = window.ApiClient.getJSON;
      window.ApiClient.getJSON = (u) => u.includes('MediaCarousel/Genres')
        ? Promise.resolve({ Items: [{ Id: 'g3', Name: 'Vide', ItemCount: 6 }] }) : lire(u);
    });
  }
  await vue.evaluate(script);
  // Sans le correctif, la tuile disparait au remplissage : on ne l'attend pas, le controle la reclame.
  await vue.waitForSelector('.mc-row .mc-strip', { state: 'attached' });
  await vue.evaluate(() => { const t = document.querySelector('.mc-prefs-tile'); if (t) { t.focus(); } });
  return vue;
}
const etatTuile = (vue) => vue.evaluate(() => {
  const rangee = document.querySelector('.mc-row');
  const bande = rangee.querySelector('.mc-strip');
  const tuile = bande.querySelector('.mc-prefs-tile');
  return {
    titre: rangee.querySelector('h2').textContent,
    cartes: bande.querySelectorAll('.card').length,
    tuiles: bande.querySelectorAll('.mc-prefs-tile').length,
    auBout: !!tuile && bande.lastElementChild === tuile,
    focus: !!tuile && document.activeElement === tuile,
    vide: !!rangee.querySelector('.mc-empty')
  };
});
const tuileGenrePlein = await pageTvGenres(false);
await tuileGenrePlein.waitForFunction(() => document.querySelector('.mc-row .mc-strip .card:not(.mc-skeleton)'), { timeout: 5000 });
const tuileApresPlein = await etatTuile(tuileGenrePlein);
await tuileGenrePlein.close();
const tuileGenreVide = await pageTvGenres(true);
await tuileGenreVide.waitForSelector('.mc-row .mc-empty', { timeout: 5000 });
const tuileApresVide = await etatTuile(tuileGenreVide);
await tuileGenreVide.keyboard.press('Enter');
const tuileVideOuvre = await tuileGenreVide.waitForSelector('.mc-prefs', { timeout: 1500 }).then(() => true, () => false);
await tuileGenreVide.close();

// Points 3, 4, 5 et 7 : la fenetre de demande d'une serie, a la telecommande.
const lotA = await pageTvSeerr();
const lotAFiche = await ouvrirFicheTv(lotA);
await lotA.waitForSelector('.mc-seerr-next');
const lotAOuverture = await lotA.evaluate(() => {
  document.querySelector('.mc-seerr-next').click();
  return document.activeElement.className;
});
await lotA.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
await lotA.waitForTimeout(650);
const lotAApres = await lotA.evaluate(() => document.activeElement.className);
const lotAVerrouillees = await lotA.evaluate(() => {
  const lignes = Array.from(document.querySelectorAll('.mc-seerr-season-locked'));
  const avant = document.querySelectorAll('.mc-seerr-pick:checked').length;
  const atteintes = lignes.filter((l) => { l.focus(); return document.activeElement === l; }).length;
  return { lignes: lignes.length, atteintes, focusables: lignes.every(l => l.classList.contains('focusable')), avant };
});
await lotA.evaluate(() => document.querySelector('.mc-seerr-season-locked').focus());
await toucheRep(lotA, 13, 'Enter', false);
const lotAVerrouOk = await lotA.evaluate(() => document.querySelectorAll('.mc-seerr-pick:checked').length);
await lotA.focus('.mc-seerr-pick[value="3"]');
await toucheRep(lotA, 13, 'Enter', true);
const lotARepete1 = await lotA.evaluate(() => document.querySelector('.mc-seerr-pick[value="3"]').checked);
await lotA.waitForTimeout(450); // au-dela de ENTER_REPEAT_MS : un appui franc, pas la suite du maintien
await toucheRep(lotA, 13, 'Enter', false);
const lotACoche = await lotA.evaluate(() => document.querySelector('.mc-seerr-pick[value="3"]').checked);
await lotA.waitForTimeout(450);
await toucheRep(lotA, 13, 'Enter', true);
const lotARepete2 = await lotA.evaluate(() => document.querySelector('.mc-seerr-pick[value="3"]').checked);
const lotAEnvoi = await lotA.evaluate(() => {
  const envoyer = document.querySelector('.mc-seerr-send');
  envoyer.focus();
  envoyer.click();
  envoyer.click();
  return { desactive: envoyer.disabled, aria: envoyer.getAttribute('aria-disabled'), focus: document.activeElement === envoyer,
    texte: envoyer.textContent };
});
await lotA.waitForFunction(() => !document.querySelector('.mc-seerr-backdrop'), { timeout: 3000 });
const lotADemandes = await lotA.evaluate(() => window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').length);
await lotA.close();

// Point 7, l'utilisateur a bouge pendant le chargement : le focus ne lui est pas repris.
const lotB = await pageTvSeerr();
await ouvrirFicheTv(lotB);
await lotB.waitForSelector('.mc-seerr-next');
await lotB.evaluate(() => {
  document.querySelector('.mc-seerr-next').click();
  const b = document.createElement('button');
  b.className = 'mc-essai-focus';
  b.textContent = 'essai';
  document.querySelector('.mc-seerr-body').appendChild(b);
  b.focus();
});
await lotB.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
await lotB.waitForTimeout(400);
const lotBFocus = await lotB.evaluate(() => document.activeElement.className);
await lotB.close();

// Point 6 : sans Seerr, un titre absent reste atteignable a la telecommande, et OK ne casse rien.
const lotASansSeerr = await browser.newPage({ viewport: { width: 1280, height: 900 } });
lotASansSeerr.on('pageerror', e => errors.push('pageerror(lot A sans seerr): ' + e.message));
await enTv(lotASansSeerr);
await lotASansSeerr.addInitScript(() => { window.__seerr = false; });
await lotASansSeerr.goto('file://' + path.join(here, 'home.html'));
await lotASansSeerr.evaluate(() => document.documentElement.classList.add('layout-tv'));
await lotASansSeerr.evaluate(serveurSeerr);
await lotASansSeerr.evaluate(script);
await lotASansSeerr.waitForSelector('.mc-ranked.mc-unavailable');
const lotASansSeerrCarte = await lotASansSeerr.evaluate(() => {
  const carte = document.querySelector('.mc-ranked.mc-unavailable');
  carte.focus();
  return { focus: document.activeElement === carte, tabindex: carte.getAttribute('tabindex'),
    focusable: carte.classList.contains('focusable'), bouton: document.querySelectorAll('.mc-seerr').length };
});
await toucheRep(lotASansSeerr, 13, 'Enter', false);
const lotASansSeerrOk = await lotASansSeerr.evaluate(() => document.querySelectorAll('.mc-seerr-backdrop').length);
await lotASansSeerr.close();

// Point 8 : la reponse d'une demande ne ferme pas la fenetre d'un autre titre.
const autreFenetre = await pageSeerr();
await autreFenetre.waitForFunction(etatSeerr('66732', 'request'));
await autreFenetre.click('.mc-seerr[data-tmdb="66732"]');
await autreFenetre.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
await autreFenetre.evaluate(() => {
  document.querySelector('.mc-seerr-pick[value="3"]').click();
  document.querySelector('.mc-seerr-send').click();
  document.querySelector('.mc-info[data-tmdb="157336"]').click();
});
await autreFenetre.waitForTimeout(600);
const autreFenetreEtat = await autreFenetre.evaluate(() => ({
  fenetres: document.querySelectorAll('.mc-seerr-backdrop').length,
  titre: (document.querySelector('.mc-seerr-title') || {}).textContent
}));
await autreFenetre.close();

// Point 19 : un refus 403 est explique sur la carte (film) et dans la fenetre (serie), en message temporaire aussi.
const refusFilm = await pageSeerr({ __refus: 403 });
await refusFilm.waitForFunction(etatSeerr('27205', 'request'));
await refusFilm.click('.mc-seerr[data-tmdb="27205"]');
await refusFilm.waitForFunction(etatSeerr('27205', 'forbidden'));
await refusFilm.waitForTimeout(150);
const refusFilmEtat = await refusFilm.evaluate(() => ({
  libelle: document.querySelector('.mc-seerr[data-tmdb="27205"]').textContent,
  toast: (document.querySelector('.mc-toast') || {}).textContent,
  visible: !!document.querySelector('.mc-toast.mc-toast-visible')
}));
await refusFilm.close();
const refusSerie = await pageSeerr({ __refus: 403 });
await refusSerie.waitForFunction(etatSeerr('66732', 'request'));
await refusSerie.click('.mc-seerr[data-tmdb="66732"]');
await refusSerie.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
await refusSerie.click('.mc-seerr-all');
await refusSerie.click('.mc-seerr-send');
await refusSerie.waitForFunction(() => document.querySelector('.mc-seerr-message').textContent !== '');
await refusSerie.waitForTimeout(150);
const refusSerieEtat = await refusSerie.evaluate(() => ({
  message: document.querySelector('.mc-seerr-message').textContent,
  toast: (document.querySelector('.mc-toast') || {}).textContent,
  visible: !!document.querySelector('.mc-toast.mc-toast-visible'),
  ouverte: document.querySelectorAll('.mc-seerr-backdrop').length === 1
}));
await refusSerie.close();

// Point 9 : l'enregistrement et la reinitialisation du panneau qui echouent le disent, au-dessus du panneau.
const prefsEchec = await pageAudit();
await prefsEchec.waitForSelector('.mc-prefs-open');
await prefsEchec.evaluate(() => {
  const ajax = window.ApiClient.ajax;
  window.ApiClient.ajax = (r) => (r.type === 'POST' || r.type === 'DELETE') ? Promise.reject({ status: 500 }) : ajax(r);
});
await prefsEchec.click('.mc-prefs-open');
await prefsEchec.click('.mc-prefs-save');
await prefsEchec.waitForSelector('.mc-toast.mc-toast-visible', { timeout: 3000 }).catch(() => {});
await prefsEchec.waitForTimeout(300);
const toastMesure = () => prefsEchec.evaluate(() => {
  const t = document.querySelector('.mc-toast');
  const fond = document.querySelector('.mc-prefs-backdrop');
  return {
    texte: t && t.textContent, visible: !!t && t.classList.contains('mc-toast-visible'),
    opacite: t && getComputedStyle(t).opacity,
    audessus: !!t && !!fond && parseInt(getComputedStyle(t).zIndex, 10) > parseInt(getComputedStyle(fond).zIndex, 10),
    panneau: !!fond
  };
});
const prefsEchecSave = await toastMesure();
await prefsEchec.waitForFunction(() => !document.querySelector('.mc-toast.mc-toast-visible'), { timeout: 6000 });
await prefsEchec.click('.mc-prefs-reset');
await prefsEchec.waitForTimeout(600);
await prefsEchec.click('.mc-prefs-reset');
await prefsEchec.waitForSelector('.mc-toast.mc-toast-visible', { timeout: 3000 }).catch(() => {});
await prefsEchec.waitForTimeout(300);
const prefsEchecReset = await toastMesure();
await prefsEchec.close();


// LOT B (2026-12-06) — performances et finitions.
// Point 35 : une page qui mute en continu ne repousse pas le rendu indefiniment.
const rafale = await browser.newPage({ viewport: { width: 1280, height: 900 } });
rafale.on('pageerror', e => errors.push('pageerror(lot B rafale): ' + e.message));
await rafale.goto('file://' + path.join(here, 'home.html'));
await rafale.evaluate(stub);
await rafale.evaluate(script);
await rafale.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
// Les essais de demarrage du script (0, 400, 1200, 3000 ms) rendraient avant l'echeance : on les laisse passer.
await rafale.waitForTimeout(3300);
const rafaleMesure = await rafale.evaluate(() => new Promise((resolve) => {
  const racine = document.querySelector('#homeTab .homeSectionsContainer');
  racine.innerHTML = '<div class="verticalSection section0"><div class="card" data-type="CollectionFolder">Films</div></div>'
    + '<div class="verticalSection section1"></div>';
  const debut = performance.now();
  let posee = null;
  const minuterie = window.setInterval(() => {
    const cible = document.querySelector('#homeTab .homeSectionsContainer .section1');
    if (cible) { cible.appendChild(document.createElement('i')); }
    if (posee === null && document.querySelector('.mc-row')) { posee = Math.round(performance.now() - debut); }
    if (performance.now() - debut > 2000) { window.clearInterval(minuterie); resolve({ posee }); }
  }, 100);
}));
await rafale.close();


// Point 37 : une liste vide du plugin est gardee 45 s (pas redemandee a chaque reconstruction),
// une panne n'est jamais gardee, et un rendu qui ne pose rien oublie les listes vides.
async function pageListeVide(drapeau) {
  const vue = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  vue.on('pageerror', e => errors.push('pageerror(lot B listes): ' + e.message));
  await vue.clock.install();
  await vue.goto('file://' + path.join(here, 'home.html'));
  await vue.evaluate(stub);
  await vue.evaluate((d) => { window[d] = true; }, drapeau);
  await vue.evaluate(script);
  await vue.waitForFunction(() => document.querySelectorAll('.mc-row').length >= 9, { timeout: 8000 });
  return vue;
}
const reconstruire = (vue) => vue.evaluate(() => {
  document.querySelectorAll('.mc-row').forEach(r => r.remove());
  document.querySelector('#homeTab .homeSectionsContainer').appendChild(document.createElement('div'));
});
const appelsRetour = (vue) => vue.evaluate(() => window.__calls.filter(c => c.includes('Rows/Returning')).length);

const listeVide = await pageListeVide('__returningEmpty');
const videAvant = await appelsRetour(listeVide);
await reconstruire(listeVide);
await listeVide.clock.runFor(1000);
await listeVide.waitForFunction(() => document.querySelectorAll('.mc-row').length >= 9, { timeout: 8000 });
const videApresReconstruction = await appelsRetour(listeVide);
await listeVide.clock.fastForward(46000);
await reconstruire(listeVide);
await listeVide.clock.runFor(1000);
await listeVide.waitForFunction(() => document.querySelectorAll('.mc-row').length >= 9, { timeout: 8000 });
const videApresExpiration = await appelsRetour(listeVide);
await listeVide.close();

const listePanne = await pageListeVide('__returningFail');
const panneAvant = await appelsRetour(listePanne);
await reconstruire(listePanne);
await listePanne.clock.runFor(1000);
await listePanne.waitForFunction(() => document.querySelectorAll('.mc-row').length >= 9, { timeout: 8000 });
const panneApres = await appelsRetour(listePanne);
await listePanne.close();

// Point D2 : tout est vide au premier essai (bibliotheque en analyse, compte neuf). Le rendu ne pose
// aucune rangee : la reponse vide de /Items ne doit pas rester sourde cinq minutes, le reessai la redemande.
const appelsItems = (vue) => vue.evaluate(() => window.__calls.filter(c => c.startsWith('Items?')).length);
const itemsVide = await browser.newPage({ viewport: { width: 1280, height: 900 } });
itemsVide.on('pageerror', e => errors.push('pageerror(D2): ' + e.message));
await itemsVide.clock.install();
await itemsVide.goto('file://' + path.join(here, 'home.html'));
await itemsVide.evaluate(stub);
await itemsVide.evaluate(() => {
  const repondre = window.ApiClient.getJSON;
  window.__toutVide = true;
  window.ApiClient.getJSON = (url) => {
    if (window.__toutVide && !url.includes('ClientOptions')) {
      window.__calls.push(url);
      return Promise.resolve({ Items: [] });
    }
    return repondre(url);
  };
});
await itemsVide.evaluate(script);
await itemsVide.clock.runFor(1500);
const itemsPremier = await itemsVide.evaluate(() => ({
  items: window.__calls.filter(c => c.startsWith('Items?')).length,
  rangees: document.querySelectorAll('.mc-row').length
}));
// Au-dela du delai de reessai (2 s), bien en deca des cinq minutes du cache.
await itemsVide.clock.fastForward(3000);
await itemsVide.evaluate(() => { document.body.appendChild(document.createElement('div')); });
await itemsVide.clock.runFor(1000);
const itemsReessai = await appelsItems(itemsVide);
await itemsVide.close();


// Point 36 : le dernier titre vu est un episode, trois bibliotheques : sa serie se lit en UNE requete.
const troisBibs = await browser.newPage({ viewport: { width: 1280, height: 900 } });
troisBibs.on('pageerror', e => errors.push('pageerror(lot B 3 bibliotheques): ' + e.message));
await troisBibs.addInitScript(() => { window.__seedEpisode = true; window.__libraryIds = ['libA', 'libB', 'libC']; });
await troisBibs.goto('file://' + path.join(here, 'home.html'));
await troisBibs.evaluate(stub);
await troisBibs.evaluate(script);
await troisBibs.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
const serieTroisBibs = await troisBibs.evaluate(() => {
  const appels = window.__calls.filter(c => c.startsWith('Items?') && /[?&]Ids=ser1(&|$)/.test(c));
  return {
    appels: appels.length,
    parent: appels.filter(c => c.includes('ParentId=')).length,
    titre: Array.from(document.querySelectorAll('.mc-row .sectionTitle-cards')).map(t => t.textContent)
      .find(t => t.indexOf('Parce que') === 0)
  };
});
await troisBibs.close();

// Point D1 : OK maintenu sur la Freebox Pop (WebView Android 156) = DEUX keydown Entree dont aucun n'a
// `repeat` (mesure : `Enter,Enter`). Une meme cible touchee deux fois en moins de 400 ms ne agit qu'une
// fois ; et a la telecommande, un Entree dans les 600 ms qui suivent l'ouverture d'une fenetre est ignore
// (c'est l'appui qui l'a ouverte, maintenu, et il arrive sur Annuler/Fermer).
const tvMaintenu = await browser.newPage({ viewport: { width: 1280, height: 900 } });
tvMaintenu.on('pageerror', e => errors.push('pageerror(D1 tv): ' + e.message));
await enTv(tvMaintenu);
await tvMaintenu.addInitScript(() => { window.__allowPrefs = true; });
await tvMaintenu.goto('file://' + path.join(here, 'home.html'));
await tvMaintenu.evaluate(() => document.documentElement.classList.add('layout-tv'));
await tvMaintenu.evaluate(stub);
await tvMaintenu.evaluate(script);
await tvMaintenu.waitForSelector('.mc-ranked');
await tvMaintenu.waitForSelector('.mc-prefs-tile');
// Cartes : deux Entree non marques a 50 ms n'ouvrent qu'une fois.
await tvMaintenu.evaluate(() => document.querySelector('.mc-ranked').focus());
await toucheRep(tvMaintenu, 13, 'Enter', false);
await tvMaintenu.waitForTimeout(50);
await toucheRep(tvMaintenu, 13, 'Enter', false);
await tvMaintenu.waitForTimeout(100);
const maintenuCarte = await tvMaintenu.evaluate(() => window.__routes.length);
// Le maintien se termine par un seul relachement.
await tvMaintenu.keyboard.up('Enter');
// Panneau « Mes rangees » : ouvert a la telecommande, on attend la fin de la periode d'ouverture.
await tvMaintenu.focus('.mc-prefs-tile');
await tvMaintenu.keyboard.press('Enter');
await tvMaintenu.waitForSelector('.mc-prefs');
await tvMaintenu.waitForTimeout(700);
// Case : deux Entree a 50 ms = une bascule ; deux a 700 ms = deux bascules.
await tvMaintenu.evaluate(() => {
  const c = document.querySelector('.mc-prefs input[type=checkbox]:not([disabled])');
  window.__bascules = 0;
  c.addEventListener('click', () => { window.__bascules++; });
  c.focus();
});
await toucheRep(tvMaintenu, 13, 'Enter', false);
await tvMaintenu.waitForTimeout(50);
await toucheRep(tvMaintenu, 13, 'Enter', false);
const maintenuProche = await tvMaintenu.evaluate(() => window.__bascules);
await tvMaintenu.waitForTimeout(700);
await toucheRep(tvMaintenu, 13, 'Enter', false);
await tvMaintenu.waitForTimeout(700);
await toucheRep(tvMaintenu, 13, 'Enter', false);
const maintenuEspace = (await tvMaintenu.evaluate(() => window.__bascules)) - maintenuProche;
await tvMaintenu.keyboard.up('Enter');
// Trois bascules : une quatrieme rend l'etat d'origine, sinon « Fermer » avertirait (voir holdUnsaved).
await tvMaintenu.evaluate(() => document.activeElement.click());
// Fermer, passee l'ouverture, ferme le panneau.
await tvMaintenu.focus('.mc-prefs-close');
await tvMaintenu.keyboard.press('Enter');
await tvMaintenu.waitForTimeout(150);
const maintenuPanneauFerme = await tvMaintenu.evaluate(() => document.querySelectorAll('.mc-prefs-backdrop').length);
// Rouvert : un Entree 100 ms apres l'ouverture ne le ferme pas (appui maintenu, trusted : clic natif).
await tvMaintenu.focus('.mc-prefs-tile');
await tvMaintenu.keyboard.press('Enter');
await tvMaintenu.waitForSelector('.mc-prefs');
await tvMaintenu.waitForTimeout(100);
await tvMaintenu.focus('.mc-prefs-close');
await tvMaintenu.keyboard.press('Enter');
await tvMaintenu.waitForTimeout(150);
const maintenuPanneauOuvert = await tvMaintenu.evaluate(() => document.querySelectorAll('.mc-prefs-backdrop').length);
await tvMaintenu.close();

// Fenetre de demande : le focus va sur Fermer des l'ouverture, un Entree non marque a 100 ms ne la ferme pas.
const maintenuSeerr = await pageTvSeerr();
await ouvrirFicheTv(maintenuSeerr);
await maintenuSeerr.waitForSelector('.mc-seerr-backdrop');
await maintenuSeerr.waitForTimeout(100);
await maintenuSeerr.keyboard.press('Enter');
await maintenuSeerr.waitForTimeout(300);
const maintenuFenetreOuverte = await maintenuSeerr.evaluate(() => document.querySelectorAll('.mc-seerr-backdrop').length);
await maintenuSeerr.waitForTimeout(500);
await maintenuSeerr.keyboard.press('Enter');
await maintenuSeerr.waitForTimeout(300);
const maintenuFenetreFermee = await maintenuSeerr.evaluate(() => document.querySelectorAll('.mc-seerr-backdrop').length);
await maintenuSeerr.close();

// Point 32 : sous un accent rouge, plus de bleu ni d'indigo dans la fenetre des saisons.
const accentSaisons = await pageSeerr({ __accentSeerr: '#EF4444' });
await accentSaisons.waitForFunction(etatSeerr('66732', 'request'));
await accentSaisons.click('.mc-seerr[data-tmdb="66732"]');
await accentSaisons.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
await accentSaisons.keyboard.press('Tab');
await accentSaisons.keyboard.press('Shift+Tab');
const accentMesure = await accentSaisons.evaluate(() => {
  const a = document.activeElement;
  const g = getComputedStyle(a);
  const pastille = document.querySelector('.mc-seerr-season-state[data-state="not-requested"]');
  const gp = getComputedStyle(pastille);
  return { actif: a.className, contour: g.outlineColor, largeur: g.outlineWidth, pastille: gp.color, fondPastille: gp.backgroundColor };
});
await accentSaisons.close();

// Points 30 et 31 : telephone (360 px), fenetre des saisons en trois colonnes et panneau « Mes rangees » sans troncature.
const saisonsTel = await pageSeerr();
await saisonsTel.setViewportSize({ width: 360, height: 800 });
await saisonsTel.waitForFunction(etatSeerr('66732', 'request'));
await saisonsTel.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="66732"]').click());
await saisonsTel.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
const saisonsTelMesure = await saisonsTel.evaluate(() => {
  const r = (e) => e.getBoundingClientRect();
  const ligne = document.querySelector('.mc-seerr-season:not(.mc-seerr-all-row)');
  const info = r(ligne.querySelector('.mc-seerr-season-info'));
  const ep = r(ligne.querySelector('.mc-seerr-season-episodes'));
  const etat = r(ligne.querySelector('.mc-seerr-season-state'));
  return {
    fenetre: Math.round(r(document.querySelector('.mc-seerr-dialog')).width / window.innerWidth * 100),
    episodesSous: ep.top >= info.bottom - 1 && Math.abs(ep.left - info.left) < 2,
    pastilleADroite: etat.left >= info.right - 1,
    debordement: r(document.querySelector('.mc-seerr-dialog')).right > window.innerWidth || document.querySelector('.mc-seerr-seasons').scrollWidth > document.querySelector('.mc-seerr-seasons').clientWidth
  };
});
await saisonsTel.close();

const prefsTel = await pageAudit();
await prefsTel.setViewportSize({ width: 360, height: 800 });
await prefsTel.waitForSelector('.mc-prefs-open');
await prefsTel.evaluate(() => document.querySelector('.mc-prefs-open').click());
await prefsTel.waitForSelector('.mc-prefs-foot');
const prefsTelMesure = await prefsTel.evaluate(() => {
  const r = (e) => e.getBoundingClientRect();
  const panneau = r(document.querySelector('.mc-prefs'));
  const boutons = Array.from(document.querySelectorAll('.mc-prefs-foot button')).map(r);
  return {
    tronques: Array.from(document.querySelectorAll('.mc-prefs li label span'))
      .filter(e => e.scrollWidth > e.clientWidth).map(e => e.textContent),
    boutonsDansLePanneau: boutons.every(b => b.left >= panneau.left - 1 && b.right <= panneau.right + 1),
    lignesPied: new Set(boutons.map(b => Math.round(b.top))).size,
    titre: parseFloat(getComputedStyle(document.querySelector('.mc-prefs h2')).fontSize)
  };
});
await prefsTel.close();

const lotEResultats = [];
const noteLotE = (...mesure) => lotEResultats.push(mesure);
// LOT E (2026-12-13) — audit /jf-ameliorer. Chaque scenario a ete vu echouer avant son correctif.
const choisirSaisons = async (vue) => {
  await vue.click('.mc-seerr[data-tmdb="66732"]');
  await vue.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
  await vue.waitForTimeout(150);
};

// 1 : le refus s'affiche sous la liste des saisons ; fenetre basse, il doit etre amene a l'ecran.
const refusBas = await pageSeerr({ __refus: 403 });
await refusBas.setViewportSize({ width: 800, height: 420 });
await refusBas.waitForFunction(etatSeerr('66732', 'request'));
await choisirSaisons(refusBas);
await refusBas.evaluate(() => {
  document.querySelector('.mc-seerr-pick:not([disabled])').click();
  document.querySelector('.mc-seerr-send').click();
});
await refusBas.waitForFunction(() => !!document.querySelector('.mc-seerr-message').textContent);
await refusBas.waitForTimeout(100);
const refusVisible = await refusBas.evaluate(() => {
  const corps = document.querySelector('.mc-seerr-body').getBoundingClientRect();
  const message = document.querySelector('.mc-seerr-message').getBoundingClientRect();
  return { haut: message.top, bas: message.bottom, corpsHaut: corps.top, corpsBas: corps.bottom };
});
noteLotE('LOT E 1: fenetre basse, le refus de la demande est a l ecran',
  refusVisible.haut >= refusVisible.corpsHaut - 1 && refusVisible.bas <= refusVisible.corpsBas + 1, refusVisible);
// 14 : une saison verrouillee reste lisible.
const verrou = await refusBas.evaluate(() => {
  const ligne = document.querySelector('.mc-seerr-season-locked');
  return { opacite: getComputedStyle(ligne).opacity, nom: getComputedStyle(ligne.querySelector('.mc-seerr-season-name')).color };
});
noteLotE('LOT E 14: saison verrouillee sans voile, nom en gris', verrou.opacite === '1' && verrou.nom === 'rgb(148, 163, 184)', verrou);
await refusBas.close();

// 2 : fenetre fermee avant la reponse, l'echec se voit quand meme.
const muet = await pageSeerr({ __refus: 'hors-ligne' });
await muet.waitForFunction(etatSeerr('66732', 'request'));
await choisirSaisons(muet);
await muet.evaluate(() => {
  document.querySelector('.mc-seerr-pick:not([disabled])').click();
  document.querySelector('.mc-seerr-send').click();
});
await muet.keyboard.press('Escape');
await muet.waitForTimeout(500);
const echecFerme = await muet.evaluate(() => {
  const toast = document.querySelector('.mc-toast.mc-toast-visible');
  return { fenetre: document.querySelectorAll('.mc-seerr-backdrop').length,
    etat: document.querySelector('.mc-seerr[data-tmdb="66732"]').getAttribute('data-state'), toast: toast && toast.textContent };
});
noteLotE('LOT E 2: fenetre fermee, l echec est dit sur la carte et en message',
  echecFerme.fenetre === 0 && echecFerme.etat === 'offline' && /Stranger Things/.test(echecFerme.toast || ''), echecFerme);
await muet.close();

// 12 et 13 : sur ordinateur, l'etat d'une demande se lit sans survol, en libelle court.
const sansSurvol = await pageSeerr();
await sansSurvol.evaluate(() => document.documentElement.classList.add('layout-desktop'));
await sansSurvol.waitForFunction(etatSeerr('157336', 'pending'));
const lisible = await sansSurvol.evaluate(() => {
  const bouton = (tmdb) => document.querySelector('.mc-seerr[data-tmdb="' + tmdb + '"]');
  const ligne = (tmdb) => bouton(tmdb).closest('.card').querySelector('.cardText-secondary').innerText.trim();
  return { attente: ligne('157336'), aDemander: ligne('27205'), bouton: bouton('157336').textContent,
    nom: bouton('157336').getAttribute('aria-label') };
});
noteLotE('LOT E 12: PC, la seconde ligne dit l etat de la demande, sinon l absence',
  lisible.attente === 'En attente' && lisible.aDemander === 'Absent de la bibliothèque', lisible);
noteLotE('LOT E 13: libelle court sur la carte, complet pour les lecteurs d ecran',
  lisible.bouton === 'En attente' && /En attente d.approbation/.test(lisible.nom), lisible);
await sansSurvol.close();

// 9 bis : les cartes changent de largeur en douceur apres le redimensionnement (theme). La fleche
// calculee a la premiere image ne voyait pas encore le debordement et restait grisee.
const lente = await browser.newPage({ viewport: { width: 900, height: 900 } });
lente.on('pageerror', e => errors.push('pageerror(lot E transition): ' + e.message));
await lente.goto('file://' + path.join(here, 'home.html'));
await lente.evaluate(stub);
await lente.evaluate(script);
await lente.waitForSelector('.mc-row .mc-strip .card', { state: 'attached', timeout: 8000 });
await lente.addStyleTag({ content: '.mc-row .mc-strip .card{min-width:1px;transition:min-width .5s;}'
  + '@media (min-width:1000px){.mc-row .mc-strip .card{min-width:900px;}}' });
await lente.waitForTimeout(1200);
await lente.setViewportSize({ width: 1280, height: 900 });
await lente.waitForTimeout(1500);
const apresTransition = await lente.evaluate(() => Array.from(document.querySelectorAll('.mc-row'))
  .map(r => { const b = r.querySelector('.mc-strip'), s = r.querySelector('.mc-arrow-next');
    return { deborde: b.scrollLeft + b.clientWidth < b.scrollWidth - 4, grise: s.disabled }; }));
noteLotE('LOT E 9: la fleche suit un changement de largeur anime des cartes',
  apresTransition.some(r => r.deborde) && apresTransition.every(r => r.deborde === !r.grise), apresTransition);

// La bande peut aussi changer de largeur seule, sans redimensionnement ni carte modifiee.
await lente.evaluate(() => document.querySelectorAll('.mc-row .mc-strip').forEach(b => { b.style.width = '99999px'; }));
await lente.waitForTimeout(400);
const bandeElargie = await lente.evaluate(() => Array.from(document.querySelectorAll('.mc-row .mc-arrow-next')).map(f => f.disabled));
noteLotE('LOT E 9: la fleche suit la largeur de la bande seule', bandeElargie.every(Boolean), bandeElargie);
await lente.close();

// 10 : au doigt, le panneau referme rend le focus au bouton « Personnaliser » : son cadre restait a
// l ecran. Au clavier, il doit rester.
const cadreContexte = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const tel = await cadreContexte.newPage();
await tel.addInitScript(() => { window.__allowPrefs = true; });
await tel.goto('file://' + path.join(here, 'home.html'));
await tel.evaluate(stub);
await tel.evaluate(script);
await tel.waitForSelector('.mc-prefs-open', { state: 'attached', timeout: 8000 });
const cadreDuFocus = () => tel.evaluate(() => ({
  surLeBouton: document.activeElement.classList.contains('mc-prefs-open'),
  cadre: getComputedStyle(document.activeElement).outlineStyle
}));
await tel.tap('.mc-prefs-open');
await tel.tap('.mc-prefs-close');
const cadreDoigt = await cadreDuFocus();
noteLotE('LOT E 10: au doigt, pas de cadre reste sur Personnaliser',
  cadreDoigt.surLeBouton && cadreDoigt.cadre === 'none', cadreDoigt);
await tel.keyboard.press('Enter');
await tel.focus('.mc-prefs-close');
await tel.keyboard.press('Enter');
const cadreClavier = await cadreDuFocus();
noteLotE('LOT E 10: au clavier, le cadre reste sur Personnaliser',
  cadreClavier.surLeBouton && cadreClavier.cadre === 'solid', cadreClavier);
await cadreContexte.close();

// D49 : sur un accent sombre, le titre du panneau et le cadre de focus devenaient invisibles
// (le fond du panneau est l accent voile de noir). Le defaut violet ne doit pas bouger.
const contrasteAccent = async (accent) => {
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  await page.addInitScript((a) => { window.__allowPrefs = true; window.__accent = a; }, accent);
  await page.goto('file://' + path.join(here, 'home.html'));
  await page.evaluate(stub);
  await page.evaluate(script);
  await page.waitForSelector('.mc-prefs-open', { state: 'attached', timeout: 8000 });
  await page.click('.mc-prefs-open');
  await page.waitForSelector('.mc-prefs h2');
  await page.focus('.mc-prefs-close, .mc-prefs button');
  const mesure = await page.evaluate(() => {
    const rgb = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lum = (c) => { const [r, g, b] = rgb(c).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const contre = (c, fond) => (Math.max(lum(c), lum(fond)) + 0.05) / (Math.min(lum(c), lum(fond)) + 0.05);
    const titre = getComputedStyle(document.querySelector('.mc-prefs h2')).color;
    const cadre = getComputedStyle(document.activeElement).outlineColor;
    const accentBrut = getComputedStyle(document.querySelector('.mc-prefs')).getPropertyValue('--mc-accent').trim();
    return { titre, cadre, accentBrut, titreContraste: contre(titre, 'rgb(21,26,36)'), cadreContraste: contre(cadre, 'rgb(21,26,36)') };
  });
  await page.close();
  return mesure;
};
const accentSombre = await contrasteAccent('#1e1b4b');
noteLotE('LOT E 11: sur un accent sombre, le titre du panneau tient 3:1',
  accentSombre.titreContraste >= 3, accentSombre);
const accentDefaut = await contrasteAccent('#775BF4');
noteLotE('LOT E 11: l accent par defaut garde sa couleur',
  accentDefaut.titre === 'rgb(119, 91, 244)', accentDefaut);

// D50 : cinq minutes apres la derniere visite, le retour sur l accueil attendait le serveur avant
// d afficher quoi que ce soit. La liste en memoire s affiche aussitot, puis se renouvelle derriere.
const cacheTtl = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await cacheTtl.goto('file://' + path.join(here, 'home.html'));
await cacheTtl.evaluate(stub);
await cacheTtl.evaluate(() => { const g = window.ApiClient.getJSON; window.ApiClient.getJSON = (u) => new Promise(r => setTimeout(r, 600)).then(() => g(u)); });
await cacheTtl.evaluate(script);
await cacheTtl.waitForSelector('.mc-row .mc-strip .card', { timeout: 12000 });
await cacheTtl.waitForTimeout(800);
const retourCache = await cacheTtl.evaluate(() => new Promise(resolve => {
  const vrai = Date.now;
  Date.now = () => vrai.call(Date) + 6 * 60 * 1000;
  const avant = window.__calls.length;
  document.querySelectorAll('.mc-row').forEach(r => r.remove());
  const t0 = performance.now();
  document.dispatchEvent(new Event('viewshow'));
  const tick = () => {
    if (document.querySelector('.mc-row .mc-strip .card') || performance.now() - t0 > 6000) {
      const ms = Math.round(performance.now() - t0);
      setTimeout(() => { Date.now = vrai; resolve({ ms, relances: window.__calls.length - avant }); }, 3000);
      return;
    }
    setTimeout(tick, 5);
  };
  tick();
}));
await cacheTtl.close();
noteLotE('LOT E 12: apres 5 minutes, les listes en memoire s affichent sans attendre une autre vague du serveur',
  retourCache.ms < 1300, retourCache);
noteLotE('LOT E 12: la liste en memoire est renouvelee derriere', retourCache.relances > 0, retourCache);


// 8 : aucune bibliotheque publiee, aucune recherche partout.
const sansBiblio = await browser.newPage({ viewport: { width: 1280, height: 900 } });
sansBiblio.on('pageerror', e => errors.push('pageerror(lot E biblio): ' + e.message));
await sansBiblio.goto('file://' + path.join(here, 'home.html'));
await sansBiblio.evaluate(() => { window.__libraryIds = []; });
await sansBiblio.evaluate(stub);
await sansBiblio.evaluate(script);
await sansBiblio.waitForSelector('.mc-row');
await sansBiblio.waitForTimeout(600);
const appelsSansBiblio = await sansBiblio.evaluate(() => window.__calls.filter(u => u.startsWith('Items?')));
noteLotE('LOT E 8: liste de bibliotheques vide, aucun appel a /Items', appelsSansBiblio.length === 0, appelsSansBiblio);
await sansBiblio.close();

// 9 : les fleches suivent un redimensionnement ; 10 : une rangee vide le dit ;
// 3 : « Reinitialiser » demande confirmation.
const lotE = await browser.newPage({ viewport: { width: 1280, height: 900 } });
lotE.on('pageerror', e => errors.push('pageerror(lot E panneau): ' + e.message));
await lotE.goto('file://' + path.join(here, 'home.html'));
await lotE.evaluate(() => { window.__allowPrefs = true; window.__returningEmpty = true; });
await lotE.evaluate(stub);
await lotE.evaluate(script);
await lotE.waitForSelector('.mc-prefs-open', { state: 'attached', timeout: 8000 });
await lotE.waitForTimeout(1200);
const fleches = () => lotE.evaluate(() => {
  const rangee = Array.from(document.querySelectorAll('.mc-row')).find(r => r.querySelector('h2').textContent === 'Jamais vu');
  const bande = rangee.querySelector('.mc-strip');
  return { deborde: bande.scrollWidth > bande.clientWidth + 4, suivantGrise: rangee.querySelector('.mc-arrow-next').disabled };
});
const avantResize = await fleches();
await lotE.setViewportSize({ width: 320, height: 800 });
await lotE.waitForTimeout(400);
const apresResize = await fleches();
noteLotE('LOT E 9: apres redimensionnement, la fleche suit le debordement',
  !avantResize.deborde && avantResize.suivantGrise && apresResize.deborde && !apresResize.suivantGrise, { avantResize, apresResize });
await lotE.setViewportSize({ width: 1280, height: 900 });
await lotE.evaluate(() => document.querySelector('.mc-prefs-open').click());
const vides = await lotE.evaluate(() => Array.from(document.querySelectorAll('.mc-prefs li'))
  .filter(li => li.querySelector('.mc-prefs-empty')).map(li => li.getAttribute('data-row')));
noteLotE('LOT E 10: « Mes rangees » signale la seule rangee vide', vides.join() === 'returning', vides);
await lotE.click('.mc-prefs-reset');
await lotE.waitForTimeout(700);
const arme = await lotE.evaluate(() => ({ envois: (window.__ajax || []).length, texte: (document.querySelector('.mc-prefs-reset') || {}).textContent }));
noteLotE('LOT E 3: un appui sur Reinitialiser ne fait que demander confirmation',
  arme.envois === 0 && arme.texte === 'Confirmer', arme);
if (arme.envois === 0) {
  await lotE.click('.mc-prefs-reset');
  await lotE.waitForFunction(() => (window.__ajax || []).length === 1, { timeout: 4000 });
}
noteLotE('LOT E 3: le second appui reinitialise', await lotE.evaluate(() => window.__ajax[0].type === 'DELETE'));
await lotE.close();

// 9 : tout decoche au televiseur, le focus revient sur le bouton d'en-tete.
const lotEMasque = await browser.newPage({ viewport: { width: 1280, height: 900 } });
lotEMasque.on('pageerror', e => errors.push('pageerror(lot E tout masque): ' + e.message));
await lotEMasque.goto('file://' + path.join(here, 'home.html'));
await lotEMasque.evaluate(() => { window.__allowPrefs = true; document.documentElement.classList.add('layout-tv'); });
await lotEMasque.evaluate(stub);
await lotEMasque.evaluate(script);
await lotEMasque.waitForSelector('.mc-prefs-tile', { timeout: 8000 });
await lotEMasque.evaluate(() => {
  const lire = window.ApiClient.getJSON;
  window.ApiClient.getJSON = (url) => window.__masque && url.includes('ClientOptions')
    ? lire(url).then(o => Object.assign({}, o, { ShowLocalRow: false, ShowAllTimeRow: false, ShowGlobalRow: false,
      ShowReturningRow: false, ShowNeverPlayedRow: false, ShowBecauseRow: false, ShowStudioRow: false, ShowGenreRows: false }))
    : lire(url);
  document.querySelector('.mc-prefs-tile').click();
});
await lotEMasque.evaluate(() => {
  window.__masque = true;
  const enregistrer = document.querySelector('.mc-prefs-save');
  enregistrer.focus();
  enregistrer.click();
});
await lotEMasque.waitForTimeout(3500);
const focusLotE = await lotEMasque.evaluate(() => ({ actif: document.activeElement.className || document.activeElement.tagName }));
noteLotE('LOT E 9: TV, toutes les rangees masquees, le focus reste atteignable',
  /mc-prefs-open/.test(focusLotE.actif), focusLotE);
await lotEMasque.close();

const lotFResultats = [];
const noteLotF = (...mesure) => lotFResultats.push(mesure);
// LOT F (2026-12-22) — correctifs demandes apres la passe complete. Chaque scenario a ete vu echouer avant son correctif.
// 3 : « Demander » ne part pas avant que serveur, profil et dossier soient arrives.
const demandeAvantOptions = async (tmdb, echec) => {
  const vue = await pageSeerr({ __avance: true });
  await vue.waitForFunction(etatSeerr(tmdb, 'request'));
  await vue.evaluate(() => {
    const vrai = window.ApiClient.ajax;
    window.ApiClient.ajax = (req) => req.url.indexOf('MediaCarousel/Seerr/Options') === 0
      ? new Promise((resolve, reject) => { window.__rendreOptions = (ko) => (ko ? reject({ status: 502 }) : vrai(req).then(resolve)); })
      : vrai(req);
  });
  await vue.click('.mc-seerr[data-tmdb="' + tmdb + '"]');
  await vue.waitForSelector('.mc-seerr-send');
  if (tmdb === '66732') { await vue.waitForSelector('.mc-seerr-pick'); }
  const etat = () => vue.evaluate(() => {
    const send = document.querySelector('.mc-seerr-send');
    const pick = document.querySelector('.mc-seerr-pick:not([disabled])');
    if (pick && !pick.checked) { pick.click(); }
    send.focus();
    const focus = document.activeElement === send;
    send.click();
    return {
      aria: send.getAttribute('aria-disabled'), focus,
      demandes: window.__appels.filter(a => a.route === 'MediaCarousel/Seerr/Request').map(a => a.corps.ServerId)
    };
  });
  const avant = await etat();
  // La demande partie avant les options referme la fenetre : on ne continue que si elle est encore la.
  let apres = null;
  if (await vue.$('.mc-seerr-send')) {
    await vue.evaluate((ko) => window.__rendreOptions(ko), echec);
    await vue.waitForTimeout(150);
    apres = await etat();
  }
  await vue.close();
  return { avant, apres };
};
const filmOptions = await demandeAvantOptions('27205', false);
noteLotF('LOT F 3: film, options en route : « Demander » aria-disabled, focalisable, clic sans effet',
  filmOptions.avant.aria === 'true' && filmOptions.avant.focus && filmOptions.avant.demandes.length === 0, filmOptions.avant);
noteLotF('LOT F 3: film, options arrivees : la demande part avec le serveur choisi',
  !!filmOptions.apres && filmOptions.apres.demandes.length === 1 && filmOptions.apres.demandes[0] === 0, filmOptions);
const filmSansOptions = await demandeAvantOptions('27205', true);
noteLotF('LOT F 3: film, options en echec : « Demander » redevient actif',
  filmSansOptions.avant.demandes.length === 0 && !!filmSansOptions.apres && filmSansOptions.apres.demandes.length === 1,
  filmSansOptions);
const serieOptions = await demandeAvantOptions('66732', false);
noteLotF('LOT F 3: serie, saisons arrivees mais options en route : meme garde, puis la demande part',
  serieOptions.avant.aria === 'true' && serieOptions.avant.demandes.length === 0
    && !!serieOptions.apres && serieOptions.apres.demandes.length === 1, serieOptions);
const pageStub = async (globals, { largeur = 1280, hauteur = 900, tv = false, pret = '.mc-row .card' } = {}) => {
  const vue = await browser.newPage({ viewport: { width: largeur, height: hauteur } });
  vue.on('pageerror', e => errors.push('pageerror(lot F): ' + e.message));
  await vue.goto('file://' + path.join(here, 'home.html'));
  await vue.evaluate(({ g, tv }) => {
    Object.assign(window, g);
    if (tv) { document.documentElement.classList.add('layout-tv'); }
  }, { g: globals, tv });
  await vue.evaluate(stub);
  await vue.evaluate(script);
  await vue.waitForSelector(pret, { state: 'attached', timeout: 8000 });
  return vue;
};
// 5 : une liste en panne ne se lit pas « Rien a montrer ».
const notes = async (globals) => {
  const vue = await pageStub(Object.assign({ __allowPrefs: true }, globals), { pret: '.mc-prefs-open' });
  await vue.waitForTimeout(800);
  const lues = await vue.evaluate(() => {
    const avant = window.__calls.length;
    document.querySelector('.mc-prefs-open').click();
    const sortie = {};
    document.querySelectorAll('.mc-prefs li').forEach((li) => {
      const n = li.querySelector('.mc-prefs-empty');
      if (n) { sortie[li.getAttribute('data-row')] = n.textContent; }
    });
    return { notes: sortie, requetes: window.__calls.length - avant };
  });
  await vue.close();
  return lues;
};
const enPanneF = await notes({ __returningFail: true, __itemsFail: true });
noteLotF('LOT F 5: liste en echec (De retour, Parce que) : « Indisponible pour l instant », sans nouveau rendu',
  enPanneF.notes.returning === 'Indisponible pour l\'instant' && enPanneF.notes.because === 'Indisponible pour l\'instant'
    && enPanneF.requetes === 0, enPanneF);
const sansRien = await notes({ __returningEmpty: true, __noHistory: true, __neverEmpty: true });
noteLotF('LOT F 5: liste vide : « De retour » et « Parce que » disent d ou viennent leurs titres, les autres inchangees',
  sansRien.notes.returning === 'Séries ayant reçu un épisode récemment'
    && sansRien.notes.because === 'Part du dernier film ou épisode terminé'
    && sansRien.notes.neverplayed === 'Rien à montrer pour l\'instant', sansRien);
const reconstruireF = (vue) => vue.evaluate(() => {
  document.querySelector('#homeTab .homeSectionsContainer').innerHTML =
    '<div class="verticalSection section0"><div class="card" data-type="CollectionFolder">Films</div></div>'
    + '<div class="verticalSection section1"></div>';
  document.dispatchEvent(new Event('viewshow'));
});
// Temps mis par les rangees a revenir apres une reconstruction de l'accueil.
const delaiRetour = async (vue) => {
  await vue.evaluate(() => { window.__t0 = performance.now(); });
  await reconstruireF(vue);
  await vue.waitForSelector('.mc-row .card', { state: 'attached', timeout: 12000 });
  return vue.evaluate(() => Math.round(performance.now() - window.__t0));
};

// 8 : liste vide expiree (45 s) : servie aussitot, renouvelee derriere.
const videExpiree = await pageStub({ __returningEmpty: true });
await videExpiree.waitForTimeout(900);
await videExpiree.evaluate(() => {
  const vrai = Date.now;
  Date.now = () => vrai.call(Date) + 46000;
  window.__returningEmpty = false;
  const lire = window.ApiClient.getJSON;
  window.ApiClient.getJSON = (u) => u.indexOf('Rows/Returning') !== -1
    ? new Promise(r => setTimeout(r, 1800)).then(() => lire(u)) : lire(u);
});
const videDelai = await delaiRetour(videExpiree);
await videExpiree.waitForTimeout(2200);
await delaiRetour(videExpiree);
const videRenouvelee = await videExpiree.evaluate(() =>
  Array.from(document.querySelectorAll('.mc-row h2')).some(h => h.textContent === 'De retour cette semaine'));
await videExpiree.close();
noteLotF('LOT F 8: liste vide expiree : l accueil revient sans l attendre', videDelai < 1200, videDelai);
noteLotF('LOT F 8: la liste vide est renouvelee derriere et la rangee apparait a la visite suivante',
  videRenouvelee === true, videRenouvelee);
// 9 : a la telecommande, les affiches des cartes suivantes sont prechargees.
const affiches = await pageStub({}, { largeur: 360, tv: true });
await affiches.waitForTimeout(900);
const afficheEtat = () => affiches.evaluate(() =>
  Array.from(document.querySelector('.mc-row .mc-strip').querySelectorAll(':scope > .card .cardImageContainer'))
    .map(n => n.style.backgroundImage ? 1 : 0).join(''));
const affichesAvant = await afficheEtat();
await affiches.evaluate(() => document.querySelector('.mc-row .mc-strip > .card').focus({ preventScroll: true }));
await affiches.waitForTimeout(300);
const affichesApres = await afficheEtat();
await affiches.close();
noteLotF('LOT F 9: une carte focalisee charge les affiches des 5 suivantes, pas toute la bande',
  affichesAvant.slice(4, 6) === '00' && affichesApres.slice(0, 6) === '111111' && /0$/.test(affichesApres),
  { affichesAvant, affichesApres });
// 10 : sections natives gerees : les preferences d'affichage ne font plus attendre chaque retour.
const natives = await pageStub({ __manageNatives: true });
await natives.waitForTimeout(900);
await natives.evaluate(() => {
  const lire = window.ApiClient.getDisplayPreferences;
  window.ApiClient.getDisplayPreferences = (...a) => new Promise(r => setTimeout(r, 1800)).then(() => lire(...a));
});
const appelsPrefs = () => natives.evaluate(() => window.__prefsCalls);
const natifRetour = await delaiRetour(natives);
const natifRetourAppels = await appelsPrefs();
noteLotF('LOT F 10: retour sur l accueil : disposition en memoire, sans attendre ni redemander',
  natifRetour < 1200 && natifRetourAppels === 1, { natifRetour, natifRetourAppels });
await natives.evaluate(() => { const vrai = Date.now; window.__vraiNow = vrai; Date.now = () => vrai.call(Date) + 6 * 60 * 1000; });
const natifPerime = await delaiRetour(natives);
await natives.waitForTimeout(2000);
const natifPerimeAppels = await appelsPrefs();
noteLotF('LOT F 10: apres 5 minutes : affichage immediat, renouvellement derriere',
  natifPerime < 1200 && natifPerimeAppels === 2, { natifPerime, natifPerimeAppels });
await natives.evaluate(() => {
  Date.now = window.__vraiNow;
  window.location.hash = '#/mypreferenceshome.html';
  document.dispatchEvent(new Event('viewshow'));
});
await natives.waitForTimeout(400);
await natives.evaluate(() => { window.location.hash = '#/home.html'; });
await natives.waitForTimeout(400);
const natifReglages = await delaiRetour(natives);
const natifReglagesAppels = await appelsPrefs();
noteLotF('LOT F 10: passage par les reglages d accueil de Jellyfin : disposition relue',
  natifReglages >= 1500 && natifReglagesAppels === 3, { natifReglages, natifReglagesAppels });
await natives.evaluate(() => { window.ApiClient.getCurrentUserId = () => 'user-2'; });
const natifCompte = await delaiRetour(natives);
const natifCompteAppels = await appelsPrefs();
noteLotF('LOT F 10: changement de compte : disposition relue',
  natifCompte >= 1500 && natifCompteAppels === 4, { natifCompte, natifCompteAppels });
await natives.close();
// 11 : apres un clic ou un appui, pas de cadre reste dans « Mes rangees » ; les cadres clavier tiennent 3:1.
const contraste = `(c) => { const rgb = c.match(/[\\d.]+/g).slice(0, 3).map(Number);
  const lum = (v) => { const [r, g, b] = v.map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  return (Math.max(lum(rgb), lum([21, 26, 36])) + 0.05) / (Math.min(lum(rgb), lum([21, 26, 36])) + 0.05); }`;
const cadreActif = (vue, cible) => vue.evaluate(({ cible, fn }) => {
  const el = cible ? document.querySelector(cible) : document.activeElement;
  const s = getComputedStyle(el);
  return { style: s.outlineStyle, couleur: s.outlineColor, largeur: s.outlineWidth, contraste: eval(fn)(s.outlineColor) };
}, { cible, fn: contraste });
const sombre = await pageStub({ __allowPrefs: true, __accent: '#1e1b4b' }, { pret: '.mc-prefs-open' });
await sombre.waitForTimeout(600);
await sombre.click('.mc-prefs-open');
await sombre.waitForSelector('.mc-prefs');
const cadresClic = [];
for (const cible of ['.mc-prefs-swatch', '.mc-prefs-down', '.mc-prefs-toggle', '#mc-prefs-scale']) {
  await sombre.click(cible);
  cadresClic.push((await cadreActif(sombre)).style);
}
noteLotF('LOT F 11: apres un clic dans « Mes rangees », aucun cadre ne reste', cadresClic.join() === 'none,none,none,none', cadresClic);
await sombre.keyboard.press('Tab');
await sombre.focus('.mc-prefs-close');
const cadrePanneau = await cadreActif(sombre);
noteLotF('LOT F 11: au clavier, cadre du panneau sur accent sombre a 3:1', cadrePanneau.style === 'solid' && cadrePanneau.contraste >= 3, cadrePanneau);
await sombre.click('.mc-prefs-close');
// Rangees deplacees et decochees plus haut : le premier « Fermer » avertit, le second abandonne.
await sombre.click('.mc-prefs-close');
await sombre.keyboard.press('Tab');
await sombre.focus('.mc-prefs-open');
const cadreEntete = await cadreActif(sombre);
noteLotF('LOT F 11: au clavier, cadre de « Personnaliser » sur accent sombre a 3:1', cadreEntete.style === 'solid' && cadreEntete.contraste >= 3, cadreEntete);
await sombre.evaluate(() => { const c = document.querySelector('.mc-row .card:not(.show-focus)'); c.tabIndex = 0; c.focus(); });
const cadreCarte = await cadreActif(sombre, '.mc-row .card:focus .cardScalable');
noteLotF('LOT F 11: au clavier, cadre d une carte sur accent sombre a 3:1', cadreCarte.style === 'solid' && cadreCarte.contraste >= 3, cadreCarte);
await sombre.close();

// 11, en mode television.
const tvPanneauF = await pageStub({ __allowPrefs: true, __accent: '#1e1b4b', __returningEmpty: true }, { tv: true, pret: '.mc-prefs-tile' });
await tvPanneauF.waitForTimeout(800);
await tvPanneauF.click('.mc-prefs-tile');
await tvPanneauF.waitForSelector('.mc-prefs');
await tvPanneauF.waitForTimeout(700);
await tvPanneauF.click('.mc-prefs-down');
const cadreTv = await cadreActif(tvPanneauF);
noteLotF('LOT F 11: TV, le cadre blanc de 3 px garde la priorite, meme apres un clic',
  cadreTv.style === 'solid' && cadreTv.largeur === '3px' && cadreTv.couleur === 'rgb(255, 255, 255)', cadreTv);
await tvPanneauF.close();
// 12 et 13 : lisibilite de « Mes rangees » a la television.
const tvLisible = await pageStub({ __allowPrefs: true, __accent: '#1e1b4b', __returningEmpty: true }, { tv: true, pret: '.mc-prefs-tile' });
await tvLisible.waitForTimeout(800);
await tvLisible.click('.mc-prefs-tile');
await tvLisible.waitForSelector('.mc-prefs');
await tvLisible.waitForTimeout(700);
const textesTv = await tvLisible.evaluate(() => {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const panneau = document.querySelector('.mc-prefs');
  return Array.from(panneau.querySelectorAll('.mc-prefs-hint, h3, .mc-prefs-empty, .mc-prefs-foot button, li label span, .mc-prefs-field-head label, output'))
    .map(e => ({ quoi: e.className || e.tagName, taille: parseFloat(getComputedStyle(e).fontSize), rem }))
    .filter(e => e.taille < rem - 0.01);
});
const vuesTv = await tvLisible.evaluate(() => document.querySelectorAll('.mc-prefs .mc-prefs-empty').length);
noteLotF('LOT F 12: TV, aucun texte de « Mes rangees » sous 1rem', textesTv.length === 0 && vuesTv > 0, { textesTv, vuesTv });
const pastilleF = await tvLisible.evaluate(() => {
  const corps = document.querySelector('.mc-prefs-body');
  return Array.from(document.querySelectorAll('.mc-prefs-swatch')).map((s) => {
    s.focus();
    const t = getComputedStyle(s).transform;
    const r = s.getBoundingClientRect();
    const c = corps.getBoundingClientRect();
    const style = getComputedStyle(s);
    const marge = (parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)) * 1.25;
    return { t, entiere: r.left - marge >= c.left && r.right + marge <= c.right && r.top - marge >= c.top && r.bottom + marge <= c.bottom };
  });
});
noteLotF('LOT F 13: TV, la pastille selectionnee grossit (1,25) sans etre coupee',
  pastilleF.length > 1 && pastilleF.every(p => p.t === 'matrix(1.25, 0, 0, 1.25, 0, 0)' && p.entiere), pastilleF);
// Freebox : 1920 px de large et racine a 27 px, ou 560 px de boite ne valaient que 20 rem.
await tvLisible.setViewportSize({ width: 1920, height: 1080 });
const unSeulTrait = await tvLisible.evaluate(() => {
  document.documentElement.style.fontSize = '27px';
  document.body.style.fontSize = '1rem';
  return Array.from(document.querySelectorAll('.mc-prefs li label span')).map((s) => {
    s.textContent = 'Jellyfin — Continuer de regarder';
    return s.offsetHeight < parseFloat(getComputedStyle(s).fontSize) * 2;
  });
});
noteLotF('LOT F 15: TV, « Mes rangees » est assez large pour un nom par ligne',
  unSeulTrait.length > 1 && unSeulTrait.every(Boolean), unSeulTrait.slice(0, 3));
await tvLisible.evaluate(() => { document.documentElement.style.fontSize = ''; document.body.style.fontSize = ''; });
// Constat Freebox (2026-12-23) : « Jellyfin — Mes médias (… », deux lignes du panneau devenaient indiscernables.
await tvLisible.setViewportSize({ width: 960, height: 540 });
const nomsTv = await tvLisible.evaluate(() => Array.from(document.querySelectorAll('.mc-prefs li label span')).map((s) => {
  s.textContent = 'Jellyfin — Mes médias (petites vignettes) et un nom de bibliothèque long';
  return { coupe: s.scrollWidth > s.clientWidth + 1, deborde: s.getBoundingClientRect().right > s.closest('li').querySelector('.mc-prefs-move').getBoundingClientRect().left + 1 };
}));
noteLotF('LOT F 14: TV, un nom de rangee long s affiche en entier dans « Mes rangees »',
  nomsTv.length > 1 && nomsTv.every(n => !n.coupe && !n.deborde), nomsTv.slice(0, 3));
await tvLisible.close();

// CORRECTIFS du 2026-12-23. Chaque scenario a ete vu echouer avant son correctif.
const correctifs = [];
const noter = (...mesure) => correctifs.push(mesure);
const attendre = (p, ms) => p.waitForTimeout(ms);
const accueilPret = async ({ reglages = {}, tv = false, largeur = 1280, preparer } = {}) => {
  const p = await browser.newPage({ viewport: { width: largeur, height: 900 } });
  p.on('pageerror', e => errors.push('pageerror(correctifs): ' + e.message));
  await p.goto('file://' + path.join(here, 'home.html'));
  await p.evaluate(([r, t]) => { Object.assign(window, r); if (t) document.documentElement.classList.add('layout-tv'); }, [reglages, tv]);
  await p.evaluate(stub);
  if (preparer) await p.evaluate(preparer);
  await p.evaluate(script);
  await p.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
  return p;
};

// C1 — jellyfin-web garde l'ancien accueil dans le DOM, cache par `hide` sur `.mainAnimatedPage`.
for (const tv of [false, true]) {
  const p = await accueilPret({ reglages: { __allowPrefs: true }, tv });
  await p.addStyleTag({ content: '.hide{display:none!important}' });
  await p.evaluate(() => {
    const accueil = document.getElementById('homeTab');
    const copie = accueil.cloneNode(true);
    copie.querySelectorAll('.mc-row').forEach(r => r.remove());
    const pages = document.createElement('div');
    const ancienne = document.createElement('div');
    const nouvelle = document.createElement('div');
    ancienne.id = 'vueAncienne'; nouvelle.id = 'vueNouvelle';
    ancienne.className = 'mainAnimatedPage'; nouvelle.className = 'mainAnimatedPage';
    accueil.parentNode.insertBefore(pages, accueil);
    ancienne.appendChild(accueil); nouvelle.appendChild(copie);
    pages.appendChild(ancienne); pages.appendChild(nouvelle);
    ancienne.classList.add('hide');
    document.dispatchEvent(new CustomEvent('viewshow'));
  });
  await attendre(p, 1500);
  const compter = () => p.evaluate(() => [document.querySelectorAll('#vueAncienne .mc-row').length, document.querySelectorAll('#vueNouvelle .mc-row').length]);
  const ou = () => p.evaluate(() => {
    const a = document.activeElement;
    return { tuile: a.classList.contains('mc-prefs-tile'), nouvelle: !!a.closest('#vueNouvelle') };
  });
  const rendu = await compter();
  if (!tv) noter('C1: le nouvel accueil recoit les rangees malgre l ancien, cache, dans le DOM', rendu[1] === 10, rendu);
  const ouvrir = () => p.evaluate((t) => { const b = document.querySelector('#vueNouvelle ' + (t ? '.mc-prefs-tile' : '.mc-prefs-open')); if (b) { b.focus(); b.click(); } }, tv);
  if (tv) {
    await ouvrir();
    await attendre(p, 800);
    await p.keyboard.press('Escape');
    await attendre(p, 200);
    const ferme = await ou();
    noter('C1: TV, panneau referme, le focus revient a la tuile de l accueil visible', ferme.tuile && ferme.nouvelle, ferme);
  }
  await ouvrir();
  await attendre(p, 800);
  await p.evaluate(() => { const b = document.querySelector('.mc-prefs-save'); if (b) b.click(); });
  await attendre(p, 2000);
  const apres = await compter();
  if (!tv) noter('C1: apres « Enregistrer », plus de rangee perimee dans l accueil cache, l accueil visible est rendu', apres[0] === 0 && apres[1] === 10, apres);
  if (tv) {
    const garde = await ou();
    noter('C1: TV, apres « Enregistrer », le focus revient a la tuile de l accueil visible', garde.tuile && garde.nouvelle, garde);
  }
  await p.close();
}

// D73 — la seconde ligne d'une carte « De retour » dit la saison et l'episode.
{
  const p = await accueilPret();
  const lignes = await p.evaluate(() => ['Serie 1', 'Serie 2'].map((nom) => {
    const carte = Array.from(document.querySelectorAll('.mc-row .card')).find(c => c.textContent.includes(nom));
    const seconde = carte && carte.querySelector('.cardText-secondary');
    return seconde ? seconde.textContent.trim() : '';
  }));
  noter('D73: « De retour » affiche S2 É5, et rien de faux sans episode connu', lignes[0] === '' && lignes[1] === 'S2 É5', lignes);
  await p.close();
}

// C3 — le fondu d'entree rejouait a chaque reaffichage de l'accueil (display:none).
{
  const p = await accueilPret({ preparer: () => {
    window.__entrees = 0;
    document.addEventListener('animationstart', (e) => { if (e.animationName === 'mc-rise') window.__entrees++; });
  } });
  await attendre(p, 1500);
  const premier = await p.evaluate(() => window.__entrees);
  await p.evaluate(() => { document.getElementById('homeTab').style.display = 'none'; });
  await attendre(p, 100);
  await p.evaluate(() => { document.getElementById('homeTab').style.display = ''; });
  await attendre(p, 900);
  const total = await p.evaluate(() => window.__entrees);
  noter('C3: le fondu des rangees joue au premier affichage et pas au reaffichage', premier === 10 && total === premier, { premier, total });
  await p.close();
}

// P2 — au retour apres cinq minutes, les reglages en memoire servent aussitot et se renouvellent derriere.
{
  const p = await accueilPret({ preparer: () => {
    const vrai = Date.now.bind(Date);
    window.__decalage = 0;
    Date.now = () => vrai() + window.__decalage;
    window.__compte = 'user-1';
    window.__titre = 'Titre A';
    window.__retard = 0;
    window.ApiClient.getCurrentUserId = () => window.__compte;
    const origine = window.ApiClient.getJSON;
    window.ApiClient.getJSON = (url) => {
      if (!url.includes('ClientOptions')) return origine(url);
      const titre = window.__titre, retard = window.__retard;
      return origine(url).then(o => new Promise(ok => setTimeout(() => ok(Object.assign({}, o, { LocalRowTitle: titre })), retard)));
    };
  } });
  const revenir = async (etat, ms) => {
    await p.evaluate((e) => {
      Object.assign(window, e);
      document.querySelectorAll('.mc-row').forEach(r => r.remove());
      document.dispatchEvent(new CustomEvent('viewshow'));
    }, etat);
    await attendre(p, ms);
    return p.evaluate(() => Array.from(document.querySelectorAll('.mc-row [id^=mc-row-title]')).map(e => e.textContent).find(t => t.startsWith('Titre ')) || null);
  };
  const minute = 60 * 1000;
  const aussitot = await revenir({ __decalage: 6 * minute, __retard: 3000, __titre: 'Titre B' }, 900);
  noter('P2: apres 5 minutes, l accueil s affiche avec les reglages en memoire sans attendre le serveur', aussitot === 'Titre A', aussitot);
  await attendre(p, 3000);
  const renouvele = await revenir({}, 900);
  noter('P2: les reglages sont renouveles derriere', renouvele === 'Titre B', renouvele);
  const tropVieux = await revenir({ __decalage: 40 * minute, __retard: 600, __titre: 'Titre C' }, 1500);
  noter('P2: au-dela de 30 minutes, les reglages sont relus avant l affichage', tropVieux === 'Titre C', tropVieux);
  await revenir({ __decalage: 46 * minute, __retard: 2000, __titre: 'Titre du compte 1' }, 500);
  const autre = await revenir({ __compte: 'user-2', __retard: 0, __titre: 'Titre du compte 2' }, 900);
  await attendre(p, 2000);
  const tardif = await revenir({}, 900);
  noter('P2: un changement de compte vide la memoire, la reponse tardive du compte precedent est ecartee',
    autre === 'Titre du compte 2' && tardif === 'Titre du compte 2', { autre, tardif });
  await p.close();
}

// D1 — au survol, « Enregistrer » devenait gris.
{
  const p = await accueilPret({ reglages: { __allowPrefs: true } });
  await p.evaluate(() => document.querySelector('.mc-prefs-open').click());
  await p.waitForSelector('.mc-prefs-save');
  const fond = (s) => p.evaluate((x) => getComputedStyle(document.querySelector(x)).backgroundColor, s);
  const repos = await fond('.mc-prefs-save');
  await p.hover('.mc-prefs-save');
  await attendre(p, 300);
  const survol = await fond('.mc-prefs-save');
  noter('D1: au survol, « Enregistrer » garde la couleur d accent', repos === survol && survol === 'rgb(119, 91, 244)', { repos, survol });
  await p.close();
}

// D2 — sur telephone, « Absent de la bibliotheque » etait coupe (theme en nowrap, comme ElegantFin).
const themeSansRetour = '.cardText,.cardText-first,.cardText-secondary{white-space:nowrap;text-overflow:ellipsis;overflow:hidden;display:block;max-width:100%;}';
for (const [nom, largeur, tv] of [['telephone', 360, false], ['TV', 1280, true]]) {
  const p = await accueilPret({ largeur, tv });
  await p.addStyleTag({ content: themeSansRetour });
  await attendre(p, 400);
  const m = await p.evaluate(() => {
    const ligne = document.querySelector('.mc-row .mc-unavailable .cardText-secondary');
    const rangee = ligne.closest('.mc-row');
    const hauts = Array.from(rangee.querySelectorAll('.card:not(.mc-probe) .cardScalable')).map(e => Math.round(e.getBoundingClientRect().top));
    return { texte: ligne.textContent, coupeLargeur: ligne.scrollWidth > ligne.clientWidth + 1,
      coupeHauteur: ligne.scrollHeight > ligne.clientHeight + 1, hauts: Array.from(new Set(hauts)) };
  });
  noter('D2: ' + nom + ', « Absent de la bibliotheque » se lit en entier, affiches alignees',
    /Absent de la biblioth/.test(m.texte) && !m.coupeLargeur && !m.coupeHauteur && m.hauts.length === 1, m);
  await p.close();
}

// D3 — sur telephone, le message temporaire tenait dans la moitie droite de l'ecran.
{
  const p = await accueilPret({ reglages: { __allowPrefs: true }, largeur: 360 });
  await p.evaluate(() => { window.ApiClient.ajax = () => Promise.reject(new Error('panne')); document.querySelector('.mc-prefs-open').click(); });
  await p.waitForSelector('.mc-prefs-save');
  await p.evaluate(() => document.querySelector('.mc-prefs-save').click());
  await p.waitForSelector('.mc-toast.mc-toast-visible');
  await attendre(p, 500);
  const largeur = await p.evaluate(() => {
    const t = document.querySelector('.mc-toast');
    t.textContent = 'Un message assez long pour depasser la moitie de l ecran d un telephone tenu droit.';
    return t.getBoundingClientRect().width;
  });
  noter('D3: telephone, le message temporaire prend jusqu a 90 % de l ecran', largeur > 360 * 0.85 && largeur <= 360 * 0.9 + 1, largeur);
  await p.close();
}

// D4 — sur telephone, le long titre de la fenetre de demande etait coupe sur une ligne.
{
  const p = await pageSeerr();
  await p.setViewportSize({ width: 360, height: 800 });
  await p.waitForFunction(etatSeerr('66732', 'request'));
  await p.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="66732"]').click());
  await p.waitForSelector('.mc-seerr-dialog .mc-seerr-pick');
  const m = await p.evaluate((titre) => {
    const sous = document.querySelector('.mc-seerr-subtitle'), tete = document.querySelector('.mc-seerr-head');
    sous.textContent = titre;
    const ligne = parseFloat(getComputedStyle(sous).lineHeight) || parseFloat(getComputedStyle(sous).fontSize) * 1.2;
    const b = sous.getBoundingClientRect();
    return { coupeLargeur: sous.scrollWidth > sous.clientWidth + 1, lignes: Math.round(b.height / ligne),
      dansLeTete: b.bottom <= tete.getBoundingClientRect().bottom + 1 };
  }, longTitre);
  noter('D4: telephone, le titre long de la fenetre de demande tient sur deux lignes', !m.coupeLargeur && m.lignes === 2 && m.dansLeTete, m);
  await p.close();
}

// TV : le defileur de jellyfin-web appelle scrollTo({left, behavior:'instant'}) sur la bande, qui
// sautait d'une carte a l'autre alors que les rangees natives coulissent.
const glissements = {};
for (const [nom, tv, motion] of [['tv', true, 'no-preference'], ['bureau', false, 'no-preference'], ['calme', true, 'reduce']]) {
  const p = await browser.newPage({ viewport: { width: 800, height: 900 }, reducedMotion: motion });
  p.on('pageerror', e => errors.push('pageerror(glisse ' + nom + '): ' + e.message));
  await p.goto('file://' + path.join(here, 'home.html'));
  if (tv) await p.evaluate(() => document.documentElement.classList.add('layout-tv'));
  await p.evaluate(stub);
  await p.evaluate(script);
  await p.waitForFunction(() => document.querySelectorAll('.mc-row').length === 10, { timeout: 8000 });
  glissements[nom] = await p.evaluate(async () => {
    const bande = document.querySelector('.mc-row .mc-strip');
    const attendre = (ms) => new Promise(r => setTimeout(r, ms));
    bande.scrollTo({ left: 400, behavior: 'instant' });
    const aussitot = bande.scrollLeft;
    await attendre(500);
    const fin = bande.scrollLeft;
    // Un nouvel appel en cours de route annule le precedent.
    bande.scrollTo({ left: 50, behavior: 'instant' });
    bande.scrollTo({ left: 300, behavior: 'instant' });
    await attendre(500);
    return { aussitot, fin, apresDeux: bande.scrollLeft, accroche: getComputedStyle(bande).scrollSnapType };
  });
  await p.close();
}

// REVUE 4.11.2. Chaque scenario a ete vu echouer avant son correctif.
const revue = [];
const noterRevue = (...mesure) => revue.push(mesure);
const demandesEnvoyees = (p) => p.evaluate(() => window.__appels
  .filter(a => a.route === 'MediaCarousel/Seerr/Request').map(a => a.corps));

// Serveur au detail illisible : pas de profils ni de dossiers. La demande ne doit pas partir sans lui.
for (const tmdb of ['27205', '66732']) {
  const p = await pageSeerr({ __avance: true });
  await p.waitForFunction(etatSeerr(tmdb, 'request'));
  await p.evaluate(() => {
    const vrai = window.ApiClient.ajax;
    window.ApiClient.ajax = (req) => req.url.indexOf('MediaCarousel/Seerr/Options') === 0
      ? Promise.resolve({ Servers: [
        { Id: 0, Name: 'Illisible', Is4k: false, IsDefault: true, ActiveProfileId: 4, ActiveDirectory: '/a', Profiles: [], RootFolders: [] },
        { Id: 1, Name: 'Secours', Is4k: false, IsDefault: false, ActiveProfileId: 9, ActiveDirectory: '/b',
          Profiles: [{ Id: 9, Name: 'HD' }], RootFolders: [{ Path: '/b', FreeSpace: null }] }
      ] })
      : vrai(req);
  });
  await p.click('.mc-seerr[data-tmdb="' + tmdb + '"]');
  await p.waitForSelector('.mc-seerr-advanced:not([hidden])');
  if (tmdb === '66732') { await p.waitForSelector('.mc-seerr-pick'); }
  await p.waitForTimeout(150);
  const lire = () => p.evaluate(() => {
    const send = document.querySelector('.mc-seerr-send');
    const pick = document.querySelector('.mc-seerr-pick:not([disabled])');
    if (pick && !pick.checked) { pick.click(); }
    return { grise: send.getAttribute('aria-disabled') === 'true' || send.disabled,
      message: document.querySelector('.mc-seerr-message').textContent };
  });
  const bloque = await lire();
  await p.evaluate(() => document.querySelector('.mc-seerr-send').click());
  await p.waitForTimeout(300);
  bloque.demandes = await demandesEnvoyees(p);
  const genre = tmdb === '66732' ? 'serie' : 'film';
  noterRevue('REVUE 2: ' + genre + ', serveur illisible : « Demander » grise, message pour ce serveur, rien ne part',
    bloque.grise && /Illisible/.test(bloque.message) && bloque.demandes.length === 0, bloque);
  if (await p.$('.mc-seerr-server')) {
    await p.selectOption('.mc-seerr-server', '1');
    const repris = await lire();
    await p.evaluate(() => document.querySelector('.mc-seerr-send').click());
    await p.waitForTimeout(300);
    repris.demandes = await demandesEnvoyees(p);
    noterRevue('REVUE 2: ' + genre + ', un serveur lisible choisi : la demande part avec lui',
      !repris.grise && repris.message === '' && repris.demandes.length === 1 && repris.demandes[0].ServerId === 1, repris);
  }
  await p.close();
}

// Une reponse d'etat partie avant une demande reussie ne ramene pas « Demander ».
{
  const p = await pageSeerr();
  await p.waitForFunction(etatSeerr('27205', 'request'));
  const relire = async (lenteur) => {
    await p.evaluate((l) => { window.__lenteur = l; document.querySelectorAll('.mc-row').forEach(r => r.remove()); }, lenteur);
    await p.waitForSelector('.mc-seerr[data-tmdb="27205"]', { state: 'attached' });
  };
  const etat = () => p.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="27205"]').getAttribute('data-state'));
  await relire(1200);
  await p.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="27205"]').click());
  await p.waitForTimeout(400);
  const demandee = await etat();
  await p.waitForTimeout(1300);
  const apresReponse = await etat();
  noterRevue('REVUE 3: la reponse d etat partie avant la demande est ignoree pour ce titre',
    demandee === 'requested' && apresReponse === 'requested', { demandee, apresReponse });
  await p.evaluate(() => { window.__etats['movie:27205'] = 'pending'; });
  await relire(0);
  await p.waitForTimeout(400);
  const relue = await etat();
  noterRevue('REVUE 3: une reponse partie apres la demande reste prise en compte', relue === 'pending', relue);
  await p.close();
}

// OK maintenu sur un bouton qui ferme « Mes rangees » : la repetition tombe sur ce qui a ouvert le panneau.
for (const [nom, bouton, tv] of [['Fermer', '.mc-prefs-close', true], ['Enregistrer', '.mc-prefs-save', true],
  ['Confirmer', '.mc-prefs-reset', true], ['Fermer (clavier)', '.mc-prefs-close', false]]) {
  const ouvreur = tv ? '.mc-prefs-tile' : '.mc-prefs-open';
  const p = await pageStub({ __allowPrefs: true }, { tv, pret: ouvreur });
  const panneaux = () => p.evaluate(() => document.querySelectorAll('.mc-prefs-backdrop').length);
  await p.focus(ouvreur);
  await p.keyboard.press('Enter');
  await p.waitForSelector('.mc-prefs');
  await p.waitForTimeout(700);
  await p.focus(bouton);
  if (nom === 'Confirmer') {
    await p.keyboard.press('Enter');
    await p.waitForTimeout(600);
  }
  await p.keyboard.down('Enter');
  await p.waitForTimeout(1200);
  const ferme = { panneaux: await panneaux(), focus: await p.evaluate(() => document.activeElement.className) };
  await p.keyboard.down('Enter');
  await p.waitForTimeout(200);
  const maintenu = await panneaux();
  await p.keyboard.up('Enter');
  await p.waitForTimeout(600);
  await p.focus(ouvreur);
  await p.keyboard.press('Enter');
  await p.waitForTimeout(300);
  const rouvert = await panneaux();
  noterRevue('REVUE 4: ' + nom + ' : OK maintenu ne rouvre pas le panneau, un nouvel appui le rouvre',
    ferme.panneaux === 0 && maintenu === 0 && rouvert === 1, { ferme, maintenu, rouvert });
  await p.close();
}

// Demandes non partielles et seuls les speciaux restent : rien a cocher, rien a demander.
{
  const p = await pageSeerr();
  await p.waitForFunction(etatSeerr('66732', 'request'));
  await p.evaluate(() => {
    const vrai = window.ApiClient.ajax;
    window.ApiClient.ajax = (req) => req.url.indexOf('MediaCarousel/Seerr/Seasons') === 0
      ? Promise.resolve({ PartialRequests: false, Seasons: [
        { Number: 0, Name: null, Year: '2016', Episodes: 3, State: 'not-requested', Requestable: true },
        { Number: 1, Name: null, Year: '2016', Episodes: 8, State: 'available', Requestable: false }
      ] })
      : vrai(req);
  });
  await p.click('.mc-seerr[data-tmdb="66732"]');
  await p.waitForSelector('.mc-seerr-pick');
  const speciaux = await p.evaluate(() => ({
    grise: document.querySelector('.mc-seerr-send').disabled,
    note: Array.from(document.querySelectorAll('.mc-seerr-seasons .mc-seerr-note')).map(n => n.textContent).join(' | ')
  }));
  noterRevue('REVUE 8a: rien de cochable : « Demander » desactive, et la fenetre le dit',
    speciaux.grise && speciaux.note === 'Il n’y a rien à demander.', speciaux);
  await p.close();
}

// OK maintenu mesure sur la Freebox : DEUX keydown Entree sans `repeat`, au meme instant et sur deux
// cibles, puis UN SEUL keyup. Envoyes par le protocole du navigateur : un evenement fabrique ne clique pas.
const entreeBas = (cdp) => cdp.send('Input.dispatchKeyEvent',
  { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', autoRepeat: false });
const entreeHaut = (cdp) => cdp.send('Input.dispatchKeyEvent',
  { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
for (const [nom, bouton, tv, ecart] of [['Fermer', '.mc-prefs-close', true, 0],
  ['Enregistrer', '.mc-prefs-save', true, 300], ['Fermer (clavier)', '.mc-prefs-close', false, 0]]) {
  const ouvreur = tv ? '.mc-prefs-tile' : '.mc-prefs-open';
  const p = await pageStub({ __allowPrefs: true }, { tv, pret: ouvreur });
  const cdp = await p.context().newCDPSession(p);
  await p.focus(ouvreur);
  await p.keyboard.press('Enter');
  await p.waitForSelector('.mc-prefs');
  await p.waitForTimeout(700);
  await p.focus(bouton);
  await p.evaluate(() => {
    window.__ouvertures = 0;
    new MutationObserver((lots) => lots.forEach((lot) => lot.addedNodes.forEach((n) => {
      if (n.className === 'mc-prefs-backdrop') { window.__ouvertures++; }
    }))).observe(document.body, { childList: true });
  });
  await entreeBas(cdp);
  if (ecart) { await p.waitForTimeout(ecart); }
  const cible = await p.evaluate(() => document.activeElement.className);
  await entreeBas(cdp);
  await entreeHaut(cdp);
  await p.waitForTimeout(400);
  const vu = await p.evaluate(() => ({ ouvertures: window.__ouvertures,
    panneaux: document.querySelectorAll('.mc-prefs-backdrop').length }));
  noterRevue('OK MAINTENU: ' + nom + ' : keydown sans repeat ni keyup sur la tuile, le panneau ne se rouvre jamais',
    /mc-prefs-(tile|open)/.test(cible) && vu.ouvertures === 0 && vu.panneaux === 0, { cible, vu });
  await p.close();
}
{
  const p = await pageStub({ __allowPrefs: true }, { tv: true, pret: '.mc-prefs-tile' });
  const cdp = await p.context().newCDPSession(p);
  await p.focus('.mc-prefs-tile');
  await p.keyboard.press('Enter');
  await p.waitForSelector('.mc-prefs');
  await p.waitForTimeout(700);
  await p.evaluate(() => {
    const c = document.querySelector('.mc-prefs input[type=checkbox]:not([disabled])');
    window.__bascules = 0;
    c.addEventListener('click', () => { window.__bascules++; });
    c.focus();
  });
  const bascules = () => p.evaluate(() => window.__bascules);
  await p.keyboard.press('Enter');
  await p.keyboard.press('Enter');
  const deuxAppuis = await bascules();
  noterRevue('OK MAINTENU: deux appuis separes (avec keyup), rapproches : deux bascules', deuxAppuis === 2, deuxAppuis);
  await p.waitForTimeout(500);
  await entreeBas(cdp);
  await p.waitForTimeout(500);
  await entreeBas(cdp);
  const keyupPerdu = (await bascules()) - deuxAppuis;
  noterRevue('OK MAINTENU: un keyup perdu ne bloque rien au-dela du delai', keyupPerdu === 2, keyupPerdu);
  await p.close();
}

// TV : le message d'erreur et les notes de la fenetre de demande a 1rem, comme leurs voisins. Serveur
// sans profils ni dossiers : le bouton de choix vide affiche un tiret et ne se selectionne pas.
{
  const p = await pageSeerr({ __avance: true });
  await p.evaluate(() => { document.documentElement.classList.add('layout-tv'); document.documentElement.style.fontSize = '125%'; });
  await p.waitForFunction(etatSeerr('27205', 'request'));
  await p.evaluate(() => {
    const vrai = window.ApiClient.ajax;
    window.ApiClient.ajax = (req) => req.url.indexOf('MediaCarousel/Seerr/Options') === 0
      ? Promise.resolve({ Servers: [
        { Id: 0, Name: 'Illisible', Is4k: false, IsDefault: true, ActiveProfileId: 4, ActiveDirectory: '/a', Profiles: [], RootFolders: [] },
        { Id: 1, Name: 'Secours', Is4k: false, IsDefault: false, ActiveProfileId: 9, ActiveDirectory: '/b',
          Profiles: [{ Id: 9, Name: 'HD' }], RootFolders: [{ Path: '/b', FreeSpace: null }] }
      ] })
      : vrai(req);
  });
  await p.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="27205"]').click());
  await p.waitForSelector('.mc-seerr-send, .mc-seerr-next');
  if (await p.$('.mc-seerr-next')) { await p.click('.mc-seerr-next'); }
  await p.waitForSelector('.mc-seerr-advanced:not([hidden]) .mc-seerr-choice');
  await p.waitForTimeout(200);
  const choix = () => p.evaluate(() => Array.from(document.querySelectorAll('.mc-seerr-field'))
    .filter((f) => f.querySelector('.mc-seerr-choice')).map((f) => {
      const b = f.querySelector('.mc-seerr-choice');
      return { options: f.querySelector('select').options.length, texte: b.textContent, inactif: b.disabled };
    }));
  const vides = await choix();
  noterRevue('TV: un choix sans option affiche « — » et ne se selectionne pas',
    vides.filter((c) => c.options === 0).length === 2
      && vides.filter((c) => c.options === 0).every((c) => c.texte === '—' && c.inactif)
      && vides.filter((c) => c.options > 0).every((c) => c.texte !== '' && !c.inactif), vides);
  const tailles = await p.evaluate(() => {
    const note = document.createElement('p');
    note.className = 'mc-seerr-note';
    note.textContent = 'x';
    document.querySelector('.mc-seerr-body').appendChild(note);
    return ['.mc-seerr-message', '.mc-seerr-note'].map((s) => parseFloat(getComputedStyle(document.querySelector(s)).fontSize));
  });
  noterRevue('TV: message d erreur et notes de la fenetre de demande a 1rem', tailles.join() === '20,20', tailles);
  await p.evaluate(() => {
    const serveur = document.querySelector('.mc-seerr-server');
    serveur.value = '1';
    serveur.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await p.waitForTimeout(200);
  const remplis = await choix();
  noterRevue('TV: un serveur lisible choisi : les choix redeviennent actifs',
    remplis.every((c) => c.options > 0 && c.texte !== '—' && !c.inactif), remplis);
  await p.close();
}

// « Mes rangees » avec des changements non enregistres : la premiere fermeture avertit et place le focus
// sur « Enregistrer », la seconde abandonne.
const panneauModifie = async ({ tv = false, modifier = true } = {}) => {
  const ouvreur = tv ? '.mc-prefs-tile' : '.mc-prefs-open';
  const p = await pageStub({ __allowPrefs: true }, { tv, pret: ouvreur });
  await p.click(ouvreur);
  await p.waitForSelector('.mc-prefs');
  await p.waitForTimeout(700);
  if (modifier) { await p.click('.mc-prefs input[type=checkbox]:not([disabled])'); }
  return p;
};
const etatPanneau = async (p) => {
  await p.waitForTimeout(250);
  return p.evaluate(() => {
    const avis = document.querySelector('.mc-prefs-warning');
    return { ouvert: !!document.querySelector('.mc-prefs'), avis: avis ? avis.textContent : '',
      surEnregistrer: !!(document.activeElement && document.activeElement.classList.contains('mc-prefs-save')),
      etape: !!(window.history.state && window.history.state.mcDialog),
      envois: (window.__ajax || []).length };
  });
};
const retourAppli = (p) => p.evaluate(() => window.history.back());
const AVIS = 'Changements non enregistrés. Ferme à nouveau pour les abandonner.';
const averti = (e) => e.ouvert && e.avis === AVIS && e.surEnregistrer && e.etape && e.envois === 0;
const ferme = (e) => !e.ouvert && !e.etape && e.envois === 0;
for (const [nom, tv, fermer] of [
  ['Echap', false, (p) => p.keyboard.press('Escape')],
  ['Retour de la TV', true, (p) => touche(p, 10009, '')],
  ['Retour de l appli (popstate)', true, retourAppli],
  ['bouton Fermer', false, (p) => p.click('.mc-prefs-close')],
  ['clic a cote', false, (p) => p.mouse.click(5, 5)]]) {
  const p = await panneauModifie({ tv });
  await fermer(p);
  const un = await etatPanneau(p);
  let deux = null;
  if (un.ouvert) { await fermer(p); deux = await etatPanneau(p); }
  noterRevue('NON ENREGISTRE: ' + nom + ' : avertit d abord, abandonne la fois suivante',
    averti(un) && !!deux && ferme(deux), { un, deux });
  await p.close();
  const intact = await panneauModifie({ tv, modifier: false });
  await fermer(intact);
  const direct = await etatPanneau(intact);
  noterRevue('NON ENREGISTRE: ' + nom + ' : sans changement, ferme aussitot', ferme(direct), direct);
  await intact.close();
}
{
  const p = await panneauModifie();
  const caseUne = '.mc-prefs input[type=checkbox]:not([disabled])';
  await p.keyboard.press('Escape');
  const un = await etatPanneau(p);
  // Un autre changement : l'avertissement repart de zero.
  await p.evaluate(() => { const r = document.querySelector('#mc-prefs-scale'); if (!r) { return; } r.value = '60'; r.dispatchEvent(new Event('input', { bubbles: true })); });
  const efface = await etatPanneau(p);
  await p.keyboard.press('Escape');
  const encore = await etatPanneau(p);
  noterRevue('NON ENREGISTRE: modifie apres l avertissement : il s efface, puis revient',
    averti(un) && efface.ouvert && efface.avis === '' && averti(encore), { un, efface, encore });
  await p.close();
  const q = await panneauModifie();
  await q.keyboard.press('Escape');
  const avant = await etatPanneau(q);
  if (avant.ouvert) { await q.click(caseUne); await q.keyboard.press('Escape'); }
  const origine = await etatPanneau(q);
  noterRevue('NON ENREGISTRE: revenu a l etat d origine apres l avertissement : ferme sans avertir',
    averti(avant) && ferme(origine), { avant, origine });
  await q.close();
}
{
  const p = await panneauModifie({ tv: true });
  await touche(p, 10009, '');
  await p.evaluate(() => {
    const e = new KeyboardEvent('keydown', { key: '', bubbles: true, cancelable: true, repeat: true });
    Object.defineProperty(e, 'keyCode', { get: () => 10009 });
    document.activeElement.dispatchEvent(e);
  });
  const maintenu = await etatPanneau(p);
  noterRevue('NON ENREGISTRE: Retour maintenu (repeat) ne vaut pas une seconde fois', averti(maintenu), maintenu);
  await p.close();
}
{
  const p = await panneauModifie({ tv: true });
  const cdp = await p.context().newCDPSession(p);
  await p.focus('.mc-prefs-close');
  await entreeBas(cdp);
  await entreeBas(cdp);
  await entreeHaut(cdp);
  const ok = await etatPanneau(p);
  noterRevue('NON ENREGISTRE: OK maintenu sur « Fermer » : avertit, sans enregistrer par la repetition', averti(ok), ok);
  await p.close();
}
{
  const p = await panneauModifie();
  await p.evaluate(() => { window.location.hash = '#/ailleurs'; });
  const parti = await etatPanneau(p);
  noterRevue('NON ENREGISTRE: une navigation ferme le panneau sans le retenir', !parti.ouvert, parti);
  await p.close();
}

// Rangee cochee mais absente : la meme chose en anglais.
{
  const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  p.on('pageerror', e => errors.push('pageerror(vide en): ' + e.message));
  await p.goto('file://' + path.join(here, 'home.html'));
  await p.evaluate(() => {
    document.documentElement.lang = 'en-us';
    Object.assign(window, { __allowPrefs: true, __returningEmpty: true, __noHistory: true });
  });
  await p.evaluate(stub);
  await p.evaluate(script);
  await p.waitForSelector('.mc-prefs-open', { state: 'attached' });
  await p.waitForTimeout(800);
  await p.evaluate(() => document.querySelector('.mc-prefs-open').click());
  const lues = await p.evaluate(() => ['returning', 'because']
    .map((id) => (document.querySelector('.mc-prefs li[data-row="' + id + '"] .mc-prefs-empty') || {}).textContent));
  noterRevue('RANGEE ABSENTE (anglais): « De retour » et « Parce que » disent d ou viennent leurs titres',
    lues.join(' | ') === 'Series that recently got a new episode | Based on the last movie or episode you finished', lues);
  await p.close();
}

// Ecran bas (telephone a l'horizontale) : l'en-tete et le pied de la fenetre de demande se tassent pour
// laisser le corps defilant lisible. Au-dessus de 500 px de haut, TV comprise, rien ne change.
for (const [nom, largeur, hauteur, tv] of [['telephone 812x375', 812, 375, false], ['ordinateur 1280x900', 1280, 900, false],
  ['TV 960x540', 960, 540, true], ['TV 1920x1080', 1920, 1080, true]]) {
  const p = await pageSeerr();
  await p.setViewportSize({ width: largeur, height: hauteur });
  if (tv) { await p.evaluate(() => document.documentElement.classList.add('layout-tv')); }
  await p.waitForFunction(etatSeerr('66732', 'request'));
  await p.evaluate(() => document.querySelector('.mc-seerr[data-tmdb="66732"]').click());
  await p.waitForSelector('.mc-seerr-send, .mc-seerr-next');
  if (await p.$('.mc-seerr-next')) { await p.click('.mc-seerr-next'); }
  await p.waitForSelector('.mc-seerr-pick');
  await p.waitForTimeout(200);
  const vu = await p.evaluate(() => {
    const el = (s) => document.querySelector('.mc-seerr-request ' + s);
    const dialogue = document.querySelector('.mc-seerr-request').getBoundingClientRect();
    return {
      corps: el('.mc-seerr-body').clientHeight, haut: dialogue.top, bas: dialogue.bottom,
      boutons: Math.min.apply(null, Array.from(document.querySelectorAll('.mc-seerr-request .mc-seerr-foot button'))
        .map((b) => b.getBoundingClientRect().height)),
      titre: el('.mc-seerr-title').getBoundingClientRect().height,
      marges: [getComputedStyle(el('.mc-seerr-head')).paddingTop, getComputedStyle(el('.mc-seerr-foot')).paddingTop],
      max: getComputedStyle(document.querySelector('.mc-seerr-request')).maxHeight
    };
  });
  if (hauteur < 500) {
    noterRevue('ECRAN BAS: ' + nom + ' : le corps de la demande garde au moins 200 px, tout reste a l ecran',
      vu.corps >= 200 && vu.haut >= 0 && vu.bas <= hauteur && vu.boutons >= 36 && vu.titre > 0, vu);
  } else {
    noterRevue('ECRAN BAS: ' + nom + ' : en-tete et pied inchanges',
      vu.marges.join() === '24px,20px' && vu.max === (hauteur * 0.8) + 'px', vu);
  }
  await p.close();
}

await browser.close();

let failed = 0;
const check = (name, ok, got) => { console.log((ok ? 'OK    ' : 'ECHEC ') + name + (ok ? '' : '  -> ' + JSON.stringify(got))); if (!ok) failed++; };

check('TV: liste -> option focalisee se distingue de la choisie (fond, barre, sans trait blanc) et la choisie porte une coche',
  listeFocus.apres !== listeFocus.avant && listeFocus.apres !== listeFocus.accent && listeFocus.contour === '0px'
    && listeFocus.coche.indexOf('✓') !== -1, listeFocus);
check('TV: synopsis long -> prend le focus au depart', longAvant.deborde && longAvant.focus.includes('mc-seerr-overview') && longAvant.haut === 0, longAvant);
check('TV: un focus envoye hors de la fenetre y revient (tvfocus.js envoie Haut sur la barre du haut)', longHors === true, longHors);
check('TV: synopsis long -> Bas fait defiler le corps et garde la touche', longBas === true && longApres > 0, { longBas, longApres });
check('TV: synopsis long -> on atteint la fin, puis la touche est rendue a la navigation',
  longFin.bout && longBoutRepris === false, { longFin, longBoutRepris });
check('AUDIT: exclusions -> chaque requete Items porte une bibliotheque autorisee',
  scopedCalls.length > 0 && scopedCalls.every(c => /ParentId=lib[AB]/.test(c)), scopedCalls);
check('AUDIT: exclusions -> les deux bibliotheques sont interrogees pour les genres',
  scopedCalls.some(c => c.includes('GenreIds=') && c.includes('ParentId=libA'))
    && scopedCalls.some(c => c.includes('GenreIds=') && c.includes('ParentId=libB')), scopedCalls);
check('AUDIT: exclusions -> « Parce que » et son film de depart restreints',
  scopedCalls.some(c => c.includes('IsPlayed=true') && c.includes('ParentId=libA'))
    && scopedCalls.some(c => c.includes('Genres=') && c.includes('ParentId=libB')), scopedCalls);
check('CHAINES: toutes les bibliotheques en panne -> la panne est dite',
  /pas pu être chargés|could not be loaded/.test(textePanne) && !/Aucun titre dans ce genre|No titles in this genre/.test(textePanne),
  textePanne.slice(-400));
check('AUDIT: sans bibliotheque publiee, aucune restriction ajoutee',
  unscopedCalls.length > 0 && unscopedCalls.every(c => !c.includes('ParentId=')), unscopedCalls);
check('10 rangees sous les bibliotheques',
  JSON.stringify(result.order) === JSON.stringify(
    ['section0','mc-row','mc-row','mc-row','mc-row','mc-row','mc-row','mc-row','mc-row','mc-row','mc-row','section1','section2','section3']), result.order);
check('titres et ordre corrects', JSON.stringify(result.titles) ===
  JSON.stringify(['Top 10 sur ce serveur','Les plus regardés de tous les temps','Top 10 mondial',
                  'De retour cette semaine','Jamais vu',
                  'Parce que tu as regardé Blade <Runner>',
                  'Par studio','Science-fiction','Comédie','Vide']), result.titles);
check('TOUJOURS: la rangee de tous les temps est remplie',
  result.allTimeCards === 3, result.allTimeCards);
check('plus aucune pastille dans les en-tetes', result.noBadges === 0, result.noBadges);
check('plus de decompte sur les vignettes de studio', result.noTileCounts === 0, result.noTileCounts);
check('rangee de retour remplie', result.returningCards === 2, result.returningCards);
check('rangee jamais vu remplie', result.neverPlayedCards === 3, result.neverPlayedCards);
check('BECAUSE: le titre du film est repris dans le titre de la rangee',
  result.becauseTitle === 'Parce que tu as regardé Blade <Runner>', result.becauseTitle);
check('BECAUSE: la rangee est remplie', result.becauseCards === 5, result.becauseCards);
check('BECAUSE: le film de depart est exclu de sa propre rangee', result.becauseExcludesSeed === true, result);
check('BECAUSE: deux genres au plus dans le filtre', result.becauseGenreCount === 2, result.becauseGenreCount);
check('sections natives conservees par defaut', result.nativeVisible === 4, result.nativeVisible);
check('SWIPE: allowSwipe() de Jellyfin bloque le changement d onglet', result.swipeBlocked, result.stripClasses);
check('classes natives sur la bande', result.stripClasses.includes('scrollX') && result.stripClasses.includes('hiddenScrollX'), result.stripClasses);
check('logo de studio affiche', result.studioLogo === true, result.studioLogo);
check('studio sans logo : repli sur le nom', result.studioFallbackName === 1 && result.studioEscaped === 'Studio <sans logo>', result);
check('rangee de genre remplie', result.genreCards === 6, result.genreCards);
check('genre vide : message explicite', result.genreEmptyMessage === 'Aucun titre dans ce genre.', result.genreEmptyMessage);
check('GENRES: les observateurs des rangees disparues sont relaches',
  observateurs.actifs === observateurs.enAttente, observateurs);
check('chargement differe des genres (3 requetes, pas plus)', genreCallsAtRest === 3, genreCallsAtRest);
check('BECAUSE: la demande ne porte que sur des titres pas encore vus',
  requetesBecause.length === 1 && new URLSearchParams(requetesBecause[0].split('?')[1]).get('IsPlayed') === 'false', requetesBecause);
check('BECAUSE: un episode regarde fait partir la rangee de sa serie (titre, exclusion, deux genres, non vus)',
  becauseSerie.titre === 'Parce que tu as regardé Serie <Test>' && becauseSerie.exclut === 'ser1'
  && becauseSerie.genres === 'Drame|Mystere' && becauseSerie.nonVus === 'false', becauseSerie);
check('BECAUSE: deux requetes, pas plus', becauseCallsAtRest === 2, becauseCallsAtRest);
check('BECAUSE: aucune rangee pour un compte sans historique',
  !freshRows.titles.some(t => t.indexOf('Parce que') === 0), freshRows.titles);
check('BECAUSE: les 9 autres rangees restent intactes', freshRows.titles.length === 9, freshRows.titles.length);
check('BECAUSE: aucun titre de rangee vide', freshRows.blankTitles === 0, freshRows.blankTitles);
check('a11y: chaque rangee pointe son titre', result.labelledBy === true, result.labelledBy);
check('a11y: libelle de carte explicite', result.cardAria === 'Numéro 1 : Film <1> (2020)', result.cardAria);
check('a11y: fleches hors du parcours clavier', result.arrowsHidden === true, result.arrowsHidden);
check('a11y: roles list/listitem', result.listRoles === true, result.listRoles);
check('titre absent non cliquable', result.unavailableIsLink === false, result.unavailableIsLink);

check('ROUTAGE: un film ouvre sa fiche',
  result.movieHref === '#/details?id=id1&serverId=server-1', result.movieHref);
// Regression : une serie est un dossier, mais `#/list?parentId=` n'affichait que la liste
// nue de ses saisons — sans synopsis, sans distribution, sans bouton de lecture.
check('ROUTAGE: une serie ouvre sa fiche, pas la liste de ses saisons',
  result.seriesHref === '#/details?id=r1&serverId=server-1', result.seriesHref);
// Un studio n'est le parent de rien : `parentId` donnait une page vide.
check('ROUTAGE: un studio ouvre une liste filtree par studioId',
  result.studioHref === '#/list?studioId=s1&serverId=server-1', result.studioHref);
// Ce test tient la CAUSE du defaut, pas seulement son symptome. La largeur de
// reference doit etre relevee sur une carte de MEME FORME. « Mes medias » place ses
// vignettes de bibliotheque — au format paysage — avant nos rangees dans le DOM :
// prendre la premiere carte venue gonflait l'affiche de moitie au bureau et la
// DOUBLAIT presque sur telephone, ou Jellyfin serre bien plus les affiches 2:3 que
// les vignettes paysage.
check('MESURE: le piege est bien present dans la page — une carte paysage avant nos rangees',
  result.piegePaysage !== null && result.piegePaysage.present === true, result.piegePaysage);
check('MESURE: la carte paysage est nettement plus large qu une affiche — le piege mord',
  result.piegePaysage.largeur > result.afficheNativePortrait * 1.3,
  [result.piegePaysage.largeur, result.afficheNativePortrait]);
check('MESURE: la reference relevee est une AFFICHE, pas la vignette paysage',
  Math.abs(parseFloat(result.mesuree) - result.afficheNativePortrait) < 0.5,
  [result.mesuree, result.afficheNativePortrait]);
check('PARITE: nos affiches ont la taille exacte d une affiche native',
  JSON.stringify(result.box) === JSON.stringify(result.nativeBox), [result.box, result.nativeBox]);
check('PARITE: le libelle a la taille exacte du libelle natif',
  JSON.stringify(result.textBox) === JSON.stringify(result.nativeTextBox), [result.textBox, result.nativeTextBox]);
check('PARITE: les rangees de genre suivent la meme taille d affiche',
  JSON.stringify(result.genreBox) === JSON.stringify(result.nativeBox), [result.genreBox, result.nativeBox]);
check('PARITE: la forme native est bien celle des rangees d accueil',
  result.shapeClasses === true, result.shapeClasses);
check('STUDIO: vignette au format paysage natif', result.tileIsBackdrop === true, result.tileIsBackdrop);
check('pas de duplication sur mutation', afterMutation === 10, afterMutation);
check('reinjection apres reconstruction', afterRebuild === 10, afterRebuild);
check('PAUSE 12.1: quitter l accueil n echoue plus sur nos bandes, etalons compris',
  pause121.resultat === 'ok' && pause121.notres > 10, pause121);
const extraCalls = callsAfterRebuild.slice(callsBeforeRebuild.length);
check('CACHE: aucun endpoint du plugin (listes non vides) refait apres reconstruction de l accueil',
  extraCalls.every(c => !c.startsWith('MediaCarousel/')), extraCalls);
check('CACHE: aucune requete refaite apres reconstruction, genre sans titre compris',
  extraCalls.length === 0, extraCalls);
check('CACHE: une panne n est pas memorisee, le retour sur l accueil recharge les titres',
  apresPanne.appels > 0 && apresPanne.titres > 0, apresPanne);
check('AFFICHES: rangee posee, ses affiches sont observees sans attendre le reessai de 200 ms',
  poseRapide.observees > 0, poseRapide);
check('SEPARES: une rangee pour les films puis une pour les series, a la suite',
  topSepare.aLaSuite === true && topSepare.melange === false, topSepare);
check('SEPARES: les deux sont des rangees classees', topSepare.classees === 2, topSepare);
check('SEPARES: deux listes demandees, jamais la liste melangee',
  JSON.stringify(topSepare.appels) === JSON.stringify(['MediaCarousel/Top/GlobalMovies', 'MediaCarousel/Top/GlobalSeries']),
  topSepare);
check('MASQUAGE: bibliotheques conservees', hidden.libraryVisible && hidden.libraryDisplayed, hidden);
check('MASQUAGE: 3 sections natives masquees', hidden.nativeHidden === 3, hidden.nativeHidden);
check('MASQUAGE: nos 10 rangees restent visibles', hidden.ourRowsVisible === 10, hidden.ourRowsVisible);
check('MASQUAGE: la rangee d un autre plugin est epargnee', hidden.foreignVisible === true, hidden);

check('THEME: la feuille du theme est bien chargee apres la notre', theme.themeLoadedAfter === true, theme);
check('THEME: aucune respiration a droite — elle fausserait le pourcentage de --cardWidth',
  theme.stripPaddingRight === '0px' && theme.caleDeFin === '""' , theme);
check('SURVOL: l affiche est bien agrandie par le theme', hover.agrandie === true, hover);
check('SURVOL: la carte ne confine pas la peinture, sinon l agrandissement est tranche',
  hover.peintureConfinee === false, hover.confinement);
check('SURVOL: la carte survolee passe devant ses voisines',
  hover.positionnee === true && Number(hover.zIndex) >= 2, hover);
check('SURVOL: les cartes voisines restent au plan par defaut',
  hover.zIndexVoisine === 'auto' || hover.zIndexVoisine === '0', hover);
check('THEME: une carte classee s elargit pour loger son chiffre, malgre le theme',
  theme.carteClassee > theme.carteNative * 1.4, [theme.carteClassee, theme.carteNative]);
check('THEME: l affiche ne deborde jamais de sa carte',
  theme.afficheDeborde === false, theme);
check('LOT B 29: sous ElegantFin sur ordinateur, « Absent de la bibliotheque » est visible au repos',
  theme.absentAuRepos.carteSurvolable && theme.absentAuRepos.opacite === '1' && theme.absentAuRepos.hauteur > 0, theme.absentAuRepos);
check('THEME: la premiere carte s aligne sur celle de la section native',
  theme.bordGauche < 0.5, theme.bordGauche);
check('THEME: sous un theme aussi, nos affiches gardent la taille native',
  theme.cardWidth === theme.nativeCardWidth, [theme.cardWidth, theme.nativeCardWidth]);
check('THEME: meme arrondi que les cartes natives',
  theme.cardRadius === theme.nativeCardRadius, [theme.cardRadius, theme.nativeCardRadius]);
check('THEME: le jeton --sidePadding du theme est adopte',
  Math.abs(parseFloat(theme.stripPadding) - Number(theme.expectedPadding)) < 2, theme);
check('THEME: notre rangee s espace comme une section native',
  theme.rowMarginBottom === theme.nativeRowMargin, [theme.rowMarginBottom, theme.nativeRowMargin]);
check('THEME: aucune de nos regles ne depend de --itemColumnGap',
  zeroGap.readsColumnGapToken === false, zeroGap);
check('THEME: un --sidePadding a zero ne casse pas la bande',
  zeroGap.cardWidth > 0 && zeroGap.stripPadding >= 0, zeroGap);

// Le chiffre est PLEIN et blanc, pose sur un voile degrade. Contour, halo et ombre
// dependaient tous de ce qu'il y avait dessous : ils tenaient sur une affiche sombre et
// lachaient sur une affiche claire. Le voile, lui, fabrique son propre contraste.
check('C1: le chiffre est evide, dans le gris du theme',
  result.rankStroke.indexOf('hsl(') === 0, result.rankStroke);
check('C1: il est a gauche de l affiche et mord dessus',
  result.rankOverlap.aGauche === true && result.rankOverlap.chevauche === true, result.rankOverlap);
check('C2: accent violet par defaut', result.accentDefault === '#775BF4', result.accentDefault);
check('D1: une couleur invalide retombe sur le defaut',
  accent.applied === '#775BF4', accent.applied);
check('D1: aucune declaration injectee dans la feuille',
  !accent.css.includes('body{display:none}') && accent.bodyVisible, accent.css.slice(0, 120));

check('RANG: le chiffre est bien un « 1 »', rank.text === '1', rank.text);
check('RANG: il est dessine en SVG, donc il suit la taille de la carte', rank.isSvg === true, rank);
check('RANG: « 1 » et « 2 » occupent exactement la meme boite', rank.sameWidth === true, rank);
check('RANG: « 10 » est plus large sans etre plus petit',
  rank.tenText === '10' && rank.tenWider && rank.tenSameHeight, rank);
check('RANG: le chiffre reste dans sa carte', rank.withinCard === true, rank);
check('RANG: il commence AVANT l affiche et son pied tombe sur celui de l affiche',
  rank.encartGauche < -20 && Math.abs(rank.encartBas) < 6,
  [rank.encartGauche, rank.encartBas]);
// La hauteur du chiffre est un REGLAGE — `RankNumberScale`, 100 % par defaut : le chiffre
// fait toute la hauteur de l'affiche, la proportion de Netflix. Descendre resserre la
// rangee. L'affiche, elle, ne bouge jamais : seul le chiffre suit.
const pres = (a, b) => Math.abs(a - b) < 0.02;
check('TAILLE: a 100 % l affiche garde la taille des autres', Math.abs(taille100.mesure.affiche - taille100.mesure.temoin) < 0.6, taille100.mesure);
check('TAILLE: a 80 et 120 % l affiche et le chiffre suivent ensemble',
  [[taille80, 0.8], [taille120, 1.2]].every(([t, f]) => pres(t.mesure.affiche / taille100.mesure.affiche, f)
    && pres(t.mesure.chiffre / taille100.mesure.chiffre, f) && t.mesure.dedans),
  [taille100.mesure, taille80.mesure, taille120.mesure]);
check('TAILLE: les autres cartes ne bougent pas', pres(taille80.mesure.temoin / taille100.mesure.temoin, 1), taille80.mesure);
check('TAILLE: une valeur hors bornes est ramenee a 120 %', pres(tailleHors.mesure.affiche / taille100.mesure.affiche, 1.2), tailleHors.mesure);
check('TAILLE: le panneau regle de 70 a 120 %, affiche la valeur et l enregistre',
  tailleCurseur && tailleCurseur.valeur === '80' && tailleCurseur.min === '70' && tailleCurseur.max === '120' && tailleCurseur.pas === '10'
    && tailleCurseur.affichee === '80 %' && tailleCurseur.apres === '90 %' && tailleEnvoyee === 90, { tailleCurseur, tailleEnvoyee });
check('RANG: le chiffre fait la hauteur de l affiche, la valeur par defaut',
  rank.coverage > 0.95 && rank.coverage < 1.05, rank.coverage);
check('RANG: la police du chiffre est posee, jamais heritee',
  rank.declaresFont === true && /sans-serif/.test(rank.fontFamily), rank.fontFamily);
check('RANG: le rang 10, a deux chiffres, garde la meme affiche et la loge dans sa carte',
  rank.dixieme !== null && rank.dixieme.memeAffiche === true
    && rank.dixieme.carteElargie === true && rank.dixieme.afficheDedans === true,
  rank.dixieme);
check('RANG: le chiffre est en frere de l affiche, dans sa propre colonne',
  rank.colonnes === 1, rank.colonnes);

check('ANIM: les rangees entrent en animation', motion.name === 'mc-rise', motion.name);
check('ANIM: chaque rangee entre apres la precedente',
  JSON.stringify(motion.delays) === JSON.stringify(['0ms', '55ms', '110ms', '165ms']), motion.delays);
check('ANIM: seul le chiffre transitionne, et seulement sur sa couleur',
  motion.glyphTransition === 'stroke', motion.glyphTransition);
check('ANIM: prefers-reduced-motion coupe l entree', reduced.animationName === 'none', reduced.animationName);
check('ANIM: prefers-reduced-motion coupe les transitions',
  reduced.glyphTransition === 'none', reduced.glyphTransition);
check('ANIM: sans animation, la rangee reste visible',
  reduced.rowOpacity === '1' && reduced.rowVisible === true, reduced);

check('ORDRE: les rangees suivent la configuration',
  orderedTitles.slice(0, 4).join(' | ')
    === 'Science-fiction | Comédie | Vide | Les plus regardés de tous les temps', orderedTitles);
check('ORDRE: un identifiant inconnu ne casse rien', orderedTitles.length === 10, orderedTitles.length);
check('ORDRE: sans gestion des natives, elles ne bougent pas',
  orderedNative.join(',') === 'section0,mc-row,section1,section2,section3', orderedNative);

check('NATIF: l ordre configure interleave nos rangees et les natives',
  nativeOrder.layout.join(',')
    === 'section1,mc-row,mc-row,section0,mc-row,mc-row,mc-row,mc-row,mc-row,mc-row,mc-row,mc-row,section3,section2',
  nativeOrder.layout);
check('NATIF: la disposition du compte est bien lue',
  nativeOrder.prefsRequested === true, nativeOrder);
check('NATIF: une section absente du compte est ignoree',
  nativeOrder.layout.indexOf('section4') === -1, nativeOrder.layout);
check('NATIF: la rangee d un autre plugin survit au reordonnancement',
  nativeOrder.foreignSurvives === true, nativeOrder);
check('NATIF: un second rendu ne deplace plus rien',
  nativeOrder.movesOnSecondRender === 0, nativeOrder.movesOnSecondRender);
check('VOISIN: la section des bibliotheques n est jamais re-ajoutee',
  nativeOrder.section0Readds === 0, nativeOrder.section0Readds);

check('NATIF: une section en neuvieme position est trouvee',
  deepFirst.indexOf('section8') !== -1, deepFirst);
check('NATIF: une section deplacee garde sa liaison aux donnees',
  binding.liaison === 'function', binding);
check('NATIF: et son chargement est relance',
  binding.relancee === true, binding);
check('NATIF: la valeur heritee « folders » vaut la section des bibliotheques',
  legacyFolders === modernFolders, [legacyFolders, modernFolders]);
check('NATIF: le decalage des interfaces televiseur est rattrape',
  tvLayout.indexOf('section2') < tvLayout.indexOf('mc-row')
    && tvLayout.indexOf('section1') > tvLayout.lastIndexOf('mc-row'),
  tvLayout);

check('PREFS: un seul bouton, sur une rangee du plugin',
  prefs.boutons === 1 && prefs.surNotreRangee === true, prefs);
check('PREFS: rien n est ouvert avant le clic', prefs.panneauAvant === 0, prefs);
check('PREFS: une ligne par rangee ordonnee', ouvert.lignes === 8, ouvert);
check('PREFS: le panneau est une vraie boite de dialogue', ouvert.modal === 'true', ouvert);
check('PREFS: les extremites ne peuvent pas sortir de la liste',
  ouvert.monterDesactive === true && ouvert.descendreDesactive === true, ouvert);
check('PREFS: l enregistrement part en POST sur notre route',
  enregistre.methode === 'POST' && enregistre.route.indexOf('MediaCarousel/UserPreferences') !== -1,
  enregistre);
check('PREFS: la rangee decochee part a false', enregistre.premiereMasquee === false, enregistre);
check('PREFS: l ordre du panneau est celui envoye',
  enregistre.ordre === 'local,global,alltime,returning,neverplayed,because,studios,genres',
  enregistre.ordre);
check('PREFS: couleur et echelle non touchees ne partent pas (D36)',
  enregistre.couleur === undefined && enregistre.echelle === undefined, enregistre);
check('PREFS: le panneau se ferme apres enregistrement', enregistre.ferme === true, enregistre);
check('PREFS: la reinitialisation part en DELETE', reinitialise === 'DELETE', reinitialise);
check('TV: les petits textes de la fenetre de demande font 20 px au moins',
  [tvTailles.episodes, tvTailles.pied].every(v => v >= 20) && [tvTailles.annee, tvTailles.etat].every(v => v === null || v >= 20), tvTailles);
check('TV: une saison verrouillee reste lisible (opacite .8)', /\.layout-tv \.mc-seerr-season\.mc-seerr-season-locked\{opacity:\.8;\}/.test(tvTailles.css));
check('PREFS: en bout de liste, le focus reste sur une fleche de la meme ligne', focusBout.surLaLigne && focusBout.surUneFleche && focusBout.pasLeCorps, focusBout);
check('PREFS: sans autorisation du serveur, aucun bouton', prefsInterdites === 0, prefsInterdites);

check('VISUEL: silhouettes en place avant le chargement differe',
  beforeScroll.skeletons === 6 && beforeScroll.skeletonHidden === 'true', beforeScroll);
check('VISUEL: plus aucune silhouette une fois tout charge', result.skeletonsLeft === 0, result.skeletonsLeft);
check('VISUEL: toutes les images sont marquees pretes',
  styling.imagesTotal > 0 && styling.imagesReady === styling.imagesTotal, styling);
check('VISUEL: une image prete est opaque', styling.readyOpacity === '1', styling.readyOpacity);
check('VISUEL: accroche de defilement posee (proximity est la valeur normalisee de « x »)',
  /^x( proximity)?$/.test(styling.snapType), styling.snapType);
check('CLAIR: fond sombre, aucun mode clair', styling.lightRows === 0, styling.lightRows);
check('TV: le chiffre du rang change de couleur sans fondu',
  chiffreTv.propriete === 'none', chiffreTv);
check('TV : nos affiches et leur etalon prennent la largeur TV de Jellyfin',
  largeurTv.sonde === 200 && largeurTv.cartes.length > 0 && largeurTv.cartes.every(l => l === 200), largeurTv);
check('HORS TV: le chiffre du rang garde son fondu',
  motion.glyphTransition === 'stroke', motion.glyphTransition);
check('CLAIR: fond clair detecte sur les 10 rangees', lightMode.flagged === 10, lightMode.flagged);
check('CLAIR: le contour du chiffre s eclaircit pour tenir sur une page claire',
  lightMode.contourFonce === true, lightMode);
check('CLAIR: sur page claire, seule la teinte change — la geometrie tient',
  lightMode.aucunVoileResiduel === true && lightMode.afficheIntacte === true, lightMode);

check('CSS: la feuille produit bien des regles', styling.ruleCount > 25, styling.ruleCount);
check('CSS: accolades equilibrees', styling.bracesBalanced === true, styling.bracesBalanced);
// Deux regles de taille reviennent, volontairement (LOT B 30 et 31) : la fenetre des saisons et le
// panneau « Mes rangees » sur telephone (max-width:480px), que min() ne suffit pas a mettre en page. Et une
// en hauteur (max-height:500px) : la fenetre de demande sur un telephone a l'horizontale.
check('CSS: points de rupture de comportement (survol, mouvement reduit, contraste, contraste force) et trois de taille (480 px de large deux fois, 500 px de haut)',
  styling.mediaCount === 7, styling.mediaCount);

// Jellyfin RETRECIT ses cartes a certains paliers pour en montrer davantage :
// une echelle strictement croissante n'a plus de sens. Ce qui doit tenir, a chaque
// palier, c'est l'egalite avec la carte native.
for (const [label, pair] of Object.entries(widths)) {
  check('TAILLE (' + label + ') : identique a la carte native',
    Math.abs(pair[0] - pair[1]) < 0.5, pair);
}
check('TAILLE: la carte grandit tout de meme du telephone au televiseur 4K',
  widths.tv4k[0] > widths.phonePortrait[0], [widths.phonePortrait, widths.tv4k]);
check('TAILLE: proportion d affiche 2:3 conservee',
  Math.abs(styling.posterRatio - 1.5) < 0.02, styling.posterRatio);

check('TIZEN: la bande n utilise pas `gap` (absent avant Chromium 84)',
  styling.stripUsesGapProperty === false, styling.stripUsesGapProperty);
check('PARITE: l espacement entre cartes est celui de Jellyfin',
  styling.cardPadding === styling.nativeCardPadding,
  [styling.cardPadding, styling.nativeCardPadding]);
check('AFFICHES: seules les cartes proches de l ecran chargent leur image', differees.chargees > 0 && differees.enAttente > 0, differees);
check('PARITE: les affiches sont des fonds CSS, comme chez Jellyfin',
  styling.postersAreBackgrounds === true, styling.postersAreBackgrounds);
check('TIZEN: le contour de focus tient sur :focus seul',
  styling.hasPlainFocusRule === true, styling.hasPlainFocusRule);
check('TIZEN: le retrait au clic souris est isole dans une regle ecartable',
  styling.focusVisibleOnlyGuard === true, styling.focusVisibleOnlyGuard);

check('COURSE: la mesure a lieu meme si les sections natives arrivent APRES nous',
  coursePerdue.mesuree !== '', coursePerdue);
check('COURSE: course perdue ou gagnee, l affiche fait la meme largeur',
  Math.abs(coursePerdue.affiche - courseGagnee.affiche) < 0.5,
  [coursePerdue.affiche, courseGagnee.affiche]);
check('COURSE: l affiche classee egale la carte native, dans les deux sens',
  Math.abs(coursePerdue.affiche - coursePerdue.native) < 0.5
  && Math.abs(courseGagnee.affiche - courseGagnee.native) < 0.5,
  [coursePerdue.affiche, coursePerdue.native, courseGagnee.affiche, courseGagnee.native]);
check('SONDE: elle n ajoute aucune hauteur a la rangee',
  coursePerdue.hauteurSonde === 0, coursePerdue.hauteurSonde);
check('SONDE: elle n entre pas dans la bande visible, qui garde ses 10 cartes',
  coursePerdue.cartesVisibles === 10 && coursePerdue.sondeHorsBande === true,
  [coursePerdue.cartesVisibles, coursePerdue.sondeHorsBande]);
check('SONDE: elle est retiree de l arbre d accessibilite',
  coursePerdue.sondeMasquee === true, coursePerdue.sondeMasquee);

check('DEBORDEMENT: la bande classee va jusqu au bord affiche, pas au bord du document',
  Math.abs(etroit.finitA - etroit.fenetre) < 4, [etroit.finitA, etroit.fenetre]);
check('DEBORDEMENT: elle montre alors bien plus de cartes',
  etroit.cartesVisibles >= 6, etroit.cartesVisibles);
check('DEBORDEMENT: l affiche garde EXACTEMENT sa taille',
  Math.abs(etroit.affiche - large.affiche) < 0.5, [etroit.affiche, large.affiche]);
check('DEBORDEMENT: la mesure de reference n est pas alteree',
  etroit.mesuree === large.mesuree, [etroit.mesuree, large.mesuree]);
check('DEBORDEMENT: une rangee ORDINAIRE n est pas etendue (ses cartes sont en pourcentage)',
  etroit.bandeOrdinaire !== null && etroit.bandeOrdinaire < etroit.fenetre - 100,
  [etroit.bandeOrdinaire, etroit.fenetre]);
check('DEBORDEMENT: une page normale reste inchangee',
  Math.abs(large.finitA - large.fenetre) < 4 && large.bandeOrdinaire > large.fenetre - 100,
  [large.finitA, large.fenetre, large.bandeOrdinaire]);

check('BASCULE: le compte suivant voit SON classement, pas celui du precedent',
  vuParB.length === 3 && vuParB[0] === 'Dessin anime' && vuParB.join() !== vuParA.join(), [vuParA, vuParB]);
check('BASCULE: ses reglages sont redemandes au serveur, pas repris de la memoire',
  basculeB.reglagesDemandes === 1 && basculeB.classementDemande === 1, basculeB);
check('BASCULE: la couleur personnelle du compte precedent ne le suit pas',
  basculeB.accent.toLowerCase() === '#775bf4', basculeB.accent);
check('CURSEUR: il s ouvre sur la valeur en vigueur, en pourcentage',
  curseurOuvert.valeur === '100' && curseurOuvert.min === '40' && curseurOuvert.max === '100', curseurOuvert);
check('CURSEUR: enregistrer sans y toucher n envoie aucune taille (D36)',
  curseurApres.envoye === undefined, curseurApres);
check('CURSEUR: enregistrer sans y toucher ne change pas la taille du chiffre',
  Math.abs(curseurApres.chiffre - chiffreAvant) < 0.5, [chiffreAvant, curseurApres.chiffre]);
check('FUSION: seule la taille modifiee est envoyee, avec Merge',
  fusionRes.envoye.Merge === true && fusionRes.envoye.RankRowScale === 90
    && fusionRes.envoye.HighlightColor === undefined && fusionRes.envoye.RankNumberScale === undefined
    && fusionRes.envoye.ShowStudioRow === undefined && fusionRes.envoye.RowOrder === undefined, fusionRes.envoye);
check('FUSION: le masquage d une rangee non proposee survit (D35), la couleur et la taille du chiffre aussi (D36)',
  fusionRes.garde.ShowStudioRow === false && fusionRes.garde.HighlightColor === '#123456'
    && fusionRes.garde.RankNumberScale === 60 && fusionRes.garde.RankRowScale === 90, fusionRes.garde);
check('FUSION: une rangee masquee puis recochee part a vrai et n est plus enregistree masquee',
  recocheAvant === false && recocheRes.envoye.ShowLocalRow === true && recocheRes.garde.ShowLocalRow === undefined,
  [recocheAvant, recocheRes]);
check('CONNEXION: un compte connecte apres une minute a bien ses rangees',
  connexionTardive === 3, connexionTardive);
check('CUL-DE-SAC: tout masquer laisse un acces au panneau',
  toutMasque.rangees === 0 && toutMasque.boutons === 1, toutMasque);
check('CUL-DE-SAC: et par lui, les rangees reviennent', rangeesRevenues === 3, rangeesRevenues);
check('BOUCLE: le banc est bien en panne — aucune rangee posee', enBoucle.rangees === 0, enBoucle);
check('BOUCLE: en panne, une entree de secours donne acces au panneau, une seule, et cede la place aux rangees revenues',
  enBoucle.entrees === 1 && enBoucle.entreesApres === 0, enBoucle);
check('BOUCLE: un serveur en echec n est plus relance a chaque mutation (30 en 12 s)',
  enBoucle.appels <= 4, enBoucle);
check('BOUCLE: le meme affichage reessaie quand meme, de plus en plus espace', enBoucle.appels >= 2, enBoucle);
check('BOUCLE: une navigation reessaie aussitot', enBoucle.apresNavigation === 3, enBoucle);
check('BOUCLE: sans navigation, l accueil se remet une fois le serveur retabli', repriseSeule === 3, repriseSeule);
check('NAVIGATION: le panneau se ferme quand on quitte la page', panneauApresNavigation === false, panneauApresNavigation);
check('PANNEAU: il herite de la couleur d accentuation', panneauStyle.accent.toLowerCase() === '#ff0000', panneauStyle);
check('PANNEAU: le bouton Enregistrer porte cette couleur', panneauStyle.fondEnregistrer === 'rgb(255, 0, 0)', panneauStyle);
check('PANNEAU: le bouton qui a le focus est entoure, visible a la telecommande',
  panneauStyle.contourFocus === 'solid', panneauStyle);
check('BARRE: le banc a bien une barre de defilement classique', barreClassique.barre === 15, barreClassique);
check('BARRE: la bande n est pas etiree sous la barre de defilement',
  barreClassique.etiree === '' && barreClassique.pageDeborde === false, barreClassique);
check('DOC: chaque variable du README existe dans le script', variablesFantomes.length === 0, variablesFantomes);
// Depuis la fusion de la ligne 12 dans main (2026-11-22), le README de main est le README principal :
// il porte la documentation et l'exemple de Custom CSS, verifies ici contre le script, et donne le
// catalogue unique (main/manifest.json, Jellyfin choisit la version faite pour lui).
check('DOC: le README donne le catalogue unique',
  readme.includes('https://raw.githubusercontent.com/peterdu1109/MediaCarousel/main/manifest.json'),
  readme.slice(0, 200));
check('DOC: l exemple du README garde les affiches a la taille native',
  Math.abs(exempleApplique.afficheClassee - exempleApplique.afficheNative) < 0.5, exempleApplique);
check('DOC: l exemple du README laisse le chiffre visible',
  exempleApplique.contourAuRepos !== 'none', exempleApplique);

check('SEERR: un bouton sur chaque titre absent qui a un type et un identifiant TMDB',
  seerrVu.boutons === 7, seerrVu.boutons);
check('SEERR: aucun sur un titre de la bibliotheque', seerrVu.surPresent === 0, seerrVu.surPresent);
check('SEERR: aucun sur un classement calcule avant le type de media', seerrVu.ancien === 0, seerrVu.ancien);
check('SEERR: les etats sont lus en un seul lot, POST et JSON',
  JSON.stringify(seerrVu.lots) === '[7]' && seerrVu.json === true, seerrVu);
check('SEERR: les identifiants partent en nombres, comme le serveur les attend',
  seerrVu.identifiantsNumeriques === true, seerrVu.identifiantsNumeriques);
check('SEERR: « Demander » est actif, au violet de Jellyfin Enhanced, avec son icone',
  seerrVu.demander.texte === 'Demander' && seerrVu.demander.inerte === 'false'
    && seerrVu.demander.fond === 'rgb(90, 63, 184)' && /file_download/.test(seerrVu.demander.icone), seerrVu.demander);
check('SEERR: un film en attente l attend, en ambre, sans action',
  seerrVu.filmEnAttente.texte === 'En attente' && seerrVu.filmEnAttente.inerte === 'true'
    && seerrVu.filmEnAttente.fond === 'rgb(180, 83, 9)', seerrVu.filmEnAttente);
check('SEERR: une serie partiellement disponible propose « Demander manquant », en vert, cliquable',
  seerrVu.serieManquante.texte === 'Demander manquant' && seerrVu.serieManquante.inerte === 'false'
    && seerrVu.serieManquante.popup === 'dialog' && seerrVu.serieManquante.fond === 'rgb(53, 122, 80)',
  seerrVu.serieManquante);
check('SEERR: une serie dont tout est demande attend, sans action — plus de « Demander » trompeur',
  seerrVu.serieEnAttente.texte === 'En attente' && seerrVu.serieEnAttente.inerte === 'true'
    && seerrVu.serieEnAttente.popup === null, seerrVu.serieEnAttente);
check('SEERR: une serie annonce le choix des saisons, pas un film',
  seerrVu.serieADemander.popup === 'dialog' && seerrVu.demander.popup === null, [seerrVu.serieADemander, seerrVu.demander]);
check('SEERR: un titre disponible le dit, en vert',
  seerrVu.disponible.texte === 'Disponible' && seerrVu.disponible.fond === 'rgb(21, 128, 61)'
    && seerrVu.disponible.inerte === 'true', seerrVu.disponible);
check('SEERR: un etat illisible masque le bouton plutot que d afficher une erreur',
  seerrVu.illisible.etat === 'loading' && seerrVu.illisible.visible === 'hidden', seerrVu.illisible);
check('SEERR: un lecteur d ecran entend le titre avec le libelle',
  seerrVu.demander.nom === 'Demander : Inception', seerrVu.demander.nom);
check('SEERR: le bouton est pose dans l affiche, sur le voile de Jellyfin Enhanced',
  seerrVu.dansAffiche === true && seerrVu.voile === true, seerrVu);
check('SEERR: sur ordinateur, le bouton n apparait qu au survol, comme chez Jellyfin Enhanced',
  voileAuRepos === '0' && voileAuSurvol === '1', [voileAuRepos, voileAuSurvol]);
check('SEERR: sur un ecran tactile, il est toujours visible', voileTactile === '1', voileTactile);
check('SEERR: la carte garde la hauteur d une carte de la bibliotheque',
  Math.abs(seerrVu.hauteurAbsente - seerrVu.hauteurPresente) < 0.5, [seerrVu.hauteurAbsente, seerrVu.hauteurPresente]);
check('SEERR: la rangee garde sa hauteur, bouton ou pas',
  Math.abs(seerrVu.hauteurRangee - sansSeerrVu.hauteurRangee) < 0.5, [seerrVu.hauteurRangee, sansSeerrVu.hauteurRangee]);
check('SEERR: sans integration configuree, ni bouton ni appel',
  sansSeerrVu.boutons === 0 && sansSeerrVu.appels === 0, sansSeerrVu);
check('SEERR: pendant la demande, le bouton le dit', pendantDemande === 'Demande en cours', pendantDemande);
check('SEERR: un film se demande d un clic, sans fenetre',
  apresDemande.demandes === 1 && apresDemande.corps.MediaType === 'movie' && apresDemande.corps.TmdbId === 27205
    && apresDemande.corps.Seasons === undefined && apresDemande.fenetre === 0, apresDemande);
check('SEERR: apres la demande, le film est « Demande »', apresDemande.texte === 'Demandé', apresDemande.texte);
check('SEERR: le clic ne remonte pas a jellyfin-web et ne navigue pas',
  apresDemande.clicsDocument === 0 && apresDemande.hash === '', apresDemande);
check('SEERR: un bouton qui n agit plus n envoie rien et n ouvre rien',
  demandesInertes.demandes === 1 && demandesInertes.fenetres === 0, demandesInertes);
check('SEERR: au clavier, Entree demande le titre', auClavier.demandes === 1, auClavier);
check('SEERR: et le focus reste sur le bouton, pour la telecommande', auClavier.focus === true, auClavier);
check('SEERR: le focus clavier est entoure', auClavier.anneau.indexOf('rgb(255, 255, 255)') !== -1, auClavier.anneau);
check('SEERR: un compte absent de Seerr le lit sur le bouton, avec l explication',
  refus.inconnu.texte === 'Utilisateur non trouvé' && !!refus.inconnu.titre && refus.inconnu.inerte === 'true', refus);
check('SEERR: ce refus persiste, puisqu un nouvel essai echouerait pareil',
  refus.inconnuEnsuite === 'user-not-found', refus.inconnuEnsuite);
check('SEERR: une panne de Seerr le dit', refus.panne === 'Seerr hors ligne', refus.panne);
check('SEERR: puis rend la main', refus.panneEnsuite === 'request', refus.panneEnsuite);

check('SAISONS: une serie ouvre une vraie boite de dialogue, sans rien demander',
  fenetre.role === 'dialog' && fenetre.modale === 'true' && fenetre.demandes === 0, fenetre);
check('SAISONS: titre et nom de la serie, comme chez Jellyfin Enhanced',
  fenetre.titre === 'Demander une série' && fenetre.sousTitre === 'Stranger Things', fenetre);
check('SAISONS: seules les saisons encore demandables se cochent',
  fenetre.lignes.filter(l => l.active).map(l => l.saison).join(',') === '0,3,4', fenetre.lignes);
check('SAISONS: chaque saison dit son etat',
  fenetre.lignes[1].etat === 'Disponible' && fenetre.lignes[2].etat === 'Demandé'
    && fenetre.lignes[3].etat === 'Non demandé', fenetre.lignes);
check('SAISONS: nom, specials, annee et episodes',
  fenetre.lignes[0].nom === 'Épisodes spéciaux' && fenetre.lignes[2].nom === 'Stranger Things 2'
    && fenetre.lignes[3].nom === 'Saison 3' && fenetre.lignes[3].annee === '2019' && fenetre.lignes[3].episodes === '8 ép.'
    && fenetre.lignes[4].annee === '' && fenetre.lignes[4].episodes === '9 ép.', fenetre.lignes);
check('SAISONS: la fenetre de Jellyfin Enhanced — interrupteurs, titre a la couleur d accent, pastilles en capitales',
  fenetre.interrupteurs && fenetre.titreAccent && fenetre.capitales, fenetre);
check('SAISONS: l en-tete est illustre par l affiche du titre, deja relayee',
  fenetre.fondEntete.indexOf('st.jpg') !== -1, fenetre.fondEntete);
check('SAISONS: sans options avancees proposees, pas de section', fenetre.avancees === 0, fenetre.avancees);
check('EN-TETE 12.1: la fenetre Seerr passe devant l en-tete de jellyfin-web', enTete.seerr === true, enTete);
check('EN-TETE 12.1: le panneau de personnalisation aussi', enTete.preferences === true, enTete);
check('SAISONS: « Tout selectionner » et le bouton des demandes partielles',
  fenetre.tout === true && fenetre.envoyer === 'Demander', fenetre);
check('SAISONS: le focus entre dans la fenetre, sur la premiere case', fenetre.focus === true, fenetre.focus);
check('SAISONS: rien de coche, rien ne part, et la fenetre le dit',
  sansChoix.demandes === 0 && sansChoix.message === 'Sélectionne au moins une saison', sansChoix);
check('SAISONS: « Tout selectionner » laisse les specials de cote', toutCoche === '3,4', toutCoche);
check('SAISONS: la demande part avec les saisons cochees',
  apresSaisons.corps && apresSaisons.corps.MediaType === 'tv' && apresSaisons.corps.TmdbId === 66732
    && apresSaisons.corps.Seasons.join(',') === '3,4', apresSaisons.corps);
check('SAISONS: la fenetre se ferme et le bouton prend l etat rendu par le serveur',
  apresSaisons.etat === 'pending' && apresSaisons.texte === 'En attente' && !apresSaisons.agit, apresSaisons);
check('SAISONS: un message confirme la demande',
  apresSaisons.toast === 'Demandé 2 saison(s) de « Stranger Things »', apresSaisons.toast);
check('SAISONS: le focus revient au bouton de la serie', apresSaisons.focus === true, apresSaisons.focus);
check('SAISONS: Echap ferme, et le focus revient au bouton', echap.fenetre === 0 && echap.focus === true, echap);
check('SAISONS: quitter la page ferme la fenetre', apresNavigation === 0, apresNavigation);
check('SAISONS: sans demandes partielles, les cases montrent ce qui partira, sans se changer',
  serieEntiere.toutes === 0 && serieEntiere.cochees === '3,4' && serieEntiere.tout === false
    && serieEntiere.envoyer === 'Demander', serieEntiere);
check('SAISONS: et la serie part en entier, specials exceptes', serieEntiere.envoye === '3,4', serieEntiere.envoye);
check('SAISONS: un refus s affiche dans la fenetre, qui reste ouverte',
  /^Utilisateur non trouvé /.test(refusDansFenetre.message) && /importer/.test(refusDansFenetre.message)
    && refusDansFenetre.ouverte && refusDansFenetre.rendue, refusDansFenetre);
check('SAISONS: Seerr injoignable a l ouverture, la fenetre le dit et ne propose rien',
  saisonsHorsLigne.envoi === true, saisonsHorsLigne);

check('AVANCEES: la section de Jellyfin Enhanced, ses serveurs tries par nom',
  optionsSerie.titre === 'Options avancées' && optionsSerie.serveurs === 'Sonarr,Sonarr 4K', optionsSerie);
check('AVANCEES: le serveur par defaut des demandes ordinaires est preselectionne, pas celui de la 4K',
  optionsSerie.serveur === 'Sonarr' && optionsSerie.profil === 'HD-1080p'
    && optionsSerie.dossier === '/series (3.98 TB)', optionsSerie);
check('AVANCEES: changer de serveur propose ses propres profils et dossiers',
  apres4k.profil === '7' && apres4k.dossier === '/series-4k', apres4k);
check('AVANCEES: la demande porte le serveur, le profil et le dossier choisis',
  demandeAvancee.ServerId === 0 && demandeAvancee.ProfileId === 6 && demandeAvancee.RootFolder === '/series2'
    && demandeAvancee.Seasons.join(',') === '3,4', demandeAvancee);
check('FICHE: titre, resume, deux liens ouverts hors de la page, rien demande',
  ficheVue.titre === 'Inception' && ficheVue.resume === 'Un voleur entre dans les reves.' && !ficheVue.envoyer
    && ficheVue.demandes === 0 && ficheVue.liens.length === 2
    && ficheVue.liens.every(l => l.cible === '_blank' && l.rel === 'noopener noreferrer'), ficheVue);
check('CONTRASTE: le nombre d episodes d une saison atteint 4,5:1', contrastesFiche.episodes >= 4.5, contrastesFiche);
check('CONTRASTE: la pastille « Demande » d une saison atteint 4,5:1', contrastesFiche.demande >= 4.5, contrastesFiche);
check('CONTRASTE: le survol du bouton Seerr n eclaircit plus le blanc (pas de filter)',
  !/brightness\(1\.12\)/.test(sourceScript), survolFiltre);
check('SAISONS: un repli flex precede la grille (Chromium 56 ignore grid)',
  sourceScript.indexOf("'.mc-seerr-season{display:flex;align-items:center;display:grid;") >= 0, null);
check('CONTRASTE: chaque etat du bouton Seerr atteint 4,5:1 en blanc',
  contrastes.length === 7 && contrastes.every(c => c.rapport >= 4.5), contrastes);
check('FICHE: les liens sont Seerr puis TMDB',
  ficheVue.liens[0].href === 'https://seer.example.org/movie/27205'
    && ficheVue.liens[1].href === 'https://www.themoviedb.org/movie/27205', ficheVue.liens);
check('FICHE: le bouton i porte le nom du titre', /Inception/.test(ficheVue.bouton), ficheVue.bouton);
check('FICHE: la fenetre de demande d une serie n a plus de synopsis hors TV (le bouton i le donne)',
  resumeSerie.texte === '' && resumeSerie.cache === true, resumeSerie);
check('FICHE: sans adresse publique, seul le lien TMDB reste',
  liensSansSeerr.length === 1 && liensSansSeerr[0] === 'Voir sur TMDB', liensSansSeerr);
check('FICHE: une panne de Seerr laisse la fenetre fermable, sans lien',
  fichePanneVue.fermer && fichePanneVue.liens === 0, fichePanneVue);
check('AVANCEES: un film ouvre sa fenetre, sans saisons, pret a partir',
  fenetreFilm.titre === 'Demander un film' && fenetreFilm.saisons === 0 && fenetreFilm.envoiActif
    && fenetreFilm.dossier === '/films (1 TB)', fenetreFilm);
check('AVANCEES: et la demande du film porte ses options',
  demandeFilm.corps.MediaType === 'movie' && demandeFilm.corps.ServerId === 0 && demandeFilm.corps.ProfileId === 4
    && demandeFilm.corps.RootFolder === '/films' && demandeFilm.corps.Seasons === undefined
    && demandeFilm.etat === 'requested', demandeFilm);
check('AVANCEES: options illisibles, la section reste cachee et la demande part sans elles',
  optionsIllisibles.cachee === true && optionsIllisibles.corps.ServerId === undefined, optionsIllisibles);
check('SEERR: plus de 20 titres partent en plusieurs lots',
  JSON.stringify(lotsDecoupes) === '[20,5]', lotsDecoupes);
check('SEERR: un retour sur l accueil montre aussitot l etat connu', etatAuRetour === 'request', etatAuRetour);

check('TV: la carte prend le focus, son lien sort du parcours', tvCartes.carteFocalisee && tvCartes.focusable
  && tvCartes.lienHorsParcours && tvCartes.nom, tvCartes);
check('TV: OK sur une carte ouvre la fiche par le routeur, sans quitter la page',
  okSurCarte === true && routeOk.routes.length === 1 && routeOk.routes[0].indexOf('#/details?id=') === 0
    && routeOk.hash === '', routeOk);
check('TV: police aux chiffres plus hauts, chiffre ramene a la hauteur de l affiche',
  Math.abs(tvCartes.corps - 101.6) < 0.2, tvCartes.corps);
check('BUREAU: chiffre au corps d origine', bureau.corps === 108, bureau.corps);
check('BUREAU: un clic ouvre la fiche par le routeur, un clic modifie garde le lien',
  bureau.simple === true && bureau.modifie === false && bureau.routes.length === 1
    && bureau.routes[0] === bureau.href, bureau);
check('BUREAU: les cartes gardent leur balisage (pas de tabindex)', bureau.pasDeTabindex, bureau);
check('TV: le panneau garde le focus et le pose sur le premier reglage',
  tvPanneau.conteneur && tvPanneau.premier, tvPanneau);
check('TV: le curseur de taille est atteignable a la telecommande', tvCadres.curseurAtteignable, tvCadres);
check('TV: cadre blanc epais sur le reglage choisi, ligne eclairee',
  ['curseur', 'fleche', 'enregistrer'].every(k => tvCadres[k] === 'solid 3px rgb(255, 255, 255)')
    && tvCadres.ligne !== 'rgba(0, 0, 0, 0)', tvCadres);
check('TV: OK coche une case du panneau', okCase === true && caseApres === !tvPanneau.coche, { okCase, caseApres });
check('TV: le bouton d en-tete est masque, une tuile au bout de la rangee ouvre le panneau',
  tvRoue.enTete === 'none' && tvRoue.tuiles === 1 && tvRoue.auBout, tvRoue);
check('TV: Retour ferme le panneau, le focus revient a la tuile',
  retourPanneau === true && apresRetour.panneau === 0 && apresRetour.focus, apresRetour);
check('TV: Retour Samsung rend l etape d historique prise a l ouverture', etapeRendue === true, etapeRendue);
check('ANDROID TV: Retour (retour d historique) ferme le panneau, focus sur la tuile, page gardee',
  etapePrise === true && retourAndroid.panneau === 0 && retourAndroid.focus && retourAndroid.hash === '',
  { etapePrise, retourAndroid });
check('TV: Bas depuis la derniere rangee visite pastilles, curseur, case Masquer puis le pied (aucun saut)',
  descente.slice(-5).join('|') === 'pastille|mc-prefs-scale|mc-prefs-row-scale|mc-prefs-hide|pied:save'
    && descente[nbRangees - 1].indexOf('rangee:') === 0 && descente[nbRangees] === 'pastille', descente);
check('TV: Haut remonte le meme chemin',
  montee.slice(0, 4).join('|') === 'mc-prefs-hide|mc-prefs-row-scale|mc-prefs-scale|pastille' && montee[4].indexOf('rangee:') === 0, montee);
check('TV: Gauche/Droite se deplacent entre pastilles sans en sortir',
  droite.slice(0, nbPastilles - 1).every((v, i) => v === i + 1) && droite[nbPastilles - 1] === nbPastilles - 1 && gaucheIdx === nbPastilles - 2, { droite, gaucheIdx, nbPastilles });
check('TV: OK sur une pastille la choisit (une seule choisie, couleur et accent suivent)',
  pastille.pressee === 'true' && pastille.uneSeule === 1 && pastille.couleur.toLowerCase() === pastille.voulue.toLowerCase()
    && pastille.accent.toLowerCase() === pastille.voulue.toLowerCase(), pastille);
check('TV: Gauche sur le curseur change la taille, le focus reste dessus',
  Number(echelle.apres) === Number(echelle.avant) - 5 && echelle.surCurseur === 'mc-prefs-scale' && echelle.affichee.indexOf(echelle.apres) === 0, echelle);
check('TV: rien ne sort du panneau aux extremites', hautBout.indexOf('rangee:') === 0 && basBout === 'pied:save', { hautBout, basBout });
check('TV: Enregistrer envoie la couleur choisie a la telecommande',
  envoye && envoye.HighlightColor.toLowerCase() === pastille.voulue.toLowerCase(), envoye);
check('TV: la fenetre Seerr garde le focus, OK coche une saison',
  tvFenetre.conteneur && saisonCochee === !tvFenetre.coche, { tvFenetre, saisonCochee });
check('TV: titre absent, la carte prend le focus et OK ouvre la demande',
  tvAbsent.carte && tvAbsent.bouton === '-1' && okAbsent === true, { tvAbsent, okAbsent });
check('TV: Retour ferme la fenetre Seerr sans rien demander, focus rendu a la carte',
  retourSeerr === true && apresRetourSeerr.fenetre === 0 && apresRetourSeerr.focus
    && apresRetourSeerr.demandes === 0, apresRetourSeerr);

check('TV: serie sans demandes partielles, le focus de la fenetre est sur Annuler, pas sur « Demander »',
  !focusEntiere.surEnvoi && focusEntiere.classe === 'mc-seerr-cancel', focusEntiere);
check("TV: un OK maintenu (touche repetee) sur une carte n'ouvre rien",
  toucheRepetee.fenetres === 0 && toucheRepetee.appels === 0, toucheRepetee);

check('TV: OK sur un titre deja demande ouvre la fiche (synopsis, sans lien), sans envoyer ; Retour rend le focus',
  ficheDemandee.fenetre && ficheDemandee.liens === 0 && ficheDemandee.synopsis !== '' && !ficheDemandee.envoyer && ficheDemandee.retour, ficheDemandee);
check("TV: le titre d'une serie long passe sur deux lignes, sans etre coupe ni rogne (fiche)",
  tvLongFiche.titreCoupe === false && tvLongFiche.titreRogne === false, tvLongFiche);
check('TV: un synopsis long ne pousse pas la premiere case hors de la fenetre de demande',
  tvLongDemande.premiereCase !== false && tvLongDemande.envoyerVisible !== false && tvLongDemande.titreRogne === false, tvLongDemande);
check('TV: OK sur un titre partiellement disponible ouvre la fiche, sans envoyer ; Retour rend le focus',
  fichePartielle.fenetre && fichePartielle.liens === 0 && fichePartielle.synopsis !== '' && !fichePartielle.envoyer && fichePartielle.retour, fichePartielle);
check("TV: OK sur un titre disponible n'ouvre rien",
  !ficheDisponible.fenetre, ficheDisponible);
check('TV: une serie a demander s ouvre en deux etapes : synopsis et bouton pour choisir les saisons, sans envoi',
  ficheAvantDemande.fenetre && ficheAvantDemande.suite && !ficheAvantDemande.envoyer && ficheAvantDemande.synopsis !== '' && ficheAvantDemande.liens === 0, ficheAvantDemande);
check('TV: la deuxieme etape montre les saisons sans repeter le synopsis ; Retour rend le focus a la carte',
  etapeSerie.seconde.saisons > 0 && etapeSerie.seconde.synopsis === '' && etapeSerie.seconde.envoyer && etapeSerie.seconde.retour, etapeSerie);
check('TV: OK sur un film a demander ouvre la fiche (synopsis, bouton Demander), sans rien envoyer',
  ficheFilmADemander.fenetre && ficheFilmADemander.suite && !ficheFilmADemander.envoyer && ficheFilmADemander.synopsis !== ''
    && demandesApres === demandesAvant && ficheFilmADemander.retour,
  { ficheFilmADemander, demandesAvant, demandesApres });
check('TV: « Demander » dans la fiche d un film (sans options avancees) envoie la demande et ferme la fenetre',
  envoiFilm.demandes === 1 && envoiFilm.fermee, envoiFilm);
check('AUDIT: le panneau ne propose que les rangees affichees par le serveur',
  rangeesProposees.filter(id => id.indexOf('native:') !== 0).join(',') === 'local', rangeesProposees);
check('AUDIT: enregistrer sans rien masquer n ecrit aucune rangee', enregistreSansRangee.length === 0, enregistreSansRangee);
check('AUDIT: les reglages du serveur se relisent apres le delai du cache',
  /Nouveau titre du serveur/.test(titreApresDelai), titreApresDelai);
// LANGUE — assertions.
check('LANGUE: lang="en", le bouton Seerr, son nom accessible, la fiche et la carte absente',
  enBouton.texte === 'Request' && /^Request: \S/.test(enBouton.nom)
    && enBouton.absent === 'Not in library' && enBouton.fiche === 'Details'
    && /^Details: /.test(enBouton.ficheNom), enBouton);
check('LANGUE: lang="en", la fenetre de demande et son message de saison manquante',
  enFenetre.titre === 'Request a series' && enFenetre.envoyer === 'Request' && enFenetre.annuler === 'Cancel'
    && enFenetre.message === 'Please select at least one season'
    && enFenetre.noms.some(n => /^Season \d+$/.test(n)) && enFenetre.etats.length > 0
    && enFenetre.etats.every(e => ['Not requested', 'Requested', 'Processing', 'Partial', 'Available', 'Blocked'].includes(e))
    && enFenetre.episodes.every(e => / ep\.$/.test(e)), enFenetre);
check('LANGUE: lang="en-GB", l erreur Seerr et son infobulle en anglais',
  enErreur.texte === 'User not found' && /^This account does not exist in Seerr/.test(enErreur.titre), enErreur);
check('LANGUE: une autre langue (de) donne l anglais, fr-CA garde le francais',
  deTexte === 'Request' && frTexte === 'Demander', { deTexte, frTexte });
check('LANGUE: lang="en", le panneau Mes rangees',
  enOuverture.titre === 'Customize my rows' && enOuverture.nom === 'Customize my rows'
    && enPanneau.titre === 'My rows' && enPanneau.boutons.join('|') === 'Save|Reset|Close'
    && enPanneau.etiquettes.join('|') === 'Accent color|Number size|Ranked row size|Hide Jellyfin sections'
    && /^These choices only apply to this account\./.test(enPanneau.indice)
    && enPanneau.rangee === 'Server top' && enPanneau.afficher === 'Show: Server top'
    && enPanneau.monter === 'Move up: Server top', { enOuverture, enPanneau });

// Chaque cle de L10N existe dans les deux langues, et chaque cle employee par le script
// (t('...'), label/hint des etats, etats de saison, ligne du panneau) est definie.
{
  // Les fins de ligne dependent du poste (git autocrlf) : le test ne doit pas en dependre.
  const source = fs.readFileSync(path.join(repo, 'Web', 'media-carousel.js'), 'utf8').split('\r\n').join('\n');
  const debut = source.indexOf('var L10N = {');
  const fin = source.indexOf('\n    };\n', debut) + 7;
  const table = new Function(source.slice(debut, fin) + '; return L10N;')();
  const fr = Object.keys(table.fr), en = Object.keys(table.en);
  const manquantes = fr.filter(k => !(k in table.en)).concat(en.filter(k => !(k in table.fr)));
  const vides = fr.concat(en).filter(k => !table.fr[k] && !table.en[k]);
  const utilisees = new Set();
  for (const m of source.matchAll(/\bt\('([^']+)'/g)) utilisees.add(m[1]);
  for (const m of source.matchAll(/\b(?:label|hint): '((?:state|season)\.[^']+)'/g)) utilisees.add(m[1]);
  for (const m of source.matchAll(/^\s+(?:'[a-z-]+'|[a-z]+): 'season\.([a-z-]+)',?$/gm)) utilisees.add('season.' + m[1]);
  const indefinies = [...utilisees].filter(k => !(k in table.fr) && !/^row\.$/.test(k));
  const placeholders = fr.filter(k => (table.fr[k].match(/\{\d+\}/g) || []).sort().join() !== (table.en[k].match(/\{\d+\}/g) || []).sort().join());
  check('LANGUE: chaque cle existe en francais et en anglais, memes arguments',
    manquantes.length === 0 && vides.length === 0 && placeholders.length === 0 && fr.length > 90, { manquantes, vides, placeholders });
  check('LANGUE: toute cle employee par le script est definie', utilisees.size > 60 && indefinies.length === 0, indefinies);
  // Le francais tutoie partout (decision d'Elie, 2026-11-15) : aucun vouvoiement dans la table.
  const vouvoiement = fr.filter(k => /\b(vous|votre|vos|veuillez)\b/i.test(table.fr[k]));
  check('LANGUE: le francais tutoie partout, aucun « vous » ni « Veuillez »', vouvoiement.length === 0, vouvoiement);
}

check('ACCENT: texte noir sur un accent clair (jaune, cyan, #fe0), blanc sur un accent sombre',
  surAccent['#ffeb3b'].jeton === '#000' && surAccent['#00e5ff'].jeton === '#000' && surAccent['#fe0'].jeton === '#000'
  && surAccent['#775BF4'].jeton === '#fff' && surAccent['#102a43'].jeton === '#fff', surAccent);
check('ACCENT: le bouton Enregistrer lit ce jeton', Object.values(surAccent).every(v => v.regle), surAccent);
// D8 : un seul violet. Les teintes fixes du plugin cedent la place a l'accent choisi.
const teintesFixes = ['#8b5cf6', '#4f46e5', '#7c3aed', '#c084fc', '#3b82f6'].filter(c => prefs.css.toLowerCase().indexOf(c) !== -1);
check('ACCENT: plus de violet ou de bleu fixe dans la fenetre de demande (un seul accent)', teintesFixes.length === 0, teintesFixes);
check('ACCENT: titre, cases cochees et bouton Demander suivent l accent',
  /\.mc-seerr-title\{[^}]*color:var\(--mc-accent-text\)/.test(prefs.css)
  && /\.mc-seerr-toggle:checked\{background:var\(--mc-accent\)/.test(prefs.css)
  && /\.mc-seerr-send,\.mc-seerr-foot \.mc-seerr-next\{[^}]*background:var\(--mc-accent\);[^}]*color:var\(--mc-on-accent\)/.test(prefs.css), 'regles');
// D11 : lisibilite et finitions.
check('D11: un interrupteur eteint est cerne (visible sur le fond de la fenetre)',
  /\.mc-seerr-toggle\{[^}]*box-shadow:inset 0 0 0 2px #94a3b8/.test(prefs.css), 'anneau');
check('D11: contraste force : le titre n est plus un texte transparent, interrupteur et pastilles ont un contour systeme',
  prefs.css.indexOf('text-fill-color:transparent') === -1 && /forced-colors:active[^@]*\.mc-seerr-toggle/.test(prefs.css), 'forced-colors');
check('D11: le panneau Mes rangees a le rayon et le flou de la fenetre de demande',
  /\.mc-prefs\{[^}]*border-radius:16px/.test(prefs.css) && /\.mc-prefs-backdrop\{[^}]*backdrop-filter:blur\(8px\)/.test(prefs.css), 'prefs');
check('EN-TETE: le bouton est a droite de l en-tete, loin du titre, et porte un nom',
  boutonRepos.aDroite && boutonRepos.texte === 'Personnaliser' && boutonRepos.nom === 'Personnaliser mes rangées', boutonRepos);
check('EN-TETE: a la souris, cache au repos, montre au survol de la rangee et au clavier',
  boutonRepos.opacite === 0 && boutonSurvol.opacite > 0.5 && boutonFocus.opacite === 1, [boutonRepos, boutonSurvol, boutonFocus]);
check('EN-TETE: montre, le bouton est blanc plein sur fond sombre',
  boutonSurvol.couleur === 'rgb(255, 255, 255)' && boutonSurvol.opacite === 1, boutonSurvol);
check('EN-TETE: l icone est assez grande pour paraitre aussi blanche que le libelle',
  boutonSurvol.icone > 1.2, boutonSurvol.icone);
check('TV: toutes les rangees masquees, le bouton d en-tete reste affiche et atteignable',
  !!seulAccesTv && seulAccesTv.affiche && seulAccesTv.tabindex === null, seulAccesTv);
check('EN-TETE: au tactile, toujours visible', boutonTactile > 0.5, boutonTactile);
check('D11: la roue des reglages est une icone dessinee, pas un emoji', prefs.roueSvg && !prefs.roueEmoji, { svg: prefs.roueSvg, emoji: prefs.roueEmoji });
check('TV LISTE: le serveur, le profil et le dossier ont une liste a nous ; la liste native est cachee',
  listeAvant.boutons === 3 && listeAvant.natifCache && listeAvant.texte === 'Radarr' && !listeAvant.listeOuverte, listeAvant);
check('TV LISTE: a l ouverture, le focus va a la premiere liste du serveur, pas a Demander',
  listeAvant.focus.indexOf('mc-seerr-choice') !== -1 && listeAvant.focus.indexOf('mc-seerr-send') === -1, listeAvant.focus);
check('TV LISTE: OK deplie la liste (toutes les options, la courante marquee, fond sombre)',
  listeOuverte.options.join('|') === 'Radarr|Radarr 4K' && listeOuverte.choisie.join('|') === 'true|false'
  && listeOuverte.fond !== 'rgba(0, 0, 0, 0)' && listeOuverte.fond !== 'rgb(255, 255, 255)', listeOuverte);
check('TV LISTE: choisir une option change le serveur, ferme la liste et met a jour le profil',
  listeChoix.valeur === '1' && listeChoix.texte === 'Radarr 4K' && listeChoix.fermee && listeChoix.profil === 'Ultra-HD' && listeChoix.profils === 2, listeChoix);
check('TV LISTE: Retour (historique) ferme la liste sans fermer la fenetre', retourListe.fenetre && !retourListe.liste, retourListe);
check('TV LISTE: Retour (touche 10009) ferme la liste, puis la fenetre au suivant', touchesListe.fenetre && !touchesListe.liste && fermeApres, { touchesListe, fermeApres });

check('LOT A 1: TV, genre en tete plein : la tuile Personnaliser reste au bout de la bande, avec son focus, apres le remplissage',
  tuileApresPlein.cartes >= 6 && tuileApresPlein.tuiles === 1 && tuileApresPlein.auBout && tuileApresPlein.focus, tuileApresPlein);
check('LOT A 1: TV, genre en tete vide : la tuile reste (seul acces au panneau) et ouvre le panneau',
  tuileApresVide.vide && tuileApresVide.tuiles === 1 && tuileApresVide.focus && tuileVideOuvre, { tuileApresVide, tuileVideOuvre });
check('LOT A 3: l envoi garde la selection (aria-disabled, pas disabled) et un double OK n envoie qu une demande',
  !lotAEnvoi.desactive && lotAEnvoi.aria === 'true' && lotAEnvoi.focus && lotADemandes === 1, { lotAEnvoi, lotADemandes });
check('LOT A 4: OK maintenu (touche repetee) ne coche ni ne decoche ; l appui initial agit',
  lotARepete1 === false && lotACoche === true && lotARepete2 === true, { lotARepete1, lotACoche, lotARepete2 });
check('LOT A 5: TV, les saisons verrouillees se parcourent (focalisables) sans rien declencher',
  lotAVerrouillees.lignes === 2 && lotAVerrouillees.atteintes === 2 && lotAVerrouillees.focusables
    && lotAVerrouOk === lotAVerrouillees.avant, { lotAVerrouillees, lotAVerrouOk });
check('LOT A 6: sans Seerr, un titre absent est focalisable a la telecommande et OK ne casse rien',
  lotASansSeerrCarte.focus && lotASansSeerrCarte.focusable && lotASansSeerrCarte.tabindex === '0' && lotASansSeerrCarte.bouton === 0
    && lotASansSeerrOk === 0, { lotASansSeerrCarte, lotASansSeerrOk });
check('LOT A 7: TV, des l ouverture le focus est sur Annuler/Fermer (fiche, puis demande) ; les saisons arrivees, il passe au premier reglage',
  lotAFiche === 'mc-seerr-cancel' && lotAOuverture === 'mc-seerr-cancel' && /mc-seerr-toggle/.test(lotAApres),
  { lotAFiche, lotAOuverture, lotAApres });
check('LOT A 7: TV, si l utilisateur a bouge pendant le chargement, le focus ne lui est pas repris', lotBFocus === 'mc-essai-focus', lotBFocus);
check('LOT A 8: la reponse d une demande ne ferme pas la fenetre d un autre titre',
  autreFenetreEtat.fenetres === 1 && autreFenetreEtat.titre === 'Interstellar', autreFenetreEtat);
check('LOT A 19: refus 403 sur un film : libelle « droits ou quota » sur la carte et explication en message temporaire',
  /droits ou quota/i.test(refusFilmEtat.libelle) && /quota est atteint/.test(refusFilmEtat.toast || '') && refusFilmEtat.visible, refusFilmEtat);
check('LOT A 19: refus 403 sur une serie : explication visible dans la fenetre (qui reste ouverte) et en message temporaire',
  /droits ou quota/i.test(refusSerieEtat.message) && /quota est atteint/.test(refusSerieEtat.message)
    && /quota est atteint/.test(refusSerieEtat.toast || '') && refusSerieEtat.visible && refusSerieEtat.ouverte, refusSerieEtat);
check('LOT A 9: Enregistrer en echec : message visible, au-dessus du panneau qui reste ouvert',
  /Enregistrement impossible/.test(prefsEchecSave.texte || '') && prefsEchecSave.visible && prefsEchecSave.opacite === '1'
    && prefsEchecSave.audessus && prefsEchecSave.panneau, prefsEchecSave);
check('LOT A 9: Reinitialiser en echec : message visible, au-dessus du panneau qui reste ouvert',
  /Réinitialisation impossible/.test(prefsEchecReset.texte || '') && prefsEchecReset.visible && prefsEchecReset.opacite === '1'
    && prefsEchecReset.audessus && prefsEchecReset.panneau, prefsEchecReset);
check('LOT B 35: une mutation toutes les 100 ms ne repousse pas le rendu (rangees avant 600 ms)',
  rafaleMesure.posee !== null && rafaleMesure.posee < 600, rafaleMesure);
check('LOT B 37: liste vide du plugin gardee apres reconstruction (pas redemandee)',
  videAvant === 1 && videApresReconstruction === 1, { videAvant, videApresReconstruction });
check('LOT B 37: liste vide du plugin redemandee apres 45 s',
  videApresExpiration === 2, { videApresExpiration });
check('LOT B 37: une panne du plugin n est pas gardee (redemandee a la reconstruction)',
  panneAvant === 1 && panneApres === 2, { panneAvant, panneApres });
check('LOT D 2: /Items vide, rendu sans rangee : le premier essai a bien interroge /Items',
  itemsPremier.items >= 1 && itemsPremier.rangees === 0, itemsPremier);
check('LOT D 2: /Items vide, rendu sans rangee : le reessai redemande /Items',
  itemsReessai > itemsPremier.items, { premier: itemsPremier.items, reessai: itemsReessai });
check('LOT D 1: TV, deux Entree non marques a 50 ms sur une carte : un seul lien ouvert',
  maintenuCarte === 1, maintenuCarte);
check('LOT D 1: TV, un Entree 100 ms apres l ouverture ne ferme pas le panneau (puis il se ferme normalement)',
  maintenuPanneauOuvert === 1 && maintenuPanneauFerme === 0, { maintenuPanneauOuvert, maintenuPanneauFerme });
check('LOT D 1: TV, deux Entree non marques a 50 ms sur la case : une seule bascule',
  maintenuProche === 1, maintenuProche);
check('LOT D 1: TV, deux Entree a 700 ms sur la case : deux bascules',
  maintenuEspace === 2, maintenuEspace);
check('LOT D 1: TV, un Entree 100 ms apres l ouverture de la fenetre de demande ne la ferme pas (puis elle se ferme normalement)',
  maintenuFenetreOuverte === 1 && maintenuFenetreFermee === 0, { maintenuFenetreOuverte, maintenuFenetreFermee });
check('LOT B 36: la serie du dernier episode vu se lit en une requete Ids=, sans ParentId, malgre 3 bibliotheques',
  serieTroisBibs.appels === 1 && serieTroisBibs.parent === 0 && /Serie <Test>/.test(serieTroisBibs.titre || ''), serieTroisBibs);
check('LOT B 33: panne des saisons : texte en rouge, bouton Demander grise',
  saisonsHorsLigne.couleurNote === 'rgb(248, 113, 113)' && saisonsHorsLigne.fondEnvoi === 'rgb(71, 85, 105)', saisonsHorsLigne);
check('LOT B 32: anneau de focus de la fenetre a l accent du compte (rouge), pastille Non demande grise',
  /mc-seerr-toggle/.test(accentMesure.actif) && accentMesure.contour === 'rgb(239, 68, 68)' && accentMesure.largeur === '2px'
    && accentMesure.pastille === 'rgb(148, 163, 184)', accentMesure);
check('LOT B 30: telephone, saisons : fenetre a 96 %, episodes sous le nom, pastille a droite, rien ne deborde',
  saisonsTelMesure.fenetre >= 95 && saisonsTelMesure.episodesSous && saisonsTelMesure.pastilleADroite && !saisonsTelMesure.debordement, saisonsTelMesure);
check('LOT B 31: telephone, Mes rangees : aucun nom tronque, boutons dans le panneau, titre reduit',
  prefsTelMesure.tronques.length === 0 && prefsTelMesure.boutonsDansLePanneau && prefsTelMesure.titre <= 23, prefsTelMesure);
lotEResultats.forEach((mesure) => check(...mesure));
lotFResultats.forEach((mesure) => check(...mesure));
correctifs.forEach((mesure) => check(...mesure));
revue.forEach((mesure) => check(...mesure));
check('TV: la bande glisse vers sa position au lieu d y sauter, sans accroche, et le dernier appel l emporte',
  glissements.tv.aussitot === 0 && glissements.tv.fin === 400 && glissements.tv.apresDeux === 300 && glissements.tv.accroche === 'none', glissements.tv);
check('Ordinateur: le defilement de la bande reste celui du navigateur',
  glissements.bureau.aussitot > 0 && glissements.bureau.accroche !== 'none', glissements.bureau);
check('TV et animations reduites: la bande se place d un coup',
  glissements.calme.aussitot > 0, glissements.calme);
check('aucune erreur js', errors.length === 0, errors);

console.log(failed === 0 ? '\nTous les tests passent.' : '\n' + failed + ' echec(s).');
process.exit(failed === 0 ? 0 : 1);
