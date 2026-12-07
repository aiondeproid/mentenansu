"""測定機器の校正（検査記録書）。

    python calibration.py        # 記録書の xls に載っている機器を測定機器に登録する（FORMS の seed。何度流しても同じ）

    様式（FORMS）。type で入力の表・計算・印刷が変わる
      - 庫内・室温計 … temp     「保管庫の庫内温度計、作業場室温計の検査記録書」（26.…【230627】.xls、11 台）
      - 庫内温度計   … temp     「製品保管庫の庫内温度計の検査記録書」（測定機器毎の管理台帳の「26」シートの 1 台）
      - ランクA温度計 … dt      「ランクＡ デジタル温度計の検査記録書（ＣＣＰ用）」（08.デジタル温度計の検査記録書.xls、25/12/3 改訂版）
      - ランクB温度計 … dt      「ランクＢ デジタル温度計の検査記録書」（同上）
      - 秤           … scale    「秤の校正」（秤の校正 原紙.xls の原紙シート。行 = 測定機器「秤量器」、分銅の初期値は原紙から）
      - タイマー     … timer    「CCPモニタリングに用いるタイマーの校正記録」（NE-023-001）
      - 蒸煮コンベア … conveyor 「蒸煮コンベア速度校正記録」（NE-023-002）
      - 加熱装置（蒸煮BOX）・加熱装置（たれ） … heat 「加熱装置に付属している温度計の検査記録書」（76F-102-器-009-05。
        加熱装置温度計の検査記録書.xls の「蒸煮BOX」「たれ」シート。行 = 測定機器「蒸煮BOX温度計」「たれ温度計」、python calibration.py で登録）
    temp は 1 行 = 測定機器 1 台（calibration_rows の列）。dt も同じ列を使うが、行は FORMS の entries で決め打ち
    （1 台に高温側・低温側の 2 行があるものがある。sort_order = 行の番号で、保存した行と様式の行を突き合わせる）。timer・conveyor は機器に結びつかない行で、中身は calibration_rows.data（JSON）。
    様式を増やすときは FORMS に足す。印刷は render_print（紙の記録書と同じ並び）。

    加熱装置（heat）: temp と同じく 1 行 = 測定機器 1 台。処理後温度の欄はなく（最小表示 0.1 扱い）、器差 = 検査温度計の表示 − 基準温度計の補正温度。
      ±1.0℃以下なら合（dt と同じ境目）。検査温度は行ごとに入れる（蒸煮BOX は記録書の 98℃ が初期値。前回の値を次回の初期値にする = calib_presets）
    デジタル温度計（dt）: 器差 = ｂ − ａ（ランクB の低温側は四捨五入等の処理後のａ）。±1.0℃以下なら合、超えたら否
      （庫内温度計の「±2.0℃未満なら合」とは境目の扱いが逆。limit_inclusive）
    タイマー: 差異 = 実測時間② − 設定時間①（秒）。±2.00 秒以内なら合
    蒸煮コンベア: 差異 = (実測通過時間② ÷ 基準通過時間① − 1) × 100（%、小数第 2 位で四捨五入）。
      5 回とも ±1% 以内なら全体で合、1 回でも外れたら否（ちょうど 1.00% は「±1%以内」として合）

    器差の求め方（記録書の【器差の求め方と補正の仕方】のとおり）
      - 庫内温度計の最小表示が 0.1℃ … 基準温度計の補正温度（Ａ）をそのまま使う
      - 0.5℃ … Ａを「二捨三入」（小数第 1 位が 0〜2 → .0、3〜7 → .5、8〜9 → 繰り上げ）
      - 1.0℃ … Ａを「四捨五入」して整数に
      器差 = 庫内温度計の表示温度（Ｂ） − 処理後のＡ
      判定 = 日常点検が否、または |器差| ≧ 2.0℃ なら否。それ以外は合（器差分を補正して使用可能）
      補正温度 = −器差（庫内温度計の表示にこの値を足すと基準温度になる）
    マイナスの温度（冷凍区）は絶対値で丸めてから符号を戻す（−18.5 → 四捨五入で −19）。
"""
import argparse
import datetime as dt
import html
import json
import os
import re
import sys
from decimal import ROUND_FLOOR, ROUND_HALF_UP, Decimal

HERE = os.path.dirname(os.path.abspath(__file__))
DAILY_ITEMS = ["庫内温度計に性能を左右するような損傷がないこと。", "表示に欠け等がなく、庫内温度が表示されていること。"]
FORMS = {
    "庫内・室温計": {
        "title": "保管庫の庫内温度計、作業場室温計の検査記録書",
        "code": "NF-102-器-026-05",
        "kind": "庫内・室温計",        # 検査する測定機器の種類（行になる）
        "reference_kind": "温度計",    # 使用基準器（検査済みデジタル温度計）の種類
        "limit": 2.0,                  # 器差 ±2.0℃未満なら合
        "zones": ["冷蔵区", "冷凍区", "室温"],  # 紙は冷蔵区・冷凍区だけ。作業場の室温計用に「室温」を足した
        "min_displays": [0.1, 0.5, 1.0],
        "daily_items": DAILY_ITEMS,
        "name_label": "保管庫・作業場名",
        "action_label": "庫内温度計・室温計 定期検査不合格時 処置記録の№",
        "approvals": [["approved_qc", "確認者"]],  # 印刷の右上の確認欄（列名, 見出し）
        "type": "temp", "has_inspector": True,
        "reference_label": "使用基準器（検査済みデジタル温度計の台帳№）", "note_label": "メモ",
        "kind_labels": {"plant": "使用エリア", "type": "保管庫・作業場名", "capacity": "使用範囲", "division": "最小表示"},
        # 記録書に載っている機器（測定機器毎の管理台帳には無い）。python calibration.py で登録する
        "seed": {"file": "26.保管庫の庫内温度計、作業場室温計の検査記録書【230627】.xls", "sheet": "装置の温度計", "no_col": 1, "name_col": 4},
    },
    "庫内温度計": {
        "title": "製品保管庫の庫内温度計の検査記録書",
        "code": "NF-102-器-026-05",
        "kind": "庫内温度計",          # 台帳の「26製品保管庫の庫内温度計」シート（instruments.py）
        "reference_kind": "温度計",
        "limit": 2.0,
        "zones": ["冷蔵区", "冷凍区"],
        "min_displays": [0.1, 0.5, 1.0],
        "daily_items": DAILY_ITEMS,
        "name_label": "保管庫名",
        "action_label": "製品保管庫の庫内温度計 定期検査不合格時の処置記録の№",
        "approvals": [["approved_manager", "工場長"], ["approved_qc", "品管"]],
        "type": "temp", "has_inspector": True,
        "reference_label": "使用基準器（検査済みデジタル温度計の台帳№）", "note_label": "メモ",
    },
    "タイマー": {
        "type": "timer",
        "title": "CCPモニタリングに用いるタイマーの校正記録",
        "code": "NE-023-001", "created": "H23/7/25",
        "limit": 2.0,                  # ±2.00 秒以内なら合
        "rows": 5,                     # 紙の行数（足りなければ画面で増やせる）
        "measure_note": "加熱装置毎、各1回",
        "reference_label": "ストップウォッチの管理番号", "reference_kind": "ストップウォッチ",
        "extra_fields": [["line_name", "ライン名"], ["process_name", "工程名"]],
        "note_label": "改善措置・対応等",
        "approvals": [["approved_manager", "工場長"], ["approved_qc", "品質管理課長"], ["approved_staff", "担当者"]],
    },
    "蒸煮コンベア": {
        "type": "conveyor",
        "title": "蒸煮コンベア速度校正記録",
        "code": "NE-023-002", "created": "H23/1/11",
        "limit": 1.0,                  # 5 回とも ±1% 以内なら合
        "rows": 5,
        "reference_label": "使用計測器", "reference_kind": "ストップウォッチ",
        "extra_fields": [["ccp_no", "CCP№"], ["inspected_time", "検査時刻"], ["product_code", "検査時製造品目 コード№"], ["product_name", "品名"]],
        "note_label": "改善措置・対応等",
        "approvals": [["approved_manager", "工場長"], ["approved_qc", "品管責任者"], ["approved_staff", "担当者"]],
    },
}
DT_DAILY = ["測定用センサー部(プローブ)と本体の接続部にゆるみ・ガタツキがないこと。",
            "温度計の本体やセンサー部に性能を左右するような損傷がないこと。",
            "電源をONにしたとき、表示に欠けがなく、室温が表示されていること。"]
DT_REFS = ["デジタル標準温度計", "温度校正装置(Dry-Well Model-9140)", "温度校正装置(チノー Model-KT-H504S)"]
HIGH, LOW, ZERO = ["70℃区", "100℃区"], ["-18℃区"], ["0℃区"]
DT_COMMON = {
    "type": "dt", "has_inspector": True, "kind": "温度計", "limit": 1.0, "limit_inclusive": True,
    "min_displays": [0.1, 0.5, 1.0], "daily_items": DT_DAILY,
    "reference_label": "使用基準器", "reference_options": DT_REFS, "note_label": "メモ",
    "action_label": "デジタル温度計定期検査不合格時の処置記録の№",
    "approvals": [["approved_manager", "工場長"], ["approved_qc", "品管"]],
}
FORMS["ランクA温度計"] = {
    **DT_COMMON,
    "title": "ランクＡ　デジタル温度計の検査記録書", "subtitle": "（ＣＣＰ用）",
    "code": "NF-102-器-008-05", "created": "25/12/3改訂",
    # 様式の行（管理番号 = 測定機器「温度計」の№。zones が 2 つ以上なら検査のときに選ぶ）
    "entries": [{"no": "2", "lines": [HIGH]}, {"no": "9", "lines": [HIGH]}, {"no": "10", "lines": [HIGH]}, {"no": "14", "lines": [HIGH]},
                {"no": "13", "lines": [HIGH, LOW]}, {"no": "19", "lines": [HIGH, LOW]}, {"no": "6", "lines": [LOW]}],
    "rounding": None,  # 処理後温度の欄なし（ａをそのまま使う）
    "notes": ["全て目量0.1℃の補正した標準温度計の温度を使用する。",
              "ａは温度校正装置用標準温度計を使用した場合は補正した温度、高精度デジタル標準温度計を使用した場合は小数点第2位を四捨五入した温度を記入する。"],
}
FORMS["ランクB温度計"] = {
    **DT_COMMON,
    "title": "ランクＢ　デジタル温度計の検査記録書",
    "code": "NF-102-器-008-06", "created": "25/12/3改訂",
    "entries": [{"no": "1", "lines": [ZERO]}, {"no": "3", "lines": [LOW]}, {"no": "4", "lines": [HIGH]}, {"no": "5", "lines": [HIGH, LOW]},
                {"no": "6", "lines": [LOW]}, {"no": "7", "lines": [LOW]}, {"no": "11", "lines": [LOW]}, {"no": "16", "lines": [ZERO]},
                {"no": "23", "lines": [ZERO]}, {"no": "24", "lines": [HIGH, LOW]}],  # 24 = 記録書の「予備」（品質管理 予備 testo108）
    "rounding": "low",  # 低温側だけ最小表示に合わせて四捨五入等（0.1 そのまま / 0.5 二捨三入 / 1.0 四捨五入）
    "notes": ["検査温度（※１）　①冷蔵・常温・高温の測定に使用する場合：高温側、低温側の両方　②冷凍保管庫、凍結品などマイナス温度測定のみに使用する場合：低温側のみ"],
}
FORMS["秤"] = {
    "type": "scale", "title": "秤の校正", "code": "76F10-01-001", "note_top": "※表示通り記入する事",
    "kind": "秤量器",  # 行は測定機器の秤量器（No・プラント・型式・表示目盛は台帳から。廃棄・欠番は出さない）
    "reference_label": "使用分銅", "reference_default": "ランクA",
    "note_label": "メモ",
    "approvals": [["approved_qc", "品管"], ["approved_staff", "実施者"]],
    "preset_seed": {"file": "秤の校正 原紙.xls", "sheet": "原紙"},  # 秤ごとの分銅の初期値（python calibration.py で取り込む）
}

HEAT_DAILY = ["温度計の本体やセンサー部に性能を左右するような損傷がないこと。",
              "電源をONにしたとき、表示に欠けがなく、室温が表示されていること。"]
HEAT_COMMON = {
    "type": "heat", "has_inspector": True, "limit": 1.0, "limit_inclusive": True,
    "print_title": "加熱装置に付属している温度計の検査記録書", "code": "76F-102-器-009-05",
    "min_displays": [0.1], "daily_items": HEAT_DAILY,
    "reference_label": "使用基準器", "reference_options": ["温度校正装置(Dry-Well Model-9140)", "検査済みデジタル温度計"],
    "reference_kind": "温度計",  # 「検査済みデジタル温度計」の台帳№の候補
    "extra_fields": [["ref_no", "台帳№（検査済みデジタル温度計）"]],
    "note_label": "メモ",
    "action_label": "加熱装置に付属している温度計定期検査不合格時の処置記録の№",
    "approvals": [["approved_manager", "工場長"], ["approved_qc", "品管"]],
}
FORMS["加熱装置（蒸煮BOX）"] = {
    **HEAT_COMMON,
    "title": "加熱装置に付属している温度計の検査記録書（蒸煮BOX）",
    "kind": "蒸煮BOX温度計",
    "kind_labels": {"plant": "ライン", "type": "計器名"},
    "plant_label": "ライン", "name_label": "計器名",
    "no_is_row": True,   # 管理番号の欄がなく、記録書の№ = 機器の№
    "print_rows": 20,    # 紙の行数（空き行も出す）
    # line_col: ライン（結合セル。空欄なら上の行と同じ）、temp_col: 検査温度（98℃）
    "seed": {"file": "加熱装置温度計の検査記録書.xls", "sheet": "蒸煮BOX", "no_col": 1, "line_col": 2, "name_col": 3, "temp_col": 6},
}
FORMS["加熱装置（たれ）"] = {
    **HEAT_COMMON,
    "title": "加熱装置に付属している温度計の検査記録書（たれ）",
    "kind": "たれ温度計",
    "kind_labels": {"plant": "使用エリア", "type": "装置名"},
    "plant_label": "使用エリア", "name_label": "装置名",
    "print_rows": 6,
    "seed": {"file": "加熱装置温度計の検査記録書.xls", "sheet": "たれ", "no_col": 2, "plant_col": 3, "name_col": 4, "temp_col": 6},
}
FORMS["マグネットバー"] = {
    "type": "magnet", "title": "マグネットトラップ　磁力確認記録", "code": "76F-082-015",
    "kind": "マグネットバー",  # 行 = 測定機器「マグネットバー」（設置場所 1 か所 = 1 行。python calibration.py で記録書から登録）
    "kind_labels": {"plant": "プラント", "process": "工程名", "purpose": "使用方法（手持/取付）", "capacity": "本数",
                    "division": "購入時のガウス数"},
    "has_inspector": True,
    "limits": {"手持": 3000, "取付": 5000},  # 基準値（ガウス以上で合）。使用方法に「手持」とあれば手持、それ以外は取付
    "new_limit": 10000,                       # 新規購入時
    "max_bars": 8,                            # 記録書の下の表は 1〜8 本
    "criteria": ["手持使用３０００ガウス以上 /設備取付５０００ガウス以上", "新規購入時は１０，０００ガウス以上"],
    "notes": [["注1)", "ガウス数（実測/本毎）：①単/複かかわらず、１本ごとの最高値を記載する。   ②複数(本数が５本以上の場合は２段に記載する）"],
              ["", "測定方法はテスラメーター使用手順書に従い、1本4面を計測する。"],
              ["注2)", "不合格品を交換又は更新した場合は受け入れ時に計測して記録する。"]],
    "reference_label": "使用計測器", "reference_default": "テスラメーター",
    "note_label": "メモ",
    "approvals": [["approved_manager", "工場長"], ["approved_qc", "確認"]],  # 検査員は検査者の欄
    "spares_default": ["短3本", "長1本", "短新"],  # 予備マグネット（前回の記録があればその名前を使う）
    "spare_values": 3,
    "magnet_seed": {"file": "マグネットバー磁力強度記録.xls", "sheet": "テンプレート", "first_row": 6, "last_row": 20},
}
# 画面の並び（温度計の様式を先に）
FORMS = {k: FORMS[k] for k in ["ランクA温度計", "ランクB温度計", "庫内・室温計", "庫内温度計", "加熱装置（蒸煮BOX）", "加熱装置（たれ）",
                               "秤", "タイマー", "蒸煮コンベア", "マグネットバー"]}
for _f in FORMS.values():
    _f.setdefault("extra_fields", [])
    if _f.get("entries"):
        _f["zones"] = list(dict.fromkeys(z for e in _f["entries"] for line in e["lines"] for z in line))


def is_low(zones):
    """低温側の行か（-18℃区・0℃区）。"""
    return all(not z.startswith(("70", "100")) for z in zones)


def resolve_lines(conn, form):
    """dt の様式の行を測定機器とつなげる。行ごとに idx（1 始まり = sort_order）・entry（№）・span（同じ機器の行数）を付ける。"""
    out, idx = [], 0
    for n, e in enumerate(form["entries"], 1):
        i = conn.execute("SELECT id, no, rank, plant, model, maker, status FROM instruments WHERE kind=? AND no=?",
                         (form["kind"], e["no"])).fetchone()
        for k, zones in enumerate(e["lines"]):
            idx += 1
            out.append({"idx": idx, "entry": n, "first": k == 0, "span": len(e["lines"]), "zones": zones, "low": is_low(zones),
                        "no": e["no"], "instrument_id": i["id"] if i else None,
                        **({key: i[key] for key in ("rank", "plant", "model", "maker", "status")} if i else {})})
    return out
NUM_FIELDS = ["ref_display", "ref_corrected", "inst_display"]


def _d(v):
    return Decimal(str(v))


def round_by_min(a, step):
    """基準温度計の補正温度（Ａ）を庫内温度計の最小表示に合わせて処理する。"""
    if a is None or step is None:
        return None
    x, sign = abs(_d(a)), (-1 if a < 0 else 1)
    step = _d(step)
    if step == Decimal("0.1"):
        r = x.quantize(Decimal("0.1"), ROUND_HALF_UP)
    elif step == Decimal("0.5"):  # 二捨三入
        t = x.quantize(Decimal("0.1"), ROUND_HALF_UP)
        n = t.to_integral_value(ROUND_FLOOR)
        tenth = int((t - n) * 10)
        r = n if tenth <= 2 else n + Decimal("0.5") if tenth <= 7 else n + 1
    elif step == Decimal("1"):  # 四捨五入
        r = x.quantize(Decimal("1"), ROUND_HALF_UP)
    else:
        return None
    return float(r * sign) or 0.0  # -0.0 を 0.0 に


def compute(row, limit=2.0, inclusive=False):
    """1 行分の 処理後の温度・器差・判定・補正温度 を計算して row に入れる。
    inclusive=False: |器差| ≧ limit で否（庫内温度計「±2.0℃未満なら合」）
    inclusive=True : |器差| ＞ limit で否（デジタル温度計「±1.0℃以下なら合」）"""
    rounded = round_by_min(row.get("ref_corrected"), row.get("min_display"))
    b = row.get("inst_display")
    error = float(_d(b) - _d(rounded)) if rounded is not None and b is not None else None
    if row.get("daily_ok") == 0:
        result = "否"
    elif error is None:
        result = None
    else:
        over = abs(_d(error)) > _d(limit) if inclusive else abs(_d(error)) >= _d(limit)
        result = "否" if over else "合"
    row.update(rounded=rounded, error=error, result=result,
               correction=(-error or 0.0) if error is not None else None)
    return row


# ---------------------------------------------------------------- タイマー・蒸煮コンベア
ROW_FIELDS = {  # 入力する項目（数字の項目, 文字の項目）
    "timer": (["set_min", "set_sec", "act_min", "act_sec"], ["device", "remark"]),
    "conveyor": (["freq", "ref_min", "ref_sec", "act_min", "act_sec"], ["remark"]),
}
NUM_LABELS = {"set_min": "設定時間（分）", "set_sec": "設定時間（秒）", "act_min": "実測時間（分）", "act_sec": "実測時間（秒）",
              "freq": "設定周波数", "ref_min": "基準通過時間（分）", "ref_sec": "基準通過時間（秒）"}


def to_num(v, label, where):
    """入力 → 数字（空欄は None）。全角・「−」・単位も受け付ける。読めなければ ValueError。"""
    if v in ("", None):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    from db import norm
    t = norm(str(v)).replace("−", "-").replace("ー", "-")
    for unit in ("℃", "秒", "分", "Hz", "%", "″", "′"):
        t = t.replace(unit, "")
    try:
        return float(t.strip())
    except ValueError:
        raise ValueError(f"{where}: {label}「{v}」が数字ではありません") from None


def seconds(m, s):
    """分・秒 → 秒（どちらも空欄なら None）。"""
    if m is None and s is None:
        return None
    return float(_d(m or 0) * 60 + _d(s or 0))


def _round2(v):
    return float(_d(v).quantize(Decimal("0.01"), ROUND_HALF_UP))


def compute_free(form, row):
    """タイマー・蒸煮コンベアの 1 行（row["data"]）の計算。差異と判定を入れる。"""
    d = row["data"]
    limit = _d(form["limit"])
    if form["type"] == "timer":
        a, b = seconds(d.get("set_min"), d.get("set_sec")), seconds(d.get("act_min"), d.get("act_sec"))
        diff = _round2(_d(b) - _d(a)) if a is not None and b is not None else None
        d.update(set_total=a, act_total=b)
    else:
        a, b = seconds(d.get("ref_min"), d.get("ref_sec")), seconds(d.get("act_min"), d.get("act_sec"))
        diff = _round2((_d(b) / _d(a) - 1) * 100) if a and b is not None else None
        d.update(ref_total=a, act_total=b)
    d["diff"] = diff
    row["result"] = None if diff is None else "合" if abs(_d(diff)) <= limit else "否"
    return row


def build_free_rows(form, raw_rows):
    """画面から来た行 → 保存する行（空の行は捨てる）。読めない数字は ValueError。"""
    nums, texts = ROW_FIELDS[form["type"]]
    out = []
    for n, r in enumerate(raw_rows or [], 1):
        where = f"{n}行目"
        d = {k: to_num(r.get(k), NUM_LABELS[k], where) for k in nums}
        from db import norm
        d |= {k: (norm(str(r.get(k) or "")).strip() or None) for k in texts}
        if all(v is None for v in d.values()):
            continue
        if form["type"] == "conveyor" and seconds(d.get("ref_min"), d.get("ref_sec")) == 0:
            raise ValueError(f"{where}: 基準通過時間が 0 秒です")
        out.append(compute_free(form, {"sort_order": n, "data": d}))
    return out


def overall_result(form, rows):
    """記録全体の判定。蒸煮コンベアは 5 回とも合で合（1 回でも否なら否、回数が足りなければ未判定）。"""
    results = [r.get("result") for r in rows]
    if "否" in results:
        return "否"
    if form.get("type") == "conveyor":
        return "合" if results.count("合") >= form["rows"] else None
    return "合" if "合" in results else None


def fmt(v, sign=False):
    """12.0 → '12.0'、器差は '+0.5' のように符号を付ける。"""
    if v is None:
        return ""
    s = f"{v:+.1f}" if sign else f"{v:.1f}"
    return "±0.0" if sign and v == 0 else s


def event_note(row):
    """測定機器の履歴に残す 1 行（例: 冷凍区 基準 -20.0℃／表示 -19.0℃ 器差 +1.0℃ 合（補正 -1.0℃））"""
    parts = []
    if row.get("zone"):
        parts.append(row["zone"])
    if row.get("rounded") is not None and row.get("inst_display") is not None:
        parts.append(f"基準 {fmt(row['rounded'])}℃／表示 {fmt(row['inst_display'])}℃ 器差 {fmt(row['error'], True)}℃")
    if row.get("daily_ok") == 0:
        parts.append("日常点検 否")
    if row.get("result"):
        parts.append(row["result"] + (f"（補正 {fmt(row['correction'], True)}℃）" if row["result"] == "合" and row.get("correction") else ""))
    if row.get("action_no"):
        parts.append(f"処置記録№{row['action_no']}")
    return " ".join(parts) or None


# ---------------------------------------------------------------- 記録書に載っている機器の登録
def read_seed(form):
    """記録書の xls から 機器の行を読む。{no, type（保管庫・作業場名 / 計器名）, plant（ライン・使用エリア）, temp（検査温度）} のリスト。"""
    import xlrd
    from db import norm
    cfg = form["seed"]
    sh = xlrd.open_workbook(os.path.join(HERE, cfg["file"])).sheet_by_name(cfg["sheet"])
    text = lambda r, c: norm(str(sh.cell_value(r, c))).strip() if c is not None and c < sh.ncols else ""
    out, line = [], ""
    for r in range(sh.nrows):
        no, name = sh.cell_value(r, cfg["no_col"]), text(r, cfg["name_col"])
        if "line_col" in cfg and isinstance(no, float):
            line = text(r, cfg["line_col"]) or line  # ライン名は結合セル（先頭の行だけに入っている）
        if isinstance(no, float) and no.is_integer() and name:
            temp = re.sub(r"[℃\s]", "", text(r, cfg.get("temp_col")))
            out.append({"no": str(int(no)), "type": name, "plant": line if "line_col" in cfg else text(r, cfg.get("plant_col")) or None,
                        "temp": temp or None})
    return out


def seed(conn):
    """FORMS の seed にある機器を測定機器に登録する。既にある機器（種類 + №）は空欄だけ埋める（アプリで直した値は残す）。"""
    from instruments import area_by_place
    now = dt.datetime.now().isoformat(timespec="seconds")
    result = {}
    for name, form in FORMS.items():
        if "seed" not in form:
            continue
        added = 0
        for n, s in enumerate(read_seed(form), 1):
            no, place, plant = s["no"], s["type"], s["plant"]
            area = area_by_place(f"{plant or ''} {place}")
            row = conn.execute("SELECT id FROM instruments WHERE kind=? AND no=?", (form["kind"], no)).fetchone()
            if row:
                iid = row[0]
                conn.execute("UPDATE instruments SET type=COALESCE(type, ?), plant=COALESCE(plant, ?), area=COALESCE(area, ?), "
                             "sort_order=COALESCE(sort_order, ?) WHERE id=?", (place, plant, area, n, iid))
            else:
                iid = conn.execute(
                    "INSERT INTO instruments(kind, no, type, plant, area, status, sort_order, source, updated_at) VALUES (?,?,?,?,?, '使用中', ?,?,?)",
                    (form["kind"], no, place, plant, area, n, form["seed"]["file"], now)).lastrowid
                added += 1
            if form.get("type") == "heat" and s["temp"]:  # 検査温度（98℃）を初期値に。検査で使った値があればそちらを残す
                conn.execute("INSERT OR IGNORE INTO calib_presets(form, instrument_id, data) VALUES (?,?,?)",
                             (name, iid, json.dumps({"zone": heat_zone(s["temp"])}, ensure_ascii=False)))
        result[name] = added
    conn.commit()
    return result


# ---------------------------------------------------------------- 印刷（紙の記録書と同じ並び、A4 横）
PRINT_CSS = """
@page { size: A4 landscape; margin: 7mm 9mm; }
* { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #000; font: 9.5pt/1.3 "Yu Gothic", "Meiryo", sans-serif; }
.sheet { width: 279mm; margin: 0 auto; padding: 4mm 0; }
.bar { display: flex; gap: 8px; justify-content: center; padding: 10px; background: #eef1f4; border-bottom: 1px solid #ccd; }
.bar button { font: inherit; font-size: 15px; padding: 6px 18px; cursor: pointer; }
.top { display: flex; justify-content: space-between; align-items: flex-start; }
.code { font-size: 9pt; }
h1 { font-size: 15pt; margin: 1mm 0 0; letter-spacing: .08em; text-align: center; flex: 1; }
.stamps { display: flex; border: 1px solid #000; }
.stamps div { width: 20mm; text-align: center; border-left: 1px solid #000; }
.stamps div:first-child { border-left: 0; }
.stamps b { display: block; font-weight: normal; font-size: 8.5pt; border-bottom: 1px solid #000; }
.stamps span { display: flex; align-items: center; justify-content: center; height: 12mm; font-size: 9pt; padding: 0 2px; }
.head { display: grid; grid-template-columns: 1fr 1fr; gap: 1mm 10mm; margin: 2mm 0 2mm; font-size: 10pt; }
.head .u { border-bottom: 1px solid #000; display: inline-block; min-width: 70mm; padding: 0 2mm; }
.rules { display: grid; grid-template-columns: 1fr 1.3fr; gap: 6mm; font-size: 8pt; line-height: 1.25; margin-bottom: 2mm; }
.rules table { border-collapse: collapse; width: 100%; }
.rules td, .rules th { border: 1px solid #000; padding: .5mm 1.5mm; text-align: left; font-weight: normal; }
.rules p { margin: 0 0 .5mm; }
table.main { border-collapse: collapse; width: 100%; font-size: 9pt; }
table.main th, table.main td { border: 1px solid #000; padding: .4mm 1.2mm; text-align: center; vertical-align: middle; }
table.main th { font-weight: normal; font-size: 8.5pt; line-height: 1.25; background: #f2f2f2; }
table.main td.l { text-align: left; }
table.main td.n { text-align: right; white-space: nowrap; }
table.main tbody tr { height: 8mm; page-break-inside: avoid; }
.opt { display: inline-block; min-width: 5.5mm; padding: 0 .5mm; }
.opt.on { border: 1.4px solid #000; border-radius: 50%; font-weight: bold; }
.zone { text-align: left; white-space: nowrap; font-size: 7pt; line-height: 1.05; }
.foot { display: flex; justify-content: space-between; gap: 6mm; font-size: 8.5pt; margin-top: 1.5mm; }
.memo { font-size: 9.5pt; }
@media print { .bar { display: none; } .sheet { padding: 0; } th { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
"""


def render_print(form, cal, rows):
    """印刷用の HTML（様式の type で振り分け）。cal が空 ({}) なら白紙の記録書。"""
    if form.get("type") == "timer":
        return render_print_timer(form, cal, rows)
    if form.get("type") == "conveyor":
        return render_print_conveyor(form, cal, rows)
    if form.get("type") == "dt":
        return render_print_dt(form, cal, rows)
    if form.get("type") == "scale":
        return render_print_scale(form, cal, rows)
    if form.get("type") == "heat":
        return render_print_heat(form, cal, rows)
    if form.get("type") == "magnet":
        return render_print_magnet(form, cal, rows)
    return render_print_temp(form, cal, rows)


def render_print_dt(form, cal, rows):
    """デジタル温度計（A4 横）。rows は様式の行（resolve_lines）に記録を重ねたもの。"""
    e = lambda v: html.escape("" if v is None else str(v))
    blank = not cal.get("id")
    d = cal.get("inspected_on")
    date = f"{int(d[:4])}年 {int(d[5:7])}月 {int(d[8:10])}日" if d else "　　　　年　　　月　　　日"
    rounding = bool(form.get("rounding"))

    def choice(options, cur):
        return "・".join(f'<span class="opt{" on" if o == cur else ""}">{o}</span>' for o in options)

    def num(v, sign=False):
        return f"{e(fmt(v, sign))}℃" if v is not None else ""

    body = []
    for r in rows:
        daily = {1: "合", 0: "否"}.get(r.get("daily_ok"))
        zones = r["zones"]
        zone = "<br>".join(f'{"■" if r.get("zone") == z else "□"}{z}' for z in zones) if len(zones) > 1 else e(zones[0])
        head = ""
        if r["first"]:
            sp = f' rowspan="{r["span"]}"' if r["span"] > 1 else ""
            head = (f'<td{sp}>{r["entry"]}</td><td{sp}>{e(r.get("no"))}</td><td{sp}>{e(r.get("rank"))}</td>'
                    f'<td class="l"{sp}>{e(r.get("plant"))}</td><td class="l"{sp}>{e(r.get("model"))}</td><td class="ln"{sp}>{e(r.get("maker"))}</td>')
        rounded = ""
        if rounding:
            show = r.get("low") and r.get("rounded") is not None and r.get("recorded")
            md = r.get("min_display")
            rounded = f'<td class="n">{num(r.get("rounded")) if show else ""}{f"<br><small>最小{md:.1f}</small>" if show and md else ""}</td>'
        body.append(f"""<tr>{head}
          <td>{choice(["合", "否"], daily)}</td><td class="zone">{zone}</td>
          <td class="n">{num(r.get("ref_display"))}</td><td class="n">{num(r.get("ref_corrected"))}</td>{rounded}
          <td class="n">{num(r.get("inst_display"))}</td><td class="n">{num(r.get("error"), True)}</td>
          <td>{choice(["合", "否"], r.get("result"))}</td><td class="n">{num(r.get("correction"), True)}</td><td>{e(r.get("action_no"))}</td></tr>""")
    stamps = "".join(f"<div><b>{e(label)}</b><span>{e(cal.get(key))}</span></div>" for key, label in form["approvals"])
    daily_items = "".join(f"<p>({i}) {e(t)}</p>" for i, t in enumerate(form["daily_items"], 1))
    refs = "".join(f'<div>{"■" if cal.get("reference") == o else "□"}{e(o)}</div>' for o in form["reference_options"])
    if cal.get("reference") and cal["reference"] not in form["reference_options"]:
        refs += f'<div>■{e(cal["reference"])}</div>'
    lim = f"{form['limit']:.1f}"
    notes = "".join(f"<p>※{e(t)}</p>" for t in form.get("notes", []))
    low_rule = ""
    if rounding:
        low_rule = """<p style="margin-top:1mm"><b>【低温側：器差の求め方と補正の仕方】</b></p>
      <table><tr><th style="width:26mm">検査する温度計の最小表示</th><th>方法</th></tr>
        <tr><td>0.1℃の場合</td><td>標準温度計の補正後温度（ａ）と検査温度計の表示温度（ｂ）とそのまま比較する。器差分を補正する。</td></tr>
        <tr><td>0.5℃の場合</td><td>標準温度計の補正後温度（ａ）を「二捨三入」し、検査温度計の表示温度（ｂ）と比較する。器差分を補正する。</td></tr>
        <tr><td>1.0℃の場合</td><td>標準温度計の補正後温度（ａ）を「四捨五入」し、検査温度計の表示温度（ｂ）と比較する。器差分を補正する。</td></tr></table>"""
    printed = dt.datetime.now().strftime("%Y/%m/%d %H:%M")
    rounded_th = '<th rowspan="2">四捨五入等の<br>処理後温度(℃)</th>' if rounding else ""
    sub = f'<div class="subtitle">{e(form["subtitle"])}</div>' if form.get("subtitle") else ""
    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(form["title"])}{" " + e(d) if d else ""}</title><style>{PRINT_CSS}
.subtitle {{ text-align: center; font-size: 11pt; }}
.refs div {{ line-height: 1.2; font-size: 9pt; }}
.head {{ margin: 1mm 0 1.5mm; }}
.rules {{ font-size: 7.5pt; line-height: 1.2; }}
table.main td {{ white-space: nowrap; }}
table.main td.l {{ white-space: normal; }}
table.main td.ln {{ text-align: left; }}
table.main tbody tr {{ height: 6.6mm; }}
small {{ font-size: 7pt; }}
</style></head><body>
<div class="bar"><button onclick="window.print()">印刷する</button><button onclick="window.close()">閉じる</button></div>
<div class="sheet">
  <div class="top"><div class="code">様式：{e(form["code"])}<br>{e(form.get("created"))}</div><div style="flex:1"><h1>{e(form["title"])}</h1>{sub}</div><div class="stamps">{stamps}</div></div>
  <div class="head">
    <div style="display:grid;gap:1.5mm"><div>検査年月日：<span class="u">{date}</span></div><div>検査者：<span class="u">{e(cal.get("inspector"))}</span></div></div>
    <div style="display:flex;gap:2mm">使用基準器：<div class="refs">{refs}</div></div>
  </div>
  <div class="rules">
    <div><p><b>日常点検項目</b></p>{daily_items}
      <p style="margin-top:1.5mm"><b>合否判定基準</b></p>
      <table><tr><td>器差：±{lim}℃以下</td><td>器差分を補正して使用可能</td></tr><tr><td>器差：±{lim}℃超</td><td>不合格とし、処置する</td></tr></table></div>
    <div>{notes}{low_rule}</div>
  </div>
  <table class="main"><thead>
    <tr><th rowspan="2">№</th><th colspan="5">検査温度計</th><th rowspan="2">日常点検<br>項目</th><th rowspan="2">検査温度</th>
      <th rowspan="2">標準温度計<br>表示(℃)</th><th rowspan="2">標準温度計<br>補正後温度(℃)<br>ａ</th>{rounded_th}
      <th rowspan="2">検査温度計<br>表示(℃)<br>ｂ</th><th rowspan="2">器差(℃)<br>ｂ－ａ</th><th rowspan="2">判定</th><th rowspan="2">補正温度<br>－（ｂ－ａ）</th>
      <th rowspan="2" style="width:28mm">{e(form["action_label"])}</th></tr>
    <tr><th>管理番号</th><th>ﾗﾝｸ</th><th>使用ｴﾘｱ</th><th>型式</th><th>ﾒｰｶｰ</th></tr>
  </thead><tbody>{"".join(body)}</tbody></table>
  <div class="foot"><span class="memo">{f"メモ：{e(cal.get('note'))}" if cal.get("note") else ""}</span><span>{"" if blank else "設備保全アプリで記録　"}印刷 {printed}</span></div>
</div></body></html>"""


def render_print_temp(form, cal, rows):
    """庫内温度計・室温計（A4 横）。rows は機器ごと（記録がなければ空欄で出す）。"""
    e = lambda v: html.escape("" if v is None else str(v))
    blank = not cal.get("id")
    d = cal.get("inspected_on")
    date = f"{int(d[:4])}年 {int(d[5:7])}月 {int(d[8:10])}日" if d else "　　　　年　　　月　　　日"

    def choice(options, cur):
        return "・".join(f'<span class="opt{" on" if o == cur else ""}">{o}</span>' for o in options)

    def num(v, sign=False):
        return f"{e(fmt(v, sign))}℃" if v is not None else "℃"

    body = []
    for n, r in enumerate(rows, 1):
        daily = {1: "合", 0: "否"}.get(r.get("daily_ok"))
        zones = "<br>".join(f'{"■" if r.get("zone") == z else "□"}{z}' for z in form["zones"])
        md = r.get("min_display")
        body.append(f"""<tr>
          <td>{n}</td><td>{e(r.get("no"))}</td><td class="l">{e(r.get("plant"))}</td><td class="l">{e(r.get("type"))}</td>
          <td>{e(f"{md:.1f}℃") if md is not None and not blank and r.get("recorded") else ""}</td>
          <td>{choice(["合", "否"], daily)}</td><td class="zone">{zones}</td>
          <td class="n">{num(r.get("ref_display"))}</td><td class="n">{num(r.get("ref_corrected"))}</td><td class="n">{num(r.get("rounded"))}</td>
          <td class="n">{num(r.get("inst_display"))}</td><td class="n">{num(r.get("error"), True)}</td>
          <td>{choice(["合", "否"], r.get("result"))}</td>
          <td class="n">{num(r.get("correction"), True)}</td><td>{e(r.get("action_no"))}</td></tr>""")
    stamps = "".join(f"<div><b>{e(label)}</b><span>{e(cal.get(key))}</span></div>" for key, label in form["approvals"])
    daily_items = "".join(f"<p>({i}) {e(t)}</p>" for i, t in enumerate(form["daily_items"], 1))
    lim = f"{form['limit']:.1f}"
    printed = dt.datetime.now().strftime("%Y/%m/%d %H:%M")
    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(form["title"])}{" " + e(d) if d else ""}</title><style>{PRINT_CSS}</style></head><body>
<div class="bar"><button onclick="window.print()">印刷する</button><button onclick="window.close()">閉じる</button></div>
<div class="sheet">
  <div class="top"><div class="code">様式：{e(form["code"])}</div><h1>{e(form["title"])}</h1><div class="stamps">{stamps}</div></div>
  <div class="head">
    <div>検査年月日：<span class="u">{date}</span></div>
    <div>使用基準器：<span class="u">検査済みデジタル温度計（台帳№ {e(cal.get("reference")) or "　　　"}）</span></div>
    <div>検査者：<span class="u">{e(cal.get("inspector"))}</span></div><div></div>
  </div>
  <div class="rules">
    <div><p><b>日常点検項目</b></p>{daily_items}
      <p style="margin-top:1.5mm"><b>合否判定基準</b></p>
      <table><tr><td>器差：±{lim}℃未満</td><td>器差分を補正して使用可能</td></tr><tr><td>器差：±{lim}℃以上</td><td>不合格とし、処置する</td></tr></table></div>
    <div><p><b>【器差の求め方と補正の仕方】</b></p>
      <table><tr><th style="width:30mm">庫内温度計の最小表示</th><th>方法</th></tr>
        <tr><td>0.1℃の場合</td><td>基準温度計の補正温度（Ａ）と庫内温度計の表示温度（Ｂ）とそのまま比較する。器差分を補正する。</td></tr>
        <tr><td>0.5℃の場合</td><td>基準温度計の補正温度（Ａ）を「二捨三入」し、庫内温度計の表示温度（Ｂ）と比較する。器差分を補正する。</td></tr>
        <tr><td>1.0℃の場合</td><td>基準温度計の補正温度（Ａ）を「四捨五入」し、庫内温度計の表示温度（Ｂ）と比較する。器差分を補正する。</td></tr></table>
      <p style="margin-top:.8mm">器差 ＝ 表示温度（Ｂ）－ 処理後の温度　／　補正温度 ＝ －器差（庫内温度計の表示に足すと基準温度）</p></div>
  </div>
  <table class="main"><thead>
    <tr><th rowspan="2">№</th><th colspan="4">検査温度計</th><th rowspan="2">日常点検<br>項目</th><th rowspan="2">検査温度</th>
      <th rowspan="2">基準温度計<br>表示(℃)</th><th rowspan="2">基準温度計<br>補正温度(℃)<br>（Ａ）</th><th rowspan="2">四捨五入等の<br>処理後の<br>温度(℃)</th>
      <th rowspan="2">庫内温度計<br>表示温度(℃)<br>（Ｂ）</th><th rowspan="2">器差(℃)</th><th rowspan="2">判定</th><th rowspan="2">補正温度</th>
      <th rowspan="2" style="width:30mm">{e(form["action_label"])}</th></tr>
    <tr><th>管理番号</th><th>使用ｴﾘｱ</th><th>{e(form["name_label"])}</th><th>最小表示</th></tr>
  </thead><tbody>{"".join(body)}</tbody></table>
  <div class="foot"><span class="memo">{f"メモ：{e(cal.get('note'))}" if cal.get("note") else ""}</span><span>{"" if blank else "設備保全アプリで記録　"}印刷 {printed}</span></div>
</div></body></html>"""


def heat_zone(v):
    """加熱装置の検査温度の入力 → '98℃'（空欄は None）。数字でなければそのまま（「高温」など）。"""
    from db import norm
    t = re.sub(r"[℃\s]", "", norm(str(v or "")))
    if not t:
        return None
    try:
        return f"{float(t):g}℃"
    except ValueError:
        return t


def render_print_heat(form, cal, rows):
    """加熱装置に付属している温度計（A4 横）。rows は機器ごと（記録がなければ空欄。検査温度は初期値を出す）。紙の行数まで空き行を足す。"""
    e = lambda v: html.escape("" if v is None else str(v))
    blank = not cal.get("id")
    d = cal.get("inspected_on")
    date = f"{int(d[:4])}年 {int(d[5:7])}月 {int(d[8:10])}日" if d else "　　　　年　　　月　　　日"
    no_is_row = form.get("no_is_row")

    def choice(options, cur):
        return "・".join(f'<span class="opt{" on" if o == cur else ""}">{o}</span>' for o in options)

    def num(v, sign=False):
        return f"{e(fmt(v, sign))}℃" if v is not None else "℃"

    rows = list(rows)
    # 蒸煮BOX: 同じラインが続く行はライン欄を結合する
    spans = [1] * len(rows)
    if no_is_row:
        i = 0
        while i < len(rows):
            j = i + 1
            while j < len(rows) and rows[j].get("plant") and rows[j].get("plant") == rows[i].get("plant"):
                spans[j] = 0
                j += 1
            spans[i] = j - i
            i = j
    body = []
    last_no = 0
    for n, r in enumerate(rows, 1):
        daily = {1: "合", 0: "否"}.get(r.get("daily_ok"))
        try:
            last_no = max(last_no, int(r.get("no") or 0))
        except ValueError:
            pass
        if no_is_row:
            plant = f'<td class="l" rowspan="{spans[n - 1]}">{e(r.get("plant"))}</td>' if spans[n - 1] > 1 else "" if spans[n - 1] == 0 else f'<td class="l">{e(r.get("plant"))}</td>'
            head = f'<td>{e(r.get("no"))}</td>{plant}<td class="l">{e(r.get("type"))}</td>'
        else:
            head = f'<td>{n}</td><td>{e(r.get("no"))}</td><td class="l">{e(r.get("plant"))}</td><td class="l">{e(r.get("type"))}</td>'
        zone = r.get("zone")
        body.append(f"""<tr>{head}
          <td>{choice(["合", "否"], daily)}</td><td>{e(zone) if zone else "℃"}</td>
          <td class="n">{num(r.get("ref_display"))}</td><td class="n">{num(r.get("ref_corrected"))}</td>
          <td class="n">{num(r.get("inst_display"))}</td><td class="n">{num(r.get("error"), True)}</td>
          <td>{choice(["合", "否"], r.get("result"))}</td>
          <td class="n">{num(r.get("correction"), True)}</td><td>{e(r.get("action_no"))}</td></tr>""")
    for k in range(len(rows), max(form.get("print_rows", 0), len(rows))):  # 紙と同じく空き行
        no = (last_no + k - len(rows) + 1) if no_is_row else k + 1
        head = f"<td>{no}</td><td></td><td></td>" if no_is_row else f"<td>{no}</td><td></td><td></td><td></td>"
        body.append(f"""<tr>{head}<td>{choice(["合", "否"], None)}</td><td>℃</td><td class="n">℃</td><td class="n">℃</td>
          <td class="n">℃</td><td class="n">℃</td><td>{choice(["合", "否"], None)}</td><td class="n">℃</td><td></td></tr>""")
    stamps = "".join(f"<div><b>{e(label)}</b><span>{e(cal.get(key))}</span></div>" for key, label in form["approvals"])
    daily_items = "".join(f"<p>({i}) {e(t)}</p>" for i, t in enumerate(form["daily_items"], 1))
    ref = cal.get("reference")
    ref_no = (cal.get("extra") or {}).get("ref_no")
    refs = "".join(f'<div>{"■" if ref == o else "□"}{e(o)}</div>' for o in form["reference_options"])
    if ref and ref not in form["reference_options"]:
        refs += f"<div>■{e(ref)}</div>"
    refs += f'<div>　（台帳№ <span class="u" style="min-width:30mm">{e(ref_no)}</span>）</div>'
    lim = f"{form['limit']:.1f}"
    printed = dt.datetime.now().strftime("%Y/%m/%d %H:%M")
    cols = 2 if no_is_row else 3
    sub_th = (f'<tr><th>{e(form["plant_label"])}</th><th>{e(form["name_label"])}</th></tr>' if no_is_row
              else f'<tr><th>管理番号</th><th>{e(form["plant_label"])}</th><th>{e(form["name_label"])}</th></tr>')
    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(form["title"])}{" " + e(d) if d else ""}</title><style>{PRINT_CSS}
.refs div {{ line-height: 1.3; font-size: 9.5pt; }}
.head .u {{ min-width: 50mm; }}
table.main tbody tr {{ height: {6.4 if len(body) > 12 else 9}mm; }}
</style></head><body>
<div class="bar"><button onclick="window.print()">印刷する</button><button onclick="window.close()">閉じる</button></div>
<div class="sheet">
  <div class="top"><div class="code">{e(form["code"])}</div><h1>{e(form.get("print_title") or form["title"])}</h1><div class="stamps">{stamps}</div></div>
  <div class="head">
    <div style="display:grid;gap:1.5mm"><div>検査年月日：<span class="u">{date}</span></div><div>検査者：<span class="u">{e(cal.get("inspector"))}</span></div></div>
    <div style="display:flex;gap:2mm">使用基準器：<div class="refs">{refs}</div></div>
  </div>
  <div class="rules">
    <div><p><b>日常点検項目</b></p>{daily_items}</div>
    <div><p><b>合否判定基準</b></p>
      <table><tr><td>器差：±{lim}℃以下</td><td>器差分を補正して使用可能</td></tr><tr><td>器差：±{lim}℃超</td><td>不合格とし、処置する</td></tr></table></div>
  </div>
  <table class="main"><thead>
    <tr><th rowspan="2" style="width:9mm">№</th><th colspan="{cols}">検査温度計</th><th rowspan="2">日常点検<br>項目</th><th rowspan="2">検査温度</th>
      <th rowspan="2">基準温度計<br>表示(℃)</th><th rowspan="2">基準温度計<br>補正温度(℃)</th><th rowspan="2">検査温度計<br>表示(℃)</th>
      <th rowspan="2">器差(℃)</th><th rowspan="2">判定</th><th rowspan="2">補正温度</th>
      <th rowspan="2" style="width:42mm">{e(form["action_label"])}</th></tr>
    {sub_th}
  </thead><tbody>{"".join(body)}</tbody></table>
  <div class="foot"><span class="memo">{f"メモ：{e(cal.get('note'))}" if cal.get("note") else ""}</span><span>{"" if blank else "設備保全アプリで記録　"}印刷 {printed}</span></div>
</div></body></html>"""


# ---- タイマー・蒸煮コンベア（A4 縦）
PORTRAIT_CSS = PRINT_CSS.replace("size: A4 landscape; margin: 7mm 9mm;", "size: A4 portrait; margin: 14mm 16mm;") + """
.sheet { width: 178mm; }
.ptop { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 4mm; }
.pt h1 { text-align: center; font-size: 15pt; margin: 6mm 0 8mm; font-weight: normal; letter-spacing: .05em; }
.stamps div { width: 22mm; }
.stamps span { height: 14mm; }
.lines { display: grid; gap: 4mm; font-size: 11pt; }
.lines .u { border-bottom: 1px solid #000; display: inline-block; min-width: 72mm; padding: 0 2mm; }
.crit { margin: 7mm 0 4mm; font-size: 11pt; line-height: 1.6; }
table.pm { border-collapse: collapse; width: 100%; font-size: 10.5pt; }
table.pm th, table.pm td { border: 1px solid #000; padding: 1mm 1.5mm; text-align: center; vertical-align: middle; }
table.pm th { font-weight: normal; background: #f2f2f2; font-size: 9.5pt; line-height: 1.3; }
table.pm tbody tr { height: 13mm; }
table.pm td.l { text-align: left; }
table.pm td.n { text-align: right; white-space: nowrap; }
table.pm .thick { border: 2.2px solid #000; }
.verdict { text-align: center; font-size: 14pt; margin: 7mm 0; }
.action { border: 1px solid #000; min-height: 70mm; margin-top: 8mm; padding: 2mm 3mm; font-size: 10.5pt; white-space: pre-wrap; }
.action b { display: block; font-weight: normal; margin-bottom: 2mm; }
.made { text-align: right; font-size: 9pt; margin-top: 4mm; }
"""


def _num_text(v, dec=None):
    """12.0 → '12'、12.5 → '12.5'（dec を指定すればその桁）。"""
    if v is None:
        return ""
    if dec is not None:
        return f"{v:.{dec}f}"
    return f"{v:f}".rstrip("0").rstrip(".")


def _print_common(form, cal):
    e = lambda v: html.escape("" if v is None else str(v))
    d = cal.get("inspected_on")
    date = f"{int(d[:4])}年 {int(d[5:7])}月 {int(d[8:10])}日" if d else "　　　　年　　　月　　　日"
    stamps = "".join(f"<div><b>{e(label)}</b><span>{e(cal.get(key))}</span></div>" for key, label in form["approvals"])
    extra = cal.get("extra") or {}
    return e, date, stamps, extra


def _page(form, cal, inner):
    e = lambda v: html.escape("" if v is None else str(v))
    printed = dt.datetime.now().strftime("%Y/%m/%d %H:%M")
    d = cal.get("inspected_on")
    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(form["title"])}{" " + e(d) if d else ""}</title><style>{PORTRAIT_CSS}</style></head><body>
<div class="bar"><button onclick="window.print()">印刷する</button><button onclick="window.close()">閉じる</button></div>
<div class="sheet pt">{inner}
  <div class="foot"><span>{"" if not cal.get("id") else "設備保全アプリで記録"}</span><span>様式作成日：{e(form.get("created"))}　印刷 {printed}</span></div>
</div></body></html>"""


def _signed(v):
    """差異の表示（+1.35 / -2.10 / 0.00）。"""
    return "" if v is None else "0.00" if v == 0 else f"{v:+.2f}"


def _min_sec(d, m, s):
    """分・秒（片方だけ入っていればもう片方は 0）。"""
    if d.get(m) is None and d.get(s) is None:
        return "", ""
    return _num_text(d.get(m) or 0.0), _num_text(d.get(s) or 0.0)


def _choice(options, cur):
    return "・".join(f'<span class="opt{" on" if o == cur else ""}">{o}</span>' for o in options)


def _pad(rows, n):
    rows = [r for r in rows]
    return rows + [{"data": {}} for _ in range(max(0, n - len(rows)))]


def render_print_timer(form, cal, rows):
    e, date, stamps, extra = _print_common(form, cal)
    body = []
    for r in _pad(rows, form["rows"]):
        d = r.get("data") or {}
        t = lambda m, s: "{} 分　{} 秒".format(*map(e, _min_sec(d, m, s)))
        diff = d.get("diff")
        body.append(f"""<tr><td class="l">{e(d.get("device"))}</td><td>{t("set_min", "set_sec")}</td><td>{t("act_min", "act_sec")}</td>
          <td class="n">{e(_signed(diff))} 秒</td><td>{_choice(["合", "否"], r.get("result"))}</td><td class="l">{e(d.get("remark"))}</td></tr>""")
    inner = f"""
  <div class="code">様式番号：{e(form["code"])}</div>
  <h1>{e(form["title"])}</h1>
  <div class="ptop">
    <div class="lines">
      <div>検査年月日：<span class="u">{date}</span></div>
      <div>ライン名：<span class="u">{e(extra.get("line_name"))}</span></div>
      <div>工程名：<span class="u">{e(extra.get("process_name"))}</span></div>
      <div>ストップウォッチの管理番号：<span class="u" style="min-width:50mm">{e(cal.get("reference"))}</span></div>
    </div>
    <div class="stamps">{stamps}</div>
  </div>
  <div class="crit">【測定回数】 {e(form.get("measure_note"))}<br>【合否判定基準】 ±{form["limit"]:.2f}秒以内</div>
  <table class="pm"><thead><tr><th style="width:24mm">加熱装置の<br>名前又は番号</th><th>タイマー設定時間<br>（①）</th><th>実測時間<br>（②）</th>
    <th style="width:24mm">差異<br>（②－①）</th><th style="width:20mm">判定</th><th style="width:34mm">備考</th></tr></thead>
    <tbody>{"".join(body)}</tbody></table>
  <div class="action"><b>{e(form["note_label"])}</b>{e(cal.get("note"))}</div>"""
    return _page(form, cal, inner)


def render_print_conveyor(form, cal, rows):
    e, date, stamps, extra = _print_common(form, cal)
    body = []
    for n, r in enumerate(_pad(rows, form["rows"]), 1):
        d = r.get("data") or {}
        ms = lambda m, s: "{}′ {}″".format(*map(e, _min_sec(d, m, s)))
        diff = d.get("diff")
        body.append(f"""<tr><td>{n}</td><td>{e(_num_text(d.get("freq")))}</td><td>{ms("ref_min", "ref_sec")}</td><td class="n">{e(_num_text(d.get("ref_total")))}</td>
          <td>{ms("act_min", "act_sec")}</td><td class="n">{e(_num_text(d.get("act_total")))}</td>
          <td class="n thick">{e(_signed(diff))}</td><td class="l">{e(d.get("remark"))}</td></tr>""")
    ccp = e(extra.get("ccp_no")) or "＿"
    time = e(extra.get("inspected_time"))
    inner = f"""
  <div class="code">様式番号：{e(form["code"])}</div>
  <h1>CCP№{ccp} {e(form["title"])}</h1>
  <div class="ptop"><div></div><div class="stamps">{stamps}</div></div>
  <div class="lines">
    <div>検査年月日：<span class="u">{date}{"　" + time if time else ""}</span></div>
    <div>検査時製造品目：<span class="u">コード№ {e(extra.get("product_code"))}　　品名 {e(extra.get("product_name"))}</span></div>
    <div>使用計測器：<span class="u">{e(cal.get("reference"))}</span></div>
  </div>
  <div class="crit" style="font-size:10pt">判定については、{form["rows"]}回の測定を実施し、基準通過時間との差異（太線囲み）が{form["rows"]}回とも±{_num_text(form["limit"])}％以内であれば判定合格、1回でも{_num_text(form["limit"])}％以上の差異が発生した場合は判定否とし、改善措置をとることとする。</div>
  <table class="pm"><thead>
    <tr><th rowspan="2" style="width:9mm">№</th><th>設定周波数</th><th colspan="2">基準通過時間</th><th colspan="2">実測通過時間</th><th class="thick">差異<br>(②/①-1)×100</th><th rowspan="2" style="width:26mm">備考</th></tr>
    <tr><th>(Hz)</th><th>(分′秒″)</th><th>(秒) ①</th><th>(分′秒″)</th><th>(秒) ②</th><th class="thick">(％)</th></tr>
  </thead><tbody>{"".join(body)}</tbody></table>
  <div class="verdict">判定：　{_choice(["合", "否"], cal.get("result"))}</div>
  <div class="action" style="min-height:50mm"><b>{e(form["note_label"])}</b>{e(cal.get("note"))}</div>"""
    return _page(form, cal, inner)



# ---------------------------------------------------------------- 秤の校正（type: scale）
# 行 = 測定機器「秤量器」（No・プラント・型式・表示目盛は台帳から）。分銅 3 つの表示を見て、許容差は 表示目盛 × 倍率（Sheet3 の定期検査）
SCALE_FACTORS = [(100, 1), (12000, 2), (None, 3)]  # 分銅の重さ（g）まで → 倍率（100g以下 ×1、12kg以下 ×2、12kg超 ×3）
_MASS_RE = re.compile(r"^\s*([0-9]*\.?[0-9]+)\s*(kg|k|g)?\s*$", re.I)


def _mass_norm(text):
    from db import norm
    return norm(str(text)).replace("㎏", "kg").replace("ｇ", "g").replace("ｋ", "k").replace(" ", "").lower()


def parse_mass(text, default_unit="kg"):
    """「10」「2000g」「1.5k」「0.002㎏」→ (グラム, 単位の倍率 1 か 1000)。数字だけは kg（原紙の見出しが「分銅k」）。読めなければ (None, None)。"""
    if text in (None, ""):
        return None, None
    if isinstance(text, (int, float)):
        text = f"{text:g}"
    m = _MASS_RE.match(_mass_norm(text))
    if not m:
        return None, None
    unit = (m.group(2) or default_unit).lower()
    factor = 1 if unit == "g" else 1000
    return _d(m.group(1)) * factor, factor


def mass_text(text):
    """分銅の表記をそろえる（10 → 10kg、2000ｇ → 2000g）。"""
    g, factor = parse_mass(text)
    if g is None:
        return str(text).strip() if text not in (None, "") else None
    v = g / factor
    return f"{v.normalize():f}{'g' if factor == 1 else 'kg'}"


def parse_division(division, capacity=None):
    """表示目盛 → [(上限 g または None, 目盛 g), ...]。読めなければ []。
    「5g」「0.002㎏」/「6/15/30、2g/5g/10g」「300/600/1500.0.1/0.2/0.5」「3/6/15.1/2/5」（上限/上限/上限 区切り 目盛/目盛/目盛）"""
    if not division:
        return []
    t = _mass_norm(division)
    single = parse_mass(t, default_unit="g")[0]
    if single is not None:
        return [(None, single)]
    m = re.fullmatch(r"(\d+(?:/\d+)+)[、,.](.+)", t)
    if not m:
        return []
    caps = [_d(x) for x in m.group(1).split("/")]
    divs_txt = [x for x in m.group(2).split("/") if x]
    unit_tail = "kg" if m.group(2).endswith("kg") else "g"
    divs = [parse_mass(x if re.search(r"[a-z]$", x) else x + unit_tail, default_unit="g")[0] for x in divs_txt]
    if len(caps) != len(divs) or None in divs:
        return []
    cap_g = parse_mass(capacity, default_unit="kg")[0] if capacity else None
    top = caps[-1]
    if cap_g is not None and top * 1000 == cap_g:
        mult = 1000
    elif cap_g is not None and top == cap_g:
        mult = 1
    else:
        mult = 1 if top >= 100 else 1000  # 300/600/1500 は g、6/15/30 は kg
    return [(c * mult, dv) for c, dv in zip(caps, divs)]


def scale_tolerance(ranges, weight_g):
    """分銅の重さに対する (目盛 g, 倍率, 許容差 g)。表示目盛が読めなければ None。"""
    if not ranges or weight_g is None:
        return None
    div = next((dv for cap, dv in ranges if cap is None or weight_g <= cap), ranges[-1][1])
    factor = next(f for lim, f in SCALE_FACTORS if lim is None or weight_g <= lim)
    return div, factor, div * factor


def compute_scale(row, ranges):
    """秤 1 台分。data の w1..w3（分銅）・r1..r3（表示）から差と判定を入れる。result_manual があればそれを判定にする。"""
    d = row["data"]
    checks = []
    for i in (1, 2, 3):
        w, r = d.get(f"w{i}"), d.get(f"r{i}")
        wg, factor = parse_mass(w)
        d.pop(f"diff{i}", None), d.pop(f"tol{i}", None), d.pop(f"ok{i}", None)
        if wg is None or r is None:
            continue
        diff = _d(r) * factor - wg
        d[f"diff{i}"] = float(diff)
        tol = scale_tolerance(ranges, wg)
        if tol:
            d[f"tol{i}"] = float(tol[2])
            ok = abs(diff) <= tol[2]
            d[f"ok{i}"] = ok
            checks.append(ok)
        else:
            checks.append(None)  # 表示目盛が読めない（判定は手で）
    visual = [d.get("appearance"), d.get("level")]
    if "否" in visual or False in checks:
        auto = "否"
    elif checks and all(c is True for c in checks):
        auto = "合"
    else:
        auto = None
    d["result_auto"] = auto
    row["result"] = d.get("result_manual") or auto
    return row


def build_scale_rows(form, raw_rows, instruments):
    """画面の行 → 保存する行。instruments = {id: 測定機器の dict}。空の行は捨てる。"""
    from db import norm
    out = []
    for n, r in enumerate(raw_rows or [], 1):
        iid = r.get("instrument_id")
        inst = instruments.get(iid)
        if not inst:
            raise ValueError(f"{n}行目: {form['kind']}ではない機器です")
        where = f"{form['kind']} {inst['no']}"
        d = {"appearance": r.get("appearance") or None, "level": r.get("level") or None,
             "result_manual": r.get("result_manual") or None, "remark": (norm(str(r.get("remark") or "")).strip() or None)}
        for k in ("appearance", "level", "result_manual"):
            if d[k] not in (None, "合", "否"):
                raise ValueError(f"{where}: 合・否 から選んでください")
        for i in (1, 2, 3):
            d[f"w{i}"] = mass_text(r.get(f"w{i}"))
            if d[f"w{i}"] and parse_mass(d[f"w{i}"])[0] is None:
                raise ValueError(f"{where}: 分銅{i}「{r.get(f'w{i}')}」が読めません（10kg・2000g のように）")
            d[f"r{i}"] = to_num(r.get(f"r{i}"), f"表示{i}", where)
        entered = any(d[k] for k in ("appearance", "level", "result_manual", "remark")) or any(d[f"r{i}"] is not None for i in (1, 2, 3))
        if not entered:
            continue  # 何も書いていない秤（検査しなかった）は残さない
        row = {"instrument_id": iid, "sort_order": n, "data": d}
        out.append(compute_scale(row, parse_division(inst.get("division"), inst.get("capacity"))))
    return out


def scale_event_note(row):
    d = row["data"]
    parts = [f"外観{d['appearance']}" if d.get("appearance") else "", f"水平器{d['level']}" if d.get("level") else ""]
    for i in (1, 2, 3):
        if d.get(f"w{i}") and d.get(f"r{i}") is not None:
            diff = d.get(f"diff{i}")
            parts.append(f"{d[f'w{i}']}→{_num_text(d[f'r{i}'])}" + (f"（{diff:+g}g）" if diff else ""))
    if row.get("result"):
        parts.append(row["result"] + ("（手入力）" if d.get("result_manual") and d.get("result_manual") != d.get("result_auto") else ""))
    if d.get("remark"):
        parts.append(d["remark"])
    return " ".join(p for p in parts if p) or None


def read_scale_presets(form):
    """原紙シートの分銅（No ごと）。数字だけは kg。"""
    import xlrd
    from db import norm
    cfg = form["preset_seed"]
    sh = xlrd.open_workbook(os.path.join(HERE, cfg["file"])).sheet_by_name(cfg["sheet"])
    out = {}
    for r in range(sh.nrows):
        no = sh.cell_value(r, 0)
        if not isinstance(no, str) or not re.fullmatch(r"[前後]\d+", norm(no).strip()):
            continue
        ws = [mass_text(sh.cell_value(r, c)) for c in (5, 7, 9)]
        if any(ws):
            out[norm(no).strip()] = {f"w{i}": w for i, w in enumerate(ws, 1)}
    return out


def seed_scale_presets(conn):
    """原紙の分銅を秤ごとの初期値（calib_presets）に入れる。検査で使った分銅で上書きされていればそのまま。"""
    import json
    result = {}
    for name, form in FORMS.items():
        if form.get("type") != "scale" or "preset_seed" not in form:
            continue
        added = 0
        for no, data in read_scale_presets(form).items():
            i = conn.execute("SELECT id FROM instruments WHERE kind=? AND no=?", (form["kind"], no)).fetchone()
            if not i:
                continue
            cur = conn.execute("INSERT OR IGNORE INTO calib_presets(form, instrument_id, data) VALUES (?,?,?)",
                               (name, i[0], json.dumps(data, ensure_ascii=False)))
            added += cur.rowcount
        result[name] = added
    conn.commit()
    return result


def render_print_scale(form, cal, rows):
    """秤の校正（A4 縦、行が多いので複数ページ。見出しは各ページに出る）。"""
    e = lambda v: html.escape("" if v is None else str(v))
    d = cal.get("inspected_on")
    date = f"{int(d[:4])}年 {int(d[5:7])}月 {int(d[8:10])}日" if d else "　　　　年　　　月　　　日"
    stamps = "".join(f"<div><b>{e(label)}</b><span>{e(cal.get(key))}</span></div>" for key, label in form["approvals"])
    body = []
    for r in rows:
        x = r.get("data") or {}
        cells = ""
        for i in (1, 2, 3):
            ok = x.get(f"ok{i}")
            mark = ' class="n ng"' if ok is False else ' class="n"'
            cells += f'<td class="w">{e(x.get(f"w{i}"))}</td><td{mark}>{e(_num_text(x.get(f"r{i}")))}</td>'
        body.append(f"""<tr><td class="no">{e(r.get("no"))}</td><td class="l">{e(r.get("plant"))}</td><td class="l">{e(r.get("model"))}</td>
          <td>{_choice(["合", "否"], x.get("appearance"))}</td><td>{_choice(["合", "否"], x.get("level"))}</td>{cells}
          <td>{_choice(["合", "否"], r.get("result"))}</td><td class="l small">{e(r.get("division"))}</td><td class="l small">{e(x.get("remark"))}</td></tr>""")
    printed = dt.datetime.now().strftime("%Y/%m/%d %H:%M")
    rule = "　".join(f"{lab}：±表示目盛{'×' + str(f) if f > 1 else ''}" for lab, f in (("100g以下", 1), ("100g超え～12kg以下", 2), ("12kg超え～", 3)))
    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(form["title"])}{" " + e(d) if d else ""}</title><style>{PRINT_CSS.replace("size: A4 landscape; margin: 7mm 9mm;", "size: A4 portrait; margin: 9mm 9mm;")}
.sheet {{ width: 192mm; }}
table.main {{ font-size: 8.5pt; table-layout: fixed; }}
table.main td {{ overflow: hidden; }}
table.main thead {{ display: table-header-group; }}
table.main tbody tr {{ height: 6.4mm; }}
table.main td {{ white-space: nowrap; }}
table.main td.l {{ white-space: normal; text-align: left; }}
table.main td.w {{ font-size: 7.5pt; color: #333; }}
table.main td.ng {{ font-weight: bold; text-decoration: underline; }}
table.main td.small {{ font-size: 6.5pt; word-break: break-all; }}
table.main td.no {{ font-weight: bold; }}
.opt {{ min-width: 3.5mm; padding: 0; }}
.stamps div {{ width: 18mm; }}
.stamps span {{ height: 11mm; }}
.lines {{ display: flex; gap: 10mm; margin: 2mm 0; font-size: 10pt; }}
.lines .u {{ border-bottom: 1px solid #000; display: inline-block; min-width: 45mm; padding: 0 2mm; }}
.rule {{ font-size: 8pt; margin-bottom: 1.5mm; }}
</style></head><body>
<div class="bar"><button onclick="window.print()">印刷する</button><button onclick="window.close()">閉じる</button></div>
<div class="sheet">
  <div class="top"><div class="code">{e(form["code"])}</div><div style="flex:1;text-align:center"><h1>{e(form["title"])}</h1><div style="font-size:9pt">{e(form.get("note_top"))}</div></div><div class="stamps">{stamps}</div></div>
  <div class="lines"><div>実施日：<span class="u">{date}</span></div><div>{e(form["reference_label"])}：<span class="u">{e(cal.get("reference"))}</span></div></div>
  <div class="rule">許容差（定期検査）　{rule}</div>
  <table class="main"><thead>
    <tr><th rowspan="2" style="width:10mm">No</th><th rowspan="2" style="width:24mm">プラント</th><th rowspan="2" style="width:21mm">型式</th><th colspan="2">目視点検</th><th colspan="7">分銅点検</th><th rowspan="2" style="width:20mm">表示目盛</th><th rowspan="2" style="width:18mm">備考</th></tr>
    <tr><th style="width:12.5mm">外観</th><th style="width:12.5mm">水平器</th><th>分銅</th><th>表示</th><th>分銅</th><th>表示</th><th>分銅</th><th>表示</th><th style="width:12.5mm">判定</th></tr>
  </thead><tbody>{"".join(body)}</tbody></table>
  <div class="foot"><span class="memo">{f"メモ：{e(cal.get('note'))}" if cal.get("note") else ""}</span><span>{"" if not cal.get("id") else "設備保全アプリで記録　"}印刷 {printed}</span></div>
</div></body></html>"""


# ---------------------------------------------------------------- マグネットトラップ 磁力確認記録（type: magnet）
# 行 = 測定機器「マグネットバー」（No・プラント・工程名・使用方法・本数・メーカー・購入年月・購入時のガウス数は台帳から）。
# 1 本ごとのガウス数（最高値）を入れ、全部が基準値（手持 3000G / 取付 5000G）以上なら合、1 本でも下回れば否。
# 予備マグネットは機器にせず、記録の extra.spares（[{label, g: [..]}]）に残す（判定なし）。
def bar_count(text):
    """「単」→ 1、「複（8本）」「8」→ 8。読めなければ 1。"""
    from db import norm
    t = norm(str(text or ""))
    m = re.search(r"(\d+)", t)
    return max(1, int(m.group(1))) if m else 1


def magnet_limit(form, purpose):
    return form["limits"]["手持"] if "手持" in (purpose or "") else form["limits"]["取付"]


def compute_magnet(form, row, inst):
    """1 か所分。row["data"] = {g: [本ごとのガウス数], result_manual, action}。判定（手で選んだ合・否が優先）を入れる。"""
    d = row["data"]
    limit = magnet_limit(form, inst.get("purpose"))
    vals = [v for v in d.get("g", []) if v is not None]
    d["limit"] = limit
    d["min"] = min(vals) if vals else None
    if vals and min(vals) < limit:
        auto = "否"
    elif vals and len(vals) >= bar_count(inst.get("capacity")):
        auto = "合"
    else:
        auto = None  # 入れていない本がある
    d["auto"] = auto
    row["result"] = d.get("result_manual") or auto
    return row


def build_magnet_rows(form, raw_rows, insts):
    """画面から来た行 → 保存する行（何も入れていない場所は捨てる）。insts = {id: 台帳の行}。"""
    from db import norm
    out = []
    for n, r in enumerate(raw_rows or [], 1):
        iid = r.get("instrument_id")
        if iid not in insts:
            raise ValueError(f"{n}行目: {form['kind']}ではありません")
        inst = insts[iid]
        where = f"No.{inst['no']}"
        bars = min(bar_count(inst.get("capacity")), form["max_bars"])
        g = [to_num(v, f"{k}本目のガウス数", where) for k, v in enumerate((r.get("g") or [])[:bars], 1)]
        if any(v is not None and v < 0 for v in g):
            raise ValueError(f"{where}: ガウス数がマイナスです")
        while g and g[-1] is None:
            g.pop()
        manual = r.get("result_manual") if r.get("result_manual") in ("合", "否") else None
        action = norm(str(r.get("action") or "")).strip() or None
        if not g and not manual and not action:
            continue
        out.append(compute_magnet(form, {"instrument_id": iid, "sort_order": n,
                                         "data": {"g": g, "result_manual": manual, "action": action}}, inst))
    return out


def build_magnet_spares(form, raw):
    """予備マグネット [{label, g}] を整える（名前も数字もない行は捨てる）。"""
    from db import norm
    out = []
    for n, s in enumerate(raw or [], 1):
        label = norm(str(s.get("label") or "")).strip() or None
        g = [to_num(v, f"{k}本目のガウス数", f"予備マグネット {label or n}") for k, v in enumerate((s.get("g") or [])[:form["spare_values"]], 1)]
        while g and g[-1] is None:
            g.pop()
        if label or g:
            out.append({"label": label, "g": g})
    return out


def gauss_text(v):
    return "" if v is None else f"{v:,.0f}" if float(v).is_integer() else f"{v:,}"


def magnet_event_note(row):
    """測定機器の履歴に残す 1 行（例: 6,790／7,320／… 最低 6,620G 合（基準 5,000G以上））"""
    d = row["data"]
    parts = []
    if d.get("g"):
        parts.append("／".join(gauss_text(v) if v is not None else "—" for v in d["g"]) + "G")
    if row.get("result"):
        parts.append(f"{row['result']}（基準 {gauss_text(d.get('limit'))}G以上）")
    if d.get("action"):
        parts.append(f"改善処置：{d['action']}")
    return " ".join(parts) or None


def read_magnet_seed(form):
    """記録書のテンプレートシートの上の表（No・プラント・工程名・手持/取付・単/複・メーカー・購入年月・購入時のガウス数）。"""
    import xlrd
    from db import norm
    cfg = form["magnet_seed"]
    sh = xlrd.open_workbook(os.path.join(HERE, cfg["file"])).sheet_by_name(cfg["sheet"])
    text = lambda r, c: norm(str(sh.cell_value(r, c))).strip()
    out = []
    for r in range(cfg["first_row"], cfg["last_row"] + 1):
        no, process = sh.cell_value(r, 0), text(r, 2)
        if not (isinstance(no, float) and no.is_integer() and process):
            continue  # 撤去した場所（No だけ残っている行）は登録しない
        bought = sh.cell_value(r, 9)
        bought = (f"{bought:.1f}" if isinstance(bought, float) else norm(str(bought)).strip()) or None
        gauss = sh.cell_value(r, 10)
        out.append({"no": str(int(no)), "plant": text(r, 1) or None, "process": process, "purpose": text(r, 3) or None,
                    "capacity": str(bar_count(text(r, 4))), "maker": text(r, 8) or None, "purchased_raw": bought,
                    "division": (f"{gauss:.0f}" if isinstance(gauss, float) else norm(str(gauss)).strip()) or None})
    return out


def _purchased_iso(raw):
    """「1998.2.27」→ 1998-02-27（年月だけ・読めないものは None）。"""
    m = re.fullmatch(r"(\d{4})\.(\d{1,2})\.(\d{1,2})", raw or "")
    if not m:
        return None
    try:
        return dt.date(*map(int, m.groups())).isoformat()
    except ValueError:
        return None


def seed_magnets(conn):
    """記録書のマグネットを測定機器に登録する。既にある場所（種類 + №）は空欄だけ埋める（アプリで直した値は残す）。"""
    from instruments import area_by_place
    now = dt.datetime.now().isoformat(timespec="seconds")
    result = {}
    for name, form in FORMS.items():
        if "magnet_seed" not in form:
            continue
        added = 0
        for n, s in enumerate(read_magnet_seed(form), 1):
            area = area_by_place(f"{s['plant'] or ''} {s['process']}")
            row = conn.execute("SELECT id FROM instruments WHERE kind=? AND no=?", (form["kind"], s["no"])).fetchone()
            cols = ["plant", "process", "purpose", "capacity", "maker", "purchased_raw", "division"]
            vals = [s[c] for c in cols] + [_purchased_iso(s["purchased_raw"]), area, int(s["no"])]
            cols += ["purchased", "area", "sort_order"]
            if row:
                conn.execute(f"UPDATE instruments SET {', '.join(f'{c}=COALESCE({c}, ?)' for c in cols)} WHERE id=?", (*vals, row[0]))
            else:
                conn.execute(f"INSERT INTO instruments(kind, no, {', '.join(cols)}, status, source, updated_at) "
                             f"VALUES (?, ?, {', '.join('?' * len(cols))}, '使用中', ?, ?)",
                             (form["kind"], s["no"], *vals, form["magnet_seed"]["file"], now))
                added += 1
        result[name] = added
    conn.commit()
    return result


def render_print_magnet(form, cal, rows):
    """マグネットトラップ 磁力確認記録（A4 横、紙と同じ並び）。上の表 = 全か所（単は本数 1 のガウス数もここ）、
    下の表 = 複数本の場所の本ごとのガウス数 ＋ 予備マグネット。"""
    e = lambda v: html.escape("" if v is None else str(v))
    blank = not cal.get("id")
    d = cal.get("inspected_on")
    date = f"{int(d[:4])}年 {int(d[5:7])}月 {int(d[8:10])}日" if d else "　　　　年　　　月　　　日"
    stamps = "".join(f"<div><b>{e(label)}</b><span>{e(cal.get(key))}</span></div>"
                     for key, label in [*form["approvals"], ["inspector", "検査員"]])
    maxb = form["max_bars"]
    upper, multi = [], []
    for r in rows:
        x = r.get("data") or {}
        bars = bar_count(r.get("capacity"))
        g = x.get("g") or []
        single = gauss_text(g[0]) if bars == 1 and g else ""
        low = bars == 1 and g and g[0] is not None and g[0] < magnet_limit(form, r.get("purpose"))
        upper.append(f"""<tr><td>{e(r.get("no"))}</td><td class="l">{e(r.get("plant"))}</td><td class="l">{e(r.get("process"))}</td>
          <td>{e(r.get("purpose"))}</td><td>{"単" if bars == 1 else f"複（{bars}本）"}</td>
          <td class="n{' ng' if low else ''}">{e(single)}</td><td>{_choice(["合", "否"], r.get("result"))}</td><td class="l small">{e(x.get("action"))}</td>
          <td class="l small">{e(r.get("maker"))}</td><td class="small">{e(r.get("purchased_raw"))}</td><td class="n">{e(gauss_text(_float(r.get("division"))) or r.get("division"))}</td></tr>""")
        if bars > 1:
            lim = magnet_limit(form, r.get("purpose"))
            cells = "".join(
                "<td>-</td>" if k >= bars else
                f'<td class="n{" ng" if k < len(g) and g[k] is not None and g[k] < lim else ""}">{e(gauss_text(g[k]) if k < len(g) else "")}</td>'
                for k in range(maxb))
            name = r.get("process") or ""
            name += "" if re.search(r"\d+本", name) else f"（{bars}本）"  # 工程名に「(8本)」と書いてあればそのまま
            multi.append(f'<td>{e(r.get("no"))}</td><td class="l">{e(r.get("plant"))}</td><td class="l">{e(name)}</td>{cells}')
    spares = (cal.get("extra") or {}).get("spares") or [{"label": s, "g": []} for s in form["spares_default"]]
    nsp = form["spare_values"]
    spare_cells = [f'<td class="l">{e(s.get("label"))}</td>' + "".join(
        f'<td class="n">{e(gauss_text(s["g"][k]) if k < len(s.get("g") or []) else "")}</td>' for k in range(nsp)) for s in spares]
    n = max(len(multi), len(spare_cells))
    empty_multi = "<td></td>" * (3 + maxb)
    lower = "".join(f"<tr>{multi[i] if i < len(multi) else empty_multi}<td class='gap'></td>"
                    f"{spare_cells[i] if i < len(spare_cells) else '<td></td>' * (1 + nsp)}</tr>" for i in range(n))
    notes = "".join(f"<tr><td class='nl'>{e(a)}</td><td>{e(b)}</td></tr>" for a, b in form["notes"])
    printed = dt.datetime.now().strftime("%Y/%m/%d %H:%M")
    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(form["title"])}{" " + e(d) if d else ""}</title><style>{PRINT_CSS}
table.main tbody tr {{ height: 7mm; }}
table.main td.small {{ font-size: 7.5pt; }}
table.main td.ng {{ font-weight: bold; text-decoration: underline; }}
table.main td.gap {{ border-top: 0; border-bottom: 0; width: 6mm; }}
table.lower {{ margin-top: 3mm; }}
.crit {{ display: flex; gap: 4mm; margin: 2mm 0 2mm; font-size: 10pt; }}
.crit b {{ font-weight: normal; border: 1px solid #000; padding: 0 2mm; align-self: flex-start; }}
table.notes {{ font-size: 8.5pt; margin-top: 2mm; border-collapse: collapse; }}
table.notes td {{ padding: 0 1.5mm 0 0; vertical-align: top; }}
table.notes td.nl {{ white-space: nowrap; }}
</style></head><body>
<div class="bar"><button onclick="window.print()">印刷する</button><button onclick="window.close()">閉じる</button></div>
<div class="sheet">
  <div class="top"><div class="code">{e(form["code"])}</div><h1>{e(form["title"])}</h1><div class="stamps">{stamps}</div></div>
  <div class="head">
    <div>検査年月日：<span class="u">{date}</span></div>
    <div>{e(form["reference_label"])}：<span class="u">{e(cal.get("reference"))}</span></div>
  </div>
  <div class="crit"><b>基準値</b><div>{"<br>".join(e(c) for c in form["criteria"])}</div></div>
  <table class="main"><thead>
    <tr><th colspan="3">設置場所</th><th colspan="2">使用方法</th><th style="width:26mm">ガウス数<br>（実測/本毎）</th><th rowspan="2" style="width:20mm">判定</th>
      <th rowspan="2" style="width:36mm">改善処置</th><th rowspan="2" style="width:36mm">メーカー名</th><th rowspan="2" style="width:20mm">購入年月</th><th rowspan="2" style="width:20mm">購入時の<br>ガウス数</th></tr>
    <tr><th style="width:8mm">No</th><th style="width:32mm">プラント</th><th>工程名</th><th style="width:18mm">手持/取付</th><th style="width:18mm">単/複（本）</th><th>1</th></tr>
  </thead><tbody>{"".join(upper)}</tbody></table>
  <table class="main lower"><thead>
    <tr><th style="width:8mm"></th><th style="width:30mm">プラント</th><th>工程名</th>{"".join(f'<th style="width:13mm">{k}</th>' for k in range(1, maxb + 1))}
      <th class="gap"></th><th style="width:20mm">予備マグネット</th>{'<th style="width:13mm"></th>' * nsp}</tr>
  </thead><tbody>{lower}</tbody></table>
  <table class="notes">{notes}</table>
  <div class="foot"><span class="memo">{f"メモ：{e(cal.get('note'))}" if cal.get("note") else ""}</span><span>{"" if blank else "設備保全アプリで記録　"}印刷 {printed}</span></div>
</div></body></html>"""


def _float(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    from db import connect, init_db
    conn = connect()
    init_db(conn)
    for name, added in seed(conn).items():
        n = conn.execute("SELECT COUNT(*) FROM instruments WHERE kind=?", (FORMS[name]["kind"],)).fetchone()[0]
        print(f"{name}: 追加 {added} 台（登録済み {n} 台）")
    for name, added in seed_scale_presets(conn).items():
        n = conn.execute("SELECT COUNT(*) FROM calib_presets WHERE form=?", (name,)).fetchone()[0]
        print(f"{name}: 分銅の初期値 追加 {added} 台（登録済み {n} 台）")
    for name, added in seed_magnets(conn).items():
        n = conn.execute("SELECT COUNT(*) FROM instruments WHERE kind=?", (FORMS[name]["kind"],)).fetchone()[0]
        print(f"{name}: 追加 {added} か所（登録済み {n} か所）")


if __name__ == "__main__":
    main()
