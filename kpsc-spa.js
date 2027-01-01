/* kpsc-spa.js — KPSC 경량 SPA 화면 전환 레이어 (helplus.kr)
   대상: index.html(/) · terms.html · privacy.html (동일 출처 내부 링크만)
   내부 링크를 fetch+DOMParser 로 받아 본문·전용 스타일·제목을 새로고침 없이 페이드 전환.
   제외(전체 페이지 이동): login.html · admin.html · mypage.html · board.html · 외부 · mailto: · tel: · target=_blank ·
   download · 수정키 클릭 · 같은 페이지 #앵커. 실패 시 location.href 로 자동 폴백.
   홈 DOM 은 보관한 실제 노드를 그대로 다시 붙여 실시간 동기화·캐러셀·모달·로그인이 이어짐. */
(function () {
  "use strict";
  if (window.__kpscSpaLoaded) return;
  window.__kpscSpaLoaded = true;
  var proto = location.protocol;
  if ((proto !== "https:" && proto !== "http:") || !window.fetch || !window.DOMParser || !history.pushState) return;

  var TIMEOUT = 7000;
  var ROUTES = { "/": 1, "/terms.html": 1, "/privacy.html": 1 };
  /* SPA 전환 제외 — 전체 페이지 이동 (로그인·관리자·마이페이지·회원등급별 게시판) */
  var FULL_PAGE_ONLY = { "/login.html": 1, "/admin.html": 1, "/mypage.html": 1, "/board.html": 1 };
  var reduceMotion = !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
  var SPA_ATTR = "data-kpsc-spa-el";

  function normPath(p) {
    p = String(p || "/");
    if (p.length > 1) p = p.replace(/\/+$/, "");
    if (p === "/index.html") p = "/";
    return p || "/";
  }
  var startPath = normPath(location.pathname);
  if (!ROUTES[startPath]) return;

  /* ---------- 프로그레스 바 + 전용 CSS ---------- */
  var SPA_CSS =
    "#kpscSpaProgress{position:fixed;left:0;top:0;right:0;height:3px;z-index:2147483000;pointer-events:none;" +
    "overflow:hidden;opacity:0;transition:opacity .18s ease;background:rgba(44,197,168,.18)}" +
    "#kpscSpaProgress.on{opacity:1}" +
    "#kpscSpaProgress i{position:absolute;left:0;top:0;height:100%;width:38%;border-radius:0 2px 2px 0;" +
    "background:linear-gradient(90deg,#2CC5A8,#0E8A76);animation:kpscSpaBar .85s ease-in-out infinite}" +
    "@keyframes kpscSpaBar{0%{transform:translateX(-110%)}100%{transform:translateX(280%)}}" +
    "@media (prefers-reduced-motion: reduce){#kpscSpaProgress i{animation:none;width:100%}}";
  (function ensureUi() {
    var st = document.createElement("style");
    st.id = "kpsc-spa-style";
    st.setAttribute(SPA_ATTR, "1");
    st.appendChild(document.createTextNode(SPA_CSS));
    document.head.appendChild(st);
    var bar = document.createElement("div");
    bar.id = "kpscSpaProgress";
    bar.setAttribute(SPA_ATTR, "1");
    bar.setAttribute("aria-hidden", "true");
    bar.appendChild(document.createElement("i"));
    document.body.appendChild(bar);
  })();
  function progress(on) {
    var el = document.getElementById("kpscSpaProgress");
    if (el) el.classList.toggle("on", !!on);
  }

  /* ---------- 초기 스타일 · 홈 DOM 보관 ---------- */
  function isSpaEl(n) { return n.nodeType === 1 && n.getAttribute(SPA_ATTR); }
  var baseStyles = Array.prototype.slice.call(document.head.querySelectorAll("style")).filter(function (st) {
    return !st.hasAttribute(SPA_ATTR);
  });
  var homeOwned = startPath === "/";
  var initialDocPath = homeOwned ? null : startPath;
  var homeTitle = document.title;
  var homeNodes = [];
  if (homeOwned) {
    for (var n0 = document.body.firstChild; n0; n0 = n0.nextSibling) {
      if (isSpaEl(n0)) continue;
      if (n0.nodeType === 1 && (n0.tagName === "SCRIPT" || n0.tagName === "NOSCRIPT")) continue;
      homeNodes.push(n0);
    }
  }
  var docCache = {};
  var cur = { path: startPath, kind: homeOwned ? "home" : "doc" };
  if ("scrollRestoration" in history) { try { history.scrollRestoration = "manual"; } catch (e) {} }

  function firstBodyScript() {
    for (var n = document.body.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 1 && n.tagName === "SCRIPT") return n;
    }
    return null;
  }
  function detachPageNodes() {
    var b = document.body, n = b.firstChild;
    while (n) {
      var next = n.nextSibling;
      var keep = n.nodeType === 1 && (n.tagName === "SCRIPT" || n.tagName === "NOSCRIPT" || isSpaEl(n));
      if (!keep) b.removeChild(n);
      n = next;
    }
  }
  function setBaseStyles(on) {
    baseStyles.forEach(function (el) { if (on) el.removeAttribute("media"); else el.setAttribute("media", "not all"); });
  }
  function removeDocStyles() {
    Array.prototype.slice.call(document.head.querySelectorAll("style[data-spa-page-style]")).forEach(function (el) {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
  }
  function activateStyles(path) {
    setBaseStyles(false);
    removeDocStyles();
    if (homeOwned ? path === "/" : path === initialDocPath) { setBaseStyles(true); return; }
    var entry = docCache[path];
    if (!entry) return;
    entry.styleEls.forEach(function (src) {
      var st = document.createElement("style");
      st.setAttribute("data-spa-page-style", path);
      st.textContent = src.textContent;
      document.head.appendChild(st);
    });
  }

  /* ---------- 문서 페이지 가져오기 (성공 결과만 캐시) ---------- */
  function fetchDoc(path) {
    if (docCache[path]) return Promise.resolve(docCache[path]);
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) { try { ctrl.abort(); } catch (e) {} } }, TIMEOUT);
    var opts = { credentials: "same-origin", headers: { Accept: "text/html" }, cache: "no-cache" };
    if (ctrl) opts.signal = ctrl.signal;
    return fetch(path, opts).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      var ct = res.headers && res.headers.get ? String(res.headers.get("content-type") || "") : "";
      if (ct && ct.indexOf("text/html") === -1) throw new Error("not html");
      return res.text();
    }).then(function (html) {
      clearTimeout(timer);
      var parsed = new DOMParser().parseFromString(html, "text/html");
      if (!parsed || !parsed.body || !parsed.querySelector("main")) throw new Error("invalid page");
      var entry = {
        title: String(parsed.title || "").trim() || document.title,
        styleEls: Array.prototype.slice.call(parsed.head ? parsed.head.querySelectorAll("style") : []),
        bodyNodes: Array.prototype.slice.call(parsed.body.childNodes)
      };
      docCache[path] = entry;
      return entry;
    }).catch(function (err) { clearTimeout(timer); throw err; });
  }

  /* ---------- 화면 붙이기 ---------- */
  function mountDoc(path, entry) {
    detachPageNodes();
    activateStyles(path);
    var frag = document.createDocumentFragment();
    entry.bodyNodes.forEach(function (n) {
      if (n.nodeType === 8) return;
      if (n.nodeType === 1 && (n.tagName === "SCRIPT" || n.tagName === "NOSCRIPT" || isSpaEl(n))) return;
      frag.appendChild(document.importNode(n, true));
    });
    document.body.insertBefore(frag, firstBodyScript());
    document.title = entry.title;
    cur.path = path;
    cur.kind = "doc";
    return true;
  }
  function mountHome() {
    if (!homeOwned || !homeNodes.length) return false;
    detachPageNodes();
    activateStyles("/");
    var frag = document.createDocumentFragment();
    homeNodes.forEach(function (n) { frag.appendChild(n); });
    document.body.insertBefore(frag, firstBodyScript());
    document.title = homeTitle;
    cur.path = "/";
    cur.kind = "home";
    document.body.style.overflow = "";
    /* 홈 스크립트(실시간 동기화 · 로그인 표시 · 스크롤 UI) 즉시 갱신 */
    try { window.dispatchEvent(new Event("resize")); } catch (e) {}
    try { window.dispatchEvent(new Event("focus")); } catch (e) {}
    try { window.dispatchEvent(new Event("storage")); } catch (e) {}
    try { window.dispatchEvent(new Event("scroll")); } catch (e) {}
    if (typeof window.KPSC_HOME_REINIT === "function") { try { window.KPSC_HOME_REINIT(); } catch (e) {} }
    return true;
  }

  /* ---------- 페이드 전환 ---------- */
  function pageEls() {
    return Array.prototype.slice.call(document.body.children).filter(function (el) {
      return !(el.tagName === "SCRIPT" || isSpaEl(el));
    });
  }
  function fadeOut() {
    if (reduceMotion) return Promise.resolve();
    var els = pageEls();
    els.forEach(function (el) { el.style.transition = "opacity 150ms ease"; el.style.opacity = "1"; });
    void document.body.offsetWidth;
    els.forEach(function (el) { el.style.opacity = "0"; });
    return new Promise(function (r) { setTimeout(r, 165); });
  }
  function fadeIn() {
    if (reduceMotion) return;
    var els = pageEls();
    els.forEach(function (el) { el.style.transition = "none"; el.style.opacity = "0"; });
    void document.body.offsetWidth;
    els.forEach(function (el) { el.style.transition = "opacity 220ms ease"; el.style.opacity = "1"; });
    setTimeout(function () {
      els.forEach(function (el) { el.style.transition = ""; el.style.opacity = ""; });
    }, 260);
  }

  /* ---------- 스크롤 복원 ---------- */
  function saveScroll() {
    try {
      var st = history.state && typeof history.state === "object" ? history.state : {};
      st.kpscSpa = true;
      st.path = cur.path;
      st.scrollY = window.scrollY;
      history.replaceState(st, "");
    } catch (e) {}
  }
  function applyScroll(hash, state) {
    var y = state && typeof state.scrollY === "number" ? state.scrollY : 0;
    if (hash) {
      var id = hash.charAt(0) === "#" ? hash.slice(1) : hash;
      try { id = decodeURIComponent(id); } catch (e) {}
      id = id.split("?")[0]; /* #inquiry?type=upgrade-general 같은 해시 파라미터는 요소 id 에서 제외 */
      var el = id ? document.getElementById(id) : null;
      if (el) {
        try { el.scrollIntoView({ behavior: "auto", block: "start" }); } catch (e) { el.scrollIntoView(); }
        return;
      }
    }
    window.scrollTo(0, Math.max(0, y));
  }

  /* ---------- 전환 실행 ---------- */
  var navId = 0;
  function go(targetPath, url, opts) {
    opts = opts || {};
    if (targetPath === "/" && !homeOwned) { location.href = url.href; return; }
    var id = ++navId;
    if (cur.kind === "home") {
      try { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); } catch (e) {}
      document.body.style.overflow = "";
    }
    progress(true);
    if (opts.push) saveScroll();
    var loader = targetPath === "/" ? Promise.resolve(null) : fetchDoc(targetPath);
    loader.then(function (entry) {
      if (id !== navId) return;
      return fadeOut().then(function () {
        if (id !== navId) return;
        if (!(targetPath === "/" ? mountHome() : mountDoc(targetPath, entry))) throw new Error("mount failed");
        var dest = url.pathname + url.search + url.hash;
        if (opts.push) history.pushState({ kpscSpa: true, path: targetPath, scrollY: 0 }, "", dest);
        else if (opts.replaceState) history.replaceState({ kpscSpa: true, path: targetPath, scrollY: 0 }, "", dest);
        applyScroll(url.hash, opts.state);
        fadeIn();
        progress(false);
        if (targetPath === "/") {
          try { window.dispatchEvent(new Event("scroll")); } catch (e) {}
          /* #inquiry?type=… 딥링크로 홈에 들어오면 문의 모달(등급별 등업 문의 프리필 포함)이 열리도록 홈에 알림 */
          if (/^#inquiry(?:\?|$)/i.test(url.hash || "")) {
            try { window.dispatchEvent(new PopStateEvent("popstate", { state: history.state })); } catch (e) {}
          }
        }
      });
    }).catch(function () {
      if (id !== navId) return;
      progress(false);
      location.href = url.href; /* 어떤 실패든 일반 페이지 이동으로 폴백 */
    });
  }

  /* ---------- 내부 링크 클릭 가로채기 ---------- */
  document.addEventListener("click", function (e) {
    if (e.defaultPrevented || (typeof e.button === "number" && e.button !== 0)) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var t = e.target, a = null;
    if (t && t.nodeType === 1 && t.closest) a = t.closest("a[href]");
    else if (t && t.parentElement && t.parentElement.closest) a = t.parentElement.closest("a[href]");
    if (!a || a.hasAttribute("download")) return;
    var tgt = a.getAttribute("target");
    if (tgt && tgt.toLowerCase() !== "_self") return;
    var raw = a.getAttribute("href");
    if (!raw || raw.charAt(0) === "#") return; /* 같은 페이지 앵커 → 기본 부드러운 스크롤 */
    if (/^\s*(mailto|tel|sms|javascript|blob|data):/i.test(raw)) return;
    var url;
    try { url = new URL(a.href, location.href); } catch (err) { return; }
    if (url.origin !== location.origin || (url.protocol !== "https:" && url.protocol !== "http:")) return;
    var p = normPath(url.pathname);
    if (FULL_PAGE_ONLY[p]) return; /* board.html 등 — 항상 전체 페이지 이동 */
    if (!ROUTES[p]) return; /* login.html · admin.html · mypage.html 등도 전체 페이지 이동 */
    if (p === cur.path) {
      if (url.hash) return;
      e.preventDefault();
      if (url.search !== location.search) { try { history.pushState({ kpscSpa: true, path: p, scrollY: 0 }, "", url.pathname + url.search); } catch (err) {} }
      window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
      return;
    }
    e.preventDefault();
    go(p, url, { push: true });
  }, false);

  /* ---------- 브라우저 뒤로가기 · 앞으로가기 ---------- */
  window.addEventListener("popstate", function (e) {
    var p = normPath(location.pathname);
    if (!ROUTES[p]) return;
    if (p === cur.path) {
      /* 문의 모달 해시(#inquiry)는 모달 쪽 popstate 핸들러가 처리하고 스크롤은 건드리지 않음 */
      if (/^#inquiry(?:\?|$)/i.test(location.hash || "")) return;
      applyScroll(location.hash, e.state);
      return;
    }
    go(p, new URL(location.href), { push: false, state: e.state });
  });

  /* ---------- 초기화 ---------- */
  try {
    var initState = history.state && typeof history.state === "object" ? history.state : {};
    initState.kpscSpa = true;
    initState.path = cur.path;
    if (typeof initState.scrollY !== "number") initState.scrollY = window.scrollY;
    history.replaceState(initState, "");
  } catch (e) {}

  window.KPSC_SPA = {
    version: "1.0",
    route: function (href) {
      try {
        var u = new URL(href, location.href);
        if (u.origin !== location.origin) return null;
        var p = normPath(u.pathname);
        return ROUTES[p] ? p : null;
      } catch (e) { return null; }
    },
    current: function () { return { path: cur.path, kind: cur.kind }; }
  };
})();
