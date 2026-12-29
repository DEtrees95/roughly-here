import { lookupCity } from './mmdb';
import type { Estimate, LatLon } from './types';
import { haversineKm } from './geo';

type Reading = { estimate: Estimate } | null;
type Reference = (LatLon & {accuracyKm:number}) | null;

export function addCityComparison(box:HTMLDialogElement,read:()=>Reading,reference:()=>Reference) {
  const section=document.createElement('details');
  section.innerHTML=`
    <summary>GeoLite2 City · lokal vergleichen</summary>
    <p>Wähle die entpackte City-Datei und gib die öffentliche IP desselben Anschlusses ein. Die App lädt beides weder hoch noch in den Verlauf. Kein automatischer IP-Abruf. Beim Schließen werden die Felder geleert.</p>
    <label>MaxMind-Datenbank<input type="file" accept=".mmdb"></label>
    <label>Öffentliche IPv4 oder IPv6<input type="text" maxlength="45" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="IP-Adresse"></label>
    <button type="button">Lokal abgleichen</button>
    <output aria-live="polite"></output>
    <p>Die IP-Region kann zum Netzausgang gehören. Ihre Entfernung zum Pin ist kein Standortfehler. Für einen direkten Vergleich zuerst auf der Karte „Mit GPS prüfen“ wählen.</p>
  `;
  box.querySelector('#regional-data')!.before(section);
  const [file,ip]=section.querySelectorAll('input');
  const button=section.querySelector('button')!;
  const output=section.querySelector('output')!;
  let version=0;
  function invalidate(){
    version++;
    output.textContent='';
    button.disabled=false;
  }
  file.onchange=ip.oninput=invalidate;
  box.addEventListener('close',()=>{
    invalidate();file.value='';ip.value='';section.open=false;
  });
  button.onclick=async()=>{
    const source=file.files?.[0];
    const addr=ip.value.trim();
    const id=++version;
    if(!source || !addr){output.textContent='Bitte City-Datei und IP-Adresse angeben.';return;}
    if(source.size>256*1024*1024){output.textContent='Datei zu groß (maximal 256 MiB).';return;}
    button.disabled=true;
    output.textContent='Lese Datenbank …';
    try {
      const buf=await source.arrayBuffer();
      if(id!==version || !box.open) return;
      const city=lookupCity(buf,addr);
      const current=read();
      const gps=reference();
      const date=new Date(city.epoch*1000);
      const fmt=(km:number)=>km.toLocaleString('de-DE',{maximumFractionDigits:1})+' km';
      const lines=[city.city+' · IP-Radius '+fmt(city.radius),
        'Datenstand '+date.toLocaleDateString('de-DE')];
      if(Date.now()-date.getTime()>30*86400000) lines.push('Die Datei ist älter als 30 Tage. Prüfe, ob eine aktuellere Ausgabe verfügbar ist.');
      if(current){
        const {center,radiusKm}=current.estimate;
        const distance=haversineKm(center,city);
        lines.push('Abstand der Mittelpunkte '+fmt(distance));
        lines.push(distance>city.radius+radiusKm ? 'Die beiden Schätzradien überlappen sich nicht. Prüfe VPN, Anschluss und Datenstand.' :
          'Die Schätzradien überlappen sich. Das bestätigt keine der beiden Positionen.');
        if(gps){
          lines.push('Abstand zur Geräteposition (±'+fmt(gps.accuracyKm)+')',
            'Laufzeit-Pin '+fmt(haversineKm(center,gps))+' · GeoIP '+fmt(haversineKm(city,gps)));
        }
      } else lines.push('Für den Vergleich erst die Standortmessung abschließen.');
      lines.push('Der Laufzeit-Pin bleibt unverändert.');
      output.textContent=lines.join('\n');
    }catch(error){
      if(id===version) output.textContent=error instanceof Error ? error.message : 'Datei konnte nicht gelesen werden.';
    }finally{
      if(id===version) button.disabled=false;
    }
  };
}
