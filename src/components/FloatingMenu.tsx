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

  const measure = () => {
    if (!anchor) return;
    setPos(computeMenuPosition({
      anchor: anchor.getBoundingClientRect(),
      menuWidth: width,
      menuHeight: panelRef.current?.scrollHeight ?? 0,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      align,
    }));
  };

  useLayoutEffect(() => {
    if (!open || !anchor) { setPos(null); return; }
    measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, anchor, width, align, children]);

  useEffect(() => {
    if (!open) return undefined;
    const focusInside = () => !!panelRef.current?.contains(document.activeElement);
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
    // While the user is typing in the menu (e.g. the Assign search box), a phone's on-screen
    // keyboard resizes and scrolls the page. Keep the menu open and re-place it instead.
    const onScroll = (e: Event) => {
      if (panelRef.current?.contains(e.target as Node)) return;
      if (focusInside()) { measure(); return; }
      onClose();
    };
    const onResize = () => {
      if (focusInside()) { measure(); return; }
      onClose();
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, anchor, onClose, width, align]);

  if (!open || !anchor) return null;

  // Until measured the panel is `opacity: 0`, not `visibility: hidden`: browsers refuse to
  // focus an element inside a `visibility: hidden` box, which would break autoFocus children.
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
        opacity: pos ? 1 : 0,
        pointerEvents: pos ? 'auto' : 'none',
      }}
      className={`z-[70] overflow-y-auto bg-paper-2 dark:bg-plate-card rounded-xl shadow-xl border border-ink/10 dark:border-plate-ink/15 modal-content ${className}`}
    >
      {children}
    </div>,
    document.body,
  );
};

export default FloatingMenu;
