// 오프라인에서도 열리도록 앱 파일을 저장. 배포 때마다 __BUILD__ 가 바뀌어 새 버전을 받음.
const CACHE = "oraegyeote-__BUILD__";
const FILES = ["/", "/index.html", "/app.js", "/community.js", "/style.css", "/manifest.webmanifest", "/icon.svg", "/icon-192.png", "/icon-512.png", "/apple-touch-icon.png"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  // 이야기방·집계 API는 늘 서버에서 (저장본 안 씀)
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/") || u.pathname === "/admin" || u.pathname === "/stats") return;
  // 네트워크 우선, 안 되면 저장본
  e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request).then((r) => r || caches.match("/"))));
});
