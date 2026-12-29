import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { LocalDatabase } from '../server/local-db.js';
import { createHandler } from '../server/api.js';

async function fixture(t){
  const DB=new LocalDatabase({dbPath:':memory:'});
  t.after(()=>DB.close());
  const proof=randomBytes(32).toString('hex');
  const env={ DB, ALLOWED_USERNAMES:'测试甲,测试乙' };
  let clock=Date.UTC(2026,11,28,16,10);
  const handle=createHandler({now:()=>clock});
  async function call(path,{data,token,cookie,origin='http://127.0.0.1',status=200}={}){
    const request=new Request('http://127.0.0.1/api/'+path,{
      method:data?'POST':'GET',
      headers:{origin,'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...(cookie?{cookie}:{})},
      body:data?JSON.stringify(data):undefined
    });
    const res=await handle(request,env);
    const result=await res.json();
    assert.equal(res.status,status,path+' '+(result.error?.code||res.status));
    assert.equal(res.headers.get('cache-control'),'no-store');
    return {...result,cookie:res.headers.get('set-cookie')?.split(';')[0]};
  }
  const auth={proof,username:'面板测试',password:randomBytes(24).toString('hex')};
  const provision=async expires=>DB.prepare('INSERT OR REPLACE INTO panel_operator(id,setup_hash,setup_until) VALUES (1,?,?)')
    .bind(createHash('sha256').update(proof).digest('hex'),expires).run();
  await provision(clock+60000);
  const {token:secret}=await call('admin/setup',{data:auth});
  const admin=(path,data,status)=>call('admin/'+path,{token:secret,data,status});
  const draft=()=>({title:'<script>测试</script>',content:'纯文本\n测试',requestId:randomUUID(),category:'日常公告',days:1});
  const login=async username=>(await call('login',{data:{username}})).cookie;
  return {DB,env,admin,call,draft,login,secret,auth,provision,time:clock,tick:ms=>clock+=ms};
}

test('operator secret is independent of ordinary login, origin and session termination',async t=>{
  const f=await fixture(t), cookie=await f.login('测试甲');
  await f.call('admin/overview',{cookie,status:401});
  await f.call('admin/users',{token:randomBytes(32).toString('hex'),status:401});
  await f.call('admin/publish',{token:f.secret,data:f.draft(),origin:'https://invalid.test',status:403});
  await f.call('notices',{status:401});
  await f.admin('publish',{...f.draft(),title:' '},400);
  await f.admin('publish',{...f.draft(),content:'长'.repeat(1001)},400);
  await f.admin('publish',{...f.draft(),days:2},400);
  assert.deepEqual((await f.admin('notices')).items,[]);
  await f.admin('logout',{});
  await f.admin('overview',undefined,401);
});
test('only visible receipts count, distinct accounts across sessions, order and renames',async t=>{
  const f=await fixture(t), announcement=f.draft();
  const {id}=await f.admin('publish',announcement);
  assert.equal((await f.admin('publish',announcement)).id,id);
  await f.admin('publish',{...announcement,title:'另一次'},409);
  const one=await f.login('测试甲'), two=await f.login('测试甲'), other=await f.login('测试乙');
  const feed=await f.call('notices',{cookie:one});
  assert.equal(feed.items[0].title,announcement.title);
  assert.equal(feed.items[0].delivered,null);
  const counts=async ()=>{
    const {items}=await f.admin('notices');
    assert.equal(items.length,1);
    return [items[0].delivered,items[0].opened];
  };
  const report=(cookie,username,event,status)=>f.call('notices',{cookie,data:{username,event,id},status});
  assert.deepEqual(await counts(),[0,0]);
  await report(one,'测试乙','open',409);
  await report(one,'测试甲','bad',400);
  await report(one,'测试甲','display');
  await report(two,'测试甲','display');
  assert.deepEqual(await counts(),[1,0]);
  await report(two,'测试甲','open');
  await report(one,'测试甲','display');
  await report(other,'测试乙','confirm');
  await report(other,'测试乙','confirm');
  await report(other,'测试乙','display');
  assert.equal((await f.admin('notices')).items[0].confirmed,1);
  assert.deepEqual(await counts(),[2,2]);
  await f.call('profile/name',{cookie:one,data:{username:'测试改名'}});
  await report(one,'测试改名','confirm');
  assert.equal((await f.admin('notices')).items[0].confirmed,2);
  assert.deepEqual(await counts(),[2,2]);
  await f.admin('withdraw',{id});
  assert.deepEqual((await f.call('notices',{cookie:other})).items,[]);
  await report(other,'测试乙','display',410);
  await report(other,'测试乙','confirm',410);
  assert.equal((await f.admin('notices')).items[0].confirmed,2);
  await f.admin('withdraw',{id},409);
  assert.deepEqual(await counts(),[2,2]);
});
test('expiration and simultaneous notice limit',async t=>{
  const f=await fixture(t),cookie=await f.login('测试甲');
  for(let i=0;i<8;i++)await f.admin('publish',f.draft());
  await f.admin('publish',f.draft(),409);
  f.tick(86400000);
  const auth=await f.call('admin/login',{data:f.auth});
  const {id}=await f.call('admin/publish',{token:auth.token,data:{...f.draft(),days:0}});
  assert.deepEqual((await f.call('notices',{cookie})).items.map(n=>n.id),[id]);
});
test('CST day boundaries and safe, paginated member fields',async t=>{
  const {DB,time,admin}=await fixture(t);
  for(let i=0;i<18;i++)await DB.prepare('INSERT INTO user_accounts(username,created_at) VALUES (?,?)').bind('测试'+i,time-i*60000).run();
  for(const i of [0,1,11])await DB.prepare('INSERT INTO account_listening_minutes VALUES (?,?,?,?)')
    .bind('测试1',time-i*60000,'[]',25000).run();
  const {total,days}=await admin('overview');
  assert.equal(total,18);
  assert.equal(days.at(-1).listeners,1);
  assert.equal(days.at(-1).added,11);
  assert.equal(days.at(-1).duration,50000);
  assert.equal(days.at(-2).duration,25000);
  const {users}=await admin('users?q=测试1');
  assert.deepEqual(Object.keys(users[0]).sort(),['duration','joined','username']);
  assert.equal(users[0].duration,75000);
  assert.equal((await admin('users?page=1')).users.length,3);
});

test('only a private single-use authorization can create the operator and sessions expire',async t=>{
  const f=await fixture(t);
  const {username,password,proof}=f.auth;
  await f.call('admin/setup',{data:f.auth,status:401});
  await f.call('admin/login',{data:{username,password:randomBytes(20).toString('hex')},status:401});
  await f.call('admin/login',{data:{username:'普通听众',password},status:401});
  const {token}=await f.call('admin/login',{data:{username,password}});
  assert.notEqual(token,f.secret);
  await f.call('admin/overview',{token});
  f.tick(7200001);
  await f.call('admin/users',{token,status:401});
  await f.provision(f.time+60000);
  await f.call('admin/setup',{data:{username,password,proof},status:401});
  await f.DB.prepare('DELETE FROM panel_operator').run();
  await f.call('admin/setup',{data:{username,password,proof},status:401});
  await f.provision(f.time+9900000);
  await f.call('admin/setup',{data:{username,password,proof:randomBytes(32).toString('hex')},status:401});
  await f.call('admin/setup',{data:{username,password:'short',proof},status:400});
  await f.call('admin/setup',{data:f.auth});
  for(let i=0;i<8;i++)await f.call('admin/login',{data:{username,password:randomUUID()},status:401});
  await f.call('admin/login',{data:{username,password},status:429});
  f.tick(900001);
  assert.ok((await f.call('admin/login',{data:{username,password}})).token);
});

test('Markdown details respect listener visibility and operator history without adding images to polling', async t=>{
  const f=await fixture(t);
  const cookie=await f.login('测试甲');
  const draft={...f.draft(),format:'markdown',content:'## 更新\n\n**欢迎**\n\n- 新闻\n- 公告'};
  const {id}=await f.admin('publish',draft);
  assert.equal((await f.admin('publish',draft)).id,id);
  await f.admin('publish',{...draft,content:draft.content.replace('**欢迎**','欢迎')},409);
  await f.admin('publish',{...f.draft(),format:'html'},400);
  await f.admin('publish',{...f.draft(),format:'markdown',content:'长'.repeat(6001)},400);
  const path='notices?detail='+id;
  await f.call(path,{status:401});
  await f.call('admin/'+path,{cookie,status:401});
  const item=(await f.call('notices',{cookie})).items[0];
  assert.equal(item.rich,1);
  assert.ok(!item.content.includes('**'));
  assert.ok(!item.document);
  const result=await f.call(path,{cookie});
  assert.equal(result.document.content,draft.content);
  assert.equal((await f.admin(path)).document.content,draft.content);
  assert.equal((await f.admin('notices')).items[0].opened,0);
  f.tick(86400001);
  await f.call(path,{cookie,status:410});
  const again=await f.call('admin/login',{data:f.auth});
  assert.equal((await f.call('admin/'+path,{token:again.token})).document.content,draft.content);
});

test('bad or incomplete images stay private and can never replace the previous notice',async t=>{
  const f=await fixture(t);
  const cookie=await f.login('测试甲');
  const draft={...f.draft(),format:'markdown',content:'![封面](attachment:1)'};
  const part=JSON.stringify({1:'data:image/jpeg;base64,PHN2Zz4='});
  const upload={part,offset:0,requestId:draft.requestId};
  await f.call('admin/notice-upload',{cookie,data:upload,status:401});
  await f.admin('notice-upload',{...upload,offset:1},409);
  await f.admin('notice-upload',{...upload,part:'x'.repeat(24001)},400);
  await f.admin('notice-upload',upload);
  await f.admin('publish',{...draft,uploaded:part.length-1},409);
  await f.admin('publish',{...draft,uploaded:part.length},400);
  await f.admin('publish',{...draft,content:'![图](https://example.test/1)'.repeat(7)},400);
  assert.deepEqual((await f.call('notices',{cookie})).items,[]);
  const plain={...f.draft(),content:'**旧文**\n![图片](attachment:1)'};
  const {id}=await f.admin('publish',plain);
  assert.equal((await f.call('notices?detail='+id,{cookie})).document.content,plain.content);
  await f.admin('withdraw',{id});
  await f.call('notices?detail='+id,{cookie,status:410});
  assert.equal((await f.admin('notices?detail='+id)).document.format,'text');
});
