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
       formatDisciplinaryNumber(item)  징계번호 'KPSC-D-YYYYMMDD-XXXX' (KST 날짜 · 4자리 id · case_number 우선)
       notifyDisciplinaryRegister(input) 징계 등록 자동 메일(notify-false-report action:'register')
       notifyDisciplinaryRelease(input)  징계 해제 자동 메일(notify-false-report action:'release')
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

  /* ---------- 징계번호 · KPSC-D-YYYYMMDD-XXXX ----------
     · YYYYMMDD: 등록(created_at) 시각의 Asia/Seoul(KST) 날짜. 없으면 현재 KST 날짜.
     · XXXX: 징계 내역 id 를 4자리 0 패딩 (예: id=7 → 0007).
     · row.case_number 가 있으면 그 값을 우선 사용합니다. */
  function kstYyyymmdd(value) {
    if (value === null || value === undefined || value === "") return "";
    var d = (value instanceof Date) ? value : new Date(value);
    if (isNaN(d.getTime())) return "";
    try {
      var parts = {};
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit"
      }).formatToParts(d).forEach(function (p) { parts[p.type] = p.value; });
      if (parts.year && parts.month && parts.day) return parts.year + parts.month + parts.day;
    } catch (e) {}
    var kst = new Date(d.getTime() + 9 * 3600 * 1000);
    return kst.getUTCFullYear() + ("0" + (kst.getUTCMonth() + 1)).slice(-2) + ("0" + kst.getUTCDate()).slice(-2);
  }
  function padCaseId(rawId) {
    if (rawId === null || rawId === undefined || rawId === "") return "";
    var idText = str(rawId).trim();
    var n = Number(idText);
    var out;
    if (isFinite(n) && n >= 0 && Math.floor(n) === n) {
      out = String(n);
    } else {
      var digits = idText.replace(/\D/g, "");
      out = digits || "0";
      if (digits.length > 4) out = digits.slice(-4);
    }
    while (out.length < 4) out = "0" + out;
    return out;
  }
  function formatDisciplinaryNumber(item) {
    var d = item || {};
    var explicit = (d.case_number !== null && d.case_number !== undefined && str(d.case_number).trim())
      ? str(d.case_number).trim()
      : str(d.caseNumber).trim();
    if (explicit) return explicit;
    var rawId = d.id;
    if (rawId === null || rawId === undefined || rawId === "") rawId = d.case_id;
    if (rawId === null || rawId === undefined || rawId === "") rawId = d.caseId;
    if (rawId === null || rawId === undefined || rawId === "") return "";
    var idPart = padCaseId(rawId);
    var createdRaw = (d.created_at !== null && d.created_at !== undefined && d.created_at !== "")
      ? d.created_at
      : ((d.createdAt !== null && d.createdAt !== undefined && d.createdAt !== "") ? d.createdAt : null);
    var ymd = createdRaw ? kstYyyymmdd(createdRaw) : "";
    if (!ymd) ymd = kstYyyymmdd(new Date());
    return "KPSC-D-" + ymd + "-" + idPart;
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
          var rpcDeducted = Number(rpcData && (rpcData.deducted_points !== undefined ? rpcData.deducted_points : rpcData.deductedPoints)) || 0;
          notifyDisciplinaryRegister({
            email: email,
            name: str(data.name).slice(0, 60),
            source: source,
            flags: flags,
            summary: summary,
            reason: reason,
            until: until || "",
            suspendedUntil: until || "",
            deductedPoints: rpcDeducted,
            caseId: (rpcData && (rpcData.case_id || rpcData.caseId)) || null,
            caseNumber: (rpcData && (rpcData.case_number || rpcData.caseNumber)) || ""
          });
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

  /* ====================================================================
   * AI·허위성 정보(스팸·과장·유인) 패턴 감지 — 게시글·댓글·고객의 소리용
   *   · 정상적인 한국어 문장을 최대한 오탐하지 않도록 '명백한' 패턴만 감지합니다.
   *   · 문구·패턴 기반 휴리스틱이며 100% AI 판별기는 아닙니다.
   *   input: { email, title, text|body }
   *   → { flagged: boolean, flags: string[], summary: string, reason: string }
   * ================================================================== */
  var AI_MARKERS = [
    [/as an ai\b/i, "AI 자기소개 문구"],
    [/language model/i, "AI 언어모델 문구"],
    [/\b(?:chatgpt|gpt-?[0-9o]+|gemini|claude)\b/i, "AI 생성 도구 언급"],
    [/(챗지피티|챗gpt|제미나이|클로드|인공지능|\bAI\b)\s*(가|이|로|를|에\s*의해)?\s*(작성|생성|초안|요약|대필|작성됨|생성됨)/i, "AI 자동 생성 문구"],
    [/(프롬프트|prompt)\s*(입력|작성|요청|기반)/i, "프롬프트 언급"],
    [/(이\s*글|본\s*문|답변)은\s*(AI|인공지능|자동\s*생성|GPT)/i, "AI 자동 작성 명시"]
  ];
  var FALSE_MARKERS = [
    [/(100\s*%|백퍼|무조건|절대|반드시)\s*(보장|안전|성공|수익|효과|치료|완치)/, "단정적 보장·허위 표현"],
    [/(수익|고수익|원금|수익률|수익금).{0,8}(보장|100\s*%|확정|무조건)/, "수익 보장 표현"],
    [/(리딩방|텔레그램|오픈채팅|오픈톡|단톡방|비밀방).{0,24}(수익|추천|종목|알려|무료|입장|초대|가입|공유)/, "광고·유인 스팸 패턴"],
    [/(코인|비트코인|주식|도박|카지노|바카라|토토|로또).{0,24}(추천|종목|무료로|수익|수익률|알려드|알려주|대박|적중)/, "투자·도박 유도 스팸"],
    [/(대출|정부지원금|지원금|환급).{0,14}(무조건|승인|가능합니다|받아가|신청하세요)/, "허위 금융·지원 광고"],
    [/(먹지|바르지|복용하지)\s*마세요|부작용\s*(없음|0\s*%)/, "허위 건강 정보"],
    [/(의학적|임상적으로|과학적으로)\s*(증명|입증|검증)되었/, "근거 없는 의학·과학 단정"],
    [/(무료로|공짜로|전원).{0,12}(드립니다|제공|증정|지급).{0,12}(링크|클릭|접속|입력)/, "무료 제공 유인 스팸"],
    [/(당첨|경품|축하합니다).{0,18}(링크|클릭|입력|접속|지급|수령)/, "당첨·경품 사칭 스팸"]
  ];
  /* 악성·욕설·비방·협박·혐오·모욕 콘텐츠 — 명백한 표현만 감지합니다(과탐 최소화).
     · '시발점' 같은 정상 단어(始發點)는 제외, '욕설/악플 금지' 같은 안내 문구도 통과합니다.
     · 이 플래그가 붙으면 서버 record_flagged_content 가 6,000 P 자동 차감(악성 자동 징계)으로 분류합니다. */
  var MALICIOUS_MARKERS = [
    [/(?:씨[발봉빨]|쒸[발빨]|시발(?!점)|씹[새년놈]|좆|좃나|존나|졸라|병신|븅신|또라이|돌대가리|개새끼|개쉐|개새|미친놈|미친년|미친새끼|닥쳐|꺼져|뒤져|자살해라|장애인\s*(?:새끼|놈|년))/, "욕설·비방·혐오 표현"],
    [/(?:죽여\s*(?:버려|버린다|줄게|준다)|찔러\s*버린다|칼로\s*(?:찌르|찔러|베|죽)|가만\s*두지\s*않|가만\s*안\s*둬)/, "협박·위협 표현"],
    [/(?:너|니|당신)\s*(?:같은|따위)\s*(?:쓰레기|인간|것)/, "모욕·비하 표현"]
  ];
  var SHORT_LINK_RE = /(bit\.ly|tinyurl|goo\.gl|t\.me\/|me2\.do|vo\.la|buly\.kr|han\.gl)/i;
  var URL_RE = /(https?:\/\/|www\.|t\.me\/)/gi;

  function checkFlaggedContent(input) {
    var data = input || {};
    var email = str(data.email).trim().toLowerCase();
    var flags = [];
    var out = { flagged: false, flags: flags, summary: "", reason: "" };
    if (isAdminEmail(email)) return out;

    var title = str(data.title).trim();
    var body = str(data.text !== undefined ? data.text : data.body).trim();
    var combined = (title + "\n" + body).trim();
    if (!combined) return out;

    var i, m;
    var maliciousFlags = [];
    for (i = 0; i < MALICIOUS_MARKERS.length; i++) {
      m = MALICIOUS_MARKERS[i][0].exec(combined);
      if (m) {
        maliciousFlags.push(MALICIOUS_MARKERS[i][1] + " — \"" + snippet(m[0], 30) + "\"");
      }
    }
    for (i = 0; i < AI_MARKERS.length; i++) {
      if (AI_MARKERS[i][0].test(combined)) {
        flags.push(AI_MARKERS[i][1] + " — \"" + snippet(combined.replace(/\s+/g, " "), 30) + "\"");
        break;
      }
    }
    for (i = 0; i < FALSE_MARKERS.length; i++) {
      m = FALSE_MARKERS[i][0].exec(combined);
      if (m) {
        flags.push(FALSE_MARKERS[i][1] + " — \"" + snippet(m[0], 30) + "\"");
        if (flags.length >= 4) break;
      }
    }

    var urls = combined.match(URL_RE) || [];
    if (urls.length >= 3) {
      flags.push("외부 링크 " + urls.length + "개 반복 스팸");
    } else if (urls.length >= 1 && (SHORT_LINK_RE.test(combined) || /(클릭|접속|당첨|경품|대출|수익|텔레그램|오픈채팅|리딩방)/.test(combined))) {
      flags.push("홍보·유인 링크 포함");
    }

    if (/(.)\1{11,}/.test(combined.replace(/\s+/g, ""))) {
      flags.push("동일 문자 12회 이상 반복");
    }

    var sentences = combined.split(/[.!?\n]+/).map(function (s) { return s.replace(/\s+/g, " ").trim(); }).filter(function (s) { return s.length >= 12; });
    if (sentences.length >= 3) {
      var seen = {};
      for (i = 0; i < sentences.length; i++) {
        seen[sentences[i]] = (seen[sentences[i]] || 0) + 1;
        if (seen[sentences[i]] >= 3) { flags.push("동일 문장 3회 이상 반복"); break; }
      }
    }

    var comp = combined.replace(/\s+/g, "");
    if (comp.length >= 24) {
      var sym = (comp.match(/[^0-9A-Za-z가-힣ㄱ-ㅎㅏ-ㅣ]/g) || []).length;
      if (sym / comp.length > 0.6) flags.push("기호 위주 비정상 문장");
    }

    if (maliciousFlags.length) flags = maliciousFlags.concat(flags);
    out.flags = flags;
    out.flagged = flags.length > 0;
    out.summary = flags.join(" / ").slice(0, 500);
    out.category = out.flagged ? (maliciousFlags.length ? "malicious" : "ai_false") : "";
    out.penaltyPoints = out.flagged ? (maliciousFlags.length ? 6000 : 5000) : 0;
    out.reason = out.flagged
      ? ((maliciousFlags.length ? "악성·욕설·비방 콘텐츠 의심: " : "AI·허위성 정보 의심: ") + flags[0]).slice(0, 300)
      : "";
    return out;
  }

  /* 징계 등록 자동 메일 — notify-false-report action:'register' (비차단)
     차감 포인트(deductedPoints) · 2주 정지 해제 시각(suspendedUntil) · 조치 사항(followUpAction) 포함 */
  function notifyDisciplinaryRegister(input) {
    var d = input || {};
    var base = supabaseUrl();
    var key = anonKey();
    if (!base || !key || typeof fetch !== "function") return Promise.resolve(false);
    var caseIdVal = (d.caseId !== undefined && d.caseId !== null && d.caseId !== "") ? d.caseId : (d.case_id !== undefined ? d.case_id : null);
    var caseNumberVal = str(d.caseNumber).trim() || str(d.case_number).trim() || formatDisciplinaryNumber({
      case_number: d.case_number || d.caseNumber,
      id: caseIdVal,
      created_at: d.createdAt || d.created_at || new Date().toISOString()
    });
    var flags = Array.isArray(d.flags) ? d.flags.slice(0, 12).map(function (f) { return str(f).slice(0, 160); }) : [];
    var untilVal = str(d.until || d.suspendedUntil || d.suspended_until || "");
    var deducted = Number(d.deductedPoints !== undefined ? d.deductedPoints : d.deducted_points) || 0;
    return fetch(base + "/functions/v1/notify-false-report", {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        action: "register",
        email: str(d.email || d.authorEmail).trim().toLowerCase(),
        name: str(d.name || d.authorName).trim().slice(0, 60),
        source: str(d.source).slice(0, 80),
        table: str(d.table || "").slice(0, 40),
        itemId: (d.itemId !== undefined ? d.itemId : d.id),
        title: str(d.title).slice(0, 160),
        body: str(d.body).slice(0, 600),
        reason: str(d.reason || flags[0] || "AI·허위성 정보 의심").slice(0, 300),
        flags: flags,
        summary: str(d.summary || flags.join(" / ")).slice(0, 600),
        caseId: caseIdVal,
        case_id: caseIdVal,
        caseNumber: caseNumberVal,
        createdAt: str(d.createdAt || d.created_at || new Date().toISOString()),
        until: untilVal,
        suspendedUntil: untilVal,
        deductedPoints: deducted,
        followUpAction: str(d.followUpAction || d.follow_up_action || "").slice(0, 500)
      }),
      keepalive: true
    }).then(function (r) { return r.ok; }).catch(function () { return false; });
  }

  /* 감지된 게시글·댓글을 숨김 처리 + 징계위원회 자동 등록 (RPC flag_content_item) 후
     등록 안내 메일(notify-false-report action:'register')을 비차단 발송합니다. */
  function flagContentItem(input) {
    var d = input || {};
    var base = supabaseUrl();
    var key = anonKey();
    if (!base || !key || typeof fetch !== "function") return Promise.resolve({ ok: false, error: "backend_unavailable" });
    var table = str(d.table).trim();
    var id = d.id;
    if (!table || id === null || id === undefined || id === "") return Promise.resolve({ ok: false, error: "invalid_item" });
    var flags = Array.isArray(d.flags) ? d.flags.slice(0, 12).map(function (f) { return str(f).slice(0, 160); }) : [];
    var reason = str(d.reason || flags[0] || "AI·허위성 정보 의심").slice(0, 300);
    var token = str(d.accessToken) || key;
    return fetch(base + "/rest/v1/rpc/flag_content_item", {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        p_table: table,
        p_item_id: id,
        p_reason: reason,
        p_flags: flags
      })
    }).then(function (res) {
      if (!res.ok) {
        return res.text().catch(function () { return ""; }).then(function (t) {
          var msg = "";
          try { var j = JSON.parse(t); msg = j.message || j.hint || ""; } catch (e) {}
          throw new Error(msg || ("HTTP " + res.status));
        });
      }
      return res.json().catch(function () { return {}; });
    }).then(function (rpcData) {
      var data = rpcData || {};
      var until = data.suspended_until || "";
      var deducted = Number(data.deducted_points !== undefined ? data.deducted_points : data.deductedPoints) || 0;
      var caseIdVal = (data.case_id !== undefined && data.case_id !== null) ? data.case_id : null;
      var caseCreatedAt = data.created_at || data.createdAt || new Date().toISOString();
      var caseNumberVal = formatDisciplinaryNumber({
        case_number: data.case_number || data.caseNumber,
        id: caseIdVal,
        created_at: caseCreatedAt
      });
      try {
        notifyDisciplinaryRegister({
          email: str(d.email || d.authorEmail).trim().toLowerCase(),
          name: str(d.name || d.authorName).trim().slice(0, 60),
          source: str(d.source || table).slice(0, 80),
          table: table,
          itemId: id,
          title: str(d.title).slice(0, 160),
          body: str(d.body).slice(0, 600),
          reason: reason,
          flags: flags,
          summary: str(d.summary || flags.join(" / ")).slice(0, 600),
          caseId: caseIdVal,
          caseNumber: caseNumberVal,
          createdAt: caseCreatedAt,
          until: until,
          suspendedUntil: until,
          deductedPoints: deducted,
          followUpAction: ""
        });
      } catch (e) { /* 메일 실패는 등록에 영향 없음 */ }
      return {
        ok: true,
        flagged: true,
        caseId: caseIdVal,
        caseNumber: caseNumberVal,
        logId: data.log_id || null,
        suspendedUntil: until,
        suspendedUntilKst: until ? formatKst(until) : "",
        deductedPoints: deducted,
        reason: reason
      }; 
    }).catch(function (err) {
      return { ok: false, error: err && err.message ? err.message : "flag_failed" };
    });
  }

  /* 관리자 해제 메일 — release_disciplinary_case 성공 후 비차단 호출 */
  function notifyDisciplinaryRelease(input) {
    var d = input || {};
    var base = supabaseUrl();
    var key = anonKey();
    if (!base || !key || typeof fetch !== "function") return Promise.resolve(false);
    var caseIdVal = (d.caseId !== undefined && d.caseId !== null && d.caseId !== "") ? d.caseId : d.case_id;
    if (caseIdVal === undefined) caseIdVal = null;
    var caseNumberVal = str(d.caseNumber).trim() || str(d.case_number).trim() || formatDisciplinaryNumber({
      case_number: d.case_number || d.caseNumber,
      id: caseIdVal,
      created_at: d.createdAt || d.created_at || new Date().toISOString()
    });
    return fetch(base + "/functions/v1/notify-false-report", {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        action: "release",
        email: str(d.email).trim().toLowerCase(),
        name: str(d.name).trim().slice(0, 60),
        reason: str(d.reason).slice(0, 300),
        note: str(d.note).slice(0, 500),
        followUpAction: str(d.followUpAction !== undefined ? d.followUpAction : d.follow_up_action).slice(0, 500),
        restoredPoints: Number(d.restoredPoints !== undefined ? d.restoredPoints : d.restored_points) || 0,
        suspendedUntil: str(d.suspendedUntil || d.suspended_until || ""),
        caseKind: str(d.caseKind || d.case_kind || "").slice(0, 30),
        flags: Array.isArray(d.flags) ? d.flags.slice(0, 12).map(function (f) { return str(f).slice(0, 160); }) : [],
        caseId: caseIdVal,
        case_id: caseIdVal,
        caseNumber: caseNumberVal,
        createdAt: str(d.createdAt || d.created_at || ""),
        source: str(d.source || "징계위원회").slice(0, 80)
      }),
      keepalive: true
    }).then(function (r) { return r.ok; }).catch(function () { return false; });
  }

  function suspensionMessage(info, actionText) {
    var untilKst = (info && (info.untilKst || formatKst(info.until))) || formatKst(new Date(Date.now() + SUSPENSION_DAYS * 24 * 3600 * 1000));
    return WARNING_TEXT +
      " " + (actionText || "작성") + "이 중단되었으며 정지 해제 일시는 " + untilKst + "입니다." +
      " 문의: " + CONTACT_EMAIL;
  }

  function loginSuspendedMessage(info) {
    var untilKst = (info && (info.untilKst || formatKst(info.until))) || "";
    var reason = (info && info.reason) ? str(info.reason).trim() : "";
    var lines = [];
    lines.push("⛔ 징계로 해당 계정은 2주(14일)간 로그인 및 신규 회원가입이 일시 정지 중입니다.");
    lines.push("· 징계 사유: " + (reason || "허위 정보 작성 감지 (상세 사유는 본인 메일·마이페이지에서 확인)"));
    lines.push("· 2주 정지 해제 예정: " + (untilKst || "징계 해제 시 자동 해제"));
    lines.push("· 징계 해제 시 해제 사유·징계 이후 조치 사항이 안내되며, 차감된 포인트는 자동으로 복구됩니다.");
    lines.push("· 문의: " + CONTACT_EMAIL);
    return lines.join("\n");
  }

  global.KPSCGuard = {
    WARNING_TEXT: WARNING_TEXT,
    SUSPENSION_DAYS: SUSPENSION_DAYS,
    CONTACT_EMAIL: CONTACT_EMAIL,
    isAdminEmail: isAdminEmail,
    checkFalseSubmission: checkFalseSubmission,
    checkFlaggedContent: checkFlaggedContent,
    flagContentItem: flagContentItem,
    notifyDisciplinaryRegister: notifyDisciplinaryRegister,
    notifyDisciplinaryRelease: notifyDisciplinaryRelease,
    checkEmailSuspended: checkEmailSuspended,
    handleFalseSubmission: handleFalseSubmission,
    formatKst: formatKst,
    formatDisciplinaryNumber: formatDisciplinaryNumber,
    suspensionMessage: suspensionMessage,
    loginSuspendedMessage: loginSuspendedMessage
  };
})(typeof window !== "undefined" ? window : this);
