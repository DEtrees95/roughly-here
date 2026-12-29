// Only look up the caller. Never pass a local file, typed address or position.
const url = 'https://get.geojs.io/v1/ip/geo.json';
function coordinate(raw: unknown, limit: number) {
  if(typeof raw !== 'number' && !(typeof raw === 'string' && /^-?\d+(?:\.\d+)?$/.test(raw))) throw Error('coordinate');
  const n=Number(raw);
  if(!Number.isFinite(n) || Math.abs(n)>limit) throw Error('coordinate');
  return n;
}
export async function onlineArea(signal:AbortSignal) {
  const response=await fetch(url,{
    credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal
  });
  if(!response.ok) throw Error('network');
  const data=await response.json();
  const lat=coordinate(data.latitude,90),lon=coordinate(data.longitude,180);
  const radius=coordinate(data.accuracy,20040);
  if(radius<=0) throw Error('radius');
  const city = [data.city,data.region,data.country].find(x=>typeof x==='string' && x.trim());
  return {lat,lon,radius,city:city ? String(city).slice(0,100) : 'IP-Region'};
}
