import { addCityComparison } from './cityComparison';
import { cityLabel } from './i18n';
import type { Estimate, PingResult } from './types';
import { haversineKm } from './geo';
import { estimate, estimateWithoutCityBonus } from './estimator';

export function mountDach(root: HTMLElement, read: () => { results: PingResult[], estimate: Estimate } | null, reference: Parameters<typeof addCityComparison>[2], neutral: boolean) {
  const header = root.querySelector('.sol-brand')?.parentElement;
  if (!header) return;
  const css = document.createElement('style');
  css.textContent = `
  #regional-open,#regional-dialog button{pointer-events:auto;cursor:pointer;border:1px solid #637990;border-radius:6px;padding:7px 11px;background:#1a3449;color:#b8e4ff;font:600 13px system-ui}
  #regional-open{margin-top:7px;align-self:flex-start;position:relative;z-index:3}
  #regional-dialog{box-sizing:border-box;color:#edf4fc;background:#101b27;width:min(670px,96vw);max-height:90dvh;overflow:auto;border:1px solid #45586b;border-radius:15px;padding:0 20px 20px;font:15px/1.5 system-ui;pointer-events:auto;color-scheme:dark;overscroll-behavior:contain}
  #regional-dialog::backdrop{background:#030912ad}
  #regional-dialog .line{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid #34465a}
  #regional-dialog h2{margin:0;font:600 20px system-ui}
  #regional-dialog .top{position:sticky;top:0;background:#101b27;z-index:1}
  #regional-dialog p{color:#c1cedc;margin:10px 0}
  #regional-dialog h3{margin:20px 0 6px;font-size:16px;color:#99e3d6}
  #regional-dialog summary{cursor:pointer;padding:14px 0;color:#9ad5ff}
  #regional-dialog iframe{display:block;width:100%;height:62dvh;border:0}
  #regional-dialog button:disabled{opacity:.55}
  #regional-dialog label{display:block;margin:10px 0}
  #regional-dialog input{box-sizing:border-box;display:block;width:100%;font:inherit;margin:5px 0;color:#e2eef8;background:#0a1320;border:1px solid #546d82;border-radius:6px;padding:8px}
  #regional-dialog output{white-space:pre-line;margin-top:12px;display:block;color:#a6eada}
  @media(max-width:600px){#regional-open{margin:3px 0;padding:5px 8px}#regional-dialog{padding:0 12px 12px}}
  `;
  document.head.append(css);
  const open = document.createElement('button');
  open.id = 'regional-open';
  open.type = 'button';
  open.textContent = 'DACH & Diagnose';
  open.setAttribute('aria-haspopup','dialog');
  header.append(open);
  const box = document.createElement('dialog');
  box.id = 'regional-dialog';
  box.setAttribute('aria-labelledby','regional-title');
  box.innerHTML = `
    <div class="line top"><h2 id="regional-title">DACH &amp; Diagnose</h2><button type="button" autofocus>Schließen</button></div>
    <h3>Deine Messung</h3><div id="regional-data"></div>
    <details><summary>Österreich · 16 Kandidaten und Simulationen</summary>
    <p>Die Kandidaten sind für echte Messungen noch gesperrt. Exoscale Wien ist bereits im bestehenden Messnetz.</p>
    </details>`;
  addCityComparison(box,read,reference);
  document.body.append(box);
  box.querySelector('button')!.onclick = () => box.close();
  const details = box.querySelector('details')!;
  details.ontoggle = () => {
    if (!details.open || details.querySelector('iframe')) return;
    const frame = document.createElement('iframe');
    frame.title = 'Österreich im Vergleich';
    frame.src = './at.html?embedded';
    details.append(frame);
  };
  open.onclick = () => {
    const data = box.querySelector<HTMLElement>('#regional-data')!;
    const current = read();
    data.replaceChildren();
    const paragraph = (msg:string) => {
      const p = document.createElement('p');
      p.textContent = msg;
      data.append(p);
    };
    paragraph(neutral ? 'Aktiv: Deutschland-Test ohne Siedlungsbonus.' : 'Aktiv: DACH mit Siedlungsbonus.');
    if (!current) paragraph('Starte die Standortmessung auf der Weltkarte und öffne diesen Bereich nach Abschluss erneut. Hier erscheinen deine DACH-Laufzeiten und der Einfluss der österreichischen Ziele.');
    else {
      const fit = neutral ? estimateWithoutCityBonus : estimate;
      const alternate = (neutral ? estimate : estimateWithoutCityBonus)(current.results);
      const gps = reference();
      const normalPin = neutral ? alternate.center : current.estimate.center;
      const trialPin = neutral ? current.estimate.center : alternate.center;
      paragraph('Gleiche Laufzeiten, zwei Modelle. Abstand der Pins: '+haversineKm(normalPin,trialPin).toFixed(1)+' km.');
      for (const [label,pin] of [['Standard',normalPin],['Ohne Siedlungsbonus',trialPin]] as const) {
        paragraph(label+' · '+pin.lat.toFixed(3)+'°, '+pin.lon.toFixed(3)+'°'+
          (gps ? ' · '+haversineKm(pin,gps).toFixed(1)+' km zum Gerätestandort' : ''));
      }
      if (!gps) paragraph('Mit „Mit GPS prüfen“ auf der Karte kannst du beide Abweichungen lokal vergleichen.');
      const names: Record<string,string> = {Germany:'DE',Austria:'AT',Switzerland:'CH'};
      const rows = current.results.filter(r=>names[r.anchor.country]).sort((a,b)=>a.rttMs-b.rttMs);
      paragraph(rows.filter(r=>r.anchor.country==='Germany').length+' Ziele in Deutschland · '+rows.length+' DACH-Ziele von '+current.results.length+' Antworten');
      for (const r of rows) {
        const line = document.createElement('div');
        line.className = 'line';
        const ms = document.createElement('strong');
        ms.textContent = r.rttMs.toFixed(1)+' ms';
        line.append(names[r.anchor.country]+' · '+cityLabel(r.anchor.city)+' · '+(r.anchor.provider ?? r.anchor.id),ms);
        data.append(line);
      }
      const rest = current.results.filter(r=>r.anchor.country!=='Austria');
      if (rest.length === current.results.length) paragraph('Keine Antwort aus Österreich.');
      else if (rest.length>=4) {
        const delta = haversineKm(current.estimate.center,fit(rest).center);
        paragraph('Ohne die österreichischen Antworten verschiebt sich der Pin um '+delta.toFixed(1)+' km. Das ist die Änderung der Schätzung, kein Maß für den tatsächlichen Fehler.');
      }
      const providers = [...new Set(rows.map(r=>r.anchor.provider).filter(Boolean))];
      if (providers.length && current.results.length >= 8) {
        const compare = document.createElement('button');
        compare.textContent = 'Einfluss der Anbieter prüfen';
        compare.onclick = async () => {
          compare.disabled = true;
          for (const provider of providers) {
            await new Promise<void>(resolve => requestAnimationFrame(()=>resolve()));
            if (!box.open || !compare.isConnected) return;
            const subset = current.results.filter(r=>r.anchor.provider!==provider);
            if (subset.length < 4) continue;
            const shift = haversineKm(current.estimate.center,fit(subset).center);
            paragraph('Ohne '+provider+' weltweit verschiebt sich der Pin um '+shift.toFixed(1)+' km.');
          }
          compare.remove();
        };
        data.append(compare);
        paragraph('Eine große Verschiebung zeigt eine starke Abhängigkeit von diesen Daten. Sie beweist keinen Routingfehler. Der ursprüngliche Pin bleibt erhalten.');
      }
    }
    box.showModal();
  };
}
