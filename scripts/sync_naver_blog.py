#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""네이버 블로그 공개 RSS → data/naver-blog.json 동기화 (무료 · 시크릿 불필요)

- https://rss.blog.naver.com/helplus_kr.xml 을 읽어 최신 글 목록(최대 40건)을
  정적 JSON(data/naver-blog.json)으로 저장합니다.
- 글 목록이 이전과 같으면 파일을 다시 쓰지 않습니다(불필요한 커밋 방지).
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
import urllib.request
import xml.etree.ElementTree as ET

FEED_URL = "https://rss.blog.naver.com/helplus_kr.xml"
BLOG_ID = "helplus_kr"
BLOG_URL = "https://blog.naver.com/helplus_kr"
USER_AGENT = "KPSC-Home-BlogSync/1.0 (+https://helplus.kr)"

KST = _dt.timezone(_dt.timedelta(hours=9))
TAG_RE = re.compile(r"<[^>]+>")
IMG_RE = re.compile(r'<img[^>]+src=["\']([^"\']+)["\']', re.I)
WS_RE = re.compile(r"\s+")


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


def fetch(url: str = FEED_URL) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/rss+xml, application/xml;q=0.9, */*;q=0.8"})
    with urllib.request.urlopen(req, timeout=25) as r:
        return r.read()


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
    args = ap.parse_args(argv)

    xml_bytes = fetch(args.feed)
    items = parse_feed(xml_bytes, args.max)
    if not items:
        print("RSS에 글이 없습니다. 기존 파일을 유지합니다.", file=sys.stderr)
        return 1

    existing = load_existing(args.output)
    old_items = existing.get("items") if isinstance(existing.get("items"), list) else None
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
    print("저장 완료: %s (%d건, synced_at=%s)" % (args.output, len(items), payload["synced_at"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
