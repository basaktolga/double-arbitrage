// Name aliases used to match the same team across Turkish and English books.
import { test } from "node:test";
import assert from "node:assert/strict";
import { looseScore } from "../lib/polymarket.mjs";
import { tokens } from "../lib/names.mjs";

const SAME = [
  ["Fenerbahçe", "Fenerbahce SK"],
  ["Beşiktaş JK", "Besiktas"],
  ["Beşiktaş JK", "Besiktas Istanbul"],
  ["Başakşehir FK", "Istanbul Basaksehir"],
  ["İstanbul Başakşehir", "Basaksehir"],
  ["Man. City", "Manchester City"],
  ["Man. Utd", "Manchester United"],
  ["Atl. Madrid", "Atletico Madrid"],
  ["Atl. Madrid", "Atlético de Madrid"],
  ["Ath. Bilbao", "Athletic Bilbao"],
  ["Wolves", "Wolverhampton Wanderers"],
  ["PSG", "Paris Saint-Germain"],
  ["Bayern München", "Bayern Munich"],
  ["1. FC Köln", "FC Cologne"],
  ["Olympiakos", "Olympiacos Piraeus"],
];
const DIFFERENT = [
  ["Man. City", "Manchester United"],
  ["Atl. Madrid", "Real Madrid"],
  ["Istanbulspor", "Istanbul Basaksehir"],
  ["Fenerbahçe", "Galatasaray"],
];

test("names: Turkish and short spellings match the full name", () => {
  for (const [a, b] of SAME) assert.ok(looseScore(a, b) >= 0.75, `${a} ~ ${b} (${looseScore(a, b)})`);
});

test("names: different teams stay apart", () => {
  for (const [a, b] of DIFFERENT) assert.ok(looseScore(a, b) < 0.75, `${a} !~ ${b} (${looseScore(a, b)})`);
});

test("names: aliases expand to several tokens", () => {
  assert.deepEqual(tokens("PSG"), ["paris", "saint", "germain"]);
  assert.deepEqual(tokens("Beşiktaş JK"), ["besiktas"]);
});
