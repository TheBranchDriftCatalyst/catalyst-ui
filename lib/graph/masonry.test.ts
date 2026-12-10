import { expect, it } from "vitest";
import { packMasonry } from "./masonry";

const short = { id: "short", w: 60, h: 40 };
const tall = { id: "tall", w: 100, h: 90 };
const equal = { id: "equal", w: 80, h: 90 };
const medium = { id: "medium", w: 70, h: 60 };
const blocks = [short, tall, equal, medium];
const spacing = { blockGap: 10, columnGap: 15, leftWidth: 0, rightWidth: 0 };

it("packs tallest blocks first and preserves input order for equal heights", () => {
  expect(packMasonry(blocks, spacing)).toEqual({
    cols: [
      { h: 170, w: 100, blocks: [tall, medium] },
      { h: 150, w: 80, blocks: [equal, short] },
    ],
    height: 160,
  });
  expect(blocks).toEqual([short, tall, equal, medium]);
});

it("includes the side tiers when choosing the number of columns", () => {
  expect(packMasonry(blocks, { ...spacing, leftWidth: 200, rightWidth: 180 })).toEqual({
    cols: [{ h: 320, w: 100, blocks: [tall, equal, medium, short] }],
    height: 310,
  });
});

it("retains a single empty column when the graph has no middle blocks", () => {
  expect(packMasonry([], spacing)).toEqual({
    cols: [{ h: 0, w: 0, blocks: [] }],
    height: -10,
  });
});
