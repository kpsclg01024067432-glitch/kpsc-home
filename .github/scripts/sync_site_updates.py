#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""홈페이지 업데이트 이력 → data/updates.json (무료 · 시크릿 불필요)

- `git log` 에서 최근 업데이트 커밋을 읽어 **누구나 이해하기 쉬운 한국어 공지**로 정리합니다.
- 내부·자동 커밋(chore/ci/docs 등), 임시 프로브 파일, 워크플로·문서·DB 전용 커밋,
  사소한 내부 유지보수 커밋은 공지 대상에서 제외합니다.
- 파일명·개발 용어(sw v21, RPC, RLS, Edge Function, schema, localStorage, manifest,
  workflow, cron, git 등)·개인 이메일은 공지에 남기지 않고 쉬운 한국어로 바꾸거나 지웁니다.
- 결과는 홈페이지 공지사항([업데이트 공지] 배지)과 블로그·카페·SNS 피드(홈페이지 업데이트)에
  자동으로 함께 표시되며, `sns_text` 는 외부 SNS에 바로 붙여넣을 수 있는 문구입니다.
- `terms.html` 또는 `privacy.html` 이 바뀐 커밋은 **약관·개인정보처리방침 개정 공지**
  (`kind: "policy_change"`, `badge: "약관·방침 개정"`, `category: "공지"`)로 자동 분류하고,
  개정된 원문 링크와 개선·문의(`#voc`) 링크를 본문·`sns_text`에 자동으로 넣습니다.
- 사용: python3 scripts/sync_site_updates.py [--output data/updates.json] [--limit 20] [--force]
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

# ---------------------------------------------------------------------------
# 1) 직접 다듬은 '쉬운 한국어' 업데이트 공지 (key = 커밋 short sha)
#    - 최신순으로 git log 에 나타난 순서를 그대로 따릅니다.
#    - title/summary/body 는 일반 방문자가 읽는 공지 문구이므로 파일명·개발 용어·
#      개인 이메일을 넣지 않습니다.
# ---------------------------------------------------------------------------
EASY_NOTICES: dict[str, dict[str, str]] = {
    "a7d8c65": {
        "title": "대표 관리자는 모든 수정이 무료이고 포인트가 자동으로 줄어들지 않게 했어요",
        "summary": "대표 관리자는 정보 수정과 복구 요청을 할 때 포인트가 차감되지 않고 횟수 제한도 없어요.",
        "body": "대표 관리자는 앞으로 모든 정보를 바꿀 때 포인트가 차감되지 않아요.\n\n기본 정보 변경, 1:1 문의 수정, 삭제한 글 복구, 이메일 변경을 모두 차감 없이 무료로 할 수 있고 횟수 제한도 없습니다.\n\n매월 말일에 포인트가 자동으로 줄어드는 소멸 차감도 대표 관리자에게는 적용되지 않고, 이미 충전된 포인트도 0으로 정리했어요.\n\n궁금한 점은 고객의 소리로 편하게 남겨 주세요.",
    },
    "a489493": {
        "title": "관리자 배지 이름이 마스터관리자 등급으로 바뀌었어요",
        "summary": "맨 위에 있는 관리자 등급 배지 이름이 관리자에서 마스터관리자 등급으로 바뀌었어요.",
        "body": "홈페이지 맨 위에 보이는 관리자 등급 배지 이름이 \'관리자\'에서 \'마스터관리자 등급\'으로 바뀌었어요.\n\n등급 배지는 로그인한 회원님 등급을 알려 주는 작은 이름표예요. 배지 이름만 바뀌었고, 회원님 등급과 이용할 수 있는 게시판은 그대로입니다. 관리자 화면과 마이페이지, 게시판에서도 같은 이름으로 보입니다.",
    },
    "1069e92": {
        "title": "관리자만 홈페이지에서 바로 새 공지를 쓸 수 있어요",
        "summary": "관리자가 관리자 화면에 들어가지 않아도 홈페이지 공지사항에서 새 공지를 쓰고, 회원님께 메일도 바로 보낼 수 있어요.",
        "body": "이제 관리자는 관리자 화면에 따로 들어가지 않아도 홈페이지 공지사항에서 새 공지를 쓸 수 있어요.\n\n새 공지를 쓰면 공지사항에 바로 올라가고, 원하시면 승인된 회원님께 새 공지 메일도 자동으로 보내 드립니다. 이 글쓰기 버튼은 관리자 계정으로 로그인했을 때만 보입니다.",
    },
    "251bd41": {
        "title": "공지 글을 누르면 더 자세히 볼 수 있고, 유튜브도 홈페이지 안에서 바로 볼 수 있어요",
        "summary": "공지 글을 누르면 핵심 요약과 날짜를 먼저 보고, 유튜브 영상은 유튜브로 나가지 않고 홈페이지 안에서 바로 볼 수 있어요.",
        "body": "공지사항에서 공지 글을 누르면 먼저 핵심 내용을 짧게 요약해 보여 주고, 구분과 등록일도 함께 알려 드려요. 본문은 문단별로 나누어 읽기 쉽게 보여 줍니다.\n\n유튜브 영상은 이제 유튜브로 넘어가지 않고 홈페이지 안에서 바로 재생해서 볼 수 있어요. 새 공지가 올라오면 회원님께 자동으로 메일도 보내 드립니다.",
    },
    "c5257cc": {
        "title": "새 공지는 공지사항 게시판에서만 볼 수 있어요",
        "summary": "새 공지와 관리자가 직접 쓴 공지는 따로 모은 첫 화면 대신 공지사항 게시판에서만 볼 수 있어요.",
        "body": "새 공지와 관리자가 직접 쓴 공지는 공지사항 게시판에서만 볼 수 있게 정리했어요.\n\n홈페이지 첫 화면에 따로 모아 보여 주던 새 소식은 없앴지만, 공지사항 게시판에서는 그대로 볼 수 있습니다. 새 공지가 올라오면 회원님께 자동으로 메일도 보내 드립니다.",
    },
    "e1a1865": {
        "title": "홈페이지 화면이 깨져 보이던 문제를 바로잡았어요",
        "summary": "첫 화면에 글자 모양 코드가 그대로 보이던 문제를 고쳐서 화면이 정상으로 보입니다.",
        "body": "홈페이지 첫 화면에서 글자 모양을 정하는 코드가 화면에 그대로 보이던 문제를 바로잡았어요.\n\n이제 화면이 정상으로 보이고, 새 소식 카드도 제대로 보입니다. 휴대폰에 설치한 홈페이지 앱에서도 같은 모습으로 보입니다.",
    },
    "75ba8e4": {
        "title": "관리자가 새 공지를 올리면 회원님께 메일로 알려 드려요",
        "summary": "관리자가 새 공지를 올릴 때 원하시면 승인된 회원님께 새 공지 메일을 자동으로 보내 드려요.",
        "body": "관리자가 새 공지를 올리면 회원님께 메일로 알려 드리는 기능이 생겼어요.\n\n새 공지를 처음 올릴 때만 메일을 보내고, 공지를 고쳐서 다시 저장할 때는 메일을 다시 보내지 않습니다. 메일에는 공지 제목과 내용, 공지사항 바로가기 주소가 들어 있습니다.",
    },
    "235e25d": {
        "title": "관리자가 새 공지를 올리면 회원님께 메일로 알려 드려요",
        "summary": "관리자가 새 공지를 올릴 때 원하시면 승인된 회원님께 새 공지 메일을 자동으로 보내 드려요.",
        "body": "관리자가 새 공지를 올리면 회원님께 메일로 알려 드리는 기능이 생겼어요.\n\n새 공지를 처음 올릴 때만 메일을 보내고, 공지를 고쳐서 다시 저장할 때는 메일을 다시 보내지 않습니다. 메일에는 공지 제목과 내용, 공지사항 바로가기 주소가 들어 있습니다.",
    },
    "da5ad5b": {
        "title": "관리자가 새 공지를 올리면 회원님께 메일로 알려 드려요",
        "summary": "관리자가 새 공지를 올릴 때 원하시면 승인된 회원님께 새 공지 메일을 자동으로 보내 드려요.",
        "body": "관리자가 새 공지를 올리면 회원님께 메일로 알려 드리는 기능이 생겼어요.\n\n새 공지를 처음 올릴 때만 메일을 보내고, 공지를 고쳐서 다시 저장할 때는 메일을 다시 보내지 않습니다. 메일에는 공지 제목과 내용, 공지사항 바로가기 주소가 들어 있습니다.",
    },
    "b753b20": {
        "title": "업데이트 공지에서 바로 개선 제안을 남길 수 있어요",
        "summary": "업데이트 공지마다 그 공지를 열어 보고 개선할 점을 제안하는 링크가 자동으로 연결돼요.",
        "body": "업데이트 공지마다 그 공지를 바로 열어 보고 개선할 점을 제안할 수 있는 링크가 연결됐어요.\n\n업데이트 안내 메일에서 '이 업데이트 공지 자세히 보기'를 누르면 그 공지가 홈페이지에서 바로 열리고, '이 업데이트 개선 제안하기'를 누르면 고객의 소리 작성 창에 제목이 자동으로 채워집니다. 홈페이지의 업데이트 공지 상세 화면에도 💡 이 업데이트 개선 제안하기 버튼이 생겼어요.",
    },
    "4c4b724": {
        "title": "허위 작성 안내가 더 이해하기 쉬워졌어요",
        "summary": "안내 메일의 이유를 어려운 영문 대신 쉬운 한국어로 알려 드려요.",
        "body": "허위 작성으로 안내 메일을 받을 때, 어려운 영문 대신 쉬운 한국어로 이유를 알려 드려요.\n\n어떤 부분이 문제였는지 한눈에 알아볼 수 있고, 안내 내용도 더 정확하게 전해 드립니다.",
    },
    "461a640": {
        "title": "마이페이지 알림을 하나씩 읽음 처리할 수 있어요",
        "summary": "알림 하나를 눌러도 다른 알림은 그대로 남아 있어요.",
        "body": "마이페이지의 🔔 내 알림에서 알림 하나를 누르면 그 알림만 읽음으로 바뀌어요.\n\n안 읽은 알림은 그대로 남아 있어 하나씩 확인할 수 있고, '모두 읽음'을 누르면 한 번에 정리됩니다.",
    },
    "4c63c2b": {
        "title": "마이페이지 위쪽에 🔔 내 알림이 새로 생겼어요",
        "summary": "포인트 소멸 예정, 새 소식, 내 문의 답변, 징계 내역을 한곳에서 확인하세요.",
        "body": "마이페이지 위쪽에 🔔 내 알림 카드가 새로 생겼어요.\n\n포인트 소멸 예정, 홈페이지 새 소식과 공지, 내 1:1 문의 답변, 징계 내역처럼 중요한 소식을 한곳에서 볼 수 있어요. 안 읽은 알림이 있으면 개수도 함께 알려 드립니다.",
    },
    "c46316b": {
        "title": "징계 안내 메일을 더 알아보기 쉽게 바꿨어요",
        "summary": "징계 위치를 쉬운 한국어 이름과 번호, 바로가기 링크로 알려 드려요.",
        "body": "징계 관련 안내 메일에서 징계 위치를 쉬운 한국어 이름과 번호로 보여 드리고, 바로 확인할 수 있는 링크도 함께 넣었어요.\n\n회원님과 관리자 모두 어디에 안내된 내용인지 쉽게 찾아볼 수 있습니다.",
    },
    "9d9db7e": {
        "title": "문의처 이메일을 용도에 맞게 세 가지로 나눴어요",
        "summary": "홈페이지·SNS 문의, 일반 문의, 발신전용 이메일을 각각 안내해 드려요.",
        "body": "문의처 이메일을 용도에 맞게 세 가지로 나눴어요.\n\n홈페이지·SNS 문의는 4534q@kakao.com, 일반 문의는 skytravegroupoffice@naver.com, 발신전용은 helplus_kr@naver.com입니다. 답장이 필요한 문의는 일반 문의 주소로 보내 주세요.",
    },
    "523ed7a": {
        "title": "포인트 소멸 안내와 새 소식 메일을 자동으로 보내 드려요",
        "summary": "매월 포인트 소멸 예정 안내와 홈페이지 업데이트 소식을 메일로 받아 볼 수 있어요.",
        "body": "회원님께 중요한 소식을 자동으로 메일 보내는 기능을 새로 만들었어요.\n\n매월 말일이 다가오면 '포인트 소멸 예정' 안내를, 홈페이지가 새로워지면 업데이트 소식을 메일로 받아 볼 수 있어요. 메일은 KPSC 발신전용 주소(helplus_kr@naver.com)로 나갑니다.",
    },
    "771755a": {
        "title": "블로그·카페·SNS 소식을 홈페이지에서 직접 보고 소통해요",
        "summary": "네이버 블로그 새 글을 사진까지 자동으로 모으고, 댓글·답글도 나눌 수 있어요.",
        "body": "홈페이지의 블로그·카페·SNS 메뉴가 더 풍성해졌어요.\n\n네이버 블로그 새 글은 본문과 사진까지 자동으로 모아 보여 드리고, 상세 화면에서 댓글과 답글도 바로 남길 수 있어요. 게시판에서는 SNS에 바로 올릴 수 있는 문구도 확인할 수 있습니다.",
    },
    "a40598d": {
        "title": "KPSC 새 로고와 아이콘으로 단장했어요",
        "summary": "홈페이지 곳곳과 휴대폰 앱 아이콘을 새 KPSC 로고로 바꿨어요.",
        "body": "KPSC의 새 로고와 아이콘으로 홈페이지를 단장했어요.\n\n상단과 하단 로고, 브라우저 탭 아이콘, 공유할 때 보이는 대표 이미지, 휴대폰에 설치한 홈페이지 앱 아이콘까지 모두 새 디자인으로 바뀌었어요. 이미 앱을 설치하신 분도 자동으로 새 아이콘으로 바뀝니다.",
    },
    "9555db4": {
        "title": "블로그·카페·SNS 통합 피드가 새로 생겼어요",
        "summary": "네이버 블로그 새 글을 자동으로 모아 보여 드리고, SNS별 소식을 한곳에서 볼 수 있어요.",
        "body": "블로그·카페·SNS의 소식을 한곳에서 볼 수 있는 통합 피드가 생겼어요.\n\n네이버 블로그에 새 글을 올리면 홈페이지에도 자동으로 나타나고, 게시판에서는 블로그·카페·인스타그램·카카오톡 채널·페이스북·스레드별 소식을 골라서 볼 수 있습니다.",
    },
    "0beb98f": {
        "title": "홈페이지 이름을 'KPSC공식통합홈페이지'로 통일했어요",
        "summary": "모든 페이지와 휴대폰 앱 이름이 KPSC공식통합홈페이지로 바뀌었어요.",
        "body": "홈페이지 이름을 'KPSC공식통합홈페이지'로 통일했어요.\n\n각 페이지 제목, 상단과 하단에 보이는 이름, 공유할 때 표시되는 이름, 휴대폰에 설치한 홈페이지 앱 이름이 모두 같아졌습니다.",
    },
    "0f72530": {
        "title": "대표 관리자 계정이 helplus_kr@naver.com으로 이전됐어요",
        "summary": "기존 계정 → helplus_kr@naver.com으로 대표 관리자 이메일이 바뀌었어요.",
        "body": "대표 관리자 계정이 helplus_kr@naver.com으로 이전되었어요.\n\n기존 계정 → helplus_kr@naver.com으로 바뀌었으며, 관리자 화면과 회원 안내, 자동 메일 안내도 새 주소에 맞춰 정리했어요. 회원님의 로그인과 이용에는 달라지는 점이 없습니다.",
    },
    "d12f9ee": {
        "title": "모든 게시판에서 댓글·답글을 나눌 수 있어요",
        "summary": "회원 게시판과 고객의 소리에 댓글·답글 기능이 추가됐어요.",
        "body": "회원 게시판과 고객의 소리 게시판에서 댓글과 답글을 나눌 수 있게 됐어요.\n\n관리자가 남긴 댓글·답글에는 '관리자' 표시가 붙고, 내 글에 답글이 달리면 메일로도 알려 드려요. 관리자 화면에는 회원 게시판 글을 관리하는 메뉴도 새로 생겼습니다.",
    },
    "7a0df59": {
        "title": "회원가입 승인·등업·문의 답변을 메일로 알려 드려요",
        "summary": "승인, 등업, 등급 변동, 문의 답변, 게시판 답변을 자동 메일로 받아 볼 수 있어요.",
        "body": "회원가입 승인, 등업과 등급 변동, 1:1 문의 보류·답변, 게시판 관리자 답변을 자동 메일로 받아 볼 수 있어요.\n\n모든 안내 메일은 KPSC 발신전용 주소로 나가며, 메일 아래에는 답장을 받지 않는 발신전용 주소라는 안내를 붙였습니다.",
    },
    "57f09e9": {
        "title": "게시글 복구는 1회 무료, 2회부터는 40P로 요청해요",
        "summary": "삭제한 글의 복구 기준을 게시판 글·고객의 소리·댓글에 똑같이 적용했어요.",
        "body": "삭제한 게시글을 되살려 달라고 요청할 때의 기준을 정리했어요.\n\n복구 요청은 1회까지 무료이고, 2회부터는 40P를 내고 관리자에게 요청할 수 있어요. 관리자가 '보류'로 처리하면 신청 때 차감된 포인트의 절반인 20P가 자동으로 돌아옵니다. 게시판 글, 고객의 소리, 댓글에 모두 적용됐어요.",
    },
    "13f68e8": {
        "title": "허위 작성 징계 기준을 분명하게 정했어요",
        "summary": "포인트 차감과 2주 정지, 해제 시 자동 복구 기준이 적용됩니다.",
        "body": "허위 작성으로 징계할 때의 포인트 차감과 정지 기준을 분명하게 정리했어요.\n\n관리자가 직접 차감할 때는 3,000P, 자동 감지일 때는 5,000P, 악성일 때는 6,000P가 차감되고 2주 동안 정지됩니다. 징계가 해제되면 차감된 포인트는 자동으로 돌아옵니다.",
    },
    "43af0b0": {
        "title": "징계 해제 때 '징계 이후 조치 사항'도 함께 안내해요",
        "summary": "징계가 풀린 뒤 어떤 조치가 있었는지 마이페이지와 게시판에서 확인할 수 있어요.",
        "body": "징계가 해제될 때 '징계 이후 조치 사항'을 함께 입력해 보여 드려요.\n\n마이페이지와 게시판의 징계 내역에서 징계 사유, 해제 사유, 징계 이후 조치 사항을 나란히 확인할 수 있어요. 따로 조치한 내용이 없으면 '별도 조치 사항 없음'으로 표시됩니다.",
    },
    "02c6d93": {
        "title": "내 징계 내역에서 사유를 더 분명하게 보여 드려요",
        "summary": "징계 사유와 해제 사유를 라벨 박스로 나눠 보여 드려요.",
        "body": "마이페이지와 게시판의 징계 내역에서 징계 사유와 해제 사유를 라벨 박스로 나눠 보여 드려요.\n\n로그인 정지 안내에서도 어떤 사유인지 '징계 사유'라고 분명하게 알려 드립니다. 해제 사유가 없으면 '별도 해제 사유 없음'과 해제 일시를 함께 보여 드려요.",
    },
    "4882593": {
        "title": "회원가입이 거절되면 사유를 바로 알려 드려요",
        "summary": "거절 사유를 신청자에게 보여 드리고, 개인정보를 가린 공지도 비회원 게시판에 올라갑니다.",
        "body": "회원가입 신청이 거절되면 신청 화면에서 거절 사유를 바로 확인할 수 있어요.\n\n거절 사유는 이름과 이메일을 일부 가린 상태로 비회원 게시판 공지에도 자동으로 올라갑니다. 관리자 화면에서는 징계위원회 해제 사유를 편하게 입력할 수 있는 창도 새로 만들었습니다.",
    },
    "dea99ba": {
        "title": "1:1 문의에 '보류' 상태가 생겼어요",
        "summary": "확인이 더 필요할 때 문의가 '보류'로 표시될 수 있어요.",
        "body": "1:1 문의 처리 상태에 '보류'가 새로 생겼어요.\n\n관리자가 확인에 시간이 더 필요할 때 '보류'로 바꿀 수 있고, 이때는 답변을 적어 두어도 '보류' 상태가 유지됩니다. 마이페이지의 내 문의 내역에서도 '보류' 표시를 확인할 수 있어요.",
    },
    "367924e": {
        "title": "1:1 문의 수정 기준을 정리했어요",
        "summary": "문의 수정은 1회 무료, 2회부터는 30P를 내고 관리자에게 요청해요.",
        "body": "1:1 문의는 직접 삭제할 수 없고 관리자만 정리할 수 있어요.\n\n내용 수정은 1회까지 무료로 직접 할 수 있고, 2회부터는 30P를 내고 관리자에게 수정을 요청할 수 있어요. 대표 관리자는 횟수 제한 없이 수정할 수 있습니다.",
    },
}

# 사이트 방문자에게는 알릴 필요가 없는 사소한 내부·관리자 화면 유지보수 커밋
# (관리자 콘솔 여백/라벨 조정, 내부 설정 정리 등) — 자동 공지에서 제외합니다.
MINOR_SHA_SKIP: set[str] = {
    "5920090",  # 공지 표시 다듬기 + 내부 스키마 동기화
    "d9e91e0",  # 대표 관리자 전용 포인트 무제한(관리자 전용 설정)
    "dfc7787",  # 관리자 콘솔 메뉴 라벨·스크롤 미세 조정
    "4ac4b14",  # 발신전용 안내에 일반 문의 이메일 추가(메일 하단 문구)
    "8b89ef2",  # 관리자 회원 목록 셀 줄바꿈 표시
    "830e829",  # 징계 카드 문구·테스트 예외 라벨 미세 조정
    "d09670d",  # 관리자 포인트 모달 여백·높이 조정
    "340750f",  # 관리자 포인트 모달 입력란 높이 조정
    "f51d844",  # 관리자 수동 포인트 차감 모달 내부 연동
}

# ---------------------------------------------------------------------------
# 약관·개인정보처리방침 개정 자동 공지
# ---------------------------------------------------------------------------
# 변경 파일 목록에 terms.html 또는 privacy.html 이 있으면 '약관·방침 개정' 공지로 자동 분류합니다.
# 단, 이 감지 기능이 생기기 전에 약관·방침 파일을 함께 고쳤던 과거 커밋들은 기존 분류를 유지합니다.
POLICY_BASELINE_SHAS: set[str] = {
    "9d9db7e",  # 문의처 이메일 3종 역할 구분 (기존 업데이트 공지 유지)
    "a40598d",  # 새 KPSC 로고·아이콘 교체 (기존 업데이트 공지 유지)
    "9555db4",  # 블로그·카페·SNS 통합 피드 (기존 업데이트 공지 유지)
    "0beb98f",  # 홈페이지명 통일 (기존 업데이트 공지 유지)
    "ab85d37",  # 하단 저작권 문구 통일
    "5e7fd78",  # 사진·파일 첨부 업로드 + PWA 설치 지원
    "c1c2023",  # SPA 화면 전환 레이어 추가
    "468b288",  # 이용약관·개인정보 처리방침 전문 페이지 원문 반영
}

POLICY_FILE_KEYS = {
    "terms.html": "terms",
    "privacy.html": "privacy",
}
TERMS_URL = "https://helplus.kr/terms.html"
PRIVACY_URL = "https://helplus.kr/privacy.html"
VOC_URL = "https://helplus.kr/#voc"
ALLOWED_POLICY_LINKS = (TERMS_URL, PRIVACY_URL)


def policy_targets(c: dict) -> list[str]:
    """변경 파일 목록에 terms.html / privacy.html 이 있으면 해당 문서 키 목록을 돌려줍니다."""
    if c.get("short_sha") in POLICY_BASELINE_SHAS:
        return []
    found: list[str] = []
    for f in c.get("files") or []:
        base = str(f).strip().strip("/").split("/")[-1].lower()
        key = POLICY_FILE_KEYS.get(base)
        if key and key not in found:
            found.append(key)
    return found

# ---------------------------------------------------------------------------
# 2) 자동 제외 규칙 — 커밋 제목/파일 목록 기준 (앞으로 올라올 새 커밋에도 적용)
# ---------------------------------------------------------------------------
SUBJECT_EXCLUDE_PATTERNS = [
    re.compile(r"^chore[\(!:]", re.I),
    re.compile(r"^merge\b", re.I),
    re.compile(r"^revert\b", re.I),
    # 개발·문서·빌드·테스트 전용 커밋 (feat/fix 는 유지)
    re.compile(r"^(?:ci|build|test|docs|style|refactor)(?:\([^)]*\))?!?:", re.I),
    re.compile(r"^(?:docs|fix)\(sql\)", re.I),
    re.compile(r"^supabase-schema\b", re.I),
    # 임시 프로브/테스트 파일
    re.compile(r"__probe|(?:^|\s)probe(?:\s|$)|temporary", re.I),
    re.compile(r"^임시\b|\b임시\s*(?:파일|페이지|래퍼|프로브)"),
    # 미리보기 전용 화면·예시만 다루는 커밋
    re.compile(r"^미리보기\b|\?preview|미리보기에서도|미리보기.*(?:예시|모달|전용)"),
    # 파일명으로 시작하거나 파일명이 들어간 개발자용 제목
    re.compile(r"^[\w./-]+\.(?:html|js|ts|css|json|sql|py|ya?ml|md|webmanifest)(?::|\s)", re.I),
    re.compile(r"\.(?:html|js|ts|css|json|sql|py|ya?ml)\b", re.I),
    # GitHub 웹 편집기의 기본 커밋 메시지 (예: Create sync-site-updates.yml)
    re.compile(r"^(?:create|update|delete|add|edit|rename|remove|upload)\s+\S+\.(?:ya?ml|md|json|txt|py|js|html|css|sql)\b", re.I),
    # 자동화 워크플로·내부 버그 수정·변수명 정리
    re.compile(r"워크플로|workflow|GitHub Actions", re.I),
    re.compile(r"변수명|부팅 오류|버그 수정|오류 해결|esprima|중복 ID|test_exempt", re.I),
    # 'notify-member-status: …' 처럼 내부 함수 이름으로 시작하는 제목
    re.compile(r"^[a-z][a-z0-9]+(?:-[a-z0-9]+)+:\s"),
]

# 전체가 내부용 파일뿐인 커밋(문서·워크플로·스크립트·데이터 갱신·DB 정의 등)은 제외
INTERNAL_FILE_RE = re.compile(
    r"^(?:\.github/|scripts/|docs/|data/updates\.json$|data/naver-blog\.json$|"
    r"README\.md$|CNAME$|__probe[^/]*$|sw\.js$|manifest\.webmanifest$)"
    r"|\.(?:sql|md|ya?ml)$",
    re.I,
)

CONVENTIONAL_RE = re.compile(r"^(feat|fix|refactor|style|perf|test|build|ci|chore|docs)(\([^)]*\))?!?:\s*", re.I)

# ---------------------------------------------------------------------------
# 3) 쉬운 한국어 변환 규칙 — 남아 있는 기술 표현/파일명/내부 이메일 정리
# ---------------------------------------------------------------------------
# 공식 이메일은 안내가 필요하므로 그대로 보존하고, 내부 개인 이메일만 지웁니다.
OLD_PERSONAL_EMAILS = [
    "kpsclg01024067432@gmail.com",
]
KEEP_EMAILS = [
    "4534q@kakao.com",
    "skytravegroupoffice@naver.com",
    "helplus_kr@naver.com",
    "no-reply@helplus.kr",
]

# 파일명 → 쉬운 한국어 페이지 이름
FILE_NAME_LABELS = {
    "index.html": "홈페이지",
    "admin.html": "관리자 화면",
    "mypage.html": "마이페이지",
    "board.html": "게시판",
    "login.html": "로그인 화면",
    "terms.html": "이용약관",
    "privacy.html": "개인정보 처리방침",
    "sw.js": "최신 버전",
    "manifest.webmanifest": "휴대폰 앱 설치",
    "kpsc-guard.js": "허위 작성 자동 감지",
    "kpsc-config.js": "홈페이지 설정",
    "kpsc-spa.js": "화면 전환",
    "supabase-schema.sql": "홈페이지 설정",
    "naver-blog.json": "블로그 소식",
    "updates.json": "업데이트 공지",
}

# 기술 용어 → 쉬운 한국어 (길고 구체적인 것부터 적용)
TERM_REPLACEMENTS: list[tuple[re.Pattern, str]] = [
    (re.compile(r"social_post_comments", re.I), "댓글·답글"),
    (re.compile(r"grade_board_comments", re.I), "회원 게시판 댓글"),
    (re.compile(r"voc_comments", re.I), "고객의 소리 댓글"),
    (re.compile(r"site_settings", re.I), "홈페이지 기본 설정"),
    (re.compile(r"member_requests", re.I), "회원가입 신청"),
    (re.compile(r"member_points", re.I), "포인트 내역"),
    (re.compile(r"disciplinary_cases", re.I), "징계 내역"),
    (re.compile(r"grade_boards", re.I), "회원 게시판"),
    (re.compile(r"social_posts", re.I), "블로그·카페·SNS 소식"),
    (re.compile(r"false_report_logs", re.I), "허위 작성 기록"),
    (re.compile(r"flagged_content_logs", re.I), "숨김 글 기록"),
    (re.compile(r"notifications", re.I), "알림"),
    (re.compile(r"inquiries", re.I), "1:1 문의"),
    (re.compile(r"notices", re.I), "공지사항"),
    (re.compile(r"follow_up_action", re.I), "징계 이후 조치 사항"),
    (re.compile(r"rejection_reason", re.I), "거절 사유"),
    (re.compile(r"is_admin_reply", re.I), "관리자 답글 표시"),
    (re.compile(r"admin_reply", re.I), "관리자 답글"),
    (re.compile(r"Edge\s*Functions?", re.I), "자동 안내 기능"),
    (re.compile(r"localStorage", re.I), "내 기기 저장"),
    (re.compile(r"\bPWA\b", re.I), "휴대폰 앱 설치"),
    (re.compile(r"\bmanifest\b", re.I), "휴대폰 앱 설치"),
    (re.compile(r"\bRSS\b", re.I), "블로그 새 글 자동 불러오기"),
    (re.compile(r"\bRLS\b", re.I), "접근 권한"),
    (re.compile(r"\bRPC\b", re.I), "기능"),
    (re.compile(r"\bSQL\b", re.I), "데이터 정리"),
    (re.compile(r"\bDB\b", re.I), "데이터"),
    (re.compile(r"schema|스키마", re.I), "설정"),
    (re.compile(r"\bJSON\b", re.I), "데이터"),
    (re.compile(r"\bcron\b|크론", re.I), "정기 실행"),
    (re.compile(r"\bdryRun\b", re.I), "미리보기"),
    (re.compile(r"\btestEmail\b", re.I), "테스트 메일"),
    (re.compile(r"og:image|og/twitter", re.I), "공유 미리보기"),
    (re.compile(r"favicon|파비콘", re.I), "탭 아이콘"),
    (re.compile(r"short_name", re.I), "앱 이름"),
    (re.compile(r"Reply-To", re.I), "답장 주소"),
    (re.compile(r"\bSMTP\b", re.I), "메일 발송"),
    (re.compile(r"\bJWT\b", re.I), "관리자 인증"),
    (re.compile(r"x-cron-secret|CRON_SECRET", re.I), "정기 실행 인증"),
    (re.compile(r"\bsw\s*v\d+(?:\.\d+)*", re.I), "최신 버전"),
    (re.compile(r"kpsc-helplus-v\d+", re.I), ""),
    (re.compile(r"\bv\d{1,3}\b", re.I), ""),
    (re.compile(r"#[A-Za-z][\w-]{1,}"), ""),
    (re.compile(r"p_[a-z_]+", re.I), ""),
    (re.compile(r"\.(?:html|js|ts|tsx|jsx|css|json|sql|py|ya?ml|md|webmanifest)\b", re.I), ""),
    (re.compile(r"[\w./-]+\.(?:png|jpe?g|svg|webp|ico)\b", re.I), ""),
    (re.compile(r"\b(?:cache|캐시)\b", re.I), ""),
    (re.compile(r"\bworkflow\b|워크플로", re.I), ""),
    (re.compile(r"\b(?:git|rebase|commit|sha|hash)\b|커밋", re.I), ""),
    (re.compile(r"\(커밋[^)]*\)"), ""),
    (re.compile(r"\b(?:reason|title|body|count|status|flag|test)\s*(?:필드|변수)"), ""),
    (re.compile(r"\b[A-Za-z]+(?:_[A-Za-z0-9]+)+\b"), ""),  # snake_case 식별자
    # 누구나 알기 쉬운 말로 바꾸기 (개발 용어·짧은 말 정리)
    (re.compile(r"마스터관리자 등급으로 변경"), "마스터관리자 등급으로 바뀌었어요"),
    (re.compile(r"관리자 전용 홈페이지 공지 글쓰기 \+ 자동메일"), "관리자만 홈페이지에서 바로 새 공지를 쓸 수 있어요"),
    (re.compile(r"공지 상세보기 알기 쉽게 개선 \+ 유튜브 링크 내부 상세보기"), "공지 글을 누르면 더 자세히 볼 수 있고 유튜브도 홈페이지 안에서 바로 볼 수 있어요"),
    (re.compile(r"메인페이지 최신 업데이트 상황 섹션 \+ 관리자 공지 등록 시 회원 자동메일 토글"), "관리자가 새 공지를 올리면 회원님께 메일로 알려 드려요"),
    (re.compile(r"관리자 공지 게시 시 회원 자동메일 지원"), "관리자가 새 공지를 올리면 회원님께 메일로 알려 드려요"),
    (re.compile(r"공지사항은 공지사항 게시판에만"), "새 공지는 공지사항 게시판에서만 볼 수 있어요"),
    (re.compile(r"\b내부 상세보기\b"), "홈페이지 안에서 자세히 보기"),
    (re.compile(r"\b상세보기\b"), "자세히 보기"),
    (re.compile(r"\b토글\b"), "버튼"),
    (re.compile(r"\b섹션\b"), "부분"),
    (re.compile(r"\b링크\b"), "바로가기 주소"),
    (re.compile(r"\b게시 시\b"), "올릴 때"),
    (re.compile(r"\b지원\b"), "기능이 생겼어요"),
    (re.compile(r"최신 버전"), "새로운 버전"),
    (re.compile(r"\s*\+\s*최신 버전"), ""),
    (re.compile(r"\s*\+\s*새로운 버전"), ""),
]

# 일반 방문자에게 남기지 않아도 되는 기술 낱말 (누출 점검용)
TECH_LEAK_RE = re.compile(
    r"(?:\.html|\.js\b|\.ts\b|\.sql|\.json|\.ya?ml|\.py\b|__probe|"
    r"\bsw\s*v\d|kpsc-helplus-v\d|\bRPC\b|\bRLS\b|Edge\s*Function|\bschema\b|\blocalStorage\b|"
    r"\bmanifest\b|\bPWA\b|\bcron\b|\bworkflow\b|\brebase\b|\bgit\b|\bJSON\b|\bDB\b|"
    r"kpsclg01024067432|변경 파일|커밋)",
    re.I,
)

KEEP_TOKEN_RE = re.compile(r"^(?:KPSC|VIP|VVIP|VVVIP|FAQ|SNS|PC|OK|[0-9P]+)$")


def _run_git(args: list[str]) -> str:
    out = subprocess.run(["git", "-C", REPO_ROOT] + args, capture_output=True, text=True, encoding="utf-8")
    if out.returncode != 0:
        raise RuntimeError((out.stderr or "").strip() or "git failed")
    return out.stdout


def read_commits(limit_scan: int = 300) -> list[dict]:
    """git log에서 커밋(제목·본문·변경 파일 목록)을 읽습니다."""
    sep_f, sep_r, files_mark = "\x1f", "\x1e", "@@FILES@@"
    fmt = sep_r + "@@%H" + sep_f + "%h" + sep_f + "%aI" + sep_f + "%s" + sep_f + "%b" + sep_f + files_mark
    raw = _run_git(["log", "-n", str(limit_scan), "--no-color", "--format=" + fmt, "--name-only"])
    file_re = re.compile(r"^[\w./@\-]+\.(?:html|js|ts|tsx|css|json|sql|py|ya?ml|md|png|jpe?g|svg|webp|txt|xml|webmanifest)$", re.I)
    commits = []
    for chunk in raw.split(sep_r):
        chunk = chunk.strip("\n")
        if not chunk.startswith("@@"):
            continue
        chunk = chunk[2:]
        parts = chunk.split(sep_f)
        if len(parts) < 6:
            continue
        full_sha = parts[0].strip()
        short_sha = parts[1].strip()
        iso = parts[2].strip()
        subject = parts[3].strip()
        body = parts[4].strip()
        tail = parts[5]
        files = []
        for ln in tail.split("\n"):
            s = ln.strip()
            if not s or s == files_mark:
                continue
            if file_re.match(s):
                files.append(s)
        commits.append({
            "sha": full_sha,
            "short_sha": short_sha,
            "iso": iso,
            "subject": subject,
            "body": body,
            "files": files,
        })
    return commits


def _is_internal_only(files: list[str]) -> bool:
    if not files:
        return False
    return all(INTERNAL_FILE_RE.search(f) for f in files)


def is_excluded(c: dict) -> bool:
    """공지 대상에서 제외할 내부·개발·임시 커밋인지 판단합니다."""
    subject = (c.get("subject") or "").strip()
    if not subject:
        return True
    if c.get("short_sha") in MINOR_SHA_SKIP:
        return True
    if any(p.search(subject) for p in SUBJECT_EXCLUDE_PATTERNS):
        return True
    if _is_internal_only(c.get("files") or []):
        return True
    return False


def _clean_text(s: str) -> str:
    return re.sub(r"\s+", " ", s or "").strip()


def _tidy_punct(s: str) -> str:
    s = re.sub(r"\s+", " ", s or "")
    s = re.sub(r"\(\s*[·,;/+—\-]*\s*\)", "", s)
    s = re.sub(r"\(\s*\.+\s*\)", "", s)
    s = re.sub(r"\.{2,}", " ", s)
    s = re.sub(r"\s*([,·])\s*([,·])+", r"\1", s)
    s = re.sub(r"(^|[\s,(])[\-_]+(?=[가-힣])", r"\1", s)
    s = re.sub(r"^[\s·,+\-—:;/]+|[\s·,+\-—:;/]+$", "", s)
    s = re.sub(r"\(\s*\)", "", s)
    s = re.sub(r"\s+([,.!?])", r"\1", s)
    s = re.sub(r"\s{2,}", " ", s)
    return s.strip()


def _shorten(s: str, limit: int) -> str:
    """제목이 너무 길면 단어·괄호 경계에서 자연스럽게 자릅니다."""
    s = (s or "").strip()
    if len(s) <= limit:
        return s
    cut = s[:limit]
    for sep in [" (", " · ", ", ", " "]:
        i = cut.rfind(sep)
        if i >= max(8, limit // 3):
            cut = cut[:i]
            break
    if cut.count("(") > cut.count(")") and "(" in cut:
        cut = cut[:cut.rfind("(")]
    cut = cut.rstrip(" ·-—,:(+ ")
    return cut + "…" if cut else s[: limit - 1] + "…"


def to_easy_korean(text: str) -> str:
    """커밋 제목/본문에서 파일명·개발 용어·개인 이메일을 지우고 쉬운 말로 바꿉니다."""
    s = _clean_text(text)
    if not s:
        return ""

    # 1) 공식 이메일·주소는 안전하게 보관 (뒤에서 되돌림)
    keep: list[str] = []

    def _protect(m: re.Match) -> str:
        keep.append(m.group(0))
        return "\uE000%d\uE001" % (len(keep) - 1)

    email_or_url = re.compile(
        "|".join([re.escape(e) for e in KEEP_EMAILS] + [r"https?://[^\s)]+", r"helplus\.kr", r"pf\.kakao\.com/[\w]+"])
    )
    s = email_or_url.sub(_protect, s)

    # 2) 내부 개인 이메일 → '기존 계정'
    for old in OLD_PERSONAL_EMAILS:
        s = s.replace(old, "기존 계정")

    # 3-1) 주소 뒤에 붙는 개발용 쿼리(?preview=1&tab=inq 등)는 통째로 제거
    s = re.sub(r"\?[A-Za-z0-9_=&%./+\-]+", "", s)

    # 3-2) 파일명 → 페이지 이름
    for fname in sorted(FILE_NAME_LABELS, key=len, reverse=True):
        s = re.sub(re.escape(fname), FILE_NAME_LABELS[fname], s, flags=re.I)

    # 4) 기술 용어 → 쉬운 한국어
    for pat, rep in TERM_REPLACEMENTS:
        s = pat.sub(rep, s)

    # 5) 괄호 안의 개발·코드 설명은 괄호째 제거 (한글 설명 괄호는 유지)
    def _drop_paren(m: re.Match) -> str:
        inner = m.group(1)
        if re.search(r"[A-Za-z_]{2,}|[0-9]+\s*P\b|->|→|>|=|#|/|\.", inner):
            # '2주(14일)' 같은 순수 숫자·한글 괄호는 유지
            if re.fullmatch(r"\s*[\d,\s]+(?:일|회|개|원|P)?\s*", inner):
                return m.group(0)
            return ""
        return m.group(0)

    prev = None
    while prev != s:
        prev = s
        s = re.sub(r"\(([^()]*)\)", _drop_paren, s)

    # 6) 남은 개발 토큰(영문 식별자) 제거 — KPSC·VVIP·FAQ·SNS 등은 유지
    def _drop_ascii_word(m: re.Match) -> str:
        w = m.group(0)
        if KEEP_TOKEN_RE.match(w):
            return w
        if w.upper() in {"KPSC", "VIP", "VVIP", "VVVIP", "FAQ", "SNS"}:
            return w
        return ""

    s = re.sub(
        r"(?<![A-Za-z0-9_])[A-Za-z][A-Za-z0-9_]*(?:[.\-][A-Za-z0-9_]+)*(?![A-Za-z0-9_])",
        _drop_ascii_word,
        s,
    )
    s = _tidy_punct(s)

    # 7) 보관했던 공식 이메일·주소 복원
    for i, val in enumerate(keep):
        s = s.replace("\uE000%d\uE001" % i, val)
    return _tidy_punct(s)


def split_headline(subject: str) -> tuple[str, str]:
    """'제목: 세부 내용' 형태의 커밋 제목을 공지 제목/요약으로 나눕니다."""
    s = CONVENTIONAL_RE.sub("", _clean_text(subject))
    m = re.match(r"^([^:]{2,46}?):\s+(.+)$", s)
    if m:
        return _tidy_punct(m.group(1)), m.group(2).strip()
    if len(s) <= 60:
        return _tidy_punct(s), s
    for sep in [" · ", " + ", " (", " — ", " - ", ", "]:
        i = s.find(sep)
        if 12 <= i <= 64:
            cut, rest = s[:i].strip(), s[i + len(sep):].strip(" ·+)—-,(")
            return _tidy_punct(cut), (rest or s)
    return s[:58].rstrip() + "…", s


def to_kst(iso: str) -> _dt.datetime:
    d = _dt.datetime.fromisoformat(iso.replace("Z", "+00:00"))
    if d.tzinfo is None:
        d = d.replace(tzinfo=_dt.timezone.utc)
    return d.astimezone(KST)


def make_policy_sns_text(title: str, summary: str, targets: list[str]) -> str:
    """약관·방침 개정 공지용 외부 SNS 문구 — 원문 링크와 개선·문의(#voc) 링크를 반드시 포함합니다."""
    head = "📢 KPSC공식통합홈페이지 새 소식"
    tags = "#KPSC #helpluskr"
    links = [
        "· 이용약관 원문: " + TERMS_URL,
        "· 개인정보처리방침 원문: " + PRIVACY_URL,
        "· 문의·개선 제안: " + VOC_URL,
    ]
    link_block = "\n".join(links)
    parts = [head, "", title, summary, "", link_block, tags]
    text = "\n".join(parts).strip()
    if len(text) <= 280:
        return text
    # 해시태그를 먼저 덜어내고, 그래도 길면 요약만 줄입니다. (원문·문의 링크는 절대 자르지 않음)
    text = "\n".join(parts[:-1]).strip()
    if len(text) <= 280:
        return text
    fixed = len("\n".join([head, "", title, "", "", link_block]).strip())
    budget = 280 - fixed
    if budget >= 10:
        short = summary[: max(9, budget - 1)].rstrip() + "…"
        text = "\n".join([head, "", title, short, "", link_block]).strip()
        if len(text) <= 280:
            return text
    return "\n".join([title, "", link_block]).strip()


def build_policy_item(c: dict, targets: list[str]) -> dict | None:
    """terms.html / privacy.html 변경 커밋을 '약관·방침 개정' 공지 항목으로 만듭니다."""
    dt = to_kst(c["iso"])
    has_terms = "terms" in targets
    has_privacy = "privacy" in targets
    if has_terms and has_privacy:
        title = "이용약관·개인정보처리방침 개정 안내"
        summary = "KPSC 이용약관과 개인정보처리방침이 개정되었습니다. 개정된 내용을 홈페이지 원문에서 확인해 주세요."
        subject_ko = "이용약관과 개인정보처리방침이"
    elif has_terms:
        title = "이용약관 개정 안내"
        summary = "KPSC 이용약관이 개정되었습니다. 개정된 약관 내용을 홈페이지 원문에서 확인해 주세요."
        subject_ko = "이용약관이"
    else:
        title = "개인정보처리방침 개정 안내"
        summary = "KPSC 개인정보처리방침이 개정되었습니다. 개정된 방침 내용을 홈페이지 원문에서 확인해 주세요."
        subject_ko = "개인정보처리방침이"
    # 어느 한쪽이 바뀌었더라도 이용약관·개인정보처리방침 원문을 함께 안내합니다.
    link_lines = ["· 이용약관 원문: " + TERMS_URL, "· 개인정보처리방침 원문: " + PRIVACY_URL]
    body = "\n".join([
        "안녕하세요, 여러분. KPSC 운영진입니다.",
        "",
        "📌 한눈에 보기",
        "• KPSC공식통합홈페이지의 %s 개정되었어요." % subject_ko,
        "",
        "🔍 무엇이 바뀌었어요?",
        "• 개정된 내용은 아래 원문에서 바로 확인하실 수 있어요.",
        *link_lines,
        "",
        "💬 궁금한 점이나 바라는 점은?",
        "• 개정 내용에 대해 궁금한 점이나 바라는 점이 있으면 여러분의 소리로 편하게 남겨 주세요.",
        "· 문의·개선 제안: " + VOC_URL,
        "",
        "앞으로도 더 편한 홈페이지로 찾아뵙겠습니다. 감사합니다.",
        "— KPSC 운영진 —",
    ])
    sns_text = make_policy_sns_text(title, summary, targets)
    return {
        "short_sha": c["short_sha"],
        "sha": c["sha"],
        "category": "공지",
        "kind": "policy_change",
        "badge": "약관·방침 개정",
        "title": title,
        "summary": summary,
        "body": body,
        "date": dt.strftime("%Y.%m.%d"),
        "pub_date": dt.isoformat(timespec="seconds"),
        "sns_text": sns_text,
    }


def make_sns_text(title: str, summary: str) -> str:
    """외부 SNS에 바로 붙여넣어도 어색하지 않은 문구 (280자 이내)."""
    link = "https://helplus.kr"
    head = "📢 KPSC공식통합홈페이지 새 소식"
    tags = "#KPSC #helpluskr"
    parts = [head, "", title, summary, "", "👉 " + link, tags]
    text = "\n".join(parts).strip()
    if len(text) <= 280:
        return text
    # 해시태그를 먼저 덜어내고, 그래도 길면 요약을 줄입니다.
    text = "\n".join(parts[:-1]).strip()
    if len(text) <= 280:
        return text
    budget = 280 - len(head) - len(title) - len(link) - 12
    if budget > 12:
        short = summary[: max(12, budget - 1)].rstrip() + "…"
        text = "\n".join([head, "", title, short, "", "👉 " + link])
        if len(text) <= 280:
            return text
    return text[:277].rstrip() + "…"


def build_item(c: dict) -> dict | None:
    """커밋 하나를 공지 항목으로 만듭니다 (직접 다듬은 문구 우선 → 자동 변환)."""
    dt = to_kst(c["iso"])
    override = EASY_NOTICES.get(c["short_sha"])
    if override:
        title = _clean_text(override["title"])
        summary = _clean_text(override["summary"])
        body = override["body"].strip()
    else:
        head, detail = split_headline(c["subject"])
        title = _shorten(to_easy_korean(head), 46).strip()
        summary = _shorten(to_easy_korean(detail), 140).strip()
        if not re.search(r"[가-힣]", title):
            return None
        if not summary or summary == title:
            summary = title
        body = "안녕하세요, 여러분. KPSC 운영진입니다.\n\n📌 한눈에 보기\n• 제목: %s\n• 요약: %s\n\n🔍 무엇이 바뀌었어요?\n• %s\n\n✅ 이렇게 확인해 보세요\n• 홈페이지 공지사항에서 이 소식을 자세히 볼 수 있어요.\n• 바로가기: https://helplus.kr/#notices\n\n💬 궁금한 점이나 바라는 점은?\n• 여러분의 소리 또는 1:1 문의로 편하게 남겨 주세요. 운영진이 확인하고 도와드리겠습니다.\n\n앞으로도 더 편한 홈페이지로 찾아뵙겠습니다. 감사합니다.\n— KPSC 운영진 —" % (title, summary, summary)
    if not title:
        return None
    sns_text = make_sns_text(title, summary)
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
    }


def find_leaks(item: dict) -> list[str]:
    """공지 문구에 기술 표현·파일명·개인 이메일이 남았는지 점검합니다."""
    leaks = []
    for key in ("title", "summary", "body", "sns_text"):
        text = str(item.get(key) or "")
        # 약관·방침 개정 공지에 꼭 넣는 공식 원문 링크는 파일명으로 보지 않습니다.
        for allowed in ALLOWED_POLICY_LINKS:
            text = text.replace(allowed, "")
        for m in TECH_LEAK_RE.finditer(text):
            leaks.append("%s: %r" % (key, m.group(0)))
    return leaks


def build_payload(commits: list[dict], limit: int) -> list[dict]:
    items = []
    for c in commits:
        targets = policy_targets(c)
        if targets:
            # 약관·개인정보처리방침 개정은 커밋 제목·종류와 상관없이 항상 공지합니다.
            item = build_policy_item(c, targets)
            if not item:
                continue
            items.append(item)
        else:
            if c["short_sha"] not in EASY_NOTICES and is_excluded(c):
                continue
            if c["short_sha"] in EASY_NOTICES and c["short_sha"] in MINOR_SHA_SKIP:
                continue
            item = build_item(c)
            if not item:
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

    warned = 0
    for item in items:
        leaks = find_leaks(item)
        if leaks:
            warned += 1
            print("점검 필요 %s: %s" % (item.get("short_sha"), ", ".join(leaks)), file=sys.stderr)
    if warned == 0:
        print("쉬운 한국어 점검 통과: 기술 표현·파일명·개인 이메일 없음")
    return 0


if __name__ == "__main__":
    sys.exit(main())
