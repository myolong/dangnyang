// 오래곁에 이야기방(보호자 게시판) 서버
// - 닉네임만으로 가입: 서버가 무작위 열쇠(token)를 주고, 서버에는 그 열쇠의 해시만 저장
// - 글·댓글·공감·신고·차단·탈퇴, 관리자 숨김·삭제·이용 정지
// - 이름·전화번호·이메일은 받지 않음. 가입 남용 방지를 위해 IP는 날마다 바뀌는 해시로만 하루 동안 셈
import { DurableObject } from "cloudflare:workers";

const CATS = { worry: "고민 나누기", happy: "오늘의 행복", tip: "돌봄 이야기", rainbow: "무지개다리" };
const LIM = { joinPerIpDay: 30, postsPerDay: 10, commentsPerDay: 60, reportsToHide: 3 };
const kst = (t = Date.now()) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
const enc = new TextEncoder();
export async function sha256(s) {
  const b = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const newToken = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((x) => x.toString(16).padStart(2, "0")).join("");
// 글자 정리: 앞뒤 공백, 제어문자 제거, 빈 줄 3개 이상은 2개로
const clean = (s, max) => String(s == null ? "" : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮]/g, "").replace(/\r\n?/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim().slice(0, max);
const NICK_BAN = /관리자|운영자|운영진|오래곁에|admin|공식/i;

class Err extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export class Community extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, nick TEXT NOT NULL, nickl TEXT NOT NULL UNIQUE, tok TEXT NOT NULL UNIQUE, created INTEGER, banned INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS posts (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT, cat TEXT, title TEXT, body TEXT, pet TEXT, created INTEGER, hidden INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS posts_uid ON posts(uid);
      CREATE TABLE IF NOT EXISTS comments (id INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER, uid TEXT, body TEXT, created INTEGER, hidden INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS comments_pid ON comments(pid);
      CREATE INDEX IF NOT EXISTS comments_uid ON comments(uid);
      CREATE TABLE IF NOT EXISTS likes (pid INTEGER, uid TEXT, PRIMARY KEY (pid, uid));
      CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, tid INTEGER, uid TEXT, reason TEXT, created INTEGER, done INTEGER DEFAULT 0, UNIQUE (kind, tid, uid));
      CREATE TABLE IF NOT EXISTS blocks (uid TEXT, bid TEXT, PRIMARY KEY (uid, bid));
      CREATE TABLE IF NOT EXISTS joins (ip TEXT, day TEXT, n INTEGER, PRIMARY KEY (ip, day));
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);`);
    // IP 해시용 비밀 소금: 이 저장소 안에서만 만들고 밖으로 내보내지 않음
    let salt = this.q1("SELECT v FROM meta WHERE k = 'salt'");
    if (!salt) { const v = newToken(); this.sql.exec("INSERT INTO meta (k, v) VALUES ('salt', ?)", v); salt = { v }; }
    this.salt = salt.v;
    // 글 수정 시각 칸 (처음 만든 저장소에는 없으므로 한 번만 추가)
    if (!this.q("PRAGMA table_info(posts)").some((c) => c.name === "edited")) this.sql.exec("ALTER TABLE posts ADD COLUMN edited INTEGER");
  }
  q(sql, ...a) { return this.sql.exec(sql, ...a).toArray(); }
  q1(sql, ...a) { return this.q(sql, ...a)[0] || null; }

  // 요청 하나를 처리: 바깥 워커가 토큰 해시와 IP 해시만 넘김
  async api(method, path, query, body, tokHash, ip) {
    // IP는 저장하지 않고, 날마다 바뀌는 해시로 바꿔 가입 횟수만 셈 (이틀 뒤 지움)
    const ipHash = await sha256(String(ip) + "|" + kst() + "|" + this.salt);
    try { return { status: 200, data: await this.route(method, path, query || {}, body || {}, tokHash, ipHash) }; }
    catch (e) { if (e instanceof Err) return { status: e.status, data: { error: e.message } }; throw e; }
  }
  me(tokHash, need) {
    const u = tokHash ? this.q1("SELECT id, nick, created, banned FROM users WHERE tok = ?", tokHash) : null;
    if (need && !u) throw new Err(401, "이야기방에 먼저 들어와 주세요");
    if (need === "write" && u.banned) throw new Err(403, "운영 원칙을 어겨 글쓰기가 멈춘 계정이에요");
    return u;
  }
  nickOk(nick) {
    const n = clean(nick, 12).replace(/\s+/g, " ");
    if (n.length < 2) throw new Err(400, "닉네임은 2글자 이상으로 해 주세요");
    if (NICK_BAN.test(n)) throw new Err(400, "쓸 수 없는 닉네임이에요");
    if (this.q1("SELECT id FROM users WHERE nickl = ?", n.toLowerCase())) throw new Err(409, "이미 누가 쓰고 있는 닉네임이에요");
    return n;
  }
  blockedBy(u) { return u ? this.q("SELECT bid FROM blocks WHERE uid = ?", u.id).map((r) => r.bid) : []; }

  route(method, path, query, body, tokHash, ipHash) {
    const m = path.match(/^\/api\/c\/([a-z]+)(?:\/(\d+))?(?:\/([a-z]+))?$/);
    if (!m) throw new Err(404, "없는 주소예요");
    const [, res, idStr, sub] = m, id = idStr ? +idStr : null;
    const key = method + " " + res + (id != null ? "/:id" : "") + (sub ? "/" + sub : "");
    switch (key) {
      case "POST join": return this.join(body, ipHash);
      case "POST restore": return this.restore(body);
      case "GET me": { const u = this.me(tokHash, true); return { me: u, blocks: this.q("SELECT u.id, u.nick FROM blocks b JOIN users u ON u.id = b.bid WHERE b.uid = ?", u.id) }; }
      case "POST nick": { const u = this.me(tokHash, "write"); const n = this.nickOk(body.nick); this.sql.exec("UPDATE users SET nick = ?, nickl = ? WHERE id = ?", n, n.toLowerCase(), u.id); return { ok: true, nick: n }; }
      case "POST leave": { const u = this.me(tokHash, true); this.removeUser(u.id); return { ok: true }; }
      case "GET posts": return this.list(this.me(tokHash), query);
      case "POST posts": return this.write(this.me(tokHash, "write"), body);
      case "GET posts/:id": return this.read(this.me(tokHash), id);
      case "POST posts/:id/edit": return this.edit(this.me(tokHash, "write"), id, body);
      case "POST posts/:id/del": { const u = this.me(tokHash, true); const p = this.q1("SELECT uid FROM posts WHERE id = ?", id); if (!p || p.uid !== u.id) throw new Err(403, "내 글만 지울 수 있어요"); this.delPost(id); return { ok: true }; }
      case "POST posts/:id/comments": return this.comment(this.me(tokHash, "write"), id, body);
      case "POST posts/:id/like": return this.like(this.me(tokHash, "write"), id);
      case "POST comments/:id/del": { const u = this.me(tokHash, true); const c = this.q1("SELECT uid FROM comments WHERE id = ?", id); if (!c || c.uid !== u.id) throw new Err(403, "내 댓글만 지울 수 있어요"); this.sql.exec("DELETE FROM comments WHERE id = ?", id); return { ok: true }; }
      case "POST report": return this.report(this.me(tokHash, true), body);
      case "POST block": { const u = this.me(tokHash, true); const b = String(body.uid || ""); if (!b || b === u.id || !this.q1("SELECT id FROM users WHERE id = ?", b)) throw new Err(400, "차단할 사람을 찾지 못했어요"); this.sql.exec("INSERT OR IGNORE INTO blocks (uid, bid) VALUES (?, ?)", u.id, b); return { ok: true }; }
      case "POST unblock": { const u = this.me(tokHash, true); this.sql.exec("DELETE FROM blocks WHERE uid = ? AND bid = ?", u.id, String(body.uid || "")); return { ok: true }; }
    }
    throw new Err(404, "없는 주소예요");
  }

  join(body, ipHash) {
    if (!body.agree) throw new Err(400, "운영 원칙에 동의해 주세요");
    const day = kst();
    this.sql.exec("DELETE FROM joins WHERE day < ?", kst(Date.now() - 2 * 86400e3));
    const j = this.q1("SELECT n FROM joins WHERE ip = ? AND day = ?", ipHash, day);
    if (j && j.n >= LIM.joinPerIpDay) throw new Err(429, "오늘은 여기서 더 가입할 수 없어요. 내일 다시 해 주세요");
    const nick = this.nickOk(body.nick), token = newToken(), id = newId();
    return sha256(token).then((h) => {
      this.sql.exec("INSERT INTO users (id, nick, nickl, tok, created) VALUES (?, ?, ?, ?, ?)", id, nick, nick.toLowerCase(), h, Date.now());
      this.sql.exec("INSERT INTO joins (ip, day, n) VALUES (?, ?, 1) ON CONFLICT(ip, day) DO UPDATE SET n = n + 1", ipHash, day);
      return { token, me: { id, nick } };
    });
  }
  restore(body) {
    return sha256(String(body.code || "").trim()).then((h) => {
      const u = this.q1("SELECT id, nick FROM users WHERE tok = ?", h);
      if (!u) throw new Err(404, "맞는 옮기기 코드가 없어요");
      return { ok: true, me: u };
    });
  }
  visible(u) {
    // 다른 사람에게 보이는 조건: 숨김 아님, 쓴 사람이 정지 아님, 내가 차단한 사람 아님 (내 글은 늘 보임)
    const bl = this.blockedBy(u);
    return { where: `(p.hidden = 0 AND w.banned = 0${bl.length ? ` AND p.uid NOT IN (${bl.map(() => "?").join(",")})` : ""}${u ? " OR p.uid = ?" : ""})`, args: u ? bl.concat(u.id) : bl, bl };
  }
  list(u, query) {
    const v = this.visible(u), args = v.args.slice();
    let where = v.where;
    if (CATS[query.cat]) { where += " AND p.cat = ?"; args.push(query.cat); }
    if (query.mine && u) { where += " AND p.uid = ?"; args.push(u.id); }
    if (+query.before > 0) { where += " AND p.id < ?"; args.push(+query.before); }
    const rows = this.q(`SELECT p.id, p.uid, p.cat, p.title, substr(p.body, 1, 120) AS ex, p.pet, p.created, p.edited, p.hidden, w.nick,
        (SELECT COUNT(*) FROM comments c JOIN users cw ON cw.id = c.uid WHERE c.pid = p.id AND c.hidden = 0 AND cw.banned = 0) AS ncom,
        (SELECT COUNT(*) FROM likes l WHERE l.pid = p.id) AS nlike
      FROM posts p JOIN users w ON w.id = p.uid WHERE ${where} ORDER BY p.id DESC LIMIT 21`, ...args);
    const more = rows.length > 20;
    return { posts: rows.slice(0, 20).map((r) => this.pub(r, u)), more, cats: CATS };
  }
  pub(r, u) { const o = Object.assign({}, r, { mine: !!(u && r.uid === u.id) }); if (!o.mine) delete o.hidden; return o; }
  read(u, id) {
    const v = this.visible(u);
    const p = this.q1(`SELECT p.id, p.uid, p.cat, p.title, p.body, p.pet, p.created, p.edited, p.hidden, w.nick, (SELECT COUNT(*) FROM likes l WHERE l.pid = p.id) AS nlike
      FROM posts p JOIN users w ON w.id = p.uid WHERE p.id = ? AND ${v.where}`, id, ...v.args);
    if (!p) throw new Err(404, "지워졌거나 볼 수 없는 글이에요");
    const cv = v.where.replace(/p\./g, "c.");
    const comments = this.q(`SELECT c.id, c.uid, c.body, c.created, c.hidden, w.nick FROM comments c JOIN users w ON w.id = c.uid WHERE c.pid = ? AND ${cv} ORDER BY c.id`, id, ...v.args).map((r) => this.pub(r, u));
    const liked = !!(u && this.q1("SELECT 1 AS x FROM likes WHERE pid = ? AND uid = ?", id, u.id));
    return { post: Object.assign(this.pub(p, u), { liked }), comments, cats: CATS };
  }
  fields(body) {
    const cat = CATS[body.cat] ? body.cat : "worry", title = clean(body.title, 60).replace(/\s+/g, " "), text = clean(body.body, 3000), pet = clean(body.pet, 30).replace(/\s+/g, " ");
    if (!title) throw new Err(400, "제목을 적어 주세요");
    if (text.length < 2) throw new Err(400, "내용을 적어 주세요");
    return { cat, title, text, pet };
  }
  edit(u, id, body) {
    const p = this.q1("SELECT uid FROM posts WHERE id = ?", id);
    if (!p || p.uid !== u.id) throw new Err(403, "내 글만 고칠 수 있어요");
    const f = this.fields(body);
    this.sql.exec("UPDATE posts SET cat = ?, title = ?, body = ?, pet = ?, edited = ? WHERE id = ?", f.cat, f.title, f.text, f.pet, Date.now(), id);
    return { ok: true, id };
  }
  write(u, body) {
    const cat = CATS[body.cat] ? body.cat : "worry", title = clean(body.title, 60).replace(/\s+/g, " "), text = clean(body.body, 3000), pet = clean(body.pet, 30).replace(/\s+/g, " ");
    if (!title) throw new Err(400, "제목을 적어 주세요");
    if (text.length < 2) throw new Err(400, "내용을 적어 주세요");
    const n = this.q1("SELECT COUNT(*) AS n FROM posts WHERE uid = ? AND created > ?", u.id, Date.now() - 86400e3).n;
    if (n >= LIM.postsPerDay) throw new Err(429, "하루에 쓸 수 있는 글 수를 넘었어요");
    const r = this.q1("INSERT INTO posts (uid, cat, title, body, pet, created) VALUES (?, ?, ?, ?, ?, ?) RETURNING id", u.id, cat, title, text, pet, Date.now());
    return { ok: true, id: r.id };
  }
  comment(u, pid, body) {
    const text = clean(body.body, 1000);
    if (!text) throw new Err(400, "댓글을 적어 주세요");
    if (!this.read(u, pid)) throw new Err(404, "글을 찾지 못했어요");
    const n = this.q1("SELECT COUNT(*) AS n FROM comments WHERE uid = ? AND created > ?", u.id, Date.now() - 86400e3).n;
    if (n >= LIM.commentsPerDay) throw new Err(429, "하루에 쓸 수 있는 댓글 수를 넘었어요");
    this.sql.exec("INSERT INTO comments (pid, uid, body, created) VALUES (?, ?, ?, ?)", pid, u.id, text, Date.now());
    return { ok: true };
  }
  like(u, pid) {
    this.read(u, pid);
    const had = this.q1("SELECT 1 AS x FROM likes WHERE pid = ? AND uid = ?", pid, u.id);
    if (had) this.sql.exec("DELETE FROM likes WHERE pid = ? AND uid = ?", pid, u.id); else this.sql.exec("INSERT INTO likes (pid, uid) VALUES (?, ?)", pid, u.id);
    return { ok: true, liked: !had, nlike: this.q1("SELECT COUNT(*) AS n FROM likes WHERE pid = ?", pid).n };
  }
  report(u, body) {
    const kind = body.kind === "comment" ? "comment" : "post", tid = +body.id, reason = clean(body.reason, 200);
    const t = this.q1(`SELECT uid FROM ${kind === "post" ? "posts" : "comments"} WHERE id = ?`, tid);
    if (!t) throw new Err(404, "이미 지워진 글이에요");
    if (t.uid === u.id) throw new Err(400, "내 글은 신고할 수 없어요");
    this.sql.exec("INSERT OR IGNORE INTO reports (kind, tid, uid, reason, created) VALUES (?, ?, ?, ?, ?)", kind, tid, u.id, reason, Date.now());
    // 서로 다른 사람 3명이 신고하면 관리자가 볼 때까지 자동으로 숨김
    const n = this.q1("SELECT COUNT(*) AS n FROM reports WHERE kind = ? AND tid = ? AND done = 0", kind, tid).n;
    if (n >= LIM.reportsToHide) this.sql.exec(`UPDATE ${kind === "post" ? "posts" : "comments"} SET hidden = 1 WHERE id = ?`, tid);
    return { ok: true };
  }
  delPost(id) {
    this.sql.exec("DELETE FROM comments WHERE pid = ?", id);
    this.sql.exec("DELETE FROM likes WHERE pid = ?", id);
    this.sql.exec("DELETE FROM posts WHERE id = ?", id);
  }
  removeUser(uid) {
    // 탈퇴: 계정과 쓴 글·댓글·공감·신고·차단 기록을 모두 지움
    this.q("SELECT id FROM posts WHERE uid = ?", uid).forEach((p) => this.delPost(p.id));
    this.sql.exec("DELETE FROM comments WHERE uid = ?", uid);
    this.sql.exec("DELETE FROM likes WHERE uid = ?", uid);
    this.sql.exec("DELETE FROM reports WHERE uid = ?", uid);
    this.sql.exec("DELETE FROM blocks WHERE uid = ? OR bid = ?", uid, uid);
    this.sql.exec("DELETE FROM users WHERE id = ?", uid);
  }

  // ---------- 관리자 ----------
  admin(action, b) {
    const T = (k) => (k === "comment" ? "comments" : "posts");
    switch (action) {
      case "overview": {
        const reports = this.q(`SELECT r.kind, r.tid, COUNT(*) AS n, group_concat(r.reason, ' / ') AS reasons, MAX(r.created) AS last,
            COALESCE(p.title, c.body) AS text, COALESCE(p.hidden, c.hidden) AS hidden, COALESCE(p.uid, c.uid) AS uid, COALESCE(c.pid, p.id) AS pid
          FROM reports r LEFT JOIN posts p ON r.kind = 'post' AND p.id = r.tid LEFT JOIN comments c ON r.kind = 'comment' AND c.id = r.tid
          WHERE r.done = 0 AND (p.id IS NOT NULL OR c.id IS NOT NULL) GROUP BY r.kind, r.tid ORDER BY last DESC LIMIT 100`);
        const recent = this.q(`SELECT * FROM (SELECT 'post' AS kind, p.id, p.id AS pid, p.uid, p.title || ' — ' || substr(p.body, 1, 200) AS text, p.created, p.hidden FROM posts p
            UNION ALL SELECT 'comment', c.id, c.pid, c.uid, substr(c.body, 1, 200), c.created, c.hidden FROM comments c) ORDER BY created DESC LIMIT 80`);
        const users = {}; this.q("SELECT id, nick, banned, created FROM users").forEach((u) => (users[u.id] = u));
        const counts = { users: Object.keys(users).length, posts: this.q1("SELECT COUNT(*) AS n FROM posts").n, comments: this.q1("SELECT COUNT(*) AS n FROM comments").n };
        reports.concat(recent).forEach((r) => { const u = users[r.uid]; r.nick = u ? u.nick : "(탈퇴)"; r.banned = u ? u.banned : 0; });
        return { reports, recent, counts };
      }
      case "hide": this.sql.exec(`UPDATE ${T(b.kind)} SET hidden = ? WHERE id = ?`, b.hidden ? 1 : 0, +b.id); this.sql.exec("UPDATE reports SET done = 1 WHERE kind = ? AND tid = ?", b.kind === "comment" ? "comment" : "post", +b.id); return { ok: true };
      case "del": if (b.kind === "comment") this.sql.exec("DELETE FROM comments WHERE id = ?", +b.id); else this.delPost(+b.id); this.sql.exec("UPDATE reports SET done = 1 WHERE kind = ? AND tid = ?", b.kind === "comment" ? "comment" : "post", +b.id); return { ok: true };
      case "dismiss": this.sql.exec("UPDATE reports SET done = 1 WHERE kind = ? AND tid = ?", b.kind === "comment" ? "comment" : "post", +b.id); return { ok: true };
      case "ban": this.sql.exec("UPDATE users SET banned = ? WHERE id = ?", b.banned ? 1 : 0, String(b.uid)); return { ok: true };
    }
    return { error: "없는 동작" };
  }
}

// ---------- 바깥 워커에서 부르는 부분 ----------
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

export async function handleCommunity(req, env, url) {
  const stub = env.COMMUNITY.get(env.COMMUNITY.idFromName("main"));
  if (url.pathname.startsWith("/api/admin/")) {
    const key = req.headers.get("x-admin-key") || "";
    if (!env.ADMIN_KEY_HASH || !key || (await sha256(key)) !== env.ADMIN_KEY_HASH) return json({ error: "관리자 열쇠가 맞지 않아요" }, 401);
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    return json(await stub.admin(url.pathname.slice("/api/admin/".length), body));
  }
  if (!["GET", "POST"].includes(req.method)) return json({ error: "지원하지 않는 방식" }, 405);
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const tokHash = auth ? await sha256(auth) : null;
  const ip = req.headers.get("cf-connecting-ip") || "?";
  let body = {};
  if (req.method === "POST") { const t = await req.text(); if (t.length > 20000) return json({ error: "글이 너무 길어요" }, 413); try { body = t ? JSON.parse(t) : {}; } catch { return json({ error: "잘못된 요청" }, 400); } }
  const r = await stub.api(req.method, url.pathname, Object.fromEntries(url.searchParams), body, tokHash, ip);
  return json(r.data, r.status);
}

// ---------- 관리 화면 (/admin): 열쇠를 넣으면 신고·최근 글을 보고 숨김·삭제·정지 ----------
export const adminPage = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>이야기방 관리</title>
<style>body{margin:0;background:#F1ECE3;color:#2F2A24;font-family:system-ui,sans-serif;padding:16px;max-width:640px;margin:auto;font-size:14px}h1{font-size:19px}h2{font-size:15px;margin:22px 0 8px}
.c{background:#FBF8F1;border:1px solid #E3D9C6;border-radius:8px;padding:10px 12px;margin-bottom:8px}.m{color:#7F7466;font-size:12px}.t{white-space:pre-wrap;word-break:break-all;margin:6px 0}
button{font:inherit;font-size:12.5px;border:1px solid #E3D9C6;background:#fff;border-radius:6px;padding:5px 9px;margin:2px 4px 0 0}button.r{color:#A2452B;border-color:#A2452B}input{font:inherit;padding:8px;border:1px solid #E3D9C6;border-radius:6px;width:60%}
.h{background:#F6E6DF}.n{display:flex;gap:8px}.n div{flex:1;background:#fff;border-radius:8px;padding:8px;text-align:center}.n b{display:block;font-size:22px;color:#4F6B4A}</style></head><body>
<h1>오래곁에 이야기방 관리</h1><div id="login"><p class="m">관리자 열쇠를 넣어 주세요. 이 창을 닫으면 다시 넣어야 해요.</p><input id="k" type="password" autocomplete="off"> <button id="go">열기</button></div><div id="out"></div>
<script>
var K=sessionStorage.getItem('ak')||'';var $=function(s){return document.querySelector(s)};
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function d(t){var x=new Date(t);return (x.getMonth()+1)+'/'+x.getDate()+' '+String(x.getHours()).padStart(2,'0')+':'+String(x.getMinutes()).padStart(2,'0')}
function api(a,b){return fetch('/api/admin/'+a,{method:b?'POST':'GET',headers:{'x-admin-key':K,'content-type':'application/json'},body:b?JSON.stringify(b):undefined}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||'오류');return j})})}
function btns(r){return '<button data-a="hide" data-k="'+r.kind+'" data-i="'+r.id+'" data-h="'+(r.hidden?0:1)+'">'+(r.hidden?'다시 보이기':'숨기기')+'</button><button class="r" data-a="del" data-k="'+r.kind+'" data-i="'+r.id+'">삭제</button><button data-a="ban" data-u="'+r.uid+'" data-b="'+(r.banned?0:1)+'">'+(r.banned?'정지 풀기':'이 사람 정지')+'</button>'}
function load(){api('overview').then(function(o){$('#login').hidden=true;sessionStorage.setItem('ak',K);
var h='<div class="n"><div><b>'+o.counts.users+'</b>가입</div><div><b>'+o.counts.posts+'</b>글</div><div><b>'+o.counts.comments+'</b>댓글</div></div>';
h+='<h2>처리할 신고 '+o.reports.length+'건</h2>'+(o.reports.length?'':'<p class="m">없어요.</p>');
o.reports.forEach(function(r){r.id=r.tid;h+='<div class="c'+(r.hidden?' h':'')+'"><div class="m">'+(r.kind==='post'?'글':'댓글')+' #'+r.tid+' · '+esc(r.nick)+(r.banned?' (정지됨)':'')+' · 신고 '+r.n+'명'+(r.hidden?' · 숨겨짐':'')+'</div><div class="t">'+esc(r.text||'(이미 지워짐)')+'</div><div class="m">신고 이유: '+esc(r.reasons||'-')+'</div>'+(r.text?btns(r):'')+'<button data-a="dismiss" data-k="'+r.kind+'" data-i="'+r.tid+'">문제없음</button></div>'});
h+='<h2>최근 글·댓글</h2>';o.recent.forEach(function(r){h+='<div class="c'+(r.hidden?' h':'')+'"><div class="m">'+(r.kind==='post'?'글':'댓글')+' #'+r.id+' · '+esc(r.nick)+(r.banned?' (정지됨)':'')+' · '+d(r.created)+(r.hidden?' · 숨겨짐':'')+'</div><div class="t">'+esc(r.text)+'</div>'+btns(r)+'</div>'});
$('#out').innerHTML=h}).catch(function(e){$('#login').hidden=false;$('#out').innerHTML='<p class="m">'+esc(e.message)+'</p>'})}
$('#go').onclick=function(){K=$('#k').value.trim();load()};
document.addEventListener('click',function(e){var b=e.target.closest('button[data-a]');if(!b)return;var a=b.dataset.a,body;
if(a==='del'&&!confirm('정말 지울까요? 되돌릴 수 없어요'))return;
if(a==='ban')body={uid:b.dataset.u,banned:b.dataset.b==='1'};else body={kind:b.dataset.k,id:+b.dataset.i,hidden:b.dataset.h==='1'};
api(a,body).then(load).catch(function(e){alert(e.message)})});
if(K)load();
</script></body></html>`;
