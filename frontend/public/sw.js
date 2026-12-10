const CACHE_NAME = 'taskie-v1';

self.addEventListener('push',event=>{
  event.waitUntil((async()=>{
    let data;try{data=event.data.json();}catch{return;}
    if(!['timer-reminder','idle-stop'].includes(data.type) || typeof data.child_id!=='string' || typeof data.task_id!=='string')return;
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const visible=windows.filter(client=>client.visibilityState==='visible' && new URL(client.url).pathname.startsWith(`/child/${encodeURIComponent(data.child_id)}/`));
    // Every push produces a visible notification, as required by Safari.
    await self.registration.showNotification(data.title,{body:data.body,tag:`taskie-timer-${data.child_id}`,icon:'/icon-192.png',
      silent:visible.length>0,data:{url:typeof data.url==='string' && data.url.startsWith(`/child/${encodeURIComponent(data.child_id)}/today?`)?data.url:`/child/${encodeURIComponent(data.child_id)}/today`}});
    for(const client of visible)client.postMessage({type:'taskie-timer-event',event:data.type,child_id:data.child_id,task_id:data.task_id,at:data.at});
  })());
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const url=new URL(event.notification.data?.url || '/',self.location.origin);
    if(url.origin!==self.location.origin)return;
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const existing=windows.find(client=>new URL(client.url).origin===url.origin);
    if(existing){await existing.navigate(url.href);await existing.focus();}
    else await self.clients.openWindow(url.href);
  })());
});

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Never intercept API calls, uploads, or non-GET requests
  if (
    event.request.method !== 'GET' ||
    url.pathname.startsWith('/api') ||
    url.pathname.startsWith('/uploads')
  ) {
    return;
  }

  // Network-first strategy: always fetch latest from server, fallback to cache when offline
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const responseToCache = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
        }
        return response;
      })
      .catch(() => {
        return caches.match(event.request).then((cached) => {
          if (cached) return cached;
          if (event.request.mode === 'navigate') {
            return caches.match('/');
          }
        });
      })
  );
});
