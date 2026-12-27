// Small DOM & SVG helpers shared across UI submodules.
import type { ShareAction } from '../types';

export type Attrs = Record<string, string>;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
  attrs?: Attrs,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (attrs) for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/** Icons for the share box, drawn in the text colour. X and LinkedIn are those companies' marks. */
const SHARE_ICONS: Record<ShareAction, { path: string; stroke?: boolean }> = {
  x: {
    path: 'M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z',
  },
  linkedin: {
    path: 'M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z',
  },
  copy: { path: 'M9 9h11v11H9zM5 15H4V4h11v1', stroke: true },
  'copy-text': { path: 'M4 7h16M4 12h16M4 17h10', stroke: true },
  save: { path: 'M12 4v11m0 0l-4-4m4 4l4-4M5 20h14', stroke: true },
  native: { path: 'M12 15V4m0 0L8 8m4-4l4 4M5 13v7h14v-7', stroke: true },
  data: { path: 'M8 5l-5 7 5 7M16 5l5 7-5 7', stroke: true },
};

export function iconSvg(pathD: string, className: string, stroke = true): SVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', pathD);
  if (stroke) {
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.8');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
  } else {
    path.setAttribute('fill', 'currentColor');
  }
  svg.append(path);
  return svg;
}

export function shareIcon(action: ShareAction): SVGElement {
  const icon = SHARE_ICONS[action];
  return iconSvg(icon.path, 'sol-share-icon', Boolean(icon.stroke));
}
