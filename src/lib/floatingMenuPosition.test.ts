import { describe, it, expect } from 'vitest';
import { computeMenuPosition } from './floatingMenuPosition';

const viewport = { viewportWidth: 1000, viewportHeight: 800 };

describe('computeMenuPosition', () => {
  it('opens below the trigger when there is room, right-aligned to it', () => {
    const pos = computeMenuPosition({
      anchor: { top: 100, bottom: 124, left: 700, right: 724 },
      menuWidth: 208,
      menuHeight: 300,
      ...viewport,
    });
    expect(pos.placement).toBe('below');
    expect(pos.top).toBe(128);
    expect(pos.left).toBe(724 - 208);
  });

  it('flips above when the trigger is near the bottom of the screen', () => {
    const pos = computeMenuPosition({
      anchor: { top: 740, bottom: 764, left: 700, right: 724 },
      menuWidth: 208,
      menuHeight: 300,
      ...viewport,
    });
    expect(pos.placement).toBe('above');
    expect(pos.top).toBe(740 - 4 - 300);
  });

  it('stays below and caps the height when neither side fits the whole menu but below has more room', () => {
    const pos = computeMenuPosition({
      anchor: { top: 60, bottom: 84, left: 700, right: 724 },
      menuWidth: 208,
      menuHeight: 900,
      ...viewport,
    });
    expect(pos.placement).toBe('below');
    expect(pos.maxHeight).toBeLessThan(900);
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(800);
  });

  it('keeps the menu inside the viewport horizontally', () => {
    const nearLeft = computeMenuPosition({
      anchor: { top: 100, bottom: 124, left: 4, right: 28 },
      menuWidth: 208,
      menuHeight: 200,
      ...viewport,
    });
    expect(nearLeft.left).toBe(8);

    const nearRight = computeMenuPosition({
      anchor: { top: 100, bottom: 124, left: 980, right: 1004 },
      menuWidth: 208,
      menuHeight: 200,
      align: 'left',
      ...viewport,
    });
    expect(nearRight.left).toBe(1000 - 208 - 8);
  });
});
