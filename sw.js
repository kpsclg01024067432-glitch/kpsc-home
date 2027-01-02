/* sw.js — KPSC helplus.kr 서비스 워커 (PWA)
   ------------------------------------------------------------------
   · network-first: 온라인일 때는 항상 서버의 최신 HTML/JS/CSS/아이콘을 받습니다.
     (배포 즉시 업데이트가 반영되고, 오프라인일 때만 캐시로 대체합니다.)
   · 절대 캐시하지 않음:
       - cross-origin 요청 (Supabase API · Auth · Storage 등)
       - GET 이외의 요청 (POST · PUT · PATCH · DELETE …)
       - admin.html · mypage.html · login.html · board.html (관리자·회원·인증·등급별 게시판 화면)
       - 위 허용 목록에 없는 모든 경로 (쿼리 파라미터 포함 요청 중 허용 경로가 아닌 것)
   · install: skipWaiting() / activate: 오래된 캐시 정리 + clients.claim()
   ------------------------------------------------------------------ */
"use strict";

var CACHE_NAME = "kpsc-helplus-v35";
var CACHE_PREFIX = "kpsc-helplus-";

/* 오프라인에서도 열 수 있도록 미리 캐시해 두는 공개 정적 파일 (인증 화면 제외) */
var PRECACHE_URLS = [
  "/",
  "/manifest.webmanifest?v=2",
  "/icons/icon-192.png?v=2",
  "/icons/icon-512.png?v=2",
  "/icons/apple-touch-icon.png?v=2",
  "/icons/icon-maskable-512.png?v=2",
  "/icons/logo-mark.png?v=2",
  "/icons/logo.png?v=2",
  "/terms.html",
  "/privacy.html",
  "/kpsc-config.js?v=20270103",
  "/kpsc-guard.js",
  "/kpsc-spa.js"
];

/* 캐시 허용 경로 (same-origin GET 중 이 목록만 network-first + fallback 캐시) */
var CACHEABLE_PATHS = [
  "/",
  "/index.html",
  "/terms.html",
  "/privacy.html",
  "/manifest.webmanifest",
  "/kpsc-config.js",
  "/kpsc-guard.js",
  "/kpsc-spa.js",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
  "/icons/icon-maskable-512.png",
  "/icons/logo-mark.png",
  "/icons/logo.png",
  "/icons/og-logo.png"
];

/* 절대 캐시하지 않는 경로 (인증·관리·등급별 게시판 화면) */
var NEVER_CACHE_PATHS = ["/admin.html", "/mypage.html", "/login.html", "/board.html", "/sw.js", "/data/naver-blog.json", "/data/updates.json", "/data/youtube.json"];

function isCacheableUrl(url) {
  if (url.origin !== self.location.origin) return false;
  var p = url.pathname;
  if (p.length > 1) p = p.replace(/\/+$/, "");
  if (NEVER_CACHE_PATHS.indexOf(p) !== -1) return false;
  return CACHEABLE_PATHS.indexOf(p) !== -1;
}

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return Promise.all(
        PRECACHE_URLS.map(function (u) {
          return cache.add(new Request(u, { cache: "reload" })).catch(function () { /* 개별 실패는 무시 */ });
        })
      );
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      /* 새 배포(새 캐시)를 제외한 기존 캐시는 전부 삭제해 이전 아이콘·화면이 남지 않게 합니다. */
      return Promise.all(
        keys.map(function (key) {
          if (key !== CACHE_NAME) return caches.delete(key);
          return Promise.resolve();
        })
      );
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (event) {
  var req = event.request;
  /* GET 이외(POST/PUT/PATCH/DELETE)는 서비스 워커가 관여하지 않음 */
  if (req.method !== "GET") return;

  var url;
  try { url = new URL(req.url); } catch (e) { return; }

  /* Supabase 등 외부 출처 · 캐시 비허용 경로(로그인/마이페이지/관리자 등)는 그대로 네트워크로 */
  if (!isCacheableUrl(url)) return;

  event.respondWith(
    fetch(req).then(function (res) {
      /* 성공 응답만 복사해서 캐시 (에러 응답은 저장하지 않음) */
      if (res && res.ok && res.type === "basic") {
        var copy = res.clone();
        caches.open(CACHE_NAME).then(function (cache) {
          cache.put(req, copy).catch(function () {});
        }).catch(function () {});
      }
      return res;
    }).catch(function () {
      /* 오프라인일 때만 캐시 fallback */
      return caches.match(req, { ignoreSearch: true }).then(function (hit) {
        if (hit) return hit;
        if (req.mode === "navigate") {
          return caches.match("/").then(function (shell) {
            return shell || new Response(
              "<!DOCTYPE html><html lang=\"ko\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>KPSC · 오프라인</title></head><body style=\"font-family:sans-serif;padding:32px;text-align:center;color:#0D2036\"><h1 style=\"font-size:20px\">오프라인 상태입니다</h1><p>인터넷에 연결된 뒤 다시 시도해 주세요.</p></body></html>",
              { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
            );
          });
        }
        return new Response("", { status: 504, statusText: "Offline" });
      });
    })
  );
});
