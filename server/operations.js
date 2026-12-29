import { acceptNoticePart, prepareNotice, NOTICE_BODY_LIMIT } from './notice-documents.js';
import { operatorSession } from './operator-session.js';

const DAY = 86400000, offset = 8 * 3600000;
const active = 'withdrawn_at IS NULL AND (expires_at IS NULL OR expires_at > ?)';
const fields = 'id, title, content, document_json IS NOT NULL AS rich, category, published_at AS published, expires_at AS expires';

async function readDocument(db, id, bad, listener) {
  if (!/^[1-9]\d{0,15}$/.test(id) || !Number.isSafeInteger(Number(id))) bad('invalid-notice', '公告编号无效。');
  const query = db.prepare('SELECT content, document_json FROM site_notices WHERE id=?' + (listener ? ' AND '+active : ''));
  const row = await query.bind(Number(id), ...(listener ? [listener.time] : [])).first();
  if (!row) bad('notice-gone', '这条公告已失效或已撤回。', 410);
  return { document: row.document_json ? JSON.parse(row.document_json) : { format:'text', content:row.content },
    ...(listener && {username:listener.user}) };
}

async function overview(db, time) {
  const today = Math.floor((time+offset)/DAY)*DAY-offset;
  const start = today - 29*DAY;
  const [accounts, listening, joined] = await Promise.all([
    db.prepare('SELECT count(*) AS total FROM user_accounts').all(),
    db.prepare(`SELECT CAST((minute - ?) / 86400000 AS INTEGER) AS day,
      COUNT(DISTINCT username) AS listeners, SUM(listened_ms) AS duration
      FROM account_listening_minutes WHERE minute >= ? AND minute <= ? AND listened_ms > 0 GROUP BY day`)
      .bind(start,start,time).all(),
    db.prepare(`SELECT CAST((created_at - ?) / 86400000 AS INTEGER) AS day, count(*) AS added
      FROM user_accounts WHERE created_at >= ? AND created_at <= ? GROUP BY day`).bind(start,start,time).all(),
  ]);
  const days = Array.from({length:30},(_,i)=>({date:start+i*DAY,added:0,listeners:0,duration:0}));
  for (const {day, ...values} of [...listening.results,...joined.results]) Object.assign(days[day],values);
  return {total:accounts.results[0].total, days};
}

async function members(db, params) {
  const q = (params.get('q') || '').trim().slice(0,64);
  const page = Math.min(100000,Math.max(0,parseInt(params.get('page'),10)||0));
  const [count, users] = await Promise.all([
    db.prepare('SELECT COUNT(*) AS total FROM user_accounts WHERE instr(username,?)>0').bind(q).all(),
    db.prepare(`SELECT u.username, u.created_at AS joined,
      COALESCE(s.legacy_ms+s.archived_ms,0)+COALESCE((SELECT SUM(listened_ms) FROM account_listening_minutes m WHERE m.username=u.username),0) AS duration
      FROM user_accounts u LEFT JOIN account_listening_stats s ON s.username=u.username
      WHERE instr(u.username,?)>0 ORDER BY u.created_at DESC,u.username LIMIT 15 OFFSET ?`).bind(q,page*15).all(),
  ]);
  return {users:users.results,total:count.results[0].total,page};
}

async function history(db, params) {
  const before = Number(params.get('before'));
  const {results} = await db.prepare(`SELECT ${fields}, withdrawn_at AS withdrawn,
    (SELECT COUNT(*) FROM notice_receipts WHERE notice_id=n.id) AS delivered,
    (SELECT COUNT(read_at) FROM notice_receipts WHERE notice_id=n.id) AS opened,
    (SELECT COUNT(confirmed_at) FROM notice_receipts WHERE notice_id=n.id) AS confirmed
    FROM site_notices n WHERE id < ? ORDER BY id DESC LIMIT 21`)
    .bind(Number.isSafeInteger(before) && before>0 ? before : Number.MAX_SAFE_INTEGER).all();
  return {items:results.slice(0,20),more:results.length>20};
}

export async function operations(request, env, url, time, {bad,body,json}) {
  const db = env.DB;
  const path = url.pathname;
  const session=await operatorSession(request,db,path,time,{bad,body,json});
  if (session instanceof Response) return session;
  if (request.method==='GET') {
    if (path==='/api/admin/overview') return json(await overview(db,time));
    if (path==='/api/admin/users') return json(await members(db,url.searchParams));
    if (path==='/api/admin/notices') {
      if (url.searchParams.has('detail')) return json(await readDocument(db, url.searchParams.get('detail'), bad));
      return json(await history(db,url.searchParams));
    }
  }
  if (request.method!=='POST') bad('unknown-action','未知操作。',404);
  const upload = path === '/api/admin/notice-upload';
  const data = await body(request, upload || path === '/api/admin/publish' ? NOTICE_BODY_LIMIT : 8192);
  if (upload) return json(acceptNoticePart(session, data, time, bad));
  if (path==='/api/admin/publish') {
    const {category, requestId, days} = data;
    const title = typeof data.title==='string' ? data.title.trim() : '';
    const { content, document } = prepareNotice(data, session, time, bad);
    if (!title || title.length>48 ||
        !['日常公告','功能更新','维护通知'].includes(category) || ![0,1,7,30].includes(days) ||
        typeof requestId!=='string' || !/^[a-f0-9-]{36}$/.test(requestId)) bad('invalid-notice','请检查公告类型、标题、正文和有效期。');
    const expires = days ? time+days*DAY : null;
    // Check capacity and insert in one statement. A retried publish reuses its request ID.
    await db.prepare(`INSERT INTO site_notices(request_id,title,content,document_json,category,published_at,expires_at)
      SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM site_notices WHERE ${active})<8
      ON CONFLICT(request_id) DO NOTHING`).bind(requestId,title,content,document,category,time,expires,time).run();
    const row = await db.prepare('SELECT id,title,content,document_json,category,published_at,expires_at FROM site_notices WHERE request_id=?').bind(requestId).first();
    if (!row) bad('notice-limit','最多同时展示 8 条公告，请先撤回旧公告。',409);
    if (row.title!==title || row.content!==content || row.document_json!==document || row.category!==category ||
        (row.expires_at||0)!==(days ? row.published_at+days*DAY : 0)) bad('notice-conflict','请重新打开发布窗口。',409);
    if (session.upload?.id === requestId) delete session.upload;
    return json({id:row.id});
  }
  if (path==='/api/admin/withdraw' && Number.isSafeInteger(data.id)) {
    const result=await db.prepare('UPDATE site_notices SET withdrawn_at=? WHERE id=? AND '+active)
      .bind(time,data.id,time).run();
    if (!result.meta.changes) bad('notice-closed','公告已失效或已撤回。',409);
    return json({ok:true});
  }
  bad('unknown-action','未知操作。',404);
}

export async function noticeFeed(request, env, user, time, {bad,body,json}) {
  const db=env.DB;
  if (request.method==='GET') {
    const params = new URL(request.url).searchParams;
    if (params.has('detail')) return json(await readDocument(db, params.get('detail'), bad, {user,time}));
    const {results}=await db.prepare(`SELECT ${fields}, r.delivered_at AS delivered, r.read_at AS opened, r.confirmed_at AS confirmed
      FROM site_notices n LEFT JOIN notice_receipts r ON n.id=r.notice_id AND r.username=?
      WHERE ${active} ORDER BY id DESC LIMIT 8`).bind(user,time).all();
    return json({items:results,username:user});
  }
  if (request.method!=='POST') bad('unknown-action','未知操作。',405);
  const {id,event,username}=await body(request,1024);
  if (username!==user) bad('session-changed','登录账号已切换。',409);
  if (!Number.isSafeInteger(id) || id<1 || !['display','open','confirm'].includes(event)) bad('invalid-receipt','回执无效。');
  // A read also proves delivery. Never downgrade a read when another device reports later.
  await db.prepare(`INSERT INTO notice_receipts(notice_id,username,delivered_at,read_at,confirmed_at)
    SELECT id,?,?,?,? FROM site_notices WHERE id=? AND ${active}
    ON CONFLICT(notice_id,username) DO UPDATE SET
      read_at=COALESCE(notice_receipts.read_at, excluded.read_at),
      confirmed_at=COALESCE(notice_receipts.confirmed_at, excluded.confirmed_at)
    WHERE (notice_receipts.read_at IS NULL AND excluded.read_at IS NOT NULL)
       OR (notice_receipts.confirmed_at IS NULL AND excluded.confirmed_at IS NOT NULL)`)
    .bind(user,time,event==='display'?null:time,event==='confirm'?time:null,id,time).run();
  const receipt=await db.prepare(`SELECT read_at AS opened, confirmed_at AS confirmed FROM notice_receipts r JOIN site_notices n ON r.notice_id=n.id
    WHERE n.id=? AND r.username=? AND ${active}`).bind(id,user,time).first();
  if (!receipt) bad('notice-closed','公告已失效或已撤回。',410);
  return json({ok:true,opened:receipt.opened,confirmed:receipt.confirmed});
}
