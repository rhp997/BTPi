/* Rail car map (railcars.html). Reads data/carlog.json (query CarLog, dbo.[1790GetCarLog]) and puts one
   marker per "Current Loc." city on a Google Map, with a count badge when a city holds more than one car.
   The pure helpers at the top are exported for node tests (spec/railcars.spec.js); the browser part
   below them only runs when there is a document. */
(function (root) {
  "use strict";

  var REFRESH_SECONDS = 300;
  var NEXT_PAGE = "/index.html";
  var GEO_CACHE_KEY = "btpi.railcars.geocode.v1";
  var GEO_RETRY_MS = 7 * 24 * 3600 * 1000; // re-try a failed lookup after a week
  var MAX_ZOOM = 8; // don't zoom to street level when every car is in one city
  var UNKNOWN = /^(unknown|unk|tbd|n\/?a|none|-+)?(\s*,\s*(un|unknown|xx|--)?)?$/i;

  /** The row's current-location column, whatever its exact header ("Current Loc." today). */
  function locationKey(row) {
    var keys = Object.keys(row || {});
    for (var i = 0; i < keys.length; i++) if (/current\s*loc/i.test(keys[i])) return keys[i];
    return null;
  }

  /** "  Clovis ,nm " -> "Clovis, NM" (city spelling kept, state upper-cased); blank or "Unknown, UN" -> null. */
  function normalizeLocation(value) {
    if (value === null || value === undefined) return null;
    var s = String(value).replace(/\s+/g, " ").trim();
    if (UNKNOWN.test(s)) return null;
    var parts = s.split(",").map(function (p) { return p.trim(); }).filter(Boolean);
    if (!parts.length) return null;
    var rest = parts.slice(1).map(function (p) { return /^[a-z]{2}$/i.test(p) ? p.toUpperCase() : p; });
    return [parts[0]].concat(rest).join(", ");
  }

  /** Rows -> {groups: [{location, cars}], unplaced: [rows]}; most cars first, then by name. */
  function groupByLocation(rows) {
    var byLoc = {};
    var order = [];
    var unplaced = [];
    (rows || []).forEach(function (row) {
      var key = locationKey(row);
      var loc = key ? normalizeLocation(row[key]) : null;
      if (!loc) { unplaced.push(row); return; }
      var k = loc.toLowerCase(); // "Clovis, NM" and "CLOVIS, NM" are one city; show the first spelling
      if (!byLoc[k]) { byLoc[k] = { location: loc, cars: [] }; order.push(k); }
      byLoc[k].cars.push(row);
    });
    var groups = order.map(function (k) { return byLoc[k]; });
    groups.sort(function (a, b) { return b.cars.length - a.cars.length || a.location.localeCompare(b.location); });
    return { groups: groups, unplaced: unplaced };
  }

  /** Where the page goes when its refresh timer fires: /index.html with ?chain=1 (a kiosk loop, which the
      deployment sets up), otherwise null and the page reloads itself (BisTrack, a browser tab). */
  function nextPage(search) {
    var chain = /[?&]chain=([^&]*)/i.exec(search || "");
    return chain && /^(1|true|yes|on)$/i.test(decodeURIComponent(chain[1])) ? NEXT_PAGE : null;
  }

  /** A cache entry is usable if it has a position, or failed recently enough not to retry yet. */
  function cacheHit(entry, now) {
    if (!entry) return false;
    if (entry.lat !== undefined) return true;
    return now - (entry.failed || 0) < GEO_RETRY_MS;
  }

  var api = {
    locationKey: locationKey, normalizeLocation: normalizeLocation, groupByLocation: groupByLocation,
    nextPage: nextPage, cacheHit: cacheHit, REFRESH_SECONDS: REFRESH_SECONDS,
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof document === "undefined") return;

  /* ---------------------------------------------------------------- browser ---------------------------- */

  function $(id) { return document.getElementById(id); }

  function text(tag, cls, value) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (value !== undefined) el.textContent = value;
    return el;
  }

  function fail(msg, err) {
    console.error(msg, err || "");
    var box = $("rcError");
    box.textContent = msg;
    box.hidden = false;
  }

  function getJSON(url) {
    return fetch(url, { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error(url + " returned " + r.status);
      return r.json();
    });
  }

  function loadMapsScript(cfg) {
    return new Promise(function (resolve, reject) {
      root.__railcarsMapsReady = resolve;
      var s = document.createElement("script");
      s.src = "https://maps.googleapis.com/maps/api/js?key=" + encodeURIComponent(cfg.apiKey) +
        "&v=weekly&loading=async&libraries=marker&callback=__railcarsMapsReady";
      s.async = true;
      s.onerror = function () { reject(new Error("Could not load Google Maps")); };
      root.gm_authFailure = function () { fail("Google Maps refused the API key (check its referrer restrictions)."); };
      document.head.appendChild(s);
    });
  }

  function readCache() {
    try { return JSON.parse(localStorage.getItem(GEO_CACHE_KEY)) || {}; } catch (e) { return {}; }
  }

  function writeCache(cache) {
    try { localStorage.setItem(GEO_CACHE_KEY, JSON.stringify(cache)); } catch (e) { /* private mode: just re-geocode */ }
  }

  /** Geocode each location once; results live in localStorage so a refresh costs no lookups. */
  function geocodeAll(locations) {
    var cache = readCache();
    var now = Date.now();
    var geocoder = null;
    return Promise.all(locations.map(function (loc) {
      if (cacheHit(cache[loc], now)) return Promise.resolve(cache[loc]);
      geocoder = geocoder || new google.maps.Geocoder();
      return geocoder.geocode({ address: loc, region: "us" }).then(function (res) {
        var p = res.results[0].geometry.location;
        cache[loc] = { lat: p.lat(), lng: p.lng() };
        return cache[loc];
      }).catch(function (err) {
        console.warn("Geocode failed for " + loc, err);
        // Remember only "no such place"; quota or network errors are retried on the next load.
        if (err && err.code === "ZERO_RESULTS") cache[loc] = { failed: now };
        return { failed: now };
      });
    })).then(function (points) {
      writeCache(cache);
      return points;
    });
  }

  function markerContent(group) {
    var n = group.cars.length;
    var wrap = text("div", "rc-marker");
    var pin = text("div", "rc-pin");
    if (n > 1) pin.appendChild(text("span", "rc-badge", String(n)));
    wrap.appendChild(pin);
    wrap.appendChild(text("div", "rc-label", group.location));
    return wrap;
  }

  function carLine(row) {
    var bits = [row["Car Num."] || "(no car #)"];
    if (row["Mill"]) bits.push(row["Mill"]);
    if (row["ETA"]) bits.push("ETA " + row["ETA"]);
    return bits.join(" · ");
  }

  function renderList(grouped, placed) {
    var list = $("rcList");
    list.textContent = "";
    var sections = grouped.groups.map(function (g, i) {
      return { title: g.location, cars: g.cars, missing: !placed[i] };
    });
    if (grouped.unplaced.length) sections.push({ title: "Location unknown", cars: grouped.unplaced, missing: true });
    sections.forEach(function (s) {
      var sec = text("section", "rc-group" + (s.missing ? " rc-missing" : ""));
      var h = text("h2", null, s.title);
      h.appendChild(text("span", "rc-count", s.cars.length === 1 ? "1 car" : s.cars.length + " cars"));
      sec.appendChild(h);
      var ul = text("ul");
      s.cars.forEach(function (row) { ul.appendChild(text("li", null, carLine(row))); });
      sec.appendChild(ul);
      list.appendChild(sec);
    });
  }

  function render(rows, heartbeat) {
    var grouped = groupByLocation(rows);
    var total = rows.length;
    $("rcSummary").textContent = total === 0 ? "No rail cars in the log"
      : total + (total === 1 ? " car" : " cars") + " in " + grouped.groups.length +
        (grouped.groups.length === 1 ? " location" : " locations");
    if (heartbeat) $("rcRefreshed").textContent = "Data refreshed on " + heartbeat;

    var map = new google.maps.Map($("rcMap"), {
      center: { lat: 39.5, lng: -98.35 }, zoom: 4, // continental US until the cars are placed
      mapId: root.__railcarsMapId, disableDefaultUI: true, gestureHandling: "cooperative", zoomControl: true,
    });

    return geocodeAll(grouped.groups.map(function (g) { return g.location; })).then(function (points) {
      var bounds = new google.maps.LatLngBounds();
      var placed = points.map(function (p, i) {
        if (p.lat === undefined) return false;
        var g = grouped.groups[i];
        new google.maps.marker.AdvancedMarkerElement({
          map: map, position: p, content: markerContent(g),
          title: g.location + ": " + g.cars.map(function (r) { return r["Car Num."]; }).join(", "),
        });
        bounds.extend(p);
        return true;
      });
      renderList(grouped, placed);
      if (bounds.isEmpty()) return;
      google.maps.event.addListenerOnce(map, "idle", function () {
        if (map.getZoom() > MAX_ZOOM) map.setZoom(MAX_ZOOM);
      });
      map.fitBounds(bounds, 60);
    });
  }

  function scheduleRefresh() {
    var next = nextPage(root.location.search);
    setTimeout(function () {
      if (next) root.location.href = next; else root.location.reload();
    }, REFRESH_SECONDS * 1000);
  }

  function start() {
    scheduleRefresh(); // first, so a failure below still refreshes or moves the kiosk on
    Promise.all([
      getJSON("/maps-config"),
      getJSON("data/carlog.json"),
      getJSON("data/heartbeat.json").catch(function () { return null; }),
    ]).then(function (res) {
      var cfg = res[0];
      if (!cfg || !cfg.apiKey) throw new Error("No Google Maps key: set google_maps.apiKey in config.json.");
      root.__railcarsMapId = cfg.mapId || "DEMO_MAP_ID";
      var hb = res[2] && res[2][0] && res[2][0].DateTimeLastRun;
      return loadMapsScript(cfg).then(function () { return render(res[1] || [], hb); });
    }).catch(function (err) { fail(err.message || String(err), err); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})(typeof window !== "undefined" ? window : globalThis);
