interface BlockSize {
  w: number;
  h: number;
}

interface MasonryColumn<Block> {
  h: number;
  w: number;
  blocks: Block[];
}

interface MasonrySpacing {
  blockGap: number;
  columnGap: number;
  leftWidth: number;
  rightWidth: number;
}

/** Pack premeasured blocks to approximate a 1.8:1 landscape aspect ratio. */
export function packMasonry<Block extends BlockSize>(
  blocks: readonly Block[],
  { blockGap, columnGap, leftWidth, rightWidth }: MasonrySpacing
): { cols: MasonryColumn<Block>[]; height: number } {
  const sorted = [...blocks].sort((a, b) => b.h - a.h);

  function pack(count: number) {
    const cols = Array.from(
      { length: count },
      (): MasonryColumn<Block> => ({ h: 0, w: 0, blocks: [] })
    );
    for (const block of sorted) {
      const column = cols.reduce((shortest, col) => (col.h < shortest.h ? col : shortest));
      column.blocks.push(block);
      column.h += block.h + blockGap;
      column.w = Math.max(column.w, block.w);
    }
    const midWidth = cols.reduce((sum, col) => sum + col.w, 0) + (count - 1) * columnGap;
    const height = Math.max(...cols.map(col => col.h - blockGap));
    const width = leftWidth + midWidth + rightWidth;
    return { cols, height, score: Math.abs(width / height - 1.8) };
  }

  let best = pack(1);
  for (let count = 2; count <= 4; count++) {
    const candidate = pack(count);
    if (candidate.score < best.score) best = candidate;
  }
  return { cols: best.cols, height: best.height };
}
