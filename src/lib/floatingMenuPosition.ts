/**
 * Where a floating menu (row ⋮ menu, popover…) sits relative to its trigger.
 * Pure so the placement rules are unit-tested: open below the trigger, flip
 * above when there is no room below and more room above, and always stay
 * inside the viewport.
 */

export interface AnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface MenuPosition {
  top: number;
  left: number;
  /** Cap for the menu's own height when the viewport is too short to show it all. */
  maxHeight: number;
  placement: 'below' | 'above';
}

const GAP = 4;
const MARGIN = 8;

export function computeMenuPosition(opts: {
  anchor: AnchorRect;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  align?: 'left' | 'right';
}): MenuPosition {
  const { anchor, menuWidth, menuHeight, viewportWidth, viewportHeight, align = 'right' } = opts;

  const spaceBelow = viewportHeight - anchor.bottom - GAP - MARGIN;
  const spaceAbove = anchor.top - GAP - MARGIN;
  const placement: 'below' | 'above' = menuHeight > spaceBelow && spaceAbove > spaceBelow ? 'above' : 'below';

  const available = Math.max(0, placement === 'below' ? spaceBelow : spaceAbove);
  const height = Math.min(menuHeight, available);
  const top = placement === 'below' ? anchor.bottom + GAP : anchor.top - GAP - height;

  const preferredLeft = align === 'right' ? anchor.right - menuWidth : anchor.left;
  const left = Math.max(MARGIN, Math.min(preferredLeft, viewportWidth - menuWidth - MARGIN));

  return { top: Math.max(MARGIN, top), left, maxHeight: available, placement };
}
