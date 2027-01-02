import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

/*
 * notify-member-status — 회원가입 승인 축하 · 등업 · 등급 하락 안내 메일 (KPSC helplus.kr)
 * ------------------------------------------------------------------------------
 * admin.html · board.html 에서 대표 관리자가 아래 동작을 마친 직후
 * 비차단(fire-and-forget)으로 호출합니다.
 *
 *   POST /functions/v1/notify-member-status
 *   Authorization: Bearer <대표 관리자 access_token>
 *   { action, email, name, ... }
 *
 * · 요청자 JWT 를 Supabase Auth 로 검증하고, 대표 관리자(helplus_kr@naver.com)만
 *   호출할 수 있습니다. (그 외 403)
 * · 메일은 입력받은 회원 이메일(email)로 발송합니다.
 *
 *   action="approve"       회원가입 승인 직후
 *       → [KPSC 발신전용] 회원가입을 축하드립니다!
 *       { email, name, newGrade, points, note }
 *   action="grade_up"      회원 등급 상승 직후
 *       → [KPSC] 회원 등급이 {newGrade}(으)로 등업되었습니다
 *       { email, name, oldGrade, newGrade, note }
 *   action="grade_down"    회원 등급 하락 직후
 *       → [KPSC] 회원 등급 변경 안내 ({oldGrade} → {newGrade})
 *       { email, name, oldGrade, newGrade, note }
 *   action="restore_hold"  게시글 복구 요청 [보류] 직후 (작성자에게)
 *       → [KPSC] 게시글 복구 요청이 보류되었습니다
 *       { email, name, table, title, reason, refundedPoints, balanceAfter, alreadyRefunded }
 *   action="inquiry_hold"  1:1 문의 상태 '보류' 저장 직후 (문의자에게)
 *       → [KPSC] 1:1 문의가 보류 처리되었습니다
 *       { email, name, inquiryType, message, reply, note }
 *   action="inquiry_reply" 1:1 문의 관리자 답변 등록/수정 직후 (문의자에게)
 *       → [KPSC] 1:1 문의에 관리자 답변이 등록되었습니다
 *       { email, name, inquiryType, message, reply, status, note }
 *   action="admin_reply"   게시판(회원 게시판·고객의 소리) 관리자 답변·댓글 직후 (원글 작성자에게)
 *       → [KPSC] 작성하신 글에 관리자 답변이 등록되었습니다
 *       { email, name, table, boardLabel, title, reply, link, note }
 *   action="notice_new"    관리자 공지 처음 게시 직후 (승인 회원 전체에게)
 *       → [KPSC] 새 공지: {title}
 *       { email, name, title, cat, date, body, link }
 * · 순수 Deno TLS SMTP(smtp.naver.com:465, AUTH LOGIN) 로 발송합니다.
 * · 필요한 시크릿(Edge Function Secrets):
 *     NAVER_SMTP_PASS  (필수) 네이버 메일 애플리케이션 비밀번호
 *     NAVER_SMTP_USER  (선택) 기본값 helplus_kr@naver.com
 *   NAVER_SMTP_PASS 가 없으면 503 { ok: false, error: "SMTP secret not configured" } 를 반환합니다.
 * · verify_jwt 정책은 notify-profile-change 와 동일하게 유지합니다(기본 Verify JWT ON).
 */

const ADMIN_EMAILS = ["helplus_kr@naver.com"];
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "https://helplus.kr",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

const VALID_ACTIONS = [
  "approve",
  "grade_up",
  "grade_down",
  "restore_hold",
  "inquiry_hold",
  "inquiry_reply",
  "admin_reply",
  "notice_new",
] as const;
type Action = (typeof VALID_ACTIONS)[number];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DEFAULT_POINTS = 400000;
const MAX_EMAIL_LEN = 120;
const MAX_NAME_LEN = 80;
const MAX_GRADE_LEN = 30;
const MAX_NOTE_LEN = 300;
const MAX_TITLE_LEN = 120;
const MAX_MESSAGE_LEN = 400;
const MAX_REPLY_LEN = 2000;
const MAX_STATUS_LEN = 20;

const SMTP_HOST = "smtp.naver.com";
const SMTP_PORT = 465;
const SMTP_TIMEOUT_MS = 15000;
const DEFAULT_SMTP_USER = "helplus_kr@naver.com";
const CONTACT_EMAIL = "4534q@kakao.com";
const LOGIN_URL = "https://helplus.kr/login.html";
const BOARD_URL = "https://helplus.kr/board.html";
const MYPAGE_URL = "https://helplus.kr/mypage.html";
const VOC_URL = "https://helplus.kr/#voc";
const NOTICES_URL = "https://helplus.kr/#notices";
const MAX_NOTICE_BODY_LEN = 4000;
const REPLY_TO_EMAIL = "no-reply@helplus.kr";
const FROM_NAME = "KPSC 발신전용";

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: CORS_HEADERS });
}

function cleanText(value: unknown, maxLen: number): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, maxLen);
}

/* 줄바꿈을 살려 두는 정리 (문의 내용·답변 본문용) */
function cleanMultiline(value: unknown, maxLen: number): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/[\t]+/g, " ").trim().slice(0, maxLen);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtNumber(n: number): string {
  return Math.round(n).toLocaleString("en-US");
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

type MemberStatusParams = {
  action: Action;
  email: string;
  name: string;
  oldGrade: string;
  newGrade: string;
  points: number;
  note: string;
  at: Date;
  /* restore_hold */
  table: string;
  title: string;
  reason: string;
  refundedPoints: number;
  balanceAfter: number | null;
  alreadyRefunded: boolean;
  /* inquiry_hold / inquiry_reply / admin_reply */
  inquiryType: string;
  message: string;
  reply: string;
  status: string;
  link: string;
  boardLabel: string;
  /* notice_new */
  cat: string;
  noticeDate: string;
  noticeBody: string;
};

const esc = escapeHtml;

const NOREPLY_MAIN = "※ 본 메일은 발신전용 메일입니다. 이 메일로 회신하셔도 답변되지 않습니다.";
const NOREPLY_GENERAL_EMAIL = "skytravegroupoffice@naver.com";
const NOREPLY_GUIDE = "홈페이지·SNS 문의: 4534q@kakao.com / 일반 문의(회신·답장 가능): skytravegroupoffice@naver.com / 1:1 문의: https://helplus.kr / 카카오채널: http://pf.kakao.com/_VqFIX";

/* 모든 메일 text/plain 에 발신전용 안내를 상·하단에 넣는다 */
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

/* 게시판 테이블 → 표시 이름 */
function boardKindLabel(table: string, fallback: string): string {
  if (table === "grade_boards") return "회원 게시판";
  if (table === "voc") return "고객의 소리";
  if (table === "voc_comments") return "고객의 소리 댓글";
  return fallback || "게시판";
}

function truncateText(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  return value.slice(0, maxLen) + "…";
}

function htmlShell(opts: { title: string; header: string; body: string; footer: string }): string {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><title>${esc(opts.title)}</title></head>
<body style="margin:0;padding:24px 12px;background:#f4f6fa;font-family:'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',Arial,sans-serif;color:#1f2937;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;">
  <tr><td style="padding:22px 26px;background:#0f2b5b;color:#ffffff;">
    <div style="font-size:12px;letter-spacing:1.6px;opacity:.85;">KPSC · helplus.kr <span style="display:inline-block;margin-left:8px;padding:2px 8px;border:1px solid rgba(255,255,255,.75);border-radius:999px;font-size:11px;font-weight:700;letter-spacing:.5px;">발신전용 · 회신 불가</span></div>
    <div style="font-size:21px;font-weight:700;margin-top:6px;">${esc(opts.header)}</div>
  </td></tr>
  <tr><td style="padding:12px 26px;background:#fff7ed;border-top:2px solid #f97316;border-bottom:1px solid #fed7aa;">
    <div style="font-size:14px;font-weight:800;color:#c2410c;line-height:1.55;">${esc(NOREPLY_MAIN)}</div>
    <div style="margin-top:4px;font-size:12px;color:#7c2d12;line-height:1.6;">${esc(NOREPLY_GUIDE)}</div>
  </td></tr>
  <tr><td style="padding:22px 26px;">
${opts.body}
  </td></tr>
  <tr><td style="padding:12px 26px;background:#fff7ed;border-top:1px solid #fed7aa;border-bottom:1px solid #fed7aa;">
    <div style="font-size:13px;font-weight:800;color:#c2410c;line-height:1.55;">${esc(NOREPLY_MAIN)}</div>
    <div style="margin-top:4px;font-size:12px;color:#7c2d12;line-height:1.6;">${esc(NOREPLY_GUIDE)}</div>
  </td></tr>
  <tr><td style="padding:14px 26px;background:#f9fafb;font-size:12px;color:#6b7280;line-height:1.6;">${esc(opts.footer)}</td></tr>
</table>
</body></html>`;
}

function noteBlock(note: string): { text: string; html: string } {
  if (!note) return { text: "", html: "" };
  return {
    text: `\r\n[안내 사항]\r\n${note}\r\n`,
    html: `<div style="margin:18px 0 0;padding:12px 14px;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;font-size:13px;color:#78350f;line-height:1.6;"><strong>안내 사항</strong><br>${esc(note).replace(/\n/g, "<br>")}</div>`,
  };
}

function buildApproveMail(p: MemberStatusParams): MailContent {
  const grade = p.newGrade || "일반";
  const pointsText = `${fmtNumber(p.points)} P`;
  const subject = "[KPSC 발신전용] 회원가입을 축하드립니다!";
  const note = noteBlock(p.note);

  const textLines: string[] = [
    "[KPSC 발신전용] 회원가입을 축하드립니다!",
    "",
    `${p.name ? p.name + " 님, " : ""}KPSC 회원가입을 진심으로 축하드립니다!`,
    "",
    "KPSC와 함께 행복한 시간 만들어 봐요!",
    "다시 한 번 회원가입을 진심으로 축하드립니다.",
    "",
    "아래 회원 정보를 확인해 주세요.",
    "",
    `· 이름: ${p.name || "(이름 없음)"}`,
    `· 이메일(ID): ${p.email}`,
    `· 회원 등급: ${grade}`,
    `· 기본 제공 포인트: ${pointsText}`,
    "",
    "[포인트 이용 안내]",
    "· 기본 포인트는 매월 1일에 자동 충전됩니다.",
    "· 포인트는 매월 말일에 소멸되며 다음 달로 이월되지 않습니다.",
    "· 포인트 적립·차감 내역과 잔액은 마이페이지에서 확인할 수 있습니다.",
    note.text,
    `로그인하기: ${LOGIN_URL}`,
    "",
    "※ 이 메일은 helplus.kr 회원가입 축하 안내로 자동 발송되었습니다.",
  ];

  const body = `
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">${esc(p.name ? p.name + " 님, " : "")}<strong>KPSC 회원가입을 진심으로 축하드립니다!</strong></p>
    <div style="margin:0 0 18px;padding:16px 18px;background:#eff6ff;border:1px solid #bfdbfe;border-left:4px solid #1d4ed8;border-radius:10px;font-size:15px;line-height:1.7;color:#0f2b5b;text-align:center;">
      <div style="font-size:17px;font-weight:800;">KPSC와 함께 행복한 시간 만들어 봐요!</div>
      <div style="margin-top:6px;font-size:14px;font-weight:700;">다시 한 번 회원가입을 진심으로 축하드립니다.</div>
    </div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;">
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:130px;">이름</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(p.name || "(이름 없음)")}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">이메일(ID)</td><td style="padding:6px 0;font-size:13px;font-weight:700;word-break:break-word;">${esc(p.email)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">회원 등급</td><td style="padding:6px 0;font-size:13px;font-weight:700;color:#0f2b5b;">${esc(grade)}</td></tr>
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;">
      <tr><td style="padding:14px 16px;font-size:13px;color:#166534;">기본 제공 포인트</td><td align="right" style="padding:14px 16px;font-size:18px;font-weight:700;color:#166534;">${esc(pointsText)}</td></tr>
    </table>
    <h3 style="margin:20px 0 8px;font-size:15px;color:#0f2b5b;">포인트 이용 안내</h3>
    <ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.8;color:#374151;">
      <li>기본 포인트는 <strong>매월 1일</strong>에 자동 충전됩니다.</li>
      <li>포인트는 <strong>매월 말일</strong>에 소멸되며 다음 달로 이월되지 않습니다.</li>
      <li>포인트 적립·차감 내역과 잔액은 마이페이지에서 확인할 수 있습니다.</li>
    </ul>
    ${note.html}
    <div style="margin-top:22px;text-align:center;">
      <a href="${LOGIN_URL}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">로그인하기</a>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${esc(LOGIN_URL)}</div>
    </div>`;

  return {
    subject,
    text: withNoreplyText(textLines),
    html: htmlShell({
      title: subject,
      header: "회원가입을 축하드립니다!",
      body,
      footer: "이 메일은 helplus.kr 회원가입 축하 안내로 자동 발송되었습니다. 문의: " + CONTACT_EMAIL,
    }),
  };
}

function buildGradeUpMail(p: MemberStatusParams): MailContent {
  const from = p.oldGrade || "이전 등급";
  const to = p.newGrade || "";
  const when = kstDisplay(p.at);
  const subject = `[KPSC] 회원 등급이 ${to}(으)로 등업되었습니다`;
  const note = noteBlock(p.note);

  const textLines: string[] = [
    `[KPSC] 회원 등급이 ${to}(으)로 등업되었습니다`,
    "",
    `${p.name ? p.name + " 님, " : ""}KPSC 회원 등급이 등업되었습니다. 축하드립니다!`,
    "",
    `· 이전 등급: ${from}`,
    `· 새 등급: ${to}`,
    `· 변경 일시: ${when}`,
    `· 회원 이메일: ${p.email}`,
    note.text,
    `게시판 이용하기: ${BOARD_URL}`,
    "",
    "※ 이 메일은 helplus.kr 회원 등급 변경 안내로 자동 발송되었습니다.",
  ];

  const body = `
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">${esc(p.name ? p.name + " 님, " : "")}KPSC 회원 등급이 <strong>등업</strong>되었습니다. 축하드립니다!</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;">
      <tr>
        <td align="center" style="padding:16px 10px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;font-size:13px;color:#6b7280;width:44%;">이전 등급<div style="margin-top:6px;font-size:17px;font-weight:700;color:#6b7280;">${esc(from)}</div></td>
        <td align="center" style="font-size:20px;color:#0f2b5b;width:12%;">→</td>
        <td align="center" style="padding:16px 10px;background:#eff6ff;border:2px solid #1d4ed8;border-radius:10px;font-size:13px;color:#1d4ed8;width:44%;">새 등급<div style="margin-top:6px;font-size:20px;font-weight:700;color:#1d4ed8;">${esc(to)}</div></td>
      </tr>
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:110px;">변경 일시</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(when)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">회원 이메일</td><td style="padding:6px 0;font-size:13px;font-weight:700;word-break:break-word;">${esc(p.email)}</td></tr>
    </table>
    ${note.html}
    <div style="margin-top:22px;text-align:center;">
      <a href="${BOARD_URL}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">게시판 이용하기</a>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${esc(BOARD_URL)}</div>
    </div>`;

  return {
    subject,
    text: withNoreplyText(textLines),
    html: htmlShell({
      title: subject,
      header: "회원 등급 등업 안내",
      body,
      footer: "이 메일은 helplus.kr 회원 등급 변경 안내로 자동 발송되었습니다. 문의: " + CONTACT_EMAIL,
    }),
  };
}

function buildGradeDownMail(p: MemberStatusParams): MailContent {
  const from = p.oldGrade || "이전 등급";
  const to = p.newGrade || "";
  const when = kstDisplay(p.at);
  const subject = `[KPSC] 회원 등급 변경 안내 (${from} → ${to})`;
  const note = noteBlock(p.note);

  const textLines: string[] = [
    `[KPSC] 회원 등급 변경 안내 (${from} → ${to})`,
    "",
    `${p.name ? p.name + " 님, " : ""}안녕하세요. KPSC 입니다.`,
    "회원님의 KPSC 회원 등급이 아래와 같이 변경되었음을 안내드립니다.",
    "",
    `· 이전 등급: ${from}`,
    `· 새 등급: ${to}`,
    `· 변경 일시: ${when}`,
    `· 회원 이메일: ${p.email}`,
    note.text,
    "등급 변경과 관련하여 궁금하신 점이 있으시면 아래 문의처로 연락해 주시면 자세히 안내드리겠습니다.",
    "",
    `문의처: ${CONTACT_EMAIL}`,
    `로그인하기: ${LOGIN_URL}`,
    "",
    "※ 이 메일은 helplus.kr 회원 등급 변경 안내로 자동 발송되었습니다.",
  ];

  const body = `
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">${esc(p.name ? p.name + " 님, " : "")}안녕하세요. KPSC 입니다.<br>회원님의 KPSC 회원 등급이 아래와 같이 변경되었음을 안내드립니다.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;">
      <tr>
        <td align="center" style="padding:16px 10px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;font-size:13px;color:#6b7280;width:44%;">이전 등급<div style="margin-top:6px;font-size:17px;font-weight:700;color:#6b7280;">${esc(from)}</div></td>
        <td align="center" style="font-size:20px;color:#0f2b5b;width:12%;">→</td>
        <td align="center" style="padding:16px 10px;background:#fef2f2;border:2px solid #b91c1c;border-radius:10px;font-size:13px;color:#b91c1c;width:44%;">새 등급<div style="margin-top:6px;font-size:20px;font-weight:700;color:#b91c1c;">${esc(to)}</div></td>
      </tr>
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:110px;">변경 일시</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(when)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">회원 이메일</td><td style="padding:6px 0;font-size:13px;font-weight:700;word-break:break-word;">${esc(p.email)}</td></tr>
    </table>
    ${note.html}
    <div style="margin-top:18px;padding:12px 14px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;font-size:13px;color:#475569;line-height:1.6;">
      등급 변경과 관련하여 궁금하신 점이 있으시면 아래 문의처로 연락해 주시면 자세히 안내드리겠습니다.<br>
      문의처: <strong>${esc(CONTACT_EMAIL)}</strong>
    </div>
    <div style="margin-top:22px;text-align:center;">
      <a href="${LOGIN_URL}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">helplus.kr 로그인하기</a>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${esc(LOGIN_URL)}</div>
    </div>`;

  return {
    subject,
    text: withNoreplyText(textLines),
    html: htmlShell({
      title: subject,
      header: "회원 등급 변경 안내",
      body,
      footer: "이 메일은 helplus.kr 회원 등급 변경 안내로 자동 발송되었습니다. 문의: " + CONTACT_EMAIL,
    }),
  };
}

/* ---------- restore_hold : 게시글 복구 요청 [보류] ---------- */
function buildRestoreHoldMail(p: MemberStatusParams): MailContent {
  const kind = boardKindLabel(p.table, p.boardLabel);
  const titleText = p.title || "(제목 없음)";
  const reasonText = p.reason || p.note || "관리자 확인이 필요하여 보류되었습니다.";
  const subject = "[KPSC] 게시글 복구 요청이 보류되었습니다";

  let refundHeadline = "절반 포인트 자동 복구 없음";
  let refundDetail = "이 건은 차감된 포인트가 없어 자동 복구되는 포인트가 없습니다.";
  if (p.refundedPoints > 0) {
    refundHeadline = `+${fmtNumber(p.refundedPoints)} P 자동 복구 완료`;
    refundDetail = `보류 처리에 따라 신청 시 차감되었던 40 P의 절반인 +${fmtNumber(p.refundedPoints)} P가 회원님의 포인트로 자동 복구되었습니다.`;
    if (p.balanceAfter !== null) refundDetail += ` 복구 후 포인트 잔액은 ${fmtNumber(p.balanceAfter)} P 입니다.`;
  } else if (p.alreadyRefunded) {
    refundHeadline = "이미 절반 복구 완료";
    refundDetail = "이 건은 이전 보류 처리 시 이미 절반 포인트가 복구되어 추가로 복구되지 않았습니다.";
    if (p.balanceAfter !== null) refundDetail += ` 현재 포인트 잔액은 ${fmtNumber(p.balanceAfter)} P 입니다.`;
  } else if (p.balanceAfter !== null) {
    refundDetail += ` 현재 포인트 잔액은 ${fmtNumber(p.balanceAfter)} P 입니다.`;
  }

  const textLines: string[] = [
    subject,
    "",
    `${p.name ? p.name + " 님, " : ""}회원님이 요청하신 게시글 복구 요청이 아래 사유로 보류되었습니다.`,
    "",
    `· 게시판: ${kind}`,
    `· 글 제목: ${titleText}`,
    `· 보류 사유: ${reasonText}`,
    "",
    "[포인트 안내]",
    `· ${refundHeadline}`,
    `· ${refundDetail}`,
    "",
    "보류된 복구 요청은 관리자 확인 후 순차적으로 처리됩니다. 자세한 내용은 마이페이지에서 확인해 주세요.",
    `마이페이지: ${MYPAGE_URL}`,
    "",
    "※ 이 메일은 helplus.kr 복구 요청 보류 안내로 자동 발송되었습니다.",
  ];

  const body = `
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">${esc(p.name ? p.name + " 님, " : "")}회원님이 요청하신 게시글 복구 요청이 아래 사유로 <strong>보류</strong>되었습니다.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;">
      <tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;border-bottom:1px solid #e5e7eb;">게시판</td><td style="padding:10px 14px;font-size:13px;font-weight:700;border-bottom:1px solid #e5e7eb;">${esc(kind)}</td></tr>
      <tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;border-bottom:1px solid #e5e7eb;">글 제목</td><td style="padding:10px 14px;font-size:13px;font-weight:700;word-break:break-word;border-bottom:1px solid #e5e7eb;">${esc(titleText)}</td></tr>
      <tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;">보류 사유</td><td style="padding:10px 14px;font-size:13px;font-weight:700;color:#9a3412;word-break:break-word;">${esc(reasonText)}</td></tr>
    </table>
    <div style="margin:0 0 6px;font-size:15px;font-weight:700;color:#0f2b5b;">포인트 안내</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;">
      <tr><td style="padding:14px 16px;font-size:13px;color:#166534;width:170px;">절반 포인트 자동 복구</td><td align="right" style="padding:14px 16px;font-size:17px;font-weight:700;color:#166534;">${esc(refundHeadline)}</td></tr>
    </table>
    <p style="margin:12px 0 0;font-size:13px;line-height:1.7;color:#374151;">${esc(refundDetail)}</p>
    <p style="margin:14px 0 0;font-size:13px;line-height:1.7;color:#374151;">보류된 복구 요청은 관리자 확인 후 순차적으로 처리됩니다. 자세한 내용은 마이페이지에서 확인해 주세요.</p>
    <div style="margin-top:22px;text-align:center;">
      <a href="${MYPAGE_URL}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">마이페이지에서 확인하기</a>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${esc(MYPAGE_URL)}</div>
    </div>`;

  return {
    subject,
    text: withNoreplyText(textLines),
    html: htmlShell({
      title: subject,
      header: "게시글 복구 요청 보류 안내",
      body,
      footer: "이 메일은 helplus.kr 복구 요청 보류 안내로 자동 발송되었습니다.",
    }),
  };
}

/* ---------- inquiry_hold : 1:1 문의 보류 ---------- */
function buildInquiryHoldMail(p: MemberStatusParams): MailContent {
  const subject = "[KPSC] 1:1 문의가 보류 처리되었습니다";
  const inqType = p.inquiryType || "1:1 문의";
  const summary = truncateText(p.message || "(문의 내용 없음)", MAX_MESSAGE_LEN);
  const holdText = p.reply || p.reason || p.note || "담당자 확인 후 순차적으로 안내드리겠습니다.";

  const textLines: string[] = [
    subject,
    "",
    `${p.name ? p.name + " 님, " : ""}접수하신 1:1 문의가 보류 처리되었음을 안내드립니다.`,
    "",
    `· 문의 유형: ${inqType}`,
    `· 문의 내용: ${summary}`,
    `· 처리 상태: 보류`,
    "",
    "[보류 안내]",
    holdText,
    "",
    "보류된 문의는 담당자 확인 후 순차적으로 처리되며, 처리 결과는 마이페이지 ‘내 1:1 문의 내역’에서 확인할 수 있습니다.",
    `마이페이지: ${MYPAGE_URL}`,
    "",
    "※ 이 메일은 helplus.kr 1:1 문의 보류 안내로 자동 발송되었습니다.",
  ];

  const body = `
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">${esc(p.name ? p.name + " 님, " : "")}접수하신 1:1 문의가 <strong>보류</strong> 처리되었음을 안내드립니다.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;">
      <tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;border-bottom:1px solid #e5e7eb;">문의 유형</td><td style="padding:10px 14px;font-size:13px;font-weight:700;border-bottom:1px solid #e5e7eb;">${esc(inqType)}</td></tr>
      <tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;border-bottom:1px solid #e5e7eb;">문의 내용</td><td style="padding:10px 14px;font-size:13px;color:#374151;word-break:break-word;border-bottom:1px solid #e5e7eb;">${esc(summary).replace(/\n/g, "<br>")}</td></tr>
      <tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;border-bottom:1px solid #e5e7eb;">처리 상태</td><td style="padding:10px 14px;font-size:13px;font-weight:700;color:#9a3412;border-bottom:1px solid #e5e7eb;">보류</td></tr>
    </table>
    <div style="padding:14px 16px;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;">
      <div style="font-size:13px;font-weight:700;color:#78350f;margin-bottom:6px;">보류 안내</div>
      <div style="font-size:13px;line-height:1.7;color:#78350f;white-space:pre-wrap;word-break:break-word;">${esc(holdText)}</div>
    </div>
    <p style="margin:14px 0 0;font-size:13px;line-height:1.7;color:#374151;">보류된 문의는 담당자 확인 후 순차적으로 처리되며, 처리 결과는 마이페이지 ‘내 1:1 문의 내역’에서 확인할 수 있습니다.</p>
    <div style="margin-top:22px;text-align:center;">
      <a href="${MYPAGE_URL}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">마이페이지에서 확인하기</a>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${esc(MYPAGE_URL)}</div>
    </div>`;

  return {
    subject,
    text: withNoreplyText(textLines),
    html: htmlShell({
      title: subject,
      header: "1:1 문의 보류 안내",
      body,
      footer: "이 메일은 helplus.kr 1:1 문의 보류 안내로 자동 발송되었습니다. 문의: " + CONTACT_EMAIL,
    }),
  };
}

/* ---------- inquiry_reply : 1:1 문의 관리자 답변 등록/수정 ---------- */
function buildInquiryReplyMail(p: MemberStatusParams): MailContent {
  const subject = "[KPSC] 1:1 문의에 관리자 답변이 등록되었습니다";
  const inqType = p.inquiryType || "1:1 문의";
  const summary = truncateText(p.message || "(문의 내용 없음)", MAX_MESSAGE_LEN);
  const replyText = p.reply || "";
  const statusText = p.status || "답변완료";

  const textLines: string[] = [
    subject,
    "",
    `${p.name ? p.name + " 님, " : ""}문의하신 1:1 문의에 관리자 답변이 등록되었습니다.`,
    "",
    `· 문의 유형: ${inqType}`,
    `· 문의 내용: ${summary}`,
    `· 처리 상태: ${statusText}`,
    "",
    "[관리자 답변]",
    replyText,
    "",
    `마이페이지에서 확인: ${MYPAGE_URL}`,
    `공개 게시판(1:1 문의 답변): ${BOARD_URL}`,
    "",
    "※ 이 메일은 helplus.kr 1:1 문의 답변 안내로 자동 발송되었습니다.",
  ];

  const body = `
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">${esc(p.name ? p.name + " 님, " : "")}문의하신 1:1 문의에 <strong>관리자 답변</strong>이 등록되었습니다.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;">
      <tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;border-bottom:1px solid #e5e7eb;">문의 유형</td><td style="padding:10px 14px;font-size:13px;font-weight:700;border-bottom:1px solid #e5e7eb;">${esc(inqType)}</td></tr>
      <tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;border-bottom:1px solid #e5e7eb;">문의 내용</td><td style="padding:10px 14px;font-size:13px;color:#374151;word-break:break-word;border-bottom:1px solid #e5e7eb;">${esc(summary).replace(/\n/g, "<br>")}</td></tr>
      <tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;">처리 상태</td><td style="padding:10px 14px;font-size:13px;font-weight:700;color:#0f766e;">${esc(statusText)}</td></tr>
    </table>
    <div style="padding:16px 18px;background:#f0fdfa;border:1px solid #99f6e4;border-left:4px solid #0e8a76;border-radius:10px;">
      <div style="font-size:13px;font-weight:700;color:#0a6b5c;margin-bottom:8px;">관리자 답변</div>
      <div style="font-size:14px;line-height:1.75;color:#123b34;white-space:pre-wrap;word-break:break-word;">${esc(replyText)}</div>
    </div>
    <div style="margin-top:22px;text-align:center;">
      <a href="${MYPAGE_URL}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">마이페이지에서 확인하기</a>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${esc(MYPAGE_URL)}</div>
      <div style="margin-top:14px;font-size:12px;color:#6b7280;">공개 게시판 💬 1:1 문의 답변: <a href="${BOARD_URL}" style="color:#0f2b5b;">${esc(BOARD_URL)}</a></div>
    </div>`;

  return {
    subject,
    text: withNoreplyText(textLines),
    html: htmlShell({
      title: subject,
      header: "1:1 문의 관리자 답변 안내",
      body,
      footer: "이 메일은 helplus.kr 1:1 문의 답변 안내로 자동 발송되었습니다. 문의: " + CONTACT_EMAIL,
    }),
  };
}

/* ---------- admin_reply : 모든 게시판 관리자 답변·댓글 ---------- */
function buildAdminReplyMail(p: MemberStatusParams): MailContent {
  const subject = "[KPSC] 작성하신 글에 관리자 답변이 등록되었습니다";
  const kind = boardKindLabel(p.table, p.boardLabel);
  const titleText = p.title || "(제목 없음)";
  const replyText = p.reply || "";
  const link = p.link || (p.table === "voc" ? VOC_URL : BOARD_URL);
  const linkLabel = link === VOC_URL ? "고객의 소리 바로가기" : (link === BOARD_URL ? "게시판 바로가기" : "바로가기");

  const textLines: string[] = [
    subject,
    "",
    `${p.name ? p.name + " 님, " : ""}작성하신 글에 관리자 답변이 등록되었습니다.`,
    "",
    `· 게시판: ${kind}`,
    `· 원글 제목: ${titleText}`,
    "",
    "[관리자 답변]",
    replyText,
    "",
    `${linkLabel}: ${link}`,
    "",
    "※ 이 메일은 helplus.kr 관리자 답변 안내로 자동 발송되었습니다.",
  ];

  const body = `
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">${esc(p.name ? p.name + " 님, " : "")}작성하신 글에 <strong>관리자 답변</strong>이 등록되었습니다.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;">
      <tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;border-bottom:1px solid #e5e7eb;">게시판</td><td style="padding:10px 14px;font-size:13px;font-weight:700;border-bottom:1px solid #e5e7eb;">${esc(kind)}</td></tr>
      <tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;">원글 제목</td><td style="padding:10px 14px;font-size:13px;font-weight:700;word-break:break-word;">${esc(titleText)}</td></tr>
    </table>
    <div style="padding:16px 18px;background:#f0fdfa;border:1px solid #99f6e4;border-left:4px solid #0e8a76;border-radius:10px;">
      <div style="font-size:13px;font-weight:700;color:#0a6b5c;margin-bottom:8px;">관리자 답변</div>
      <div style="font-size:14px;line-height:1.75;color:#123b34;white-space:pre-wrap;word-break:break-word;">${esc(replyText)}</div>
    </div>
    <div style="margin-top:22px;text-align:center;">
      <a href="${esc(link)}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">${esc(linkLabel)}</a>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${esc(link)}</div>
    </div>`;

  return {
    subject,
    text: withNoreplyText(textLines),
    html: htmlShell({
      title: subject,
      header: "관리자 답변 등록 안내",
      body,
      footer: "이 메일은 helplus.kr 관리자 답변 안내로 자동 발송되었습니다. 문의: " + CONTACT_EMAIL,
    }),
  };
}

function buildNoticeNewMail(p: MemberStatusParams): MailContent {
  const noticeTitle = p.title || "새 공지사항";
  const subject = `[KPSC] 새 공지: ${noticeTitle}`;
  const catText = p.cat || "공지";
  const dateText = p.noticeDate || "";
  const bodyText = p.noticeBody || "";
  const link = p.link || NOTICES_URL;

  const textLines: string[] = [
    subject,
    "",
    `${p.name ? p.name + " 님, " : ""}안녕하세요. KPSC 입니다.`,
    "새로운 공지사항이 등록되어 안내드립니다.",
    "",
    `· 구분: ${catText}`,
    `· 제목: ${noticeTitle}`,
    ...(dateText ? [`· 등록일: ${dateText}`] : []),
    "",
    "[공지 내용]",
    bodyText,
    "",
    `공지사항 확인하기: ${link}`,
    "",
    "※ 이 메일은 helplus.kr 새 공지 안내로 자동 발송되었습니다.",
  ];

  const body = `
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">${esc(p.name ? p.name + " 님, " : "")}안녕하세요. KPSC 입니다.<br>새로운 <strong>공지사항</strong>이 등록되어 안내드립니다.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;">
      <tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;border-bottom:1px solid #e5e7eb;">구분</td><td style="padding:10px 14px;font-size:13px;font-weight:700;border-bottom:1px solid #e5e7eb;">${esc(catText)}</td></tr>
      <tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;border-bottom:1px solid #e5e7eb;">제목</td><td style="padding:10px 14px;font-size:13px;font-weight:700;border-bottom:1px solid #e5e7eb;word-break:break-word;">${esc(noticeTitle)}</td></tr>
      ${dateText ? `<tr><td style="padding:10px 14px;font-size:13px;color:#6b7280;background:#f8fafc;width:110px;">등록일</td><td style="padding:10px 14px;font-size:13px;font-weight:700;">${esc(dateText)}</td></tr>` : ""}
    </table>
    <div style="padding:16px 18px;background:#f0fdfa;border:1px solid #99f6e4;border-left:4px solid #0e8a76;border-radius:10px;">
      <div style="font-size:13px;font-weight:700;color:#0a6b5c;margin-bottom:8px;">공지 내용</div>
      <div style="font-size:14px;line-height:1.75;color:#123b34;white-space:pre-wrap;word-break:break-word;">${esc(bodyText)}</div>
    </div>
    <div style="margin-top:22px;text-align:center;">
      <a href="${esc(link)}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">공지사항 확인하기</a>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${esc(link)}</div>
    </div>`;

  return {
    subject,
    text: withNoreplyText(textLines),
    html: htmlShell({
      title: subject,
      header: "새 공지 안내",
      body,
      footer: "이 메일은 helplus.kr 새 공지 안내로 자동 발송되었습니다. 문의: " + CONTACT_EMAIL,
    }),
  };
}

function buildMailContent(p: MemberStatusParams): MailContent {
  if (p.action === "approve") return buildApproveMail(p);
  if (p.action === "grade_up") return buildGradeUpMail(p);
  if (p.action === "grade_down") return buildGradeDownMail(p);
  if (p.action === "restore_hold") return buildRestoreHoldMail(p);
  if (p.action === "inquiry_hold") return buildInquiryHoldMail(p);
  if (p.action === "inquiry_reply") return buildInquiryReplyMail(p);
  if (p.action === "notice_new") return buildNoticeNewMail(p);
  return buildAdminReplyMail(p);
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
    "X-Mailer: KPSC helplus.kr notify-member-status",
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

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) {
    return json({ ok: false, error: "Server configuration missing" }, 500);
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return json({ ok: false, error: "Unauthorized" }, 401);
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // 1) 요청자 JWT 검증
  const { data: callerData, error: callerErr } = await admin.auth.getUser(token);
  const caller = callerData?.user ?? null;
  if (callerErr || !caller?.email) {
    return json({ ok: false, error: "Invalid session" }, 401);
  }
  const callerEmail = caller.email.trim().toLowerCase();

  // 2) 대표 관리자만 호출 허용
  if (!ADMIN_EMAILS.includes(callerEmail)) {
    return json({ ok: false, error: "Forbidden" }, 403);
  }

  // 3) 요청 본문 검증
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch (_) {
    return json({ ok: false, error: "Invalid JSON" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ ok: false, error: "Invalid JSON" }, 400);
  }

  const actionRaw = cleanText(body.action, 20);
  if (!VALID_ACTIONS.includes(actionRaw as Action)) {
    return json({ ok: false, error: "지원하지 않는 action 입니다. (approve | grade_up | grade_down)" }, 400);
  }
  const action = actionRaw as Action;

  const memberEmail = cleanText(body.email, MAX_EMAIL_LEN).toLowerCase();
  if (!memberEmail || !EMAIL_RE.test(memberEmail)) {
    return json({ ok: false, error: "수신 회원 이메일이 올바르지 않습니다." }, 400);
  }
  const memberName = cleanText(body.name, MAX_NAME_LEN);
  const oldGrade = cleanText(body.oldGrade, MAX_GRADE_LEN);
  const newGrade = cleanText(body.newGrade, MAX_GRADE_LEN);
  const note = cleanText(body.note, MAX_NOTE_LEN).replace(/\s*\n\s*/g, " ").slice(0, MAX_NOTE_LEN);

  if ((action === "grade_up" || action === "grade_down") && !newGrade) {
    return json({ ok: false, error: "새 등급(newGrade)이 필요합니다." }, 400);
  }

  /* 추가 action 입력값 */
  const msgMax = action === "admin_reply" ? MAX_REPLY_LEN : MAX_MESSAGE_LEN;
  const table = cleanText(body.table, 30);
  const title = cleanText(body.title, MAX_TITLE_LEN);
  const reasonRaw = cleanText(body.reason, 500);
  const inquiryType = cleanText(body.inquiryType, 60);
  const messageText = cleanMultiline(body.message, msgMax);
  const reply = cleanMultiline(body.reply, MAX_REPLY_LEN);
  const statusText = cleanText(body.status, MAX_STATUS_LEN);
  const boardLabel = cleanText(body.boardLabel, 40);
  let link = cleanText(body.link, 200);
  if (!/^https:\/\/helplus\.kr(\/|#|$)/.test(link)) link = "";
  const refundedRaw = Number(body.refundedPoints);
  const refundedPoints = isFinite(refundedRaw) && refundedRaw > 0 ? Math.floor(refundedRaw) : 0;
  const balRaw = Number(body.balanceAfter);
  const balanceAfter = body.balanceAfter !== null && body.balanceAfter !== undefined && body.balanceAfter !== "" && isFinite(balRaw) && balRaw >= 0
    ? Math.floor(balRaw)
    : null;
  const alreadyRefunded = body.alreadyRefunded === true;

  if ((action === "inquiry_reply" || action === "admin_reply") && !reply) {
    return json({ ok: false, error: "답변 내용(reply)이 필요합니다." }, 400);
  }

  const noticeCat = cleanText(body.cat, 30) || "공지";
  const noticeDate = cleanText(body.date, 20);
  const noticeBody = cleanMultiline(body.body, MAX_NOTICE_BODY_LEN);
  if (action === "notice_new" && !title) {
    return json({ ok: false, error: "공지 제목(title)이 필요합니다." }, 400);
  }
  if (action === "notice_new" && !noticeBody) {
    return json({ ok: false, error: "공지 내용(body)이 필요합니다." }, 400);
  }

  let points = DEFAULT_POINTS;
  if (body.points !== null && body.points !== undefined && body.points !== "") {
    const n = Number(body.points);
    if (isFinite(n) && n >= 0) points = Math.floor(n);
  }

  // 4) SMTP 설정 확인
  const smtpUser = (Deno.env.get("NAVER_SMTP_USER") ?? "").trim() || DEFAULT_SMTP_USER;
  const smtpPass = Deno.env.get("NAVER_SMTP_PASS") ?? "";
  if (!smtpPass) {
    return json({ ok: false, error: "SMTP secret not configured" }, 503);
  }

  // 5) 메일 작성·발송
  const now = new Date();
  const params: MemberStatusParams = {
    action,
    email: memberEmail,
    name: memberName,
    oldGrade,
    newGrade,
    points,
    note,
    at: now,
    table,
    title,
    reason: reasonRaw,
    refundedPoints,
    balanceAfter,
    alreadyRefunded,
    inquiryType,
    message: messageText,
    reply,
    status: statusText,
    link: action === "notice_new" ? (link || NOTICES_URL) : link,
    boardLabel,
    cat: noticeCat,
    noticeDate,
    noticeBody,
  };
  const content = buildMailContent(params);
  const message = buildMimeMessage({
    fromName: FROM_NAME,
    fromEmail: smtpUser,
    toEmail: memberEmail,
    subject: content.subject,
    text: content.text,
    html: content.html,
    date: now,
  });

  let client: SmtpClient | null = null;
  try {
    client = await SmtpClient.connect(SMTP_HOST, SMTP_PORT);
    await client.send({
      user: smtpUser,
      pass: smtpPass,
      envelopeFrom: smtpUser,
      envelopeTo: memberEmail,
      message,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error("[notify-member-status] SMTP 발송 실패:", detail);
    return json({ ok: false, error: "SMTP send failed", detail: detail.slice(0, 300) }, 502);
  } finally {
    client?.close();
  }

  return json({
    ok: true,
    sent: true,
    action,
    to: memberEmail,
    subject: content.subject,
    newGrade: action === "approve" ? (newGrade || "일반") : (newGrade || undefined),
  });
});
