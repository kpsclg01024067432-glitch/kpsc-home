/* =====================================================================
   KPSC_BACKEND — 단일 설정 파일 (index.html · login.html · admin.html 공용)
   ---------------------------------------------------------------------
   helplus.kr 의 모든 페이지가 이 파일 하나만 바라봅니다.
   Phase 2에서 Supabase 프로젝트를 연결할 때 아래 4줄만 채우면 됩니다.

     1) https://supabase.com 에서 프로젝트 생성
     2) SQL Editor 에 supabase-schema.sql 전체 붙여넣고 실행
     3) Authentication → Users → Add user 에서 관리자 이메일·비밀번호 생성
        (Authentication → Sign In / Providers 에서 Email 가입(sign up)은 꺼 두세요)
     4) 아래 값을 채우고 enabled: true 로 변경 후 커밋

        window.KPSC_BACKEND = {
          enabled: true,
          provider: "supabase",
          endpoint: null,
          supabaseUrl: "https://<project-ref>.supabase.co",
          supabaseAnonKey: "<anon public key>"
        };

   · supabaseAnonKey 는 공개되어도 안전한 anon(public) 키입니다.
     (service_role 키는 절대 브라우저에 넣지 마세요 — RLS 로 보호됩니다.)
   · enabled: false 인 동안에는 어떤 가짜 로그인/우회도 동작하지 않으며,
     로그인 페이지는 정직한 "연결 전" 안내와 읽기 전용 미리보기만 제공합니다.
   ===================================================================== */
(function () {
  "use strict";

  window.KPSC_BACKEND = {
    enabled: false,
    provider: null,        // Phase 2: "supabase" (또는 "formspree")
    endpoint: null,        // Phase 2(Formspree 등): https://formspree.io/f/...
    supabaseUrl: null,     // Phase 2(Supabase): https://<project-ref>.supabase.co
    supabaseAnonKey: null  // Phase 2(Supabase): anon public key
  };
})();
