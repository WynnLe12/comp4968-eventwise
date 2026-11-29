import { useLayoutEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";

const FOCUSABLE =
  'input, select, textarea, button, a[href], [tabindex], [contenteditable="true"]';

const openModals: HTMLElement[] = [];
const background = new Map<HTMLElement, boolean>();

function syncBackground() {
  const active = openModals.at(-1);
  for (const [element, inert] of background) element.inert = inert;
  background.clear();
  if (!active) return;
  for (const element of document.body.children) {
    if (element instanceof HTMLElement && element !== active) {
      background.set(element, element.inert);
      element.inert = true;
    }
  }
}

function tabStops(dialog: HTMLElement) {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(element =>
    element.tabIndex >= 0 && !element.matches(":disabled") && !element.closest("[inert]") &&
    element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible",
  );
}

export function Modal({
  title,
  children,
  onClose,
  footer,
  descriptionId,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  descriptionId?: string;
}) {
  const titleId = useId();
  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const focusCycle = useRef(0);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Move focus into the dialog on open (first field in the body, else the dialog),
  // and give it back to whatever had it when the dialog closes.
  useLayoutEffect(() => {
    const backdrop = backdropRef.current;
    const dialog = dialogRef.current;
    if (!backdrop || !dialog) return;
    const cycle = ++focusCycle.current;
    const previous = previousFocusRef.current ?? document.activeElement as HTMLElement | null;
    previousFocusRef.current = previous;
    openModals.push(backdrop);
    syncBackground();
    const focusBody = () => (tabStops(dialog).find(element => element.closest(".modal-body")) ?? dialog).focus();
    focusBody();

    const keepFocus = (event: FocusEvent) => {
      if (openModals.at(-1) === backdrop && !dialog.contains(event.target as Node)) focusBody();
    };
    const handleKey = (event: KeyboardEvent) => {
      if (openModals.at(-1) !== backdrop || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
      } else if (event.key === "Tab") {
        const stops = tabStops(dialog);
        const index = stops.indexOf(document.activeElement as HTMLElement);
        if (!stops.length || index < 0 || (event.shiftKey ? index === 0 : index === stops.length - 1)) {
          event.preventDefault();
          (stops[event.shiftKey ? stops.length - 1 : 0] ?? dialog).focus();
        }
      }
    };
    document.addEventListener("focusin", keepFocus);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("focusin", keepFocus);
      document.removeEventListener("keydown", handleKey);
      const wasActive = openModals.at(-1) === backdrop;
      openModals.splice(openModals.indexOf(backdrop), 1);
      syncBackground();
      queueMicrotask(() => {
        if (wasActive && cycle === focusCycle.current && !backdrop.isConnected && previous?.isConnected &&
            !previous.closest("[inert]")) previous.focus();
      });
    };
  }, []);

  // Rendered into <body> so modals opened from inside other modals or cards are never clipped.
  return createPortal(
    <div
      className="modal-backdrop"
      ref={backdropRef}
      onMouseDown={(event) => {
        event.stopPropagation();
        if (openModals.at(-1) === backdropRef.current) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && openModals.at(-1) === backdropRef.current && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          closeRef.current();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <div className="eyebrow">EventWise</div>
            <h2 id={titleId}>{title}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
