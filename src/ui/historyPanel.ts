// Local multi-run history panel and GPS accuracy histogram.
import { summarizeHistory, type RunRecord } from '../history';
import { t } from '../i18n';
import { units } from '../units';
import { el } from './dom';
import { formatDist, formatKm } from './format';

export interface HistoryPanelHandle {
  el: HTMLElement;
  render(show: boolean, runs: RunRecord[]): void;
  renderStaticCopy(): void;
}

export function createHistoryPanel(onClear: () => void): HistoryPanelHandle {
  const historyEl = el('section', 'sol-history', undefined, { hidden: '' });
  const historyHead = el('div', 'sol-history-head');
  const historyTitle = el('span', 'sol-history-title');
  const historyMeta = el('span', 'sol-history-meta', '');
  const historyClear = el('button', 'sol-link sol-history-clear', undefined, { type: 'button' });
  historyClear.addEventListener('click', onClear);
  historyHead.append(historyTitle, historyMeta, historyClear);
  const historyBody = el('div', 'sol-history-body');
  historyEl.append(historyHead, historyBody);

  let lastShow = false;
  let lastRuns: RunRecord[] = [];

  function render(show: boolean, runs: RunRecord[]): void {
    lastShow = show;
    lastRuns = runs;
    const visible = show && runs.length >= 1;
    historyEl.hidden = !visible;
    if (!visible) return;
    const s = t();
    const u = units();
    const sum = summarizeHistory(runs, u);
    historyTitle.textContent = s.historyTitle(sum.totalRuns);
    historyEl.setAttribute('aria-label', sum.gpsRuns >= 2 ? s.historyAria(sum.gpsRuns) : s.historyTitle(sum.totalRuns));
    if (sum.gpsRuns >= 2 && sum.medianKm !== null && sum.bestKm !== null) {
      historyMeta.textContent = s.historyMedianBest(formatDist(sum.medianKm), formatDist(sum.bestKm), u);
      const maxCount = Math.max(1, ...sum.bins.map((b) => b.count));
      const bars = el('div', 'sol-hist-bars', undefined, {
        role: 'img',
        'aria-label': s.historyAria(sum.gpsRuns),
      });
      for (const bin of sum.bins) {
        const col = el('div', 'sol-hist-col', undefined, {
          title: s.historyBinTitle(bin.count, bin.label, u),
        });
        const countEl = el('span', 'sol-hist-count', bin.count > 0 ? String(bin.count) : '');
        const barWrap = el('div', 'sol-hist-track');
        const bar = el('div', 'sol-hist-bar');
        bar.style.height = bin.count > 0 ? `${Math.max(18, Math.round((bin.count / maxCount) * 100))}%` : '0%';
        barWrap.append(bar);
        const labelEl = el('span', 'sol-hist-label', bin.label);
        col.append(countEl, barWrap, labelEl);
        bars.append(col);
      }
      historyBody.replaceChildren(bars);
    } else {
      historyMeta.textContent = '';
      const chips = el('div', 'sol-hist-chips');
      for (const r of runs.slice(-5).reverse()) {
        const chip = el('span', 'sol-hist-chip', `${r.city} ±${formatKm(r.radiusKm)} ${u}`);
        chips.append(chip);
      }
      const hint = el('p', 'sol-hist-hint', s.historyHint);
      historyBody.replaceChildren(chips, hint);
    }
  }

  function renderStaticCopy(): void {
    historyClear.textContent = t().historyClear;
    render(lastShow, lastRuns);
  }

  return { el: historyEl, render, renderStaticCopy };
}
