// Minimal bounded reader for MaxMind DB v2 City records. No URL or network I/O.
// Binary format: https://maxmind.github.io/MaxMind-DB/
const bad = 'Ungültige oder nicht unterstützte MMDB-Datei.';
function address(input: string): number[] {
  const err = 'Bitte eine gültige IPv4- oder IPv6-Adresse eingeben.';
  let ip = input.trim();
  if (!ip || ip.length>45) throw Error(err);
  if (ip.includes('.')) {
    const prefix = ip.slice(0,ip.lastIndexOf(':')+1);
    const parts = ip.slice(prefix.length).split('.');
    if (parts.length!==4 || parts.some(p=>!/^(0|[1-9]\d{0,2})$/.test(p)||Number(p)>255)) throw Error(err);
    const b=parts.map(Number);
    if (!prefix) return b;
    ip=prefix+(256*b[0]+b[1]).toString(16)+':'+(256*b[2]+b[3]).toString(16);
  }
  const split=ip.split('::');
  const [l,r=[]]=split.map(x=>x ? x.split(':') : []);
  const gap=8-l.length-r.length;
  if (split.length>2 || (split.length===1 ? gap!==0 : gap<1) ||
      [...l,...r].some(x=>!/^[0-9a-f]{1,4}$/i.test(x))) throw Error(err);
  return [...l,...Array<string>(gap).fill('0'),...r].flatMap(x=>{
    const n=parseInt(x,16);
    return [n>>8,n&255];
  });
}
type Dict = Record<string,unknown>;
function map(x:unknown):Dict {
  if (!x || typeof x!=='object' || Array.isArray(x)) throw Error(bad);
  return x as Dict;
}

export function lookupCity(buffer:ArrayBuffer, ip:string) {
  let bits=address(ip);
  const bytes=new Uint8Array(buffer);
  const dv=new DataView(buffer);
  const utf=new TextDecoder('utf-8',{fatal:true});
  const marker=[171,205,239,...new TextEncoder().encode('MaxMind.com')];
  let end=bytes.length;
  let m=end-marker.length;
  for (;m>=Math.max(0,end-131072-marker.length);m--)
    if (marker.every((v,i)=>bytes[m+i]===v)) break;
  if(m<Math.max(0,end-131072-marker.length)) throw Error(bad);
  let base=m+marker.length, cursor=base, budget=20000, strings=512000;
  function take(n:number) {
    if (cursor<base || cursor+n>end) throw Error(bad);
    const start=cursor;
    cursor+=n;
    return start;
  }
  function uint(n:number) {
    if(n>8) throw Error(bad);
    let at=take(n),v=0;
    while(n-->0) v=v*256+bytes[at++];
    return v;
  }
  function decode(depth=0):unknown {
    if (--budget<0 || depth>32) throw Error(bad);
    const c=uint(1);
    const t=(c>>5)||7+uint(1);
    let n=c&31;
    if (t===1) {
      const k=n>>3;
      const offset=(k===3?0:(n&7)*256**(k+1))+uint(k+1)+[0,2048,526336,0][k];
      const next=cursor;
      cursor=base+offset;
      const result=decode(depth+1);
      cursor=next;
      return result;
    }
    if(n>=29) n=[29,285,65821][n-29]+uint(n-28);
    if(t===7) {
      const result:Dict=Object.create(null);
      while(n-->0){
        const key=decode(depth+1);
        if(typeof key!=='string') throw Error(bad);
        result[key]=decode(depth+1);
      }
      return result;
    }
    if(t===11) {while(n-->0) decode(depth+1); return null;}
    if(t===14 && n<=1) return n===1;
    if(t===2) {
      if((strings-=n)<0) throw Error(bad);
      return utf.decode(bytes.subarray(take(n),cursor));
    }
    if(t===3 && n===8) return dv.getFloat64(take(n));
    if(t===15 && n===4) return dv.getFloat32(take(n));
    if([5,6,9].includes(t)) return uint(n);
    if([4,8,10].includes(t)){take(n);return null;}
    throw Error(bad);
  }
  const meta=map(decode());
  if(!['GeoLite2-City','GeoIP2-City'].includes(String(meta.database_type)))
    throw Error('Bitte die entpackte GeoLite2-City.mmdb auswählen. Country und ASN enthalten keine Stadtkoordinaten.');
  const size=Number(meta.record_size), count=Number(meta.node_count);
  if(meta.binary_format_major_version!==2 || ![24,28,32].includes(size) ||
     ![4,6].includes(Number(meta.ip_version)) || !Number.isSafeInteger(count) || count<=0) throw Error(bad);
  if(meta.ip_version===6 && bits.length===4) bits=[...Array<number>(12).fill(0),...bits];
  if(meta.ip_version===4 && bits.length===16) throw Error('Diese Datei unterstützt nur IPv4.');
  const step=size/4;
  base=count*step+16;
  end=m;
  if(base>=end || bytes.subarray(base-16,base).some(b=>b!==0)) throw Error(bad);
  let node=0;
  for(let i=0;i<bits.length*8 && node<count;i++){
    const right=(bits[i>>3]>>(7-i%8))&1;
    const at=node*step;
    if(size===32) node=dv.getUint32(at+right*4);
    else {
      const high=size===28?(right?bytes[at+3]&15:bytes[at+3]>>4):0;
      const p=at+right*(step-3);
      node=high*16777216+bytes[p]*65536+bytes[p+1]*256+bytes[p+2];
    }
  }
  if(node===count) throw Error('Kein Eintrag für diese Adresse. Bitte die öffentliche IP verwenden.');
  if(node<count+16) throw Error(bad);
  cursor=base+node-count-16;
  const rec=map(decode());
  if(!rec.location) throw Error('Für diese IP fehlen Koordinaten.');
  const loc=map(rec.location);
  const lat=loc.latitude, lon=loc.longitude, radius=loc.accuracy_radius;
  if(typeof lat!=='number'||typeof lon!=='number'||typeof radius!=='number'||
    !Number.isFinite(lat+lon+radius)||Math.abs(lat)>90||Math.abs(lon)>180||radius<=0) throw Error('Kein gültiger Ort mit Genauigkeitsradius.');
  const city=rec.city ? map(rec.city) : {};
  const names=city.names ? map(city.names) : {};
  return {lat,lon,radius,city:String(names.de??names.en??'Region ohne Ortsnamen').slice(0,100),epoch:Number(meta.build_epoch)};
}
