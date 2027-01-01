/* =====================================================================
   kpsc-guard.js — 허위 작성 자동 감지 · 2주(14일) 일시 정지 공통 모듈
   ---------------------------------------------------------------------
   helplus.kr 의 회원가입(login.html) · 마이페이지(mypage.html) ·
   1:1 문의 / 고객의 소리(index.html) · 게시판(board.html) 공용입니다.

   · 순수 JavaScript (외부 라이브러리 없음 · ES5 문법)
   · 제공 API (window.KPSCGuard)
       WARNING_TEXT                    상시 노출 경고 문구
       checkFalseSubmission(input)     입력값 허위·장난 패턴 감지 (동기)
       checkEmailSuspended(email)      이메일 정지 여부 조회 (RPC is_email_suspended)
       handleFalseSubmission(input)    정지 기록(RPC report_false_submission) +
                                       관리자·회원 자동 메일(Edge Function notify-false-report)
       formatKst(value)                KST 'YYYY-MM-DD HH:MM (KST)' 문자열
       suspensionMessage(info, action) 정지 안내 문구 (차단된 저장·제출용)
       loginSuspendedMessage(info)     로그인·회원가입 차단 안내 문구
       isAdminEmail(email)             대표 관리자 계정 여부

   · 대표 관리자 계정(kpsclg01024067432@gmail.com)은 항상 통과합니다.
   · 정상적인 한국 이름(김철수 등)·일반 문의가 오탐되지 않도록 보수적으로
     설계했습니다. (애매한 입력은 통과, 명백한 장난·허위만 감지)
   ===================================================================== */
(function (global) {
  "use strict";

  var WARNING_TEXT = "⚠️ 허위 정보 작성 시 관리자에게 자동 통보되며, 해당 계정은 2주(14일)간 로그인 및 신규 회원가입이 일시 정지됩니다.";
  var SUSPENSION_DAYS = 14;
  var DEFAULT_ADMIN_EMAILS = ["kpsclg01024067432@gmail.com"];
  var CONTACT_EMAIL = "helplus_kr@naver.com";

  /* 명백한 일회용·허위 이메일 도메인 */
  var DISPOSABLE_DOMAINS = [
    "mailinator.com", "tempmail.com", "10minutemail.com", "guerrillamail.com",
    "yopmail.com", "test.com", "example.com", "example.org", "example.net",
    "asdf.com", "maildrop.cc", "sharklasers.com", "trashmail.com",
    "temp-mail.org", "tempmail.net", "tempmailaddress.com", "10minutemail.net",
    "guerrillamailblock.com", "grr.la", "yopmail.fr", "yopmail.net",
    "mohmal.com", "mailnesia.com", "getnada.com", "dispostable.com",
    "fakeinbox.com", "throwawaymail.com", "burnermail.io", "minuteinbox.com",
    "moakt.com", "mail.tm", "emailondeck.com", "mailcatch.com", "spam4.me",
    "linshiyou.com", "mytemp.email", "mintemail.com"
  ];

  /* 이름·본문에서 명백한 장난·테스트 토큰 (전체가 이 토큰들로만 이루어진 경우만 감지) */
  var MASH_TOKEN = "(?:asdfg?h?|qwert?y?|zxcvb?|test|테스트|ㅁㄴㅇㄹ|ㅂㅈㄷㄱ|ㅋ+|ㅎ+|ㅇ+|ㄱ+|ㄴ+|ㅠ+|ㅜ+)";
  var NAME_MASH_RE = new RegExp("^" + MASH_TOKEN + "(?:\\d+)?$", "i");
  var MASH_ONLY_RE = new RegExp("^(?:" + MASH_TOKEN + ")+$", "i");
  var NAME_REPEAT_RE = /(.)\1{2,}/;

  function cfg() {
    return (global && global.KPSC_BACKEND) ? global.KPSC_BACKEND : {};
  }
  function supabaseUrl() {
    return String(cfg().supabaseUrl || "").replace(/\/+$/, "");
  }
  function anonKey() {
    return String(cfg().supabaseAnonKey || "");
  }
  function adminEmails() {
    var list = [];
    var configured = cfg().adminEmails;
    if (Array.isArray(configured)) list = list.concat(configured);
    list = list.concat(DEFAULT_ADMIN_EMAILS);
    return list.map(function (e) { return String(e || "").trim().toLowerCase(); }).filter(Boolean);
  }
  function isAdminEmail(email) {
    var em = String(email || "").trim().toLowerCase();
    if (!em) return false;
    return adminEmails().indexOf(em) !== -1;
  }

  function str(v) {
    return (v === null || v === undefined) ? "" : String(v);
  }
  function compact(s) {
    return str(s).replace(/\s+/g, "");
  }
  function snippet(s, maxLen) {
    var t = str(s).replace(/\s+/g, " ").trim();
    var max = maxLen || 24;
    if (t.length > max) t = t.slice(0, max) + "…";
    return t;
  }
  function pushFlag(flags, label, value, reason) {
    flags.push(label + " \"" + snippet(value, 24) + "\" — " + reason);
  }

  /* ---------- 이름 ---------- */
  function checkName(name, flags) {
    var raw = str(name).trim();
    if (!raw) return;
    var comp = compact(raw);
    if (comp.length <= 1) {
      pushFlag(flags, "이름", raw, "1글자 입력");
      return;
    }
    /* 한글·영문·공백과 업체명 표기에 흔한 구분자(/ · . & ( ) - _ , ') 외의 문자 = 숫자·특수문자 */
    if (!/^[A-Za-z가-힣ㄱ-ㅎㅏ-ㅣ\s\/·.&()\-_,']+$/.test(raw)) {
      pushFlag(flags, "이름", raw, "숫자·특수문자 포함");
    }
    if (/^[ㄱ-ㅎㅏ-ㅣ\s]+$/.test(raw)) {
      pushFlag(flags, "이름", raw, "자모(장난)만 입력");
    }
    if (NAME_REPEAT_RE.test(comp)) {
      pushFlag(flags, "이름", raw, "동일 문자 3회 이상 반복");
    }
    if (NAME_MASH_RE.test(comp) || /(asdf|qwer|zxcv|ㅁㄴㅇㄹ|ㅂㅈㄷㄱ)/i.test(comp) || /^(test|테스트)/i.test(comp)) {
      pushFlag(flags, "이름", raw, "명백한 장난·테스트 패턴");
    }
  }

  /* ---------- 연락처 ---------- */
  function hasSequentialRun(digits, runLen) {
    var len = digits.length;
    if (len < runLen) return false;
    for (var start = 0; start <= len - runLen; start++) {
      var up = true;
      var down = true;
      for (var i = 1; i < runLen; i++) {
        var prev = digits.charCodeAt(start + i - 1);
        var cur = digits.charCodeAt(start + i);
        if (cur - prev !== 1) up = false;
        if (cur - prev !== -1) down = false;
        if (!up && !down) break;
      }
      if (up || down) return true;
    }
    return false;
  }
  function isRepeatedDigitsBlock(digits) {
    function matches(s) {
      return /^(\d{2,4})\1+$/.test(s);
    }
    if (matches(digits)) return true;
    if (digits.length > 8 && matches(digits.slice(-8))) return true;
    if (digits.length > 4 && matches(digits.slice(-4))) return true;
    return false;
  }
  function checkPhone(phone, flags) {
    var raw = str(phone).trim();
    if (!raw) return;
    var digits = raw.replace(/\D/g, "");
    if (digits.length < 9 || digits.length > 11) {
      pushFlag(flags, "연락처", raw, "9~11자리 형식 오류");
      return;
    }
    if (/(\d)\1{3,}/.test(digits)) {
      pushFlag(flags, "연락처", raw, "동일 숫자 반복 패턴");
      return;
    }
    if (hasSequentialRun(digits, 4)) {
      pushFlag(flags, "연락처", raw, "연속 숫자(순차) 패턴");
      return;
    }
    if (isRepeatedDigitsBlock(digits)) {
      pushFlag(flags, "연락처", raw, "반복 구간 패턴");
    }
  }

  /* ---------- 이메일 ---------- */
  function checkEmail(email, flags) {
    var em = str(email).trim().toLowerCase();
    if (!em) return;
    if (isAdminEmail(em)) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(em)) {
      pushFlag(flags, "이메일", em, "이메일 형식 불일치");
      return;
    }
    var parts = em.split("@");
    var local = parts[0] || "";
    var domain = parts[1] || "";
    var disposable = DISPOSABLE_DOMAINS.some(function (d) {
      return domain === d || domain.slice(-(d.length + 1)) === "." + d;
    });
    if (disposable) {
      pushFlag(flags, "이메일", em, "일회용·허위 도메인(" + domain + ")");
    }
    if (/^(?:test|asdf|qwer|zxcv|aaa+|111+|000+|abc+|asdfg+|qwerty?)(?:\d*)$/i.test(local) ||
        /^(?:asdf|qwer|zxcv|test|테스트){2,}\d*$/i.test(local)) {
      pushFlag(flags, "이메일", em, "허위·테스트 아이디");
    }
  }

  /* ---------- 제목 / 본문 ---------- */
  function checkText(label, value, flags) {
    var raw = str(value).trim();
    if (!raw) return;
    var comp = compact(raw);
    if (comp.length <= 2) {
      pushFlag(flags, label, raw, "공백 제외 2자 이하");
      return;
    }
    if (/(.)\1{4,}/.test(comp)) {
      pushFlag(flags, label, raw, "동일 문자·자모 5회 이상 반복");
      return;
    }
    var m = /^([A-Za-z0-9ㄱ-ㅎㅏ-ㅣ]{1,10})\1+$/i.exec(comp);
    if (m && comp.length >= 4) {
      pushFlag(flags, label, raw, "동일 패턴 반복(" + m[1] + ")");
      return;
    }
    if (MASH_ONLY_RE.test(comp)) {
      pushFlag(flags, label, raw, "장난·테스트 입력");
      return;
    }
    if (!/[0-9A-Za-z가-힣ㄱ-ㅎㅏ-ㅣ]/.test(comp)) {
      pushFlag(flags, label, raw, "문자 없이 기호만 입력");
    }
  }

  /* ====================================================================
   * checkFalseSubmission — { name, phone, email, text, title }
   *   → { suspicious: boolean, flags: string[], summary: string }
   * ================================================================== */
  function checkFalseSubmission(input) {
    var data = input || {};
    var flags = [];
    var result = { suspicious: false, flags: flags, summary: "" };

    /* 대표 관리자 계정은 항상 통과 */
    if (isAdminEmail(data.email)) return result;

    checkName(data.name, flags);
    checkPhone(data.phone, flags);
    checkEmail(data.email, flags);
    checkTitleOrText("제목", data.title, flags);
    checkTitleOrText("본문", data.text, flags);

    result.suspicious = flags.length > 0;
    result.summary = flags.join(" / ").slice(0, 600);
    return result;
  }
  function checkTitleOrText(label, value, flags) {
    checkText(label, value, flags);
  }

  /* ====================================================================
   * 정지 상태 조회 · 기록 · 알림
   * ================================================================== */
  function formatKst(value) {
    if (value === null || value === undefined || value === "") return "";
    var d = (value instanceof Date) ? value : new Date(value);
    if (isNaN(d.getTime())) return str(value);
    try {
      var parts = {};
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23"
      }).formatToParts(d).forEach(function (p) { parts[p.type] = p.value; });
      return parts.year + "-" + parts.month + "-" + parts.day + " " + parts.hour + ":" + parts.minute + " (KST)";
    } catch (e) {
      var kst = new Date(d.getTime() + 9 * 3600 * 1000);
      return kst.toISOString().slice(0, 16).replace("T", " ") + " (KST)";
    }
  }

  function checkEmailSuspended(email) {
    var em = str(email).trim().toLowerCase();
    if (!em || isAdminEmail(em)) {
      return Promise.resolve({ suspended: false, until: null, untilKst: "", reason: "" });
    }
    var base = supabaseUrl();
    var key = anonKey();
    if (!base || !key || typeof fetch !== "function") {
      return Promise.resolve({ suspended: false, until: null, untilKst: "", reason: "", error: true });
    }
    return fetch(base + "/rest/v1/rpc/is_email_suspended", {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({ p_email: em })
    }).then(function (res) {
      if (!res.ok) return { suspended: false, until: null, untilKst: "", reason: "", error: true };
      return res.json().then(function (data) {
        if (!data || data.suspended !== true) {
          return { suspended: false, until: null, untilKst: "", reason: "" };
        }
        var until = data.until || null;
        return {
          suspended: true,
          until: until,
          untilKst: formatKst(until),
          reason: str(data.reason).trim() || "허위 정보 작성 감지"
        };
      });
    }).catch(function () {
      return { suspended: false, until: null, untilKst: "", reason: "", error: true };
    });
  }

  function handleFalseSubmission(input) {
    var data = input || {};
    var email = str(data.email).trim().toLowerCase();
    var source = str(data.source).trim().slice(0, 80);
    var flags = Array.isArray(data.flags)
      ? data.flags.slice(0, 12).map(function (f) { return str(f).slice(0, 160); })
      : [];
    var summary = (str(data.summary).trim() || flags.join(" / ")).slice(0, 600);
    var fallbackUntil = formatKst(new Date(Date.now() + SUSPENSION_DAYS * 24 * 3600 * 1000));

    if (isAdminEmail(email)) {
      return Promise.resolve({ suspended: false, until: null, untilKst: "", reason: "" });
    }

    var base = supabaseUrl();
    var key = anonKey();
    var report;

    if (base && key && typeof fetch === "function") {
      report = fetch(base + "/rest/v1/rpc/report_false_submission", {
        method: "POST",
        headers: {
          apikey: key,
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({
          p_email: email,
          p_source: source,
          p_flags: flags,
          p_summary: summary
        })
      }).then(function (res) {
        if (!res.ok) return null;
        return res.json().catch(function () { return null; });
      }).catch(function () { return null; });
    } else {
      report = Promise.resolve(null);
    }

    return report.then(function (rpcData) {
      var until = (rpcData && rpcData.until) ? rpcData.until : null;
      var untilKst = until ? formatKst(until) : fallbackUntil;
      var reason = (rpcData && rpcData.reason)
        ? str(rpcData.reason)
        : (flags.join(" / ") || "허위 정보 작성 감지");

      /* 비차단: 관리자 + 회원 본인 자동 메일 (Edge Function notify-false-report) */
      try {
        if (base && key && typeof fetch === "function") {
          fetch(base + "/functions/v1/notify-false-report", {
            method: "POST",
            headers: {
              apikey: key,
              Authorization: "Bearer " + key,
              "Content-Type": "application/json",
              Accept: "application/json"
            },
            body: JSON.stringify({
              email: email,
              source: source,
              flags: flags,
              summary: summary,
              until: until || ""
            }),
            keepalive: true
          }).catch(function () {});
        }
      } catch (e) { /* 메일 실패는 정지 기록에 영향 없음 */ }

      return {
        suspended: true,
        until: until || new Date(Date.now() + SUSPENSION_DAYS * 24 * 3600 * 1000).toISOString(),
        untilKst: untilKst,
        reason: reason
      };
    });
  }

  function suspensionMessage(info, actionText) {
    var untilKst = (info && (info.untilKst || formatKst(info.until))) || formatKst(new Date(Date.now() + SUSPENSION_DAYS * 24 * 3600 * 1000));
    return WARNING_TEXT +
      " " + (actionText || "작성") + "이 중단되었으며 정지 해제 일시는 " + untilKst + "입니다." +
      " 문의: " + CONTACT_EMAIL;
  }

  function loginSuspendedMessage(info) {
    var untilKst = (info && (info.untilKst || formatKst(info.until))) || "";
    var reason = (info && info.reason) ? " 정지 사유: " + info.reason + "." : "";
    return "⛔ 허위 정보 작성 감지로 해당 계정은 2주(14일)간 로그인 및 신규 회원가입이 일시 정지 중입니다." +
      reason +
      (untilKst ? " 정지 해제 일시: " + untilKst + "." : "") +
      " 문의: " + CONTACT_EMAIL;
  }

  global.KPSCGuard = {
    WARNING_TEXT: WARNING_TEXT,
    SUSPENSION_DAYS: SUSPENSION_DAYS,
    CONTACT_EMAIL: CONTACT_EMAIL,
    isAdminEmail: isAdminEmail,
    checkFalseSubmission: checkFalseSubmission,
    checkEmailSuspended: checkEmailSuspended,
    handleFalseSubmission: handleFalseSubmission,
    formatKst: formatKst,
    suspensionMessage: suspensionMessage,
    loginSuspendedMessage: loginSuspendedMessage
  };
})(typeof window !== "undefined" ? window : this);
