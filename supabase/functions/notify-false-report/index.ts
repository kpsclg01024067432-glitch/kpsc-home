import "jsr:@supabase/functions-js/edge-runtime.d.ts";

/*
 * notify-false-report — 허위 작성 자동 감지 알림 메일 (KPSC helplus.kr)
 * ------------------------------------------------------------------------------
 * kpsc-guard.js 의 handleFalseSubmission() 이 RPC report_false_submission 호출 후
 * 비차단으로 호출합니다. (회원가입 · 1:1 문의 · 고객의 소리 · 게시판 · 마이페이지)
 *
 *   POST /functions/v1/notify-false-report
 *   { action: "register" | "release", email, name, source, flags: string[], summary, reason, note, until,
 *     suspendedUntil, deductedPoints, restoredPoints, followUpAction,
 *     caseId, case_id, caseNumber, createdAt }
 *   · 징계번호(caseNumber): KPSC-D-YYYYMMDD-XXXX — YYYYMMDD 는 등록·발송 시각의 KST 날짜,
 *     XXXX 는 4자리 0 패딩 caseId. caseNumber 가 안 넘어오면 caseId + KST 날짜로 생성합니다.
 *   · deductedPoints: 등록 즉시 자동 차감된 포인트 (수동 징계 3,000 P / 자동 징계 5,000 P / 악성 자동 징계 6,000 P)
 *   · restoredPoints: 해제 시 자동 복구된 포인트 · followUpAction: 징계 이후 조치 사항
 *   · 등록·해제 메일 모두 징계 구분(수동 징계 / 자동 징계 / 악성 자동 징계)을 포함합니다.
 *     (구분은 reason·flags 키워드로 판정: 악성|욕설|비방|협박|혐오|모욕|악플|malicious|abuse → 악성 자동 징계,
 *      manual_point_deduction·member_points → 수동 징계, 그 외 → 자동 징계)
 *
 * · action="register" (기본값): 허위·AI 의심 콘텐츠 자동 감지 → 숨김 + 징계위원회 자동 등록 안내 메일
 *     (관리자 + 회원 본인).
 * · action="release": 대표 관리자가 징계위원회에서 해제한 사실을 알리는 해제 확인 메일
 *     (회원 본인 + 관리자).
 *
 * · 비로그인 폼(회원가입/문의/게시판)에서도 호출할 수 있도록 JWT 로그인 검증 없이
 *   동작합니다. 대신 입력값 길이를 엄격히 제한하고, 같은 IP/이메일의 남용을
 *   메모리 기반 rate limit 으로 막습니다. (Edge Function 은 verify_jwt=false 로 배포)
 * · 대표 관리자 계정(helplus_kr@naver.com)은 발송하지 않습니다.
 * · 메일 1 → 관리자(ADMIN_NOTIFY_EMAIL || helplus_kr@naver.com)
 *     제목(action=register): [KPSC] 허위·AI 의심 콘텐츠 감지 · 징계위원회 등록 알림
 *     제목(action=release): [KPSC] 징계위원회 해제 처리 알림
 * · 메일 2 → 회원 본인 (유효한 이메일 형식일 때만)
 *     제목(action=register): [KPSC] 허위·AI 의심 정보 감지에 따른 징계위원회 등록 안내
 *     제목(action=release): [KPSC] 징계위원회 징계 해제 안내
 * · 순수 Deno TLS SMTP(smtp.naver.com:465, AUTH LOGIN) 로 발송합니다.
 * · 필요한 시크릿(Edge Function Secrets):
 *     NAVER_SMTP_PASS  (필수) 네이버 메일 애플리케이션 비밀번호
 *     NAVER_SMTP_USER  (선택) 기본값 helplus_kr@naver.com
 *     ADMIN_NOTIFY_EMAIL (선택) 기본값 helplus_kr@naver.com
 *   NAVER_SMTP_PASS 가 없으면 503 { ok: false, error: "SMTP secret not configured" } 를 반환합니다.
 */

const ADMIN_EMAILS = ["helplus_kr@naver.com"];
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "https://helplus.kr",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

const SUSPENSION_DAYS = 14;
const MAX_EMAIL_LEN = 120;
const MAX_SOURCE_LEN = 80;
const MAX_FLAG_LEN = 160;
const MAX_FLAGS = 12;
const MAX_SUMMARY_LEN = 600;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const SMTP_HOST = "smtp.naver.com";
const SMTP_PORT = 465;
const SMTP_TIMEOUT_MS = 15000;
const DEFAULT_SMTP_USER = "helplus_kr@naver.com";
const DEFAULT_ADMIN_NOTIFY_EMAIL = "helplus_kr@naver.com";
const CONTACT_EMAIL = "4534q@kakao.com";
const ADMIN_PAGE_URL = "https://helplus.kr/admin.html";
const DISCIPLINE_HOME_URL = "https://helplus.kr";

/* 징계 위치 — 테이블/위치 코드를 사람이 바로 알 수 있는 한국어 라벨과 바로가기 URL 로 변환 */
const DISCIPLINE_SOURCE_LABELS: Record<string, string> = {
  voc: "고객의 소리 게시글",
  voc_comments: "고객의 소리 댓글",
  grade_boards: "회원 게시판 게시글",
  grade_board_comments: "회원 게시판 댓글",
  inquiries: "1:1 문의",
  social_post_comments: "홈페이지 블로그·SNS 댓글",
  social_posts: "홈페이지 블로그·SNS 게시글",
  member_points: "회원 포인트 관리",
  member_requests: "회원 관리",
  disciplinary_cases: "징계위원회",
  notices: "공지사항",
  false_report_logs: "허위 작성 기록",
  flagged_content_logs: "자동 감지 기록",
  site_settings: "홈페이지 설정",
};
const DISCIPLINE_SOURCE_URLS: Record<string, string> = {
  voc: "https://helplus.kr/#voc",
  voc_comments: "https://helplus.kr/#voc",
  grade_boards: "https://helplus.kr/board.html",
  grade_board_comments: "https://helplus.kr/board.html",
  inquiries: "https://helplus.kr/mypage.html",
  social_post_comments: "https://helplus.kr/#blogcafe",
  social_posts: "https://helplus.kr/#blogcafe",
  member_points: "https://helplus.kr/mypage.html",
  member_requests: "https://helplus.kr/admin.html#members",
  disciplinary_cases: "https://helplus.kr/admin.html#disciplinary",
  notices: "https://helplus.kr/",
  false_report_logs: "https://helplus.kr/admin.html",
  flagged_content_logs: "https://helplus.kr/admin.html",
  site_settings: "https://helplus.kr/",
};

type DisciplineLocation = { label: string; url: string };

function buildDisciplineLocation(raw: { source: string; table: string; itemId: unknown; itemUrl: string }): DisciplineLocation {
  const table = raw.table.trim().toLowerCase();
  const source = raw.source.trim();
  const srcLow = source.toLowerCase();
  let baseLabel = "";
  let defaultUrl = "";

  const tableLabel = table ? DISCIPLINE_SOURCE_LABELS[table] : "";
  const sourceAsTableLabel = srcLow ? DISCIPLINE_SOURCE_LABELS[srcLow] : "";
  if (tableLabel) {
    baseLabel = tableLabel;
    defaultUrl = DISCIPLINE_SOURCE_URLS[table] || DISCIPLINE_HOME_URL;
  } else if (sourceAsTableLabel) {
    baseLabel = sourceAsTableLabel;
    defaultUrl = DISCIPLINE_SOURCE_URLS[srcLow] || DISCIPLINE_HOME_URL;
  } else if (source) {
    if (/고객의\s*소리|#voc|\bvoc\b/i.test(source)) {
      baseLabel = /댓글|답글|voc_comments/i.test(source) ? "고객의 소리 댓글" : "고객의 소리 게시글";
      defaultUrl = DISCIPLINE_SOURCE_URLS.voc;
    } else if (/board\.html|회원\s*게시판|grade_board/i.test(source)) {
      baseLabel = /댓글|답글|comment/i.test(source) ? "회원 게시판 댓글" : "회원 게시판 게시글";
      defaultUrl = DISCIPLINE_SOURCE_URLS.grade_boards;
    } else if (/blogcafe|social/i.test(source)) {
      baseLabel = /댓글|답글/.test(source) ? "홈페이지 블로그·SNS 댓글" : "홈페이지 블로그·SNS 게시글";
      defaultUrl = DISCIPLINE_SOURCE_URLS.social_posts;
    } else if (/1:1\s*문의|inquir|#contact|#inquirymodal/i.test(source)) {
      baseLabel = "1:1 문의";
      defaultUrl = DISCIPLINE_SOURCE_URLS.inquiries;
    } else if (/회원가입|login\.html|signup/i.test(source)) {
      baseLabel = "회원가입 신청";
      defaultUrl = "https://helplus.kr/login.html";
    } else if (/mypage\.html|마이페이지/i.test(source)) {
      baseLabel = /기본정보/.test(source) ? "마이페이지 기본정보 변경" : "마이페이지";
      defaultUrl = DISCIPLINE_SOURCE_URLS.member_points;
    } else if (/징계위원회|disciplinary/i.test(source)) {
      baseLabel = "징계위원회";
      defaultUrl = DISCIPLINE_SOURCE_URLS.disciplinary_cases;
    } else {
      baseLabel = source.slice(0, MAX_SOURCE_LEN);
      defaultUrl = DISCIPLINE_HOME_URL;
    }
  } else {
    baseLabel = "(징계 위치 미입력)";
    defaultUrl = DISCIPLINE_HOME_URL;
  }

  let itemIdText = "";
  if (raw.itemId !== null && raw.itemId !== undefined && raw.itemId !== "") {
    itemIdText = String(raw.itemId).replace(/[^0-9A-Za-z_-]/g, "").slice(0, 24);
  }
  const label = itemIdText ? `${baseLabel} #${itemIdText}` : baseLabel;

  let url = defaultUrl || DISCIPLINE_HOME_URL;
  const provided = raw.itemUrl.trim();
  /* 외부 링크 삽입 방지 — helplus.kr 주소만 허용 */
  if (provided && /^https:\/\/helplus\.kr(?:\/|$|#|\?)/i.test(provided)) url = provided;
  return { label, url };
}

/* 발신전용 메일 표시 (2027-01-02) — 모든 메일에 공통 적용 */
const REPLY_TO_EMAIL = "no-reply@helplus.kr";
const FROM_NAME = "KPSC 발신전용";
const NOREPLY_MAIN = "※ 본 메일은 발신전용 메일입니다. 이 메일로 회신하셔도 답변되지 않습니다.";
const NOREPLY_GENERAL_EMAIL = "skytravegroupoffice@naver.com";
const NOREPLY_GUIDE = "홈페이지·SNS 문의: 4534q@kakao.com / 일반 문의(회신·답장 가능): skytravegroupoffice@naver.com / 1:1 문의: https://helplus.kr / 카카오채널: http://pf.kakao.com/_VqFIX";

function withNoreplyText(lines: string[]): string {
  return [
    "[발신전용] 이 메일은 발신전용 메일입니다. 이 메일로 회신하셔도 답변되지 않습니다.",
    "",
    ...lines,
    "",
    "------------------------------------------------------------",
    `[발신전용] ${NOREPLY_MAIN}`,
    NOREPLY_GUIDE,
  ].join("\r\n");
}

function withNoreplyHtml(html: string): string {
  const box = `<tr><td style="padding:12px 26px;background:#fff7ed;border-top:2px solid #f97316;border-bottom:1px solid #fed7aa;">\n    <div style="font-size:14px;font-weight:800;color:#c2410c;line-height:1.55;">${NOREPLY_MAIN}</div>\n    <div style="margin-top:4px;font-size:12px;color:#7c2d12;line-height:1.6;">${NOREPLY_GUIDE}</div>\n  </td></tr>\n  `;
  const badge = '<span style="display:inline-block;margin-left:8px;padding:2px 8px;border:1px solid rgba(255,255,255,.75);border-radius:999px;font-size:11px;font-weight:700;letter-spacing:.5px;">발신전용 · 회신 불가</span>';
  const footerMarker = '<tr><td style="padding:14px 26px;background:#f9fafb;';
  let out = html;
  out = out.replace(/(<div style="font-size:12px;letter-spacing:1\.6px;opacity:\.85;">KPSC · helplus\.kr)(<\/div>)/, `$1 ${badge}$2`);
  out = out.replace('<tr><td style="padding:22px 26px;">', box + '<tr><td style="padding:22px 26px;">');
  out = out.replace(footerMarker, box + footerMarker);
  return out;
}

/* 남용 방지: 같은 IP / 이메일의 짧은 시간 내 반복 호출 제한 (best-effort, isolate 메모리) */
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_PER_EMAIL = 3;
const RATE_MAX_PER_IP = 10;
const rateBuckets = new Map<string, number[]>();

function isRateLimited(key: string, limit: number): boolean {
  const now = Date.now();
  const recent = (rateBuckets.get(key) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (recent.length >= limit) {
    rateBuckets.set(key, recent);
    return true;
  }
  recent.push(now);
  rateBuckets.set(key, recent);
  if (rateBuckets.size > 1000) {
    for (const [k, arr] of rateBuckets) {
      if (!arr.some((t) => now - t < RATE_WINDOW_MS)) rateBuckets.delete(k);
    }
  }
  return false;
}

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: CORS_HEADERS });
}

function cleanText(value: unknown, maxLen: number): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, maxLen);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function b64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64Lines(text: string): string {
  const encoded = b64(text);
  const lines: string[] = [];
  for (let i = 0; i < encoded.length; i += 76) lines.push(encoded.slice(i, i + 76));
  return lines.join("\r\n");
}

/* RFC 2047 인코딩 단어 — UTF-8 바이트 30개 이하씩 나눠 75자 제한을 지킨다 */
function encodeHeaderWords(text: string): string {
  const words: string[] = [];
  let chunk = "";
  let chunkBytes = 0;
  for (const ch of text) {
    const size = new TextEncoder().encode(ch).length;
    if (chunk && chunkBytes + size > 30) {
      words.push(`=?UTF-8?B?${b64(chunk)}?=`);
      chunk = "";
      chunkBytes = 0;
    }
    chunk += ch;
    chunkBytes += size;
  }
  if (chunk) words.push(`=?UTF-8?B?${b64(chunk)}?=`);
  return words.join("\r\n ");
}

function kstParts(date: Date): Record<string, string> {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts: Record<string, string> = {};
  for (const p of fmt.formatToParts(date)) parts[p.type] = p.value;
  return parts;
}

function kstDisplay(date: Date): string {
  const p = kstParts(date);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} (KST)`;
}

/* 징계번호 KPSC-D-YYYYMMDD-XXXX — YYYYMMDD 는 KST 날짜, XXXX 는 4자리 0 패딩 case id */
function kstYmd(date: Date): string {
  const p = kstParts(date);
  return `${p.year}${p.month}${p.day}`;
}
function padCaseId(rawId: unknown): string {
  if (rawId === null || rawId === undefined || rawId === "") return "";
  const text = String(rawId).trim();
  if (!text) return "";
  const n = Number(text);
  let out: string;
  if (Number.isFinite(n) && n >= 0 && Math.floor(n) === n) {
    out = String(n);
  } else {
    const digits = text.replace(/\D/g, "");
    out = digits ? digits.slice(-4) : "0";
  }
  while (out.length < 4) out = "0" + out;
  if (out.length > 4) out = out.slice(-4);
  return out;
}
function buildCaseNumber(rawCaseNumber: string, caseId: unknown, createdAt: Date): string {
  const passed = cleanText(rawCaseNumber, 40);
  if (passed) return passed.toUpperCase();
  const idPart = padCaseId(caseId);
  return `KPSC-D-${kstYmd(createdAt)}-${idPart || "0000"}`;
}

function rfc2822Kst(date: Date): string {
  const p = kstParts(date);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const kst = new Date(date.getTime() + 9 * 3600 * 1000);
  const dow = days[kst.getUTCDay()];
  const mon = months[Number(p.month) - 1] ?? "Jan";
  return `${dow}, ${p.day} ${mon} ${p.year} ${p.hour}:${p.minute}:${p.second} +0900`;
}

/* ============================================================================
 * 순수 Deno TLS SMTP 클라이언트 (smtp.naver.com:465, AUTH LOGIN)
 * ========================================================================== */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  }) as Promise<T>;
}

class SmtpClient {
  private conn: Deno.TlsConn;
  private buffer = new Uint8Array(0);
  private decoder = new TextDecoder();
  private encoder = new TextEncoder();
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;

  private constructor(conn: Deno.TlsConn) {
    this.conn = conn;
    const c = conn as unknown as {
      read?: (p: Uint8Array) => Promise<number | null>;
      write?: (p: Uint8Array) => Promise<number>;
      readable?: ReadableStream<Uint8Array>;
      writable?: WritableStream<Uint8Array>;
    };
    /* Deno 1.x Conn.read / Deno 2.x Conn.readable — 둘 다 지원 */
    if (typeof c.read !== "function" && c.readable) this.reader = c.readable.getReader();
    if (typeof c.write !== "function" && c.writable) this.writer = c.writable.getWriter();
  }

  static async connect(hostname: string, port: number): Promise<SmtpClient> {
    const conn = await withTimeout(
      Deno.connectTls({ hostname, port }),
      SMTP_TIMEOUT_MS,
      "SMTP 서버 연결 시간이 초과되었습니다.",
    );
    return new SmtpClient(conn);
  }

  private async readChunk(timeoutMs: number): Promise<number | null> {
    if (this.reader) {
      const out = await withTimeout(this.reader.read(), timeoutMs, "SMTP 응답 시간이 초과되었습니다.");
      if (out.done || !out.value || out.value.length === 0) return out.done ? null : 0;
      const merged = new Uint8Array(this.buffer.length + out.value.length);
      merged.set(this.buffer, 0);
      merged.set(out.value, this.buffer.length);
      this.buffer = merged;
      return out.value.length;
    }
    const chunk = new Uint8Array(4096);
    const n = await withTimeout(
      (this.conn as unknown as { read: (p: Uint8Array) => Promise<number | null> }).read(chunk),
      timeoutMs,
      "SMTP 응답 시간이 초과되었습니다.",
    );
    if (n === null) return null;
    if (n > 0) {
      const merged = new Uint8Array(this.buffer.length + n);
      merged.set(this.buffer, 0);
      merged.set(chunk.subarray(0, n), this.buffer.length);
      this.buffer = merged;
    }
    return n;
  }

  private async readLine(timeoutMs: number): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const idx = this.buffer.indexOf(10);
      if (idx !== -1) {
        const lineBytes = this.buffer.subarray(0, idx);
        this.buffer = this.buffer.slice(idx + 1);
        return this.decoder.decode(lineBytes).replace(/\r$/, "");
      }
      const remaining = Math.max(1000, deadline - Date.now());
      const n = await this.readChunk(remaining);
      if (n === null) throw new Error("SMTP 서버가 연결을 종료했습니다.");
    }
  }

  private async readReply(timeoutMs = SMTP_TIMEOUT_MS): Promise<{ code: number; text: string }> {
    const lines: string[] = [];
    while (lines.length < 100) {
      const line = await this.readLine(timeoutMs);
      lines.push(line);
      if (/^\d{3}(?: |$)/.test(line)) break;
    }
    const last = lines[lines.length - 1] ?? "";
    const code = Number(last.slice(0, 3));
    if (!isFinite(code)) throw new Error("SMTP 응답을 해석할 수 없습니다.");
    return { code, text: lines.join("\n") };
  }

  private async writeRaw(text: string): Promise<void> {
    const data = this.encoder.encode(text);
    if (this.writer) {
      await withTimeout(this.writer.write(data), SMTP_TIMEOUT_MS, "SMTP 전송 시간이 초과되었습니다.");
      return;
    }
    const conn = this.conn as unknown as { write: (p: Uint8Array) => Promise<number> };
    let offset = 0;
    while (offset < data.length) {
      const n = await withTimeout(conn.write(data.subarray(offset)), SMTP_TIMEOUT_MS, "SMTP 전송 시간이 초과되었습니다.");
      offset += n;
    }
  }

  private async expect(step: string, expected: number[]): Promise<{ code: number; text: string }> {
    const res = await this.readReply();
    if (!expected.includes(res.code)) {
      throw new Error(`SMTP ${step} 실패 (${res.code}): ${res.text.replace(/\s+/g, " ").slice(0, 300)}`);
    }
    return res;
  }

  private async command(line: string, step: string, expected: number[]): Promise<{ code: number; text: string }> {
    await this.writeRaw(line + "\r\n");
    return await this.expect(step, expected);
  }

  async send(opts: {
    user: string;
    pass: string;
    envelopeFrom: string;
    envelopeTo: string;
    message: string;
  }): Promise<void> {
    await this.expect("greeting", [220]);
    await this.command("EHLO helplus.kr", "EHLO", [250]);
    await this.command("AUTH LOGIN", "AUTH LOGIN", [334]);
    await this.command(b64(opts.user), "AUTH 사용자", [334]);
    await this.command(b64(opts.pass), "AUTH 비밀번호", [235]);
    await this.command(`MAIL FROM:<${opts.envelopeFrom}>`, "MAIL FROM", [250]);
    await this.command(`RCPT TO:<${opts.envelopeTo}>`, "RCPT TO", [250, 251]);
    await this.command("DATA", "DATA", [354]);
    await this.writeRaw(dotStuff(opts.message) + "\r\n.\r\n");
    await this.expect("메일 본문", [250]);
    try {
      await this.command("QUIT", "QUIT", [221]);
    } catch (_) {
      /* QUIT 응답은 실패해도 발송 자체는 완료된 상태 */
    }
  }

  close() {
    try {
      this.reader?.cancel();
    } catch (_) { /* 무시 */ }
    try {
      this.writer?.releaseLock();
    } catch (_) { /* 무시 */ }
    try {
      this.conn.close();
    } catch (_) {
      /* 이미 닫힌 연결 무시 */
    }
  }
}

function dotStuff(message: string): string {
  return message
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? "." + line : line))
    .join("\r\n");
}

/* ============================================================================
 * 메일 본문 (텍스트 + HTML)
 * ========================================================================== */
type MailContent = { subject: string; text: string; html: string };
type ReportData = {
  email: string;
  emailValid: boolean;
  source: string;
  locationLabel: string;
  locationUrl: string;
  flags: string[];
  reason: string;
  summary: string;
  until: Date;
  detectedAt: Date;
  caseNumber: string;
  deductedPoints: number;
  caseKind: string;
  isTestExempt: boolean;
};
type ReleaseData = {
  email: string;
  name: string;
  reason: string;
  note: string;
  followUpAction: string;
  restoredPoints: number;
  caseId: number | string | null;
  caseNumber: string;
  caseKind: string;
  isTestExempt: boolean;
  releasedAt: Date;
};

function fmtPointsP(n: number): string {
  const v = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  return v > 0 ? `${v.toLocaleString("en-US")} P` : "0 P";
}

/* 징계 구분 — 수동 징계(3,000 P) / 악성 자동 징계(6,000 P) / 자동 징계(5,000 P) */
function detectCaseKind(reason: string, flags: string[], _deducted: number): string {
  const hay = `${reason} ${flags.join(" ")}`;
  if (/manual_point_deduction|\[수동 차감\]|수동\s*징계/.test(hay)) return "수동 징계";
  if (/악성|욕설|비방|협박|혐오|모욕|악플|malicious|abuse/i.test(hay)) return "악성 자동 징계";
  return "자동 징계";
}

/* 내부 영문 코드를 일반 회원이 바로 이해할 수 있는 쉬운 한국어 사유로 변환 */
const REASON_CODE_LABELS: Record<string, string> = {
  false_submission: "허위·장난 작성 의심",
  manual_point_deduction: "관리자 직접 포인트 차감",
  manual_deduction: "관리자 직접 포인트 차감",
  manual_point: "관리자 직접 포인트 차감",
  test_exempt: "테스트 예외 (2주 정지 제외)",
  malicious_content: "욕설·비방·악성 글 의심",
  abuse: "욕설·비방·악성 글 의심",
  profanity: "욕설·비방 의심",
  spam: "광고·스팸 의심",
  advertising: "광고·홍보 의심",
  ad: "광고·홍보 의심",
  ai_detected: "AI 작성 의심",
  ai_content: "AI 작성 의심",
  ai_generated: "AI 작성 의심",
  fake: "허위 정보 의심",
  fraud: "허위·사기 의심",
  duplicate: "같은 내용 반복 작성",
  flood: "같은 내용 반복 작성",
  false_report: "허위 신고 의심",
};

function friendlyReason(value: string): string {
  const raw = cleanText(value, MAX_SUMMARY_LEN);
  if (!raw) return "";
  const whole = raw.toLowerCase();
  if (REASON_CODE_LABELS[whole]) return REASON_CODE_LABELS[whole];
  const parts = raw.split(/\s*[\/,|]\s*/).filter(Boolean);
  const mapped = parts.map((part) => {
    const key = part.trim().toLowerCase();
    return REASON_CODE_LABELS[key] || part.trim();
  });
  let out = mapped.join(" / ");
  /* 코드가 문장 사이에 섞여 있는 경우에도 영문 코드만 한국어로 치환 */
  for (const key of Object.keys(REASON_CODE_LABELS)) {
    const re = new RegExp(`(^|[^A-Za-z0-9_])${key}(?=$|[^A-Za-z0-9_])`, "gi");
    out = out.replace(re, (_m, pre) => pre + REASON_CODE_LABELS[key]);
  }
  return out;
}

function buildAdminMail(data: ReportData): MailContent {
  const { email, locationLabel, locationUrl, flags, summary, reason, until, detectedAt, caseNumber, deductedPoints, caseKind, isTestExempt } = data;
  const registerKindText = isTestExempt ? `${caseKind} (테스트 예외)` : caseKind;
  const detectedKst = kstDisplay(detectedAt);
  const untilKst = kstDisplay(until);
  /* 징계 사유: 실제 입력된 사유(reason)를 우선 표시하고, 없을 때만 flags 로 대체 (내부 영문 코드는 쉬운 한국어로 변환) */
  const friendlyFlags = flags.map(friendlyReason).filter(Boolean);
  const reasonText = friendlyReason(reason) || (friendlyFlags.length ? friendlyFlags.join(" / ") : "허위 정보 작성 패턴 감지");
  const sourceText = locationLabel || "(징계 위치 미입력)";
  const locationUrlText = locationUrl || DISCIPLINE_HOME_URL;
  const emailText = email || "(이메일 미입력 · 비로그인 작성)";
  const deductedText = deductedPoints > 0
    ? `${fmtPointsP(deductedPoints)} 즉시 차감 (징계 해제 시 자동 복구)`
    : "0 P (차감 없음)";
  const suspendPeriodText = isTestExempt ? "테스트 예외 적용 (2주 정지 미적용)" : "계정 로그인 및 신규 회원가입 2주(14일) 일시 정지";
  const suspendUntilText = isTestExempt ? "테스트 예외 적용 — 2주 정지 없음" : untilKst;
  const subject = `[KPSC] ${caseKind} · 징계위원회 등록 알림`;

  const textLines: string[] = [
    `[KPSC] ${caseKind} · 징계위원회 등록 알림`,
    "",
    `${caseKind} 대상으로 감지되어 해당 콘텐츠를 숨김 처리하고 징계위원회에 자동 등록했습니다.`,
    "",
    `· 징계 구분: ${registerKindText}`,
    `· 징계번호: ${caseNumber}`,
    `· 징계 위치: ${sourceText}`,
    `· 징계 위치 바로가기: ${locationUrlText}`,
    `· 이메일: ${emailText}`,
    `· 감지 사유: ${reasonText}`,
    `· 입력 요약: ${summary || "(요약 없음)"}`,
    `· 감지 일시: ${detectedKst}`,
    `· 차감 포인트: ${deductedText}`,
    `· 2주 정지: ${suspendPeriodText}`,
    `· 정지 해제 예정: ${suspendUntilText}`,
    "",
    `관리자 페이지에서 확인: ${ADMIN_PAGE_URL}`,
    `문의/소명 접수 이메일: ${CONTACT_EMAIL}`,
    "",
    "※ 이 메일은 helplus.kr 징계위원회 자동 알림 시스템이 발송했습니다.",
  ];

  const esc = escapeHtml;
  const flagListHtml = friendlyFlags.length
    ? friendlyFlags.map((f) => `<li style="margin:0 0 4px;">${esc(f)}</li>`).join("")
    : `<li style="margin:0 0 4px;">${esc(reasonText)}</li>`;

  const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:24px 12px;background:#f4f6fa;font-family:'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',Arial,sans-serif;color:#1f2937;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;">
  <tr><td style="padding:22px 26px;background:#7f1d1d;color:#ffffff;">
    <div style="font-size:12px;letter-spacing:1.6px;opacity:.85;">KPSC · helplus.kr</div>
    <div style="font-size:21px;font-weight:700;margin-top:6px;">허위 작성 자동 감지 · 14일 정지 알림</div>
  </td></tr>
  <tr><td style="padding:22px 26px;">
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;"><strong>${esc(caseKind)}</strong> 대상으로 감지되어 해당 계정을 <strong>2주(14일)간 로그인·신규 회원가입 일시 정지</strong>하고 차감 포인트를 즉시 차감했습니다.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;">
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:120px;">징계 구분</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(registerKindText)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">징계번호</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(caseNumber)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">징계 위치</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(sourceText)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">징계 위치 바로가기</td><td style="padding:6px 0;font-size:13px;font-weight:700;word-break:break-all;"><a href="${esc(locationUrlText)}" style="color:#1d4ed8;text-decoration:underline;">${esc(locationUrlText)}</a></td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">이메일</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(emailText)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">감지 일시</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(detectedKst)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">차감 포인트</td><td style="padding:6px 0;font-size:13px;font-weight:700;color:#6d28d9;">${esc(deductedText)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">2주 정지</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(suspendPeriodText)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">정지 해제 예정</td><td style="padding:6px 0;font-size:13px;font-weight:700;color:#b91c1c;">${esc(suspendUntilText)}</td></tr>
    </table>
    <h3 style="margin:0 0 8px;font-size:15px;color:#7f1d1d;">감지 사유</h3>
    <ul style="margin:0 0 18px;padding-left:18px;font-size:13px;line-height:1.65;color:#374151;">${flagListHtml}</ul>
    <h3 style="margin:0 0 8px;font-size:15px;color:#7f1d1d;">입력 요약</h3>
    <div style="padding:12px 14px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;font-size:13px;line-height:1.65;color:#374151;word-break:break-word;">${esc(summary || "(요약 없음)")}</div>
    <div style="margin-top:22px;text-align:center;">
      <a href="${ADMIN_PAGE_URL}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">관리자 페이지에서 확인하기</a>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${esc(ADMIN_PAGE_URL)}</div>
    </div>
  </td></tr>
  <tr><td style="padding:14px 26px;background:#f9fafb;font-size:12px;color:#6b7280;line-height:1.6;">이 메일은 helplus.kr 허위 작성 자동 감지 시스템이 자동 발송했습니다. 회신하지 않아도 됩니다.</td></tr>
</table>
</body></html>`;

  return { subject, text: withNoreplyText(textLines), html: withNoreplyHtml(html) };
}

function buildMemberMail(data: ReportData): MailContent {
  const { flags, summary, reason, until, detectedAt, caseNumber, deductedPoints, caseKind, isTestExempt, locationLabel, locationUrl } = data;
  const registerKindText = isTestExempt ? `${caseKind} (테스트 예외)` : caseKind;
  const locationLabelText = locationLabel || "(징계 위치 미입력)";
  const locationUrlText = locationUrl || DISCIPLINE_HOME_URL;
  const detectedKst = kstDisplay(detectedAt);
  const untilKst = kstDisplay(until);
  /* 징계 사유: 실제 입력된 사유(reason)를 우선 표시하고, 없을 때만 flags 로 대체 (내부 영문 코드는 쉬운 한국어로 변환) */
  const friendlyFlags = flags.map(friendlyReason).filter(Boolean);
  const reasonText = friendlyReason(reason) || (friendlyFlags.length ? friendlyFlags.join(" / ") : "허위 정보 작성 패턴 감지");
  const deductedText = deductedPoints > 0
    ? `-${fmtPointsP(deductedPoints)} (즉시 차감 · 징계 해제 시 자동 복구)`
    : "0 P (차감 없음)";
  const suspendPeriodText = isTestExempt ? "테스트 예외 적용 (2주 정지 미적용)" : "2주(14일) — 계정 로그인 및 신규 회원가입 일시 정지";
  const suspendUntilText = isTestExempt ? "테스트 예외 적용 — 2주 정지 없음" : untilKst;
  const subject = `[KPSC] ${caseKind} · 징계위원회 등록 안내 (${isTestExempt ? "테스트 예외 · 2주 정지 미적용" : "2주 정지"} · ${deductedPoints > 0 ? fmtPointsP(deductedPoints) + " 차감" : "포인트 차감 없음"})`;

  const textLines: string[] = [
    `[KPSC] ${caseKind} · 징계위원회 등록 안내`,
    "",
    "안녕하세요, KPSC입니다.",
    `회원님 계정이 ${caseKind} 대상으로 징계위원회에 등록되어 ${isTestExempt ? "테스트 예외가 적용되었습니다(2주 정지 미적용)." : "아래와 같이 2주(14일) 이용이 일시 정지되고 "}포인트가 차감되었습니다.`,
    "",
    `· 징계 구분: ${registerKindText}`,
    `· 징계번호: ${caseNumber}`,
    `· 징계 위치: ${locationLabelText}`,
    `· 징계 위치 바로가기: ${locationUrlText}`,
    `· 감지 일시: ${detectedKst}`,
    `· 징계 사유: ${reasonText}`,
    `· 차감 포인트: ${deductedText}`,
    `· 2주 정지 기간: ${suspendPeriodText}`,
    `· 2주 정지 해제 예정: ${suspendUntilText}`,
    "",
    "징계위원회 해제 시 해제 사유와 징계 이후 조치 사항을 안내드리며, 차감된 포인트는 자동으로 복구되고 2주 정지는 해제됩니다.",
    "본인이 작성하지 않았거나 오해가 있다고 판단되는 경우, 아래 이메일로 사유를 남겨 주시면 확인 후 안내드리겠습니다.",
    `· 소명/문의처: ${CONTACT_EMAIL}`,
    "",
    "※ 이 메일은 helplus.kr 징계위원회 자동 알림 시스템이 발송했습니다.",
  ];

  const esc = escapeHtml;
  const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:24px 12px;background:#f4f6fa;font-family:'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',Arial,sans-serif;color:#1f2937;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;">
  <tr><td style="padding:22px 26px;background:#0f2b5b;color:#ffffff;">
    <div style="font-size:12px;letter-spacing:1.6px;opacity:.85;">KPSC · helplus.kr</div>
    <div style="font-size:21px;font-weight:700;margin-top:6px;">${esc(caseKind)} · 2주(14일) 이용 정지 안내</div>
  </td></tr>
  <tr><td style="padding:22px 26px;">
    <p style="margin:0 0 16px;font-size:14px;line-height:1.75;">안녕하세요, KPSC입니다.<br>회원님 계정이 <strong>${esc(caseKind)}${isTestExempt ? " (테스트 예외)" : ""}</strong> 대상으로 징계위원회에 등록되어 ${isTestExempt ? "<strong>테스트 예외가 적용(2주 정지 미적용)</strong>" : "<strong>2주(14일)간 계정 로그인 및 신규 회원가입이 일시 정지</strong>"}되고 포인트가 차감되었습니다.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;margin-bottom:18px;">
      <tr><td style="padding:12px 14px;font-size:13px;color:#475569;width:130px;">징계 구분</td><td style="padding:12px 14px;font-size:13px;font-weight:800;color:#0f2b5b;">${esc(registerKindText)}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">징계번호</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;font-weight:700;">${esc(caseNumber)}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">징계 위치</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;font-weight:700;">${esc(locationLabelText)}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">징계 위치 바로가기</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;font-weight:700;word-break:break-all;"><a href="${esc(locationUrlText)}" style="color:#1d4ed8;text-decoration:underline;">${esc(locationUrlText)}</a></td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">감지 일시</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;font-weight:700;">${esc(detectedKst)}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">징계 사유</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;font-weight:700;word-break:break-word;">${esc(reasonText)}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">차감 포인트</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:14px;font-weight:800;color:#6d28d9;">${esc(deductedText)}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">2주 정지 기간</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;font-weight:700;">${esc(suspendPeriodText)}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">정지 해제 예정</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:14px;font-weight:800;color:#b91c1c;">${esc(suspendUntilText)}</td></tr>
    </table>
    <div style="padding:12px 14px;background:#f2f7ff;border:1px solid #bfd3f2;border-radius:10px;font-size:13px;line-height:1.7;color:#16305c;margin-bottom:16px;">징계위원회 <strong>해제 시</strong> 해제 사유와 징계 이후 조치 사항을 안내드리며, 차감된 포인트 <strong>${esc(deductedPoints > 0 ? fmtPointsP(deductedPoints) : "0 P")}</strong>는 <strong>자동으로 복구</strong>되고 ${isTestExempt ? "테스트 예외로 2주 정지는 적용되지 않습니다." : "2주 정지는 해제됩니다."}</div>
    <p style="margin:0 0 8px;font-size:13px;line-height:1.7;color:#374151;">본인이 작성하지 않았거나 오해가 있다고 판단되는 경우, 아래 이메일로 사유를 남겨 주시면 확인 후 안내드리겠습니다.</p>
    <p style="margin:0;font-size:14px;font-weight:700;color:#0f2b5b;">소명/문의처: <a href="mailto:${CONTACT_EMAIL}" style="color:#0f766e;">${CONTACT_EMAIL}</a></p>
  </td></tr>
  <tr><td style="padding:14px 26px;background:#f9fafb;font-size:12px;color:#6b7280;line-height:1.6;">이 메일은 helplus.kr 징계위원회 자동 알림 시스템이 자동 발송했습니다. 회신하지 않아도 됩니다.</td></tr>
</table>
</body></html>`;

  return { subject, text: withNoreplyText(textLines), html: withNoreplyHtml(html) };
}

/**
 * action="release": 징계 해제 확인 메일 (회원 + 관리자)
 */
function buildReleaseAdminMail(data: ReleaseData): MailContent {
  const { email, name, reason, note, followUpAction, restoredPoints, caseNumber, caseKind, isTestExempt, releasedAt } = data;
  const releasedKst = kstDisplay(releasedAt);
  const restoredText = restoredPoints > 0 ? `+${fmtPointsP(restoredPoints)} 자동 복구 완료` : "복구 없음 (차감 포인트 0 P)";
  const releaseSuspendText = isTestExempt ? "테스트 예외 적용(2주 정지 미적용) — 정지 없음" : "2주 정지 해제 — 다른 진행 중인 징계가 없으면 계정 로그인·신규 회원가입 정지가 자동 해제되었습니다.";
  const releaseKindText = isTestExempt ? `${caseKind} (테스트 예외)` : caseKind;
  const subject = `[KPSC] 징계위원회 해제 처리 알림 (${releaseKindText})`;
  const textLines: string[] = [
    "[KPSC] 징계위원회 해제 처리 알림",
    "",
    "대표 관리자가 징계위원회의 징계를 해제했습니다.",
    "",
    `· 회원: ${name || "(이름 없음)"} (${email || "이메일 없음"})`,
    `· 징계 구분: ${releaseKindText}`,
    `· 징계번호: ${caseNumber}`,
    `· 징계 사유: ${reason || "(사유 없음)"}`,
    `· 해제 사유: ${note || "(해제 사유 없음)"}`,
    `· 징계 이후 조치 사항: ${followUpAction || "(조치 사항 없음)"}`,
    `· 포인트 자동 복구: ${restoredText}`,
    `· 2주 정지 해제: ${releaseSuspendText}`,
    `· 해제 일시: ${releasedKst}`,
    "",
    `관리자 페이지에서 확인: ${ADMIN_PAGE_URL}`,
    "",
    "※ 이 메일은 helplus.kr 징계위원회 자동 알림 시스템이 발송했습니다.",
  ];
  const esc = escapeHtml;
  const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:24px 12px;background:#f4f6fa;font-family:'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',Arial,sans-serif;color:#1f2937;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;">
  <tr><td style="padding:22px 26px;background:#0f2b5b;color:#ffffff;">
    <div style="font-size:12px;letter-spacing:1.6px;opacity:.85;">KPSC · helplus.kr</div>
    <div style="font-size:21px;font-weight:700;margin-top:6px;">징계위원회 해제 처리 알림</div>
  </td></tr>
  <tr><td style="padding:22px 26px;">
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">대표 관리자가 아래 <strong>${esc(releaseKindText)}</strong>을(를) <strong>해제</strong> 처리했습니다.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;">
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:140px;">회원</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(name || "(이름 없음)")} (${esc(email || "이메일 없음")})</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">징계 구분</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(releaseKindText)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">징계번호</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(caseNumber)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">징계 사유</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(reason || "(사유 없음)")}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">해제 사유</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(note || "(해제 사유 없음)")}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">징계 이후 조치 사항</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(followUpAction || "(조치 사항 없음)")}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">포인트 자동 복구</td><td style="padding:6px 0;font-size:13px;font-weight:800;color:#6d28d9;">${esc(restoredText)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">2주 정지 해제</td><td style="padding:6px 0;font-size:13px;font-weight:700;color:#0a6b5c;">${esc(isTestExempt ? "테스트 예외 적용(2주 정지 미적용)" : releaseSuspendText)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">해제 일시</td><td style="padding:6px 0;font-size:13px;font-weight:700;color:#0a6b5c;">${esc(releasedKst)}</td></tr>
    </table>
    <div style="text-align:center;"><a href="${ADMIN_PAGE_URL}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">관리자 페이지에서 확인하기</a></div>
  </td></tr>
  <tr><td style="padding:14px 26px;background:#f9fafb;font-size:12px;color:#6b7280;line-height:1.6;">이 메일은 helplus.kr 징계위원회 자동 알림 시스템이 발송했습니다.</td></tr>
</table>
</body></html>`;
  return { subject, text: withNoreplyText(textLines), html: withNoreplyHtml(html) };
}

function buildReleaseMemberMail(data: ReleaseData): MailContent {
  const { reason, note, followUpAction, restoredPoints, caseNumber, caseKind, isTestExempt, releasedAt } = data;
  const releasedKst = kstDisplay(releasedAt);
  const restoredText = restoredPoints > 0 ? `+${fmtPointsP(restoredPoints)} 자동 복구 완료` : "복구 없음 (차감 포인트 0 P)";
  const releaseSuspendText = isTestExempt ? "테스트 예외 적용(2주 정지 미적용) — 정지 없음" : "2주 정지 해제 — 다른 진행 중인 징계가 없으면 계정 로그인·신규 회원가입 정지가 자동 해제되었습니다.";
  const releaseKindText = isTestExempt ? `${caseKind} (테스트 예외)` : caseKind;
  const subject = `[KPSC] 징계위원회 징계 해제 안내 (${releaseKindText}${restoredPoints > 0 ? " · " + fmtPointsP(restoredPoints) + " 자동 복구" : ""})`;
  const textLines: string[] = [
    "[KPSC] 징계위원회 징계 해제 안내",
    "",
    "안녕하세요, KPSC입니다.",
    "회원님의 징계위원회 징계가 아래와 같이 해제되었음을 안내드립니다.",
    "",
    `· 징계 구분: ${releaseKindText}`,
    `· 징계번호: ${caseNumber}`,
    `· 징계 사유: ${reason || "(사유 없음)"}`,
    `· 해제 사유: ${note || "(해제 사유 없음)"}`,
    `· 징계 이후 조치 사항: ${followUpAction || "(조치 사항 없음)"}`,
    `· 포인트 자동 복구: ${restoredText}`,
    `· 2주 정지 해제: ${releaseSuspendText}`,
    `· 해제 일시: ${releasedKst}`,
    "",
    "차감되었던 포인트는 위 금액만큼 자동 복구되었으며, 다른 진행 중인 징계가 없다면 2주 정지도 함께 해제되었습니다.",
    `· 문의처: ${CONTACT_EMAIL}`,
    "",
    "※ 이 메일은 helplus.kr 징계위원회 자동 알림 시스템이 발송했습니다.",
  ];
  const esc = escapeHtml;
  const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:24px 12px;background:#f4f6fa;font-family:'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',Arial,sans-serif;color:#1f2937;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;">
  <tr><td style="padding:22px 26px;background:#0f2b5b;color:#ffffff;">
    <div style="font-size:12px;letter-spacing:1.6px;opacity:.85;">KPSC · helplus.kr</div>
    <div style="font-size:21px;font-weight:700;margin-top:6px;">징계 해제 안내</div>
  </td></tr>
  <tr><td style="padding:22px 26px;">
    <p style="margin:0 0 16px;font-size:14px;line-height:1.75;">안녕하세요, KPSC입니다.<br>회원님의 <strong>${esc(releaseKindText)}</strong>이(가) 아래와 같이 <strong>해제</strong>되었음을 안내드립니다.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;margin-bottom:18px;">
      <tr><td style="padding:12px 14px;font-size:13px;color:#475569;width:140px;">징계 구분</td><td style="padding:12px 14px;font-size:13px;font-weight:800;color:#0f2b5b;">${esc(releaseKindText)}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">징계번호</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;font-weight:700;">${esc(caseNumber)}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">징계 사유</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;font-weight:700;word-break:break-word;">${esc(reason || "(사유 없음)")}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">해제 사유</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;font-weight:700;word-break:break-word;">${esc(note || "(해제 사유 없음)")}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">징계 이후 조치 사항</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;font-weight:700;word-break:break-word;">${esc(followUpAction || "(조치 사항 없음)")}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">포인트 자동 복구</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:14px;font-weight:800;color:#6d28d9;">${esc(restoredText)}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">2주 정지 해제</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;font-weight:700;color:#0a6b5c;">${esc(isTestExempt ? "테스트 예외 적용(2주 정지 미적용)" : releaseSuspendText)}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">해제 일시</td><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:14px;font-weight:700;color:#0a6b5c;">${esc(releasedKst)}</td></tr>
    </table>
    <p style="margin:0;font-size:13px;line-height:1.7;color:#374151;">차감되었던 포인트는 위 금액만큼 자동 복구되었으며, ${isTestExempt ? "테스트 예외 건으로 2주 정지는 적용되지 않았습니다." : "다른 진행 중인 징계가 없다면 2주 정지도 함께 해제되었습니다."} 문의는 <a href="mailto:${CONTACT_EMAIL}" style="color:#0f766e;">${CONTACT_EMAIL}</a> 로 보내 주세요.</p>
  </td></tr>
  <tr><td style="padding:14px 26px;background:#f9fafb;font-size:12px;color:#6b7280;line-height:1.6;">이 메일은 helplus.kr 징계위원회 자동 알림 시스템이 자동 발송했습니다.</td></tr>
</table>
</body></html>`;
  return { subject, text: withNoreplyText(textLines), html: withNoreplyHtml(html) };
}

function buildMimeMessage(opts: {
  fromName: string;
  fromEmail: string;
  toEmail: string;
  subject: string;
  text: string;
  html: string;
  date: Date;
}): string {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const boundary = `----=_KPSC_${nonce}`;
  const messageId = `<${nonce}@helplus.kr>`;
  const headers = [
    `From: ${encodeHeaderWords(opts.fromName)} <${opts.fromEmail}>`,
    `Reply-To: ${REPLY_TO_EMAIL}`,
    `To: <${opts.toEmail}>`,
    `Subject: ${encodeHeaderWords(opts.subject)}`,
    `Date: ${rfc2822Kst(opts.date)}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "X-Mailer: KPSC helplus.kr notify-false-report",
  ];
  const body = [
    "This is a multi-part message in MIME format.",
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    b64Lines(opts.text),
    "",
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    b64Lines(opts.html),
    "",
    `--${boundary}--`,
    "",
  ];
  return headers.join("\r\n") + "\r\n\r\n" + body.join("\r\n");
}

async function sendMail(opts: {
  smtpUser: string;
  smtpPass: string;
  toEmail: string;
  content: MailContent;
  date: Date;
}): Promise<void> {
  const message = buildMimeMessage({
    fromName: FROM_NAME,
    fromEmail: opts.smtpUser,
    toEmail: opts.toEmail,
    subject: opts.content.subject,
    text: opts.content.text,
    html: opts.content.html,
    date: opts.date,
  });
  let client: SmtpClient | null = null;
  try {
    client = await SmtpClient.connect(SMTP_HOST, SMTP_PORT);
    await client.send({
      user: opts.smtpUser,
      pass: opts.smtpPass,
      envelopeFrom: opts.smtpUser,
      envelopeTo: opts.toEmail,
      message,
    });
  } finally {
    client?.close();
  }
}

/* ============================================================================
 * Handler
 * ========================================================================== */
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return json({ ok: false, error: "Method not allowed" }, 405);
  }

  /* 1) 요청 본문 검증 */
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch (_) {
    return json({ ok: false, error: "Invalid JSON" }, 400);
  }
  if (!body || typeof body !== "object") {
    return json({ ok: false, error: "Invalid body" }, 400);
  }

  const rawEmail = cleanText(body.email, MAX_EMAIL_LEN).toLowerCase();
  const emailValid = rawEmail !== "" && EMAIL_RE.test(rawEmail);
  const email = emailValid ? rawEmail : "";

  /* 대표 관리자 계정은 발송 대상에서 제외 */
  if (email && ADMIN_EMAILS.includes(email)) {
    return json({ ok: true, sent: false, skipped: true, reason: "admin_account" });
  }

  const rawAction = cleanText(body.action, 20).toLowerCase();
  const action = rawAction === "release" ? "release" : "register";
  const personName = cleanText(body.name, 60);
  const noteText = cleanText(body.note, 500);
  const reasonText = cleanText(body.reason, 300);
  const rawCaseId = body.caseId ?? body.case_id;
  const caseId = (typeof rawCaseId === "number" || typeof rawCaseId === "string") ? rawCaseId : null;
  const rawCaseNumber = typeof body.caseNumber === "string" ? body.caseNumber : (typeof body.case_number === "string" ? body.case_number : "");
  const rawDeducted = body.deductedPoints ?? body.deducted_points ?? 0;
  const deductedPoints = Math.max(0, Math.min(100000000, Math.round(Number(rawDeducted) || 0)));
  const rawRestored = body.restoredPoints ?? body.restored_points ?? 0;
  const restoredPoints = Math.max(0, Math.min(100000000, Math.round(Number(rawRestored) || 0)));
  const followUpAction = cleanText(body.followUpAction ?? body.follow_up_action, 500);

  const source = cleanText(body.source, MAX_SOURCE_LEN);
  const sourceTable = cleanText(body.source_table ?? body.table ?? body.table_name, 60).toLowerCase();
  const rawItemId = body.itemId ?? body.item_id ?? body.id ?? null;
  const rawItemUrl = cleanText(body.sourceUrl ?? body.source_url ?? body.itemUrl ?? body.item_url ?? body.url, 300);
  const disciplineLocation = buildDisciplineLocation({ source, table: sourceTable, itemId: rawItemId, itemUrl: rawItemUrl });
  const flagsRaw = Array.isArray(body.flags) ? body.flags : [];
  const flags: string[] = [];
  for (const f of flagsRaw.slice(0, MAX_FLAGS)) {
    const t = cleanText(f, MAX_FLAG_LEN);
    if (t) flags.push(t);
  }
  const summary = cleanText(body.summary, MAX_SUMMARY_LEN) || flags.join(" / ").slice(0, MAX_SUMMARY_LEN);

  const now = new Date();
  let caseCreatedAt = now;
  const rawCreatedAt = body.createdAt ?? body.created_at;
  if (rawCreatedAt) {
    const parsedCreated = new Date(String(rawCreatedAt));
    if (Number.isFinite(parsedCreated.getTime())) caseCreatedAt = parsedCreated;
  }
  const caseNumber = buildCaseNumber(rawCaseNumber, caseId, caseCreatedAt);
  const kindHint = cleanText(body.caseKind ?? body.case_kind, 30);
  const caseKind = kindHint || detectCaseKind(reasonText || summary, flags, deductedPoints);
  const isTestExempt = flags.includes("test_exempt") || (caseKind === "수동 징계" && /테스트|test/i.test(reasonText || summary));
  let until = new Date(now.getTime() + SUSPENSION_DAYS * 24 * 3600 * 1000);
  if (body.until) {
    const parsed = new Date(String(body.until));
    const t = parsed.getTime();
    if (isFinite(t) && t > now.getTime() - 24 * 3600 * 1000 && t < now.getTime() + 31 * 24 * 3600 * 1000) {
      until = parsed;
    }
  }

  /* 2) 남용 방지 — 같은 IP/이메일의 반복 호출 제한 */
  const ipHeader = req.headers.get("x-forwarded-for") ?? req.headers.get("cf-connecting-ip") ?? "";
  const ip = ipHeader.split(",")[0].trim() || "unknown";
  if (isRateLimited("ip:" + ip, RATE_MAX_PER_IP)) {
    return json({ ok: false, error: "Too many requests" }, 429);
  }
  if (email && isRateLimited("email:" + email, RATE_MAX_PER_EMAIL)) {
    return json({ ok: false, error: "Too many requests for this email" }, 429);
  }

  /* 3) SMTP 설정 확인 */
  const smtpUser = (Deno.env.get("NAVER_SMTP_USER") ?? "").trim() || DEFAULT_SMTP_USER;
  const smtpPass = Deno.env.get("NAVER_SMTP_PASS") ?? "";
  if (!smtpPass) {
    return json({ ok: false, error: "SMTP secret not configured" }, 503);
  }
  const adminNotifyEmail = (Deno.env.get("ADMIN_NOTIFY_EMAIL") ?? "").trim() || DEFAULT_ADMIN_NOTIFY_EMAIL;

  /* 3-1) 해제(release) 메일 — 회원 + 관리자 */
  if (action === "release") {
    const rdata: ReleaseData = {
      email,
      name: personName,
      reason: reasonText,
      note: noteText,
      followUpAction,
      restoredPoints,
      caseId,
      caseNumber,
      caseKind,
      isTestExempt,
      releasedAt: now,
    };
    const adminMail = buildReleaseAdminMail(rdata);
    let adminSent = false;
    let adminError = "";
    try {
      await sendMail({ smtpUser, smtpPass, toEmail: adminNotifyEmail, content: adminMail, date: now });
      adminSent = true;
    } catch (err) {
      adminError = err instanceof Error ? err.message : String(err);
      console.error("[notify-false-report] 해제 관리자 메일 발송 실패:", adminError);
    }
    let memberSent = false;
    let memberError = "";
    if (emailValid && email) {
      const memberMail = buildReleaseMemberMail(rdata);
      try {
        await sendMail({ smtpUser, smtpPass, toEmail: email, content: memberMail, date: now });
        memberSent = true;
      } catch (err) {
        memberError = err instanceof Error ? err.message : String(err);
        console.error("[notify-false-report] 해제 회원 메일 발송 실패:", memberError);
      }
    }
    if (!adminSent) {
      return json({ ok: false, action, error: "SMTP send failed", detail: adminError.slice(0, 300), member: emailValid ? memberSent : "skipped" }, 502);
    }
    return json({
      ok: true,
      action,
      sent: true,
      caseNumber,
      admin: { to: adminNotifyEmail, subject: adminMail.subject },
      member: emailValid ? { to: email, sent: memberSent, error: memberError ? memberError.slice(0, 200) : undefined } : { skipped: "no_valid_email" },
    });
  }

  const data: ReportData = {
    email,
    emailValid,
    source,
    locationLabel: disciplineLocation.label,
    locationUrl: disciplineLocation.url,
    flags,
    reason: reasonText,
    summary,
    until,
    detectedAt: now,
    caseNumber,
    deductedPoints,
    caseKind,
    isTestExempt,
  };

  /* 4) 메일 1 → 관리자 */
  const adminMail = buildAdminMail(data);
  let adminSent = false;
  let adminError = "";
  try {
    await sendMail({ smtpUser, smtpPass, toEmail: adminNotifyEmail, content: adminMail, date: now });
    adminSent = true;
  } catch (err) {
    adminError = err instanceof Error ? err.message : String(err);
    console.error("[notify-false-report] 관리자 메일 발송 실패:", adminError);
  }

  /* 5) 메일 2 → 회원 본인 (유효한 이메일 형식일 때만) */
  let memberSent = false;
  let memberError = "";
  if (emailValid && email) {
    const memberMail = buildMemberMail(data);
    try {
      await sendMail({ smtpUser, smtpPass, toEmail: email, content: memberMail, date: now });
      memberSent = true;
    } catch (err) {
      memberError = err instanceof Error ? err.message : String(err);
      console.error("[notify-false-report] 회원 메일 발송 실패:", memberError);
    }
  }

  if (!adminSent) {
    return json({
      ok: false,
      error: "SMTP send failed",
      detail: adminError.slice(0, 300),
      member: emailValid ? memberSent : "skipped",
    }, 502);
  }

  return json({
    ok: true,
    action,
    sent: true,
    caseNumber,
    admin: { to: adminNotifyEmail, subject: adminMail.subject },
    member: emailValid ? { to: email, sent: memberSent, error: memberError ? memberError.slice(0, 200) : undefined } : { skipped: "no_valid_email" },
    untilKst: kstDisplay(until),
  });
});
