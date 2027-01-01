import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const ADMIN_EMAILS = ["kpsclg01024067432@gmail.com"];
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "https://helplus.kr",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: CORS_HEADERS });
}

function isValidEmail(v: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();

  if (!supabaseUrl || !serviceKey) {
    return json({ error: "Server configuration missing" }, 500);
  }
  if (!token) {
    return json({ error: "Unauthorized" }, 401);
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // 1) Verify caller is the authorized admin
  const { data: callerData, error: callerErr } = await admin.auth.getUser(token);
  if (callerErr || !callerData?.user?.email) {
    return json({ error: "Invalid session" }, 401);
  }
  const callerEmail = callerData.user.email.trim().toLowerCase();
  if (!ADMIN_EMAILS.includes(callerEmail)) {
    return json({ error: "Forbidden: admin only" }, 403);
  }

  // 2) Validate input
  //    · { userId, newEmail }             → 마이페이지 '이메일(ID) 바로 변경'(대표 관리자 본인 계정)
  //    · { oldEmail, newEmail, inquiryId? } → 관리자 콘솔(회원 관리·1:1 문의)
  let body: { userId?: string; oldEmail?: string; newEmail?: string; inquiryId?: number | null };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const userId = String(body.userId ?? "").trim();
  const oldEmail = String(body.oldEmail ?? "").trim().toLowerCase();
  const newEmail = String(body.newEmail ?? "").trim().toLowerCase();
  if (!isValidEmail(newEmail)) {
    return json({ error: "새 이메일 형식을 확인해 주세요." }, 400);
  }
  if (!userId && !isValidEmail(oldEmail)) {
    return json({ error: "이메일 형식을 확인해 주세요." }, 400);
  }

  // 3) Find target user
  const callerId = callerData.user.id;
  let targetUser = null;
  if (userId) {
    if (userId === callerId) {
      // 대표 관리자 본인 계정 — 요청 없이 즉시·무제한 변경 허용
      targetUser = callerData.user;
    } else {
      const { data, error } = await admin.auth.admin.getUserById(userId);
      if (error || !data?.user) {
        return json({ error: "해당 회원을 찾을 수 없습니다." }, 404);
      }
      targetUser = data.user;
    }
  } else {
    let page = 1;
    while (page <= 20 && !targetUser) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 100 });
      if (error) return json({ error: error.message }, 500);
      const users = data?.users ?? [];
      targetUser = users.find((u) => (u.email ?? "").trim().toLowerCase() === oldEmail) ?? null;
      if (users.length < 100) break;
      page++;
    }
  }
  if (!targetUser) {
    return json({ error: "해당 이메일의 회원을 찾을 수 없습니다." }, 404);
  }

  const currentEmail = (targetUser.email ?? "").trim().toLowerCase();
  if (!currentEmail) {
    return json({ error: "현재 이메일을 확인할 수 없습니다." }, 400);
  }
  if (currentEmail === newEmail) {
    return json({ error: "현재 이메일과 새 이메일이 같습니다." }, 400);
  }

  // 4) Update Auth email immediately (email_confirm: true so user can log in right away)
  //    ※ 대표 관리자 본인 이메일 변경도 허용하되, 경고·확인은 마이페이지 화면에서 받습니다.
  const { error: updErr } = await admin.auth.admin.updateUserById(targetUser.id, {
    email: newEmail,
    email_confirm: true,
  });
  if (updErr) {
    return json({ error: updErr.message }, 400);
  }

  // 5) Sync member_requests email so approval check continues working seamlessly
  await admin
    .from("member_requests")
    .update({ email: newEmail })
    .ilike("email", currentEmail);

  // 6) Optionally mark linked inquiry resolved
  if (typeof body.inquiryId === "number" && body.inquiryId > 0) {
    await admin
      .from("inquiries")
      .update({ status: "처리완료" })
      .eq("id", body.inquiryId);
  }

  return json({ ok: true, oldEmail: currentEmail, newEmail, userId: targetUser.id, selfChange: targetUser.id === callerId });
});
