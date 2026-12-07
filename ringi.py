"""稟議書関連書類（2021.6月生産技術部発行　最新版）.xls をアプリで作る。

- 1 件の稟議（ringi テーブル）から、一般稟議書・契約稟議書・目論見書・環境影響評価チェックシート・
  検収条件書・注文書・検収完了書・機械製造契約書・秘密保持契約書を作る（印刷用 HTML と Excel）
- 参照シート（資本的支出と修繕費の判定フロー・一般稟議フロー・提出資料チェックシート・決裁権限）は
  ここのルール（approval_level / required_docs / warnings / CAPEX_STEPS）として持つ
- 押印は紙のまま。アプリでは書類を作り、進み具合（STATUSES）と決裁番号・決裁日を記録する
- 検収完了にすると、紐づけた設備の作業記録（工事）を作る（sync_records）

    python ringi.py --make-template          # 元の .xls から Excel 出力のひな形（templates/ringi_template.xlsx）を作り直す
                                             # （Excel が入っている PC で実行。.xls → .xlsx の変換に Excel を使う）
"""
import argparse
import copy
import datetime as dt
import glob
import html
import io
import json
import os
import re
import subprocess
import sys

import openpyxl
from openpyxl.styles import Alignment, Font, PatternFill

HERE = os.path.dirname(os.path.abspath(__file__))
TEMPLATE = os.path.join(HERE, "templates", "ringi_template.xlsx")
SOURCE_GLOB = "稟議書関連書類*.xls"

# ---------------------------------------------------------------- 選択肢
STATUSES = ["起案中", "回議中", "決裁済", "発注済", "検収完了", "再検討", "否認", "取下げ"]
OPEN_STATUSES = ["起案中", "回議中", "再検討"]          # 決裁待ち
PURPOSES = ["効率", "更新", "環境", "品質", "遵法", "新規", "修繕", "消耗", "その他"]  # 一般稟議書「１．目的」の並び
INVEST_CLASSES = ["固定資産", "修繕費", "経費", "その他"]                         # 「５．投資区分」
MOKUROMI_ITEMS = ["固定資産", "修繕費", "消耗品", "経費", "その他"]               # 目論見書「６．投資科目」
PAYMENTS = ["現金", "でんさい", "割賦", "その他"]                                 # （支払条件）
DECISIONS = ["承認", "修正承認", "否認"]                                          # 決裁内容
FILE_KINDS = ["見積書", "図面・カタログ", "レイアウト図", "その他"]
STAMPS = [("shacho", "社長"), ("blank", "（空欄）"), ("senmu", "専務"), ("jomu", "常務"), ("bucho", "部長")]  # 決裁上申の押印欄（左から）

DEFAULT_COMPANY = {
    "company": "日東ベスト株式会社", "company_short": "日東ﾍﾞｽﾄ（株）", "plant": "関西",
    "address": "", "plant_manager": "", "rep_name": "", "tel": "", "fax": "", "email": "",
    "contract_rep": "", "court": "",
    "order_terms": "・検収完了月の末日締め\n・検収完了月末日起算の120日手形\n・支払いは検収翌月20日",
}
COMPANY_LABELS = [
    ("company", "会社名（契約書・検収書類）"), ("company_short", "会社名（注文書の事業所名）"), ("plant", "工場名（「○○工場」の○○）"),
    ("address", "工場の住所（検収書類の＜甲＞）"), ("plant_manager", "工場長名"), ("rep_name", "代表者名（注文書）"),
    ("tel", "TEL"), ("fax", "工場FAX"), ("email", "メールアドレス"), ("contract_rep", "契約書の甲の代表者（生産本部長）"),
    ("court", "管轄裁判所（機械製造契約書 第13条）"), ("order_terms", "注文書の支払条件（1 行ずつ）"),
]

# ---------------------------------------------------------------- 決裁権限（一般稟議書シート右の「経費・設備予算決裁権限範囲」）
# 予算外は「予算内の基準額の５分の１」。予算外の経営会議の欄はシートに金額がない（・）ので 2,000万円超とした（1億円の 5 分の 1）
APPROVAL_LIMITS = {  # (決裁者, この金額以下)
    "予算内": [("課長", 500_000), ("部署長", 1_000_000), ("担当取締役", 20_000_000), ("社長", 100_000_000), ("経営会議", None)],
    "予算外": [("課長", 100_000), ("部署長", 200_000), ("担当取締役", 4_000_000), ("社長", 20_000_000), ("経営会議", None)],
}
APPROVAL_TABLE = [  # 画面の表示用（シートの書き方のまま）
    ("課長", "50万円以下", "10万以下"), ("部署長", "50万円以上 - 100万以下", "10万以上 - 20万以下"),
    ("担当取締役", "100万以上 - 2000万円以下", "20万以上 - 400万円以下"), ("社長", "2000万円以上 - 1億円以下", "400万円以上 - 2,000万円以下"),
    ("経営会議要承認", "1億円 超", "・（2,000万円超とみなす）"),
]
# 決裁区分ごとに、決裁上申の欄のうち「不要（／）」にする欄の初期値。様式の初期値（社長・空欄・専務が／）は担当取締役＝常務の形
DEFAULT_SKIP = {
    "課長": ["shacho", "blank", "senmu", "jomu", "bucho"],
    "部署長": ["shacho", "blank", "senmu", "jomu"],
    "担当取締役": ["shacho", "blank", "senmu"],
    "社長": ["blank"],
    "経営会議": ["blank"],
}


def approval_level(amount, budget_type):
    """決裁区分（課長 / 部署長 / 担当取締役 / 社長 / 経営会議）。金額は税抜の円。"""
    if amount is None or budget_type not in APPROVAL_LIMITS:
        return None
    for who, limit in APPROVAL_LIMITS[budget_type]:
        if limit is None or amount <= limit:
            return who
    return None


def flow_route(amount, budget_type):
    """一般稟議フロー（1）予算内100万円以下 / （2）予算内100万円超・予算外20万円超。"""
    if amount is None or not budget_type:
        return None
    return 1 if budget_type == "予算内" and amount <= 1_000_000 else 2


FLOW = {  # 一般稟議フロー（◎一般稟議フロー シート）
    1: [("工場", "起案および決裁"), ("生産技術部 生産技術課", "生産技術部長が回議、記録、契約書の「要・不要」の判断"),
        ("総務部 庶務課", "登録番号の採番記入、稟議書写しの保管"), ("工場", "稟議書原紙の保管（工場所定の場所）")],
    2: [("工場", "起案"), ("生産技術部 生産技術課", "受付・記録"), ("生産技術部長", "回議・上申か再検討の判断"),
        ("生産本部長", "決裁・上申か再検討の判断（上申 → 社長・経営会議）"), ("決裁", ""), ("生産技術部 生産技術課", "記録"),
        ("総務人事部 庶務課", "登録番号採番、記録、稟議書写しの保管"), ("工場", "稟議書本紙の保管"), ("発注", "")],
}

# ---------------------------------------------------------------- 提出資料チェックシート
DOCS = {  # 書類の key → 名前
    "ringi": "一般稟議書", "contract_ringi": "一般稟議書（契約）", "mokuromi": "目論見書", "env": "環境影響評価チェックシート",
    "acceptance": "検収条件書", "order": "注文書", "completion": "検収完了書", "contract": "機械製造契約書", "nda": "秘密保持契約書",
}
DOC_ORDER = list(DOCS)
# 目的 → 1)一般稟議書 2)目論見書 3)環境影響評価表 4)検収条件書 見積書 図面・カタログ レイアウト図（○ 必要 △ 機器・装置の場合 － 不要 任意）
CHECK_COLS = ["ringi", "mokuromi", "env", "acceptance", "見積書", "図面・カタログ", "レイアウト図"]
CHECK_SHEET = {
    "遵法": "○○○○○○○", "品質": "○○○○○○○", "更新": "○○○○○○○", "効率": "○○○○○○○",
    "環境": "○○○○○△○", "新規": "○○○○○○○", "修繕・消耗": "○○－－○○任", "その他": "○○○○○任任",
}
CHECK_ROW = {"修繕": "修繕・消耗", "消耗": "修繕・消耗"}
PURPOSE_NOTE = {
    "遵法": "法律に係わるもの",
    "品質": "品質管理に係わるもの：検査機器、クレーム防止、異物混入防止等（効率アップを伴う場合は「効率」）",
    "更新": "修理復旧不可等による入れ替え、建て替え等。除却損計画の作成必要",
    "効率": "自動化、省力化、歩留向上等。効果は生産予算への組み入れ必要",
    "環境": "臭気・騒音・排水・煤煙・廃棄物等に関するもの（省エネ計画は「効率」）",
    "新規": "開発テーマ対応、新製品対応、増築、増産、増設等",
    "修繕": "修理、修繕、機能維持等", "消耗": "修理、修繕、機能維持等",
    "その他": "不動産関連、その他特別事項",
}
MOKUROMI_GUIDE = {  # 2) 添付目論み書内容
    "遵法": ["a) 目的詳細", "b) 仕様能力等"],
    "品質": ["a) 目的詳細", "b) 仕様能力等"],
    "更新": ["a) 目的詳細", "b) 仕様能力等", "c) 前回との金額比較", "d) 除却機の簿価額"],
    "効率": ["a) 目的詳細（現状の問題点と計画内容、及び効果目論み）", "b) 仕様能力等", "c) 機種比較あれば、内容と選定理由"],
    "環境": ["a) 目的詳細（現状の問題点と計画内容、及び効果目論み）", "b) 仕様能力等（機器、装置の場合）"],
    "新規": ["a) 目的詳細（現状の問題点と計画内容、及び効果目論み）", "b) 仕様能力等", "c) 機種比較あれば、内容と選定理由"],
    "修繕": ["目的詳細"], "消耗": ["目的詳細"], "その他": ["目的詳細"],
}
RINGI_ITEMS = [  # 1) 稟議書記載事項
    "稟議起案番号", "件名", "予算内外の区分と予算月、予算金額", "契約書の要・不要", "目的：導入（実施）の目的を簡潔に、複数でも可",
    "概要", "投資金額", "相手先", "投資区分", "納入日", "検収予定月", "金額 ※価格交渉の有無（基本的には、起案部署で実施する）",
    "支払条件（現金・手形・割賦・その他）※支払い詳細記入", "起案部署名、確認印 ※部署長印必須", "添付資料の有無", "回議部署確認印", "決裁区分",
]
CONTRACT_RULES = {
    "contract": ["特注仕様又は開発機、又は500万以上の案件", "甲側記名捺印は生産本部長とする", "契約書の取り交わしは発注前とする",
                 "契約書の書面は2部発行とする", "一般稟議、契約書の他に契約稟議が必要"],
    "nda": ["新規契約、且つ特注仕様又は開発機", "社内機密に抵触する事項（図面・処方・能力等）", "甲側記名捺印は生産本部長とする",
            "契約書の取り交わしは発注前とする", "契約書の書面は2部発行とする", "一般稟議、契約書の他に契約稟議が必要"],
}
STAMP_TAX = [  # 機械製造契約書（請負）の収入印紙。(この金額以下, 税額)。秘密保持契約書は不要
    (10_000 - 1, 0), (1_000_000, 200), (2_000_000, 400), (3_000_000, 1_000), (5_000_000, 2_000),
    (10_000_000, 10_000), (50_000_000, 20_000), (100_000_000, 60_000), (500_000_000, 100_000),
]

# ---------------------------------------------------------------- 資本的支出か修繕費かの判定（参考資料シートのフロー）
# 上から順に聞き、YES で結論。amount があれば金額の質問は自動で答える
CAPEX_STEPS = [
    {"key": "lt200k", "q": "一の修理・改良に要した費用が 20万円未満か", "ref": "法基通7-8-3(1)", "yes": "修繕費",
     "hint": "10万円以上20万円未満の場合は少額資産。例：定期摩耗部品交換（定期OH）など", "auto": ("lt", 200_000)},
    {"key": "cycle3y", "q": "周期の短い費用（おおむね3年以内の周期）か", "ref": "法基通7-8-3(2)", "yes": "修繕費",
     "hint": "既往の実績などから、おおむね3年以内の周期で行うことが明らかな修理・改良"},
    {"key": "clear_capex", "q": "明らかに資本的支出の部分か", "ref": "法基通7-8-1", "yes": "資本的支出",
     "hint": "物理的付加・改造、改良・性能、耐久性ＵＰ、材質の向上"},
    {"key": "clear_repair", "q": "明らかに修繕費の部分か", "ref": "法基通7-8-2", "yes": "修繕費",
     "hint": "破損による修理・原状回復の為の費用・通常の維持管理の費用・移設にかかる費用（集中生産のための場合は資本的支出）"},
    {"key": "lt600k", "q": "60万円未満か", "ref": "法基通7-8-4(1)", "yes": "修繕費",
     "hint": "明らかに資本的支出の場合は、60万円未満・10%以下でも固定資産になる", "auto": ("lt", 600_000)},
    {"key": "le10pct", "q": "前期末取得価格の10%相当額以下か", "ref": "法基通7-8-4(2)", "yes": "修繕費",
     "hint": "固定資産番号を確認し、取得価格を調べる"},
    {"key": "substance", "q": "資本的支出か（実質判定）", "ref": "法人税法施行令132", "yes": "資本的支出", "no": "修繕費",
     "hint": "使用可能期間を延長させる部分、又は価額を増加させる部分に対応する金額は資本的支出"},
]
CAPEX_TEXT = [  # 判定画面に出す説明（参考資料シートの冒頭）
    "一の計画に基づき一の固定資産に対してする支出のうち、修理・改良を実施した場合、当該固定資産の価値を高め、又はその耐久性を増すこととなると認められる部分に対応する金額を「資本的支出」と言い、固定資産として編入処理を行う。",
    "一方、通常の維持管理に掛かる費用（定期的なオーバーホールや、建屋の塗替等）や、原状回復の為の費用は金額の多い少ないによらず修繕費となる。除却を伴い入替るようなものは、固定資産として編入処理を行う（例：フォークリフトバッテリー等の主となる部品）。",
    "見積書や納品書上の名目にかかわらず、実態で判断する必要がある。「修理」「オーバーホール」等の名目記載があったとしても、性能・耐久性ＵＰや物理的付加等明らかに資本的支出の部分があれば固定資産になる。",
    "明らかに資本的支出になるか、明らかに修繕費になるかはその都度判断が必要。判断に迷う場合は、事前に経理部に相談すること。",
]


def capex_judge(answers, amount=None):
    """answers = {key: "yes"/"no"}。結論（資本的支出 / 修繕費）と通った手順を返す。途中なら result は None。"""
    path = []
    for s in CAPEX_STEPS:
        a = answers.get(s["key"])
        if s.get("auto") and amount is not None:
            a = "yes" if amount < s["auto"][1] else "no"
        if a not in ("yes", "no"):
            return {"result": None, "path": path, "next": s["key"]}
        path.append({"key": s["key"], "answer": a})
        if a == "yes":
            return {"result": s["yes"], "path": path, "ref": s["ref"]}
        if s.get("no"):
            return {"result": s["no"], "path": path, "ref": s["ref"]}
    return {"result": None, "path": path}


def stamp_tax(amount):
    if not amount:
        return None
    for limit, tax in STAMP_TAX:
        if amount <= limit:
            return tax
    return 200_000


# ---------------------------------------------------------------- 金額・日付
def amount_of(r):
    """明細の合計 − 値引き（税抜・円）。"""
    items = r.get("items") or []
    total = sum(int(i.get("amount") or 0) for i in items)
    return total - int(r.get("discount") or 0) if items or r.get("discount") else None


def sen(yen):
    """円 → 千円（四捨五入）の表記。"""
    if yen is None:
        return ""
    return f"{int((yen + 500) // 1000):,}"


def yen(v):
    return "" if v is None else f"{int(v):,}"


def wareki(d, with_day=True):
    """'2026-12-01' → 令和8年12月1日。'2026-12' → 令和8年12月。空なら空欄の様式（令和　年　月　日）。"""
    if not d:
        return "令和　　年　　月　　日" if with_day else "令和　　年　　月"
    y, m = int(d[:4]), int(d[5:7])
    era = f"令和{y - 2018}年" if y >= 2019 else f"平成{y - 1988}年"
    if len(d) >= 10 and with_day:
        return f"{era}{m}月{int(d[8:10])}日"
    return f"{era}{m}月"


def seireki(d, with_day=True):
    if not d:
        return "　　年　　月　　日" if with_day else "　　年　　月"
    if len(d) >= 10 and with_day:
        return f"{int(d[:4])}年{int(d[5:7])}月{int(d[8:10])}日"
    return f"{int(d[:4])}年{int(d[5:7])}月"


def ringi_label(r):
    """（起案部署番号）稟第　－　号 の表記。"""
    no = r.get("ringi_no") or "　　－　　"
    return f"（{r.get('dept_code') or '起案部署番号'}）稟第 {no} 号"


def short_no(r):
    return f"稟第{r['ringi_no']}号" if r.get("ringi_no") else ""


# ---------------------------------------------------------------- 必要書類・注意
def check_row(purpose):
    return CHECK_ROW.get(purpose, purpose) if purpose else None


def required_docs(r):
    """提出資料チェックシートと契約書の条件から、この稟議に要る書類を返す。
    [{key, label, need: required/conditional/optional/none, file: 添付で出すもの(True), reason}]"""
    row = CHECK_SHEET.get(check_row(r.get("purpose")) or "")
    marks = list(row) if row else []
    out = []
    for i, key in enumerate(CHECK_COLS):
        m = marks[i] if marks else "○"
        need = {"○": "required", "△": "conditional", "－": "none", "任": "optional"}.get(m, "required")
        out.append({"key": key, "label": DOCS.get(key, key), "need": need, "file": key not in DOCS,
                    "reason": {"conditional": "機器、装置の場合必要", "optional": "任意", "none": "不要"}.get(need, "")})
    contract = r.get("contract_required") == "要"
    out.insert(1, {"key": "contract_ringi", "label": DOCS["contract_ringi"], "need": "required" if contract else "none",
                   "reason": "契約書を取り交わすとき必要" if contract else "契約書が要るときだけ"})
    out.append({"key": "contract", "label": DOCS["contract"], "need": "required" if contract and r.get("machine_contract", 1) else "none",
                "reason": "特注仕様・開発機、又は500万円以上" if contract else "契約書が要るときだけ"})
    out.append({"key": "nda", "label": DOCS["nda"], "need": "required" if contract and r.get("nda_required") else "none",
                "reason": "新規契約で特注仕様・開発機、社内機密に抵触する事項があるとき"})
    out.append({"key": "order", "label": DOCS["order"], "need": "after", "reason": "決裁後に発注するとき"})
    out.append({"key": "completion", "label": DOCS["completion"], "need": "after", "reason": "検収のとき"})
    return out


def default_docs(r):
    """印刷・Excel 出力で既定に選ぶ書類（いま要るもの）。"""
    keys = [d["key"] for d in required_docs(r) if d["key"] in DOCS and d["need"] in ("required", "conditional")]
    if r.get("status") in ("決裁済", "発注済", "検収完了"):
        keys.append("order")
    if r.get("status") in ("発注済", "検収完了"):
        keys.append("completion")
    return [k for k in DOC_ORDER if k in keys]


def contract_suggest(r):
    """契約書が要りそうか（機械製造契約書の条件）。"""
    amt = r.get("amount")
    return bool(r.get("custom_spec")) or (amt is not None and amt >= 5_000_000)


def warnings(r):
    """画面に出す注意（一般稟議フロー・チェックシートの※書き）。"""
    out = []
    amt, bt = r.get("amount"), r.get("budget_type")
    if amt is not None and bt:
        if bt == "予算内" and r.get("invest_class") and r["invest_class"] != "固定資産" and amt <= 500_000:
            out.append(("info", "予算内で資産とならない50万円以下の案件は、稟議の起案は不要です（一般稟議フロー 2.起案）。"))
        elif r.get("invest_class") == "固定資産" and amt < 200_000:
            out.append(("info", "資産扱いで20万円未満の案件は、稟議の起案は不要です。"))
    if amt is not None and amt >= 5_000_000:
        out.append(("warn", "500万円以上：起案部署が生産本部長に説明し、決裁伺いをすること。遠方（関西BF・九州BF等）は電話・メール等で生産本部長に事前連絡すること。"))
    if amt is not None and amt > 10_000_000:
        out.append(("warn", "一件の支払が1千万円超：決裁承認後速やかに支払予定通知書を経理部長へ提出すること。"))
    if contract_suggest(r) and r.get("contract_required") != "要":
        out.append(("warn", "特注仕様・開発機、又は500万円以上の案件は機械製造契約書が必要です（契約書を「要」にしてください）。"))
    if r.get("contract_required") == "要":
        out.append(("info", "契約書は稟議書の決裁後、発注前に取り交わすこと。一般稟議書のほかに契約稟議書が必要です。"))
    if bt == "予算内" and r.get("budget_amount") and amt is not None:
        budget = int(r["budget_amount"]) * 1000
        if budget and abs(amt - budget) >= budget * 0.1:
            out.append(("warn", f"予算金額（{int(r['budget_amount']):,}千円）と起案金額（{sen(amt)}千円）に差があります。目論見書に理由を記載すること。"))
    if bt == "予算内" and not r.get("budget_month"):
        out.append(("info", "予算内の場合は、年計予算の計画月と計画金額を書き入れること。"))
    if r.get("purpose") == "更新":
        out.append(("info", "更新：除却損計画の作成が必要です。目論見書に前回との金額比較・除却機の簿価額を記載すること。"))
    if r.get("purpose") == "効率":
        out.append(("info", "効率：効果は生産予算への組み入れが必要です。"))
    if r.get("purpose") in ("修繕", "消耗", "更新") and not r.get("invest_class"):
        out.append(("info", "資本的支出か修繕費か迷うときは「投資区分の判定」で確かめてください。"))
    return out


def stamp_skips(r):
    """決裁上申の押印欄のうち不要（／）にする欄。保存した値がなければ決裁区分の初期値。"""
    if r.get("skip_stamps") is not None:
        return r["skip_stamps"]
    return DEFAULT_SKIP.get(r.get("approval_level") or "", ["shacho", "blank", "senmu"])


# ---------------------------------------------------------------- 作業記録（検収完了で設備ごとに作る）
def record_values(r, eq_count=1):
    done = (r.get("docs") or {}).get("completion", {}).get("completed_on") or r.get("delivery_date") or dt.date.today().isoformat()
    reason = r.get("summary") or None
    if eq_count > 1 and r.get("amount") is not None:
        reason = "\n".join(filter(None, [reason, f"（稟議の合計 {yen(r['amount'])}円・設備 {eq_count} 台分）"]))
    return {
        "kind": "工事", "status": "完了", "done_date": done[:10],
        "content": f"【稟議】{r.get('title') or ''}".strip(),
        "reason": reason, "result": " ".join(filter(None, [short_no(r), r.get("vendor")])) or None,
        "cost": r.get("amount") if eq_count == 1 else None, "author": r.get("author"),
    }


# ---------------------------------------------------------------- 印刷（HTML）
PRINT_CSS = """
@page { size: A4 portrait; margin: 10mm 12mm; }
* { box-sizing: border-box; }
body { margin: 0; background: #e9ecef; color: #000; font: 10pt/1.35 "Yu Mincho", "MS Mincho", serif; }
.bar { position: sticky; top: 0; display: flex; gap: 8px; justify-content: center; padding: 10px; background: #eef1f4; border-bottom: 1px solid #ccd; font-family: "Yu Gothic", sans-serif; z-index: 2; }
.bar button { font: inherit; font-size: 15px; padding: 6px 18px; cursor: pointer; }
.page { width: 186mm; min-height: 270mm; margin: 8mm auto; padding: 0; background: #fff; box-shadow: 0 0 0 10mm #fff, 0 2px 12mm rgba(0,0,0,.25); page-break-after: always; position: relative; }
.page:last-child { page-break-after: auto; }
.g { font-family: "Yu Gothic", "Meiryo", sans-serif; }
h1 { font-size: 17pt; letter-spacing: .6em; text-align: center; margin: 2mm 0; font-weight: normal; }
h1.s { letter-spacing: .15em; }
table.f { border-collapse: collapse; width: 100%; table-layout: fixed; }
table.f td, table.f th { border: 1px solid #000; padding: .6mm 1.4mm; vertical-align: middle; font-weight: normal; }
table.f th { text-align: center; }
.c { text-align: center; } .r { text-align: right; } .l { text-align: left; }
.top { vertical-align: top !important; }
.small { font-size: 8pt; } .tiny { font-size: 7pt; }
.opt { display: inline-block; padding: 0 1.2mm; margin: 0 .4mm; }
.opt.on { border: 1.3px solid #000; border-radius: 50%; }
.slash { background: linear-gradient(to top right, transparent calc(50% - .7px), #000 50%, transparent calc(50% + .7px)); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.dash td { border-top-style: dashed !important; }
.u { border-bottom: 1px solid #000; display: inline-block; min-width: 40mm; padding: 0 1mm; }
.box { border: 1px solid #000; padding: 1.5mm 2mm; white-space: pre-wrap; }
.pre { white-space: pre-wrap; }
.stampbox { display: inline-grid; grid-auto-flow: column; border: 1px solid #000; }
.stampbox div { width: 21mm; text-align: center; border-left: 1px solid #000; }
.stampbox div:first-child { border-left: 0; }
.stampbox b { display: block; font-weight: normal; border-bottom: 1px solid #000; font-size: 8.5pt; }
.stampbox span { display: block; height: 16mm; font-size: 8pt; color: #666; }
.sec { margin: 4mm 0 1mm; }
.ind { margin-left: 12mm; }
.line { display: flex; align-items: flex-end; gap: 3mm; border-bottom: 1px solid #000; padding: 1.2mm 0 .4mm; margin: 2mm 0; font-weight: bold; }
.line > :first-child { width: 44mm; }
.contract p { margin: 0 0 .8mm; text-indent: 0; }
.contract h3 { font-size: 10pt; margin: 3mm 0 .8mm; font-weight: bold; }
.blank-mark { position: absolute; top: -6mm; right: 0; font: 8pt "Yu Gothic", sans-serif; color: #888; }
@media print { body { background: #fff; } .bar { display: none; } .page { margin: 0; box-shadow: none; } }
"""


def _e(v):
    return html.escape("" if v is None else str(v))


def _opts(options, cur):
    cur = cur if isinstance(cur, (list, tuple, set)) else [cur]
    return "・".join(f'<span class="opt{" on" if o in cur else ""}">{_e(o)}</span>' for o in options)


def _lines(text, n):
    """テキストを n 行の枠に収める（多い分は最後の行に続ける）。"""
    rows = (text or "").splitlines() or [""]
    if len(rows) > n:
        rows = rows[:n - 1] + [" ".join(rows[n - 1:])]
    return rows + [""] * (n - len(rows))


def _items(r, n):
    """明細を n 行に。多いときは最後の行を「その他 x 件」にまとめる。"""
    items = [i for i in (r.get("items") or []) if any(i.get(k) not in (None, "") for k in ("desc", "qty", "unit_price", "amount"))]
    if len(items) > n:
        rest = items[n - 1:]
        items = items[:n - 1] + [{"desc": f"その他 {len(rest)} 件（明細は見積書のとおり）", "amount": sum(int(i.get("amount") or 0) for i in rest)}]
    return items + [{}] * (n - len(items))


def _qty(i):
    q = i.get("qty")
    if q in (None, ""):
        return ""
    q = float(q)
    return (f"{int(q):,}" if q.is_integer() else f"{q:,}") + (i.get("unit") or "")


def _page(inner, blank):
    return f'<div class="page">{"<div class=blank-mark>白紙</div>" if blank else ""}{inner}</div>'


def print_ringi(r, co, contract=False):
    stamps_skip = set(stamp_skips(r))
    title = "一　般　稟　議　書" + ("（契約）" if contract else "") + ("【除却】" if r.get("disposal") else "")
    st = "".join(f'<td class="{"slash" if k in stamps_skip else ""}" style="height:11mm"></td>' for k, _ in STAMPS)
    summary = "".join(f'<tr><td colspan="10" class="pre" style="height:6.2mm">{_e(t)}</td></tr>' for t in _lines(r.get("summary"), 3))
    items = "".join(f"""<tr class="dash" style="height:6.2mm"><td colspan="6">{_e(i.get("desc"))}</td><td class="r">{_e(_qty(i))}</td>
        <td class="r">{_e(yen(i.get("unit_price")))}</td><td colspan="2" class="r">{_e(yen(i.get("amount")))}</td></tr>""" for i in _items(r, 4))
    circ = (r.get("circulation") or []) + [{}] * 3
    circ_rows = "".join(f"""<tr><td colspan="2" style="height:12mm">{_e(c.get("dept"))}</td><td class="c small">{_e(seireki(c.get("date"))[5:] if c.get("date") else "")}</td>
        {f'<td rowspan="3" class="c" style="width:8mm">意<br><br>見</td><td rowspan="3" colspan="6" class="top pre">{_e(r.get("opinion"))}</td>' if n == 0 else ""}</tr>"""
        for n, c in enumerate(circ[:3]))
    budget = r.get("budget_type")
    bm = f'{int(r["budget_month"][5:7])}月' if budget == "予算内" and r.get("budget_month") else "　　月"
    ba = f'{int(r["budget_amount"]):,}千円' if budget == "予算内" and r.get("budget_amount") else "　　千円"
    pay = _opts(PAYMENTS if not contract else ["現金", "手形", "割賦", "その他"], r.get("payment") if not contract or r.get("payment") != "でんさい" else "手形")
    if r.get("payment_note"):
        pay += f'　<span class="small">（{_e(r["payment_note"])}）</span>'
    files = r.get("attachments")
    pages = f'{r["attach_pages"]}' if r.get("attach_pages") else "　　"
    amt = r.get("amount")
    disc = int(r.get("discount") or 0)
    return f"""
<div class="small">様式　3-1　（＊　起案者は、案件の要決裁者を確認し、不要押印欄に／印をマークする。）</div>
<table class="f">
  <colgroup><col style="width:10%"><col style="width:8.5%"><col style="width:8.5%"><col style="width:8.5%"><col style="width:8.5%"><col style="width:8.5%"><col style="width:19%"><col style="width:9.5%"><col style="width:9.5%"><col style="width:9.5%"></colgroup>
  <tr><td colspan="6" class="c">{_e(ringi_label(r))}</td><td class="c">起案年月日</td><td colspan="3" class="c">{wareki(r.get("drafted_on"))}</td></tr>
  <tr><td colspan="10" class="c" style="font-size:15pt;letter-spacing:.5em;padding:1.5mm">{title}</td></tr>
  <tr><td></td>{"".join(f'<td class="c small">{"" if k == "blank" else _e(l)}</td>' for k, l in STAMPS)}<td class="c">決裁年月日</td><td colspan="3" class="c">{wareki(r.get("decided_on"))}</td></tr>
  <tr><td class="c" style="height:11mm">査閲</td>{"<td></td>" * 5}<td class="c">決裁番号</td><td colspan="3" class="c">{_e(r.get("decision_no") or "－")}</td></tr>
  <tr><td class="c small">決裁<br>上申</td>{st}<td class="c">起案部署名</td><td class="c">部長</td><td class="c">課長</td><td class="c">担当</td></tr>
  <tr><td colspan="3" class="c">実施後の報告</td><td colspan="3" class="c">{_opts(["要", "不要"], r.get("report_required"))}</td>
      <td class="c">{_e(r.get("dept") or "")}<br>{_e(r.get("plant") or co.get("plant") or "　　")}工場</td><td style="height:13mm"></td><td></td><td></td></tr>
  <tr><td rowspan="2" class="c">件<br>名</td><td rowspan="2" colspan="6" style="font-size:12pt">{_e(r.get("title"))}</td>
      <td colspan="3" class="c">{_opts(["予算内", "予算外"], budget)}<br>{bm}　{ba}</td></tr>
  <tr><td colspan="3" class="c">契約書　{_opts(["要", "不要"], r.get("contract_required"))}</td></tr>
  <tr><td colspan="10">１．目的：　{_opts(PURPOSES, r.get("purpose"))}</td></tr>
  <tr><td colspan="10">２．概要：</td></tr>
  {summary}
  <tr><td colspan="10">３．投資金額：　{_e(sen(amt)) or "　　"}千円</td></tr>
  <tr><td colspan="10">４．相手先：　{_e(r.get("vendor"))}</td></tr>
  <tr><td colspan="10">５．投資区分：　{_opts(INVEST_CLASSES, r.get("invest_class"))}</td></tr>
  <tr><td colspan="10">６．納入日（納期）：　{_e(seireki(r.get("delivery_date")) if r.get("delivery_date") else "")}</td></tr>
  <tr><td colspan="10">７．検収予定月：　{_e(seireki(r.get("acceptance_month"), False) if r.get("acceptance_month") else "")}</td></tr>
  <tr><th colspan="6">摘　　要</th><th>数　量</th><th>単　価</th><th colspan="2">金　　額</th></tr>
  {items}
  <tr class="dash"><td colspan="6" class="r">〔値引き〕</td><td></td><td></td><td colspan="2" class="r">{f"－{disc:,}" if disc else ""}</td></tr>
  <tr><td colspan="6"></td><td colspan="2" class="c">【　合計　】</td><td colspan="2" class="r">{yen(amt) or "0"}円</td></tr>
  <tr><td colspan="10">（支払条件）　{pay}</td></tr>
  <tr><td colspan="10" class="small">＊　一件の支払が1千万円超の場合は、決裁承認後速やかに別紙の支払予定通知書を　経理部長へ提出することを要す。</td></tr>
  <tr><td colspan="3" class="c">添付書類</td><td colspan="7">　{_opts(["有", "無"], files)}　　　合計　{pages}　枚</td></tr>
  <tr><td colspan="2" class="c">回議部署名</td><td class="c small">押印と<br>月日</td><td colspan="7" style="border-bottom:0"></td></tr>
  {circ_rows}
  <tr><td colspan="3" class="c">決裁内容</td><td colspan="7" class="c">{_opts(DECISIONS, r.get("decision_result"))}</td></tr>
  <tr><td colspan="3" class="c">総務部記入欄</td><td colspan="7">管理台帳に登録（日付順に登録）登録№ <span class="u" style="min-width:30mm">{_e(r.get("registration_no"))}</span>　{_e(seireki(r.get("registered_on")) if r.get("registered_on") else "　　年　　月　　日")}</td></tr>
</table>"""


def print_mokuromi(r, co):
    m = (r.get("docs") or {}).get("mokuromi", {})
    purposes = ["遵法", "品質", "更新", "効率", "環境", "新規"]
    cur = r.get("purpose")
    env = _opts(["作業環境", "地球環境"], m.get("env_kind")) if cur == "環境" else "作業環境　・　地球環境"
    p_html = "（ " + "・".join(f'<span class="opt{" on" if p == cur else ""}">{p if p != "環境" else f"環境（{env}）"}</span>' for p in purposes)
    p_html += f'・<span class="opt{" on" if cur in ("修繕", "消耗") else ""}">修繕、消耗</span> ）・<span class="opt{" on" if cur == "その他" else ""}">その他</span>'
    budget = r.get("budget_type") or ""
    if budget == "予算内":
        budget += "　" + "　".join(filter(None, [seireki(r["budget_month"], False) if r.get("budget_month") else "",
                                               f'{int(r["budget_amount"]):,}千円' if r.get("budget_amount") else ""]))
    who = " ".join(filter(None, [f"{r.get('plant') or co.get('plant')}工場：", m.get("author") or r.get("author")]))
    return f"""
<h1 style="letter-spacing:.2em">目論見書</h1>
<div class="r">{_e(seireki(m.get("created_on") or r.get("drafted_on")))}<br>{_e(who)}</div>
<div style="margin:6mm 0 4mm 14mm">件名：<span class="u" style="min-width:110mm">{_e(r.get("title"))}</span></div>
<div class="sec">１．目的<br>※投資予算編成で決めてある</div><div class="ind">{p_html}</div>
<div class="sec">２．現状と概要</div><div class="ind box" style="min-height:20mm">{_e(m.get("current") or r.get("summary"))}</div>
<div class="sec">３．目論見（効果）</div><div class="ind box" style="min-height:52mm">{_e(m.get("effect"))}</div>
<div class="sec">４．投資金額</div><div class="ind">{_e(sen(r.get("amount"))) or "　　　"}　千円</div>
<div class="sec">５．予算内・外<br>※予算内の場合、予算月も記載</div><div class="ind">{_e(budget)}</div>
<div class="sec">６．投資科目</div><div class="ind">（ {_opts(MOKUROMI_ITEMS, m.get("invest_item") or r.get("invest_class"))} ）</div>
<div class="sec">７．納期、工期</div><div class="ind">{_e(m.get("schedule") or (seireki(r["delivery_date"]) if r.get("delivery_date") else ""))}</div>
<div class="sec">８．発注先</div><div>業者名：{_e(r.get("vendor"))}</div>
<div class="sec">９．その他</div><div class="ind pre">{_e(m.get("other"))}</div>
<div class="r" style="margin-top:8mm"><div class="stampbox"><div><b>部署長</b><span>/　/</span></div><div><b>担当</b><span>/　/</span></div></div></div>"""


def print_env(r, co):
    v = (r.get("docs") or {}).get("env", {})
    budget = _opts(["予算内", "予算外"], r.get("budget_type"))

    def row(no, text, opts, key, after=""):
        return f'<tr><td class="c">{no}</td><td>{text}</td><td colspan="3" class="c">{_opts(opts, v.get(key))}{after}</td></tr>'
    return f"""
<div class="g" style="display:flex;align-items:baseline;gap:8mm"><span class="small">EMF002-005</span><span style="font-size:15pt">環境影響評価チェックシート</span><span class="small" style="margin-left:auto;color:#666">第１版　H24.02.27</span></div>
<div class="r" style="margin:2mm 0"><div class="stampbox"><div><b>部署長</b><span>/　/</span></div><div><b>担当</b><span>/　/</span></div></div></div>
<div class="g">工場（　{_e(r.get("plant") or co.get("plant"))}　）　　{budget}</div>
<table class="f g"><tr><th>対象物</th><th>メーカー、能力等</th><th>設置場所</th></tr>
  <tr><td style="height:14mm">{_e(v.get("target") or r.get("title"))}</td><td>{_e(v.get("maker"))}</td><td>{_e(v.get("place"))}</td></tr></table>
<table class="f g" style="margin-top:5mm"><colgroup><col style="width:6%"><col style="width:52%"><col><col><col></colgroup>
  <tr><td></td><td>　設備導入、更新の確認</td><td colspan="3">該当項目に ○</td></tr>
  {row(1, "省エネ、省資源、廃棄物抑制に有効", ["省エネ", "省資源", "廃棄物"], "q1")}
  {row(2, "近隣住環境への影響はないか？", ["騒音", "臭気", "該当無し"], "q2")}
  {row(3, "法規制等の確認（環境関連法規制早見表 使用）<br>届出、有資格者、教育訓練は必要か？", ["該当無し", "該当"], "q3", "<div class=small>該当 → 順守評価表・該当法規の別紙へ登録</div>")}
  {row(4, "異常時、緊急時に重大な環境影響（汚染、火災など）が発生しないか", ["しない", "する"], "q4", "<div class=small>する → 予防処置・緊急事態対応手順作成</div>")}
  {row(5, "使用した際、廃棄物に大きな変化はないか", ["しない", "する"], "q5", "<div class=small>する → 対策</div>")}
  {row(6, "定期的に監視測定が新たに必要になるか", ["しない", "する"], "q6", "<div class=small>する → 管理手順作成</div>")}
</table>
<table class="f g" style="margin-top:5mm"><colgroup><col style="width:6%"><col style="width:58%"><col><col></colgroup>
  <tr><td></td><td>　設備除却、廃棄の確認</td><td colspan="2">該当項目に ○</td></tr>
  {''.join(f'<tr><td class="c">{n}</td><td>{t}</td><td colspan="2" class="c">{_opts(["なし", "あり"], v.get(k))}</td></tr>' for n, t, k in [
      (7, "工事の際に、汚染や騒音の発生はないか", "q7"), (8, "設備を廃棄する際、油やガスの抜き取りなどが必要か", "q8"), (9, "新たな廃棄物処理業者の契約が必要か", "q9")])}
</table>
<div class="g" style="margin-top:6mm"><span class="box" style="display:inline-block">評価結果</span></div>
<div class="g" style="margin:2mm 0">著しい環境側面の登録が　{_opts(["必要", "不要"], v.get("significant"))}</div>
<div class="g">対応指示　等</div><div class="box g" style="min-height:45mm">{_e(v.get("instruction"))}</div>"""


def print_acceptance(r, co):
    v = (r.get("docs") or {}).get("acceptance", {})
    delivery = v.get("delivery_month") or (r.get("delivery_date") or "")[:7]
    done = v.get("completion_month") or r.get("acceptance_month")
    conds = [
        "検収は、乙が甲に最終提出した見積書・図面（承認図）・仕様書（承認仕様書）（設計図書という）に基づき実施する。尚、甲は乙の立ち会いが必要な場合または、乙から申し入れがあった場合には、双方の立ち会いで検収を実施する。",
        "検収を実施し、乙の設計図書に相違がない事を確認した場合には、甲はすみやかに検収完了書を乙と取り交わす。",
        "乙が原因で検収が遅延した場合、乙は責任（費用含む）をもって、検収完了まで努力すること。尚、甲が原因で遅延した場合、甲は責任（費用含む）をもって検収完了まで努力する。",
        "検収を完了するまで、甲は乙へ支払を行わない。甲が原因で検収が遅滞した場合、誠意をもって別途協議する。",
        "甲が発行した検収完了書を、甲と乙が取り交わした段階で検収完了とする。",
    ]
    return f"""
<div class="g" style="margin-top:4mm"><span class="u" style="min-width:80mm;font-size:12pt">{_e(r.get("vendor"))}</span>　御中</div>
<h1 class="s g" style="margin:8mm 0">検収の条件</h1>
<p class="g">　{_e(co.get("company"))}（以下、甲という）は、取引先（以下、乙という）が納品する次の物件（件名）について、下記の条件で検収を実施する。</p>
<table class="f g" style="width:150mm;margin:4mm auto"><colgroup><col style="width:38%"><col></colgroup>
  <tr><td>件　　　　名</td><td>{_e(r.get("title"))}</td></tr>
  <tr><td>納入予定年月日</td><td>{_e(wareki(delivery, False) if delivery else "令和　　年　　月")}</td></tr>
  <tr><td>検収完了予定年月日</td><td>{_e(wareki(done, False) if done else "令和　　年　　月")}</td></tr>
  <tr><td>検収立ち会い</td><td>{_opts(["要", "不要"], v.get("attend"))}</td></tr></table>
<h2 class="g" style="font-size:12pt;margin:6mm 0 2mm">条　　件</h2>
<ol class="g" style="padding-left:7mm">{"".join(f'<li style="margin-bottom:2.5mm">{c}</li>' for c in conds)}</ol>
<p class="g">　以上の条件にもとづいて、甲　乙　双方が検収を行う。</p>
<div class="g r" style="margin:4mm 0">{_e(wareki(v.get("issued_on")))}</div>
<div class="g" style="margin-left:30mm;line-height:1.9">＜甲＞　{_e(co.get("address"))}<br>　　　　{_e(co.get("company"))}　{_e(r.get("plant") or co.get("plant"))}工場<br>
  　　　　工場長　{_e(co.get("plant_manager"))}<span style="margin-left:30mm">印</span></div>
<div class="g" style="margin:6mm 0 0 30mm;line-height:1.9">＜乙＞<br>　　　　{_e(r.get("vendor"))}<br><br><span style="margin-left:80mm">印</span></div>
<p class="g small" style="margin-top:6mm">上記の条件内容を確認して頂き、社名、捺印の上、FAX又は電子ファイル(PDF)にてご返送お願い致します。<br>
  <span style="margin-left:30mm">工場FAX：{_e(co.get("fax"))}</span><br><span style="margin-left:30mm">メールアドレス：{_e(co.get("email"))}</span></p>"""


def print_order(r, co):
    v = (r.get("docs") or {}).get("order", {})
    items = "".join(f"""<tr class="dash" style="height:7mm"><td colspan="4">{_e(i.get("desc"))}</td><td class="r">{_e(_qty(i))}</td><td class="r">{_e(yen(i.get("unit_price")))}</td>
        <td colspan="2" class="r">{_e(yen(i.get("amount")))}</td></tr>""" for i in _items(r, 4))
    disc = int(r.get("discount") or 0)
    est = v.get("estimate_date")
    delivery = v.get("delivery_month") or (r.get("delivery_date") or "")[:7]
    terms = (v.get("terms") or co.get("order_terms") or "").splitlines()
    plant = r.get("plant") or co.get("plant")
    return f"""
<div class="g r">{_e(seireki(v.get("ordered_on")))}</div>
<div class="g" style="margin-top:3mm"><span class="u" style="min-width:75mm;font-size:12pt">{_e(r.get("vendor"))}</span>　御中</div>
<h1 class="g" style="margin:8mm 0">注　文　書</h1>
<div class="g" style="display:grid;grid-template-columns:1fr 1.15fr;gap:6mm;align-items:start">
  <div><div class="u" style="min-width:70mm">注文番号（稟議NO）　{_e(short_no(r))}</div>
    <p style="margin-top:8mm">　{_e(seireki(est) if est else "　　年　　月　　日")}付御見積書に対し<br>　下記の通り注文致します。<br>　（見積NO．{_e(v.get("estimate_no") or "　　　　　　")}）</p>
    <p style="margin-top:6mm;font-weight:bold">消費税抜き合計金額</p>
    <div class="u r" style="min-width:70mm;font-size:13pt;font-weight:bold">¥{yen(r.get("amount")) or "0"}　円</div></div>
  <div><table class="f"><colgroup><col style="width:30%"><col></colgroup>
    <tr><td class="c">納品期日</td><td>{_e(seireki(delivery, False) if delivery else "　　年　　月")}</td></tr>
    <tr><td class="c">納入場所</td><td class="r">{_e(v.get("place") or plant)}工場</td></tr>
    <tr><td class="c top">支払条件</td><td class="pre small">{_e(chr(10).join(terms))}</td></tr></table>
    <table style="margin-top:4mm;width:100%;font-size:9.5pt"><tr><td style="width:24%">事業所名</td><td>{_e(co.get("company_short"))}　{_e(plant)}工場</td></tr>
      <tr><td>代表者名</td><td>{_e(v.get("rep") or co.get("rep_name"))}<span style="float:right;color:#888">印</span></td></tr>
      <tr><td>担当者名</td><td>{_e(v.get("staff") or r.get("author"))}<span style="float:right;color:#888">印</span></td></tr>
      <tr><td>TEL</td><td>{_e(co.get("tel"))}</td></tr><tr><td>FAX</td><td>{_e(co.get("fax"))}</td></tr></table></div>
</div>
<table class="f g" style="margin-top:5mm"><colgroup><col span="4" style="width:10%"><col style="width:16%"><col style="width:16%"><col span="2" style="width:14%"></colgroup>
  <tr><th colspan="4">件　　名</th><th>数　　量</th><th>単　　価</th><th colspan="2">金　　額</th></tr>
  {items}
  <tr class="dash"><td colspan="4" class="c">〔値引き〕</td><td></td><td></td><td colspan="2" class="r">{f"－{disc:,}" if disc else ""}</td></tr>
  <tr><td colspan="4" class="c">合　　計</td><td class="slash"></td><td class="slash"></td><td colspan="2" class="r">{yen(r.get("amount")) or "0"}</td></tr></table>
<p class="g small">＊　受注確認のため、下記の請書に記入・捺印のうえFAX又は電子ファイル(PDF)にてご返送お願い致します。<br>
  <span style="margin-left:30mm">工場FAX：{_e(co.get("fax"))}</span>　　メールアドレス：{_e(co.get("email"))}</p>
<div class="g c small" style="border-top:1px dashed #000;margin:6mm -4mm 2mm">切り取り線</div>
<div class="g r">　　年　　月　　日</div>
<h1 class="g" style="margin:2mm 0 8mm">注　文　請　書</h1>
<p class="g">　{_e(seireki(v.get("ordered_on")) if v.get("ordered_on") else "　　年　　月　　日")}付　注文番号　{_e(short_no(r) or "　　　　")}　について注文書の記載内容通り<br>　　　受注いたしました。</p>
<div class="g" style="margin:22mm 0 0 40mm;border-bottom:1px solid #000;display:flex;justify-content:space-between"><b>貴 社 名</b><span style="color:#888">印</span></div>"""


def print_completion(r, co):
    v = (r.get("docs") or {}).get("completion", {})
    rows = (v.get("rows") or []) + [{}] * 5
    plant = r.get("plant") or co.get("plant")
    sig = lambda label, who: f'<div class="line"><span>{label}</span><span style="flex:1">{_e(who)}</span><span style="color:#888;font-weight:normal">印</span></div>'
    return f"""
<div class="g r">{_e(seireki(v.get("issued_on")))}</div>
<div class="g" style="margin-top:3mm"><span class="u" style="min-width:75mm;font-size:12pt">{_e(r.get("vendor"))}</span>　御中</div>
<h1 class="g" style="margin:6mm 0">検　収　完　了　書</h1>
<p class="g" style="font-weight:bold">設計図書とおりの内容と認められましたので検収を完了いたします。<br>　※但し、検収後に当方に原因のあった場合を除き問題が<br>　　発生した場合は誠意を持って無償で対応して頂きます。</p>
<div class="g" style="width:130mm;margin:5mm auto 0">
  <div class="line"><span>稟議書NO</span><span style="flex:1">{_e(r.get("ringi_no"))}</span><span>号</span></div>
  <div class="line"><span>件　　名</span><span style="flex:1;font-weight:normal">{_e(r.get("title"))}</span></div>
  <div class="line"><span>消費税抜き金額</span><span style="flex:1;font-weight:normal">{"¥" + yen(r.get("amount")) if r.get("amount") is not None else ""}</span></div>
  <div class="line"><span>納入年月日</span><span style="flex:1;font-weight:normal">{_e(seireki(v.get("delivered_on") or r.get("delivery_date")))}</span></div>
  <div class="line"><span>検収完了日</span><span style="flex:1;font-weight:normal">{_e(seireki(v.get("completed_on")))}</span></div>
  {sig("検収立会い者名　甲", v.get("attendee1"))}{sig("　　　　　　　　甲", v.get("attendee2"))}{sig("　　　　　　　　乙", v.get("vendor_attendee"))}
  {sig("取扱仕様書受領者名 甲", v.get("receiver"))}
</div>
<table class="f g" style="margin-top:5mm"><tr><th style="width:31%">項　目</th><th style="width:31%">計　画</th><th>実　績</th><th>差　異</th></tr>
  {"".join(f'<tr class="dash"><td style="height:7mm">{_e(x.get("item"))}</td><td>{_e(x.get("plan"))}</td><td>{_e(x.get("actual"))}</td><td>{_e(x.get("diff"))}</td></tr>' for x in rows[:5])}</table>
<div class="g r" style="margin-top:4mm">{_e(seireki(v.get("issued_on")))}</div>
<div class="g" style="margin-left:22mm;line-height:1.9">＜甲＞　{_e(co.get("address"))}<br>　　　　{_e(co.get("company"))}　{_e(plant)}工場<br>
  　　　　工場長　{_e(co.get("plant_manager"))}<span style="margin-left:40mm">印</span></div>
<div class="g" style="margin:4mm 0 0 22mm;line-height:1.9">＜乙＞<br>　　　　{_e(r.get("vendor"))}<br><span style="margin-left:90mm">印</span></div>
<p class="g small">＊上記の　乙　欄に記入・捺印の上、FAX又は電子ファイル(PDF)にてご返送お願い致します。<br>
  <span style="margin-left:30mm">工場FAX：{_e(co.get("fax"))}</span>　　メールアドレス：{_e(co.get("email"))}</p>"""


MACHINE_ARTICLES = [
    ("第 １ 条　（契約の対象）", ["甲は乙に対して本機械の製作を注文し、その納入を受けることとする。"]),
    ("第 ２ 条　（売買代金）", ["１．本機械の売買価格は、金{price}円とする。ただし、消費税は上記金額とは別に徴収する。なお、消費税率については本機械の引渡日における税率によるものとする。",
                          "２．上記金額については、荷造運搬費、据付調整費、試運転調整費、その他本機械設置に関わる一切の費用を含むものとする。"]),
    ("第 ３ 条　（引き渡し及び検査）", ["１．乙は、製作した本機械を甲の注文書に基づき双方で取り決めた期間内で甲へ納入する。",
                                "２．乙は、本機械の納入後、甲の立ち合いの下一定期間稼働運転を行い、本機械の品質及び性能を検査するものとする。",
                                "３．本機械の引き渡しは、前項の検査の結果、甲において仕様書通りの品質及び性能を有すると認めたときに完了するものとする。"]),
    ("第 ４ 条　（支払方法）", ["甲は、乙に対して本機械の代金を別途定めた決済方法により、乙の請求書に基づきこれを支払うものとする。"]),
    ("第 ５ 条　（所有権の移転）", ["甲の検査に合格した本機械については受け渡しが完了したものとして、その所有権は乙から甲に移転する。"]),
    ("第 ６ 条　（仕様・承認図等の指定）", ["１．乙は、甲の設計または甲が個々の品種について指示する質、形状、サイズ、その他の規格仕様に従い、本機械を製作して甲に納入する。",
                                  "２．機器の仕様については別途仕様書及び承認図面を取り交わすこととし、乙は本機械が仕様書通りの品質及び性能を有し、且つ承認図面通りの規格であることを保証する。",
                                  "３．万が一、仕様書又は承認図面の内容に変更が生じた場合は、甲・乙協議の上、再度契約書又は承認図面を取り交わすこととする。"]),
    ("第 ７ 条　（品質保証）", ["乙は、本機械の引き渡しのときから1年間は指定品に隠れた瑕疵があることが発生されたときは、直ちに代替品と交換するものとする。"]),
    ("第 ８ 条　（支払の保留）", ["甲は、乙の納入遅延、品質不良、その他乙に責めに帰すべき事由により損害を蒙る恐れがあると認めたときは、その予想される損害額の限度において、乙に対する本機械の代金の支払いを全額又は一部保留することができる。"]),
    ("第 ９ 条　（機密保持）", ["甲・乙は、契約の有効期間中は勿論、その終了後においてもこの契約又は個別契約により相手方から知り得た技術上あるいは業務上の機密を保持し、相手方の書面による承諾がない限り他に開示してはならない。"]),
    ("第 １０ 条　（損害の賠償）", ["甲又は乙が、この契約に違反し、相手方が損害を被った場合は、相手方はその損害の賠償を請求出来る。"]),
    ("第 １１ 条　（暴力団等反社会的勢力の排除）", ["１．乙は甲に対し、本件契約時において乙が暴力団等の反社会的勢力に該当しないことを表明し、かつ将来にわたっても該当しないことを確約する。",
                                         "２．甲は、乙が暴力団等反社会的勢力に属すると判明した場合、催告をすることなく、本件契約を解除することができる。"]),
    ("第 １２ 条　（解除）", ["甲は、以下の事由が生じたときには、乙への書面による通知により、本契約を解除することができる。",
                        "①乙において、理由の如何を問わず本機械の引き渡しが不可能となったとき。",
                        "②乙の本機械の引渡の遅延に対し、甲が相当の期間を定めて催告しても引き渡しがなされなかったとき。",
                        "③甲において、一定期間稼働運転を行っても、第3条第3項に定める本機械の引渡しが不可能と判断されたとき。"]),
    ("第 １３ 条　（管轄裁判所）", ["この契約あるいは個別契約により生ずる紛争については、甲の本店を管轄する{court}または簡易裁判所を管轄裁判所とする。"]),
    ("第 １４ 条　（協議事項）", ["甲・乙は、この契約あるいは個別契約の条項に関し解釈上の疑義が生じた時、又は定めのない事項については商習慣による他は、信義誠実の原則に基づき、協議解決する。"]),
]
NDA_ARTICLES = [
    ("第１条　機密保持対象事項", ["１　甲及び乙は、本契約遂行の過程で知り得た相手方の技術情報及び相手方の事業活動に有用な営業上の情報を厳に秘密として保有し、第三者に開示、漏洩してはならないものとし、また、本契約の目的以外に使用してはならない。本契約において秘密保持の対象とされる事項（以下秘密事項という）は、図面及び甲の製造工法に関する技術上の知り得た情報全般に関わる事項を指す。",
                          "{drawings}",
                          "２　前項の規定にもかかわらず、甲及び乙は、次の各号のいずれかに該当することを証明できる情報については、同項に定めるいずれの義務も負わないものとする。",
                          "（1）開示、提供の際に既に公知となっている情報", "（2）開示、提供以前に既に保有していた情報",
                          "（3）開示、提供後に自己の責に帰すべからざる事由により公知となった情報", "（4）開示、提供後に自己の独自の開発により知得した情報",
                          "（5）開示、提供後に正当な権限を有する第三者から秘密保持の義務を負わずに適法に知得した情報"]),
    ("第２条　第三者に対する開示等の禁止", ["乙は本秘密事項を第三者に開示及び漏洩並びに、設計、製作、販売の業務をしてはならない。但し、第三者が別のルートで製品を入手し、模造した場合は乙にその責任はないものとする。"]),
    ("第３条　有効期間", ["本契約書の日付より起算して、３年間を有効期間とする。"]),
    ("第４条　協議事項", ["本契約書の各条項の解釈、又は本契約に定めのない事項について疑義が生じたときは、甲乙誠意をもって協議解決する。"]),
]


def contract_parties(r, co):
    v = (r.get("docs") or {}).get("contract", {})
    return {
        "a_address": v.get("a_address") or co.get("address"), "a_company": v.get("a_company") or co.get("company"),
        "a_rep": v.get("a_rep") or co.get("contract_rep"),
        "b_address": v.get("b_address"), "b_company": v.get("b_company") or r.get("vendor"), "b_rep": v.get("b_rep"),
        "date": v.get("contract_date"),
    }


def _parties_html(p):
    def one(label, a, c, rep):
        return f"""<div style="margin:3mm 0 0 18mm;line-height:1.8">「{label}」<br>
          <span style="margin-left:22mm">住　　所　{_e(a)}</span><br><span style="margin-left:22mm">会 社 名　{_e(c)}</span><br>
          <span style="margin-left:22mm">代表者名　{_e(rep)}</span><span style="float:right">印</span></div>"""
    return one("甲", p["a_address"], p["a_company"], p["a_rep"]) + one("乙", p["b_address"], p["b_company"], p["b_rep"])


def print_contract(r, co):
    v = (r.get("docs") or {}).get("contract", {})
    p = contract_parties(r, co)
    price = yen(v.get("price") or r.get("amount")) or "　　　　　"
    court = v.get("court") or co.get("court") or "○○○○裁判所"
    tax = stamp_tax(v.get("price") or r.get("amount"))
    body = "".join(f"<h3>{_e(h_)}</h3>" + "".join(f"<p>{_e(x.format(price=price, court=court))}</p>" for x in ps) for h_, ps in MACHINE_ARTICLES)
    machine = v.get("machine") or r.get("title")
    return f"""<div class="contract">
<div style="display:flex;justify-content:space-between;align-items:flex-start"><h1 class="s" style="flex:1">機械製造契約書</h1>
  <div class="box c small" style="width:24mm;height:24mm">収入印紙<br><br>{f"{tax:,}円" if tax else ""}</div></div>
<p style="margin-top:4mm">　{_e(p["a_company"])}（以下「甲」と言う）と　{_e(p["b_company"] or "〇〇〇〇")}（以下「乙」と言う）とは、甲の製作する機械（以下「本機械」と言う）に関して次の通り契約を締結する。</p>
{f'<p>　本機械：{_e(machine)}</p>' if machine else ""}
{body}
<p style="margin-top:4mm">この契約の締結を証するため本契約書２通を作成し、甲・乙記名捺印の上各々１通を保管する。</p>
<p style="margin:4mm 0 0 10mm">{_e(wareki(p["date"]))}</p>
{_parties_html(p)}</div>"""


def print_nda(r, co):
    v = (r.get("docs") or {}).get("nda", {})
    p = contract_parties(r, co)
    nos = [n for n in (v.get("drawing_nos") or []) if n] or ["　　　　　"] * 2
    drawings = f"添付図面「{v.get('drawing') or '　　　　　　'}」参照。（図番 " + "）．（図番 ".join(nos) + "）"
    body = "".join(f"<h3>{_e(h_)}</h3>" + "".join(f"<p>{_e(x.format(drawings=drawings))}</p>" for x in ps) for h_, ps in NDA_ARTICLES)
    return f"""<div class="contract">
<h1 class="s">秘密保持契約書</h1>
<p style="margin-top:6mm">　{_e(p["a_company"])}（以下「甲」と言う）と　{_e(p["b_company"] or "〇〇〇〇")}（以下「乙」と言う）とは、甲が乙に委託した「{_e(v.get("subject") or r.get("title"))}」の製作に関する秘密保持につき、次のとおり契約を締結する。</p>
{body}
<p style="margin-top:5mm">本契約締結の証として、本書2通を作成し、甲乙記名捺印の上各1通を保有する。</p>
<p style="margin:4mm 0 0 10mm">{_e(wareki(v.get("contract_date") or p["date"]))}</p>
{_parties_html(p)}</div>"""


PRINTERS = {
    "ringi": print_ringi, "contract_ringi": lambda r, co: print_ringi(r, co, contract=True), "mokuromi": print_mokuromi,
    "env": print_env, "acceptance": print_acceptance, "order": print_order, "completion": print_completion,
    "contract": print_contract, "nda": print_nda,
}


def render_print(r, docs, co, blank=False):
    pages = "".join(_page(PRINTERS[d](r, co), blank) for d in docs if d in PRINTERS)
    title = " ".join(filter(None, [short_no(r), r.get("title")])) or "稟議書（白紙）"
    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{_e(title)}</title><style>{PRINT_CSS}</style></head><body>
<div class="bar"><button onclick="window.print()">印刷する</button><button onclick="window.close()">閉じる</button>
<span style="align-self:center;font-size:13px;color:#555">{_e("・".join(DOCS[d] for d in docs if d in DOCS))}（{len(docs)}枚）。押印は紙で行ってください</span></div>
{pages}</body></html>"""


# ---------------------------------------------------------------- Excel（元の様式のひな形に書き込む）
SHEETS = {  # 書類 → ひな形のシート名
    "ringi": "1)一般稟議書", "contract_ringi": "2)契約稟議書", "contract": "3)契約書", "nda": "3)契約書",
    "mokuromi": "4)目論見書", "env": "5)環境影響評価", "acceptance": "6)検収条件書", "order": "注文書（決裁後)", "completion": "検収完了書",
}
INPUT_FILL = 41   # ひな形の水色（入力欄の目印）。出力では消す
NOTE_FILL = 10    # 赤字の注意書き


def _anchor(ws, coord):
    """結合セルの左上を返す（結合の途中のセルには書けないため）。"""
    for m in ws.merged_cells.ranges:
        if coord in m:
            return ws.cell(m.min_row, m.min_col)
    return ws[coord]


def _put(ws, coord, value, wrap=None, align=None):
    c = _anchor(ws, coord)
    c.value = value
    if value is not None:  # ひな形の入力欄は文字色が水色のことがあるので黒にする
        f = copy.copy(c.font)
        c.font = Font(name=f.name, size=f.size, bold=f.bold, italic=f.italic, underline=f.underline, color="FF000000")
        if isinstance(value, int) and c.number_format == "General":
            c.number_format = "#,##0"
    if wrap is not None or align:
        a = copy.copy(c.alignment)
        c.alignment = Alignment(horizontal=align or a.horizontal, vertical="top" if wrap else a.vertical,
                                wrap_text=wrap if wrap is not None else a.wrap_text)


def _remerge(ws, rng):
    """範囲にかかる結合を解いて rng 1 つにまとめる（概要などを複数行の枠にする）。"""
    from openpyxl.worksheet.cell_range import CellRange
    target = CellRange(rng)
    for m in list(ws.merged_cells.ranges):
        if m.coord != target.coord and not m.isdisjoint(target):
            ws.unmerge_cells(m.coord)
    ws.merge_cells(rng)


def _mark(options, cur):
    """「要・不要」などの選んだ方に〇を付けた表記（Excel では丸囲みが描けないため）。"""
    cur = cur if isinstance(cur, (list, tuple, set)) else [cur]
    return "・".join(f"〔{o}〕" if o in cur else o for o in options)


def _clean_sheet(ws):
    """印刷範囲の外（入力の説明・注意書き）を消し、入力欄の水色を消す。"""
    m = re.search(r"\$([A-Z]+)\$(\d+):\$([A-Z]+)\$(\d+)", str(ws.print_area or ""))
    if m:
        from openpyxl.utils import column_index_from_string
        c1, r1, c2, r2 = column_index_from_string(m[1]), int(m[2]), column_index_from_string(m[3]), int(m[4])
        for row in ws.iter_rows():
            for c in row:
                if (c.row < r1 or c.row > r2 or c.column < c1 or c.column > c2) and c.value is not None and type(c).__name__ != "MergedCell":
                    c.value = None
    for row in ws.iter_rows():
        for c in row:
            f = c.fill
            if f is not None and f.fill_type == "solid" and f.fgColor.type == "indexed" and f.fgColor.indexed in (INPUT_FILL, NOTE_FILL):
                c.fill = PatternFill(fill_type=None)


def _xl_ringi(ws, r, co, contract):
    o = -2 if contract else 0  # 契約稟議書は 2 行上
    R = lambda row: row + o
    _put(ws, f"B{R(7)}", ringi_label(r))
    _put(ws, f"I{R(7)}", wareki(r.get("drafted_on")))
    if r.get("disposal"):
        _put(ws, f"B{R(8)}", ("一　　般　　稟　　議　　書（契約）" if contract else "一　　般　　稟　　議　　書") + "【除却】")
    _put(ws, f"I{R(9)}", wareki(r.get("decided_on")))
    _put(ws, f"I{R(10)}", r.get("decision_no") or "－")
    skips = set(stamp_skips(r))
    for (key, _), col in zip(STAMPS, "CDEFG"):
        _put(ws, f"{col}{R(12)}", "／" if key in skips else None)
    _put(ws, f"H{R(13)}", "\n".join(filter(None, [r.get("dept"), f"{r.get('plant') or co.get('plant')}工場"])), wrap=True, align="center")
    _put(ws, f"E{R(14)}", _mark(["要", "不要"], r.get("report_required")))
    _put(ws, f"C{R(15)}", r.get("title"))
    bt = r.get("budget_type")
    bm = f'{int(r["budget_month"][5:7])}月' if bt == "予算内" and r.get("budget_month") else "　　月"
    ba = f'{int(r["budget_amount"]):,}千円' if bt == "予算内" and r.get("budget_amount") else "　　千円"
    _put(ws, f"I{R(15)}", f"{_mark(['予算内', '予算外'], bt)}\n{bm}　{ba}")
    _put(ws, f"I{R(16)}", f"契約書　{_mark(['要', '不要'], r.get('contract_required'))}")
    _put(ws, f"B{R(17)}", f"１．目的：　{_mark(PURPOSES, r.get('purpose'))}")
    _remerge(ws, f"B{R(19)}:K{R(21)}")
    _put(ws, f"B{R(19)}", r.get("summary"), wrap=True)
    _put(ws, f"B{R(22)}", f"３．投資金額：　{sen(r.get('amount')) or '　　'}千円")
    _put(ws, f"B{R(23)}", f"４．相手先：　{r.get('vendor') or ''}")
    _put(ws, f"B{R(24)}", f"５．投資区分：　{_mark(INVEST_CLASSES, r.get('invest_class'))}")
    _put(ws, f"B{R(25)}", f"６．納入日（納期）：　{seireki(r['delivery_date']) if r.get('delivery_date') else ''}")
    _put(ws, f"B{R(26)}", f"７．検収予定月：　{seireki(r['acceptance_month'], False) if r.get('acceptance_month') else ''}")
    for n, i in enumerate(_items(r, 4)):
        row = R(28) + n
        _put(ws, f"B{row}", i.get("desc"))
        _put(ws, f"H{row}", _qty(i) or None)
        _put(ws, f"I{row}", int(i["unit_price"]) if i.get("unit_price") not in (None, "") else None)
        _put(ws, f"J{row}", int(i["amount"]) if i.get("amount") not in (None, "") else None)
    _put(ws, f"J{R(32)}", -int(r["discount"]) if r.get("discount") else None)
    pays = PAYMENTS if not contract else ["現金", "手形", "割賦", "その他"]
    pay = r.get("payment") if not contract or r.get("payment") != "でんさい" else "手形"
    _put(ws, f"B{R(34)}", f"（支払条件）　　{_mark(pays, pay)}" + (f"（{r['payment_note']}）" if r.get("payment_note") else ""))
    _put(ws, f"D{R(37)}", f"　{_mark(['有', '無'], r.get('attachments'))}　　　　合計　{r.get('attach_pages') or '　　'}　枚")
    for n, c in enumerate((r.get("circulation") or [])[:3]):
        _put(ws, f"B{R(39) + n}", c.get("dept"))
        _put(ws, f"D{R(39) + n}", seireki(c["date"])[5:] if c.get("date") else None)
    _put(ws, f"F{R(38)}", r.get("opinion"), wrap=True)
    _put(ws, f"E{R(42)}", "　　".join(_mark(DECISIONS, r.get("decision_result")).split("・")))
    if r.get("registration_no") or r.get("registered_on"):
        _put(ws, f"E{R(43)}", f"管理台帳に登録（日付順に登録）登録№ {r.get('registration_no') or ''}　{seireki(r.get('registered_on')) if r.get('registered_on') else ''}")


def _xl_mokuromi(ws, r, co):
    m = (r.get("docs") or {}).get("mokuromi", {})
    d = m.get("created_on") or r.get("drafted_on")
    _put(ws, "I2", dt.date.fromisoformat(d) if d else None)
    _put(ws, "J3", f"{r.get('plant') or co.get('plant')}工場：{m.get('author') or r.get('author') or ''}")
    _put(ws, "D5", r.get("title"))
    cur = r.get("purpose")
    env = f"環境（{_mark(['作業環境', '地球環境'], m.get('env_kind'))}）" if cur == "環境" else "環境（作業環境　・　地球環境）"
    ps = ["遵法", "品質", "更新", "効率"]
    _put(ws, "C9", "   （　" + "・".join(f"〔{p}〕" if p == cur else p for p in ps) + "　・　" + (f"〔{env}〕" if cur == "環境" else env)
         + "　・　" + ("〔新規〕" if cur == "新規" else "新規") + "　・")
    _put(ws, "C10", ("〔修繕、消耗〕" if cur in ("修繕", "消耗") else "修繕、消耗") + "　）　・　" + ("〔その他〕" if cur == "その他" else "その他") + "　のいずれか")
    _put(ws, "C13", m.get("current") or r.get("summary"), wrap=True)
    _put(ws, "C17", m.get("effect"), wrap=True)
    _put(ws, "C26", sen(r.get("amount")) or None, align="right")
    bt = r.get("budget_type") or ""
    if bt == "予算内":
        bt += "　" + "　".join(filter(None, [seireki(r["budget_month"], False) if r.get("budget_month") else "",
                                          f'{int(r["budget_amount"]):,}千円' if r.get("budget_amount") else ""]))
    _put(ws, "C30", bt or None)
    _put(ws, "B33", f"　（　{_mark(MOKUROMI_ITEMS, m.get('invest_item') or r.get('invest_class'))}　）")
    _put(ws, "C36", m.get("schedule") or (seireki(r["delivery_date"]) if r.get("delivery_date") else None))
    _put(ws, "C39", r.get("vendor"))
    _put(ws, "C42", m.get("other"))


def _xl_env(ws, r, co):
    v = (r.get("docs") or {}).get("env", {})
    _put(ws, "B6", f"工場　(　{r.get('plant') or co.get('plant')}　)　　　　　{_mark(['予算内', '予算外'], r.get('budget_type'))}")
    _put(ws, "B8", v.get("target") or r.get("title"), wrap=True)
    _put(ws, "M8", v.get("maker"), wrap=True)
    _put(ws, "W8", v.get("place"), wrap=True)

    def mark(cells, key):
        cur = v.get(key)
        cur = cur if isinstance(cur, list) else [cur]
        for coord in cells:
            c = _anchor(ws, coord)
            label = str(c.value or "").strip()
            if label in cur:
                c.value = f"〇 {label}"
    mark(["S11", "X11", "AC11"], "q1")
    mark(["S12", "X12", "AC12"], "q2")
    mark(["S13", "X13"], "q3")
    for row, key in ((16, "q4"), (19, "q5"), (21, "q6")):
        mark([f"S{row}", f"X{row}"], key)
    for row, key in ((25, "q7"), (26, "q8"), (27, "q9")):
        mark([f"V{row}", f"AB{row}"], key)
    _put(ws, "B30", f"著しい環境側面の登録が　　　{_mark(['必要', '不要'], v.get('significant'))}")
    _remerge(ws, "B32:AG37")
    _put(ws, "B32", v.get("instruction"), wrap=True)


def _xl_acceptance(ws, r, co):
    v = (r.get("docs") or {}).get("acceptance", {})
    _put(ws, "C2", r.get("vendor"))
    _put(ws, "B6", f"　{co.get('company')}（以下、甲という）は、取引先（以下、乙という）が納品する")
    _put(ws, "D9", r.get("title"))
    delivery = v.get("delivery_month") or (r.get("delivery_date") or "")[:7]
    done = v.get("completion_month") or r.get("acceptance_month")
    for row, val in ((10, delivery), (11, done)):
        _put(ws, f"D{row}", wareki(val, False) if val else "令和　　年　　月")
        for col in "EF":
            _put(ws, f"{col}{row}", None)
    for col, opt in (("E", "要"), ("F", "不要")):
        _put(ws, f"{col}12", f"〔{opt}〕" if v.get("attend") == opt else opt)
    _put(ws, "D33", wareki(v.get("issued_on")))
    for col in "EFG":
        _put(ws, f"{col}33", None)
    _put(ws, "D35", co.get("address") or None)
    _put(ws, "D36", f"　{co.get('company')}")
    _put(ws, "G36", f"{r.get('plant') or co.get('plant')}工場")
    _put(ws, "D39", f"　工場長　{co.get('plant_manager') or ''}")
    _put(ws, "D42", r.get("vendor"))
    _put(ws, "E49", co.get("fax") or None)
    _put(ws, "E50", co.get("email") or None)


def _xl_order(ws, r, co):
    v = (r.get("docs") or {}).get("order", {})
    _put(ws, "I2", seireki(v.get("ordered_on")), align="right")
    for col in "JKL":
        _put(ws, f"{col}2", None)
    _put(ws, "D3", r.get("vendor"))
    _put(ws, "B8", f"注文番号（稟議NO）　{short_no(r)}")
    delivery = v.get("delivery_month") or (r.get("delivery_date") or "")[:7]
    _put(ws, "I9", seireki(delivery, False) if delivery else "　　年　　月", align="center")
    for col in "JKL":
        _put(ws, f"{col}9", None)
    _put(ws, "I10", v.get("place") or r.get("plant") or co.get("plant"), align="right")
    est = v.get("estimate_date")
    _put(ws, "B11", f"　{seireki(est) if est else '　　年　月　日'}付御見積書に対し")
    _put(ws, "B13", f"　（見積NO．{v.get('estimate_no') or '　　　　　　'}）")
    terms = (v.get("terms") or co.get("order_terms") or "").splitlines()
    for n in range(3):
        _put(ws, f"I{11 + n}", terms[n] if n < len(terms) else None)
    _put(ws, "I15", f"{co.get('company_short')}　{r.get('plant') or co.get('plant')}")
    _put(ws, "H16", v.get("rep") or co.get("rep_name") or None)
    _put(ws, "H17", v.get("staff") or r.get("author"))
    _put(ws, "H18", co.get("tel") or None)
    _put(ws, "H19", co.get("fax") or None)
    for n, i in enumerate(_items(r, 4)):
        row = 22 + n
        _put(ws, f"B{row}", i.get("desc"))
        _put(ws, f"F{row}", _qty(i) or None)
        _put(ws, f"H{row}", int(i["unit_price"]) if i.get("unit_price") not in (None, "") else None)
        _put(ws, f"J{row}", int(i["amount"]) if i.get("amount") not in (None, "") else None)
    _put(ws, "J26", -int(r["discount"]) if r.get("discount") else None)
    _put(ws, "E30", co.get("fax") or None)
    _put(ws, "E31", co.get("email") or None)
    no = short_no(r) or "　　　　　　"
    od = seireki(v.get("ordered_on")) if v.get("ordered_on") else "　　年　　月　　日"
    _put(ws, "B38", f"{od}付　注文番号　{no}　について注文書の記載内容通り")


def _xl_completion(ws, r, co):
    v = (r.get("docs") or {}).get("completion", {})
    for coord in ("L1", "L37"):
        _put(ws, coord, seireki(v.get("issued_on")), align="right")
        row = coord[1:]
        for col in "MN":
            _put(ws, f"{col}{row}", None)
    _put(ws, "C3", r.get("vendor"))
    _put(ws, "F12", r.get("ringi_no"))
    _put(ws, "F14", r.get("title"))
    _put(ws, "G16", r.get("amount"))
    _anchor(ws, "G16").number_format = '"¥"#,##0'
    for row, val in ((18, v.get("delivered_on") or r.get("delivery_date")), (20, v.get("completed_on"))):
        _put(ws, f"I{row}", seireki(val) if val else "　　年　　月　　日", align="right")
        for col in "JK":
            _put(ws, f"{col}{row}", None)
    for coord, key in (("H22", "attendee1"), ("H24", "attendee2"), ("H26", "vendor_attendee"), ("H28", "receiver")):
        _put(ws, coord, v.get(key))
    for n, x in enumerate((v.get("rows") or [])[:5]):
        for col, key in (("B", "item"), ("F", "plan"), ("J", "actual"), ("L", "diff")):
            _put(ws, f"{col}{31 + n}", x.get(key))
    _put(ws, "E38", co.get("address") or None)
    _put(ws, "E39", f"　{co.get('company')}")
    _put(ws, "H39", f"{r.get('plant') or co.get('plant')}工場")
    _put(ws, "E42", f"　工場長　{co.get('plant_manager') or ''}")
    _put(ws, "E45", r.get("vendor"))
    _put(ws, "E51", co.get("fax") or None)
    _put(ws, "E52", co.get("email") or None)


def _xl_contract(ws, r, co, nda):
    """3)契約書 シートは左に機械製造契約書、右に秘密保持契約書。使わない方を消す。"""
    p = contract_parties(r, co)
    keep = (12, 20) if nda else (1, 10)  # L:T / A:J
    for row in ws.iter_rows():
        for c in row:
            if not keep[0] <= c.column <= keep[1] and type(c).__name__ != "MergedCell":
                c.value = None
    for m in list(ws.merged_cells.ranges):
        if not keep[0] <= m.min_col <= keep[1]:
            ws.unmerge_cells(m.coord)
    lo, hi = openpyxl.utils.get_column_letter(keep[0]), openpyxl.utils.get_column_letter(keep[1])
    ws.print_area = f"{lo}8:{hi}{123 if not nda else 65}"
    if not nda:
        v = (r.get("docs") or {}).get("contract", {})
        _put(ws, "A15", f"　　{p['a_company']}（以下「甲」と言う）と　{p['b_company'] or '〇〇〇〇'}（以下「乙」と言う）とは、")
        _put(ws, "A22", f"１．本機械の売買価格は、金{yen(v.get('price') or r.get('amount')) or '　　　　　'}円とする。")
        court = v.get("court") or co.get("court")
        if court:
            _put(ws, "A98", f"　この契約あるいは個別契約により生ずる紛争については、甲の本店を管轄する{court}")
            _put(ws, "A99", "または簡易裁判所を管轄裁判所とする。")
        tax = stamp_tax(v.get("price") or r.get("amount"))
        if tax:
            _put(ws, "J11", f"収入印紙\n{tax:,}円", wrap=True, align="center")
        _put(ws, "A110", wareki(p["date"]))
        rows = {"addr": (113, 118), "co": (114, 119), "rep": (115, 120)}
        base = "A"
    else:
        v = (r.get("docs") or {}).get("nda", {})
        _put(ws, "L14", f"委託した「{v.get('subject') or r.get('title') or ''}」の製作に関する秘密保持につき、次のとおり契約を")
        _put(ws, "L24", f"　　　　　添付図面「{v.get('drawing') or '　　　　　　'}」参照。")
        nos = (v.get("drawing_nos") or []) + [""] * 4
        _put(ws, "L25", f"　　　　（図番 {nos[0] or '　　　　'}）．（図番 {nos[1] or '　　　　'}）")
        _put(ws, "L26", f"　　　　（図番 {nos[2] or '　　　　'}）．（図番 {nos[3] or '　　　　'}）")
        _put(ws, "L53", f"         {wareki(v.get('contract_date') or p['date'])}")
        rows = {"addr": (56, 61), "co": (57, 62), "rep": (58, 63)}
        base = "L"
    pad = " " * 26
    vals = {"addr": (p["a_address"], p["b_address"]), "co": (p["a_company"], p["b_company"]), "rep": (p["a_rep"], p["b_rep"])}
    labels = {"addr": "住    所", "co": "会 社 名", "rep": "代表者名"}
    for k, (ra, rb) in rows.items():
        for row, val in ((ra, vals[k][0]), (rb, vals[k][1])):
            head = ws[f"{base}{row}"].value or ""
            prefix = head.split(labels[k])[0] if labels[k] in str(head) else pad
            tail = "                                 印" if k == "rep" else ""
            _put(ws, f"{base}{row}", f"{prefix}{labels[k]}　{val or ''}{tail}")


WRITERS = {
    "ringi": lambda ws, r, co: _xl_ringi(ws, r, co, False), "contract_ringi": lambda ws, r, co: _xl_ringi(ws, r, co, True),
    "mokuromi": _xl_mokuromi, "env": _xl_env, "acceptance": _xl_acceptance, "order": _xl_order, "completion": _xl_completion,
    "contract": lambda ws, r, co: _xl_contract(ws, r, co, False), "nda": lambda ws, r, co: _xl_contract(ws, r, co, True),
}


def export_workbook(r, docs, co, blank=False):
    """docs の書類を 1 冊の .xlsx にする（書類ごとに 1 シート、名前は書類名）。"""
    if not os.path.exists(TEMPLATE):
        raise FileNotFoundError(f"ひな形がありません: {TEMPLATE}（python ringi.py --make-template で作れます）")
    wb = openpyxl.load_workbook(TEMPLATE)
    made = []
    for d in docs:
        if d not in SHEETS:
            continue
        ws = wb.copy_worksheet(wb[SHEETS[d]])
        src = wb[SHEETS[d]]
        ws.print_area = src.print_area
        ws.page_setup.orientation = src.page_setup.orientation
        ws.page_setup.paperSize = src.page_setup.paperSize
        ws.page_setup.scale = src.page_setup.scale
        ws.page_margins = copy.copy(src.page_margins)
        ws.sheet_view.showGridLines = False
        # 1 書類 1 枚に収める（契約書は 2 枚）。ひな形の拡大率のままだとプリンターによってははみ出す
        ws.sheet_properties.pageSetUpPr.fitToPage = True
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 2 if d in ("contract", "nda") else 1
        ws.title = DOCS[d][:31]
        if not blank:
            WRITERS[d](ws, r, co)
        elif d in ("contract", "nda"):
            _xl_contract(ws, {}, co, d == "nda")
        _clean_sheet(ws)
        made.append(ws)
    for name in set(SHEETS.values()):
        if name in wb.sheetnames:
            del wb[name]
    if not made:
        wb.create_sheet("書類なし")
    wb.active = 0
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


LEDGER_COLS = [  # 稟議の一覧（台帳）の Excel
    ("ringi_no", "稟議番号", 12), ("dept_code", "起案部署番号", 10), ("drafted_on", "起案日", 11), ("title", "件名", 40),
    ("purpose", "目的", 8), ("budget_type", "予算", 8), ("amount", "投資金額(円)", 14), ("invest_class", "投資区分", 10),
    ("approval_level", "決裁区分", 11), ("vendor", "相手先", 24), ("status", "状態", 9), ("decided_on", "決裁日", 11),
    ("decision_no", "決裁番号", 10), ("delivery_date", "納入日", 11), ("acceptance_month", "検収予定月", 10),
    ("equipment", "設備", 30), ("dept", "起案部署", 12), ("author", "起案者", 12),
]


def export_ledger(rows):
    from openpyxl import Workbook
    from openpyxl.styles import Font
    wb = Workbook()
    ws = wb.active
    ws.title = "稟議一覧"
    ws.append([c[1] for c in LEDGER_COLS])
    for r in rows:
        vals = []
        for key, _, _ in LEDGER_COLS:
            v = r.get(key)
            if key == "equipment":
                v = "、".join(" ".join(filter(None, [e.get("code"), e.get("name")])) for e in (r.get("equipment") or []))
            elif key in ("drafted_on", "decided_on", "delivery_date") and v:
                try:
                    v = dt.date.fromisoformat(v)
                except ValueError:
                    pass
            vals.append(v)
        ws.append(vals)
    for i, (key, _, width) in enumerate(LEDGER_COLS, start=1):
        col = openpyxl.utils.get_column_letter(i)
        ws.column_dimensions[col].width = width
        ws.cell(1, i).font = Font(bold=True)
        for row in range(2, ws.max_row + 1):
            if key in ("drafted_on", "decided_on", "delivery_date"):
                ws.cell(row, i).number_format = "yyyy/m/d"
            elif key == "amount":
                ws.cell(row, i).number_format = "#,##0"
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


# ---------------------------------------------------------------- ひな形を作る
def make_template(src):
    """元の .xls を Excel で .xlsx にし、参照シートを除いてひな形として保存する。"""
    src = os.path.abspath(src)
    tmp = os.path.join(os.environ.get("TEMP", HERE), "ringi_template_src.xlsx")
    ps = f"""$x = New-Object -ComObject Excel.Application; $x.DisplayAlerts = $false; $x.Visible = $false
try {{ $wb = $x.Workbooks.Open('{src}', 0, $true); $wb.SaveAs('{tmp}', 51); $wb.Close($false); Write-Output OK }}
finally {{ $x.Quit(); [System.Runtime.Interopservices.Marshal]::ReleaseComObject($x) | Out-Null }}"""
    out = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True)
    if "OK" not in out.stdout:
        raise RuntimeError(f"Excel で変換できませんでした: {out.stderr or out.stdout}")
    wb = openpyxl.load_workbook(tmp)
    for name in list(wb.sheetnames):
        if name not in set(SHEETS.values()):
            del wb[name]
    os.makedirs(os.path.dirname(TEMPLATE), exist_ok=True)
    wb.save(TEMPLATE)
    os.remove(tmp)
    return TEMPLATE


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--make-template", nargs="?", const="", metavar="XLS", help="元の .xls から Excel 出力のひな形を作る")
    a = ap.parse_args()
    if a.make_template is not None:
        src = a.make_template or next(iter(sorted(glob.glob(os.path.join(HERE, SOURCE_GLOB)))), None)
        if not src:
            sys.exit(f"{SOURCE_GLOB} が見つかりません")
        print("ひな形を作りました:", make_template(src))
    else:
        ap.print_help()


if __name__ == "__main__":
    main()
