# DomMapa

A local real-estate portal over the public listings of [nehnutelnosti.sk](https://www.nehnutelnosti.sk): the same search and filters, plus a map that shows where every listing is and some extras the original site lacks.

## Run

```sh
npm install
npm run crawl            # first full download (all of Slovakia, ~60k listings, takes a few hours)
npm start                # http://127.0.0.1:8787  (HOST=0.0.0.0 npm start to serve your whole network)
```

Or with make (`make` lists every target):

```sh
make run                 # the portal in the foreground (HOST=0.0.0.0 PORT=8787)
make crawl               # make crawl-newest for the quick one; ARGS="--county ..." passes options
make service-install     # run it as a systemd user service (HOST=, PORT= are baked into the unit)
make status | logs | restart | service-uninstall
```

The service runs from this checkout with the `node` found at install time (nvm's included). It starts at login, or at boot once `loginctl enable-linger $USER` is set. It also does the automatic refresh described below, so no crawl timer is needed.

The portal works while the crawl is still running: listings appear as they are downloaded, and anything you open is fetched live.

Keep the data fresh:

```sh
npm run crawl:newest     # quick: newest listings in every county and category (a few minutes)
npm run crawl            # full: everything again, records price changes, marks removed listings inactive
```

Both can also be started from the ⟳ button in the app. While the server runs it refreshes on its own: a quick crawl every 6 hours, and a full one when the last full crawl is more than 7 days old (`AUTO_REFRESH_HOURS`, `FULL_REFRESH_DAYS`; 0 turns either off).

Crawl scope options: `--county bratislavsky-kraj,trnavsky-kraj`, `--category byty,domy`, `--transaction predaj`, `--no-geocode`, `--concurrency 4`.

## Features

- **Search and filters**: sale and rent; category and subtype; price, price per m², floor area, land area; rooms; county, district, town (autocomplete) and full text; condition, construction, energy class, year built, floor (not ground or top floor); balcony, loggia, terrace, lift, cellar, garage, parking, garden, furnished, pets; agency or private seller; listings added in the last N days; video, 3D tour, floor plan; reduced price only. Every option shows a live count.
- **Map**: every listing pinned with its price, clustered when zoomed out. Pins are coloured by how the price per m² compares with similar listings nearby, or by property type. You can:
  - limit results to the visible map area ("Hľadať pri posune mape"),
  - draw your own area,
  - search within a radius of a point,
  - show a grid of median price per m²,
  - switch to aerial imagery.

  Hovering a card highlights its pin.
- **Detail view**: photo gallery, all parameters, description, a mini map with similar listings nearby, price history, a comparison with the district median (percentile), the advertiser, and a link to the original listing.
- **Improvements over the original site**:
  - deal score and a "best value" sort,
  - price history and a "reduced price" filter,
  - favourites, hidden listings and private notes,
  - side-by-side comparison of up to 4 listings,
  - saved searches that show how many new listings appeared since your last visit,
  - median price statistics per district,
  - shareable URLs for every search,
  - dark mode.

## How it works

- `src/source.js` reads public search and detail pages. It requests them in the Next.js RSC format (`RSC: 1`), which is much smaller than HTML, and parses the embedded data (`src/rsc.js`).
- `src/crawler.js`: the site shows at most 33 pages (~1,000 results) per search. The crawler therefore splits the work by district × category × transaction, then by subtype and price range, until every slice fits.
- About a third of listings have no GPS point because the seller hid the exact location. `src/geocode.js` places those at the street or town via OpenStreetMap Nominatim: at most 1 request per second, every result cached. These listings are shown with a dashed outline and the note "približná poloha" (approximate location).
- Data lives in SQLite (`data/listings.db`, using Node's built-in `node:sqlite`). `src/server.js` serves the JSON API and the frontend (`public/`, plain ES modules + Leaflet).

Data © nehnutelnosti.sk and the advertisers. This is an unofficial personal tool: be gentle with the crawl frequency.
