import {test} from 'node:test';
import assert from 'node:assert/strict';
import {screenWakeLock} from '../src/utils/screenWakeLock.js';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function fixture(){
  const document=new EventTarget();document.visibilityState='visible';const states=[],locks=[];
  const navigator={wakeLock:{request:async()=>{const lock=new EventTarget();lock.released=false;lock.release=async()=>{lock.released=true;lock.dispatchEvent(new Event('release'));};locks.push(lock);return lock;}}};
  return {document,navigator,states,locks,create:()=>screenWakeLock({document,navigator,changed:value=>states.push(value)})};
}
test('wake locks exist only for the active rest, release on hiding and reacquire when visible',async()=>{
  const c=fixture(),wake=c.create();await wake.set(true);assert.equal(c.states.at(-1),'active');
  c.document.visibilityState='hidden';c.document.dispatchEvent(new Event('visibilitychange'));assert.equal(c.locks[0].released,true);
  c.document.visibilityState='visible';c.document.dispatchEvent(new Event('visibilitychange'));await Promise.resolve();
  assert.equal(c.locks.length,2);assert.equal(c.states.at(-1),'active');
  await wake.set(false);assert.equal(c.locks[1].released,true);wake.close();
});
test('late grants after expiry or close release immediately and unsupported or denied locks are visible',async()=>{
  const c=fixture(),pending=deferred();c.navigator.wakeLock.request=()=>pending.promise;
  const wake=c.create(),request=wake.set(true);wake.close();
  let released=false;pending.resolve({release:async()=>released=true});await request;assert.equal(released,true);
  const states=[];const unsupported=screenWakeLock({document:c.document,navigator:{},changed:v=>states.push(v)});
  await unsupported.set(true);assert.equal(states.at(-1),'unsupported');unsupported.close();
  c.navigator.wakeLock.request=async()=>{throw new Error('denied');};const denied=c.create();await denied.set(true);assert.equal(c.states.at(-1),'unavailable');denied.close();
});
