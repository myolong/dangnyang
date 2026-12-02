// 오래곁에 이야기방: 보호자끼리 어려움·행복을 나누는 게시판 (서버 /api/c/*)
// 돌봄 기록과는 따로 움직임. 기록은 계속 이 휴대폰에만 있고, 이야기방 글만 서버에 저장됨
(function () {
  "use strict";
  const TK = "orae-comm";
  const CATS = { worry: "고민 나누기", happy: "오늘의 행복", tip: "돌봄 이야기", rainbow: "무지개다리" };
  const CAT_HINT = { worry: "힘든 일, 걱정되는 일을 털어놓아요", happy: "오늘 웃게 해 준 순간을 나눠요", tip: "돌보면서 알게 된 것을 나눠요", rainbow: "먼저 떠난 아이를 함께 기억해요" };
  const REASONS = ["욕설·비방·괴롭힘", "광고·홍보", "음란하거나 불쾌한 내용", "위험한 돌봄·의료 정보", "개인정보 노출", "기타"];
  const st = { view: "list", cat: "", posts: [], more: false, loaded: false, loading: false, post: null, comments: [], err: "", report: null, confirm: null, me: null, blocks: [], draft: null, back: "list" };
  let tok = null, el = null, ctx = { pets: () => [] };
  try { const s = JSON.parse(localStorage.getItem(TK) || "null"); if (s && s.token) { tok = s.token; st.me = s.me || null; } } catch (e) {}
  const saveTok = () => { try { tok ? localStorage.setItem(TK, JSON.stringify({ token: tok, me: st.me })) : localStorage.removeItem(TK); } catch (e) {} };

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ago = (t) => { const m = Math.floor((Date.now() - t) / 60000); if (m < 1) return "방금"; if (m < 60) return m + "분 전"; if (m < 1440) return Math.floor(m / 60) + "시간 전"; const d = new Date(t), n = new Date(); return (d.getFullYear() !== n.getFullYear() ? d.getFullYear() + "." : "") + (d.getMonth() + 1) + "." + d.getDate(); };
  function toast(msg) { const t = document.getElementById("toast"); if (!t) return; t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2200); }
  async function api(path, body) {
    const r = await fetch("/api/c/" + path, { method: body ? "POST" : "GET", headers: Object.assign({ "content-type": "application/json" }, tok ? { authorization: "Bearer " + tok } : {}), body: body ? JSON.stringify(body) : undefined });
    let j = {}; try { j = await r.json(); } catch (e) {}
    if (r.status === 401 && tok) { tok = null; st.me = null; saveTok(); }
    if (!r.ok) throw new Error(j.error || "잠시 연결이 안 돼요. 조금 뒤 다시 해 주세요");
    return j;
  }
  const fail = (e) => { toast(e.message || "연결이 안 돼요"); };
  const offline = () => `<div class="card note" style="margin:0">인터넷에 연결되면 이야기방을 볼 수 있어요.</div>`;

  // ---------- 화면 ----------
  function draw() { if (!el || !document.body.contains(el)) return; el.innerHTML = view(); }
  function view() {
    if (st.view === "join") return vJoin();
    if (st.view === "write") return vWrite();
    if (st.view === "post") return vPost();
    if (st.view === "account") return vAccount();
    return vList();
  }
  const meta = (p) => `<span>${esc(p.nick)}</span>${p.pet ? `<span>${esc(p.pet)}</span>` : ""}<span>${ago(p.created)}${p.edited ? " · 수정됨" : ""}</span>`;
  function vList() {
    const chips = [["", "전체"]].concat(Object.entries(CATS)).map(([k, t]) => `<button type="button" data-cm="cat" data-cmk="${k}" aria-pressed="${st.cat === k}">${t}</button>`).join("");
    const list = !st.loaded ? (st.err ? offline() : `<div class="note">불러오는 중…</div>`) : st.posts.length ? st.posts.map((p) => `<button type="button" class="cmpost" data-cm="open" data-cmid="${p.id}">
        <span class="cmcat">${esc(CATS[p.cat] || "")}${p.hidden ? " · 신고로 가려짐" : ""}</span><b>${esc(p.title)}</b><span class="cmex">${esc(p.ex)}</span>
        <span class="cmmeta">${meta(p)}<span class="cmn">공감 ${p.nlike} · 댓글 ${p.ncom}</span></span></button>`).join("") + (st.more ? `<button class="btn ghost" type="button" data-cm="more" style="width:100%;margin-top:8px">더 보기</button>` : "")
      : `<div class="card note" style="margin:0">${st.cat ? "이 주제엔 아직 글이 없어요." : "아직 글이 없어요."} 첫 이야기를 남겨 주세요.</div>`;
    return `<section class="cm"><div class="cmhead"><div><h2 style="margin:0"><span><span class="en">TALK</span>보호자 이야기방</span></h2><p class="note" style="margin:2px 0 0">나이 들고 아픈 아이를 돌보는 분들이 서로 기대는 곳이에요.</p></div>
      <button class="iconbtn" type="button" data-cm="${st.me ? "account" : "join"}">${st.me ? esc(st.me.nick) : "들어가기"}</button></div>
      <div class="cmchips" role="group" aria-label="주제">${chips}</div>
      ${st.cat ? `<p class="note" style="margin:0 0 8px">${CAT_HINT[st.cat]}</p>` : ""}
      <button class="btn cmwrite" type="button" data-cm="write">+ 이야기 쓰기</button>
      <div class="cmlist">${list}</div></section>`;
  }
  function actions(kind, x) {
    if (x.mine) return (kind === "post" ? `<button class="linkbtn" type="button" data-cm="edit">수정</button>` : "") + (st.confirm === "del" + kind + x.id ? `<button class="linkbtn danger" type="button" data-cm="del" data-cmk="${kind}" data-cmid="${x.id}">한 번 더 누르면 지워져요</button>` : `<button class="linkbtn" type="button" data-cm="ask" data-cmk="del${kind}${x.id}">지우기</button>`);
    return `<button class="linkbtn" type="button" data-cm="report" data-cmk="${kind}" data-cmid="${x.id}">신고</button>` +
      (st.confirm === "block" + x.uid ? `<button class="linkbtn danger" type="button" data-cm="block" data-cmu="${x.uid}" data-cmk="${esc(x.nick)}">한 번 더 누르면 ${esc(x.nick)}님 글이 안 보여요</button>` : `<button class="linkbtn" type="button" data-cm="ask" data-cmk="block${x.uid}">차단</button>`);
  }
  function reportBox(kind, id) {
    if (!st.report || st.report.kind !== kind || st.report.id !== id) return "";
    return `<form class="form card cmreport" id="cm-report"><b style="font-size:13.5px">왜 신고하나요?</b>${REASONS.map((r, i) => `<label class="sw"><input type="radio" name="cmr" value="${esc(r)}" ${i === 0 ? "checked" : ""}> ${esc(r)}</label>`).join("")}
      <div class="r"><button class="btn" type="submit">신고하기</button><button class="btn ghost" type="button" data-cm="report-x">닫기</button></div><div class="note" style="margin:0">운영자가 확인하고 운영 원칙에 어긋나면 지워요. 여러 분이 신고한 글은 확인 전까지 가려져요.</div></form>`;
  }
  function vPost() {
    const p = st.post;
    if (!p) return `<section class="cm"><button class="linkbtn" type="button" data-cm="list">← 목록</button>${st.err ? `<div class="card note">${esc(st.err)}</div>` : `<div class="note">불러오는 중…</div>`}</section>`;
    const cs = st.comments.map((c) => `<div class="cmc"><div class="cmmeta">${meta(c)}${c.hidden ? "<span>신고로 가려짐</span>" : ""}</div><div class="cmbody">${esc(c.body)}</div><div class="cmact">${actions("comment", c)}</div>${reportBox("comment", c.id)}</div>`).join("");
    return `<section class="cm"><button class="linkbtn" type="button" data-cm="list">← 목록</button>
      <article class="card cmart"><span class="cmcat">${esc(CATS[p.cat] || "")}${p.hidden ? " · 신고로 가려짐(나에게만 보여요)" : ""}</span><h1>${esc(p.title)}</h1><div class="cmmeta">${meta(p)}</div><div class="cmbody">${esc(p.body)}</div>
        <div class="cmact"><button class="cmlike" type="button" data-cm="like" aria-pressed="${!!p.liked}">${p.liked ? "♥" : "♡"} 공감 ${p.nlike}</button>${actions("post", p)}</div>${reportBox("post", p.id)}</article>
      <h2 style="margin-top:16px"><span>댓글 ${st.comments.length}</span></h2><div class="cmcs">${cs || '<div class="note" style="margin:0 0 8px">첫 댓글로 마음을 전해 주세요.</div>'}</div>
      ${st.me ? `<form class="form cmcform" id="cm-comment"><label class="sr" for="cm-ctext">댓글</label><textarea id="cm-ctext" rows="2" maxlength="1000" placeholder="따뜻한 한마디를 남겨 주세요"></textarea><div class="r"><button class="btn" type="submit">댓글 달기</button></div></form>`
        : `<button class="btn ghost" type="button" data-cm="join" style="width:100%">댓글을 달려면 이야기방에 들어오세요</button>`}</section>`;
  }
  function vWrite() {
    const d = st.draft || {}, pets = ctx.pets(), ed = !!st.editId;
    if (d.pet && !pets.includes(d.pet)) pets.unshift(d.pet);
    return `<section class="cm"><button class="linkbtn" type="button" data-cm="${ed ? "back" : "list"}">← ${ed ? "글로 돌아가기" : "목록"}</button><h2 style="margin-top:8px"><span>${ed ? "이야기 고치기" : "이야기 쓰기"}</span></h2>
      <form class="form card" id="cm-write"><label>주제<select id="cm-cat">${Object.entries(CATS).map(([k, t]) => `<option value="${k}" ${(d.cat || st.cat || "worry") === k ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label>제목<input id="cm-title" maxlength="60" autocomplete="off" value="${esc(d.title || "")}" placeholder="예: 밤마다 우는 아이, 어떻게 하세요?"></label>
        <label>내용<textarea id="cm-body" rows="8" maxlength="3000" placeholder="편하게 적어 주세요">${esc(d.body || "")}</textarea></label>
        ${pets.length ? `<label>어떤 아이 이야기인가요? (선택)<select id="cm-pet"><option value="">밝히지 않기</option>${pets.map((t) => `<option ${d.pet === t ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>` : ""}
        <div class="note" style="margin:0">전화번호·주소처럼 나를 알 수 있는 정보는 적지 마세요. 아이 건강에 대한 판단은 꼭 다니는 동물병원 수의사와 상의해 주세요.</div>
        <div class="r"><button class="btn" type="submit">${ed ? "고친 내용 저장" : "올리기"}</button></div></form></section>`;
  }
  function vJoin() {
    return `<section class="cm"><button class="linkbtn" type="button" data-cm="list">← 목록</button><h2 style="margin-top:8px"><span>이야기방에 들어가기</span></h2>
      <form class="form card" id="cm-join"><label>닉네임 (2~12글자)<input id="cm-nick" maxlength="12" autocomplete="off" placeholder="예: 보리엄마"></label>
        <div class="note" style="margin:0">이름·전화번호·이메일은 받지 않아요. 닉네임만 정하면 바로 글을 쓸 수 있어요.</div>
        <div class="cmrules"><b>이야기방 약속</b><ul><li>서로의 아이와 선택을 존중해요. 비난·욕설·괴롭힘은 지워요.</li><li>광고·홍보, 음란하거나 불쾌한 글은 올릴 수 없어요.</li><li>약·치료는 수의사와 상의하도록 권해요. 위험한 정보는 지워요.</li><li>약속을 어기면 예고 없이 글을 지우고 글쓰기를 막을 수 있어요.</li></ul></div>
        <label class="sw"><input type="checkbox" id="cm-agree"> <span>만 14세 이상이고, <a href="/terms" target="_blank">이용약관</a>과 <a href="/privacy" target="_blank">개인정보처리방침</a>을 읽었고 약속을 지킬게요</span></label>
        <div class="r"><button class="btn" type="submit">들어가기</button></div></form>
      <details class="card cmrestore"><summary>다른 휴대폰에서 쓰던 계정이 있어요</summary><form class="form" id="cm-restore" style="margin-top:10px"><label>옮기기 코드<input id="cm-code" autocomplete="off" placeholder="예전 휴대폰의 내 정보에서 복사한 코드"></label><div class="r"><button class="btn ghost" type="submit">계정 옮겨오기</button></div></form></details></section>`;
  }
  function vAccount() {
    const bl = st.blocks.map((b) => `<div class="row"><span class="what">${esc(b.nick)}</span><button class="iconbtn" type="button" data-cm="unblock" data-cmu="${b.id}">차단 풀기</button></div>`).join("");
    return `<section class="cm"><button class="linkbtn" type="button" data-cm="list">← 목록</button><h2 style="margin-top:8px"><span>이야기방 내 정보</span></h2>
      <form class="form card" id="cm-nickform"><label>닉네임<input id="cm-newnick" maxlength="12" autocomplete="off" value="${esc(st.me ? st.me.nick : "")}"></label><div class="r"><button class="btn ghost" type="submit">닉네임 바꾸기</button><button class="btn ghost" type="button" data-cm="mine">내가 쓴 글</button></div></form>
      <h2 style="margin-top:16px"><span>옮기기 코드</span></h2><div class="card"><div class="note" style="margin:0 0 8px">휴대폰을 바꾸거나 앱을 다시 깔았을 때 이 코드를 넣으면 같은 계정으로 이어져요. 다른 사람에게 알려 주지 마세요.</div>
        <div class="cmcode">${st.showCode ? esc(tok) : "••••••••••••"}</div><div class="r" style="display:flex;gap:8px;margin-top:8px"><button class="btn ghost" type="button" data-cm="showcode">${st.showCode ? "가리기" : "보기"}</button><button class="btn ghost" type="button" data-cm="copycode">복사</button></div></div>
      <h2 style="margin-top:16px"><span>차단한 사람</span></h2><div class="list">${bl || '<div class="row"><span class="what note" style="margin:0">없어요</span></div>'}</div>
      <h2 style="margin-top:16px"><span>약관·정책</span></h2><div class="card" style="display:flex;gap:14px;flex-wrap:wrap"><a href="/terms" target="_blank">이용약관</a><a href="/privacy" target="_blank">개인정보처리방침</a><a href="https://ig.me/m/oraegyeote" target="_blank" rel="noopener">운영자에게 문의</a></div>
      <section><button class="btn ghost danger" type="button" data-cm="leave">${st.confirm === "leave" ? "정말 탈퇴할까요? 한 번 더 누르면 내 글·댓글이 모두 지워져요" : "이야기방 탈퇴"}</button>
      <div class="note">탈퇴하면 계정과 내가 쓴 글·댓글·공감이 바로 지워지고 되돌릴 수 없어요. 돌봄 기록은 그대로 남아요.</div></section></section>`;
  }

  // ---------- 불러오기 ----------
  async function loadList(append) {
    if (st.loading) return; st.loading = true; st.err = "";
    try {
      const qs = new URLSearchParams(); if (st.cat) qs.set("cat", st.cat); if (st.mine) qs.set("mine", "1"); if (append && st.posts.length) qs.set("before", st.posts[st.posts.length - 1].id);
      const j = await api("posts?" + qs);
      st.posts = append ? st.posts.concat(j.posts) : j.posts; st.more = j.more; st.loaded = true;
    } catch (e) { st.err = e.message; } finally { st.loading = false; draw(); }
  }
  async function openPost(id) {
    st.view = "post"; st.post = null; st.comments = []; st.err = ""; st.report = null; st.confirm = null; draw(); scrollTo(0, 0);
    try { const j = await api("posts/" + id); st.post = j.post; st.comments = j.comments; } catch (e) { st.err = e.message; }
    draw();
  }
  async function reloadPost() { try { const j = await api("posts/" + st.post.id); st.post = j.post; st.comments = j.comments; } catch (e) { st.view = "list"; loadList(); } draw(); }
  async function loadMe() { try { const j = await api("me"); st.me = j.me; st.blocks = j.blocks; saveTok(); } catch (e) { if (!tok) st.view = "join"; fail(e); } draw(); }
  const go = (v) => { st.view = v; st.confirm = null; st.report = null; draw(); scrollTo(0, 0); };
  const needMe = (then) => { if (st.me) return true; st.after = then; go("join"); toast("닉네임을 정하면 바로 쓸 수 있어요"); return false; };

  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-cm]"); if (!b || !el || !el.contains(b)) return;
    const a = b.dataset.cm, k = b.dataset.cmk, id = +b.dataset.cmid;
    if (a !== "ask" && a !== "del" && a !== "block" && a !== "leave") st.confirm = null;
    try {
      switch (a) {
        case "cat": st.cat = k || ""; st.mine = false; st.loaded = false; draw(); return loadList();
        case "more": return loadList(true);
        case "open": return openPost(id);
        case "list": st.view = "list"; st.post = null; if (st.editId) { st.editId = null; st.draft = null; } draw(); scrollTo(0, 0); return loadList();
        case "write": if (needMe("write")) { if (st.editId) { st.editId = null; st.draft = null; } go("write"); } return;
        case "edit": { const p = st.post; st.editId = p.id; st.draft = { cat: p.cat, title: p.title, body: p.body, pet: p.pet || "" }; go("write"); return; }
        case "back": { const id = st.editId; st.editId = null; st.draft = null; return openPost(id); }
        case "join": return go("join");
        case "account": go("account"); return loadMe();
        case "mine": st.mine = true; st.cat = ""; st.view = "list"; st.loaded = false; draw(); return loadList();
        case "ask": st.confirm = k; return draw();
        case "like": if (!needMe()) return; { const j = await api("posts/" + st.post.id + "/like", {}); st.post.liked = j.liked; st.post.nlike = j.nlike; } return draw();
        case "del": await api((k === "comment" ? "comments/" : "posts/") + id + "/del", {}); toast("지웠어요"); if (k === "post") { st.view = "list"; st.post = null; draw(); return loadList(); } return reloadPost();
        case "report": if (!needMe()) return; st.report = { kind: k, id }; draw(); { const f = document.getElementById("cm-report"); f && f.scrollIntoView({ block: "center", behavior: "smooth" }); } return;
        case "report-x": st.report = null; return draw();
        case "block": await api("block", { uid: b.dataset.cmu }); toast(k + "님을 차단했어요. 이제 그분 글이 안 보여요"); st.confirm = null; if (st.post && st.post.uid === b.dataset.cmu) { st.view = "list"; st.post = null; draw(); return loadList(); } return reloadPost();
        case "unblock": await api("unblock", { uid: b.dataset.cmu }); toast("차단을 풀었어요"); return loadMe();
        case "showcode": st.showCode = !st.showCode; return draw();
        case "copycode": try { await navigator.clipboard.writeText(tok); toast("옮기기 코드를 복사했어요"); } catch (_) { st.showCode = true; draw(); toast("코드를 길게 눌러 복사해 주세요"); } return;
        case "leave": if (st.confirm !== "leave") { st.confirm = "leave"; return draw(); } await api("leave", {}); tok = null; st.me = null; st.blocks = []; saveTok(); toast("탈퇴했어요. 그동안 고마웠어요"); st.view = "list"; st.loaded = false; draw(); return loadList();
      }
    } catch (err) { fail(err); }
  });
  document.addEventListener("submit", async (e) => {
    const f = e.target; if (!f.id || !f.id.startsWith("cm-")) return;
    e.preventDefault();
    const v = (s) => { const x = document.getElementById(s); return x ? x.value.trim() : ""; };
    const btn = f.querySelector("button[type=submit]"); if (btn) { if (btn.disabled) return; btn.disabled = true; }
    try {
      if (f.id === "cm-join") {
        if (!document.getElementById("cm-agree").checked) { toast("약관을 읽고 동의해 주세요"); return; }
        const j = await api("join", { nick: v("cm-nick"), agree: true }); tok = j.token; st.me = j.me; saveTok(); toast(j.me.nick + "님, 반가워요"); go(st.after === "write" ? "write" : "list"); st.after = null; if (st.view === "list") loadList(); return;
      }
      if (f.id === "cm-restore") { const code = v("cm-code"); const j = await api("restore", { code }); tok = code; st.me = j.me; saveTok(); toast(j.me.nick + " 계정을 옮겨 왔어요"); go("list"); return loadList(); }
      if (f.id === "cm-write") {
        st.draft = { cat: v("cm-cat"), title: v("cm-title"), body: v("cm-body"), pet: v("cm-pet") };
        if (!st.draft.title) { toast("제목을 적어 주세요"); return; } if (st.draft.body.length < 2) { toast("내용을 적어 주세요"); return; }
        if (st.editId) { const id = st.editId; await api("posts/" + id + "/edit", st.draft); st.editId = null; st.draft = null; toast("글을 고쳤어요"); loadList(); return openPost(id); }
        const j = await api("posts", st.draft); st.draft = null; toast("이야기를 올렸어요"); st.cat = ""; st.mine = false; loadList(); return openPost(j.id);
      }
      if (f.id === "cm-comment") { const body = v("cm-ctext"); if (!body) { toast("댓글을 적어 주세요"); return; } await api("posts/" + st.post.id + "/comments", { body }); toast("댓글을 달았어요"); return reloadPost(); }
      if (f.id === "cm-report") { const r = f.querySelector("input[name=cmr]:checked"); await api("report", { kind: st.report.kind, id: st.report.id, reason: r ? r.value : "" }); st.report = null; toast("신고했어요. 확인해 볼게요"); return draw(); }
      if (f.id === "cm-nickform") { const j = await api("nick", { nick: v("cm-newnick") }); st.me.nick = j.nick; saveTok(); toast("닉네임을 바꿨어요"); return draw(); }
    } catch (err) { if (f.id === "cm-write") { /* 쓴 글은 남겨 둠 */ } fail(err); }
    finally { if (btn && document.body.contains(btn)) btn.disabled = false; }
  });

  // app.js가 '이야기' 탭을 그릴 때 부름
  window.OraeCommunity = {
    mount(target, c) { el = target; ctx = c || ctx; draw(); if (st.view === "list") loadList(); },
    html() { return view(); },
  };
})();
