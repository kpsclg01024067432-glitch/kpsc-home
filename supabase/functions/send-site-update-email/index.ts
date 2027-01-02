import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

/*
 * send-site-update-email — 홈페이지 업데이트 공지 자동 메일 (KPSC helplus.kr)
 * ------------------------------------------------------------------------------
 *   POST /functions/v1/send-site-update-email
 *   Authorization: Bearer <대표 관리자 access_token>
 *   { title: string, summary: string, body?: string, sha?: string(업데이트 short sha·본문 문구에는 노출하지 않음),
 *     shortSha?: string(짧은 해시 직접 지정), suggestTitle?: string(개선 제안 링크에 넣을 제목·기본 title),
 *     dryRun?: boolean, testEmail?: string,
 *     noticeType?: 'update' | 'maintenance_start' | 'maintenance_end' | 'policy_change',
 *     window?: string, effectiveDate?: string }
 *
 * · 일반 회원이 바로 이해할 수 있는 쉬운 한국어 문구만 본문에 넣습니다.
 *   개발 용어(Edge Function·RPC·RLS·SQL·SHA·commit·sw.js·PWA·manifest·JSON 등)와
 *   커밋 해시는 메일 본문 문구에 넣지 않습니다.
 *   (단, 업데이트 공지 바로가기 링크 주소 ?post=update:{short_sha}#blogcafe 에는 짧은 해시가 들어갑니다.)
 * · noticeType 'update' 메일에는 업데이트 공지별 바로가기 링크를 자동으로 넣습니다.
 *     - 이 업데이트 공지 자세히 보기(댓글·답글): https://helplus.kr/?post=update:{short_sha}#blogcafe
 *     - 이 업데이트 개선 제안하기(제목 자동 입력): https://helplus.kr/?suggest={URL인코딩된 제목}#voc
 *     - 상황별 바로가기: https://helplus.kr/#blogcafe · https://helplus.kr/#contact · https://helplus.kr/board.html · https://helplus.kr/mypage.html
 *
 * · 대표 관리자(helplus_kr@naver.com) JWT 로만 호출할 수 있습니다. (그 외 401/403)
 * · public.member_requests 에서 status='승인'인 회원을 조회합니다.
 *   (대표 관리자 계정 helplus_kr@naver.com 은 발송 목록에서 제외)
 * · testEmail 지정 시 해당 주소 1건에만 테스트 발송합니다.
 * · dryRun:true → 대상자 수·제목·본문 미리보기만 반환하고 발송 0건.
 * · dryRun:false → 회원별 개별 발송.
 * · noticeType (기본 'update'):
 *     'update'            → [KPSC 발신전용] 홈페이지 업데이트 공지: {title} (https://helplus.kr/#blogcafe)
 *     'maintenance_start' → [KPSC 발신전용] 홈페이지 점검 안내: {title} (점검 일시 = window 또는 summary, 점검 중 이용 안내 = body)
 *     'maintenance_end'   → [KPSC 발신전용] 홈페이지 점검 완료 안내: {title} (정상 이용 가능 + 주요 변경 사항)
 *     'policy_change'     → [KPSC 발신전용] 약관·개인정보처리방침 개정 안내: {title}
 *                           (쉬운 한국어 변경 요약 + 시행일(effectiveDate 또는 window) + 이용약관·개인정보처리방침 원문 링크 + #voc 문의·개선 제안)
 * · 모든 본문에 발신전용 주황 강조 박스 + 4534q@kakao.com / skytravegroupoffice@naver.com / helplus_kr@naver.com 구분 안내를 포함합니다.
 * · 순수 Deno TLS SMTP(smtp.naver.com:465, AUTH LOGIN), NAVER_SMTP_PASS 재사용.
 * · Verify JWT: ON (기본) — 관리자 JWT 검증은 함수 코드에서도 수행합니다.
 */

const ADMIN_EMAILS = ["helplus_kr@naver.com"];
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "https://helplus.kr",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SMTP_HOST = "smtp.naver.com";
const SMTP_PORT = 465;
const SMTP_TIMEOUT_MS = 15000;
const DEFAULT_SMTP_USER = "helplus_kr@naver.com";
const REPLY_TO_EMAIL = "no-reply@helplus.kr";
const FROM_NAME = "KPSC 발신전용";
const UPDATE_URL = "https://helplus.kr/#blogcafe";
const CONTACT_URL = "https://helplus.kr/#contact";
const BOARD_URL = "https://helplus.kr/board.html";
const MYPAGE_URL = "https://helplus.kr/mypage.html";
const HOME_URL = "https://helplus.kr";
const TERMS_URL = "https://helplus.kr/terms.html";
const PRIVACY_URL = "https://helplus.kr/privacy.html";
const VOC_URL = "https://helplus.kr/#voc";

const NOREPLY_MAIN = "※ 본 메일은 발신전용 메일입니다. 이 메일로 회신하셔도 답변되지 않습니다.";
const NOREPLY_LINES = [
  "발신전용(회신 불가): helplus_kr@naver.com",
  "홈페이지·SNS 문의: 4534q@kakao.com",
  "일반 문의(회신·답장 가능): skytravegroupoffice@naver.com",
  "1:1 문의: https://helplus.kr · 카카오톡 채널: http://pf.kakao.com/_VqFIX",
];

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: CORS_HEADERS });
}

function cleanText(value: unknown, maxLen: number): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, maxLen);
}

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

function withNoreplyText(lines: string[]): string {
  return [
    "[발신전용] 이 메일은 발신전용 메일입니다. 이 메일로 회신하셔도 답변되지 않습니다.",
    "",
    ...lines,
    "",
    "------------------------------------------------------------",
    `[발신전용] ${NOREPLY_MAIN}`,
    ...NOREPLY_LINES,
  ].join("\r\n");
}

function htmlShell(opts: { title: string; header: string; body: string; footer: string }): string {
  const guideHtml = NOREPLY_LINES.map((line) => esc(line)).join("<br>");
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
    <div style="margin-top:4px;font-size:12px;color:#7c2d12;line-height:1.6;">${guideHtml}</div>
  </td></tr>
  <tr><td style="padding:22px 26px;">
${opts.body}
  </td></tr>
  <tr><td style="padding:12px 26px;background:#fff7ed;border-top:1px solid #fed7aa;border-bottom:1px solid #fed7aa;">
    <div style="font-size:13px;font-weight:800;color:#c2410c;line-height:1.55;">${esc(NOREPLY_MAIN)}</div>
    <div style="margin-top:4px;font-size:12px;color:#7c2d12;line-height:1.6;">${guideHtml}</div>
  </td></tr>
  <tr><td style="padding:14px 26px;background:#f9fafb;font-size:12px;color:#6b7280;line-height:1.6;">${esc(opts.footer)}</td></tr>
</table>
</body></html>`;
}

function esc(value: string): string {
  return escapeHtml(value);
}

type NoticeType = "update" | "maintenance_start" | "maintenance_end" | "policy_change";
const VALID_NOTICE_TYPES: NoticeType[] = ["update", "maintenance_start", "maintenance_end", "policy_change"];

type SiteUpdateParams = {
  name: string;
  title: string;
  summary: string;
  body: string;
  sha: string;
  shortSha: string;
  suggestTitle: string;
  window: string;
  effectiveDate: string;
  noticeType: NoticeType;
  now: Date;
};

function shortShaOf(value: string): string {
  const hex = String(value ?? "").toLowerCase().replace(/[^0-9a-f]/g, "");
  return hex.slice(0, 7);
}

/* 업데이트 공지별 딥링크 — 공지 상세 모달(?post=) + 개선 제안 제목 자동 입력(?suggest=) */
function updateDeepLinks(p: SiteUpdateParams): { postUrl: string; suggestUrl: string; suggestTitle: string } {
  const short = shortShaOf(p.shortSha || p.sha);
  const postUrl = short ? `${HOME_URL}/?post=update:${short}#blogcafe` : UPDATE_URL;
  const suggestTitle = cleanText(p.suggestTitle || p.title, 150) || p.title;
  const suggestUrl = `${HOME_URL}/?suggest=${encodeURIComponent(suggestTitle)}#voc`;
  return { postUrl, suggestUrl, suggestTitle };
}

function buildSiteUpdateContent(p: SiteUpdateParams): MailContent {
  if (p.noticeType === "maintenance_start") return buildMaintenanceStartContent(p);
  if (p.noticeType === "maintenance_end") return buildMaintenanceEndContent(p);
  if (p.noticeType === "policy_change") return buildPolicyChangeContent(p);
  return buildUpdateContent(p);
}

/* 약관·개인정보처리방침 개정 안내 — 쉬운 요약 + 시행일 + 원문 링크 + 문의·개선 제안 */
function buildPolicyChangeContent(p: SiteUpdateParams): MailContent {
  const subject = `[KPSC 발신전용] 약관·개인정보처리방침 개정 안내: ${p.title}`;
  const when = kstDisplay(p.now);
  const effectiveText = p.effectiveDate || p.window;

  const textLines: string[] = [
    subject,
    "",
    `${p.name ? p.name + " 님, " : ""}안녕하세요. KPSC 입니다.`,
    "KPSC공식통합홈페이지(helplus.kr)의 이용약관·개인정보처리방침 개정 내용을 안내드립니다.",
    "",
    `· 안내 제목: ${p.title}`,
    `· 변경 요약: ${p.summary}`,
  ];
  if (effectiveText) textLines.push(`· 시행일: ${effectiveText}`);
  if (p.body) textLines.push("", "[변경 내용]", p.body);
  textLines.push(
    "",
    "[원문 바로가기 · 문의·개선 제안]",
    `· 이용약관 원문: ${TERMS_URL}`,
    `· 개인정보처리방침 원문: ${PRIVACY_URL}`,
    `· 문의·개선 제안(고객의 소리): ${VOC_URL}`,
    "",
    `· 공지 일시: ${when}`,
    "",
    `홈페이지: ${HOME_URL}`,
    "",
    "※ 이 메일은 helplus.kr 약관·개인정보처리방침 개정 안내로 자동 발송되었습니다.",
  );

  const changeHtml = p.body
    ? `<div style="margin:0 0 18px;padding:14px 16px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;font-size:14px;line-height:1.75;color:#1f2937;white-space:pre-wrap;word-break:break-word;">${esc(p.body)}</div>`
    : "";

  const effectiveRow = effectiveText
    ? `<tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:120px;">시행일</td><td style="padding:6px 0;font-size:13px;font-weight:800;color:#c2410c;white-space:pre-wrap;">${esc(effectiveText)}</td></tr>`
    : "";

  const linksHtml = `
    <div style="margin:0 0 18px;padding:16px 18px;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;">
      <div style="font-size:14px;font-weight:800;color:#0f2b5b;margin-bottom:10px;">개정된 약관·개인정보처리방침 원문 보기</div>
      <div style="margin:0 0 8px;">
        <a href="${esc(TERMS_URL)}" style="display:block;box-sizing:border-box;padding:11px 14px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:9px;font-size:14px;font-weight:700;text-align:center;">📄 이용약관 원문 보기</a>
      </div>
      <div style="margin:0 0 12px;">
        <a href="${esc(PRIVACY_URL)}" style="display:block;box-sizing:border-box;padding:11px 14px;background:#0f766e;color:#ffffff;text-decoration:none;border-radius:9px;font-size:14px;font-weight:700;text-align:center;">🔒 개인정보처리방침 원문 보기</a>
      </div>
      <div style="font-size:12px;font-weight:800;color:#334155;margin:0 0 6px;">궁금한 점 · 바라는 점</div>
      <div style="font-size:13px;line-height:1.9;color:#1f2937;">
        <a href="${esc(VOC_URL)}" style="color:#0f2b5b;font-weight:700;text-decoration:underline;">고객의 소리로 문의·개선 제안하기</a><br>
        <span style="color:#6b7280;">${esc(TERMS_URL)}</span><br>
        <span style="color:#6b7280;">${esc(PRIVACY_URL)}</span>
      </div>
    </div>`;

  const body = `
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">${esc(p.name ? p.name + " 님, " : "")}안녕하세요. <strong>KPSC</strong> 입니다.<br>KPSC공식통합홈페이지(helplus.kr)의 <strong>이용약관·개인정보처리방침</strong> 개정 내용을 안내드립니다.</p>
    <div style="margin:0 0 18px;padding:16px 18px;background:#fff7ed;border:1px solid #fed7aa;border-left:4px solid #f97316;border-radius:10px;">
      <div style="font-size:12px;font-weight:700;color:#c2410c;letter-spacing:.5px;">약관·개인정보처리방침 개정 안내</div>
      <div style="margin-top:6px;font-size:18px;font-weight:800;color:#0f2b5b;line-height:1.45;word-break:break-word;">${esc(p.title)}</div>
      <div style="margin-top:8px;font-size:14px;color:#374151;line-height:1.65;white-space:pre-wrap;word-break:break-word;">${esc(p.summary)}</div>
    </div>
    ${changeHtml}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;">
      ${effectiveRow}
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:120px;">공지 일시</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(when)}</td></tr>
    </table>
    ${linksHtml}`;

  return {
    subject,
    text: withNoreplyText(textLines),
    html: htmlShell({
      title: subject,
      header: "약관·개인정보처리방침 개정 안내",
      body,
      footer: "이 메일은 helplus.kr 약관·개인정보처리방침 개정 안내로 자동 발송되었습니다.",
    }),
  };
}

function buildUpdateContent(p: SiteUpdateParams): MailContent {
  const subject = `[KPSC 발신전용] 홈페이지 업데이트 공지: ${p.title}`;
  const when = kstDisplay(p.now);
  const links = updateDeepLinks(p);

  const textLines: string[] = [
    subject,
    "",
    `${p.name ? p.name + " 님, " : ""}안녕하세요. KPSC 입니다.`,
    "KPSC공식통합홈페이지(helplus.kr)에 새로운 업데이트가 반영되었습니다.",
    "",
    `· 제목: ${p.title}`,
    `· 요약: ${p.summary}`,
  ];
  if (p.body) {
    textLines.push("", "[자세한 내용]", p.body);
  }
  textLines.push(
    "",
    "[이 업데이트 바로가기 · 개선 제안]",
    `· 이 업데이트 공지 자세히 보기(댓글·답글): ${links.postUrl}`,
    `· 이 업데이트 개선 제안하기(제목 자동 입력): ${links.suggestUrl}`,
    `· 전체 업데이트 소식 보기: ${UPDATE_URL}`,
    `· 불편·오류 1:1 문의: ${CONTACT_URL}`,
    `· 게시판에서 의견 나누기: ${BOARD_URL}`,
    `· 내 알림·포인트 확인: ${MYPAGE_URL}`,
    "",
    `· 공지 일시: ${when}`,
    "",
    `홈페이지: ${HOME_URL}`,
    "",
    "※ 이 메일은 helplus.kr 홈페이지 업데이트 공지로 자동 발송되었습니다.",
  );

  const bodyHtml = p.body
    ? `<div style="margin:0 0 18px;padding:14px 16px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;font-size:14px;line-height:1.75;color:#1f2937;white-space:pre-wrap;word-break:break-word;">${esc(p.body)}</div>`
    : "";

  const linksHtml = `
    <div style="margin:0 0 18px;padding:16px 18px;background:#f0fdfa;border:1px solid #99f6e4;border-radius:10px;">
      <div style="font-size:14px;font-weight:800;color:#0f2b5b;margin-bottom:10px;">이 업데이트, 더 자세히 보고 직접 의견 남기기</div>
      <div style="margin:0 0 8px;">
        <a href="${esc(links.postUrl)}" style="display:block;box-sizing:border-box;padding:11px 14px;background:#0f766e;color:#ffffff;text-decoration:none;border-radius:9px;font-size:14px;font-weight:700;text-align:center;">🔎 이 업데이트 공지 자세히 보기 · 댓글 남기기</a>
      </div>
      <div style="margin:0 0 12px;">
        <a href="${esc(links.suggestUrl)}" style="display:block;box-sizing:border-box;padding:11px 14px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:9px;font-size:14px;font-weight:700;text-align:center;">💡 이 업데이트 개선 제안하기 (제목 자동 입력)</a>
      </div>
      <div style="font-size:12px;font-weight:800;color:#334155;margin:0 0 6px;">상황별 바로가기</div>
      <div style="font-size:13px;line-height:1.9;color:#1f2937;">
        <a href="${esc(UPDATE_URL)}" style="color:#0f2b5b;font-weight:700;text-decoration:underline;">전체 업데이트 소식 보기</a><br>
        <a href="${esc(CONTACT_URL)}" style="color:#0f2b5b;font-weight:700;text-decoration:underline;">불편·오류 1:1 문의하기</a><br>
        <a href="${esc(BOARD_URL)}" style="color:#0f2b5b;font-weight:700;text-decoration:underline;">게시판에서 의견 나누기</a><br>
        <a href="${esc(MYPAGE_URL)}" style="color:#0f2b5b;font-weight:700;text-decoration:underline;">내 알림·포인트 확인하기</a>
      </div>
    </div>`;

  const body = `
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">${esc(p.name ? p.name + " 님, " : "")}안녕하세요. <strong>KPSC</strong> 입니다.<br>KPSC공식통합홈페이지(helplus.kr)에 새로운 업데이트가 반영되었습니다.</p>
    <div style="margin:0 0 18px;padding:16px 18px;background:#eff6ff;border:1px solid #bfdbfe;border-left:4px solid #1d4ed8;border-radius:10px;">
      <div style="font-size:12px;font-weight:700;color:#1d4ed8;letter-spacing:.5px;">홈페이지 업데이트 공지</div>
      <div style="margin-top:6px;font-size:18px;font-weight:800;color:#0f2b5b;line-height:1.45;word-break:break-word;">${esc(p.title)}</div>
      <div style="margin-top:8px;font-size:14px;color:#374151;line-height:1.65;white-space:pre-wrap;word-break:break-word;">${esc(p.summary)}</div>
    </div>
    ${bodyHtml}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;">
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:120px;">공지 일시</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(when)}</td></tr>
    </table>
    ${linksHtml}`;

  return {
    subject,
    text: withNoreplyText(textLines),
    html: htmlShell({
      title: subject,
      header: "홈페이지 업데이트 공지",
      body,
      footer: "이 메일은 helplus.kr 홈페이지 업데이트 공지로 자동 발송되었습니다.",
    }),
  };
}

function buildMaintenanceStartContent(p: SiteUpdateParams): MailContent {
  const subject = `[KPSC 발신전용] 홈페이지 점검 안내: ${p.title}`;
  const when = kstDisplay(p.now);
  const windowText = p.window || p.summary;
  const impactText = p.body || "점검 시간 동안 홈페이지 접속과 일부 기능 이용이 잠시 제한될 수 있습니다.";

  const textLines: string[] = [
    subject,
    "",
    `${p.name ? p.name + " 님, " : ""}안녕하세요. KPSC 입니다.`,
    "KPSC공식통합홈페이지(helplus.kr) 정기 점검을 아래와 같이 진행할 예정입니다.",
    "",
    `· 제목: ${p.title}`,
    `· 점검 일시: ${windowText}`,
    `· 점검 중 이용 안내: ${impactText}`,
    `· 공지 일시: ${when}`,
    "",
    "점검 시간 동안 홈페이지 접속 및 일부 기능 이용이 일시적으로 제한될 수 있습니다.",
    "점검 완료 후 홈페이지 및 이메일로 다시 안내드리겠습니다.",
    "",
    `홈페이지: ${HOME_URL}`,
    "",
    "※ 이 메일은 helplus.kr 홈페이지 점검 안내로 자동 발송되었습니다.",
  ];

  const body = `
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">${esc(p.name ? p.name + " 님, " : "")}안녕하세요. <strong>KPSC</strong> 입니다.<br>KPSC공식통합홈페이지(helplus.kr) 정기 점검을 아래와 같이 진행할 예정입니다.</p>
    <div style="margin:0 0 18px;padding:16px 18px;background:#fff7ed;border:1px solid #fed7aa;border-left:4px solid #f97316;border-radius:10px;">
      <div style="font-size:12px;font-weight:700;color:#c2410c;letter-spacing:.5px;">홈페이지 점검 안내</div>
      <div style="margin-top:6px;font-size:18px;font-weight:800;color:#0f2b5b;line-height:1.45;word-break:break-word;">${esc(p.title)}</div>
      <div style="margin-top:8px;font-size:14px;color:#374151;line-height:1.65;word-break:break-word;">점검 일시: <strong>${esc(windowText)}</strong></div>
    </div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;">
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:120px;">점검 일시</td><td style="padding:6px 0;font-size:13px;font-weight:700;white-space:pre-wrap;">${esc(windowText)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">점검 중 이용 안내</td><td style="padding:6px 0;font-size:13px;font-weight:700;white-space:pre-wrap;word-break:break-word;">${esc(impactText)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">공지 일시</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(when)}</td></tr>
    </table>
    <div style="margin:0 0 18px;padding:12px 14px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;font-size:13px;color:#475569;line-height:1.65;">
      점검 시간 동안 홈페이지 접속 및 일부 기능 이용이 일시적으로 제한될 수 있습니다.<br>
      <strong>점검 완료 후 홈페이지 및 이메일로 다시 안내드리겠습니다.</strong>
    </div>
    <div style="margin-top:22px;text-align:center;">
      <a href="${HOME_URL}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">홈페이지 바로가기</a>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${esc(HOME_URL)}</div>
    </div>`;

  return {
    subject,
    text: withNoreplyText(textLines),
    html: htmlShell({
      title: subject,
      header: "홈페이지 점검 안내",
      body,
      footer: "이 메일은 helplus.kr 홈페이지 점검 안내로 자동 발송되었습니다.",
    }),
  };
}

function buildMaintenanceEndContent(p: SiteUpdateParams): MailContent {
  const subject = `[KPSC 발신전용] 홈페이지 점검 완료 안내: ${p.title}`;
  const when = kstDisplay(p.now);
  const windowHtmlRow = p.window
    ? `<tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:120px;">점검 일시</td><td style="padding:6px 0;font-size:13px;font-weight:700;white-space:pre-wrap;">${esc(p.window)}</td></tr>`
    : "";

  const textLines: string[] = [
    subject,
    "",
    `${p.name ? p.name + " 님, " : ""}안녕하세요. KPSC 입니다.`,
    "KPSC공식통합홈페이지(helplus.kr) 점검이 완료되어 정상적으로 이용 가능합니다.",
    "",
    `· 제목: ${p.title}`,
    `· 요약: ${p.summary}`,
    `· 공지 일시: ${when}`,
  ];
  if (p.window) textLines.push(`· 점검 일시: ${p.window}`);
  if (p.body) textLines.push("", "[주요 변경 사항]", p.body);
  textLines.push(
    "",
    `홈페이지: ${HOME_URL}`,
    "",
    "※ 이 메일은 helplus.kr 홈페이지 점검 완료 안내로 자동 발송되었습니다.",
  );

  const changesHtml = p.body
    ? `<div style="margin:0 0 18px;padding:14px 16px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;">
      <div style="font-size:13px;font-weight:800;color:#166534;margin-bottom:8px;">주요 변경 사항</div>
      <div style="font-size:14px;line-height:1.75;color:#14532d;white-space:pre-wrap;word-break:break-word;">${esc(p.body)}</div>
    </div>`
    : "";

  const body = `
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">${esc(p.name ? p.name + " 님, " : "")}안녕하세요. <strong>KPSC</strong> 입니다.<br>KPSC공식통합홈페이지(helplus.kr) 점검이 완료되어 <strong>정상적으로 이용 가능</strong>합니다.</p>
    <div style="margin:0 0 18px;padding:16px 18px;background:#f0fdf4;border:1px solid #bbf7d0;border-left:4px solid #16a34a;border-radius:10px;">
      <div style="font-size:12px;font-weight:700;color:#166534;letter-spacing:.5px;">점검 완료 · 정상 이용 가능</div>
      <div style="margin-top:6px;font-size:18px;font-weight:800;color:#0f2b5b;line-height:1.45;word-break:break-word;">${esc(p.title)}</div>
      <div style="margin-top:8px;font-size:14px;color:#374151;line-height:1.65;white-space:pre-wrap;word-break:break-word;">${esc(p.summary)}</div>
    </div>
    ${changesHtml}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;">
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:120px;">공지 일시</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(when)}</td></tr>
      ${windowHtmlRow}
    </table>
    <div style="margin-top:22px;text-align:center;">
      <a href="${HOME_URL}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">홈페이지 바로가기</a>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${esc(HOME_URL)}</div>
    </div>`;

  return {
    subject,
    text: withNoreplyText(textLines),
    html: htmlShell({
      title: subject,
      header: "홈페이지 점검 완료 안내",
      body,
      footer: "이 메일은 helplus.kr 홈페이지 점검 완료 안내로 자동 발송되었습니다.",
    }),
  };
}

function buildMimeMessage(opts: {
  fromName: string;
  fromEmail: string;
  toEmail: string;
  subject: string;
  text: string;
  html: string;
  date: Date;
  messageId?: string;
}): string {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const boundary = `----=_KPSC_${nonce}`;
  const messageId = opts.messageId || `<${nonce}@helplus.kr>`;
  const headers = [
    `From: ${encodeHeaderWords(opts.fromName)} <${opts.fromEmail}>`,
    `Reply-To: ${REPLY_TO_EMAIL}`,
    `To: <${opts.toEmail}>`,
    `Subject: ${encodeHeaderWords(opts.subject)}`,
    `Date: ${rfc2822Kst(opts.date)}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "X-Mailer: KPSC helplus.kr send-site-update-email",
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

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // 1) 대표 관리자 JWT 인증
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return json({ ok: false, error: "Unauthorized" }, 401);
  }
  const { data: callerData, error: callerErr } = await admin.auth.getUser(token);
  const caller = callerData?.user ?? null;
  if (callerErr || !caller?.email) {
    return json({ ok: false, error: "Invalid session" }, 401);
  }
  const callerEmail = caller.email.trim().toLowerCase();
  if (!ADMIN_EMAILS.includes(callerEmail)) {
    return json({ ok: false, error: "Forbidden" }, 403);
  }

  // 2) 요청 본문 검증
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch (_) {
    return json({ ok: false, error: "Invalid JSON" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ ok: false, error: "Invalid JSON" }, 400);
  }
  if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") {
    return json({ ok: false, error: "dryRun 은 boolean 이어야 합니다." }, 400);
  }
  const dryRun = body.dryRun === true;

  const noticeTypeRaw = cleanText(body.noticeType, 30) || "update";
  if (!VALID_NOTICE_TYPES.includes(noticeTypeRaw as NoticeType)) {
    return json({ ok: false, error: "noticeType 은 update | maintenance_start | maintenance_end | policy_change 중 하나여야 합니다." }, 400);
  }
  const noticeType = noticeTypeRaw as NoticeType;
  const title = cleanText(body.title, 150);
  const summary = cleanMultiline(body.summary, 600);
  const updateBody = cleanMultiline(body.body, 4000);
  const sha = cleanText(body.sha, 64);
  const shortSha = shortShaOf(cleanText(body.shortSha, 40) || sha);
  const suggestTitle = cleanText(body.suggestTitle, 150) || title;
  const windowText = cleanText(body.window, 200);
  const effectiveDateText = cleanText(body.effectiveDate, 120);
  if (!title) return json({ ok: false, error: "제목(title)이 필요합니다." }, 400);
  if (!summary && !(noticeType === "maintenance_start" && windowText)) {
    return json({ ok: false, error: "요약(summary)가 필요합니다." }, 400);
  }

  let testEmail = "";
  if (body.testEmail !== undefined && body.testEmail !== null && body.testEmail !== "") {
    testEmail = cleanText(body.testEmail, 120).toLowerCase();
    if (!EMAIL_RE.test(testEmail)) {
      return json({ ok: false, error: "testEmail 형식이 올바르지 않습니다." }, 400);
    }
  }

  const now = new Date();

  // 3) 대상자 결정 — testEmail 이 있으면 그 주소 1건만
  type Recipient = { email: string; name: string };
  let recipients: Recipient[] = [];
  if (testEmail) {
    recipients = [{ email: testEmail, name: "테스트" }];
  } else {
    const { data: rows, error: queryErr } = await admin
      .from("member_requests")
      .select("id, email, name, status")
      .eq("status", "승인")
      .order("id", { ascending: true });
    if (queryErr) {
      console.error("[send-site-update-email] member_requests 조회 실패:", queryErr.message);
      return json({ ok: false, error: "회원 조회에 실패했습니다." }, 500);
    }
    const seen = new Set<string>();
    for (const row of rows ?? []) {
      const email = String(row.email ?? "").trim().toLowerCase();
      if (!email || !EMAIL_RE.test(email)) continue;
      if (ADMIN_EMAILS.includes(email)) continue;
      if (String(row.status ?? "") !== "승인") continue;
      if (seen.has(email)) continue;
      seen.add(email);
      recipients.push({ email, name: cleanText(row.name, 80) });
    }
  }

  // 4) dryRun — 발송 0건, 대상자 수·제목·본문 미리보기 반환
  if (dryRun) {
    const previewName = recipients[0]?.name ?? "홍길동";
    const preview = buildSiteUpdateContent({
      name: previewName,
      title,
      summary,
      body: updateBody,
      sha,
      shortSha,
      suggestTitle,
      window: windowText,
      effectiveDate: effectiveDateText,
      noticeType,
      now,
    });
    return json({
      ok: true,
      dryRun: true,
      count: recipients.length,
      noticeType,
      testEmail: testEmail || undefined,
      subject: preview.subject,
      preview: {
        subject: preview.subject,
        text: preview.text,
        html: preview.html,
      },
      caller: callerEmail,
    });
  }

  if (recipients.length === 0) {
    return json({ ok: true, dryRun: false, count: 0, sent: 0, failed: 0, results: [] });
  }

  // 5) SMTP 설정 확인
  const smtpUser = (Deno.env.get("NAVER_SMTP_USER") ?? "").trim() || DEFAULT_SMTP_USER;
  const smtpPass = Deno.env.get("NAVER_SMTP_PASS") ?? "";
  if (!smtpPass) {
    return json({ ok: false, error: "SMTP secret not configured" }, 503);
  }

  // 6) 개별 발송
  const subjectContent = buildSiteUpdateContent({
    name: "",
    title,
    summary,
    body: updateBody,
    sha,
    shortSha,
    suggestTitle,
    window: windowText,
    effectiveDate: effectiveDateText,
    noticeType,
    now,
  });
  const subject = subjectContent.subject;
  let sent = 0;
  let failed = 0;
  const results: Array<{ email: string; ok: boolean; messageId?: string; error?: string }> = [];
  for (const r of recipients) {
    const content = buildSiteUpdateContent({
      name: r.name,
      title,
      summary,
      body: updateBody,
      sha,
      shortSha,
      suggestTitle,
      window: windowText,
      effectiveDate: effectiveDateText,
      noticeType,
      now,
    });
    const messageId = `<${crypto.randomUUID().replace(/-/g, "")}@helplus.kr>`;
    const messageText = buildMimeMessage({
      fromName: FROM_NAME,
      fromEmail: smtpUser,
      toEmail: r.email,
      subject,
      text: content.text,
      html: content.html,
      date: now,
      messageId,
    });
    let client: SmtpClient | null = null;
    try {
      client = await SmtpClient.connect(SMTP_HOST, SMTP_PORT);
      await client.send({
        user: smtpUser,
        pass: smtpPass,
        envelopeFrom: smtpUser,
        envelopeTo: r.email,
        message: messageText,
      });
      sent++;
      results.push({ email: r.email, ok: true, messageId });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      failed++;
      console.error("[send-site-update-email] SMTP 발송 실패:", r.email, detail);
      results.push({ email: r.email, ok: false, error: detail.slice(0, 200) });
    } finally {
      client?.close();
    }
  }

  return json({
    ok: failed === 0,
    dryRun: false,
    count: recipients.length,
    testEmail: testEmail || undefined,
    sent,
    failed,
    results,
    caller: callerEmail,
  }, failed === 0 ? 200 : 502);
});
