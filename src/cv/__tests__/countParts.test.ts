import { describe, expect, it } from 'vitest';
import { countPartsFromGray } from '../countParts.ts';

function drawRect(
  data: Uint8Array,
  width: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  value: number,
) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      data[y * width + x] = value;
    }
  }
}

describe('countPartsFromGray end-to-end pipeline', () => {
  it('counts isolated ferrules plus touching pairs and triples on an uneven dark mat', () => {
    const width = 400;
    const height = 300;
    const data = new Uint8Array(width * height);

    // Uneven dark mat gradient (35 -> 95)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        data[y * width + x] = Math.round(35 + (x / width) * 60);
      }
    }

    // 10 isolated 12x8 ferrules
    for (let i = 0; i < 10; i++) {
      const col = i % 5;
      const row = Math.floor(i / 5);
      drawRect(data, width, 40 + col * 65, 35 + row * 50, 12, 8, 220);
    }

    // 2 touching pairs (each 24x8 = 2 parts) -> +4
    drawRect(data, width, 60, 160, 24, 8, 220);
    drawRect(data, width, 160, 160, 24, 8, 220);

    // 1 touching triple (36x8 = 3 parts) -> +3
    drawRect(data, width, 260, 160, 36, 8, 220);

    const res = countPartsFromGray({ width, height, data }, { mode: 'dark-bg', sensitivity: 0 });
    expect(res.count).toBe(17);
    expect(res.warning).toBeUndefined();
  });

  it('counts elongated bolts including an L-shaped touching pair without over-splitting', () => {
    const width = 400;
    const height = 300;
    const data = new Uint8Array(width * height);
    data.fill(45);

    // 10 isolated 22x4 bolts
    for (let i = 0; i < 10; i++) {
      const col = i % 5;
      const row = Math.floor(i / 5);
      drawRect(data, width, 35 + col * 70, 40 + row * 55, 22, 4, 215);
    }

    // 2 bolts touching in an L-shape (22x4 + 4x22 overlapping at 4x4 corner)
    drawRect(data, width, 120, 180, 22, 4, 215);
    drawRect(data, width, 120, 180, 4, 22, 215);

    const res = countPartsFromGray({ width, height, data }, { mode: 'dark-bg', sensitivity: 0 });
    expect(res.count).toBe(12);
  });

  it('ignores hundreds of tiny mat-grain noise specks without miscalibrating A1', () => {
    const width = 400;
    const height = 300;
    const data = new Uint8Array(width * height).fill(35);

    // 120 tiny 4x4 noise specks (outnumbering real parts 10:1)
    for (let i = 0; i < 120; i++) {
      const x = 8 + (i % 24) * 16;
      const y = 8 + Math.floor(i / 24) * 14;
      drawRect(data, width, x, y, 4, 4, 180);
    }

    // 12 real parts (22x14 = 308px each)
    for (let i = 0; i < 12; i++) {
      const col = i % 4;
      const row = Math.floor(i / 4);
      drawRect(data, width, 40 + col * 85, 110 + row * 55, 22, 14, 225);
    }

    const res = countPartsFromGray({ width, height, data }, { mode: 'dark-bg', sensitivity: 0 });
    expect(res.count).toBe(12);
  });

  it('handles noisy ribbed foam mat with iPhone-like grain without false positives', () => {
    const width = 600;
    const height = 900;
    const data = new Uint8Array(width * height);

    // Deterministic pseudo-random ribbed dark mat (mean 80..130, strong ridges + grain std ~25)
    let seed = 42;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) - 0.5;
    };

    for (let y = 0; y < height; y++) {
      const base = 130 - (y / height) * 50; // brighter top, darker shadowed bottom
      const ridge = Math.sin(y * 0.65) * 18; // horizontal foam ridges
      for (let x = 0; x < width; x++) {
        const grain = rand() * 55;
        const v = Math.max(0, Math.min(255, Math.round(base + ridge + grain)));
        data[y * width + x] = v;
      }
    }

    // 20 isolated ferrules (20x14) + 5 touching pairs (40x14) = 30 real parts
    for (let i = 0; i < 20; i++) {
      const col = i % 5;
      const row = Math.floor(i / 5);
      drawRect(data, width, 90 + col * 90, 150 + row * 90, 20, 14, 230);
    }
    for (let i = 0; i < 5; i++) {
      drawRect(data, width, 90 + i * 95, 560, 40, 14, 230);
    }

    const res = countPartsFromGray({ width, height, data }, { mode: 'dark-bg', sensitivity: 0 });
    expect(res.count).toBeGreaterThanOrEqual(29);
    expect(res.count).toBeLessThanOrEqual(31);
  });

  it('never lets two giant merged clumps hijack single-part area A1', () => {
    const width = 440;
    const height = 340;
    const data = new Uint8Array(width * height).fill(50);

    // 24 isolated 14x10 parts (area ~140 each)
    for (let i = 0; i < 24; i++) {
      const col = i % 6;
      const row = Math.floor(i / 6);
      drawRect(data, width, 30 + col * 62, 30 + row * 42, 14, 10, 225);
    }

    // 2 huge merged clumps, each 10x single part area (70x20 = 1400px each) -> +20
    drawRect(data, width, 60, 225, 70, 20, 225);
    drawRect(data, width, 220, 225, 70, 20, 225);

    const res = countPartsFromGray({ width, height, data }, { mode: 'dark-bg', sensitivity: 0 });
    expect(res.count).toBeGreaterThanOrEqual(42);
    expect(res.count).toBeLessThanOrEqual(46);
  });

  it('stays consistent across perspective size gradient and strong glare tilt', () => {
    const width = 400;
    const height = 360;
    const data = new Uint8Array(width * height);

    // Strong glare at top (145) tapering to dark shadow at bottom (45)
    for (let y = 0; y < height; y++) {
      const bg = Math.round(145 - (y / height) * 100);
      for (let x = 0; x < width; x++) data[y * width + x] = bg;
    }

    // 4 rows x 5 cols = 20 isolated parts whose size grows from top (12x8) to bottom (16x10)
    for (let row = 0; row < 4; row++) {
      const pw = 12 + row;
      const ph = 8 + Math.floor(row * 0.7);
      for (let col = 0; col < 5; col++) {
        drawRect(data, width, 45 + col * 68, 45 + row * 72, pw, ph, 240);
      }
    }

    const res = countPartsFromGray({ width, height, data }, { mode: 'dark-bg', sensitivity: 0 });
    expect(res.count).toBe(20);
  });

  it('survives 1500 tiny sparkles AND two giant merged clumps simultaneously', () => {
    const width = 500;
    const height = 400;
    const data = new Uint8Array(width * height).fill(45);

    // 400 tiny 3x3 sparkles (bright specks all over the mat)
    for (let i = 0; i < 400; i++) {
      const x = 6 + (i % 40) * 12;
      const y = 6 + Math.floor(i / 40) * 10;
      drawRect(data, width, x, y, 3, 3, 185);
    }

    // 25 isolated 16x12 real parts (area ~192)
    for (let i = 0; i < 25; i++) {
      const col = i % 5;
      const row = Math.floor(i / 5);
      drawRect(data, width, 60 + col * 78, 125 + row * 38, 16, 12, 240);
    }

    // 2 giant 8-part clumps (area ~1536 each) -> +16
    drawRect(data, width, 90, 330, 64, 24, 240);
    drawRect(data, width, 270, 330, 64, 24, 240);

    const res = countPartsFromGray({ width, height, data }, { mode: 'dark-bg', sensitivity: 0 });
    expect(res.count).toBeGreaterThanOrEqual(39);
    expect(res.count).toBeLessThanOrEqual(43);
  });

  it('counts a dense wall-to-wall 200-part center pile without eroding center parts', () => {
    const width = 600;
    const height = 800;
    const data = new Uint8Array(width * height);

    // Uneven mat gradient (brighter top-left, darker bottom-right)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        data[y * width + x] = Math.round(110 - (y / height) * 45 - (x / width) * 15);
      }
    }

    // Dense 14x14 grid of 196 parts tightly packed in the center (covering >65% of center tiles!)
    // Each part is 14x10 with only 4px gap so multiple consecutive 56px tiles are heavily packed
    for (let row = 0; row < 14; row++) {
      for (let col = 0; col < 14; col++) {
        drawRect(data, width, 170 + col * 19, 260 + row * 16, 14, 10, 225);
      }
    }

    const res = countPartsFromGray({ width, height, data }, { mode: 'dark-bg', sensitivity: 0 });
    expect(res.count).toBeGreaterThanOrEqual(192);
    expect(res.count).toBeLessThanOrEqual(200);
  });

  it('returns 0 with a warning on an empty low-contrast frame', () => {
    const width = 200;
    const height = 150;
    const data = new Uint8Array(width * height).fill(50);

    const res = countPartsFromGray({ width, height, data }, { mode: 'dark-bg', sensitivity: 0 });
    expect(res.count).toBe(0);
    expect(res.warning).toBeTruthy();
  });
});
