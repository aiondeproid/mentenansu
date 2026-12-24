"""秤量器の日常点検不合格時の処置記録書（06.秤量器Ｂの日常点検不合格時の処置記録書 2版.doc、様式№ NF-102-器-006-04）。

校正の「秤」（calibration.FORMS の type: scale）で否になった秤 1 台ごとに 1 枚。scale_actions（calibration_id + instrument_id）に残す。
  - 検査日・台帳番号・ランク・メーカー・型式・用途・最大秤量・目量 … 校正記録と測定機器の台帳から（ここでは入力しない）
  - 日常点検不具合結果（目視の外観・水平、分銅の重量・表示・器差・判定）… 校正記録の行から
  - 検査の評価（目視のみ / 器差のみ / 目視及び器差 が不合格）… 校正記録から自動。手で選び直せる
      目視のみ不合格 … 製品は影響なしと判断。1.機器の処置だけ
      器差が不合格   … 1.機器の処置 と 2.製品の処置（遡及・妥当性評価・出荷判断）
  - 遡及期間の「前回合格日」… 同じ秤がそれより前の校正で合だった日（自動。手で直せる）
校正記録の行は保存のたびに入れ直す（calibration_rows の id は変わる）ので、紐づけは calibration_id + instrument_id で持つ。
"""
import datetime as dt
import html

TITLE = "秤量器Ｂの日常点検不合格時の処置記録書"
CODE = "NF-102-器-006-04"
CREATED = "2007.6.20"
CATEGORIES = ["目視のみ", "器差のみ", "目視及び器差"]  # 検査の評価（不合格の中身）
CATEGORY_LABELS = {"目視のみ": "目視検査項目のみ不合格（製品は影響なしと判断）", "器差のみ": "器差のみ不合格", "目視及び器差": "目視及び器差が不合格"}
EQUIP_ACTIONS = ["修理", "廃棄", "その他"]
VALIDITY = ["基準逸脱なし", "不明", "逸脱あり"]
RECHECKS = ["在庫品の再測定", "在庫品の官能検査", "細菌検査成績書の確認"]
SHIP = ["出荷可能", "出荷不適"]
TEXT_FIELDS = ["checker", "checker_on", "leader", "leader_on", "manager", "equip_other", "equip_detail",
               "retro_from", "validity_note", "recheck_eval"]
DATE_FIELDS = {"checker_on": "担当者の日付", "leader_on": "品管Lの日付", "retro_from": "前回合格日"}
CHOICES = {"category": CATEGORIES, "equip_action": EQUIP_ACTIONS, "validity": VALIDITY, "ship": SHIP}


def auto_category(row):
    """校正記録の行（data）から 検査の評価 を決める。どちらでもない否（判定を手で否にした）は None。"""
    d = row.get("data") or {}
    visual = d.get("appearance") == "否" or d.get("level") == "否"
    weight = any(d.get(f"ok{i}") is False for i in (1, 2, 3))
    return "目視及び器差" if visual and weight else "目視のみ" if visual else "器差のみ" if weight else None


def needs_product(category):
    """製品の処置（2.）が要るか。目視のみ不合格は製品に影響なし。"""
    return category in ("器差のみ", "目視及び器差")


def clean(d):
    """画面の値 → 保存する data。読めない値は ValueError。"""
    from db import norm
    out = {}
    for k in TEXT_FIELDS:
        v = norm(str(d.get(k) or "")).strip() or None
        if v and k in DATE_FIELDS:
            try:
                dt.date.fromisoformat(v)
            except ValueError:
                raise ValueError(f"{DATE_FIELDS[k]}が日付ではありません") from None
        out[k] = v
    for k, opts in CHOICES.items():
        v = d.get(k) or None
        if v is not None and v not in opts:
            raise ValueError(f"「{v}」は選べません")
        out[k] = v
    out["rechecks"] = [x for x in RECHECKS if x in (d.get("rechecks") or [])]
    if out["equip_action"] != "その他":
        out["equip_other"] = None
    return out


def is_done(data, category):
    """処置が済んだか（機器の処置を選んだ。製品の処置が要るなら出荷判断もした）。"""
    return bool(data.get("equip_action")) and (not needs_product(category) or bool(data.get("ship")))


def event_note(data, category):
    """測定機器の履歴に残す 1 行。"""
    eq = data.get("equip_action")
    parts = [f"日常点検不合格（{category}）" if category else "日常点検不合格"]
    if eq:
        parts.append(f"機器：{data.get('equip_other') or eq}" if eq == "その他" else f"機器：{eq}")
    if data.get("equip_detail"):
        parts.append(data["equip_detail"])
    if needs_product(category):
        if data.get("validity"):
            parts.append(f"妥当性：{data['validity']}")
        if data.get("ship"):
            parts.append(f"製品：{data['ship']}")
    return " ".join(parts)


# ---------------------------------------------------------------- 印刷（A4 縦。紙の記録書と同じ並び）
CSS = """
@page { size: A4 portrait; margin: 12mm 14mm; }
* { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #000; font: 10pt/1.35 "Yu Gothic", "Meiryo", sans-serif; }
.sheet { width: 182mm; margin: 0 auto; padding: 4mm 0; }
.bar { display: flex; gap: 8px; justify-content: center; padding: 10px; background: #eef1f4; border-bottom: 1px solid #ccd; }
.bar button { font: inherit; font-size: 15px; padding: 6px 18px; cursor: pointer; }
@media print { .bar { display: none; } .sheet { padding: 0; } }
.code { font-size: 9pt; }
h1 { text-align: center; font-size: 15pt; font-weight: normal; letter-spacing: .05em; margin: 3mm 0 4mm; }
h2 { font-size: 10.5pt; font-weight: bold; margin: 4mm 0 1.5mm; }
.hd { display: flex; justify-content: space-between; font-size: 10.5pt; margin-bottom: 2mm; }
.hd .u { border-bottom: 1px solid #000; display: inline-block; min-width: 40mm; padding: 0 2mm; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid #000; padding: 1mm 1.5mm; vertical-align: middle; }
th { font-weight: normal; background: #f2f2f2; font-size: 9pt; }
td.c, th.c { text-align: center; }
td.c { white-space: nowrap; }
td.n { text-align: right; white-space: nowrap; }
.opt { display: inline-block; min-width: 5.5mm; padding: 0 .8mm; text-align: center; }
.opt.on { border: 1.4px solid #000; border-radius: 50%; font-weight: bold; }
.box::before { content: "□"; margin-right: .5mm; }
.box.on::before { content: "■"; }
.box { margin-right: 4mm; white-space: nowrap; }
.ng { font-weight: bold; text-decoration: underline; }
.eval tr { height: 10mm; }
.eval td.sel { width: 9mm; text-align: center; font-size: 13pt; }
.act td { height: 12mm; }
.act td.k { width: 26mm; text-align: center; }
.small { font-size: 8.5pt; }
.pre { white-space: pre-wrap; }
.foot { display: flex; justify-content: space-between; font-size: 8.5pt; margin-top: 2mm; }
"""


def _md(iso):
    """YYYY-MM-DD → '2026/12/23'（空なら '　 /　 /'）。"""
    return iso.replace("-", "/") if iso else "　　 /　 /"


def _ymd(iso):
    if not iso:
        return "　　　　年　　月　　日"
    return f"{int(iso[:4])}年 {int(iso[5:7])}月 {int(iso[8:10])}日"


def _choice(options, cur):
    return "　".join(f'<span class="opt{" on" if o == cur else ""}">{o}</span>' for o in options)


def _box(label, on):
    return f'<span class="box{" on" if on else ""}">{html.escape(label)}</span>'


def render_print(src, action):
    """src = {cal, inst, row, prev_pass}、action = {data, category}（未作成なら data は空）。"""
    from calibration import _num_text
    e = lambda v: html.escape("" if v is None else str(v))
    cal, inst, row = src["cal"], src["inst"], src["row"] or {}
    d, x = row.get("data") or {}, action.get("data") or {}
    category = action.get("category")
    product = needs_product(category)
    w_rows = []
    for i in (1, 2, 3):
        if not d.get(f"w{i}") and d.get(f"r{i}") is None:
            continue
        ok, diff = d.get(f"ok{i}"), d.get(f"diff{i}")
        w_rows.append(f"""<tr><td class="c">{e(d.get(f"w{i}"))}</td><td class="n">{e(_num_text(d.get(f"r{i}")))}</td>
          <td class="n{' ng' if ok is False else ''}">{"" if diff is None else f"{diff:+g}g"}{f'<span class="small">（許容 ±{d[f"tol{i}"]:g}g）</span>' if d.get(f"tol{i}") is not None else ""}</td>
          <td class="c">{_choice(["合", "否"], "合" if ok else "否" if ok is False else None)}</td></tr>""")
    if not w_rows:
        w_rows = ['<tr><td>&nbsp;</td><td></td><td></td><td></td></tr>']
    visual = [("①外観の損傷（秤の欠落や異物混入になる破損など）や不具合がないこと。", d.get("appearance")),
              ("②秤の水平（付属の水平器がなければ水準器を用いて）がとれること。", d.get("level"))]
    sign = lambda name, on: f'{e(name) or "&nbsp;"}<div class="small">{_md(on)}</div>'
    ev_rows = []
    for cat, todo in (("目視のみ", "1.機器の処置"), ("器差のみ", "1.機器の処置<br>2.製品の処置"), ("目視及び器差", "1.機器の処置<br>2.製品の処置")):
        on = cat == category
        ev_rows.append(f"""<tr><td class="sel">{"○" if on else ""}</td><td>{e(CATEGORY_LABELS[cat])}</td><td class="small">{todo}</td>
          <td class="c">{sign(x.get("checker"), x.get("checker_on")) if on else ""}</td><td class="c">{sign(x.get("leader"), x.get("leader_on")) if on else ""}</td></tr>""")
    eq = x.get("equip_action")
    retro_to = cal.get("inspected_on")
    printed = dt.datetime.now().strftime("%Y/%m/%d %H:%M")
    na = '<span class="small">（目視のみ不合格のため不要）</span>' if category == "目視のみ" else ""
    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{TITLE} {e(inst.get("kind"))}{e(inst.get("no"))} {e(retro_to)}</title><style>{CSS}</style></head><body>
<div class="bar"><button onclick="window.print()">印刷する</button><button onclick="window.close()">閉じる</button></div>
<div class="sheet">
  <div class="code">様式№：{CODE}</div>
  <h1>{TITLE}</h1>
  <div class="hd"><div>検査日：<span class="u">{_ymd(cal.get("inspected_on"))}</span></div>
    <div>台帳番号：<span class="u">{e(inst.get("ledger_no") or inst.get("no"))}</span>　ランク：<span class="u" style="min-width:12mm">{e(inst.get("rank"))}</span></div></div>
  <table><tr><th>メーカー</th><th>型式</th><th>用途</th><th>最大秤量</th><th>目量</th></tr>
    <tr><td class="c">{e(inst.get("maker"))}</td><td class="c">{e(inst.get("model"))}</td><td class="c">{e(" ".join(filter(None, [inst.get("plant"), inst.get("purpose")])))}</td>
      <td class="c">{e(inst.get("capacity"))}</td><td class="c">{e(inst.get("division"))}</td></tr></table>

  <h2>◆日常点検不具合結果</h2>
  <div style="display:grid;grid-template-columns:1.25fr 1fr;gap:3mm">
    <table><tr><th colspan="2">(1) 目視点検</th></tr><tr><th>項目</th><th class="c" style="width:22mm">判定</th></tr>
      {"".join(f'<tr><td class="small">{t}</td><td class="c">{_choice(["合", "否"], v)}</td></tr>' for t, v in visual)}</table>
    <table><tr><th colspan="4">(2) 分銅点検</th></tr><tr><th class="c">分銅重量</th><th class="c">表示重量</th><th class="c">器差</th><th class="c">判定</th></tr>
      {"".join(w_rows)}</table>
  </div>

  <h2>検査の評価（○を付ける）</h2>
  <table class="eval"><tr><th colspan="2">不合格の内容</th><th>不適合時の処置</th><th class="c" style="width:28mm">担当者（品管）</th><th class="c" style="width:28mm">確認 品管L</th></tr>
    {"".join(ev_rows)}</table>
  <div class="small" style="margin-top:1mm">＊不適合時の処置は下記に記載すること。</div>

  <h2>★不適合時の処置記録</h2>
  <div style="text-align:right;margin-bottom:1mm">担当：品質管理責任者　氏名：<span style="border-bottom:1px solid #000;display:inline-block;min-width:40mm;padding:0 2mm">{e(x.get("manager"))}</span></div>
  <table class="act">
    <tr><th>処置項目</th><th>処　置　の　内　容</th></tr>
    <tr><td class="k">１．機器の処置</td><td>{_box("修理", eq == "修理")}{_box("廃棄", eq == "廃棄")}{_box("その他", eq == "その他")}（{e(x.get("equip_other")) or "　　　　　　　　　　"}）
      {f'<div class="pre small" style="margin-top:1mm">{e(x.get("equip_detail"))}</div>' if x.get("equip_detail") else ""}</td></tr>
    <tr><td class="k" rowspan="3">２．製品の処置</td><td>遡及期間　前回合格日：{_ymd(x.get("retro_from")) if product or x.get("retro_from") else _ymd(None)}　～　{_ymd(retro_to) if product else _ymd(None)}{na}</td></tr>
    <tr><td><b style="font-weight:normal">検査記録の妥当性評価</b>　器差を補正し、検査結果を再評価した結果、<br>
      {"".join(_box(v, x.get("validity") == v) for v in VALIDITY)}
      <div class="pre" style="margin-top:1mm">問題補足説明：{e(x.get("validity_note"))}</div></td></tr>
    <tr><td>妥当性不明時の再確認　{"".join(_box(v, v in (x.get("rechecks") or [])) for v in RECHECKS)}
      <div class="pre" style="margin-top:1mm">評価：{e(x.get("recheck_eval"))}</div></td></tr>
    <tr><td class="k">３．製品出荷<br>の判断</td><td>{"".join(_box(v, x.get("ship") == v) for v in SHIP)}</td></tr>
  </table>
  <div class="foot"><span>{"設備保全アプリで記録（" + e(cal.get("form")) + " " + _md(cal.get("inspected_on")) + " の検査記録とリンク）" if action.get("id") else "校正記録の内容を転記"}</span>
    <span>様式作成日：{CREATED}　印刷 {printed}</span></div>
</div></body></html>"""
