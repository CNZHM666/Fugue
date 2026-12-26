const cacheName='fugue-static-v1'
const icons=['/icons/icon-192.png','/icons/icon-512.png','/icons/icon-512-maskable.png']
self.addEventListener('install',event=>event.waitUntil(caches.open(cacheName).then(c=>c.addAll(icons))))
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const key of await caches.keys())if(key.startsWith('fugue-static-')&&key!==cacheName)await caches.delete(key)
  await self.clients.claim()
})()))
self.addEventListener('fetch',event=>{
  const req=event.request,url=new URL(req.url)
  if(req.method!=='GET'||url.origin!==location.origin)return
  if(req.mode==='navigate'){
    event.respondWith(fetch(req).catch(()=>new Response(
      '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fugue</title><h2>无法连接到你的 Fugue 主机，请确认主机在线或网络已连接</h2><form action="/"><button>重试</button></form>',
      {headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}})))
  }else if(!url.search&&icons.includes(url.pathname)){
    event.respondWith(caches.open(cacheName).then(async c=>await c.match(req)||fetch(req)))
  }
})
