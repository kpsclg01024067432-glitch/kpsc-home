import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

/*
 * notify-profile-change — 회원 기본정보 변경 알림 메일 (KPSC helplus.kr)
 * ------------------------------------------------------------------------------
 * mypage.html 이 회원정보 저장(Auth PUT /auth/v1/user) 성공 후 비차단으로 호출합니다.
 *
 *   POST /functions/v1/notify-profile-change
 *   Authorization: Bearer <회원 access_token>
 *   { email, name, changes: [{ field, before, after }], deductedPoints, balanceAfter }
 *
 * · 요청자 JWT 를 Supabase Auth 로 검증하고, 대표 관리자 계정은 발송하지 않습니다.
 * · 변경 항목별 `변경 전 → 변경 후` 표와 차감 포인트(항목당 20P × 항목 수),
 *   변경 후 잔여 포인트, 관리자 페이지 링크를 네이버 SMTP(smtp.naver.com:465 TLS)로
 *   관리자에게 발송합니다.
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

const PROFILE_CHANGE_FEE = 20; // 항목당 차감 포인트
const MAX_CHANGES = 10;
const MAX_FIELD_LEN = 40;
const MAX_VALUE_LEN = 300;

const SMTP_HOST = "smtp.naver.com";
const SMTP_PORT = 465;
const SMTP_TIMEOUT_MS = 15000;
const DEFAULT_SMTP_USER = "helplus_kr@naver.com";
const DEFAULT_ADMIN_NOTIFY_EMAIL = "helplus_kr@naver.com";
const ADMIN_PAGE_URL = "https://helplus.kr/admin.html";

/* 발신전용 메일 표시 (2027-01-02) */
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

/* 변경 항목 이름 → Auth user_metadata 키 (서버가 아는 실제 변경 후 값으로 검증) */
const FIELD_META_KEYS: Record<string, string> = {
  "이름": "name",
  "연락처": "phone",
  "한 줄 소개": "bio",
};

type Change = { field: string; before: string; after: string };

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: CORS_HEADERS });
}

function cleanText(value: unknown, maxLen: number): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\r\n/g, "\n").trim().slice(0, maxLen);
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

function showValue(v: string): string {
  return v.trim() === "" ? "(없음)" : v;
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

function buildMailContent(params: {
  memberEmail: string;
  memberName: string;
  changes: Change[];
  deductedPoints: number;
  balanceAfter: number | null;
  changedAt: Date;
}): MailContent {
  const { memberEmail, memberName, changes, deductedPoints, balanceAfter, changedAt } = params;
  const when = kstDisplay(changedAt);
  const subject = `[KPSC] 회원 기본정보 변경 알림 — ${memberEmail}`;
  const count = changes.length;
  const feeLine = `-${fmtNumber(deductedPoints)}P (항목당 ${PROFILE_CHANGE_FEE}P × ${count}개 항목)`;
  const balanceLine = balanceAfter === null ? "확인할 수 없음" : `${fmtNumber(balanceAfter)} P`;

  /* ---------- 텍스트 본문 ---------- */
  const textLines: string[] = [
    "[KPSC] 회원 기본정보 변경 알림",
    "",
    "회원이 마이페이지에서 기본정보를 변경했습니다.",
    "변경 전 → 변경 후 내역은 아래와 같습니다.",
    "",
    `· 회원 이메일: ${memberEmail}`,
    `· 회원 이름: ${memberName || "(이름 없음)"}`,
    `· 변경 일시: ${when}`,
    "",
    `[변경 내역] (${count}개 항목)`,
  ];
  changes.forEach((c, i) => {
    textLines.push(`${i + 1}. ${c.field}`);
    textLines.push(`   변경 전: ${showValue(c.before)}`);
    textLines.push(`   변경 후: ${showValue(c.after)}`);
  });
  textLines.push("");
  textLines.push(`· 차감 포인트: ${feeLine}`);
  textLines.push(`· 변경 후 잔여 포인트: ${balanceLine}`);
  textLines.push("");
  textLines.push(`관리자 페이지에서 확인: ${ADMIN_PAGE_URL}`);
  textLines.push("");
  textLines.push("※ 이 메일은 helplus.kr 마이페이지의 기본정보 변경 알림으로 자동 발송되었습니다.");

  /* ---------- HTML 본문 ---------- */
  const esc = escapeHtml;
  const rowsHtml = changes.map((c) =>
    `<tr>` +
    `<td style="padding:10px 12px;border-top:1px solid #e5e7eb;font-size:13px;font-weight:700;color:#0f2b5b;white-space:nowrap;">${esc(c.field)}</td>` +
    `<td style="padding:10px 12px;border-top:1px solid #e5e7eb;font-size:13px;color:#6b7280;word-break:break-word;">${esc(showValue(c.before))}</td>` +
    `<td style="padding:10px 12px;border-top:1px solid #e5e7eb;font-size:13px;font-weight:700;color:#0f766e;word-break:break-word;">${esc(showValue(c.after))}</td>` +
    `</tr>`
  ).join("");

  const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:24px 12px;background:#f4f6fa;font-family:'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',Arial,sans-serif;color:#1f2937;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;">
  <tr><td style="padding:22px 26px;background:#0f2b5b;color:#ffffff;">
    <div style="font-size:12px;letter-spacing:1.6px;opacity:.85;">KPSC · helplus.kr</div>
    <div style="font-size:21px;font-weight:700;margin-top:6px;">회원 기본정보 변경 알림</div>
  </td></tr>
  <tr><td style="padding:22px 26px;">
    <p style="margin:0 0 16px;font-size:14px;line-height:1.65;">회원이 마이페이지에서 기본정보를 변경했습니다. <strong>변경 전 → 변경 후</strong> 내역을 알려드립니다.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:18px;">
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:110px;">회원 이메일</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(memberEmail)}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">회원 이름</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(memberName || "(이름 없음)")}</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#6b7280;">변경 일시</td><td style="padding:6px 0;font-size:13px;font-weight:700;">${esc(when)}</td></tr>
    </table>
    <h3 style="margin:0 0 8px;font-size:15px;color:#0f2b5b;">변경 내역 (${count}개 항목)</h3>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;">
      <tr style="background:#f1f5f9;">
        <th align="left" style="padding:10px 12px;font-size:12px;color:#475569;">항목</th>
        <th align="left" style="padding:10px 12px;font-size:12px;color:#475569;">변경 전</th>
        <th align="left" style="padding:10px 12px;font-size:12px;color:#475569;">변경 후</th>
      </tr>
      ${rowsHtml}
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:18px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;">
      <tr><td style="padding:12px 14px;font-size:13px;color:#475569;">차감 포인트</td><td align="right" style="padding:12px 14px;font-size:14px;font-weight:700;color:#b91c1c;">${esc(feeLine)}</td></tr>
      <tr><td style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;">변경 후 잔여 포인트</td><td align="right" style="padding:12px 14px;border-top:1px solid #e5e7eb;font-size:14px;font-weight:700;color:#0f2b5b;">${esc(balanceLine)}</td></tr>
    </table>
    <div style="margin-top:22px;text-align:center;">
      <a href="${ADMIN_PAGE_URL}" style="display:inline-block;padding:12px 22px;background:#0f2b5b;color:#ffffff;text-decoration:none;border-radius:10px;font-size:14px;font-weight:700;">관리자 페이지에서 확인하기</a>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${esc(ADMIN_PAGE_URL)}</div>
    </div>
  </td></tr>
  <tr><td style="padding:14px 26px;background:#f9fafb;font-size:12px;color:#6b7280;line-height:1.6;">이 메일은 helplus.kr 마이페이지의 기본정보 변경 알림으로 자동 발송되었습니다. 회신하지 않아도 됩니다.</td></tr>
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
    "X-Mailer: KPSC helplus.kr notify-profile-change",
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

  // 2) 대표 관리자 본인 수정은 알림 대상이 아님
  if (ADMIN_EMAILS.includes(callerEmail)) {
    return json({ ok: true, sent: false, skipped: true, reason: "admin_account" });
  }

  // 3) 요청 본문 검증
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch (_) {
    return json({ ok: false, error: "Invalid JSON" }, 400);
  }

  const meta = (caller.user_metadata ?? {}) as Record<string, unknown>;
  const rawChanges = Array.isArray(body.changes) ? body.changes : [];
  const changes: Change[] = [];
  for (const item of rawChanges.slice(0, MAX_CHANGES)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const field = cleanText(rec.field, MAX_FIELD_LEN);
    if (!field) continue;
    const before = cleanText(rec.before, MAX_VALUE_LEN);
    let after = cleanText(rec.after, MAX_VALUE_LEN);
    /* Auth user_metadata 에 실제 저장된 값이 있으면 그 값을 변경 후 값으로 우선 사용 */
    const metaKey = FIELD_META_KEYS[field];
    if (metaKey && typeof meta[metaKey] === "string") {
      after = cleanText(meta[metaKey], MAX_VALUE_LEN);
    }
    changes.push({ field, before, after });
  }
  if (!changes.length) {
    return json({ ok: false, error: "변경 내역이 없습니다." }, 400);
  }

  const memberName = (typeof meta.name === "string" ? cleanText(meta.name, 80) : "") || cleanText(body.name, 80);
  const deductedPoints = changes.length * PROFILE_CHANGE_FEE;
  const balanceRaw = Number(body.balanceAfter);
  const balanceAfter = body.balanceAfter !== null && body.balanceAfter !== undefined && isFinite(balanceRaw) && balanceRaw >= 0
    ? Math.floor(balanceRaw)
    : null;

  // 4) SMTP 설정 확인
  const smtpUser = (Deno.env.get("NAVER_SMTP_USER") ?? "").trim() || DEFAULT_SMTP_USER;
  const smtpPass = Deno.env.get("NAVER_SMTP_PASS") ?? "";
  if (!smtpPass) {
    return json({ ok: false, error: "SMTP secret not configured" }, 503);
  }
  const notifyTo = (Deno.env.get("ADMIN_NOTIFY_EMAIL") ?? "").trim() || DEFAULT_ADMIN_NOTIFY_EMAIL;

  // 5) 메일 작성·발송
  const now = new Date();
  const content = buildMailContent({
    memberEmail: callerEmail,
    memberName,
    changes,
    deductedPoints,
    balanceAfter,
    changedAt: now,
  });
  const message = buildMimeMessage({
    fromName: FROM_NAME,
    fromEmail: smtpUser,
    toEmail: notifyTo,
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
      envelopeTo: notifyTo,
      message,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error("[notify-profile-change] SMTP 발송 실패:", detail);
    return json({ ok: false, error: "SMTP send failed", detail: detail.slice(0, 300) }, 502);
  } finally {
    client?.close();
  }

  return json({
    ok: true,
    sent: true,
    to: notifyTo,
    subject: content.subject,
    changes: changes.length,
    deductedPoints,
    balanceAfter,
  });
});
