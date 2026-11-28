import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';

interface ModalProps {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  size?: 'small' | 'medium' | 'large' | 'drawer' | 'palette';
  className?: string;
  closeLabel?: string;
}

export function Modal({ title, subtitle, children, footer, onClose, size = 'medium', className = '', closeLabel = '关闭对话框' }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const background = document.querySelector<HTMLElement>('.app-shell');
    background?.setAttribute('inert', '');
    const panel = panelRef.current;
    const focusableSelector = 'input:not([disabled]), button:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]';
    const first = panel?.querySelector<HTMLElement>('[data-autofocus]')
      ?? panel?.querySelector<HTMLElement>('input:not([disabled]), button:not([disabled]), select:not([disabled])');
    const focusFrame = requestAnimationFrame(() => first?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
      }
      if (event.key === 'Tab' && panel) {
        const elements = Array.from(panel.querySelectorAll<HTMLElement>(focusableSelector)).filter((element) => element.offsetParent !== null);
        if (!elements.length) return;
        const firstElement = elements[0];
        const lastElement = elements.at(-1)!;
        if (event.shiftKey && document.activeElement === firstElement) {
          event.preventDefault();
          lastElement.focus();
        } else if (!event.shiftKey && document.activeElement === lastElement) {
          event.preventDefault();
          firstElement.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(focusFrame);
      document.removeEventListener('keydown', onKeyDown);
      background?.removeAttribute('inert');
      previous?.focus();
    };
  }, []);
  return createPortal(<div className={`modal-backdrop ${size === 'drawer' ? 'drawer-backdrop' : ''}`} onMouseDown={(event) => {
    if (event.target === event.currentTarget) closeRef.current();
  }}>
    <div ref={panelRef} className={`modal-panel modal-${size} ${className}`} role="dialog" aria-modal="true" aria-labelledby="modal-title" aria-describedby={subtitle ? 'modal-subtitle' : undefined}>
      {size === 'palette' ? <h2 id="modal-title" className="sr-only">{title}</h2> : <header className="modal-heading">
        <div><h2 id="modal-title">{title}</h2>{subtitle && <p id="modal-subtitle">{subtitle}</p>}</div>
        <button className="icon-button" onClick={() => closeRef.current()} aria-label={closeLabel}><Icon name="x" size={18} /></button>
      </header>}
      <div className="modal-body">{children}</div>
      {footer && <footer className="modal-footer">{footer}</footer>}
    </div>
  </div>, document.body);
}
