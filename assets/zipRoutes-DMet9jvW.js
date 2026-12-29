import{a,d,g as n,i,m,s,t}from"./index-GgiwolHm.js";import{buildRoutesPdf as e,t as c}from"./pdfRoutes-BG0ltkOh.js";import{buildTopoSheetPdf as l}from"./topoSheet-a4Lq0GOH.js";var u=n(t(),1),o=`AREA STUDY BUILDER — EVACUATION ROUTES

Contents
  routes/<study>-route-<destination>.gpx   One GPX track per travel mode and option
                                           (road routes plus the cross-country "direct" option),
                                           with compass waypoints for the direct line.
  routes/<study>-route-<destination>.kml   Same routes for Google Earth / My Maps.
  routes/topo-*.pdf                        Topographic route sheet (OpenTopoMap contours + route,
                                           elevation profile, waypoint/turn table) for the best route.
  <study>-routes-<date>.pdf                Printable route cards with turn-by-turn directions.

Using the GPX on a phone (offline-capable)
  • OsmAnd (Android, free): open the .gpx file -> it appears under "My Places > Tracks";
    tap a track and choose Navigate to get turn-by-turn voice guidance offline (download the
    region map first: Menu > Download maps).
  • Organic Maps (iOS/Android, free): open the .gpx -> saved under Bookmarks; download the
    region for offline use.
  • Gaia GPS, Locus Map, Komoot, Garmin Connect / GPS units also import GPX 1.1 tracks.
  • Each track is named like "Car A — 14.7 mi · 24 min · score 78" so you can pick the
    alternative you want.

Using the KML
  • Google Earth (desktop/mobile) or Google My Maps (my.maps) -> Import / Add layer.

Printing
  • Open the PDF: one route card per destination with the options table, hazards and
    turn-by-turn directions for the best option of each travel mode.

Reminder
  Planned routes are estimates from OpenStreetMap data without live traffic, road closures
  or checkpoints. Check current conditions before you travel.
`;async function f(n){let t=new u.default,f=t.folder(`routes`),p=d();for(let d of n.routes?.destinations||[]){if(!(d.results||[]).some(a=>a.ok))continue;let t=`${m(n.name)}-route-${m(d.label)}-${p}`;f.file(`${t}.gpx`,a(n,d)),f.file(`${t}.kml`,i(n,d));let e=s(d);if(e)try{let a=await l(n,d,e.mode,e.alt);f.file(`topo-${t}.pdf`,a.output(`blob`))}catch{}}let r=e(n,n.routes?.destinations||[]);return t.file(c(n),r.output(`blob`)),t.file(`README.txt`,o),t.generateAsync({type:`blob`})}function p(a){return`${m(a.name)}-routes-${d()}.zip`}export{f as buildRoutesZip,p as routesZipFilename};