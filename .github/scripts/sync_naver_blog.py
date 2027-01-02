#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""네이버 블로그 공개 RSS + 모바일 뷰 → data/naver-blog.json 동기화 (무료 · 시크릿 불필요)

- https://rss.blog.naver.com/helplus_kr.xml 을 읽어 최신 글 목록(최대 40건)을 만듭니다.
- 각 글의 모바일 뷰(https://m.blog.naver.com/PostView.naver?blogId=helplus_kr&logNo=...)
  를 1건씩 순서대로(0.25초 간격) 가져와 **전체 본문(body — 문단 줄바꿈 유지)** 과
  **본문 이미지 목록(images)** 을 추출해 함께 저장합니다.
  · 이미 본문을 받아 둔 글(log_no·pub_date 동일)은 다시 요청하지 않고 기존 값을 재사용합니다.
  · 스크래핑이 막히거나 실패한 개별 글은 RSS summary로 안전하게 대체(fallback)합니다.
- 글 목록·본문이 이전과 같으면 파일을 다시 쓰지 않습니다(불필요한 커밋 방지).
- 사용: python3 scripts/sync_naver_blog.py [--output data/naver-blog.json] [--max 40] [--force]
"""
from __future__ import annotations

import argparse
import datetime as _dt
import email.utils
import html
import json
import os
import re
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET

FEED_URL = "https://rss.blog.naver.com/helplus_kr.xml"
BLOG_ID = "helplus_kr"
BLOG_URL = "https://blog.naver.com/helplus_kr"
MOBILE_VIEW_URL = "https://m.blog.naver.com/PostView.naver?blogId=%s&logNo=%s"
USER_AGENT = "KPSC-Home-BlogSync/1.0 (+https://helplus.kr)"
MOBILE_UA = (
    "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36"
)
FETCH_DELAY_SEC = 0.25
MAX_BODY_CHARS = 8000
MAX_IMAGES = 20
ZW_RE = re.compile(r"[\u200b\u200c\u200d\ufeff]")

KST = _dt.timezone(_dt.timedelta(hours=9))
TAG_RE = re.compile(r"<[^>]+>")
IMG_RE = re.compile(r"<img[^>]+src=[\"']([^\"']+)[\"']", re.I)
WS_RE = re.compile(r"\s+")

DIV_TAG_RE = re.compile(r"<(/?)div\b[^>]*>", re.I)
SCRIPT_RE = re.compile(r"<(script|style)\b[^>]*>.*?</\1>", re.I | re.S)
IMG_TAG_RE = re.compile(r"<img\b[^>]*>", re.I)


def _text(node, tag):
    el = node.find(tag)
    if el is None or el.text is None:
        return ""
    return el.text.strip()


def _plain(desc: str) -> str:
    s = TAG_RE.sub(" ", desc or "")
    s = html.unescape(s)
    return WS_RE.sub(" ", s).strip()


def _thumbnail(desc: str) -> str:
    m = IMG_RE.search(desc or "")
    if not m:
        return ""
    url = html.unescape(m.group(1)).strip()
    if url.startswith("//"):
        url = "https:" + url
    if url.startswith("http://"):
        url = "https://" + url[len("http://"):]
    return url if url.startswith("https://") else ""


def _iso_date(pub: str) -> str:
    pub = (pub or "").strip()
    if not pub:
        return ""
    try:
        d = email.utils.parsedate_to_datetime(pub)
        if d.tzinfo is None:
            d = d.replace(tzinfo=KST)
        return d.astimezone(KST).isoformat(timespec="seconds")
    except Exception:
        return pub


def _log_no(guid: str, link: str) -> str:
    for s in (guid, link):
        m = re.search(r"/(\d{6,})(?:[/?#]|$)", s or "")
        if m:
            return m.group(1)
    return ""


def parse_feed(xml_bytes: bytes, max_items: int = 40) -> list[dict]:
    root = ET.fromstring(xml_bytes)
    channel = root.find("channel")
    if channel is None:
        raise ValueError("RSS channel not found")
    items = []
    for it in channel.findall("item"):
        title = _plain(_text(it, "title"))
        raw_desc = _text(it, "description")
        link_raw = _text(it, "link")
        guid = _text(it, "guid")
        log_no = _log_no(guid, link_raw)
        link = ("https://blog.naver.com/%s/%s" % (BLOG_ID, log_no)) if log_no else re.sub(r"\?.*$", "", link_raw)
        summary = _plain(raw_desc)
        if len(summary) > 200:
            summary = summary[:199].rstrip() + "…"
        items.append({
            "title": title,
            "link": link,
            "log_no": log_no,
            "pub_date": _iso_date(_text(it, "pubDate")),
            "pub_date_raw": _text(it, "pubDate"),
            "summary": summary,
            "thumbnail": _thumbnail(raw_desc),
            "category": _plain(_text(it, "category")) or "블로그",
            "author": _text(it, "author") or BLOG_ID,
        })
        if len(items) >= max_items:
            break
    return items


# ---------------------------------------------------------------------------
# 모바일 뷰(PostView.naver) 본문 추출
# ---------------------------------------------------------------------------
def fetch(url: str = FEED_URL, mobile: bool = False) -> bytes:
    ua = MOBILE_UA if mobile else USER_AGENT
    accept = "*/*" if mobile else "application/rss+xml, application/xml;q=0.9, */*;q=0.8"
    req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept": accept, "Accept-Language": "ko-KR,ko;q=0.9"})
    with urllib.request.urlopen(req, timeout=25) as r:
        return r.read()


def _extract_container(page: str) -> str:
    """<div class="se-main-container"> … 짝이 맞는 </div> 까지 잘라냅니다."""
    m = re.search(r'<div[^>]+class="[^"]*\bse-main-container\b[^"]*"[^>]*>', page or "")
    if not m:
        return ""
    start = m.start()
    depth = 0
    for t in DIV_TAG_RE.finditer(page, start):
        if t.group(1) == "/":
            depth -= 1
            if depth == 0:
                return page[start:t.end()]
        else:
            depth += 1
    return page[start:start + 60000]


def _norm_img(url: str) -> str:
    u = html.unescape(url or "").strip()
    if u.startswith("//"):
        u = "https:" + u
    if u.startswith("http://"):
        u = "https://" + u[len("http://"):]
    return u if u.startswith("https://") else ""


def extract_body_and_images(page: str) -> tuple[str, list[str]]:
    """네이버 블로그 모바일 뷰 HTML → (본문 텍스트, 이미지 URL 목록)."""
    container = _extract_container(page)
    if not container:
        return "", []

    container = SCRIPT_RE.sub(" ", container)

    images: list[str] = []
    for tag in IMG_TAG_RE.findall(container):
        lazy = re.search(r'data-lazy-src="([^"]+)"', tag, re.I)
        src = re.search(r'\bsrc="([^"]+)"', tag, re.I)
        raw = (lazy.group(1) if lazy else (src.group(1) if src else ""))
        u = _norm_img(raw)
        if not u:
            continue
        if "type=w80_blur" in u and lazy:
            u = _norm_img(lazy.group(1))
        if re.search(r"(static\.naver\.net|blog\.naver\.com|blogimgs\.pstatic\.net.*(logo|emoticon))", u):
            continue
        if u in images:
            continue
        images.append(u)
        if len(images) >= MAX_IMAGES:
            break

    text = re.sub(r"<br\s*/?>", "\n", container, flags=re.I)
    text = re.sub(r"</(p|h[1-6]|div|li|blockquote|tr)\s*>", "\n", text, flags=re.I)
    text = TAG_RE.sub("", text)
    text = html.unescape(text)
    text = ZW_RE.sub("", text)
    lines = []
    for line in text.splitlines():
        ln = WS_RE.sub(" ", line).strip()
        if not ln:
            continue
        if lines and lines[-1] == ln:
            continue
        lines.append(ln)
    body = "\n".join(lines).strip()
    if len(body) > MAX_BODY_CHARS:
        body = body[: MAX_BODY_CHARS - 1].rstrip() + "…"
    return body, images


def fetch_post_body(log_no: str) -> tuple[str, list[str]]:
    if not log_no:
        return "", []
    url = MOBILE_VIEW_URL % (BLOG_ID, log_no)
    raw = fetch(url, mobile=True)
    page = raw.decode("utf-8", "ignore")
    return extract_body_and_images(page)


# ---------------------------------------------------------------------------
def load_existing(path: str) -> dict:
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def now_kst() -> str:
    return _dt.datetime.now(KST).isoformat(timespec="seconds")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--feed", default=FEED_URL)
    ap.add_argument("--output", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "naver-blog.json"))
    ap.add_argument("--max", type=int, default=40)
    ap.add_argument("--force", action="store_true", help="목록이 같아도 synced_at 갱신 후 다시 씀")
    ap.add_argument("--no-body", action="store_true", help="본문 수집을 건너뛰고 RSS 요약만 사용")
    args = ap.parse_args(argv)

    xml_bytes = fetch(args.feed)
    items = parse_feed(xml_bytes, args.max)
    if not items:
        print("RSS에 글이 없습니다. 기존 파일을 유지합니다.", file=sys.stderr)
        return 1

    existing = load_existing(args.output)
    old_items = existing.get("items") if isinstance(existing.get("items"), list) else None
    cached = {}
    for it in old_items or []:
        if isinstance(it, dict) and it.get("log_no") and it.get("body_source") in ("mobile", "mobile_images"):
            cached[(str(it.get("log_no")), str(it.get("pub_date") or ""))] = it

    fetched = 0
    failed = 0
    if not args.no_body:
        for idx, it in enumerate(items):
            key = (str(it.get("log_no") or ""), str(it.get("pub_date") or ""))
            prev = cached.get(key)
            if prev is not None:
                it["body"] = ZW_RE.sub("", prev.get("body") or "").replace("\n\n", "\n") or it.get("summary") or ""
                it["images"] = prev.get("images") if isinstance(prev.get("images"), list) else []
                it["body_source"] = prev.get("body_source") or "mobile"
                continue
            if fetched or failed:
                time.sleep(FETCH_DELAY_SEC)
            try:
                body, images = fetch_post_body(it.get("log_no") or "")
                if body or images:
                    # 사진만 있는 글은 본문 텍스트가 비므로 RSS 요약을 본문 자리에 둡니다.
                    it["body"] = body if len(body) >= 10 else (it.get("summary") or body or "")
                    it["images"] = images
                    it["body_source"] = "mobile" if body else "mobile_images"
                else:
                    raise ValueError("empty body")
                fetched += 1
            except Exception as e:  # noqa: BLE001 — 개별 글 실패는 요약으로 대체
                it["body"] = it.get("summary") or ""
                it["images"] = []
                it["body_source"] = "rss_fallback"
                failed += 1
                print("본문 수집 실패(요약으로 대체): %s — %s" % (it.get("log_no"), e), file=sys.stderr)
    else:
        for it in items:
            it.setdefault("body", it.get("summary") or "")
            it.setdefault("images", [])
            it.setdefault("body_source", "rss")

    if old_items == items and not args.force:
        print("변경 없음: %d건 (파일 유지)" % len(items))
        return 0

    payload = {
        "source": "naver_blog",
        "blog_id": BLOG_ID,
        "blog_url": BLOG_URL,
        "feed_url": args.feed,
        "synced_at": now_kst(),
        "count": len(items),
        "items": items,
    }
    os.makedirs(os.path.dirname(args.output), exist_ok=True)
    tmp = args.output + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, args.output)
    size_kb = os.path.getsize(args.output) / 1024.0
    print("저장 완료: %s (%d건, 본문 새로 수집 %d건 · 실패 대체 %d건, %.1f KB, synced_at=%s)" % (
        args.output, len(items), fetched, failed, size_kb, payload["synced_at"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
