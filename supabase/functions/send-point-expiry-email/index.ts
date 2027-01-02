import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

/*
 * send-point-expiry-email — 매월 28일 포인트 소멸 사전 안내 메일 (KPSC helplus.kr)
 * ------------------------------------------------------------------------------
 *   POST /functions/v1/send-point-expiry-email
 *   Authorization: Bearer <대표 관리자 access_token>   (또는 x-cron-secret 헤더)
 *   { dryRun?: boolean, targetEmail?: string }
 *
 * · 대표 관리자(helplus_kr@naver.com) JWT 로 호출하거나, Edge Function 시크릿
 *   CRON_SECRET 이 설정돼 있으면 `x-cron-secret: <값>` 헤더로 호출할 수 있습니다.
 *   (비밀번호·시크릿은 코드에 하드코딩하지 않습니다.)
 * · public.member_requests 에서 status='승인' · points>0 인 회원을 조회합니다.
 *   대표 관리자(helplus_kr@naver.com)는 발송 대상에서 제외합니다.
 * · dryRun:true → 실제 발송 없이 { ok:true, dryRun:true, count, totalPoints, recipients } 반환.
 * · dryRun:false → 회원별 개별(to 1명) 발송. 수신자 간 이메일 주소는 노출되지 않습니다.
 * · 순수 Deno TLS SMTP(smtp.naver.com:465, AUTH LOGIN), NAVER_SMTP_PASS 재사용.
 * · Verify JWT: ON (기본) — 관리자 JWT 검증은 함수 코드에서도 수행합니다.
 */

const ADMIN_EMAILS = ["helplus_kr@naver.com"];
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "https://helplus.kr",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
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
const MYPAGE_URL = "https://helplus.kr/mypage.html";
const DEFAULT_POINTS = 400000;
const EXPIRY_SUBJECT = "[KPSC 발신전용] 보유 중인 잔여 포인트가 이번 달 말일 자동 소멸됩니다";

const NOREPLY_MAIN = "※ 본 메일은 발신전용 메일입니다. 이 메일로 회신하셔도 답변되지 않습니다.";
const NOREPLY_LINES = [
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

function monthInfoKst(now: Date) {
  const p = kstParts(now);
  const year = Number(p.year);
  const month = Number(p.month);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const ny = month === 12 ? year + 1 : year;
  const nm = month === 12 ? 1 : month + 1;
  return {
    year,
    month,
    lastDay,
    lastDayIso: `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
    lastDayLabel: `${month}월 ${lastDay}일 (말일)`,
    nextRefillLabel: `${ny}년 ${nm}월 1일`,
  };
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

function buildExpiryContent(name: string, points: number, now: Date): MailContent {
  const mi = monthInfoKst(now);
  const pointsText = `${fmtNumber(points)} P`;
  const basePointsText = `${fmtNumber(DEFAULT_POINTS)} P`;
  const subject = EXPIRY_SUBJECT;

  const textLines: string[] = [
    subject,
    "",
    `${name ? name + " 님, " : ""}안녕하세요. KPSC 입니다.`,
    "보유 중인 잔여 포인트가 이번 달 말일 23:59에 이월 없이 자동 소멸됩니다.",
    "",
    `· 현재 잔여 포인트: ${pointsText}`,
    `· 소멸 일시: ${mi.lastDayIso} 23:59 (KST)`,
    "· 소멸 정책: 말일 23:59에 이월 없이 자동 소멸",
    `· 다음 달 기본 충전: ${mi.nextRefillLabel} 기본 ${basePointsText} 새로 충전`,
    "",
    "남은 포인트는 마이페이지에서 확인할 수 있습니다. 필요한 경우 말일 전에 사용해 주세요.",
    `마이페이지: ${MYPAGE_URL}`,
    "",
    "※ 이 메일은 helplus.kr 포인트 소멸 사전 안내로 자동 발송되었습니다.",
  ];

  const body = `
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">${esc(name ? name + " 님, " : "")}안녕하세요. <strong>KPSC</strong> 입니다.<br>보유 중인 잔여 포인트가 <strong>이번 달 말일 23:59</strong>에 이월 없이 자동 소멸됩니다.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#fff7ed;border:1px solid #fed7aa;border-radius:10px;margin-bottom:18px;">
      <tr><td style="padding:14px 16px;font-size:13px;color:#9a3412;">현재 잔여 포인트</td><td align="right" style="padding:14px 16px;font-size:20px;font-weight:800;color:#c2410c;">${esc(pointsText)}</td></tr>
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;">
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:140px;">소멸 일시</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(mi.lastDayIso)} 23:59 (KST) — ${esc(mi.lastDayLabel)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">소멸 정책</td><td style="padding:6px 0;font-size:13px;font-weight:700;">말일 23:59에 이월 없이 자동 소멸</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">다음 달 기본 충전</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(mi.nextRefillLabel)} 기본 ${esc(basePointsText)} 새로 충전</td></tr>
    </table>
    <div style="padding:12px 14px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;font-size:13px;color:#475569;line-height:1.6;">
      남은 포인트는 마이페이지에서 확인할 수 있습니다. 필요한 경우 말일 전에 사용해 주세요.
    </div>
    <div style="margin-top:22px;text-align:center;">
      <a href="${MYPAGE_URL}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">마이페이지에서 확인하기</a>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${esc(MYPAGE_URL)}</div>
    </div>`;

  return {
    subject,
    text: withNoreplyText(textLines),
    html: htmlShell({
      title: subject,
      header: "잔여 포인트 말일 소멸 사전 안내",
      body,
      footer: "이 메일은 helplus.kr 포인트 소멸 사전 안내로 자동 발송되었습니다.",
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
    "X-Mailer: KPSC helplus.kr send-point-expiry-email",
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
 * 인증 헬퍼
 * ========================================================================== */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function isCronAuthorized(req: Request): boolean {
  const expected = (Deno.env.get("CRON_SECRET") ?? "").trim();
  const provided = (req.headers.get("x-cron-secret") ?? "").trim();
  return expected.length > 0 && provided.length > 0 && safeEqual(expected, provided);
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

  // 1) 인증 — 대표 관리자 JWT 또는 x-cron-secret
  let callerLabel = "";
  if (isCronAuthorized(req)) {
    callerLabel = "cron";
  } else {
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
    callerLabel = callerEmail;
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

  let targetEmail = "";
  if (body.targetEmail !== undefined && body.targetEmail !== null && body.targetEmail !== "") {
    targetEmail = cleanText(body.targetEmail, 120).toLowerCase();
    if (!EMAIL_RE.test(targetEmail)) {
      return json({ ok: false, error: "targetEmail 형식이 올바르지 않습니다." }, 400);
    }
  }

  // 3) 발송 대상 조회 — 승인 회원 중 points > 0, 대표 관리자 제외
  const { data: rows, error: queryErr } = await admin
    .from("member_requests")
    .select("id, email, name, grade, points, status")
    .eq("status", "승인")
    .gt("points", 0)
    .order("id", { ascending: true });
  if (queryErr) {
    console.error("[send-point-expiry-email] member_requests 조회 실패:", queryErr.message);
    return json({ ok: false, error: "회원 조회에 실패했습니다." }, 500);
  }

  /* targetEmail 로 대표 관리자 본인 주소를 명시한 경우(테스트 발송)에는 그 1건만 예외 허용.
     targetEmail 이 없으면 자동 대상에서 대표 관리자(helplus_kr@naver.com)는 제외한다. */
  const allowAdminTarget = !!targetEmail && ADMIN_EMAILS.includes(targetEmail);
  const seen = new Set<string>();
  const recipients: Array<{ id: number; email: string; name: string; grade: string; points: number }> = [];
  for (const row of rows ?? []) {
    const email = String(row.email ?? "").trim().toLowerCase();
    if (!email || !EMAIL_RE.test(email)) continue;
    if (ADMIN_EMAILS.includes(email) && !allowAdminTarget) continue;
    if (String(row.status ?? "") !== "승인") continue;
    const pts = Number(row.points);
    if (!isFinite(pts) || Math.floor(pts) <= 0) continue;
    if (seen.has(email)) continue;
    seen.add(email);
    recipients.push({
      id: Number(row.id),
      email,
      name: cleanText(row.name, 80),
      grade: cleanText(row.grade, 30),
      points: Math.floor(pts),
    });
  }

  if (targetEmail) {
    for (let i = recipients.length - 1; i >= 0; i--) {
      if (recipients[i].email !== targetEmail) recipients.splice(i, 1);
    }
    if (recipients.length === 0) {
      return json({ ok: false, error: "발송 대상 회원을 찾을 수 없습니다. (승인·포인트 보유 회원만 대상, 대표 관리자 제외)" }, 404);
    }
  }

  const totalPoints = recipients.reduce((sum, r) => sum + r.points, 0);
  const now = new Date();

  // 4) dryRun — 실제 발송 없이 대상·미리보기 반환
  if (dryRun) {
    const previewTarget = recipients[0] ?? { name: "홍길동", email: "member@example.com", points: DEFAULT_POINTS };
    const previewContent = buildExpiryContent(previewTarget.name, previewTarget.points, now);
    return json({
      ok: true,
      dryRun: true,
      count: recipients.length,
      totalPoints,
      recipients: recipients.map((r) => ({
        id: r.id,
        email: r.email,
        name: r.name,
        grade: r.grade,
        points: r.points,
      })),
      subject: EXPIRY_SUBJECT,
      preview: {
        subject: previewContent.subject,
        text: previewContent.text,
        html: previewContent.html,
      },
      caller: callerLabel,
    });
  }

  if (recipients.length === 0) {
    return json({ ok: true, dryRun: false, count: 0, totalPoints: 0, sent: 0, failed: 0, results: [] });
  }

  // 5) SMTP 설정 확인
  const smtpUser = (Deno.env.get("NAVER_SMTP_USER") ?? "").trim() || DEFAULT_SMTP_USER;
  const smtpPass = Deno.env.get("NAVER_SMTP_PASS") ?? "";
  if (!smtpPass) {
    return json({ ok: false, error: "SMTP secret not configured" }, 503);
  }

  // 6) 회원별 개별 발송 (to 1명 — 수신자 간 주소 비노출)
  let sent = 0;
  let failed = 0;
  const results: Array<{ email: string; ok: boolean; messageId?: string; error?: string }> = [];
  for (const r of recipients) {
    const content = buildExpiryContent(r.name, r.points, now);
    const messageId = `<${crypto.randomUUID().replace(/-/g, "")}@helplus.kr>`;
    const messageText = buildMimeMessage({
      fromName: FROM_NAME,
      fromEmail: smtpUser,
      toEmail: r.email,
      subject: content.subject,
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
      console.error("[send-point-expiry-email] SMTP 발송 실패:", r.email, detail);
      results.push({ email: r.email, ok: false, error: detail.slice(0, 200) });
    } finally {
      client?.close();
    }
  }

  return json({
    ok: failed === 0,
    dryRun: false,
    count: recipients.length,
    totalPoints,
    sent,
    failed,
    results,
    caller: callerLabel,
  }, failed === 0 ? 200 : 502);
});
