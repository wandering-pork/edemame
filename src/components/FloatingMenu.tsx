import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { computeMenuPosition, type MenuPosition } from '../lib/floatingMenuPosition';

interface FloatingMenuProps {
  /** The element that opened the menu (usually the ⋮ button). */
  anchor: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  width?: number;
  align?: 'left' | 'right';
  className?: string;
  ariaLabel?: string;
  children: React.ReactNode;
}

/**
 * Shared menu/popover surface. It renders in a portal with fixed positioning
 * from the trigger, so an ancestor's `overflow-hidden`/`overflow-auto` can
 * never clip it or hide it behind a sibling layer. It flips above the trigger
 * near the bottom of the screen and closes on outside click, Esc, scroll and
 * resize. Use this for every row action menu and popover instead of an
 * `absolute` panel inside the row.
 */
export const FloatingMenu: React.FC<FloatingMenuProps> = ({
  anchor, open, onClose, width = 208, align = 'right' as const, className = '', ariaLabel, children,
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<MenuPosition | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor) { setPos(null); return; }
    const rect = anchor.getBoundingClientRect();
    setPos(computeMenuPosition({
      anchor: rect,
      menuWidth: width,
      menuHeight: panelRef.current?.scrollHeight ?? 0,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      align,
    }));
  }, [open, anchor, width, align, children]);

  useEffect(() => {
    if (!open) return undefined;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target) || anchor?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
      anchor?.focus();
    };
    const onScroll = (e: Event) => {
      if (panelRef.current?.contains(e.target as Node)) return;
      onClose();
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [open, anchor, onClose]);

  if (!open || !anchor) return null;

  return createPortal(
    <div
      ref={panelRef}
      role="menu"
      aria-label={ariaLabel}
      style={{
        position: 'fixed',
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        width,
        maxHeight: pos?.maxHeight,
        visibility: pos ? 'visible' : 'hidden',
      }}
      className={`z-[70] overflow-y-auto bg-paper-2 dark:bg-plate-card rounded-xl shadow-xl border border-ink/10 dark:border-plate-ink/15 modal-content ${className}`}
    >
      {children}
    </div>,
    document.body,
  );
};

export default FloatingMenu;
