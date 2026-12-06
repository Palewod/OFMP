# OSM-derived placement data

`osm-profiles.json` and its generated JavaScript equivalent `osm-profiles-data.js`
are an OSM-derived database under the **Open Database License 1.0 (ODbL-1.0)**.
The same applies to `context-profiles.json` and `context-profiles-data.js`,
which contain building-host, commercial POI, junction and crossing observations.

**© OpenStreetMap contributors.**

- Copyright and attribution: <https://www.openstreetmap.org/copyright>
- License: <https://opendatacommons.org/licenses/odbl/1-0/>
- Full license: <https://opendatacommons.org/licenses/odbl/1-0/index.html>

The `sources` array records five official OSM API URLs and one Overpass endpoint
with its exact query (Paris), bounding boxes, retrieval timestamps and SHA-256
hashes of the original responses. Facility
groups retain their source site and public OSM node identifiers.

Reproduction from the repository root:

```powershell
python scripts/audit/download-scatter-api.py
python scripts/audit/fit-scatter-osm.py
node scripts/audit/validate-scatter-osm.mjs
python scripts/audit/report-scatter-osm.py
```

The download script needs Requests; fitting and reports need Shapely 2.x and Matplotlib. The raw snapshots
are kept under `.desktop-test/scatter-osm-2026-10-31/`. The Paris snapshot came
from `download-scatter-osm.py`, at the larger recorded bounds; to reproduce the
exact study region, use its query in `sources` rather than the smaller API bbox.
A new download will contain
OSM's current data and may differ from the recorded snapshot hashes. The recorded
statistics and data provenance are also in
`.workspace-artifacts/audit-evidence/facilities-scatter-2026-10-31/osm-statistics.json`.

This data notice applies to the OSM-derived database. It does not change the
license of unrelated program code. Mapping completeness differs substantially
between samples: these are empirical placement references, not a census or a
claim of universal facility density.

The context database uses six complete official OSM API XML responses, including
the smaller Paris API snapshot rather than the first model's larger Overpass
query. Its own `sources` records the exact URL, XML bounds, decompressed response
hash and cached-file UTC timestamp. Reproduce it with:

```powershell
python scripts/audit/fit-scatter-context.py
node scripts/audit/validate-scatter-context.mjs
python scripts/audit/report-scatter-context.py
```

The fitting script reads the cached `*.xml.gz` responses from the raw directory
above. The timestamp describes the cached file, not an independently verified
HTTP retrieval time. Context statistics and hash checks are included in this
round's audit evidence.

`bus-profiles.json` and `bus-profiles-data.js` are also OSM-derived databases
under ODbL-1.0, with the attribution above. They distinguish passenger platforms
from vehicle stop positions and retain the original six complete XML hashes.
Reproduce their statistics and road-side validation with:

```powershell
python scripts/audit/fit-scatter-bus.py
node scripts/audit/validate-scatter-bus.mjs
```

Context database version 3 additionally records six official API extracts in
`hostSources`, completing known shopping-centre footprints cut by the original
boxes. Original topology statistics still use `sources`; these additional
extracts train business hosts only. Partial training footprints are excluded,
overlapping hosts are merged by their public OSM identity, and different POIs
inside one building remain distinct. Reproduce these downloads and fitting with:

```powershell
python scripts/audit/download-scatter-hosts.py
python scripts/audit/fit-scatter-context.py
node scripts/audit/validate-scatter-context.mjs
node scripts/audit/validate-host-detail.mjs
```

The extra raw responses and exact URLs/hashes are cached in
`.desktop-test/scatter-hosts-2026-10-31/`. Counts describe mapped observations,
including incomplete indoor mapping, rather than a claim that unmarked venues
have no tenants. Runtime complex-building counts use a Poisson model fitted to
the observed mean of comparable venues; this distribution choice and its measured
output are documented in `docs/facility-scatter-city-2026-10-31.md`. Those are
historical model details; the current generator uses an observed host-occurrence
probability followed by an overdispersed count model, retaining empty hosts and
horizontal venue counts instead of flattening multiple floors into one frontage.

`frontage-profiles.json` and `frontage-profiles-data.js` are OSM-derived data
under the same ODbL-1.0 terms. They contain eligible facade exposure, street-type
counts and normalized source-POI depths, using the twelve context source hashes.
Prepare and fit them after the context database with:

```powershell
python scripts/audit/prepare-scatter-frontages.py
node scripts/audit/fit-scatter-frontages.mjs
node scripts/audit/validate-scatter-frontages.mjs
```

The facade model excludes motorway-like roads, ramps, inaccessible and indoor
paths. It counts pedestrian squares as pedestrian access, and checks whether a
street is hidden behind another building. Sampling frequencies and depth scales
come from the data; the mean-host exposure used to shrink sparse cells is a
statistical modelling choice, documented with the measured results.

Source host/layout observations remain in the database for fitting and audit.
The current generator **does not transfer source modules or source POI point
positions onto target buildings**. `shop-spatial-profiles.json` records fitted
spacing/depth distributions and indoor moments; runtime creates new random
positions from those statistics. Storefront businesses share a statistically
generated frontage plan. Indoor destinations such as cinemas and libraries use
their own measured indoor distributions. Source depths remain in metres.

Context version 4 supports 41 hosted facility kinds. `outdoor-profiles.json` and
its JavaScript equivalent add 11 outdoor kinds using the same six complete API
samples. `road-priority.json` and its JavaScript equivalent contain observed
bus-platform frequency by road class, direction and graph role. All these data
are OSM-derived databases under the same ODbL-1.0 terms. Exact URLs and response
hashes accompany each file. Reproduce the current expansion with:

```powershell
node scripts/audit/select-scatter-categories.mjs
python scripts/audit/fit-scatter-context.py
python scripts/audit/prepare-scatter-frontages.py
node scripts/audit/fit-scatter-frontages.mjs
python scripts/audit/fit-scatter-occurrence.py
node scripts/audit/fit-shop-spatial-statistics.mjs
python scripts/audit/fit-scatter-outdoors.py
python scripts/audit/prepare-scatter-road-priority.py
node scripts/audit/fit-scatter-road-priority.mjs
```

Outdoor intensities use measured pedestrian/street length or usable land area,
with empirical offsets and same-kind spacing. An unobserved context/mode is not
enabled by an invented density. Bus routes additionally apply an explicit design
preference for the best available road skeleton within each connected network;
that preference is identified separately from the measured rates.
