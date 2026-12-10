import { expect, it } from "vitest";
import { fuzzyScore } from "./search";

it("ranks prefix matches ahead of substring and subsequence matches", () => {
  const names = ["data-plane", "metadata", "day-trade", "version"];
  const ranked = names
    .map(name => ({ name, score: fuzzyScore("DATA", name) }))
    .filter(({ score }) => score > -Infinity)
    .sort((left, right) => right.score - left.score)
    .map(({ name }) => name);

  expect(ranked).toEqual(["data-plane", "metadata", "day-trade"]);
});

it("prefers shorter prefixes and contiguous subsequences", () => {
  expect(fuzzyScore("graph", "graph")).toBeGreaterThan(fuzzyScore("graph", "graph-store"));
  expect(fuzzyScore("abc", "ab-x-c")).toBeGreaterThan(fuzzyScore("abc", "a-x-b-c"));
});

it("handles empty queries and fields converted to strings", () => {
  expect(fuzzyScore("", "graph")).toBe(-Infinity);
  expect(fuzzyScore("12", 123)).toBe(fuzzyScore("12", "123"));
});
