#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""KPSC TU BE(@since.1231) 공개 유튜브 영상 → data/youtube.json 동기화 (무료 · 시크릿 불필요)

1) 먼저 유튜브 공개 RSS(Atom)를 읽습니다.
   https://www.youtube.com/feeds/videos.xml?channel_id=UC...
   → 최신 공개 영상 15건(video_id · title · url · thumbnail · published · summary)

2) RSS가 일시 오류(HTTP 503 등)로 실패하면 채널 HTML 페이지의 초기 데이터(ytInitialData)로
   안전하게 대체(fallback)합니다.
   - https://www.youtube.com/@since.1231/videos  (일반 영상 목록)
   - https://www.youtube.com/@since.1231/shorts  (숏츠 목록)
   - 각 영상의 정확한 게시일·설명은 유튜브 공개 웹 API(youtubei/v1/next)에서 확인합니다.
   - 대체 수집까지 모두 실패하면 기존 data/youtube.json 을 덮어쓰지 않고 그대로 둡니다.

- 영상 목록이 이전과 같으면 파일을 다시 쓰지 않습니다(불필요한 커밋 방지).
- 사용: python3 scripts/sync_youtube.py [--output data/youtube.json] [--max 15] [--force]
"""
from __future__ import annotations

import argparse
import datetime as _dt
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET

CHANNEL_HANDLE = "@since.1231"
CHANNEL_NAME = "KPSC TU BE"
CHANNEL_URL = "https://www.youtube.com/" + CHANNEL_HANDLE
CHANNEL_ID_FALLBACK = "UCbENA_unI6KZObiX6ET01Jg"
RSS_URL = "https://www.youtube.com/feeds/videos.xml?channel_id=%s"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/125.0 Safari/537.36"
)
DEFAULT_INNERTUBE_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8"
DEFAULT_INNERTUBE_VERSION = "2.20261222.00.00"

KST = _dt.timezone(_dt.timedelta(hours=9))
WS_RE = re.compile(r"\s+")
ZW_RE = re.compile(r"[\u200b\u200c\u200d\ufeff]")

ATOM_NS = "http://www.w3.org/2005/Atom"
YT_NS = "http://www.youtube.com/xml/schemas/2015"
MEDIA_NS = "http://search.yahoo.com/mrss/"


# ---------------------------------------------------------------------------
# 공통 도우미
# ---------------------------------------------------------------------------
def now_kst() -> str:
    return _dt.datetime.now(KST).isoformat(timespec="seconds")


def _clean(text: str, limit: int = 200) -> str:
    s = ZW_RE.sub("", html.unescape(str(text or "")))
    s = WS_RE.sub(" ", s).strip()
    if limit and len(s) > limit:
        s = s[: limit - 1].rstrip() + "…"
    return s


def _to_kst_iso(value: str) -> str:
    """ISO8601 문자열을 KST(+09:00) 초 단위로 정리합니다."""
    v = (value or "").strip()
    if not v:
        return ""
    try:
        d = _dt.datetime.fromisoformat(v.replace("Z", "+00:00"))
        if d.tzinfo is None:
            d = d.replace(tzinfo=_dt.timezone.utc)
        return d.astimezone(KST).isoformat(timespec="seconds")
    except Exception:
        return v


def http_get(url: str, accept: str = "*/*", timeout: int = 25, ua: str = USER_AGENT) -> bytes:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": ua,
            "Accept": accept,
            "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.6",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def load_existing(path: str) -> dict:
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


# ---------------------------------------------------------------------------
# 1) 채널 ID 확인
# ---------------------------------------------------------------------------
def resolve_channel_id() -> str:
    """@since.1231 채널 페이지에서 실제 UC… 채널 ID를 확인합니다(실패 시 확인해 둔 기본값)."""
    try:
        page = http_get(CHANNEL_URL, accept="text/html,application/xhtml+xml").decode("utf-8", "ignore")
        for pat in (
            r'<meta\s+itemprop="identifier"\s+content="(UC[\w-]{20,})"',
            r'"externalId":"(UC[\w-]{20,})"',
            r'"channelId":"(UC[\w-]{20,})"',
        ):
            m = re.search(pat, page)
            if m:
                return m.group(1)
    except Exception as e:  # noqa: BLE001
        print("채널 ID 확인 실패(기본값 사용): %s — %s" % (CHANNEL_ID_FALLBACK, e), file=sys.stderr)
    return CHANNEL_ID_FALLBACK


# ---------------------------------------------------------------------------
# 2) 공개 RSS (Atom) 파싱
# ---------------------------------------------------------------------------
def parse_rss(xml_bytes: bytes, max_items: int = 15) -> list[dict]:
    root = ET.fromstring(xml_bytes)
    if not root.tag.endswith("feed"):
        raise ValueError("Atom feed not found")
    items: list[dict] = []
    for e in root.findall("{%s}entry" % ATOM_NS):
        vid = (e.findtext("{%s}videoId" % YT_NS) or "").strip()
        if not vid:
            continue
        title = _clean(e.findtext("{%s}title" % ATOM_NS) or "", 200)
        link = ""
        for ln in e.findall("{%s}link" % ATOM_NS):
            if ln.get("rel") in (None, "alternate") and ln.get("href"):
                link = ln.get("href")
                break
        group = e.find("{%s}group" % MEDIA_NS)
        thumb = ""
        desc = ""
        if group is not None:
            t = group.find("{%s}thumbnail" % MEDIA_NS)
            if t is not None:
                thumb = t.get("url") or ""
            desc = group.findtext("{%s}description" % MEDIA_NS) or ""
        published = _to_kst_iso(e.findtext("{%s}published" % ATOM_NS) or "")
        items.append({
            "video_id": vid,
            "title": title or "(제목 없음)",
            "url": link or ("https://www.youtube.com/watch?v=" + vid),
            "thumbnail": thumb or ("https://i.ytimg.com/vi/%s/hqdefault.jpg" % vid),
            "published": published,
            "summary": _clean(desc, 200),
        })
        if len(items) >= max_items:
            break
    if not items:
        raise ValueError("RSS에 영상이 없습니다")
    return items


def fetch_rss(channel_id: str, max_items: int, attempts: int = 3) -> list[dict]:
    url = RSS_URL % channel_id
    last_err: Exception | None = None
    for i in range(attempts):
        try:
            raw = http_get(url, accept="application/atom+xml, application/xml;q=0.9, */*;q=0.8")
            if raw.lstrip()[:1] == b"<" and b"<feed" in raw[:2000]:
                return parse_rss(raw, max_items)
            raise ValueError("RSS 응답이 XML 피드가 아닙니다 (%d bytes)" % len(raw))
        except Exception as e:  # noqa: BLE001
            last_err = e
            if i + 1 < attempts:
                time.sleep(2 + i)
    raise RuntimeError("YouTube RSS 실패: %s" % last_err)


# ---------------------------------------------------------------------------
# 3) HTML 채널 페이지 fallback (ytInitialData + youtubei/v1/next)
# ---------------------------------------------------------------------------
def extract_yt_initial(page: str) -> dict:
    m = re.search(r"var\s+ytInitialData\s*=\s*(\{.*?\})\s*;\s*</script>", page, re.S)
    if not m:
        raise ValueError("ytInitialData not found")
    return json.loads(m.group(1))


def _walk(obj, key: str, out: list) -> None:
    if isinstance(obj, dict):
        if key in obj:
            out.append(obj[key])
        for v in obj.values():
            _walk(v, key, out)
    elif isinstance(obj, list):
        for v in obj:
            _walk(v, key, out)


def parse_videos_tab(data: dict) -> list[dict]:
    """일반 영상 탭(richItemRenderer > lockupViewModel) → 최신순 목록."""
    found: list = []
    _walk(data, "richItemRenderer", found)
    out: list[dict] = []
    seen = set()
    for it in found:
        try:
            lv = it["content"]["lockupViewModel"]
            vid = lv.get("contentId") or ""
            if not re.fullmatch(r"[\w-]{11}", vid or "") or vid in seen:
                continue
            md = lv["metadata"]["lockupMetadataViewModel"]
            title = _clean(md.get("title", {}).get("content") or "", 200)
            rel = ""
            for row in md.get("metadata", {}).get("contentMetadataViewModel", {}).get("metadataRows", []):
                for part in row.get("metadataParts", []):
                    txt = (part.get("text", {}) or {}).get("content") or ""
                    if "ago" in txt or "전" in txt:
                        rel = txt
            seen.add(vid)
            out.append({"video_id": vid, "title": title or "(제목 없음)", "kind": "video", "relative": rel})
        except Exception:  # noqa: BLE001
            continue
    return out


def parse_shorts_tab(data: dict) -> list[dict]:
    """숏츠 탭(shortsLockupViewModel) → 최신순 목록."""
    found: list = []
    _walk(data, "shortsLockupViewModel", found)
    out: list[dict] = []
    seen = set()
    for s in found:
        try:
            on_tap = s.get("onTap", {})
            cmd = on_tap.get("innertubeCommand") or on_tap.get("innerTubeCommand") or {}
            vid = (cmd.get("reelWatchEndpoint", {}) or {}).get("videoId") or ""
            if not re.fullmatch(r"[\w-]{11}", vid or "") or vid in seen:
                continue
            title = _clean(((s.get("overlayMetadata", {}) or {}).get("primaryText", {}) or {}).get("content") or "", 200)
            if not title:
                acc = s.get("accessibilityText") or ""
                title = _clean(re.sub(r",\s*[^,]*views?.*$", "", acc), 200)
            seen.add(vid)
            out.append({"video_id": vid, "title": title or "(제목 없음)", "kind": "short", "relative": ""})
        except Exception:  # noqa: BLE001
            continue
    return out


def _innertube_config(channel_page: str) -> tuple[str, str]:
    key = DEFAULT_INNERTUBE_KEY
    ver = DEFAULT_INNERTUBE_VERSION
    m = re.search(r'"INNERTUBE_API_KEY":"([\w-]+)"', channel_page or "")
    if m:
        key = m.group(1)
    m = re.search(r'"INNERTUBE_CLIENT_VERSION":"([\d.]+)"', channel_page or "")
    if m:
        ver = m.group(1)
    return key, ver


def innertube_next(video_id: str, key: str, client_version: str) -> dict:
    """공개 youtubei/v1/next 응답에서 게시일(dateText)·설명을 꺼냅니다."""
    body = json.dumps({
        "context": {"client": {"clientName": "WEB", "clientVersion": client_version, "hl": "ko", "gl": "KR"}},
        "videoId": video_id,
    }).encode("utf-8")
    req = urllib.request.Request(
        "https://www.youtube.com/youtubei/v1/next?key=%s&prettyPrint=false" % key,
        data=body,
        headers={
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
            "Accept-Language": "ko-KR,ko;q=0.9",
            "Origin": "https://www.youtube.com",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=25) as r:
        data = json.loads(r.read().decode("utf-8", "ignore"))
    date_text = ""
    desc = ""
    found: list = []
    _walk(data, "dateText", found)
    for d in found:
        t = (d or {}).get("simpleText") or ""
        if t:
            date_text = t
            break
    found = []
    _walk(data, "attributedDescription", found)
    for d in found:
        c = (d or {}).get("content") or ""
        if c:
            desc = c
            break
    return {"date_text": date_text, "description": desc}


def _parse_date_text(text: str) -> str:
    """'2026. 10. 10.' / '2026. 10. 10. 오후 3:00' 같은 표시용 날짜 → KST ISO."""
    m = re.search(r"(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.", text or "")
    if not m:
        return ""
    try:
        d = _dt.datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)), 12, 0, tzinfo=KST)
        return d.isoformat(timespec="seconds")
    except Exception:
        return ""


def _parse_relative(text: str) -> str:
    """'2mo ago' / '7 months ago' / '3개월 전' → 근사 KST ISO(실패 시 빈 값)."""
    t = (text or "").strip().lower()
    m = re.search(r"(\d+)\s*(s|sec|second|m|min|minute|h|hour|d|day|w|week|mo|month|y|year)s?\s*ago", t)
    if m:
        n = int(m.group(1))
        unit = m.group(2)
    else:
        m = re.search(r"(\d+)\s*(초|분|시간|일|주|개월|달|년)\s*전", t)
        if not m:
            return ""
        n = int(m.group(1))
        unit = {"초": "s", "분": "min", "시간": "h", "일": "d", "주": "w", "개월": "mo", "달": "mo", "년": "y"}[m.group(2)]
    now = _dt.datetime.now(KST)
    if unit in ("s", "sec", "second"):
        d = now - _dt.timedelta(seconds=n)
    elif unit in ("m", "min", "minute"):
        d = now - _dt.timedelta(minutes=n)
    elif unit in ("h", "hour"):
        d = now - _dt.timedelta(hours=n)
    elif unit in ("d", "day"):
        d = now - _dt.timedelta(days=n)
    elif unit in ("w", "week"):
        d = now - _dt.timedelta(weeks=n)
    elif unit in ("mo", "month"):
        d = now - _dt.timedelta(days=30 * n)
    else:
        d = now - _dt.timedelta(days=365 * n)
    return d.replace(microsecond=0).isoformat(timespec="seconds")


def fetch_html_fallback(max_items: int, existing_items: list | None = None) -> list[dict]:
    prev = {}
    for it in existing_items or []:
        if isinstance(it, dict) and it.get("video_id"):
            prev[str(it.get("video_id"))] = it
    home_html = http_get(CHANNEL_URL, accept="text/html,application/xhtml+xml").decode("utf-8", "ignore")
    key, ver = _innertube_config(home_html)

    videos: list[dict] = []
    shorts: list[dict] = []
    try:
        page = http_get(CHANNEL_URL + "/videos", accept="text/html,application/xhtml+xml").decode("utf-8", "ignore")
        videos = parse_videos_tab(extract_yt_initial(page))
    except Exception as e:  # noqa: BLE001
        print("유튜브 /videos 목록 실패: %s" % e, file=sys.stderr)
    try:
        page = http_get(CHANNEL_URL + "/shorts", accept="text/html,application/xhtml+xml").decode("utf-8", "ignore")
        shorts = parse_shorts_tab(extract_yt_initial(page))
    except Exception as e:  # noqa: BLE001
        print("유튜브 /shorts 목록 실패: %s" % e, file=sys.stderr)

    if not videos and not shorts:
        raise RuntimeError("채널 HTML에서 영상 목록을 찾지 못했습니다")

    # 각 목록의 최신 max_items 건씩 후보로 삼아 정확한 게시일·설명을 확인합니다.
    candidates = videos[:max_items] + shorts[:max_items]
    seen = set()
    enriched: list[dict] = []
    calls = 0
    for c in candidates:
        vid = c["video_id"]
        if vid in seen:
            continue
        seen.add(vid)
        c = dict(c)
        try:
            if calls:
                time.sleep(0.25)
            calls += 1
            meta = innertube_next(vid, key, ver)
            iso = _parse_date_text(meta.get("date_text") or "")
            if iso:
                c["published"] = iso
            c["summary"] = _clean(meta.get("description") or "", 200)
        except Exception as e:  # noqa: BLE001
            print("게시일 확인 실패(%s): %s" % (vid, e), file=sys.stderr)
            c.setdefault("summary", "")
        if not c.get("published") and c.get("relative"):
            c["published"] = _parse_relative(c["relative"])
        old = prev.get(vid) or {}
        if not c.get("published") and old.get("published"):
            c["published"] = old.get("published")
        if not c.get("summary") and old.get("summary"):
            c["summary"] = old.get("summary")
        c.pop("relative", None)
        enriched.append(c)

    if not [c for c in enriched if c.get("published")]:
        raise RuntimeError("게시일을 하나도 확인하지 못했습니다(기존 파일 유지)")

    # 게시일 최신순 정렬 (날짜를 못 구한 항목은 목록 순서를 유지한 채 뒤로)
    order = {c["video_id"]: i for i, c in enumerate(enriched)}
    enriched.sort(key=lambda x: (x.get("published") or "", -order[x["video_id"]]), reverse=True)
    items: list[dict] = []
    for c in enriched[:max_items]:
        vid = c["video_id"]
        url = ("https://www.youtube.com/shorts/" + vid) if c.get("kind") == "short" else ("https://www.youtube.com/watch?v=" + vid)
        items.append({
            "video_id": vid,
            "title": c.get("title") or "(제목 없음)",
            "url": url,
            "thumbnail": "https://i.ytimg.com/vi/%s/hqdefault.jpg" % vid,
            "published": c.get("published") or "",
            "summary": c.get("summary") or "",
            "kind": c.get("kind") or "video",
        })
    return items


# ---------------------------------------------------------------------------
def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--output", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "youtube.json"))
    ap.add_argument("--max", type=int, default=15)
    ap.add_argument("--channel-id", default="")
    ap.add_argument("--force", action="store_true", help="목록이 같아도 synced_at 갱신 후 다시 씀")
    ap.add_argument("--source", choices=["auto", "rss", "html"], default="auto", help="수집 경로 강제(테스트용)")
    args = ap.parse_args(argv)

    channel_id = args.channel_id or resolve_channel_id()
    existing = load_existing(args.output)
    old_items = existing.get("items") if isinstance(existing.get("items"), list) else None
    items: list[dict] | None = None
    method = ""
    rss_error = ""
    if args.source in ("auto", "rss"):
        try:
            items = fetch_rss(channel_id, args.max)
            method = "rss"
        except Exception as e:  # noqa: BLE001
            rss_error = str(e)
            print("RSS 수집 실패 → HTML 채널 페이지로 대체합니다: %s" % e, file=sys.stderr)
    if items is None and args.source in ("auto", "html"):
        try:
            items = fetch_html_fallback(args.max, old_items)
            method = "html_fallback"
        except Exception as e:  # noqa: BLE001
            print("HTML 대체 수집도 실패했습니다: %s" % e, file=sys.stderr)

    if not items:
        if old_items:
            print("수집 실패 — 기존 %s(%d건)을 그대로 유지합니다." % (args.output, len(old_items)), file=sys.stderr)
        else:
            print("수집 실패 — 저장할 데이터가 없습니다.", file=sys.stderr)
        return 1

    norm_old = None
    if old_items is not None:
        norm_old = [{k: it.get(k) for k in ("video_id", "title", "url", "thumbnail", "published", "summary", "kind")} for it in old_items if isinstance(it, dict)]
    if norm_old == items and not args.force:
        print("변경 없음: %d건 (파일 유지, 수집=%s)" % (len(items), method))
        return 0

    payload = {
        "source": "youtube",
        "channel_name": CHANNEL_NAME,
        "channel_handle": CHANNEL_HANDLE,
        "channel_id": channel_id,
        "channel_url": CHANNEL_URL,
        "feed_url": RSS_URL % channel_id,
        "collect_method": method,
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
    print("저장 완료: %s (%d건, 수집=%s, synced_at=%s)" % (args.output, len(items), method, payload["synced_at"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
