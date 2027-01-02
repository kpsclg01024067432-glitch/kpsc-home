#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""홈페이지 업데이트 이력 → data/updates.json (무료 · 시크릿 불필요)

- `git log` 에서 최근 업데이트 커밋을 읽어 사람이 읽기 좋은 한국어 공지로 정리합니다.
- 내부·자동 커밋(chore(blog):, chore(updates):, Merge, docs(sql):, fix(sql):, 미리보기 전용 등)은 제외합니다.
- 결과는 홈페이지 공지사항([업데이트 공지] 배지)과 블로그·카페·SNS 피드(홈페이지 업데이트)에
  자동으로 함께 표시됩니다.
- 사용: python3 scripts/sync_site_updates.py [--output data/updates.json] [--limit 20]
"""
from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import re
import subprocess
import sys

KST = _dt.timezone(_dt.timedelta(hours=9))
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 제목 머리말(첫 ':' 앞)에만 적용 — 내부 개발 용어로 시작하는 커밋
HEAD_EXCLUDE_PATTERNS = [
    re.compile(r"\bRPC\b|\bRLS\b|\bSQL\b|\bsw v\d|트리거\b|미리보기"),
]
# 커밋 제목 전체에 적용 — 테스트·디버그 성격의 커밋
ANY_EXCLUDE_PATTERNS = [
    re.compile(r"핸들러 내|변수명|버그 수정|esprima|중복 ID|test_exempt|미리보기에서도|미리보기.*예시"),
]

CONVENTIONAL_RE = re.compile(r"^(feat|fix|refactor|style|perf|test|build|ci|chore|docs)(\([^)]*\))?!?:\s*", re.I)


def _run_git(args: list[str]) -> str:
    out = subprocess.run(["git", "-C", REPO_ROOT] + args, capture_output=True, text=True, encoding="utf-8")
    if out.returncode != 0:
        raise RuntimeError((out.stderr or "").strip() or "git failed")
    return out.stdout


def read_commits(limit_scan: int = 300) -> list[dict]:
    sep_f, sep_r = "\x1f", "\x1e"
    # 레코드 구분자(%x1e)를 맨 앞에 두어, --name-only 파일 목록이 같은 레코드 안에 붙도록 합니다.
    fmt = sep_r + "@@%H" + sep_f + "%h" + sep_f + "%aI" + sep_f + "%s" + sep_f + "%b"
    raw = _run_git(["log", "-n", str(limit_scan), "--no-color", "--format=" + fmt, "--name-only"])
    commits = []
    for chunk in raw.split(sep_r):
        chunk = chunk.strip("\n")
        if not chunk.startswith("@@"):
            continue
        chunk = chunk[2:]
        parts = chunk.split(sep_f)
        if len(parts) < 5:
            continue
        full_sha, short_sha, iso, subject, body = parts[0].strip(), parts[1].strip(), parts[2].strip(), parts[3].strip(), parts[4].strip()
        # %b 뒤에 --name-only 파일 목록이 이어 붙으므로, 빈 줄 이후 첫 파일 줄들을 분리합니다.
        lines = body.split("\n")
        files = []
        msg_lines = []
        for ln in lines:
            s = ln.strip()
            if s and not msg_lines and re.match(r"^[\w./@\-]+\.(html|js|css|json|sql|py|yml|yaml|md|png|jpg|jpeg|svg|webp|txt|xml|webmanifest)$", s, re.I):
                files.append(s)
                continue
            if files and s:
                files.append(s)
                continue
            msg_lines.append(ln)
        msg_body = "\n".join(msg_lines).strip()
        commits.append({
            "sha": full_sha,
            "short_sha": short_sha,
            "iso": iso,
            "subject": subject,
            "body": msg_body,
            "files": files,
        })
    return commits


def is_excluded(subject: str) -> bool:
    s = (subject or "").strip()
    if not s:
        return True
    # 내부·자동 동기화·DB 문서/마이그레이션 전용·파일명으로 시작하는 개발자용 커밋
    hard = [
        re.compile(r"^chore[\(!]", re.I),
        re.compile(r"^merge\b", re.I),
        re.compile(r"^revert\b", re.I),
        re.compile(r"^docs\(sql\)", re.I),
        re.compile(r"^fix\(sql\)", re.I),
        re.compile(r"^supabase-schema\b", re.I),
        re.compile(r"^\S+\.html:\s*(?:.*)?미리보기"),
        re.compile(r"^미리보기\b"),
        re.compile(r"^[a-z][a-z0-9]+(?:-[a-z0-9]+)+:\s"),  # notify-member-status: …
        re.compile(r"^[\w./-]+\.(?:html|js|css|json|sql|py|yml|yaml)(?::|\s)", re.I),
        # GitHub 웹 편집기의 기본 커밋 메시지 (예: Create sync-site-updates.yml)
        re.compile(r"^(?:create|update|delete|add|edit|rename|remove|upload)\s+\S+\.(?:ya?ml|md|json|txt|py|js|html|css|sql)\b", re.I),
    ]
    if any(p.search(s) for p in hard):
        return True
    head = s.split(":", 1)[0] if ":" in s else s
    if any(p.search(head) for p in HEAD_EXCLUDE_PATTERNS):
        return True
    if any(p.search(s) for p in ANY_EXCLUDE_PATTERNS):
        return True
    return False


def _clean_text(s: str) -> str:
    s = re.sub(r"\s+", " ", s or "").strip()
    return s


def split_headline(subject: str) -> tuple[str, str]:
    """'제목: 세부 내용' 형태의 커밋 제목을 공지 제목/요약으로 나눕니다."""
    s = CONVENTIONAL_RE.sub("", _clean_text(subject))
    # 첫 ':' 앞이 너무 길지 않고(<= 46자) 뒤 내용이 있으면 제목/요약으로 분리
    m = re.match(r"^([^:]{4,46}?):\s+(.+)$", s)
    if m:
        return _tidy_head(m.group(1)), m.group(2).strip()
    if len(s) <= 60:
        return _tidy_head(s), s
    # 60자 초과: 앞 문장(구분자 ·, +, (, —) 기준으로 자르되 최소 16자
    cut = s
    for sep in [" · ", " + ", " (", " — ", " - ", ", "]:
        i = s.find(sep)
        if 16 <= i <= 64:
            cut = s[:i].strip()
            rest = s[i + len(sep):].strip(" ·+)—-,(")
            return _tidy_head(cut), (rest or s)
    return s[:58].rstrip() + "…", s


def _tidy_head(h: str) -> str:
    h = (h or "").strip()
    # 닫히지 않은 괄호는 잘라냅니다. 예: '… 워크플로 추가 (매시 15분' → '… 워크플로 추가'
    if h.count("(") > h.count(")"):
        h = h[: h.rfind("(")].strip()
    return h.rstrip("·-—,:(+ ").strip()


def to_kst(iso: str) -> _dt.datetime:
    d = _dt.datetime.fromisoformat(iso.replace("Z", "+00:00"))
    if d.tzinfo is None:
        d = d.replace(tzinfo=_dt.timezone.utc)
    return d.astimezone(KST)


def build_item(c: dict) -> dict:
    dt = to_kst(c["iso"])
    head, detail = split_headline(c["subject"])
    summary = _clean_text(detail)
    if len(summary) > 160:
        summary = summary[:159].rstrip() + "…"
    title = _clean_text(head)[:70]

    body_lines = [title]
    if summary and summary != title:
        body_lines.append("")
        body_lines.append(summary)
    if c.get("body"):
        extra = _clean_text(c["body"])
        if extra and extra not in summary:
            body_lines.append("")
            body_lines.append(c["body"].strip()[:1200])
    files = c.get("files") or []
    if files:
        shown = ", ".join(os.path.basename(f) for f in files[:8])
        more = " 외 %d개" % (len(files) - 8) if len(files) > 8 else ""
        body_lines.append("")
        body_lines.append("변경 파일: " + shown + more)
    body = "\n".join(body_lines).strip()

    sns_text = "🛠 KPSC공식통합홈페이지 업데이트\n%s\n%s\n\nhttps://helplus.kr" % (title, summary)
    if len(sns_text) > 280:
        sns_text = sns_text[:277].rstrip() + "…"

    return {
        "short_sha": c["short_sha"],
        "sha": c["sha"],
        "category": "공지",
        "kind": "site_update",
        "badge": "업데이트 공지",
        "title": title,
        "summary": summary,
        "body": body,
        "date": dt.strftime("%Y.%m.%d"),
        "pub_date": dt.isoformat(timespec="seconds"),
        "sns_text": sns_text,
        "files": files[:12],
    }


def build_payload(commits: list[dict], limit: int) -> list[dict]:
    items = []
    for c in commits:
        if is_excluded(c["subject"]):
            continue
        item = build_item(c)
        if not item["title"]:
            continue
        items.append(item)
        if len(items) >= limit:
            break
    return items


def load_existing(path: str) -> dict:
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--output", default=os.path.join(REPO_ROOT, "data", "updates.json"))
    ap.add_argument("--limit", type=int, default=20)
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args(argv)

    commits = read_commits()
    items = build_payload(commits, args.limit)
    if not items:
        print("업데이트 커밋이 없습니다. 기존 파일을 유지합니다.", file=sys.stderr)
        return 1

    existing = load_existing(args.output)
    old_items = existing.get("items") if isinstance(existing.get("items"), list) else None
    if old_items == items and not args.force:
        print("변경 없음: 업데이트 %d건 (파일 유지)" % len(items))
        return 0

    payload = {
        "source": "site_updates",
        "site": "https://helplus.kr",
        "generated_at": _dt.datetime.now(KST).isoformat(timespec="seconds"),
        "count": len(items),
        "items": items,
    }
    os.makedirs(os.path.dirname(args.output), exist_ok=True)
    tmp = args.output + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, args.output)
    print("저장 완료: %s (업데이트 %d건, %.1f KB)" % (args.output, len(items), os.path.getsize(args.output) / 1024.0))
    return 0


if __name__ == "__main__":
    sys.exit(main())
