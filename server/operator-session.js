import { createHash, randomBytes } from 'node:crypto';
import { hashAccountPassword, matchesAccountPassword, validAccountPassword } from './account-passwords.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const sessions = new WeakMap();
const WINDOW = 15 * 60 * 1000;
const LIFETIME = 2 * 60 * 60 * 1000;
const rawToken = /^[a-f0-9]{64}$/;

function panelState(db) {
  if (!sessions.has(db)) sessions.set(db,{ active:new Map(), failures:[], busy:false });
  return sessions.get(db);
}

// Separate operator identity. Public registration and the names used for room
// invitations must never implicitly grant access to administrative data.
export async function operatorSession(request, db, path, time, {bad,body,json}) {
  const state = panelState(db);
  for (const [id,{until}] of state.active) if (until<=time) state.active.delete(id);
  if (path==='/api/admin/login' || path==='/api/admin/setup') {
    if (request.method!=='POST') bad('admin-method','请通过登录表单进入。',405);
    const {username,password,proof} = await body(request,2048);
    const name = typeof username==='string' ? username.trim().normalize('NFC') : '';
    const setup = path.endsWith('/setup');
    const reject = () => bad('admin-required',setup?'首次设置授权无效、过期或已经使用。':'管理用户名或密码不正确。',401);
    if (!name || name.length>32 || /[\u0000-\u001f\u007f]/.test(name) || !validAccountPassword(password)) {
      if (setup) bad('admin-format','用户名需 1–32 个字符，密码需 12–128 个字符。');
      reject();
    }
    const owner = await db.prepare('SELECT name, verifier, setup_hash, setup_until FROM panel_operator WHERE id=1').first();
    if (state.busy) bad('admin-busy','请稍后重试。',429);
    state.busy=true;
    try {
      if (setup) {
        if (!owner || owner.verifier || owner.setup_until<=time || typeof proof!=='string' ||
          !rawToken.test(proof) || hash(proof)!==owner.setup_hash) reject();
        const saved=await hashAccountPassword(password);
        const result=await db.prepare(`UPDATE panel_operator SET name=?, verifier=?, setup_hash=NULL, setup_until=NULL
          WHERE id=1 AND verifier IS NULL AND setup_hash=? AND setup_until>?`).bind(name,saved,owner.setup_hash,time).run();
        if(!result.meta.changes) reject();
      } else {
        if (!owner?.verifier) bad('admin-locked','尚未设置管理员，请先从本机专用入口完成设置。',403);
        state.failures=state.failures.filter(at=>at>time-WINDOW);
        if(state.failures.length>=8) bad('admin-throttled','尝试过于频繁，稍后再试。',429);
        if (!await matchesAccountPassword(password,owner.verifier) || name!==owner.name) {
          state.failures.push(time);
          reject();
        }
      }
      state.failures=[];
      if (state.active.size>=8) state.active.delete(state.active.keys().next().value);
      const token=randomBytes(32).toString('hex');
      state.active.set(hash(token),{until:time+LIFETIME});
      return json({token});
    } finally {state.busy=false;}
  }
  const bearer=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization')||'');
  const session=bearer && hash(bearer[1]);
  if(!session || !state.active.has(session)) bad('admin-required','请先登录控制面板。',401);
  if (path==='/api/admin/logout' && request.method==='POST') {
    await body(request,256);
    state.active.delete(session);
    return json({ok:true});
  }
  return state.active.get(session);
}
