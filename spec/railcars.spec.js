"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const rc = require("../public/scripts/railcars");

// Fake rows in the shape of dbo.[1790GetCarLog] output.
const row = (car, loc) => ({ Num: "1", "Car Num.": car, Mill: "Mill", "Current Loc.": loc, ETA: "1/1/2027" });

test("normalizeLocation tidies spacing and the state, keeps the city's spelling", () => {
  assert.equal(rc.normalizeLocation("  Clovis ,nm "), "Clovis, NM");
  assert.equal(rc.normalizeLocation("McCook,  NE"), "McCook, NE");
  assert.equal(rc.normalizeLocation("Klamath  Falls, OR"), "Klamath Falls, OR");
});

test("normalizeLocation treats blank and unknown as no location", () => {
  for (const v of [null, undefined, "", "  ", "Unknown", "Unknown, UN", "unknown,un", "TBD", "N/A", ", "]) {
    assert.equal(rc.normalizeLocation(v), null, JSON.stringify(v));
  }
});

test("groupByLocation counts cars per city, most first, and keeps unknowns aside", () => {
  const g = rc.groupByLocation([
    row("A 1", "Amarillo, TX"), row("B 2", "Clovis, NM"), row("C 3", "CLOVIS, nm"),
    row("D 4", "Unknown, UN"), row("E 5", "Clovis, NM"), row("F 6", "Belen, NM"),
  ]);
  assert.deepEqual(g.groups.map((x) => [x.location, x.cars.length]),
    [["Clovis, NM", 3], ["Amarillo, TX", 1], ["Belen, NM", 1]]);
  assert.deepEqual(g.unplaced.map((r) => r["Car Num."]), ["D 4"]);
});

test("groupByLocation finds the location column by name", () => {
  assert.equal(rc.locationKey({ "Car Num.": "x", "Current Location": "y" }), "Current Location");
  assert.equal(rc.groupByLocation([{ "Car Num.": "x" }]).unplaced.length, 1);
  assert.deepEqual(rc.groupByLocation([]), { groups: [], unplaced: [] });
});

test("nextPage reloads in place unless ?chain=1", () => {
  for (const q of ["", "?x=1", "?chain=0", "?chain=", "?chain=nope"]) assert.equal(rc.nextPage(q), null, q);
  for (const q of ["?chain=1", "?x=1&chain=true", "?CHAIN=on"]) assert.equal(rc.nextPage(q), "/index.html", q);
});

test("cacheHit keeps positions and recent failures, retries old failures", () => {
  const now = Date.now();
  assert.equal(rc.cacheHit({ lat: 1, lng: 2 }, now), true);
  assert.equal(rc.cacheHit({ failed: now - 1000 }, now), true);
  assert.equal(rc.cacheHit({ failed: now - 8 * 24 * 3600 * 1000 }, now), false);
  assert.equal(rc.cacheHit(undefined, now), false);
});
