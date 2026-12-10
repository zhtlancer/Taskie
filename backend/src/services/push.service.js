const fs=require('node:fs'),path=require('node:path');
const {createHash,randomUUID,ECDH}=require('node:crypto');
const webpush=require('web-push');
const fail=message=>({status:400,message});
const digest=value=>createHash('sha256').update(value).digest('hex');
const allowedHost=host=>host==='fcm.googleapis.com' || host==='updates.push.services.mozilla.com' ||
  host==='push.services.mozilla.com' || host.endsWith('.push.apple.com') || host.endsWith('.notify.windows.com');
function validateSubscription(value){
  let url;try{url=new URL(value?.endpoint);}catch{throw fail('推送订阅地址无效');}
  if(url.protocol!=='https:' || url.port || url.username || url.password || url.hash || !allowedHost(url.hostname) || url.href.length>4096)
    throw fail('仅支持 Apple、Google、Mozilla 或 Windows 的 HTTPS 系统推送服务');
  const keys=value?.keys;
  if(!keys || !/^[A-Za-z0-9_-]+$/.test(keys.p256dh || '') || Buffer.from(keys.p256dh,'base64url').length!==65 ||
    Buffer.from(keys.p256dh,'base64url')[0]!==4 || !/^[A-Za-z0-9_-]+$/.test(keys.auth || '') || Buffer.from(keys.auth,'base64url').length!==16)
    throw fail('推送订阅密钥无效，请重新授权');
  try{ECDH.convertKey(Buffer.from(keys.p256dh,'base64url'),'prime256v1');}catch{throw fail('推送订阅公钥无效，请重新授权');}
  return {endpoint:url.href,keys:{p256dh:keys.p256dh,auth:keys.auth}};
}
// Endpoints and VAPID private keys are local delivery credentials, kept outside
// user backups like the authorized-device file. Restores invalidate their epoch.
class PushService {
  constructor({file,db,registry,deviceAuth,send=webpush.sendNotification}){
    Object.assign(this,{file,db,registry,deviceAuth,send});
    if(fs.existsSync(file)){
      try{this.state=JSON.parse(fs.readFileSync(file,'utf8'));}catch{throw new Error('系统通知配置文件损坏，请先备份并检查配置');}
      if(!this.state?.vapid?.publicKey || !this.state.vapid.privateKey || !Array.isArray(this.state.subscriptions))throw new Error('系统通知配置格式无效');
    }else this.state=null;
  }
  ensure(){if(!this.state){this.state={vapid:webpush.generateVAPIDKeys(),subscriptions:[]};this.save();}return this.state;}
  save(){fs.mkdirSync(path.dirname(this.file),{recursive:true});fs.writeFileSync(this.file+'.tmp',JSON.stringify(this.state),{mode:0o600});fs.renameSync(this.file+'.tmp',this.file);}
  key(){return this.ensure().vapid.publicKey;}
  status(childId,endpoint,deviceHash){
    if(typeof endpoint!=='string' || !endpoint || endpoint.length>4096)throw fail('推送订阅无效');
    const hash=digest(endpoint);
    const rows=(this.state?.subscriptions || []).filter(row=>row.child_id===childId && row.endpoint_hash===hash && row.device_hash===deviceHash);
    return {status:rows.some(row=>this.valid(row))?'active':rows.length?'expired':'off'};
  }
  valid(row){
    const epoch=this.db.prepare("SELECT value FROM settings WHERE key='auth_epoch'").get()?.value;
    const child=this.db.prepare('SELECT session_epoch FROM children WHERE id=?').get(row.child_id);
    return child && row.epoch===epoch && (row.role==='parent' || (row.child_epoch ?? null)===(child.session_epoch ?? null)) &&
      (!this.deviceAuth || this.registry.entries().some(device=>device.hash===row.device_hash));
  }
  subscribe(childId,subscription,actor,deviceHash){
    const clean=validateSubscription(subscription),state=this.ensure(),endpoint_hash=digest(clean.endpoint);
    state.subscriptions=state.subscriptions.filter(row=>this.valid(row) && !(row.endpoint_hash===endpoint_hash && row.child_id===childId));
    if(state.subscriptions.filter(row=>row.child_id===childId).length>=20)throw fail('此孩子的通知设备已满，请先关闭旧设备通知');
    state.subscriptions.push({id:randomUUID(),child_id:childId,role:actor.role,epoch:actor.epoch,child_epoch:actor.child_epoch ?? null,
      device_hash:deviceHash,endpoint_hash,subscription:clean});this.save();return {subscribed:true};
  }
  unsubscribe(childId,endpoint,deviceHash){
    if(typeof endpoint!=='string' || endpoint.length>4096)throw fail('推送订阅无效');
    const state=this.ensure(),hash=digest(endpoint);
    state.subscriptions=state.subscriptions.filter(row=>!(row.child_id===childId && row.endpoint_hash===hash && row.device_hash===deviceHash));
    this.save();return {subscribed:false};
  }
  async notify(event){
    if(!this.state)return;
    const state=this.state;
    const stale=state.subscriptions.filter(row=>!this.valid(row));
    let failed=false;
    await Promise.all(state.subscriptions.filter(row=>row.child_id===event.child_id && this.valid(row)).map(async row=>{
      const payload={type:event.type,child_id:event.child_id,task_id:event.task_id,at:event.at,
        title:event.type==='idle-stop'?'作业计时已自动结束':'作业计时提醒',
        body:event.type==='idle-stop'?'连续两小时无操作，已保存计时，任务仍待完成。':'学习已持续一段时间，请确认仍在学习，或暂停休息一下。'};
      const record=this.db.prepare('SELECT id FROM homework_records WHERE daily_task_id=?').get(event.task_id);
      payload.url=`/child/${encodeURIComponent(event.child_id)}/today?${record?'homework':'study'}=${encodeURIComponent(record?.id || event.task_id)}`;
      try{await this.send(row.subscription,JSON.stringify(payload),{TTL:120,urgency:'high',timeout:8000,
        vapidDetails:{subject:'https://taskie.local',...state.vapid}});}
      catch(error){if([404,410].includes(error.statusCode))stale.push(row);else failed=true;}
    }));
    this.lastError=failed?'最近一次系统通知未能投递，请检查服务器连接推送服务的网络。':'';
    if(stale.length){const ids=new Set(stale.map(row=>row.id));this.state.subscriptions=this.state.subscriptions.filter(row=>!ids.has(row.id));this.save();}
  }
}
module.exports={PushService,validateSubscription};
