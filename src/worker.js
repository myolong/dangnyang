// 오래곁에 방문·설치 집계 (개인정보 없음: 브라우저가 만든 무작위 번호만 받음, IP·기기정보 저장 안 함)
import { DurableObject } from "cloudflare:workers";
import { handleCommunity, adminPage } from "./community.js";
export { Community } from "./community.js";

const kst = (t = Date.now()) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);

export class Counter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, first TEXT, last TEXT, inst TEXT);
      CREATE TABLE IF NOT EXISTS days (day TEXT, id TEXT, PRIMARY KEY (day, id));`);
    // 2026-12-30 나눠 세기: play·home = 그 방법으로 처음 연 날, own = 운영자 기기(숫자에서 뺌)
    const cols = this.sql.exec("SELECT name FROM pragma_table_info('devices')").toArray().map((r) => r.name);
    for (const [c, t] of [["play", "TEXT"], ["home", "TEXT"], ["own", "INTEGER NOT NULL DEFAULT 0"]]) if (!cols.includes(c)) this.sql.exec(`ALTER TABLE devices ADD COLUMN ${c} ${t}`);
  }
  // via: "play"(Play 앱) | "home"(홈 화면 아이콘) | null(브라우저, 또는 나눠 세기 전의 옛 화면)
  hit(id, installed, via) {
    const d = kst();
    this.sql.exec("INSERT INTO devices (id, first, last, inst) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET last = excluded.last, inst = COALESCE(devices.inst, excluded.inst)", id, d, d, installed ? d : null);
    // 나눠 세기 전에 설치된 기기는 처음 구분된 쪽에 원래 설치일을 물려줌 (오늘 새로 설치한 것처럼 보이지 않게)
    if (via === "play") this.sql.exec("UPDATE devices SET play = CASE WHEN home IS NULL THEN inst ELSE ? END WHERE id = ? AND play IS NULL", d, id);
    if (via === "home") this.sql.exec("UPDATE devices SET home = CASE WHEN play IS NULL THEN inst ELSE ? END WHERE id = ? AND home IS NULL", d, id);
    this.sql.exec("INSERT OR IGNORE INTO days (day, id) VALUES (?, ?)", d, id);
  }
  // 운영자 기기 빼기: own 이 true/false 면 바꾸고, 없으면 지금 상태만 알려 줌
  own(id, own) {
    if (own === true) { const d = kst(); this.sql.exec("INSERT INTO devices (id, first, last, own) VALUES (?, ?, ?, 1) ON CONFLICT(id) DO UPDATE SET own = 1", id, d, d); }
    if (own === false) this.sql.exec("UPDATE devices SET own = 0 WHERE id = ?", id);
    const r = this.sql.exec("SELECT own, play, home FROM devices WHERE id = ?", id).toArray()[0];
    return { own: !!(r && r.own), play: !!(r && r.play), home: !!(r && r.home) };
  }
  stats() {
    const dev = (w, ...a) => this.sql.exec("SELECT COUNT(*) n FROM devices WHERE own = 0 AND " + w, ...a).one().n;
    const act = (w, a) => this.sql.exec("SELECT COUNT(DISTINCT days.id) n FROM days JOIN devices ON devices.id = days.id WHERE devices.own = 0 AND " + w, a).one().n;
    const OLD = "inst IS NOT NULL AND play IS NULL AND home IS NULL";
    const rows = [];
    for (let i = 0; i < 14; i++) {
      const d = kst(Date.now() - i * 86400e3);
      rows.push({ d, v: act("day = ?", d), nw: dev("first = ?", d), play: dev("play = ?", d), home: dev("home = ?", d), old: dev(OLD + " AND inst = ?", d) });
    }
    return { total: dev("1"), play: dev("play IS NOT NULL"), home: dev("home IS NOT NULL"), old: dev(OLD), week: act("day >= ?", kst(Date.now() - 6 * 86400e3)), mine: this.sql.exec("SELECT COUNT(*) n FROM devices WHERE own = 1").one().n, rows };
  }
}

const card = (n, a, b) => `<div class="c"><b>${n}</b><span>${a}<br>${b}</span></div>`;
const page = (s) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>오래곁에 숫자</title>
<style>body{margin:0;background:#F1ECE3;color:#2F2A24;font-family:system-ui,sans-serif;padding:20px 16px;max-width:520px;margin:auto;word-break:keep-all}h1{font-size:20px}.g{display:grid;grid-template-columns:repeat(2,1fr);gap:8px}.c{background:#fff;border-radius:12px;padding:12px;text-align:center}.c b{display:block;font-size:28px;color:#4F6B4A}.c span{font-size:12px}table{width:100%;border-collapse:collapse;margin-top:16px;background:#fff;border-radius:12px;overflow:hidden}td,th{padding:8px 6px;text-align:right;border-bottom:1px solid #eee;font-size:14px}th{font-size:12px}td:first-child,th:first-child{text-align:left}p{font-size:12px;color:#7a7268;line-height:1.6}.me{background:#fff;border-radius:12px;padding:14px;margin-top:16px;font-size:14px;line-height:1.5}.me button{display:block;width:100%;margin-top:10px;padding:12px;border:0;border-radius:10px;background:#4F6B4A;color:#fff;font:600 15px system-ui,sans-serif}.me button.off{background:#E3D9C6;color:#2F2A24}</style></head><body>
<h1>오래곁에 사용 숫자</h1><div class="g">${card(s.play, "Play 앱", "(누적)")}${card(s.home, "홈 화면 설치", "(누적)")}${card(s.total, "방문한 기기", "(누적)")}${card(s.week, "최근 7일", "연 기기")}</div>
${s.old ? `<p>나눠 세기 전에 설치해 어느 쪽인지 모르는 기기가 <b>${s.old}대</b> 더 있습니다. 그 기기로 앱을 다시 열면 알맞은 칸으로 옮겨집니다.</p>` : ""}
<table><tr><th>날짜</th><th>연 기기</th><th>처음 온<br>기기</th><th>새<br>Play 앱</th><th>새 홈<br>화면</th>${s.old ? "<th>구분<br>모름</th>" : ""}</tr>${s.rows.map((r) => `<tr><td>${r.d.slice(5).replace("-", "/")}</td><td>${r.v}</td><td>${r.nw}</td><td>${r.play}</td><td>${r.home}</td>${s.old ? `<td>${r.old}</td>` : ""}</tr>`).join("")}</table>
<div class="me"><div id="me">이 기기 상태를 확인하고 있어요</div><button id="mb" type="button" hidden></button></div>
<p>위 숫자는 모두 운영자 기기로 빼 둔 ${s.mine}대를 뺀 값입니다. 한국 시간 기준입니다. 같은 폰이라도 브라우저를 바꾸거나 기록을 지우면 다른 기기로 셉니다. 한 폰에서 Play 앱과 홈 화면 아이콘을 둘 다 쓰면 양쪽에 한 번씩 셉니다. Google이 앱을 점검하려고 연 기기도 Play 앱에 섞일 수 있습니다. 이름·전화번호·IP 같은 개인정보는 모으지 않습니다.</p>
<script>(function(){var k="orae-anon",id=null,me=document.getElementById("me"),b=document.getElementById("mb"),cur=false;
try{id=localStorage.getItem(k)}catch(e){}
function show(r){cur=r.own;var w=[];if(r.play)w.push("Play 앱");if(r.home)w.push("홈 화면 아이콘");var t=w.length?" (이 기기에서 연 기록: "+w.join(", ")+")":"";me.textContent=(cur?"이 기기는 숫자에서 빠져 있어요.":"내 폰·PC라면 숫자에서 뺄 수 있어요.")+t;b.textContent=cur?"다시 숫자에 넣기":"이 기기는 내 것, 숫자에서 빼기";b.className=cur?"off":"";b.hidden=false}
function call(own){return fetch("/api/own",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id:id,own:own})}).then(function(r){if(!r.ok)throw 0;return r.json()})}
function fail(){me.textContent="이 기기 상태를 바꾸지 못했어요. 잠시 뒤 새로고침해 주세요."}
b.onclick=function(){b.disabled=true;try{if(!id){id=Array.from(crypto.getRandomValues(new Uint8Array(12)),function(x){return x.toString(36).padStart(2,"0")}).join("");localStorage.setItem(k,id)}}catch(e){fail();b.disabled=false;return}call(!cur).then(function(){location.reload()}).catch(function(){fail();b.disabled=false})};
if(id)call().then(show).catch(fail);else show({own:false})})()</script></body></html>`;

export default {
  async fetch(req, env) {
    try { return await handle(req, env); } catch (e) { return new Response("잠시 문제가 생겼어요: " + (e && e.message), { status: 500, headers: { "content-type": "text/plain; charset=utf-8" } }); }
  },
};

const okId = (id) => typeof id === "string" && /^[a-z0-9]{12,40}$/.test(id);

async function handle(req, env) {
    const url = new URL(req.url);
    const stub = env.COUNTER.get(env.COUNTER.idFromName("main"));
    if (url.pathname === "/api/hit" && req.method === "POST") {
      try {
        const b = await req.json();
        if (okId(b.id)) await stub.hit(b.id, b.app === true, b.app === true && (b.via === "play" || b.via === "home") ? b.via : null);
      } catch {}
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/own" && req.method === "POST") {
      const b = await req.json().catch(() => null);
      if (!b || !okId(b.id)) return new Response(null, { status: 400 });
      return Response.json(await stub.own(b.id, b.own), { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname.startsWith("/api/c/") || url.pathname.startsWith("/api/admin/")) return handleCommunity(req, env, url);
    if (url.pathname === "/admin") return new Response(adminPage, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
    if (url.pathname === "/stats") {
      return new Response(page(await stub.stats()), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }
    return env.ASSETS.fetch(req);
}
