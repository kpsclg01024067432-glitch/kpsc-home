-- ============================================================================
-- KPSC (helplus.kr) — Supabase schema  ·  Phase 2 연결용
-- ============================================================================
-- 사용 순서 (약 1분):
--   1) https://supabase.com 에서 새 프로젝트를 만듭니다.
--   2) Supabase Dashboard → SQL Editor → New query 에 이 파일 전체를 붙여넣고 RUN.
--   3) Authentication → Sign In / Providers 에서 'Allow new users to sign up' 을 ON
--      (일반 방문자 회원가입을 받습니다. 관리자 기능은 아래 RLS 정책의 대표 이메일로 잠깁니다.)
--   4) Authentication → Users → Add user → Create new user 로 관리자 이메일·비밀번호 생성
--      (Auto Confirm User 체크).
--   5) Project Settings → API 에서 Project URL 과 anon(public) key 를 복사해
--      kpsc-config.js 의 supabaseUrl / supabaseAnonKey 를 채우고
--      enabled: true, provider: "supabase" 로 변경합니다.
--
--   · anon key 는 공개되어도 안전한 키입니다 (아래 RLS 정책으로 보호).
--   · service_role key 는 절대 브라우저(kpsc-config.js)에 넣지 마세요.
--   · 일반 회원(authenticated)은 공개 읽기·의견 작성만 가능하고, 관리자 테이블 조회·수정·삭제는
--     auth.jwt() 의 email 이 대표 관리자 이메일(helplus_kr@naver.com)과 같을 때만 허용됩니다.
--     같은 이메일은 kpsc-config.js 의 adminEmails 배열에도 들어 있습니다.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1) 공지사항 (notices)
-- ----------------------------------------------------------------------------
create table if not exists public.notices (
  id          bigint generated always as identity primary key,
  cat         text not null default '공지',
  title       text not null,
  date        date not null default current_date,
  body        text not null default '',
  published   boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint notices_cat_check check (cat in ('공지', '운영안내'))
);

create index if not exists notices_published_date_idx
  on public.notices (published, date desc);

-- updated_at 자동 갱신 트리거
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists notices_set_updated_at on public.notices;
create trigger notices_set_updated_at
  before update on public.notices
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2) 1:1 문의 (inquiries)
-- ----------------------------------------------------------------------------
create table if not exists public.inquiries (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  contact     text not null,
  type        text not null default '기타',
  message     text not null,
  source      text not null default 'helplus.kr',
  status      text not null default '신규',
  memo        text not null default '',
  author_email text not null default '',
  reply       text not null default '',
  replied_at  timestamptz,
  replied_by  text,
  attachments jsonb not null default '[]'::jsonb,
  created_at  timestamptz not null default now(),
  constraint inquiries_status_check check (status in ('신규', '확인중', '보류', '답변완료'))
);

-- 이미 만들어진 테이블에도 첨부 메타데이터 컬럼을 추가 (재실행 안전)
-- 형식: [{ "name": 원본파일명, "url": 공개URL, "path": 스토리지경로, "size": bytes, "type": mime }]
alter table public.inquiries add column if not exists attachments jsonb not null default '[]'::jsonb;

-- 1:1 문의 — 고객 공개 답변(관리자 → 고객 노출) 컬럼 (재실행 안전)
--   · author_email : 로그인한 회원이 문의를 접수할 때 세션 이메일을 자동 저장 (비로그인 접수는 '')
--                    → mypage.html '내 1:1 문의 내역'이 이 값으로 본인 문의를 조회합니다.
--   · reply        : 관리자가 admin.html 문의 상세에서 쓴 ‘고객에게 보이는 답변’ (빈 문자열이면 답변 없음)
--                    → mypage.html ‘관리자 답변’ 박스에 그대로 노출됩니다. (내부 메모 memo 와 분리 — memo 는 고객 비공개)
--   · replied_at   : 답변을 처음 저장하거나 내용을 바꿔 저장한 시각 (관리자 내부 메모만 고칠 때는 유지)
--   · replied_by   : 답변을 저장한 관리자 이메일
--   · 관리자가 reply 를 비우고 저장하면 고객 화면의 답변도 내려가고 replied_at·replied_by 는 null 이 됩니다.
--   · reply 가 비어 있는 문의는 고객 화면에 ‘답변 준비 중입니다.’로 안내됩니다.
alter table public.inquiries add column if not exists author_email text not null default '';
alter table public.inquiries add column if not exists reply text not null default '';
alter table public.inquiries add column if not exists replied_at timestamptz;
alter table public.inquiries add column if not exists replied_by text;

-- 1:1 문의 처리 상태에 '보류' 추가 (2027-01-01 — 재실행 안전)
--   · 기존 테이블(inquiries_status_check)에는 '보류'가 없어서 그대로 두면 PATCH inquiries { status: '보류' } 가
--     check 제약 위반(23514)으로 실패합니다. 아래 두 줄을 라이브 DB에 한 번 실행해야 저장됩니다.
alter table public.inquiries drop constraint if exists inquiries_status_check;
alter table public.inquiries add constraint inquiries_status_check check (status in ('신규', '확인중', '보류', '답변완료'));

create index if not exists inquiries_created_at_idx
  on public.inquiries (created_at desc);
create index if not exists inquiries_status_idx
  on public.inquiries (status);

-- ----------------------------------------------------------------------------
-- 3) Row Level Security (RLS)
-- ----------------------------------------------------------------------------
alter table public.notices   enable row level security;
alter table public.inquiries enable row level security;

-- 3-1) notices ---------------------------------------------------------------
-- 공개(anon 포함 누구나): published = true 인 공지만 SELECT
drop policy if exists "notices_public_read_published" on public.notices;
create policy "notices_public_read_published"
  on public.notices
  for select
  to anon, authenticated
  using (published = true);

-- 관리자(대표 이메일로 로그인한 authenticated): ALL (전체 SELECT · INSERT · UPDATE · DELETE)
--   일반 회원(auth.jwt()->>'email' 이 다른 이메일)은 이 정책에 걸리지 않습니다.
drop policy if exists "notices_admin_select_all" on public.notices;
drop policy if exists "notices_admin_insert" on public.notices;
drop policy if exists "notices_admin_update" on public.notices;
drop policy if exists "notices_admin_delete" on public.notices;
drop policy if exists "notices_admin_all" on public.notices;
create policy "notices_admin_all"
  on public.notices
  for all
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com');

-- 3-2) inquiries -------------------------------------------------------------
-- 공개(anon 포함): 문의 접수(INSERT)만 가능
drop policy if exists "inquiries_public_insert" on public.inquiries;
create policy "inquiries_public_insert"
  on public.inquiries
  for insert
  to anon, authenticated
  with check (true);

-- 관리자(대표 이메일로 로그인한 authenticated): ALL (SELECT · UPDATE · DELETE)
drop policy if exists "inquiries_admin_select" on public.inquiries;
drop policy if exists "inquiries_admin_update" on public.inquiries;
drop policy if exists "inquiries_admin_delete" on public.inquiries;
drop policy if exists "inquiries_admin_all" on public.inquiries;
create policy "inquiries_admin_all"
  on public.inquiries
  for all
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com');

-- 회원 본인 문의 읽기(SELECT): 로그인한 회원(authenticated)은 자신의 이메일이
--   author_email 또는 contact 와 (대소문자 구분 없이) 일치하는 행만 조회할 수 있습니다.
--   · mypage.html '내 1:1 문의 내역'이 이 정책으로 본인 문의·관리자 답변(reply)만 표시합니다.
--   · 다른 회원의 문의 행은 어떤 경우에도 보이지 않으며, 매칭 이메일이 비어 있으면 아무 행도 일치하지 않습니다.
--   · 공개(anon) SELECT 는 그대로 불가(아래 정책은 authenticated 전용) — 문의 INSERT 는 inquiries_public_insert 유지.
drop policy if exists "inquiries_own_read" on public.inquiries;
create policy "inquiries_own_read"
  on public.inquiries
  for select
  to authenticated
  using (
    lower(coalesce(auth.jwt() ->> 'email', '')) <> ''
    and (
      lower(coalesce(author_email, '')) = lower(auth.jwt() ->> 'email')
      or lower(coalesce(contact, '')) = lower(auth.jwt() ->> 'email')
    )
  );

-- ----------------------------------------------------------------------------
-- 4) 권한 (Supabase 기본 권한에 더해 명시적으로 보강)
-- ----------------------------------------------------------------------------
grant usage on schema public to anon, authenticated;

grant select on public.notices to anon, authenticated;
grant insert, update, delete on public.notices to authenticated;
grant usage, select on all sequences in schema public to authenticated;

grant insert on public.inquiries to anon, authenticated;
grant select, update, delete on public.inquiries to authenticated;

-- ----------------------------------------------------------------------------
-- 5) 초기 공지 시드 (테이블이 비어 있을 때만 1회 삽입)
--    index.html 에 내장된 5건과 동일한 내용입니다.
-- ----------------------------------------------------------------------------
insert into public.notices (cat, title, date, body, published)
select v.cat, v.title, v.date, v.body, v.published
from (values
  ('공지', 'KPSC 공식 홈페이지 리뉴얼 오픈 안내', date '2026-12-31',
   '종합서비스운영브랜드 KPSC의 공식 홈페이지를 새롭게 열었습니다.' || chr(10) || chr(10) ||
   '새 홈페이지에서는 브랜드 소개, 운영 서비스, KPSC여행사, 이용 절차 및 상담 안내, 공지사항, 1:1 문의를 한곳에서 확인하실 수 있습니다.' || chr(10) || chr(10) ||
   '앞으로도 대표가 직접 1:1로 상담하고 운영하며, 사전 안내 없는 추가 요금 없는 투명한 서비스로 보답하겠습니다.' || chr(10) || chr(10) ||
   '이용 문의: 4534q@kakao.com · KPSC브랜드톡(http://pf.kakao.com/_VqFIX)',
   true),
  ('운영안내', 'KPSC여행사 자체 여행 브랜드 운영 안내', date '2026-12-30',
   'KPSC여행사는 KPSC가 직접 운영하는 자체 여행 브랜드입니다.' || chr(10) || chr(10) ||
   '가족·소그룹·단체를 대상으로 국내·해외 맞춤형 여행 일정 기획, 숙소·이동 동선·일정표 통합 안내, 출발 전·현지·귀국 후 1:1 고객문의 및 사후 케어를 제공합니다.' || chr(10) || chr(10) ||
   '여행 상담은 KPSC브랜드톡(http://pf.kakao.com/_VqFIX) 또는 홈페이지 문의하기를 통해 접수하실 수 있습니다.',
   true),
  ('운영안내', '용인에너지협동조합 조합원 참여 안내', date '2026-12-24',
   'KPSC는 용인에너지협동조합 조합원으로 참여하고 있습니다.' || chr(10) || chr(10) ||
   '지역 주민과 함께 지속가능한 에너지 전환과 사회적경제 가치를 실천하는 활동에 동참하고 있습니다.' || chr(10) || chr(10) ||
   '협동조합에 대한 자세한 안내는 용인에너지협동조합 홈페이지(https://yonginenergy.mixon.io/)에서 확인하실 수 있습니다.',
   true),
  ('운영안내', '운영시간 및 1:1 상담 안내', date '2026-12-22',
   'KPSC의 운영 시간은 월 ~ 토 09:00–18:00이며, 금요일과 공휴일은 휴무입니다.' || chr(10) || chr(10) ||
   '모든 상담은 대표가 직접 1:1로 진행합니다. 운영 시간 외 접수된 문의는 다음 운영 시간에 순차적으로 안내드립니다.' || chr(10) || chr(10) ||
   '상담 채널: 카카오톡 채널 KPSC브랜드톡(http://pf.kakao.com/_VqFIX) · 이메일 4534q@kakao.com',
   true),
  ('공지', '상담 비용 및 사전 안내 원칙 안내', date '2026-12-19',
   'KPSC는 사전 안내 없는 추가 요금을 받지 않습니다.' || chr(10) || chr(10) ||
   '브랜드·이용 방법 문의는 무료로 안내드리며, 단체·기업 제휴 및 상품·서비스 맞춤 상담 등 별도 안내가 필요한 상담은 내용 확인 후 비용과 절차를 먼저 안내드리고, 동의하신 경우에만 유료로 진행합니다.' || chr(10) || chr(10) ||
   '진행 전 반드시 안내드린 기준 외의 추가 요금은 발생하지 않습니다.',
   true)
) as v(cat, title, date, body, published)
where not exists (select 1 from public.notices);

-- ----------------------------------------------------------------------------
-- 6) 고객의 소리 (voc) — 누구나 읽기·작성(로그인 없음), 관리자(authenticated)만 수정·삭제
-- ----------------------------------------------------------------------------
create table if not exists public.voc (
  id          bigint generated always as identity primary key,
  cat         text not null default '제안',
  title       text not null,
  author      text not null default '익명',
  body        text not null default '',
  status      text not null default '접수',
  reply       text not null default '',
  replied_at  timestamptz,
  published   boolean not null default true,
  attachments jsonb not null default '[]'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint voc_cat_check check (cat in ('칭찬', '제안', '불편', '기타')),
  constraint voc_status_check check (status in ('접수', '확인중', '답변완료'))
);

-- 이미 만들어진 테이블에도 첨부 메타데이터 컬럼을 추가 (재실행 안전)
alter table public.voc add column if not exists attachments jsonb not null default '[]'::jsonb;

create index if not exists voc_published_created_idx
  on public.voc (published, created_at desc);
create index if not exists voc_status_idx
  on public.voc (status);

drop trigger if exists voc_set_updated_at on public.voc;
create trigger voc_set_updated_at
  before update on public.voc
  for each row execute function public.set_updated_at();

alter table public.voc enable row level security;

-- 공개(anon 포함 누구나): published = true 인 의견만 SELECT
drop policy if exists "voc_public_read_published" on public.voc;
create policy "voc_public_read_published"
  on public.voc
  for select
  to anon, authenticated
  using (published = true);

-- 공개(anon 포함 누구나): 의견 접수(INSERT) — 로그인 불필요
drop policy if exists "voc_public_insert" on public.voc;
create policy "voc_public_insert"
  on public.voc
  for insert
  to anon, authenticated
  with check (true);

-- 관리자(대표 이메일로 로그인한 authenticated): ALL (숨김 의견 조회·답변·상태 변경·삭제)
drop policy if exists "voc_admin_all" on public.voc;
create policy "voc_admin_all"
  on public.voc
  for all
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com');

-- ----------------------------------------------------------------------------
-- 7) 고객의 소리 댓글 (voc_comments) — 누구나 로그인 없이 읽기·작성
-- ----------------------------------------------------------------------------
create table if not exists public.voc_comments (
  id          bigint generated always as identity primary key,
  voc_id      bigint not null references public.voc(id) on delete cascade,
  author      text not null default '익명',
  body        text not null,
  published   boolean not null default true,
  created_at  timestamptz not null default now()
);

create index if not exists voc_comments_voc_created_idx
  on public.voc_comments (voc_id, created_at asc);
create index if not exists voc_comments_published_idx
  on public.voc_comments (published);

alter table public.voc_comments enable row level security;

-- 공개(anon 포함 누구나): published = true 인 댓글만 SELECT
drop policy if exists "voc_comments_public_read_published" on public.voc_comments;
create policy "voc_comments_public_read_published"
  on public.voc_comments
  for select
  to anon, authenticated
  using (published = true);

-- 공개(anon 포함 누구나): 댓글 작성(INSERT) — 로그인 불필요
drop policy if exists "voc_comments_public_insert" on public.voc_comments;
create policy "voc_comments_public_insert"
  on public.voc_comments
  for insert
  to anon, authenticated
  with check (true);

-- 관리자(대표 이메일로 로그인한 authenticated): ALL (숨김 댓글 조회·숨김/공개·삭제)
drop policy if exists "voc_comments_admin_all" on public.voc_comments;
create policy "voc_comments_admin_all"
  on public.voc_comments
  for all
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com');

-- ----------------------------------------------------------------------------
-- 8) voc / voc_comments 권한 보강
-- ----------------------------------------------------------------------------
grant select, insert on public.voc to anon, authenticated;
grant insert, update, delete on public.voc to authenticated;
grant select, insert on public.voc_comments to anon, authenticated;
grant insert, update, delete on public.voc_comments to authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 9) 회원가입 신청 (member_requests) — 100% 관리자 승인제
--    · 가입 신청 시 anon 은 status='대기' 로만 INSERT 가능 (승인·거절 위조 불가)
--    · 로그인한 본인은 자기 이메일의 신청 상태만 SELECT 가능
--    · 대표 관리자 이메일만 전체 조회·수정·삭제 가능
-- ----------------------------------------------------------------------------
create table if not exists public.member_requests (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  email       text not null,
  name        text not null default '',
  memo        text not null default '',
  status      text not null default '대기',
  grade       text not null default '일반',
  reviewed_at timestamptz,
  updated_at  timestamptz not null default now()
);

-- 이미 만들어진 테이블에도 회원 등급 컬럼을 추가 (재실행 안전) · 기본값은 '일반'
alter table public.member_requests add column if not exists grade text not null default '일반';
alter table public.member_requests add column if not exists rejection_reason text not null default '';
alter table public.member_requests drop constraint if exists member_requests_grade_check;
alter table public.member_requests add constraint member_requests_grade_check
  check (grade in ('비회원', '일반', '우수', 'VIP', 'VVIP', 'VVVIP', '관리자'));

create index if not exists member_requests_email_idx
  on public.member_requests (lower(email));
create index if not exists member_requests_status_idx
  on public.member_requests (status);
create index if not exists member_requests_created_at_idx
  on public.member_requests (created_at desc);

drop trigger if exists member_requests_set_updated_at on public.member_requests;
create trigger member_requests_set_updated_at
  before update on public.member_requests
  for each row execute function public.set_updated_at();

alter table public.member_requests enable row level security;

-- 공개(anon 포함): 가입 신청 INSERT — status 는 '대기', grade 는 '일반' 만 허용 (가입 시 등급 자가 조작 차단)
drop policy if exists "member_requests_public_insert" on public.member_requests;
create policy "member_requests_public_insert"
  on public.member_requests
  for insert
  to public
  with check (status = '대기' and grade = '일반');

-- 본인 확인용: authenticated 는 자신의 이메일 신청 상태만 조회 가능 (타인 신청 목록 노출 차단)
--   일반 회원은 UPDATE 정책이 없어 등급을 스스로 바꿀 수 없습니다 (등급 변경은 아래 대표 관리자 전용).
drop policy if exists "member_requests_own_read" on public.member_requests;
create policy "member_requests_own_read"
  on public.member_requests
  for select
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = lower(email));

-- 관리자(대표 이메일로 로그인한 authenticated): ALL (조회·승인·거절·등급 변경·메모·삭제)
drop policy if exists "member_requests_admin_all" on public.member_requests;
create policy "member_requests_admin_all"
  on public.member_requests
  for all
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com');

grant select, insert on public.member_requests to anon, authenticated;
grant update, delete on public.member_requests to authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 9-1) 회원 등급 헬퍼 함수 + 등급별 게시판 (grade_boards)
--     · 적용 완료(2027-01-01) — 운영 DB와 동일한 정의를 재현용으로 기록합니다.
--     · 2027-01-01 비회원 등급 추가(운영 DB 반영 완료): '비회원' 은 rank 0(전체와 동치),
--       비로그인 방문자·비회원 등급 회원은 전체·비회원 게시판만 열람(글쓰기는 일반 이상).
--     · 2027-01-01 VVIP·VVVIP 등급 추가: 'VVIP' 는 rank 4, 'VVVIP' 는 rank 5,
--       '관리자' 는 rank 6 으로 상향(전체 0 · 비회원 0 · 일반 1 · 우수 2 · VIP 3 · VVIP 4 · VVVIP 5 · 관리자 6).
--     · 회원 등급은 대표 관리자(admin.html)만 바꿀 수 있고, 회원 화면(mypage·board)은
--       이 값을 읽어 배지로만 표시합니다.
-- ----------------------------------------------------------------------------
create or replace function public.grade_rank(g text)
returns int
language sql
immutable
as $$
  select case coalesce(g, '')
    when '전체'  then 0
    when '비회원' then 0
    when '일반'  then 1
    when '우수'  then 2
    when 'VIP'   then 3
    when 'VVIP'  then 4
    when 'VVVIP' then 5
    when '관리자' then 6
    else 99
  end;
$$;

-- 요청한 로그인 사용자의 등급: 대표 관리자 → '관리자', 승인된 회원 → member_requests.grade,
-- 그 외(비로그인·미승인) → '전체'
create or replace function public.current_member_grade()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com' then '관리자'
    else coalesce((
      select mr.grade
      from public.member_requests mr
      where lower(mr.email) = lower(auth.jwt() ->> 'email')
        and mr.status = '승인'
      order by mr.id desc
      limit 1
    ), '전체')
  end;
$$;

grant execute on function public.grade_rank(text) to anon, authenticated;
grant execute on function public.current_member_grade() to anon, authenticated;

create table if not exists public.grade_boards (
  id          bigint generated always as identity primary key,
  min_grade   text not null default '일반',
  category    text not null default '자유',
  title       text not null,
  body        text not null default '',
  author_name text not null default '회원',
  author_email text not null default '',
  author_grade text not null default '일반',
  attachments jsonb not null default '[]'::jsonb,
  published   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint grade_boards_min_grade_check check (min_grade in ('전체', '비회원', '일반', '우수', 'VIP', 'VVIP', 'VVVIP', '관리자'))
);

create index if not exists grade_boards_min_grade_created_idx
  on public.grade_boards (min_grade, published, created_at desc);

drop trigger if exists grade_boards_set_updated_at on public.grade_boards;
create trigger grade_boards_set_updated_at
  before update on public.grade_boards
  for each row execute function public.set_updated_at();

alter table public.grade_boards enable row level security;

-- 읽기: 공개 글 중 내 등급 이상 게시판만 (RLS 가 서버 측에서 상위 등급 글 노출을 차단)
drop policy if exists "grade_boards_read" on public.grade_boards;
create policy "grade_boards_read"
  on public.grade_boards
  for select
  to public
  using (published = true and public.grade_rank(min_grade) <= public.grade_rank(public.current_member_grade()));

-- 글쓰기: 승인된 회원(등급 rank ≥ 1) 이상, 내 등급 이하 게시판에 본인 이메일로만
drop policy if exists "grade_boards_insert" on public.grade_boards;
create policy "grade_boards_insert"
  on public.grade_boards
  for insert
  to authenticated
  with check (
    public.grade_rank(public.current_member_grade()) >= 1
    and public.grade_rank(min_grade) <= public.grade_rank(public.current_member_grade())
    and lower(author_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

-- 본인 글 수정만 (등급 상향 불가)
drop policy if exists "grade_boards_own_update" on public.grade_boards;
create policy "grade_boards_own_update"
  on public.grade_boards
  for update
  to authenticated
  using (lower(author_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
  with check (
    lower(author_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    and public.grade_rank(min_grade) <= public.grade_rank(public.current_member_grade())
  );

-- 본인 글 삭제만
drop policy if exists "grade_boards_own_delete" on public.grade_boards;
create policy "grade_boards_own_delete"
  on public.grade_boards
  for delete
  to authenticated
  using (lower(author_email) = lower(coalesce(auth.jwt() ->> 'email', '')));

-- 대표 관리자 전용 ALL
drop policy if exists "grade_boards_admin_all" on public.grade_boards;
create policy "grade_boards_admin_all"
  on public.grade_boards
  for all
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com');

grant select, insert, update, delete on public.grade_boards to authenticated;
grant select on public.grade_boards to anon;
grant usage, select on all sequences in schema public to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 10) 홈페이지 편집 값 (site_settings) — 관리자 페이지 “홈페이지 편집” 저장소
--     · key='home' 행 하나에 JSONB 로 홈페이지 문구를 저장합니다.
--     · 누구나 SELECT 가능, 수정·저장은 대표 관리자만 가능합니다.
-- ----------------------------------------------------------------------------
create table if not exists public.site_settings (
  key         text primary key,
  value       jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);

alter table public.site_settings enable row level security;

-- 공개(anon 포함 누구나): 편집된 홈페이지 문구 읽기
drop policy if exists "site_settings_public_read" on public.site_settings;
create policy "site_settings_public_read"
  on public.site_settings
  for select
  to public
  using (true);

-- 관리자(대표 이메일로 로그인한 authenticated): ALL (INSERT · UPDATE · DELETE)
drop policy if exists "site_settings_admin_all" on public.site_settings;
create policy "site_settings_admin_all"
  on public.site_settings
  for all
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com');

grant select on public.site_settings to anon, authenticated;
grant insert, update, delete on public.site_settings to authenticated;

-- 10-1) site_settings.value (key='home') JSONB 키 구성 — 컬럼 추가 없이 기존 행에 함께 저장
--   · 문구 14키: brandTagline · hero1Title · hero1Subtitle · hero2Title · hero2Subtitle ·
--     hero3Title · hero3Subtitle · hoursText · emailText · kakaoUrl · aboutTitle · aboutBody ·
--     footerNote · businessInfo
--   · banner      : { enabled, text, linkLabel, linkUrl, theme('navy'|'teal'|'amber') } — 상단 공지 띠
--   · topBanner   : { enabled, text, linkLabel, linkUrl, bgColor('#1d4ed8'|'#111827'|'#b45309'|'#047857'|'#7c3aed'), dismissible }
--                   — 홈페이지 최상단 배너 (닫기는 KST 날짜 기준 오늘 하루 숨김 · localStorage)
--   · popup       : { enabled, title, body, imageUrl, buttonLabel, buttonUrl, hideTodayEnabled }
--                   — 홈 첫 화면 팝업 모달 (‘오늘 하루 보지 않기’ → localStorage 에 KST YYYY-MM-DD 저장)
--   · sections    : { hero:{visible}, about:{visible}, services:{visible}, travel:{visible}, process:{visible}, faq:{visible}, notices:{visible}, voc:{visible}, contact:{visible} }
--   · sectionOrder: [섹션 id …] · customSections: [{ id, visible, eyebrow, title, body, ctaLabel, ctaUrl }] (최대 3)
--   · faqs        : [{ q, a }] (최대 50)
--   · linkUrl · buttonUrl 은 http:// · https:// · #앵커 · 상대경로만 허용(javascript: 등 차단), imageUrl 은 http(s) · 상대경로만 허용.

-- ----------------------------------------------------------------------------
-- 11) 사진·파일 첨부 저장소 (Supabase Storage) — 운영 DB에 이미 적용됨 (문서화용)
-- ----------------------------------------------------------------------------
--   · 공개 버킷 이름: uploads (Public ON, 파일 크기 제한 없음 — file_size_limit = NULL)
--     · 버킷 레벨 제한은 해제되어 있으나, Supabase 무료 플랜 자체의 서버 상한은 단일 파일 50MB 입니다.
--     · 홈페이지(anon)는 Storage REST 로 직접 업로드합니다.
--       폴더: inquiries · voc · board
--       POST {SUPABASE_URL}/storage/v1/object/uploads/{folder}/{timestamp}_{rand}_{safeName}
--       헤더: apikey · Authorization Bearer(anon public key) · Content-Type · x-upsert: false
--     성공하면 공개 URL 을 attachments[].url 에 저장합니다.
--       {SUPABASE_URL}/storage/v1/object/public/uploads/{path}
--   · attachments 원소 형식:
--       { "name": 원본파일명(UTF-8), "url": 공개URL, "path": 스토리지경로, "size": bytes, "type": mime }
--   · 아래 SQL 은 Supabase Dashboard 의 SQL Editor 에서 그대로 실행해 재현할 수 있습니다.
-- ----------------------------------------------------------------------------
-- insert into storage.buckets (id, name, public, file_size_limit)
-- values ('uploads', 'uploads', true, null)
-- on conflict (id) do update
--   set public = true, file_size_limit = null;   -- 버킷 제한 해제 (무료 플랜 서버 상한: 파일당 50MB)
--
-- -- 누구나 읽기 (공개 버킷)
-- drop policy if exists "uploads_public_read" on storage.objects;
-- create policy "uploads_public_read"
--   on storage.objects for select
--   to public
--   using (bucket_id = 'uploads');
--
-- -- 누구나 업로드 (anon 포함 · 1:1 문의 · 고객의 소리 첨부)
-- drop policy if exists "uploads_public_insert" on storage.objects;
-- create policy "uploads_public_insert"
--   on storage.objects for insert
--   to public
--   with check (bucket_id = 'uploads');
--
-- -- 삭제는 대표 관리자(대표 이메일로 로그인한 authenticated)만
-- drop policy if exists "uploads_admin_delete" on storage.objects;
-- create policy "uploads_admin_delete"
--   on storage.objects for delete
--   to authenticated
--   using (bucket_id = 'uploads' and lower(auth.jwt() ->> 'email') = 'helplus_kr@naver.com');

-- ----------------------------------------------------------------------------
-- 12) 이메일(ID) 변경 요청 월 5회 무료 + 초과 시 40,000P 자동 차감 (대표 관리자 무제한)
--     — 운영 DB에 이미 적용됨 (2027-01-01 포인트 연동 업그레이드 문서화용)
-- ----------------------------------------------------------------------------
--   · mypage.html 의 '이메일(ID) 변경 요청' 접수는 public.inquiries 에
--       type = '이메일(ID) 변경 요청', contact = 로그인 회원 이메일(lower) 로 INSERT 됩니다.
--   · 아래 RPC 는 로그인 사용자가 이번 달(KST) 접수한 '이메일(ID) 변경 요청' 건수를 반환합니다.
--     (mypage.html 이 POST /rest/v1/rpc/count_my_email_change_requests_this_month 로 호출)
--   · 아래 트리거는 먼저 refill_all_member_points_monthly() 를 호출해 매월 1일 충전을 보장하고,
--     대표 관리자(helplus_kr@naver.com)는 무제한·무료로 허용합니다.
--     그 외 회원은 이번 달(KST) 5회까지 무료이며, 6회째부터 1회당 40,000P 를 자동 차감합니다.
--     보유 포인트가 40,000P 미만이면 P0001 예외(한국어 안내)로 차단합니다.
--     무료 5회 초과 접수는 mypage.html 에서 먼저 '추가 변경 요청 (40,000P 차감)' 으로 안내합니다.
--   · 대표 관리자의 즉시 변경은 Edge Function admin-update-email 이 처리합니다.
-- ----------------------------------------------------------------------------
create or replace function public.count_my_email_change_requests_this_month()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select case
    when coalesce(auth.jwt() ->> 'email', '') = '' then 0
    else (
      select count(*)::integer
      from public.inquiries
      where type = '이메일(ID) 변경 요청'
        and lower(coalesce(contact, '')) = lower(auth.jwt() ->> 'email')
        and created_at >= (date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul')
    )
  end
$$;
grant execute on function public.count_my_email_change_requests_this_month() to authenticated;

create or replace function public.enforce_email_change_request_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
  v_cnt integer;
  v_points integer;
  v_new integer;
begin
  if new.type <> '이메일(ID) 변경 요청' then
    return new;
  end if;
  /* 매월 1일 충전을 먼저 보장 (이번 달 미충전 회원만 400,000P로 충전) */
  perform public.refill_all_member_points_monthly();
  if lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com' then
    return new;
  end if;
  v_email := lower(coalesce(nullif(new.contact, ''), auth.jwt() ->> 'email', ''));
  if v_email = '' then
    return new;
  end if;
  select count(*)::integer into v_cnt
  from public.inquiries
  where type = '이메일(ID) 변경 요청'
    and lower(coalesce(contact, '')) = v_email
    and created_at >= (date_trunc('month', now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul');
  if v_cnt < 5 then
    return new;
  end if;

  /* 6회째부터 1회당 40,000P 자동 차감 (음수 잔액 방지) */
  select mr.points into v_points
  from public.member_requests mr
  where lower(mr.email) = v_email
  order by mr.id desc
  limit 1
  for update;
  if v_points is null then
    raise exception '회원 포인트 정보를 찾을 수 없습니다. 관리자에게 문의해 주세요.'
      using errcode = 'P0001';
  end if;
  if v_points < 40000 then
    raise exception '보유 포인트가 부족하여 추가 이메일(ID) 변경 요청을 접수할 수 없습니다. (필요 40,000P · 보유 % P)', v_points
      using errcode = 'P0001';
  end if;
  v_new := v_points - 40000;
  update public.member_requests mr
     set points = v_new
   where lower(mr.email) = v_email;
  insert into public.member_points (member_email, delta, balance_after, reason, admin_email)
  values (v_email, -40000, v_new, '이메일(ID) 변경 요청 6회차부터 1회당 40,000P 자동 차감', 'system');
  return new;
end;
$$;

drop trigger if exists trg_enforce_email_change_request_limit on public.inquiries;
create trigger trg_enforce_email_change_request_limit
  before insert on public.inquiries
  for each row execute function public.enforce_email_change_request_limit();

-- ----------------------------------------------------------------------------
-- 13) 회원별 포인트 (기본 400,000P · 매월 1일 자동 충전 · 적립/차감 원장 · 기본정보 변경 차감)
--     — 운영 DB에 이미 적용됨 (2027-01-01 문서화용 · 기본정보 변경 20P/변경 전·후 내역 반영분은 재실행 필요)
-- ----------------------------------------------------------------------------
--   · 남은 포인트는 매월 말일 이월 없이 자동 소멸되며, 매월 1일 기본 400,000P가 새로 충전됩니다.
--   · 모든 회원에게 기본 400,000P 지급. member_requests.points 에 현재 잔액,
--     points_refill_month 에 마지막으로 충전한 달(YYYY-MM, KST)을 저장합니다.
--   · member_points 는 변동 원장(적립·차감·자동 차감)이며, 대표 관리자는 전체 조회·관리,
--     회원은 RLS 로 자신의 이메일 기록만 조회할 수 있습니다.
--   · admin_adjust_member_points(): 대표 관리자 전용 수동 적립(+)/차감(-) RPC. (4-인자 · jsonb 반환)
--     시그니처: (p_email text, p_delta integer, p_reason text default '', p_disciplinary_reason text default '')
--     admin.html '포인트 관리' 탭과 '회원 승인 관리' 행의 '포인트' 버튼이 호출합니다.
--     · p_delta < 0 (대표 관리자 수동 차감): member_points.reason 에 '[수동 차감] ' 접두어를 붙여 기록하고,
--       p_disciplinary_reason 이 비어있지 않으면 '수동 징계'로 징계위원회(disciplinary_cases)에 자동 등록합니다.
--       (source_table 'member_points', item_id = member_points.id, reason = p_disciplinary_reason,
--        flags = ['manual_point_deduction'], status '징계중', deducted_points = 3000)
--       · p_delta < 0 이고 p_disciplinary_reason 이 비어있지 않으면 금액을 강제로 -3,000 P 로 적용합니다.
--       · 등록 즉시 member_requests.suspended_until = now() + interval '14 days', suspension_reason = p_disciplinary_reason
--         (2주 계정·신규가입 정지), disciplinary_cases.suspended_until = now() + 14 days.
--       · 테스트 예외: p_disciplinary_reason 에 '테스트' 또는 'test'(대소문자 무관)가 포함되면
--         flags = ['manual_point_deduction', 'test_exempt'], 3,000 P 강제 차감 제외(입력 p_delta 금액 그대로),
--         suspended_until = null (2주 정지 미적용, member_requests 정지 건드리지 않음), deducted_points = abs(p_delta).
--     · p_delta > 0 (수동 적립): p_disciplinary_reason 은 무시하며 징계위원회에 등록하지 않습니다.
--       (admin.html 모달에서도 '징계위원회 등록 사유' 입력란은 '차감' 선택 시에만 보입니다.)
--     · 반환: { ok, email, balance_after, applied_delta, deducted_points, suspended_until,
--               disciplinary_case_id, disciplinary_created_at, is_test_exempt }
--     · 기존 3-인자 시그니처는 제거(drop)했고 authenticated 에만 grant 합니다 (대표 관리자 외 42501).
--   · refill_all_member_points_monthly(): 지난달까지 충전된 회원 중 이번 달(KST) 미충전 회원의
--     남은 포인트를 말일 이월 없이 자동 소멸(원장 -잔액 기록)한 뒤 400,000P 로 새로 충전(원장 +400,000 기록)합니다.
--     회원당 소멸·충전 2줄이 'system' 으로 기록되며 여러 번 호출해도 안전합니다.
--     admin.html 포인트 관리의 '새로고침' 버튼이 POST /rest/v1/rpc/refill_all_member_points_monthly 로 호출합니다.
--   · charge_profile_change_points(p_fields text[], p_changes jsonb default '[]'::jsonb):
--     mypage.html 기본정보(이름·연락처·한 줄 소개) 저장 시 Auth PUT 전에 호출됩니다.
--     실제로 바뀐 항목 수 × 20P 를 차감하고 원장과 관리자 알림(inquiries, type '기본정보 변경 알림')에
--     항목별 `변경 전 → 변경 후` 내역을 기록합니다.
--     · p_fields: 바뀐 항목 이름 배열 (예: {'이름','연락처'})
--     · p_changes: [{ "field": "이름", "before": "홍길동", "after": "홍길순" }, ...] — 원장 사유·알림 본문에 기록
--     대표 관리자는 무료(차감 없음). 잔액 부족 시 P0001 한국어 예외를 반환합니다.
--   · 저장 성공 후 mypage.html 이 Edge Function notify-profile-change 를 비차단으로 호출해
--     같은 변경 전 → 변경 후 내역을 관리자 메일(ADMIN_NOTIFY_EMAIL, 기본 helplus_kr@naver.com)로 발송합니다.
--     (소스: supabase/functions/notify-profile-change/index.ts · NAVER_SMTP_PASS 시크릿 필요)
-- ----------------------------------------------------------------------------
alter table public.member_requests add column if not exists points integer not null default 400000;
alter table public.member_requests add column if not exists points_refill_month text not null
  default to_char(now() at time zone 'Asia/Seoul', 'YYYY-MM');
update public.member_requests set points = 400000 where points is null;

create table if not exists public.member_points (
  id            bigint generated always as identity primary key,
  member_email  text not null,
  delta         integer not null,
  balance_after integer not null,
  reason        text not null default '',
  admin_email   text not null default 'system',
  actor_email   text not null default '',
  created_at    timestamptz not null default now()
);
-- 행위자 이메일 컬럼(수동 적립·차감/1:1 문의 수정 요청 등) — 기존 테이블에도 추가 (재실행 안전)
alter table public.member_points add column if not exists actor_email text not null default '';

create index if not exists member_points_member_created_idx
  on public.member_points (lower(member_email), created_at desc);
create index if not exists member_points_created_at_idx
  on public.member_points (created_at desc);

alter table public.member_points enable row level security;

drop policy if exists "member_points_admin_all" on public.member_points;
create policy "member_points_admin_all"
  on public.member_points
  for all
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com');

drop policy if exists "member_points_own_read" on public.member_points;
create policy "member_points_own_read"
  on public.member_points
  for select
  to authenticated
  using (lower(member_email) = lower(coalesce(auth.jwt() ->> 'email', '')));

grant select, insert on public.member_points to authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;

-- 매월 1일(KST) 기본 400,000P 자동 충전 — 이번 달 미충전 회원만 대상 (재실행 안전)
create or replace function public.refill_all_member_points_monthly()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_month text := to_char(now() at time zone 'Asia/Seoul', 'YYYY-MM');
  v_cnt integer := 0;
  r record;
begin
  for r in
    select mr.id, mr.email, mr.points
    from public.member_requests mr
    where mr.points_refill_month is distinct from v_month
    order by mr.id
    for update
  loop
    /* 말일 자동 소멸 (이월 없음) — 남은 포인트가 있으면 소멸 기록 */
    if coalesce(r.points, 0) > 0 then
      insert into public.member_points (member_email, delta, balance_after, reason, admin_email)
      values (lower(r.email), -r.points, 0, '매월 말일 포인트 자동 소멸 (이월 없음)', 'system');
    end if;
    /* 매월 1일 기본 400,000P 새로 충전 */
    update public.member_requests mr
       set points = 400000,
           points_refill_month = v_month
     where mr.id = r.id;
    insert into public.member_points (member_email, delta, balance_after, reason, admin_email)
    values (lower(r.email), 400000, 400000, '매월 1일 기본 포인트 400,000P 자동 충전', 'system');
    v_cnt := v_cnt + 1;
  end loop;
  return v_cnt;
end;
$$;
grant execute on function public.refill_all_member_points_monthly() to authenticated;

-- 대표 관리자 전용 수동 적립·차감 RPC — 음수 잔액 방지 · 원장 자동 기록 · [수동 차감] 접두어 · 징계위원회 자동 등록 · jsonb 반환
--   · 2027-01-01 갱신: 3-인자 시그니처를 drop 하고 4-인자(p_disciplinary_reason 추가)로 교체.
--   · p_delta < 0 이면 member_points.reason 에 '[수동 차감] ' 접두어를 붙이고,
--     p_disciplinary_reason 이 있으면 disciplinary_cases(source_table 'member_points', flags ['manual_point_deduction'])에 자동 등록.
--   · p_delta > 0 이면 p_disciplinary_reason 은 무시.
-- 대표 관리자 전용 수동 적립·차감 RPC — 음수 잔액 방지 · 원장 자동 기록 · [수동 차감] 접두어
--   · 2027-01-02 갱신: 수동 징계 = 강제 3,000 P 차감 + 2주 정지 + 징계위원회 등록 + 해제 시 자동 복구.
--   · 테스트 예외: 징계위원회 등록 사유에 '테스트'|'test' 가 있으면 3,000 P 강제 차감·2주 정지 제외
--     (flags ['manual_point_deduction','test_exempt'], deducted_points = abs(p_delta), suspended_until null).
--   · p_delta > 0 이면 p_disciplinary_reason 은 무시.
drop function if exists public.admin_adjust_member_points(text, integer, text);
create or replace function public.admin_adjust_member_points(
  p_email text,
  p_delta integer,
  p_reason text default '',
  p_disciplinary_reason text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_em text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_target text := lower(btrim(coalesce(p_email, '')));
  v_name text := '';
  v_cur integer;
  v_next integer;
  v_amt integer := abs(coalesce(p_delta, 0));
  v_deduct integer := 0;
  v_log_reason text;
  v_disc_reason text := btrim(coalesce(p_disciplinary_reason, ''));
  v_is_test boolean := false;
  v_until timestamptz := null;
  v_case_id bigint := null;
  v_case_at timestamptz := null;
  v_pt_id bigint;
begin
  if v_em <> 'helplus_kr@naver.com' then
    raise exception '대표 관리자만 포인트를 적립/차감할 수 있습니다.'
      using errcode = '42501';
  end if;
  if v_target = '' or p_delta = 0 then
    raise exception '대상 이메일과 0이 아닌 포인트를 입력해 주세요.';
  end if;
  select coalesce(name, ''), coalesce(points, 0)
    into v_name, v_cur
    from public.member_requests
   where lower(email) = v_target
   for update;
  if not found then
    raise exception '회원을 찾을 수 없습니다.';
  end if;
  /* 테스트 예외 — 관리자 수동 차감에서만 적용 (자동 징계 record_flagged_content 는 예외 없음) */
  v_is_test := (p_delta < 0 and v_disc_reason <> '' and v_disc_reason ~* '(테스트|test)');
  /* 수동 징계(등록 사유 입력)는 강제 -3,000 P. 테스트 예외면 입력 금액 그대로. */
  if p_delta < 0 and v_disc_reason <> '' and not v_is_test then
    v_amt := 3000;
    p_delta := -3000;
  end if;
  v_next := v_cur + p_delta;
  if v_next < 0 then
    raise exception '잔액이 부족합니다. (현재: %P)', v_cur
      using errcode = 'P0001';
  end if;
  if p_delta < 0 and v_disc_reason <> '' then
    v_deduct := abs(p_delta);
  end if;
  v_log_reason := case when p_delta < 0
    then '[수동 차감] ' || coalesce(nullif(btrim(p_reason), ''), nullif(v_disc_reason, ''), '관리자 수동 차감')
    else coalesce(nullif(btrim(p_reason), ''), '관리자 수동 적립')
  end;
  update public.member_requests set points = v_next where lower(email) = v_target;
  insert into public.member_points (member_email, delta, balance_after, reason, actor_email)
  values (v_target, p_delta, v_next, v_log_reason, v_em)
  returning id into v_pt_id;
  if p_delta < 0 and v_disc_reason <> '' then
    if not v_is_test then
      v_until := now() + interval '14 days';
    end if;
    insert into public.disciplinary_cases
      (member_email, member_name, source_table, item_id, reason, flags, status, suspended_until, deducted_points)
    values (
      v_target, v_name, 'member_points', v_pt_id, v_disc_reason,
      case when v_is_test
        then jsonb_build_array('manual_point_deduction', 'test_exempt')
        else jsonb_build_array('manual_point_deduction') end,
      '징계중', v_until, v_deduct
    )
    returning id, created_at into v_case_id, v_case_at;
    if v_until is not null then
      update public.member_requests
         set suspended_until = v_until, suspension_reason = v_disc_reason
       where lower(email) = v_target;
    end if;
  end if;
  return jsonb_build_object(
    'ok', true,
    'email', v_target,
    'balance_after', v_next,
    'applied_delta', p_delta,
    'deducted_points', v_deduct,
    'suspended_until', v_until,
    'disciplinary_case_id', v_case_id,
    'disciplinary_created_at', v_case_at,
    'is_test_exempt', v_is_test
  );
end;
$$;
grant execute on function public.admin_adjust_member_points(text, integer, text, text) to authenticated;

-- 기본정보 변경 차감 RPC — 실제로 바뀐 항목 수 × 20P · 원장 + 관리자 알림(변경 전 → 변경 후) 기록 · 새 잔액 반환
--   · mypage.html 이 Auth PUT /auth/v1/user 전에 { p_fields, p_changes } 로 호출합니다.
--   · p_changes = [{ "field": "이름", "before": "홍길동", "after": "홍길순" }, ...]
--   · 저장 성공 후 mypage.html 이 Edge Function notify-profile-change 를 호출해 같은 내역을 관리자 메일로 보냅니다.
drop function if exists public.charge_profile_change_points(text[]);

create or replace function public.charge_profile_change_points(
  p_fields text[],
  p_changes jsonb default '[]'::jsonb
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_changes jsonb := case when jsonb_typeof(coalesce(p_changes, '[]'::jsonb)) = 'array' then coalesce(p_changes, '[]'::jsonb) else '[]'::jsonb end;
  v_fields text[];
  v_count integer;
  v_fee integer;
  v_id bigint;
  v_name text;
  v_points integer;
  v_new integer;
  v_detail text;
  v_summary text;
  v_at text := to_char(now() at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI:SS');
begin
  if v_email = '' then
    raise exception '로그인이 필요합니다.'
      using errcode = '42501';
  end if;

  select coalesce(array_agg(f), '{}'::text[]) into v_fields
  from (select btrim(unnest(coalesce(p_fields, '{}'::text[]))) as f) s
  where coalesce(f, '') <> '';

  /* p_fields 가 비었으면 p_changes 의 field 이름으로 대체 */
  if coalesce(array_length(v_fields, 1), 0) = 0 then
    select coalesce(array_agg(btrim(c ->> 'field')), '{}'::text[]) into v_fields
    from jsonb_array_elements(v_changes) c
    where coalesce(btrim(c ->> 'field'), '') <> '';
  end if;
  v_count := coalesce(array_length(v_fields, 1), 0);

  /* 변경 항목별 '변경 전 → 변경 후' 줄 (관리자 알림 본문) */
  select string_agg(
           '• ' || coalesce(nullif(btrim(c ->> 'field'), ''), '항목') || ': ' ||
           coalesce(nullif(btrim(c ->> 'before'), ''), '(없음)') || ' → ' ||
           coalesce(nullif(btrim(c ->> 'after'), ''), '(없음)'),
           E'\n' order by ord)
    into v_detail
  from jsonb_array_elements(v_changes) with ordinality as t(c, ord)
  where coalesce(btrim(c ->> 'field'), '') <> '';

  /* 원장 사유용 한 줄 요약 — 이름: 홍길동 → 홍길순 / 연락처: 010-1111-2222 → 010-3333-4444 */
  select string_agg(
           coalesce(nullif(btrim(c ->> 'field'), ''), '항목') || ': ' ||
           coalesce(nullif(btrim(c ->> 'before'), ''), '(없음)') || ' → ' ||
           coalesce(nullif(btrim(c ->> 'after'), ''), '(없음)'),
           ' / ' order by ord)
    into v_summary
  from jsonb_array_elements(v_changes) with ordinality as t(c, ord)
  where coalesce(btrim(c ->> 'field'), '') <> '';
  if coalesce(v_summary, '') = '' then
    v_summary := array_to_string(v_fields, ', ');
  end if;
  if coalesce(v_detail, '') = '' then
    v_detail := '• 변경 항목: ' || array_to_string(v_fields, ', ');
  end if;

  perform public.refill_all_member_points_monthly();

  select mr.id, mr.name, mr.points into v_id, v_name, v_points
  from public.member_requests mr
  where lower(mr.email) = v_email
  order by mr.id desc
  limit 1
  for update;
  if v_id is null then
    raise exception '회원 포인트 정보를 찾을 수 없습니다. 관리자에게 문의해 주세요.'
      using errcode = 'P0001';
  end if;

  /* 대표 관리자는 무료(0 P) · 무제한 — 차감하지 않고 현재 잔액을 그대로 반환 (원장 기록 없음) */
  if v_email = 'helplus_kr@naver.com' or v_count = 0 then
    return v_points;
  end if;

  v_fee := v_count * 20;
  if v_points < v_fee then
    raise exception '보유 포인트가 부족하여 기본정보를 변경할 수 없습니다. (필요 % P · 보유 % P)', v_fee, v_points
      using errcode = 'P0001';
  end if;
  v_new := v_points - v_fee;
  update public.member_requests mr set points = v_new where mr.id = v_id;
  insert into public.member_points (member_email, delta, balance_after, reason, admin_email)
  values (v_email, -v_fee, v_new, '기본정보 변경(' || v_summary || ') — 항목당 20P 차감', 'system');
  insert into public.inquiries (name, contact, type, message, source)
  values (
    coalesce(nullif(btrim(v_name), ''), v_email),
    v_email,
    '기본정보 변경 알림',
    '회원이 기본정보를 변경했습니다.' || E'\n' ||
    '변경 일시: ' || v_at || ' (KST)' || E'\n' ||
    '변경 항목 (' || v_count || '개 · ' || v_fee || 'P 차감 · 차감 후 잔액 ' || v_new || ' P):' || E'\n' ||
    v_detail,
    'helplus.kr/mypage'
  );
  return v_new;
end;
$$;
grant execute on function public.charge_profile_change_points(text[], jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- 10) 허위 작성 자동 감지 · 2주(14일) 일시 정지 · 자동 메일 알림
--     · 적용 완료(2027-01-01) — 운영 DB와 동일한 정의를 재현용으로 기록합니다.
--     · kpsc-guard.js 가 회원가입(login.html) · 마이페이지(mypage.html) ·
--       1:1 문의/고객의 소리(index.html) · 게시판(board.html) 제출 전에
--       checkFalseSubmission 으로 허위·장난 패턴을 감지하고,
--       handleFalseSubmission 으로 report_false_submission RPC + Edge Function
--       notify-false-report(관리자·회원 자동 메일)를 호출합니다.
--     · 로그인 전 checkEmailSuspended(email) → is_email_suspended RPC 로
--       정지 중이면 로그인·회원가입을 차단하고 해제 일시(KST)를 안내합니다.
--     · admin.html 회원 승인 관리/상세에 `정지 중 (MM/DD 해제)` 배지를 표시합니다.
-- ----------------------------------------------------------------------------

-- 10-1) 회원 정지 컬럼 — member_requests.suspended_until / suspension_reason
alter table public.member_requests add column if not exists suspended_until timestamptz;
alter table public.member_requests add column if not exists suspension_reason text not null default '';

-- 10-2) 허위 작성 자동 감지 로그 — 관리자(대표 이메일)만 읽기 가능
create table if not exists public.false_report_logs (
  id              bigserial primary key,
  email           text not null default '',
  source_page     text not null default '',
  flags           jsonb not null default '[]'::jsonb,
  summary         text not null default '',
  suspended_until timestamptz,
  created_at      timestamptz not null default now()
);

alter table public.false_report_logs enable row level security;

drop policy if exists "false_report_admin_read" on public.false_report_logs;
create policy "false_report_admin_read"
  on public.false_report_logs
  for select
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com');

grant select on public.false_report_logs to authenticated;
grant usage, select on sequence public.false_report_logs_id_seq to authenticated;

-- 10-3) 정지 상태 조회 RPC — anon(비로그인) 에서도 호출 가능
--       대표 관리자 계정은 항상 정지 아님(false)을 반환합니다.
create or replace function public.is_email_suspended(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
  v_until timestamptz;
  v_reason text;
begin
  v_email := lower(trim(coalesce(p_email, '')));
  if v_email = '' or v_email = 'helplus_kr@naver.com' then
    return jsonb_build_object('suspended', false);
  end if;
  select max(suspended_until) into v_until
    from public.false_report_logs
   where lower(email) = v_email and suspended_until > now();
  select mr.suspended_until, mr.suspension_reason into v_until, v_reason
    from public.member_requests mr
   where lower(mr.email) = v_email and mr.suspended_until > now()
   order by mr.suspended_until desc
   limit 1;
  if v_until is null then
    return jsonb_build_object('suspended', false);
  end if;
  return jsonb_build_object(
    'suspended', true,
    'until', v_until,
    'reason', coalesce(v_reason, '허위 정보 작성 감지')
  );
end;
$$;
grant execute on function public.is_email_suspended(text) to anon, authenticated;

-- 10-4) 허위 작성 신고 RPC — 14일(2주) 정지 기록 + false_report_logs + inquiries 접수
--       anon(비로그인) 에서도 호출 가능 · 대표 관리자 계정은 제외됩니다.
create or replace function public.report_false_submission(
  p_email text,
  p_source text,
  p_flags jsonb default '[]'::jsonb,
  p_summary text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
  v_until timestamptz;
  v_flag_text text := '';
begin
  v_email := lower(trim(coalesce(p_email, '')));
  if v_email = 'helplus_kr@naver.com' then
    return jsonb_build_object('suspended', false);
  end if;
  v_until := now() + interval '14 days';
  if jsonb_typeof(p_flags) = 'array' and jsonb_array_length(p_flags) > 0 then
    select string_agg(elem, ' / ') into v_flag_text
      from jsonb_array_elements_text(p_flags) elem;
  end if;
  insert into public.false_report_logs (email, source_page, flags, summary, suspended_until)
  values (v_email, coalesce(p_source, ''), coalesce(p_flags, '[]'::jsonb), coalesce(p_summary, ''), v_until);
  if v_email <> '' then
    update public.member_requests
       set suspended_until = v_until,
           suspension_reason = '허위 작성 감지: ' || coalesce(v_flag_text, '비정상 입력'),
           updated_at = now()
     where lower(email) = v_email;
  end if;
  insert into public.inquiries (name, contact, type, message, status)
  values (
    coalesce(nullif(v_email, ''), '비로그인'),
    coalesce(nullif(v_email, ''), '미상'),
    '허위 작성 자동 감지',
    '[' || coalesce(p_source, '') || '] 허위 작성 패턴이 자동 감지되어 14일(2주) 로그인·신규가입 일시 정지 처리되었습니다.' || E'\n'
      || '이메일: ' || coalesce(nullif(v_email, ''), '미입력') || E'\n'
      || '감지 사유: ' || coalesce(v_flag_text, '비정상 입력') || E'\n'
      || '요약: ' || coalesce(p_summary, '') || E'\n'
      || '정지 해제(UTC): ' || to_char(v_until, 'YYYY-MM-DD HH24:MI'),
    '접수'
  );
  return jsonb_build_object(
    'suspended', true,
    'until', v_until,
    'reason', coalesce(v_flag_text, '비정상 입력')
  );
end;
$$;
grant execute on function public.report_false_submission(text, text, jsonb, text) to anon, authenticated;

-- 10-5) 자동 메일 Edge Function: supabase/functions/notify-false-report/index.ts
--       · kpsc-guard.js 가 report_false_submission 성공 후 비차단 호출
--       · 관리자(ADMIN_NOTIFY_EMAIL || helplus_kr@naver.com) + 회원 본인 양쪽에
--         네이버 SMTP(smtp.naver.com:465 TLS) 로 자동 메일 발송
--       · 필요한 시크릿: NAVER_SMTP_PASS(필수), NAVER_SMTP_USER(선택), ADMIN_NOTIFY_EMAIL(선택)
--       · 비로그인 폼에서도 호출하므로 verify_jwt=false 로 배포(입력 길이 제한 + IP/이메일 rate limit 보호)

-- ----------------------------------------------------------------------------
-- 14) 게시글·댓글 수정 무제한 · 소프트 삭제/1회 무료 복구 · AI·허위성 정보 숨김·징계위원회
--     · 적용 완료(2027-01-01) — 운영 DB와 동일한 정의를 재현용으로 기록합니다.
--     · 대상: public.grade_boards(게시판 글) · public.voc(고객의 소리) · public.voc_comments(댓글)
--     · 회원은 작성한 글·댓글을 횟수 제한 없이 수정(PATCH)할 수 있고, 삭제는 소프트 삭제 RPC
--       (soft_delete_item)로 delete_count 를 올리며, 글마다 무료 복구 1회(restore_deleted_item)가 가능합니다.
--       두 번째 삭제부터(delete_count > 1) 또는 이미 무료 복구를 쓴 경우(restore_count >= 1)에는
--       관리자만 복구할 수 있고, 해당 글은 admin.html 징계위원회 화면에만 보입니다.
--     · AI·허위성 정보 의심 패턴(kpsc-guard.js checkFlaggedContent)으로 감지된 글·댓글은 회원이 삭제·수정할 수 없고,
--       is_flagged_hidden = true 로 숨김 처리 + flagged_content_logs(관리자 전용) 기록 +
--       disciplinary_cases(징계위원회, status '징계중', 14일 정지) 자동 등록 + 자동 메일(notify-false-report action 'register').
--       대표 관리자가 징계위원회에서 해제(release_disciplinary_case)하면 해제 메일(action 'release')이 발송됩니다.
--     · AI 감지는 문구·패턴 기반 휴리스틱이며 100% AI 판별기는 아닙니다.
-- ----------------------------------------------------------------------------

-- 14-1) 추가 컬럼 (운영 DB 적용 완료 · 재실행 안전)
alter table public.voc add column if not exists author_email text not null default '',
  add column if not exists deleted_at timestamptz, add column if not exists deleted_by text,
  add column if not exists delete_count integer not null default 0,
  add column if not exists restore_count integer not null default 0,
  add column if not exists is_flagged_hidden boolean not null default false,
  add column if not exists flagged_reason text, add column if not exists flagged_at timestamptz;
alter table public.voc_comments add column if not exists author_email text not null default '',
  add column if not exists deleted_at timestamptz, add column if not exists deleted_by text,
  add column if not exists delete_count integer not null default 0,
  add column if not exists restore_count integer not null default 0,
  add column if not exists is_flagged_hidden boolean not null default false,
  add column if not exists flagged_reason text, add column if not exists flagged_at timestamptz;
alter table public.grade_boards add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by text,
  add column if not exists delete_count integer not null default 0,
  add column if not exists restore_count integer not null default 0,
  add column if not exists is_flagged_hidden boolean not null default false,
  add column if not exists flagged_reason text, add column if not exists flagged_at timestamptz;

-- 14-2) 허위·AI 의심 콘텐츠 기록 (관리자 전용 SELECT RLS)
create table if not exists public.flagged_content_logs (
  id bigint generated always as identity primary key,
  source_table text not null, item_id bigint,
  author_name text not null default '', author_email text not null default '',
  title text not null default '', body text not null default '',
  reason text not null default '', flags jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.flagged_content_logs enable row level security;
drop policy if exists "flagged_content_admin_read" on public.flagged_content_logs;
create policy "flagged_content_admin_read" on public.flagged_content_logs
  for select to authenticated
  using (lower(coalesce(auth.jwt()->>'email','')) = 'helplus_kr@naver.com');
grant select on public.flagged_content_logs to authenticated;

-- 14-3) 징계위원회 (disciplinary_cases) — 관리자 전체 / 회원은 본인 내역만 SELECT
--       · 징계번호(case_number)는 화면·메일에서 KPSC-D-YYYYMMDD-XXXX 형식으로 표시합니다.
--         (YYYYMMDD = 등록 시각 created_at 의 KST 날짜, XXXX = 4자리 0 패딩 id)
--         컬럼 case_number 가 있으면 그 값을 우선 사용하고, 없으면 created_at + id 로 생성합니다.
--       · source_table 'member_points' + flags ['manual_point_deduction'] 행은
--         대표 관리자가 포인트를 수동 차감하면서 '징계위원회 등록 사유'를 적었을 때 admin_adjust_member_points 가 자동 등록한
--         건입니다. (item_id = member_points.id, suspended_until null — 계정 정지 없음, 화면에는 '수동 차감'/'수동 포인트 차감' 배지로 표시)
--       · resolve_note(해제 사유) · follow_up_action(징계 이후 조치 사항)은 release_disciplinary_case 호출 때 저장되며
--         해제된 건의 회원 화면(mypage.html·board.html)과 해제 메일에 함께 표시됩니다.
create table if not exists public.disciplinary_cases (
  id bigint generated always as identity primary key,
  member_email text not null, member_name text not null default '',
  source_table text not null default '', item_id bigint,
  reason text not null default '', flags jsonb not null default '[]'::jsonb,
  status text not null default '징계중' check (status in ('징계중','해제됨')),
  suspended_until timestamptz, resolved_at timestamptz, resolved_by text,
  resolve_note text not null default '', follow_up_action text not null default '',
  deducted_points integer not null default 0, points_restored_at timestamptz,
  created_at timestamptz not null default now()
);
-- 기존 DB용 보강: 징계 해제 시 입력하는 '징계 이후 조치 사항' (해제된 건의 회원 화면·해제 메일에 표시)
alter table public.disciplinary_cases add column if not exists follow_up_action text not null default '';
-- 2027-01-02 보강: 차감 포인트(deducted_points — 수동 3,000 P / 자동 5,000 P / 악성 자동 6,000 P, 실제 차감액)
--                   과 자동 복구 시각(points_restored_at — 해제 시 1회만 복구)
alter table public.disciplinary_cases add column if not exists deducted_points integer not null default 0;
alter table public.disciplinary_cases add column if not exists points_restored_at timestamptz;
alter table public.disciplinary_cases enable row level security;
drop policy if exists "disciplinary_admin_all" on public.disciplinary_cases;
create policy "disciplinary_admin_all" on public.disciplinary_cases
  for all to authenticated
  using (lower(coalesce(auth.jwt()->>'email','')) = 'helplus_kr@naver.com')
  with check (lower(coalesce(auth.jwt()->>'email','')) = 'helplus_kr@naver.com');
drop policy if exists "disciplinary_own_read" on public.disciplinary_cases;
create policy "disciplinary_own_read" on public.disciplinary_cases
  for select to authenticated
  using (lower(member_email) = lower(coalesce(auth.jwt()->>'email','')));
grant select, insert, update on public.disciplinary_cases to authenticated;

-- 14-4) 자동 등록 RPC — 징계위원회 + 허위 기록 + 포인트 자동 차감 + 14일 정지 (대표 관리자 제외)
--       · 악성댓글·게시글(voc/voc_comments/grade_boards 이고 reason/flags 에 악성|욕설|비방|협박|혐오|모욕|악플|malicious|abuse 포함)
--         → 6,000 P 자동 차감 (악성 자동 징계)
--       · 그 외 자동 징계(AI·허위 감지 등) → 5,000 P 자동 차감 (자동 징계)
--         ※ 테스트 예외는 관리자 수동 차감(admin_adjust_member_points)에만 적용 — 자동 징계는 '테스트' 문구가 있어도 예외 없음.
--       · 잔액 부족 시 0원까지만 차감(least(greatest(v_cur,0), v_amt)) 하고 실제 차감액을 disciplinary_cases.deducted_points 에 저장.
--       · member_points 에 '[자동 징계 차감] ...' 원장 기록(actor_email='system').
--       · 등록 즉시 member_requests.suspended_until = now() + interval '14 days' (계정·신규가입 2주 정지).
--       · 반환: { ok, log_id, case_id, suspended_until, deducted_points }
create or replace function public.record_flagged_content(
  p_source_table text, p_item_id bigint default null, p_author_name text default '', p_author_email text default '',
  p_title text default '', p_body text default '', p_reason text default '', p_flags jsonb default '[]'::jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_em text := lower(trim(coalesce(p_author_email,'')));
  v_u timestamptz := now() + interval '14 days';
  v_lid bigint; v_cid bigint;
  v_reason text := coalesce(p_reason,'');
  v_flags jsonb := coalesce(p_flags,'[]'::jsonb);
  v_hay text;
  v_amt integer;
  v_cur integer := 0;
  v_deduct integer := 0;
  v_bal integer := 0;
begin
  if v_em = 'helplus_kr@naver.com' then return jsonb_build_object('ok',true,'skipped',true); end if;
  v_hay := v_reason || ' ' || coalesce(v_flags::text,'');
  if coalesce(p_source_table,'') in ('voc','voc_comments','grade_boards')
     and v_hay ~* '(악성|욕설|비방|협박|혐오|모욕|악플|malicious|abuse)' then
    v_amt := 6000;
  else
    v_amt := 5000;
  end if;
  insert into public.flagged_content_logs(source_table,item_id,author_name,author_email,title,body,reason,flags)
  values (coalesce(p_source_table,''), p_item_id, coalesce(p_author_name,''), v_em, coalesce(p_title,''), coalesce(p_body,''), v_reason, v_flags)
  returning id into v_lid;
  if v_em <> '' then
    select coalesce(points, 0) into v_cur from public.member_requests where lower(email) = v_em for update;
    if found then
      v_deduct := least(greatest(v_cur, 0), v_amt);
      if v_deduct > 0 then
        v_bal := v_cur - v_deduct;
        update public.member_requests set points = v_bal where lower(email) = v_em;
        insert into public.member_points(member_email, delta, balance_after, reason, admin_email, actor_email)
        values (v_em, -v_deduct, v_bal,
                '[자동 징계 차감] ' || coalesce(nullif(v_reason,''),'AI·허위성 정보 의심') || ' (' || v_amt || 'P 기준 · ' || v_deduct || 'P 차감)',
                'system', 'system');
      end if;
    end if;
  end if;
  insert into public.disciplinary_cases(member_email,member_name,source_table,item_id,reason,flags,status,suspended_until,deducted_points)
  values (v_em, coalesce(p_author_name,''), coalesce(p_source_table,''), p_item_id, v_reason, v_flags, '징계중', v_u, v_deduct)
  returning id into v_cid;
  if v_em <> '' then
    update public.member_requests set suspended_until = v_u, suspension_reason = coalesce(nullif(v_reason,''),'AI·허위성 정보 감지') where lower(email) = v_em;
  end if;
  return jsonb_build_object('ok',true,'log_id',v_lid,'case_id',v_cid,'suspended_until',v_u,'deducted_points',v_deduct);
end; $$;
-- 회원이 임의의 이메일로 직접 호출해 타인을 정지시킬 수 없도록 직접 실행 권한을 막고,
-- 아래 flag_content_item(본인·최근 30분 이내 글 검증)만 내부에서 호출합니다.
revoke execute on function public.record_flagged_content(text,bigint,text,text,text,text,text,jsonb) from public, anon, authenticated;

-- 14-5) 해제 RPC — 대표 관리자 전용 (42501) · 중복 해제 방지 · 차감 포인트 자동 복구 · 남은 징계중 0건이면 2주 정지 자동 해제
--       · 이미 '해제됨'이면 예외 발생(중복 해제·중복 복구 방지).
--       · status='해제됨', resolved_at=now(), resolved_by=v_adm, resolve_note=p_note, follow_up_action=p_follow_up 저장.
--       · deducted_points > 0 이고 points_restored_at is null 이면 member_requests.points += deducted_points 자동 복구 +
--         member_points 에 '[징계 해제 포인트 자동 복구] ...' 원장 기록 + points_restored_at = now() 저장.
--       · 남은 '징계중' 건이 0건이면 member_requests.suspended_until = null, suspension_reason = '' 자동 해제.
--         (suspension_reason 은 text not null default '' 이므로 null 을 넣지 않습니다 — 2027-01-02 수정)
--       · 반환: { ok, case_id, email, name, reason, note, follow_up_action, restored_points, balance_after }
create or replace function public.release_disciplinary_case(p_case_id bigint, p_note text default '', p_follow_up text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_adm text := lower(coalesce(auth.jwt()->>'email',''));
  v_row public.disciplinary_cases%rowtype;
  v_rem int;
  v_restored integer := 0;
  v_bal integer := null;
begin
  if v_adm <> 'helplus_kr@naver.com' then raise exception '대표 관리자만 해제할 수 있습니다.' using errcode = '42501'; end if;
  select * into v_row from public.disciplinary_cases where id = p_case_id for update;
  if not found then raise exception '징계 내역을 찾을 수 없습니다.'; end if;
  if v_row.status = '해제됨' then
    raise exception '이미 해제된 징계입니다. (중복 해제·중복 복구 불가)' using errcode = 'P0001';
  end if;
  update public.disciplinary_cases
     set status = '해제됨', resolved_at = now(), resolved_by = v_adm,
         resolve_note = coalesce(p_note,''), follow_up_action = coalesce(p_follow_up,'')
   where id = p_case_id;
  if coalesce(v_row.deducted_points, 0) > 0 and v_row.points_restored_at is null then
    v_restored := v_row.deducted_points;
    update public.member_requests
       set points = coalesce(points, 0) + v_restored
     where lower(email) = lower(v_row.member_email)
     returning points into v_bal;
    insert into public.member_points(member_email, delta, balance_after, reason, admin_email, actor_email)
    values (lower(v_row.member_email), v_restored, coalesce(v_bal, 0),
            '[징계 해제 포인트 자동 복구] ' || coalesce(nullif(v_row.reason,''),'징계 해제'),
            'system', v_adm);
    update public.disciplinary_cases set points_restored_at = now() where id = p_case_id;
  else
    select points into v_bal from public.member_requests where lower(email) = lower(v_row.member_email);
  end if;
  select count(*) into v_rem from public.disciplinary_cases where lower(member_email) = lower(v_row.member_email) and status = '징계중';
  if v_rem = 0 and v_row.member_email <> '' then
    /* suspension_reason 은 text not null default '' 이므로 null 대신 '' 로 초기화합니다. (2027-01-02 버그 수정) */
    update public.member_requests set suspended_until = null, suspension_reason = '' where lower(email) = lower(v_row.member_email);
  end if;
  return jsonb_build_object('ok',true,'case_id',p_case_id,'email',v_row.member_email,'name',v_row.member_name,'reason',v_row.reason,'note',coalesce(p_note,''),'follow_up_action',coalesce(p_follow_up,''),'restored_points',v_restored,'balance_after',v_bal);
end; $$;
grant execute on function public.release_disciplinary_case(bigint,text,text) to authenticated;

-- 14-6) 회원 직접 UPDATE 보호 트리거 — 삭제·복구·숨김·공개 상태 등은 RPC/관리자만 변경 가능
create or replace function public.guard_member_item_update() returns trigger language plpgsql as $$
declare
  v_email text := lower(coalesce(auth.jwt()->>'email',''));
  v_old jsonb := to_jsonb(OLD); v_new jsonb := to_jsonb(NEW);
  v_keys text[] := array['deleted_at','deleted_by','delete_count','restore_count','is_flagged_hidden','flagged_reason','flagged_at','author_email','published',
    /* 2027-01-02 복구 요청(40 P)·관리자 보류(절반 자동 복구) 보호 컬럼 */
    'restore_requested_at','restore_request_note','restore_request_fee','restore_request_status',
    'restore_hold_reason','restore_hold_at','restore_hold_by','restore_refunded_points','restore_half_refunded_at'];
  v_k text;
begin
  if v_email = 'helplus_kr@naver.com' then return NEW; end if;
  if current_user <> 'authenticated' then return NEW; end if; /* security definer RPC 내부는 통과 */
  if coalesce(OLD.is_flagged_hidden,false) then
    raise exception 'AI·허위성 정보로 감지된 내용은 회원이 수정하거나 삭제할 수 없습니다.' using errcode = 'P0001';
  end if;
  if tg_table_name = 'voc' then v_keys := v_keys || array['status','reply','replied_at'];
  elsif tg_table_name = 'grade_boards' then v_keys := v_keys || array['min_grade','author_grade'];
  elsif tg_table_name = 'voc_comments' then v_keys := v_keys || array['voc_id']; end if;
  foreach v_k in array v_keys loop
    if v_new->>v_k is distinct from v_old->>v_k then
      raise exception '이 항목은 화면의 전용 기능으로만 변경할 수 있습니다. (%)', v_k using errcode = 'P0001';
    end if;
  end loop;
  return NEW;
end; $$;
drop trigger if exists voc_guard_member_update on public.voc;
create trigger voc_guard_member_update before update on public.voc for each row execute function public.guard_member_item_update();
drop trigger if exists voc_comments_guard_member_update on public.voc_comments;
create trigger voc_comments_guard_member_update before update on public.voc_comments for each row execute function public.guard_member_item_update();
drop trigger if exists grade_boards_guard_member_update on public.grade_boards;
create trigger grade_boards_guard_member_update before update on public.grade_boards for each row execute function public.guard_member_item_update();

-- 14-7) 공개 읽기·본인 읽기·본인 수정 RLS — 삭제·숨김 글은 공개 목록에서 제외, 본인은 삭제 글만 복구용으로 조회
drop policy if exists "voc_public_read" on public.voc; drop policy if exists "voc_public_read_published" on public.voc;
create policy "voc_public_read" on public.voc for select to anon, authenticated
  using (published = true and deleted_at is null and coalesce(is_flagged_hidden,false) = false);
drop policy if exists "voc_own_read" on public.voc;
create policy "voc_own_read" on public.voc for select to authenticated
  using (lower(coalesce(author_email,'')) = lower(coalesce(auth.jwt()->>'email','')) and coalesce(is_flagged_hidden,false) = false);
drop policy if exists "voc_own_update" on public.voc;
create policy "voc_own_update" on public.voc for update to authenticated
  using (lower(coalesce(author_email,'')) = lower(coalesce(auth.jwt()->>'email','')) and coalesce(is_flagged_hidden,false) = false and deleted_at is null)
  with check (lower(coalesce(author_email,'')) = lower(coalesce(auth.jwt()->>'email','')) and published = true);
drop policy if exists "voc_comments_public_read" on public.voc_comments; drop policy if exists "voc_comments_public_read_published" on public.voc_comments;
create policy "voc_comments_public_read" on public.voc_comments for select to anon, authenticated
  using (published = true and deleted_at is null and coalesce(is_flagged_hidden,false) = false);
drop policy if exists "voc_comments_own_read" on public.voc_comments;
create policy "voc_comments_own_read" on public.voc_comments for select to authenticated
  using (lower(coalesce(author_email,'')) = lower(coalesce(auth.jwt()->>'email','')) and coalesce(is_flagged_hidden,false) = false);
drop policy if exists "voc_comments_own_update" on public.voc_comments;
create policy "voc_comments_own_update" on public.voc_comments for update to authenticated
  using (lower(coalesce(author_email,'')) = lower(coalesce(auth.jwt()->>'email','')) and coalesce(is_flagged_hidden,false) = false and deleted_at is null)
  with check (lower(coalesce(author_email,'')) = lower(coalesce(auth.jwt()->>'email','')) and published = true);
drop policy if exists "grade_boards_read" on public.grade_boards;
create policy "grade_boards_read" on public.grade_boards for select to public
  using (published = true and deleted_at is null and coalesce(is_flagged_hidden,false) = false and public.grade_rank(min_grade) <= public.grade_rank(public.current_member_grade()));
drop policy if exists "grade_boards_own_read" on public.grade_boards;
create policy "grade_boards_own_read" on public.grade_boards for select to authenticated
  using (lower(coalesce(author_email,'')) = lower(coalesce(auth.jwt()->>'email','')) and coalesce(is_flagged_hidden,false) = false);
drop policy if exists "grade_boards_own_update" on public.grade_boards;
create policy "grade_boards_own_update" on public.grade_boards for update to authenticated
  using (lower(coalesce(author_email,'')) = lower(coalesce(auth.jwt()->>'email','')) and coalesce(is_flagged_hidden,false) = false and deleted_at is null)
  with check (lower(coalesce(author_email,'')) = lower(coalesce(auth.jwt()->>'email','')) and published = true and public.grade_rank(min_grade) <= public.grade_rank(public.current_member_grade()));

-- 14-8) 소프트 삭제 RPC — deleted_at/deleted_by/delete_count+1, 무료 복구 가능 여부 반환
create or replace function public.soft_delete_item(p_table text, p_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(coalesce(auth.jwt()->>'email',''));
  v_row record; v_cnt int; v_rest int; v_can boolean;
begin
  if v_email = '' then raise exception '로그인이 필요합니다.' using errcode = '42501'; end if;
  if p_table not in ('voc','voc_comments','grade_boards') then raise exception '지원하지 않는 게시판입니다.' using errcode = 'P0001'; end if;
  execute format('select id, author_email, is_flagged_hidden, deleted_at, delete_count, restore_count from public.%I where id = $1 for update', p_table) into v_row using p_id;
  /* 주의: PL/pgSQL 의 EXECUTE ... INTO 는 FOUND 를 갱신하지 않으므로 v_row.id 로 존재 여부를 판정합니다. (2027-01-02 수정) */
  if v_row.id is null then raise exception '항목을 찾을 수 없습니다.' using errcode = 'P0001'; end if;
  if lower(coalesce(v_row.author_email,'')) <> v_email then raise exception '본인이 작성한 내용만 삭제할 수 있습니다.' using errcode = '42501'; end if;
  if coalesce(v_row.is_flagged_hidden,false) then raise exception 'AI·허위성 정보로 감지된 내용은 회원이 삭제할 수 없습니다. 관리자에게 문의해 주세요.' using errcode = 'P0001'; end if;
  if v_row.deleted_at is not null then return jsonb_build_object('ok',true,'already_deleted',true,'delete_count',coalesce(v_row.delete_count,0),'restore_count',coalesce(v_row.restore_count,0),'can_self_restore',false); end if;
  v_cnt := coalesce(v_row.delete_count,0) + 1; v_rest := coalesce(v_row.restore_count,0);
  v_can := (v_cnt <= 1 and v_rest = 0);
  execute format('update public.%I set deleted_at = now(), deleted_by = $1, delete_count = $2 where id = $3', p_table) using v_email, v_cnt, p_id;
  return jsonb_build_object('ok',true,'delete_count',v_cnt,'restore_count',v_rest,'can_self_restore',v_can,'message', case when v_can then '삭제되었습니다. 회원 무료 복구 1회가 가능합니다.' else '삭제되었습니다. 2회부터는 40 P를 차감하고 관리자에게 복구를 요청할 수 있습니다.' end);
end; $$;
grant execute on function public.soft_delete_item(text,bigint) to authenticated;

-- 14-9) 복구 RPC — 회원은 글마다 1회(delete_count<=1 · restore_count=0 · 본인 삭제), 관리자는 항상 가능
--       2027-01-02 보강: 회원 무료 복구 시 요청/보류 필드 초기화 · 관리자 복구 시 restore_count + 1 및
--       요청 상태 정리(restore_requested_at 이 있으면 '복구됨', 없으면 '') · 보류 사유/일시/처리자 초기화
--       (restore_refunded_points · restore_half_refunded_at 은 보류 시 절반 복구 이력으로 유지)
create or replace function public.restore_deleted_item(p_table text, p_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(coalesce(auth.jwt()->>'email',''));
  v_admin boolean := (v_email = 'helplus_kr@naver.com');
  v_row record; v_rest int; v_status text;
begin
  if v_email = '' then raise exception '로그인이 필요합니다.' using errcode = '42501'; end if;
  if p_table not in ('voc','voc_comments','grade_boards') then raise exception '지원하지 않는 게시판입니다.' using errcode = 'P0001'; end if;
  execute format('select id, author_email, deleted_at, deleted_by, delete_count, restore_count, is_flagged_hidden, restore_requested_at from public.%I where id = $1 for update', p_table) into v_row using p_id;
  if v_row.id is null then raise exception '항목을 찾을 수 없습니다.' using errcode = 'P0001'; end if; /* EXECUTE 는 FOUND 미갱신 */
  if v_row.deleted_at is null then return jsonb_build_object('ok',true,'already_active',true,'restored_by','none'); end if;
  if not v_admin then
    if lower(coalesce(v_row.author_email,'')) <> v_email then raise exception '본인이 작성한 내용만 복구할 수 있습니다.' using errcode = '42501'; end if;
    if coalesce(v_row.is_flagged_hidden,false) then raise exception 'AI·허위성 정보로 감지된 내용은 회원이 복구할 수 없습니다.' using errcode = 'P0001'; end if;
    if coalesce(v_row.delete_count,0) > 1 or coalesce(v_row.restore_count,0) >= 1 or (coalesce(v_row.deleted_by,'') <> '' and lower(v_row.deleted_by) <> v_email) then
      raise exception '무료 복구(1회)를 초과했습니다. 관리자만 복구할 수 있습니다.' using errcode = 'P0001';
    end if;
    v_rest := coalesce(v_row.restore_count,0) + 1;
    execute format('update public.%I set deleted_at = null, deleted_by = null, restore_count = $1, restore_requested_at = null, restore_request_note = $2, restore_request_fee = 0, restore_request_status = $3, restore_hold_reason = $4, restore_hold_at = null, restore_hold_by = $5, restore_refunded_points = 0, restore_half_refunded_at = null where id = $6', p_table) using v_rest, '', '', '', '', p_id;
    return jsonb_build_object('ok',true,'restored_by','self','restore_count',v_rest,'message','무료 복구 1회가 사용되었습니다.');
  end if;
  v_rest := coalesce(v_row.restore_count,0) + 1;
  v_status := case when v_row.restore_requested_at is not null then '복구됨' else '' end;
  execute format('update public.%I set deleted_at = null, deleted_by = null, restore_count = $1, restore_request_status = $2, restore_hold_reason = $3, restore_hold_at = null, restore_hold_by = $4 where id = $5', p_table) using v_rest, v_status, '', '', p_id;
  return jsonb_build_object('ok',true,'restored_by','admin','restore_count',v_rest,'restore_request_status',v_status,'message', case when v_status = '복구됨' then '관리자가 복구했습니다. (복구 요청 건 처리 완료)' else '관리자가 복구했습니다.' end);
end; $$;
grant execute on function public.restore_deleted_item(text,bigint) to authenticated;

-- 14-10) AI·허위성 정보 자동 감지 RPC — 숨김(is_flagged_hidden=true) + record_flagged_content 호출
--        (본인 글 · 익명 글은 작성 30분 이내만 허용 · 대표 관리자는 통과)
create or replace function public.flag_content_item(p_table text, p_item_id bigint, p_reason text default '', p_flags jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(coalesce(auth.jwt()->>'email',''));
  v_admin boolean := (v_email = 'helplus_kr@naver.com');
  v_row record; v_reason text := coalesce(nullif(btrim(coalesce(p_reason,'')),''),'AI·허위성 정보 의심');
  v_res jsonb; v_name text; v_author_email text; v_title text; v_body text;
begin
  if p_table not in ('voc','voc_comments','grade_boards') then raise exception '지원하지 않는 게시판입니다.' using errcode = 'P0001'; end if;
  if p_table = 'voc' then
    select id, title, body, author, author_email, is_flagged_hidden, created_at into v_row from public.voc where id = p_item_id for update;
  elsif p_table = 'voc_comments' then
    select id, '댓글'::text as title, body, author, author_email, is_flagged_hidden, created_at into v_row from public.voc_comments where id = p_item_id for update;
  else
    select id, title, body, author_name as author, author_email, is_flagged_hidden, created_at into v_row from public.grade_boards where id = p_item_id for update;
  end if;
  if not found then raise exception '항목을 찾을 수 없습니다.' using errcode = 'P0001'; end if;
  v_name := coalesce(v_row.author,''); v_title := coalesce(v_row.title,''); v_body := coalesce(v_row.body,'');
  v_author_email := lower(coalesce(v_row.author_email,''));
  if not v_admin then
    if v_author_email <> '' then
      if v_author_email <> v_email then raise exception '본인이 작성한 내용만 자동 감지할 수 있습니다.' using errcode = '42501'; end if;
    elsif v_row.created_at < now() - interval '30 minutes' then
      raise exception '작성 직후 30분 이내의 내용만 자동 감지할 수 있습니다.' using errcode = 'P0001';
    end if;
  end if;
  if coalesce(v_row.is_flagged_hidden,false) then return jsonb_build_object('ok',true,'already_flagged',true,'table',p_table,'item_id',p_item_id); end if;
  execute format('update public.%I set is_flagged_hidden = true, flagged_reason = $1, flagged_at = now() where id = $2', p_table) using v_reason, p_item_id;
  v_res := public.record_flagged_content(p_table, p_item_id, v_name, v_author_email, v_title, v_body, v_reason, coalesce(p_flags,'[]'::jsonb));
  return coalesce(v_res,'{}'::jsonb) || jsonb_build_object('table',p_table,'item_id',p_item_id,'flagged',true,'reason',v_reason);
end; $$;
grant execute on function public.flag_content_item(text,bigint,text,jsonb) to anon, authenticated;

-- 14-11) 자동 메일 Edge Function: supabase/functions/notify-false-report/index.ts
--        · action='register' (기본): 허위·AI 의심 콘텐츠 숨김·징계위원회 자동 등록 안내 메일 (회원 + 관리자)
--        · action='release': 징계위원회 해제 확인 메일 (회원 + 관리자)
--        · NAVER_SMTP_PASS 시크릿이 없으면 503 { ok:false, error:"SMTP secret not configured" } 반환 (실패해도 화면 동작은 계속)
--        · 비로그인 폼 호출을 위해 verify_jwt=false 배포 · 입력 길이 제한 + IP/이메일 rate limit 보호

-- ----------------------------------------------------------------------------
-- 15) 1:1 문의 관리자 답변 → 고객 노출 (reply) + 회원 본인 문의 읽기 RLS
-- ----------------------------------------------------------------------------
--   · admin.html ‘1:1 문의 관리’ 목록: 각 문의에 ‘답변 작성됨’ / ‘답변 대기’ 배지 표시
--   · admin.html 문의 상세 모달
--       - ‘고객에게 보이는 답변’(reply) : 저장하면 PATCH { reply, replied_at: now, replied_by: 관리자 이메일, status: '답변완료' }
--         · 기존 답변은 언제든 다시 수정할 수 있고, 답변 내용을 바꿔 저장할 때만 replied_at 이 갱신됩니다.
--         · 답변을 비우고 저장하면 reply="" · replied_at=null · replied_by=null 로 고객 화면의 답변이 내려갑니다.
--       - ‘내부 메모 (고객 비공개)’(memo) : 기존과 동일하게 관리자만 보는 메모 (고객 화면에 노출되지 않음)
--   · index.html 1:1 문의 접수(모달·인라인 폼): 로그인 상태면 세션 이메일을 author_email 로 자동 첨부
--     (비로그인 접수는 author_email='' 유지 — 기존처럼 접수됨)
--   · mypage.html ‘내 1:1 문의 내역’: RLS inquiries_own_read 로 본인 문의만 표시
--       - 유형 · 문의 내용 · 접수일 · 상태 칩(신규/확인중/답변완료) · 첨부 링크
--       - reply 가 있으면 ‘관리자 답변’ 박스(줄바꿈 유지, replied_at KST 표시), 없으면 ‘답변 준비 중입니다.’ 안내
--   · 적용할 SQL(이미 라이브 DB에 반영됨 — 새 프로젝트에 처음 적용할 때는 파일 전체를 실행):
--       alter table public.inquiries add column if not exists author_email text not null default '';
--       alter table public.inquiries add column if not exists reply text not null default '';
--       alter table public.inquiries add column if not exists replied_at timestamptz;
--       alter table public.inquiries add column if not exists replied_by text;
--       create policy "inquiries_own_read" on public.inquiries for select to authenticated
--         using (lower(coalesce(auth.jwt() ->> 'email','')) <> '' and
--               (lower(coalesce(author_email,'')) = lower(auth.jwt() ->> 'email')
--                or lower(coalesce(contact,'')) = lower(auth.jwt() ->> 'email')));
--   · 1:1 문의 수정·삭제 정책 (2027-01-01 확정 — 15-2 참고)
--       - 삭제 : 작성자(회원) 불가 · 대표 관리자만 가능 (회원은 SELECT 전용 RLS inquiries_own_read)
--       - 수정 1회차 : 작성자 본인이 무료 수정 1회 (edit_count 0 → 1)
--       - 수정 2회차부터 : 작성자 직접 수정 불가 → ‘관리자에게 수정 요청 (30 P 차감)’ 버튼(30 P 자동 차감)
--       - 대표 관리자(helplus_kr@naver.com) : 수정 무제한 (0 P 차감 · 횟수 제한 없음)
--       - 포인트 : 매월 1일 400,000 P 자동 충전 · 말일 잔여 포인트 이월 없이 자동 소멸(말일 3일 전 배너 + 매월 28일 09:00 정기 알림)
--     - mypage.html ‘내 1:1 문의 내역’ 카드 안내 :
--       ‘삭제 불가 · 1회 무료 수정 가능 · 2회부터 관리자 수정 요청 (30 P 차감) · 대표 관리자는 수정 무제한 (0 P) · 매월 1일 충전/말일 소멸’
--
-- 15-1) 고객문의게시판 — public.list_answered_inquiries() RPC (라이브 DB 적용 완료 · 2027-01-01)
--       · board.html ‘💬 1:1 문의 답변’ 탭(등급 제한 없음 · 비회원·회원 모두 열람)에서 호출
--         POST /rest/v1/rpc/list_answered_inquiries  (body: {} · apikey + Authorization: Bearer <JWT or anon key>)
--         grant execute to anon, authenticated
--       · 반환 행: status = '답변완료' 이고 reply 가 비어 있지 않은 문의만.
--         내부용 유형(‘기본정보 변경 알림’, ‘허위 작성 자동 감지’, ‘이메일 변경 요청’)은 제외.
--       · 반환 컬럼: id, type, message, reply, status, replied_at, created_at, author_name, contact, is_mine
--       · 개인정보 보호는 RPC(DB) 안에서 강제 — 화면은 받은 값만 그대로 표시합니다:
--           - contact : 대표 관리자(helplus_kr@naver.com)와 문의자 본인(is_mine = true)에게만 값이 내려가고,
--                       그 외에는 null (연락처가 아예 전송되지 않음)
--           - author_name : 대표 관리자·문의자 본인 외에는 마스킹(예: 홍*동, 김*)되어 내려감
--           - is_mine : 요청자 토큰의 이메일이 그 문의의 author_email(또는 contact 이메일)과 같을 때 true
--       · 화면 표시: 유형 칩 · 답변완료 칩 · author_name(본인이면 ‘내 문의’ 배지) ·
--         contact 는 값이 있을 때만 ‘연락처 (본인/관리자 전용)’ 로 표시 · 문의 내용/관리자 답변은
--         textContent 로 이스케이프하고 줄바꿈 유지(pre-wrap) · replied_at 은 KST 표시
--       · board.html?preview=1&tab=inq 로 DB를 건드리지 않고 예시 행(마스킹된 타인 문의 contact null +
--         내 문의 is_mine contact 표시) 미리보기를 확인할 수 있습니다.
--       · 진입 링크: index.html #contact 상단 · mypage.html ‘내 1:1 문의 내역’ 카드 · board.html 탭(?tab=inq)
--
-- 15-2) 1:1 문의 수정 — 1회 무료 본인 수정 · 2회부터 관리자 수정 요청(30 P 차감) · 대표 관리자 무제한 (라이브 DB 적용 완료 · 2027-01-01)
--       · 컬럼: alter table public.inquiries add column if not exists edit_count integer not null default 0;
--       · public.edit_inquiry_once(p_id bigint, p_type text, p_message text) returns jsonb
--           - grant execute to authenticated (로그인 JWT 필요 · anon 불가)
--           - 로그인 이메일이 그 문의의 author_email 또는 contact 이메일과 같을 때만 허용 (대표 관리자는 예외)
--           - 회원은 edit_count = 0 일 때만 1회 허용 → type·message 갱신 + edit_count = edit_count + 1
--             이미 사용한 경우 P0001 ‘무료 수정 1회를 이미 사용했습니다. 2회부터는 관리자에게 수정 요청(30P 차감)을 이용해 주세요.’
--           - 대표 관리자는 edit_count 와 무관하게 횟수 제한 없이 수정 가능 (0 P 차감 · edit_count 증가 안 함)
--           - 반환: { ok: true, id, edit_count }
--       · public.request_inquiry_edit(p_id bigint, p_requested_message text, p_reason text default '') returns jsonb
--           - grant execute to authenticated (로그인 JWT 필요)
--           - 본인 문의(또는 대표 관리자)만 허용 · 내부에서 refill_all_member_points_monthly() 호출
--           - 회원: member_requests.points 에서 30 P 확인·차감(부족 시 P0001 ‘포인트가 부족합니다. (필요: 30P, 현재: %P)’),
--             member_points 원장에 delta=-30 · reason ‘1:1 문의 2회 이상 수정 요청 (문의 #<id>)’ 기록
--           - public.inquiries 에 type ‘1:1 문의 수정 요청’ · status ‘신규’ 행 접수
--             (본문: ‘[원본 문의 #<id>] / 사유: … / 수정 요청 내용: …’ → admin.html ‘1:1 문의 관리’에 뜸)
--           - 대표 관리자는 0 P 차감(charged = 0)으로 동일하게 접수만 됨 — 실제 수정은 admin.html 문의 상세에서 직접
--           - 반환: { ok: true, request_id, charged, balance_after } (관리자는 balance_after null)
--       · 화면 연결
--           - mypage.html ‘내 1:1 문의 내역’ : inquiries SELECT 에 edit_count 포함
--               · edit_count < 1 → [무료 수정 (1회)] 버튼 + 모달(문의 유형·내용 수정) → edit_inquiry_once
--               · edit_count >= 1 → [관리자에게 수정 요청 (30 P 차감)] 버튼 + 모달(수정 요청 내용·사유) → request_inquiry_edit
--               · 대표 관리자 로그인 시 [수정 (대표 관리자 무제한 · 0 P)]
--               · 삭제 버튼은 없음(관리자만 admin.html 에서 삭제) · ‘1:1 문의 수정 요청’ 접수 행은 ‘관리자 확인 대기’ 안내
--           - admin.html 문의 상세 모달 : 문의 유형·문의 내용을 직접 수정해 저장(PATCH inquiries) · 상세에 ‘문의 수정 횟수’ 표시
--               · ‘대표 관리자는 문의 유형·내용을 횟수 제한 없이 무료(0 P)로 수정할 수 있습니다.’ 안내
--           - board.html ‘💬 1:1 문의 답변’ 탭 고지 : ‘1:1 문의는 삭제 불가(관리자만) · 1회 무료 수정 가능 ·
--             2회부터 관리자 수정 요청 (30 P 차감) · 대표 관리자는 수정 무제한 (0 P)’ (수정·삭제 버튼은 없음)
--       · 2027-01-02 대표 관리자 전 기능 0 P · 무제한 반영: edit_inquiry_once 는 대표 관리자일 때
--         edit_count 를 증가시키지 않음 (무제한 수정 · 0 P). 아래 정의를 운영 DB에 적용 완료.
create or replace function public.edit_inquiry_once(p_id bigint, p_type text, p_message text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_em text := lower(coalesce(auth.jwt()->>'email',''));
  v_row public.inquiries%rowtype;
  v_is_admin boolean := (v_em = 'helplus_kr@naver.com');
  v_next_count int;
begin
  if v_em = '' then
    raise exception '로그인이 필요합니다.' using errcode = '42501';
  end if;
  select * into v_row from public.inquiries where id = p_id for update;
  if not found then
    raise exception '문의를 찾을 수 없습니다.';
  end if;
  if not v_is_admin then
    if lower(coalesce(v_row.author_email,'')) <> v_em and lower(coalesce(v_row.contact,'')) <> v_em then
      raise exception '본인 문의만 수정할 수 있습니다.' using errcode = '42501';
    end if;
    if coalesce(v_row.edit_count,0) >= 1 then
      raise exception '무료 수정 1회를 이미 사용했습니다. 2회부터는 관리자에게 수정 요청(30P 차감)을 이용해 주세요.' using errcode = 'P0001';
    end if;
  end if;
  /* 대표 관리자는 0 P · 무제한 — edit_count 를 증가시키지 않는다 */
  v_next_count := case when v_is_admin then coalesce(v_row.edit_count,0) else coalesce(v_row.edit_count,0) + 1 end;
  update public.inquiries
     set type = coalesce(nullif(btrim(p_type),''), type),
         message = coalesce(nullif(btrim(p_message),''), message),
         edit_count = v_next_count
   where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id, 'edit_count', v_next_count);
end;
$$;
grant execute on function public.edit_inquiry_once(bigint, text, text) to authenticated;

-- 15-3) 1:1 문의 처리 상태 '보류' 추가 (2027-01-01 · 웹 반영 — 라이브 DB는 아래 SQL 적용 필요)
--       · 상태 구분: 신규 / 확인중 / 보류 / 답변완료
--         - 보류 : 관리자가 내부 확인·검토가 더 필요해 당장 답변하지 않고 미뤄 둔 문의 (고객에게는 ‘보류’ 배지로 표시)
--       · admin.html ‘1:1 문의 관리’
--           - 상태 필터: 전체 / 신규 / 확인중 / 보류 / 답변완료 (보류 건수 카운트 포함)
--           - 문의 상세 모달 ‘처리 상태’ 드롭다운에 ‘보류’ 옵션 · 목록·상세 배지는 회색 계열 보류 칩(chip-hold)
--           - 저장(PATCH inquiries): 상태를 ‘보류’로 고른 경우 답변(reply)을 입력해도 ‘보류’를 유지합니다.
--             ‘답변완료’를 직접 고른 경우(또는 보류가 아닌 상태에서 답변을 입력한 경우)에만 ‘답변완료’로 저장됩니다.
--           - 답변을 비우고 저장하면 상태는 선택한 값(보류 포함)을 그대로 유지합니다.
--       · mypage.html ‘내 1:1 문의 내역’: ‘보류’ 상태 배지(my-inq-status hold · 관리자 콘솔과 같은 회색 계열)
--       · board.html ‘💬 1:1 문의 답변’ 게시판: public.list_answered_inquiries() 가 status = '답변완료' 이고
--         reply 가 비어 있지 않은 문의만 반환하므로 ‘보류’ 문의는 공개 게시판에 노출되지 않습니다. (코드 변경 없음)
--       · 적용할 SQL(라이브 DB에 아직 미적용 — 적용해야 ‘보류’ 저장이 됩니다):
--           alter table public.inquiries drop constraint if exists inquiries_status_check;
--           alter table public.inquiries add constraint inquiries_status_check check (status in ('신규', '확인중', '보류', '답변완료'));

-- 15-4) 가입 승인 거절 사유 — 신청자 본인 표시 + 비회원 게시판 공지 자동 등록 (2027-01-02 · 라이브 DB 적용 완료)
--       · member_requests.rejection_reason text not null default ''
--           - 대표 관리자가 가입 신청을 '거절'할 때 입력한 거절 사유를 저장 (신청자 본인에게 표시)
--       · public.reject_member_request(p_id bigint, p_reason text, p_memo text default null) returns jsonb
--           - 대표 관리자(helplus_kr@naver.com) 전용 · 그 외 호출은 42501 예외
--           - p_reason 필수 · 비어 있으면 P0001 예외 (거절 사유 없이 거절 불가)
--           - 이름 마스킹: 3자 이상 '홍*동' · 2자 '김*' · 1자 '*'
--           - 이메일 마스킹: 로컬 앞 2자만 남기고 'ab***@도메인'
--           - member_requests 행을 status='거절', rejection_reason=v_reason, memo(전달 시 업데이트),
--             reviewed_at=now(), updated_at=now() 로 수정
--           - public.grade_boards 에 min_grade='비회원', category='공지', published=true,
--             제목 '[가입 승인 거절 안내] ' || 마스킹된 이름 || ' (' || 마스킹된 이메일 || ')'
--             본문: 개인정보 마스킹 안내 + 거절 사유 + 문의 4534q@kakao.com 으로 공지 자동 등록
--           - 반환: { ok, member_id, rejection_reason, board_id, masked_name, masked_email }
--           - grant execute on function public.reject_member_request(bigint, text, text) to authenticated;
--       · 화면 연결
--           - admin.html: member_requests SELECT 에 rejection_reason 포함 · 회원 상세 모달 #mmRejectReason 거절 사유 입력란
--               · [거절] 시 사유가 비어 있으면 입력을 유도하고, 반드시 rpc/reject_member_request 로 호출
--               · 성공 토스트에 마스킹된 이름·이메일과 비회원 게시판 공지 자동 등록 안내
--               · 목록·상세에 거절 사유 표시
--           - login.html: fetchMemberRecord SELECT 에 rejection_reason 포함 · 거절된 신청자에게 실제 거절 사유 +
--               비회원 게시판 공지(개인정보 마스킹) 안내 표시 (사유가 비어 있으면 기존 기본 안내)
--           - board.html: 비회원 게시판(min_grade='비회원') '공지' 글은 공개 읽기 정책(grade_boards_read)으로 그대로 노출
--       · 적용할 SQL(라이브 DB 적용 완료 — 재실행 불필요):
--           alter table public.member_requests add column if not exists rejection_reason text not null default '';
--           -- + public.reject_member_request(bigint, text, text) 생성 및 authenticated 실행 권한 부여

-- ----------------------------------------------------------------------------
-- 16) 게시글 복구 요청(40 P) · 관리자 보류(차감 포인트 절반 20 P 자동 복구) · 관리자 [보류] 버튼
--     2027-01-02 적용(운영 DB 적용 완료 — 재실행 안전) · 대상: grade_boards · voc · voc_comments
--     · 회원은 삭제한 글을 글마다 1회 무료 복구할 수 있고(restore_deleted_item),
--       2회부터(delete_count > 1 또는 restore_count >= 1)는 40 P를 차감하고 관리자에게 복구를 요청(request_item_restore)합니다.
--     · 대표 관리자는 admin.html '삭제 · 숨김 콘텐츠 복구'에서 [복구](restore_deleted_item) 또는
--       [보류](hold_restore_request)를 선택할 수 있습니다.
--     · [보류] 시 신청 시 차감됐던 포인트의 절반(40 P → 20 P)이 회원에게 자동 복구되며,
--       같은 건을 다시 보류(사유 수정)해도 절반 복구는 1건당 1회만 적용됩니다(restore_half_refunded_at 기준).
--     · 보류된 건은 회원 화면(board.html · mypage.html)에 '복구 보류' 배지 + 보류 사유 박스 +
--       '보류 시 절반(20 P) 자동 복구 완료' 안내가 표시됩니다.
-- ----------------------------------------------------------------------------

-- 16-1) 추가 컬럼 (운영 DB 적용 완료 · 재실행 안전)
alter table public.voc add column if not exists restore_requested_at timestamptz,
  add column if not exists restore_request_note text not null default '',
  add column if not exists restore_request_fee integer not null default 0,
  add column if not exists restore_request_status text not null default '',
  add column if not exists restore_hold_reason text not null default '',
  add column if not exists restore_hold_at timestamptz,
  add column if not exists restore_hold_by text not null default '',
  add column if not exists restore_refunded_points integer not null default 0,
  add column if not exists restore_half_refunded_at timestamptz;
alter table public.voc_comments add column if not exists restore_requested_at timestamptz,
  add column if not exists restore_request_note text not null default '',
  add column if not exists restore_request_fee integer not null default 0,
  add column if not exists restore_request_status text not null default '',
  add column if not exists restore_hold_reason text not null default '',
  add column if not exists restore_hold_at timestamptz,
  add column if not exists restore_hold_by text not null default '',
  add column if not exists restore_refunded_points integer not null default 0,
  add column if not exists restore_half_refunded_at timestamptz;
alter table public.grade_boards add column if not exists restore_requested_at timestamptz,
  add column if not exists restore_request_note text not null default '',
  add column if not exists restore_request_fee integer not null default 0,
  add column if not exists restore_request_status text not null default '',
  add column if not exists restore_hold_reason text not null default '',
  add column if not exists restore_hold_at timestamptz,
  add column if not exists restore_hold_by text not null default '',
  add column if not exists restore_refunded_points integer not null default 0,
  add column if not exists restore_half_refunded_at timestamptz;

-- 16-2) restore_request_status 허용값 체크 — '' / '요청됨' / '보류' / '복구됨'
alter table public.voc drop constraint if exists voc_restore_request_status_check;
alter table public.voc add constraint voc_restore_request_status_check
  check (restore_request_status in ('', '요청됨', '보류', '복구됨'));
alter table public.voc_comments drop constraint if exists voc_comments_restore_request_status_check;
alter table public.voc_comments add constraint voc_comments_restore_request_status_check
  check (restore_request_status in ('', '요청됨', '보류', '복구됨'));
alter table public.grade_boards drop constraint if exists grade_boards_restore_request_status_check;
alter table public.grade_boards add constraint grade_boards_restore_request_status_check
  check (restore_request_status in ('', '요청됨', '보류', '복구됨'));

-- 16-3) 회원 복구 요청 RPC — 2회째부터 40 P 차감 후 관리자에게 복구 요청
--       · 로그인한 본인(lower(author_email) = 로그인 이메일)만 호출 가능 (그 외 42501)
--       · 삭제된 항목(deleted_at is not null) · is_flagged_hidden 이면 거부
--       · 무료 복구 가능 상태(delete_count <= 1 and restore_count = 0)이면 차감 없이 무료 복구를 안내(ok:false, free_available:true)
--       · 이미 '요청됨' 또는 '보류'면 중복 차감 없이 already_requested:true 반환
--       · member_requests.points < 40 이면 P0001 '포인트가 부족합니다. (필요: 40 P)'
--       · 40 P 차감 + member_points 원장(delta -40, reason '[복구 요청] ' || 게시판명 || ' #' || id, admin_email '', actor_email 회원)
--       · restore_requested_at = now(), restore_request_note = 사유, restore_request_fee = 40, restore_request_status = '요청됨'
--       · 새 요청 시 restore_refunded_points = 0, restore_half_refunded_at = null 로 초기화(건당 1회 절반 복구 자격)
--       · 2027-01-02 대표 관리자 전 기능 0 P · 무제한: 대표 관리자는 본인·횟수·40 P 제한 없이 즉시 복구되며
--         (fee 0 · charged 0 · deleted_at null · restore_count +1 · restore_request_status '복구됨'/'')
--       · 반환: { ok, table, id, fee: 40, charged: 40, balance_after, restore_requested_at, restore_request_status: '요청됨', restore_request_note, message }
create or replace function public.request_item_restore(p_table text, p_id bigint, p_reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(coalesce(auth.jwt()->>'email',''));
  v_row record; v_label text; v_cur integer; v_bal integer;
  v_rest integer; v_status text;
  v_fee constant integer := 40;
  v_reason text := coalesce(nullif(btrim(coalesce(p_reason,'')),''), '');
  v_now timestamptz := now();
begin
  if v_email = '' then raise exception '로그인이 필요합니다.' using errcode = '42501'; end if;
  if p_table not in ('voc','voc_comments','grade_boards') then raise exception '지원하지 않는 게시판입니다.' using errcode = 'P0001'; end if;
  v_label := case p_table when 'voc' then '고객의 소리' when 'voc_comments' then '댓글' else '게시판 글' end;
  execute format('select id, author_email, deleted_at, deleted_by, delete_count, restore_count, is_flagged_hidden, restore_requested_at, restore_request_status from public.%I where id = $1 for update', p_table) into v_row using p_id;
  if v_row.id is null then raise exception '항목을 찾을 수 없습니다.' using errcode = 'P0001'; end if; /* EXECUTE 는 FOUND 미갱신 */
  /* 대표 관리자 — 0 P · 무제한 즉시 복구 */
  if v_email = 'helplus_kr@naver.com' then
    if v_row.deleted_at is null then raise exception '삭제된 항목만 복구 요청할 수 있습니다.' using errcode = 'P0001'; end if;
    v_rest := coalesce(v_row.restore_count,0) + 1;
    v_status := case when v_row.restore_requested_at is not null then '복구됨' else '' end;
    execute format('update public.%I set deleted_at = null, deleted_by = null, restore_count = $1, restore_request_status = $2, restore_hold_reason = $3, restore_hold_at = null, restore_hold_by = $4 where id = $5', p_table)
      using v_rest, v_status, '', '', p_id;
    return jsonb_build_object('ok', true, 'table', p_table, 'id', p_id, 'fee', 0, 'charged', 0, 'balance_after', null,
      'restored_by', 'admin', 'restore_count', v_rest, 'restore_request_status', v_status,
      'message', '대표 관리자는 40 P 차감 없이 즉시 복구됩니다. (0 P · 무제한)');
  end if;
  if lower(coalesce(v_row.author_email,'')) <> v_email then raise exception '본인이 작성한 내용만 복구 요청할 수 있습니다.' using errcode = '42501'; end if;
  if coalesce(v_row.is_flagged_hidden,false) then raise exception 'AI·허위성 정보로 감지된 내용은 복구 요청할 수 없습니다.' using errcode = 'P0001'; end if;
  if v_row.deleted_at is null then raise exception '삭제된 항목만 복구 요청할 수 있습니다.' using errcode = 'P0001'; end if;
  if coalesce(v_row.delete_count,0) <= 1 and coalesce(v_row.restore_count,0) = 0 then
    return jsonb_build_object('ok', false, 'free_available', true, 'charged', 0, 'table', p_table, 'id', p_id,
      'message', '무료 복구 1회가 남아 있어 포인트 차감 없이 [무료 복구 (1회)]로 복구할 수 있습니다.');
  end if;
  if coalesce(v_row.restore_request_status,'') in ('요청됨','보류') then
    return jsonb_build_object('ok', true, 'already_requested', true, 'charged', 0, 'table', p_table, 'id', p_id,
      'restore_request_status', v_row.restore_request_status,
      'message', case when v_row.restore_request_status = '보류' then '이미 관리자가 보류한 복구 요청입니다. (중복 차감 없음)' else '이미 복구 요청이 접수되어 관리자 확인 중입니다. (중복 차감 없음)' end);
  end if;
  select points into v_cur from public.member_requests where lower(email) = v_email for update;
  if not found then raise exception '회원 정보를 찾을 수 없습니다.' using errcode = 'P0001'; end if;
  if coalesce(v_cur,0) < v_fee then raise exception '포인트가 부족합니다. (필요: 40 P)' using errcode = 'P0001'; end if;
  v_bal := coalesce(v_cur,0) - v_fee;
  update public.member_requests set points = v_bal where lower(email) = v_email;
  insert into public.member_points(member_email, delta, balance_after, reason, admin_email, actor_email)
  values (v_email, -v_fee, v_bal, '[복구 요청] ' || v_label || ' #' || p_id, '', v_email);
  execute format('update public.%I set restore_requested_at = now(), restore_request_note = $1, restore_request_fee = $2, restore_request_status = $3, restore_hold_reason = $4, restore_hold_at = null, restore_hold_by = $5, restore_refunded_points = 0, restore_half_refunded_at = null where id = $6', p_table)
    using v_reason, v_fee, '요청됨', '', '', p_id;
  return jsonb_build_object('ok', true, 'table', p_table, 'id', p_id, 'fee', v_fee, 'charged', v_fee, 'balance_after', v_bal,
    'restore_requested_at', v_now, 'restore_request_status', '요청됨', 'restore_request_note', v_reason,
    'message', '관리자에게 복구 요청을 접수했습니다. ' || v_fee || ' P가 차감되었습니다.');
end; $$;
grant execute on function public.request_item_restore(text,bigint,text) to authenticated;

-- 16-4) 관리자 복구 요청 보류 RPC — 대표 관리자 전용 (42501)
--       · 대표 관리자가 [보류]를 누르면 restore_request_status = '보류', restore_hold_reason/at/by 저장
--       · restore_request_fee > 0 이고 아직 절반 복구되지 않았으면(restore_half_refunded_at is null and restore_refunded_points = 0)
--         → v_refund := floor(restore_request_fee / 2.0)::int (40 P → 20 P) 를 작성자 member_requests.points 에 자동 복구
--         → member_points 원장 INSERT (delta +v_refund, reason '[복구 요청 보류 50% 자동 복구] ' || 게시판명 || ' #' || id, admin_email/actor_email = 대표 관리자)
--         → restore_refunded_points = v_refund, restore_half_refunded_at = now() 기록
--       · 이미 절반 복구된 건을 다시 보류(사유 수정)해도 중복 복구하지 않음(already_refunded:true)
--       · 반환: { ok, table, id, restore_request_status: '보류', restore_hold_reason, refunded_points, balance_after, already_refunded }
create or replace function public.hold_restore_request(p_table text, p_id bigint, p_reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(coalesce(auth.jwt()->>'email',''));
  v_row record; v_label text; v_cur integer; v_refund integer := 0; v_bal integer := null;
  v_author text; v_already boolean := false; v_half_refunded boolean := false;
  v_reason text := btrim(coalesce(p_reason,''));
begin
  if v_email <> 'helplus_kr@naver.com' then raise exception '대표 관리자만 복구 요청을 보류할 수 있습니다.' using errcode = '42501'; end if;
  if p_table not in ('voc','voc_comments','grade_boards') then raise exception '지원하지 않는 게시판입니다.' using errcode = 'P0001'; end if;
  v_label := case p_table when 'voc' then '고객의 소리' when 'voc_comments' then '댓글' else '게시판 글' end;
  execute format('select id, author_email, deleted_at, restore_request_fee, restore_request_status, restore_refunded_points, restore_half_refunded_at from public.%I where id = $1 for update', p_table) into v_row using p_id;
  if v_row.id is null then raise exception '항목을 찾을 수 없습니다.' using errcode = 'P0001'; end if; /* EXECUTE 는 FOUND 미갱신 */
  if v_row.deleted_at is null then raise exception '삭제된 항목만 보류할 수 있습니다.' using errcode = 'P0001'; end if;
  v_half_refunded := (v_row.restore_half_refunded_at is not null) or (coalesce(v_row.restore_refunded_points,0) > 0);
  if coalesce(v_row.restore_request_fee,0) > 0 and not v_half_refunded then
    v_refund := floor(coalesce(v_row.restore_request_fee,0) / 2.0)::int;
    v_author := lower(coalesce(v_row.author_email,''));
    if v_refund > 0 and v_author <> '' then
      select points into v_cur from public.member_requests where lower(email) = v_author for update;
      if found then
        v_bal := coalesce(v_cur,0) + v_refund;
        update public.member_requests set points = v_bal where lower(email) = v_author;
        insert into public.member_points(member_email, delta, balance_after, reason, admin_email, actor_email)
        values (v_author, v_refund, v_bal, '[복구 요청 보류 50% 자동 복구] ' || v_label || ' #' || p_id, v_email, v_email);
        execute format('update public.%I set restore_refunded_points = $1, restore_half_refunded_at = now() where id = $2', p_table) using v_refund, p_id;
      else
        v_refund := 0;
      end if;
    else
      v_refund := 0;
    end if;
  elsif v_half_refunded then
    v_already := true;
  end if;
  execute format('update public.%I set restore_request_status = $1, restore_hold_reason = $2, restore_hold_at = now(), restore_hold_by = $3 where id = $4', p_table)
    using '보류', v_reason, v_email, p_id;
  return jsonb_build_object('ok', true, 'table', p_table, 'id', p_id, 'restore_request_status', '보류', 'restore_hold_reason', v_reason,
    'refunded_points', v_refund, 'balance_after', v_bal, 'already_refunded', v_already);
end; $$;
grant execute on function public.hold_restore_request(text,bigint,text) to authenticated;


-- ----------------------------------------------------------------------------
-- ============================================================================
-- 17) 모든 게시판 댓글·답글 기능 (2027-01-02)
--   · voc_comments: 답글(parent_id) · 관리자 댓글 여부(is_admin_reply) 추가
--   · grade_board_comments: 회원 게시판(grade_boards) 댓글·답글 테이블 신규
--   · 대표 관리자가 댓글·답글을 달면 is_admin_reply = true 로 저장되어
--     화면에 '관리자' 배지가 표시되고, notify-member-status(admin_reply) 메일로
--     원글/원댓글 작성자에게 발신전용 안내 메일이 발송됩니다.
--   · 재실행 안전(if not exists / drop policy if exists / create or replace)
-- ============================================================================

-- 17-1) voc_comments 추가 컬럼 + 인덱스
alter table public.voc_comments
  add column if not exists parent_id bigint references public.voc_comments(id) on delete cascade,
  add column if not exists is_admin_reply boolean not null default false;
create index if not exists voc_comments_voc_created_idx
  on public.voc_comments (voc_id, created_at asc);
create index if not exists voc_comments_parent_idx
  on public.voc_comments (parent_id);

-- 17-2) 회원 게시판 댓글·답글 테이블
create table if not exists public.grade_board_comments (
  id                bigint generated always as identity primary key,
  post_id           bigint not null references public.grade_boards(id) on delete cascade,
  parent_id         bigint references public.grade_board_comments(id) on delete cascade,
  author_name       text not null default '',
  author_email      text not null default '',
  body              text not null,
  is_admin_reply    boolean not null default false,
  published         boolean not null default true,
  deleted_at        timestamptz,
  deleted_by        text,
  is_flagged_hidden boolean not null default false,
  flagged_reason    text not null default '',
  flagged_at        timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz
);
create index if not exists grade_board_comments_post_created_idx
  on public.grade_board_comments (post_id, created_at asc);
create index if not exists grade_board_comments_parent_idx
  on public.grade_board_comments (parent_id);

-- 17-3) is_admin_reply 위조 방지 — 대표 관리자가 아닌 요청은 항상 false 로 고정
create or replace function public.enforce_comment_admin_flag()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if lower(coalesce(auth.jwt() ->> 'email', '')) <> 'helplus_kr@naver.com' then
    if tg_op = 'INSERT' then
      new.is_admin_reply := false;
    elsif tg_op = 'UPDATE' then
      new.is_admin_reply := old.is_admin_reply;
    end if;
  end if;
  return new;
end; $$;

drop trigger if exists voc_comments_enforce_admin_flag on public.voc_comments;
create trigger voc_comments_enforce_admin_flag
  before insert or update on public.voc_comments
  for each row execute function public.enforce_comment_admin_flag();
drop trigger if exists grade_board_comments_enforce_admin_flag on public.grade_board_comments;
create trigger grade_board_comments_enforce_admin_flag
  before insert or update on public.grade_board_comments
  for each row execute function public.enforce_comment_admin_flag();

-- 17-4) 회원 직접 UPDATE 보호 트리거 (삭제·숨김·공개·작성자 변경 차단 — 본문 수정만 허용)
drop trigger if exists grade_board_comments_guard_member_update on public.grade_board_comments;
create trigger grade_board_comments_guard_member_update
  before update on public.grade_board_comments
  for each row execute function public.guard_member_item_update();

-- 17-5) 답글 부모 검증 헬퍼 (같은 테이블을 RLS 정책 안에서 조회하면 재귀가 되므로 security definer 함수로 분리)
create or replace function public.voc_comment_parent_ok(p_parent_id bigint, p_voc_id bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select case when p_parent_id is null then true
    else exists (select 1 from public.voc_comments p where p.id = p_parent_id and p.voc_id = p_voc_id)
  end;
$$;
create or replace function public.grade_board_comment_parent_ok(p_parent_id bigint, p_post_id bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select case when p_parent_id is null then true
    else exists (select 1 from public.grade_board_comments p where p.id = p_parent_id and p.post_id = p_post_id)
  end;
$$;
grant execute on function public.voc_comment_parent_ok(bigint,bigint) to anon, authenticated;
grant execute on function public.grade_board_comment_parent_ok(bigint,bigint) to anon, authenticated;

-- voc_comments RLS 보강 — 공개 읽기(대표 관리자 포함)는 기존 정책 유지,
-- 답글(parent_id)이 같은 글의 댓글을 가리키도록 INSERT 시 검증
drop policy if exists "voc_comments_public_insert" on public.voc_comments;
create policy "voc_comments_public_insert"
  on public.voc_comments
  for insert
  to anon, authenticated
  with check (public.voc_comment_parent_ok(parent_id, voc_id));

-- 17-6) grade_board_comments RLS
alter table public.grade_board_comments enable row level security;

-- SELECT — 대표 관리자 전체 / 공개 댓글 중 내 등급이 열람할 수 있는 글의 댓글만
drop policy if exists "grade_board_comments_read" on public.grade_board_comments;
create policy "grade_board_comments_read"
  on public.grade_board_comments
  for select
  to public
  using (
    lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com'
    or (
      published = true
      and deleted_at is null
      and coalesce(is_flagged_hidden, false) = false
      and exists (
        select 1 from public.grade_boards g
        where g.id = grade_board_comments.post_id
          and g.published = true
          and g.deleted_at is null
          and coalesce(g.is_flagged_hidden, false) = false
          and public.grade_rank(g.min_grade) <= public.grade_rank(public.current_member_grade())
      )
    )
  );

-- INSERT — 승인된 회원(등급 rank >= 1) 이상, 본인 이메일로만, 열람 가능한 글에만
drop policy if exists "grade_board_comments_insert" on public.grade_board_comments;
create policy "grade_board_comments_insert"
  on public.grade_board_comments
  for insert
  to authenticated
  with check (
    public.grade_rank(public.current_member_grade()) >= 1
    and lower(author_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    and published = true
    and deleted_at is null
    and coalesce(is_flagged_hidden, false) = false
    and public.grade_board_comment_parent_ok(parent_id, post_id)
    and exists (
      select 1 from public.grade_boards g
      where g.id = grade_board_comments.post_id
        and g.published = true
        and g.deleted_at is null
        and coalesce(g.is_flagged_hidden, false) = false
        and public.grade_rank(g.min_grade) <= public.grade_rank(public.current_member_grade())
    )
  );

-- UPDATE — 본인 댓글만 (본문·수정시각), 공개 상태 유지
drop policy if exists "grade_board_comments_own_update" on public.grade_board_comments;
create policy "grade_board_comments_own_update"
  on public.grade_board_comments
  for update
  to authenticated
  using (
    lower(coalesce(author_email, '')) = lower(coalesce(auth.jwt() ->> 'email', ''))
    and coalesce(is_flagged_hidden, false) = false
    and deleted_at is null
  )
  with check (
    lower(coalesce(author_email, '')) = lower(coalesce(auth.jwt() ->> 'email', ''))
    and published = true
  );

-- DELETE — 본인 댓글만
drop policy if exists "grade_board_comments_own_delete" on public.grade_board_comments;
create policy "grade_board_comments_own_delete"
  on public.grade_board_comments
  for delete
  to authenticated
  using (lower(coalesce(author_email, '')) = lower(coalesce(auth.jwt() ->> 'email', '')));

-- 대표 관리자 전용 ALL
drop policy if exists "grade_board_comments_admin_all" on public.grade_board_comments;
create policy "grade_board_comments_admin_all"
  on public.grade_board_comments
  for all
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com');

-- 17-7) 권한
grant select on public.grade_board_comments to anon;
grant select, insert, update, delete on public.grade_board_comments to authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 18) 블로그 · 카페 · SNS 통합 게시물 (social_posts)
--   · 네이버 블로그 공개 RSS(data/naver-blog.json)를 제외한
--     인스타그램 · 카카오톡 채널 · 페이스북 · 스레드 · 카페 · 직접 게시 글을
--     대표 관리자가 직접 등록·수정·공개/비공개·삭제합니다.
--   · 공개 읽기는 published = true 인 행만, 쓰기는 대표 관리자만 허용합니다.
-- ----------------------------------------------------------------------------
create table if not exists public.social_posts (
  id           bigint generated always as identity primary key,
  source       text not null default 'direct',
  category     text not null default '카페',
  title        text not null,
  summary      text not null default '',
  body         text not null default '',
  url          text not null default '',
  image_url    text not null default '',
  author_name  text not null default 'KPSC',
  published    boolean not null default true,
  published_at timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz,
  constraint social_posts_source_check check (source in ('naver_blog', 'instagram', 'kakao_channel', 'facebook', 'threads', 'cafe', 'youtube', 'direct')),
  constraint social_posts_category_check check (category in ('블로그', '카페', '인스타', '공지', '자유'))
);

-- 이미 예전 제약으로 만들어져 있으면 새 출처 목록으로 교체합니다.
alter table public.social_posts drop constraint if exists social_posts_source_check;
alter table public.social_posts
  add constraint social_posts_source_check
  check (source in ('naver_blog', 'instagram', 'kakao_channel', 'facebook', 'threads', 'cafe', 'youtube', 'direct'));

alter table public.social_posts drop constraint if exists social_posts_category_check;
alter table public.social_posts
  add constraint social_posts_category_check
  check (category in ('블로그', '카페', '인스타', '공지', '자유'));

create index if not exists social_posts_published_at_idx
  on public.social_posts (published, published_at desc);
create index if not exists social_posts_source_idx
  on public.social_posts (source, published_at desc);

-- updated_at 자동 갱신 (행을 UPDATE 할 때마다 now())
create or replace function public.social_posts_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists social_posts_set_updated_at on public.social_posts;
create trigger social_posts_set_updated_at
  before update on public.social_posts
  for each row execute function public.social_posts_touch_updated_at();

alter table public.social_posts enable row level security;

-- SELECT — 공개(published = true) 글은 누구나, 비공개 글은 대표 관리자만
drop policy if exists "social_posts_public_read" on public.social_posts;
create policy "social_posts_public_read"
  on public.social_posts
  for select
  to anon, authenticated
  using (
    published = true
    or lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com'
  );

-- ALL (INSERT/UPDATE/DELETE) — 대표 관리자만
drop policy if exists "social_posts_admin_all" on public.social_posts;
create policy "social_posts_admin_all"
  on public.social_posts
  for all
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com');

-- 권한
grant select on public.social_posts to anon, authenticated;
grant insert, update, delete on public.social_posts to authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;

-- 최신순 조회 보조 인덱스
create index if not exists social_posts_created_at_idx on public.social_posts (created_at desc);

-- ----------------------------------------------------------------------------
-- 연결 확인용 (참고)
--   select * from public.notices order by date desc;
--   select * from public.inquiries order by created_at desc;
--   select * from public.voc order by created_at desc;
--   select * from public.voc_comments order by created_at desc;
--   select * from public.member_requests order by created_at desc;
--   select * from public.grade_boards order by created_at desc;
--   select * from public.grade_board_comments order by created_at desc;
--   select * from public.site_settings;
--   select * from public.member_points order by created_at desc limit 20;
--   select public.count_my_email_change_requests_this_month();  -- 로그인 사용자 토큰으로 호출
--   select * from public.social_posts order by published_at desc limit 20;
--   select * from public.false_report_logs order by created_at desc limit 20;
--   select public.is_email_suspended('test@example.org');  -- 익명 토큰으로 호출 가능
-- ----------------------------------------------------------------------------

-- ----------------------------------------------------------------------------
-- 19) 블로그 · 카페 · SNS 상세 모달 댓글·답글 (social_post_comments) — 2027-01-02
--   · 네이버 블로그 자동 수집 글(post_key 'naver_blog:{log_no}') ·
--     관리자 직접 게시(social_posts, post_key 'social:{id}') ·
--     홈페이지 업데이트 공지(post_key 'update:{short_sha}') 모두에 댓글·답글 가능
--   · 읽기는 누구나(공개), 쓰기는 로그인 회원(auth.uid() is not null) 이상,
--     is_admin_reply 는 대표 관리자(helplus_kr@naver.com)만 true (기존 enforce_comment_admin_flag 트리거 재사용)
--   · 재실행 안전(if not exists / create or replace / drop policy if exists)
-- ----------------------------------------------------------------------------
create table if not exists public.social_post_comments (
  id           bigint generated always as identity primary key,
  post_key     text not null,
  parent_id    bigint references public.social_post_comments(id) on delete cascade,
  author_id    uuid default auth.uid(),
  author_name  text not null default '',
  author_email text not null default '',
  is_admin_reply boolean not null default false,
  body         text not null,
  created_at   timestamptz not null default now()
);
create index if not exists social_post_comments_key_idx
  on public.social_post_comments (post_key, created_at asc, id asc);
create index if not exists social_post_comments_parent_idx
  on public.social_post_comments (parent_id);

-- 작성자 정보 서버 고정(이메일·uid·이름 위조 방지) + 수정 시 보존
create or replace function public.social_post_comments_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare em text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if tg_op = 'UPDATE' then
    new.id := old.id;
    new.post_key := old.post_key;
    new.parent_id := old.parent_id;
    new.author_id := old.author_id;
    new.author_email := old.author_email;
    new.author_name := old.author_name;
    new.created_at := old.created_at;
    new.is_admin_reply := old.is_admin_reply;
    return new;
  end if;
  new.author_id := auth.uid();
  new.author_email := em;
  -- 대표 관리자(helplus_kr@naver.com)가 쓰면 항상 관리자 배지, 아니면 항상 false (위조 방지)
  new.is_admin_reply := (em = 'helplus_kr@naver.com');
  if btrim(coalesce(new.author_name, '')) = '' then
    new.author_name := coalesce(nullif(btrim(auth.jwt() -> 'user_metadata' ->> 'name'), ''), nullif(split_part(em, '@', 1), ''), '회원');
  end if;
  return new;
end; $$;

drop trigger if exists social_post_comments_guard on public.social_post_comments;
create trigger social_post_comments_guard
  before insert or update on public.social_post_comments
  for each row execute function public.social_post_comments_guard();

-- is_admin_reply 위조 방지 (기존 enforce_comment_admin_flag 재사용)
drop trigger if exists social_post_comments_enforce_admin_flag on public.social_post_comments;
create trigger social_post_comments_enforce_admin_flag
  before insert or update on public.social_post_comments
  for each row execute function public.enforce_comment_admin_flag();

-- 답글 부모 검증 (같은 글의 댓글에만 답글)
create or replace function public.social_comment_parent_ok(p_parent_id bigint, p_post_key text)
returns boolean language sql stable security definer set search_path = public as $$
  select case when p_parent_id is null then true
    else exists (select 1 from public.social_post_comments p where p.id = p_parent_id and p.post_key = p_post_key)
  end;
$$;
grant execute on function public.social_comment_parent_ok(bigint,text) to anon, authenticated;

alter table public.social_post_comments enable row level security;

-- SELECT — 누구나 공개 조회
drop policy if exists "social_post_comments_public_read" on public.social_post_comments;
create policy "social_post_comments_public_read"
  on public.social_post_comments for select
  to anon, authenticated
  using (true);

-- INSERT — 로그인 회원(auth.uid() is not null), 본인 이메일로만, 같은 글의 댓글에만 답글
drop policy if exists "social_post_comments_member_insert" on public.social_post_comments;
create policy "social_post_comments_member_insert"
  on public.social_post_comments for insert
  to authenticated
  with check (
    auth.uid() is not null
    and lower(author_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    and public.social_comment_parent_ok(parent_id, post_key)
  );

-- UPDATE — 본인 또는 대표 관리자만
drop policy if exists "social_post_comments_own_update" on public.social_post_comments;
create policy "social_post_comments_own_update"
  on public.social_post_comments for update
  to authenticated
  using (author_id = auth.uid() or lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com')
  with check (author_id = auth.uid() or lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com');

-- DELETE — 본인 또는 대표 관리자만
drop policy if exists "social_post_comments_own_delete" on public.social_post_comments;
create policy "social_post_comments_own_delete"
  on public.social_post_comments for delete
  to authenticated
  using (author_id = auth.uid() or lower(coalesce(auth.jwt() ->> 'email', '')) = 'helplus_kr@naver.com');

grant select on public.social_post_comments to anon;
grant select, insert, update, delete on public.social_post_comments to authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;

-- 댓글 목록 RPC (이메일 미노출 + 본인 여부 is_mine)
create or replace function public.list_social_comments(p_post_key text)
returns table (
  id bigint, post_key text, parent_id bigint, author_name text,
  is_admin_reply boolean, body text, created_at timestamptz, is_mine boolean
)
language sql stable security definer set search_path = public as $$
  select c.id, c.post_key, c.parent_id, c.author_name, c.is_admin_reply, c.body, c.created_at,
         (coalesce(auth.jwt() ->> 'email', '') <> ''
          and lower(c.author_email) = lower(auth.jwt() ->> 'email')) as is_mine
  from public.social_post_comments c
  where c.post_key = p_post_key
  order by c.created_at asc, c.id asc;
$$;
grant execute on function public.list_social_comments(text) to anon, authenticated;

-- 글별 댓글 수 RPC (카드 하단 댓글 N 표시용)
create or replace function public.social_comment_counts()
returns table (post_key text, cnt bigint)
language sql stable security definer set search_path = public as $$
  select c.post_key, count(*)::bigint as cnt
  from public.social_post_comments c
  group by c.post_key;
$$;
grant execute on function public.social_comment_counts() to anon, authenticated;
