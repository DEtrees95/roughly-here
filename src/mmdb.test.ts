import { it,expect } from 'vitest';
import { lookupCity } from './mmdb';

it('rejects invalid addresses, missing metadata and truncated input',()=>{
  for (const ip of ['','01.1.1.2','256.0.0.0','1:2:3','::1::2','example.org']) {
    expect(()=>lookupCity(new ArrayBuffer(16),ip)).toThrow(/IPv4/);
  }
  expect(()=>lookupCity(new ArrayBuffer(42),'1.2.3.4')).toThrow(/MMDB/);
});

// Upstream synthetic fixtures only. No user address is sent to any service.
it.runIf(process.env.GITHUB_ACTIONS === 'true')('matches MaxMind City reference fixtures over IPv4 and IPv6',async()=>{
  for(const name of ['GeoLite2-City','GeoIP2-City']){
    const res=await fetch('https://raw.githubusercontent.com/maxmind/MaxMind-DB/198652905dcb054dc5f61814f9c150fa0a1460db/test-data/'+name+'-Test.mmdb');
    expect(res.ok).toBe(true);
    const db=await res.arrayBuffer();
    expect(lookupCity(db,'81.2.69.142')).toMatchObject({lat:51.5142,lon:-0.0931,radius:10});
    expect(lookupCity(db,'81.2.69.144').radius).toBe(3);
    expect(lookupCity(db,'2001:218::1')).toMatchObject({lat:35.68536,lon:139.75309,radius:100});
    expect(()=>lookupCity(db.slice(0,20),'81.2.69.142')).toThrow();
  }
},30000);
