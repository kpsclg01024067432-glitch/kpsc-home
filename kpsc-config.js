/* =====================================================================
   KPSC_BACKEND — 단일 설정 파일 (index.html · login.html · admin.html 공용)
   ---------------------------------------------------------------------
   helplus.kr 의 모든 페이지가 이 파일 하나만 바라봅니다.
   Phase 2에서 Supabase 프로젝트를 연결할 때 아래 4줄만 채우면 됩니다.

     1) https://supabase.com 에서 프로젝트 생성
     2) SQL Editor 에 supabase-schema.sql 전체 붙여넣고 실행
     3) Authentication → Users → Add user 에서 관리자 이메일·비밀번호 생성
        (일반 방문자 회원가입을 받으려면 Authentication → Sign In / Providers 에서
         Allow new users to sign up 을 켜고, 관리자 계정과 RLS 정책은 adminEmails 로 잠급니다)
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
    enabled: true,
    provider: "supabase",  // Phase 2: "supabase" (또는 "formspree")
    endpoint: null,        // Phase 2(Formspree 등): https://formspree.io/f/...
    supabaseUrl: "https://zsavohndazyovfzprwtr.supabase.co",
    supabaseAnonKey: "sb_publishable_SH3m1XETMaFY-5HfpmEwkw_vRFXSrmV",

    /* 관리자 이메일 목록 — 여기에 있는 이메일로 로그인했을 때만 admin.html 콘솔과
       "관리자" 링크가 열립니다. 일반 방문자는 회원가입·로그인 후 index.html 로 이동합니다.
       (DB 쪽에서도 supabase-schema.sql 의 *_admin_all RLS 정책이 같은 이메일만 허용합니다.) */
    adminEmails: ["helplus_kr@naver.com"],

    /* 패밀리 사이트 (index.html 푸터 "패밀리 사이트" 패널) — 새 블로그·SNS 링크는
       아래 배열에 한 줄만 추가하면 홈페이지에 바로 반영됩니다.
       icon: "kakao" | "blog" | "instagram" | "youtube" | "naver" | (기본값: 지구본) */
    familySites: [
      { name: "KPSC 인스타그램", desc: "@official.helplus.kr", url: "https://www.instagram.com/official.helplus.kr/", icon: "instagram" },
      { name: "KPSC TU BE", desc: "@since.1231 · 공식 유튜브 채널", url: "https://www.youtube.com/@since.1231", icon: "youtube" },
      { name: "KPSC브랜드톡 (카카오톡 채널)", desc: "실시간 1:1 상담 채널", url: "http://pf.kakao.com/_VqFIX", icon: "kakao" },
      { name: "용인에너지협동조합", desc: "KPSC 조합원 참여 · 2019년 3월 18일 설립 시민참여 에너지협동조합", url: "https://yonginenergy.mixon.io/", icon: "globe" },
      { name: "세이브더칠드런 골든타임 세이버·랜선 구호활동가", desc: "재난 골든타임 72시간 · 긴급구호 소식 전파 온라인 구호활동", url: "https://www.sc.or.kr/promotion/goldentime72.do", icon: "heart" }
    ]
  };
})();
