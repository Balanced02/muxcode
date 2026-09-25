// Where the Night shift HUD hangs each agent's tag (DESIGN §6.1 "Agents view styles"): the nearest desk's tag sits lowest on the
// shortest stem, further ones climb until they clear the tags already placed, stems are capped, and no pill leaves the stage.
import { describe, expect, it } from 'vitest';
import { placeTags, type TagInput } from '../../../../../src/renderer/src/components/session/agents/office/tagPlacement';

const tag = (key: string, x: number, depth: number, width = 180, y = 400): TagInput => ({ key, x, y, depth, width, height: 28 });

function boxes(placed: ReturnType<typeof placeTags>, tags: TagInput[]) {
  return tags.map((t) => {
    const p = placed.get(t.key)!;
    return { key: t.key, l: p.left, r: p.left + t.width, t: p.top, b: p.top + t.height };
  });
}

describe('placeTags', () => {
  it('places a lone tag straight above its anchor on the shortest stem', () => {
    const p = placeTags([tag('a', 500, 5)], 1000).get('a')!;
    expect(p).toEqual({ key: 'a', left: 410, top: 400 - 14 - 28, stem: 14 });
  });

  it('never lets two pills overlap (with 8 px / 6 px clearance) in a crowded row', () => {
    const tags = Array.from({ length: 8 }, (_, i) => tag(`t${i}`, 120 + i * 110, 4 + (i % 3), 200));
    const placed = placeTags(tags, 1000);
    const b = boxes(placed, tags);
    for (let i = 0; i < b.length; i++) {
      for (let j = i + 1; j < b.length; j++) {
        const x = b[i]!;
        const y = b[j]!;
        const overlap = x.l < y.r + 8 && y.l < x.r + 8 && x.t < y.b + 6 && y.t < x.b + 6;
        expect(overlap, `${x.key} vs ${y.key}`).toBe(false);
      }
    }
  });

  it('places the nearest desk first, lowest; the far one climbs over it', () => {
    const placed = placeTags([tag('far', 500, 9), tag('near', 520, 3)], 1000);
    expect(placed.get('near')!.stem).toBe(14);
    expect(placed.get('far')!.stem).toBeGreaterThan(14);
    expect(placed.get('far')!.top).toBeLessThan(placed.get('near')!.top);
  });

  it('caps the stem, and then places the pill where it is', () => {
    const tags = Array.from({ length: 30 }, (_, i) => tag(`t${i}`, 500, i));
    const placed = placeTags(tags, 1000, { stemMax: 60 });
    for (const p of placed.values()) expect(p.stem).toBeLessThanOrEqual(60);
  });

  it('keeps pills 8 px inside the stage at either edge', () => {
    const placed = placeTags([tag('left', 10, 3), tag('right', 995, 3, 180, 100)], 1000);
    expect(placed.get('left')!.left).toBe(8);
    expect(placed.get('right')!.left).toBe(1000 - 8 - 180);
  });
});
