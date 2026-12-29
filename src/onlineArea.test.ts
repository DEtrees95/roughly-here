import { afterEach, expect, it, vi } from 'vitest';
import { onlineArea } from './onlineArea';
import { addCityComparison } from './cityComparison';
import type { Estimate } from './types';

afterEach(()=>{vi.unstubAllGlobals();});
const sample={latitude:'51.5',longitude:'7.25',accuracy:50,city:'Testort',ip:'192.0.2.1'};
it('only retains the area and makes one credential-free caller lookup',async()=>{
  const send=vi.fn().mockResolvedValue(Response.json(sample));
  vi.stubGlobal('fetch',send);
  const signal=new AbortController().signal;
  expect(await onlineArea(signal)).toEqual({lat:51.5,lon:7.25,city:'Testort',radius:50});
  expect(send.mock.calls).toEqual([['https://get.geojs.io/v1/ip/geo.json',{
    credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal
  }]]);
});
it('rejects unusable areas and service failures',async()=>{
  for(const response of [new Response(null,{status:429}),Response.json({}),Response.json({...sample,accuracy:0}),
    Response.json({...sample,longitude:181}),Response.json({...sample,latitude:''})]){
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(response));
    await expect(onlineArea(new AbortController().signal)).rejects.toThrow();
  }
});
it('does not request on opening, keeps the pin on failure and clears results on close',async()=>{
  const send=vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue(Response.json(sample));
  vi.stubGlobal('fetch',send);
  const close:Array<()=>void>=[];
  const button={onclick:async()=>{},disabled:false};
  const output={textContent:''};
  const menu={open:true,querySelector:(s:string)=>s==='button'?button:output,querySelectorAll:()=>[],ontoggle:()=>{}};
  vi.stubGlobal('document',{createElement:vi.fn().mockReturnValueOnce(menu).mockReturnValue({
    querySelector:()=>({}),querySelectorAll:()=>[{},{}]
  })});
  const box={open:true,querySelector:()=>({before:()=>{}}),addEventListener:(_:string,cb:()=>void)=>close.push(cb)};
  const center=Object.freeze({lat:51.5,lon:7.25});
  addCityComparison(box as unknown as HTMLDialogElement,()=>({estimate:{center,radiusKm:90} as Estimate}),()=>null);
  menu.ontoggle();
  expect(send).not.toHaveBeenCalled();
  await button.onclick();
  expect(output.textContent).toContain('weiterhin');
  expect(button.disabled).toBe(false);
  await button.onclick();
  expect(output.textContent).toContain('Testort');
  expect(output.textContent).not.toContain(sample.ip);
  expect(output.textContent).toContain('überlappen');
  close.forEach(fn=>fn());
  expect(output.textContent).toBe('');
  expect(send).toHaveBeenCalledTimes(2);
});
