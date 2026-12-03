// Late request resolutions must never retain a lock after expiry or navigation.
export function screenWakeLock({ navigator:nav=globalThis.navigator, document:doc=globalThis.document, changed=()=>{} } = {}) {
  let lock=null, wanted=false, serial=0;
  async function release(){
    serial++;const previous=lock;lock=null;
    if(previous)try{await previous.release();}catch{}
  }
  async function acquire(){
    if(!wanted || doc.visibilityState!=='visible')return;
    if(!nav?.wakeLock?.request){changed('unsupported');return;}
    if(lock && !lock.released){changed('active');return;}
    const request=++serial;changed('requesting');
    try{
      const next=await nav.wakeLock.request('screen');
      if(request!==serial || !wanted || doc.visibilityState!=='visible'){await next.release();return;}
      lock=next;changed('active');
      next.addEventListener('release',()=>{if(lock===next){lock=null;changed(wanted?'released':'off');}});
    }catch{if(request===serial)changed('unavailable');}
  }
  const visibility=()=>{if(doc.visibilityState==='visible')acquire();else{release();changed('hidden');}};
  doc?.addEventListener('visibilitychange',visibility);
  return {
    async set(value){wanted=Boolean(value);if(wanted)await acquire();else{await release();if(!wanted)changed('off');}},
    retry:acquire,
    close(){wanted=false;release();doc?.removeEventListener('visibilitychange',visibility);}
  };
}
