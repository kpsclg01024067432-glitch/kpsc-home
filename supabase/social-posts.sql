-- ----------------------------------------------------------------------------
-- 18) 블로그 · 카페 · SNS 통합 게시물 (social_posts)
--   · 네이버 블로그 공개 RSS(data/naver-blog.json)를 제외한
--     인스타그램 · 카카오톡 채널 · 페이스북 · 스레드 · 카페 · 직접 게시 글을
--     대표 관리자가 직접 등록·수정·공개/비공개·삭제합니다.
--   · 공개 읽기는 published = true 인 행만, 쓰기는 대표 관리자만 허용합니다.
--   · supabase-schema.sql 의 같은 섹션과 동일한 내용입니다 (SQL Editor 실행용).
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
  constraint social_posts_source_check check (source in ('naver_blog', 'instagram', 'kakao_channel', 'facebook', 'threads', 'cafe', 'direct')),
  constraint social_posts_category_check check (category in ('블로그', '카페', '인스타', '공지', '자유'))
);

-- 이미 예전 제약으로 만들어져 있으면 새 출처 목록으로 교체합니다.
alter table public.social_posts drop constraint if exists social_posts_source_check;
alter table public.social_posts
  add constraint social_posts_source_check
  check (source in ('naver_blog', 'instagram', 'kakao_channel', 'facebook', 'threads', 'cafe', 'direct'));

alter table public.social_posts drop constraint if exists social_posts_category_check;
alter table public.social_posts
  add constraint social_posts_category_check
  check (category in ('블로그', '카페', '인스타', '공지', '자유'));

create index if not exists social_posts_published_at_idx
  on public.social_posts (published, published_at desc);
create index if not exists social_posts_source_idx
  on public.social_posts (source, published_at desc);
create index if not exists social_posts_created_at_idx
  on public.social_posts (created_at desc);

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
