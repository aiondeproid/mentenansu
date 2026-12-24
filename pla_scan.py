"""紙のプラ点検チェック表（PDF）を Gemini に読ませて、点検結果の下書きを作る。

読み取った結果はすぐには保存しない。画面で人が見て直してから /api/pla/scan/save で保存する。
API キーは環境変数 GEMINI_API_KEY、モデルは GEMINI_MODEL（初期値 gemini-3.8-flash）で変えられる。
"""
import base64
import datetime as dt
import json
import logging
import os
import re
import unicodedata
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

TIMINGS = ["始業時", "終業時"]
MARKS = ["ok", "ng", "na", "", "?"]  # ? = 書いてあるが読めない
# チャットの答えで記号のまま返ってきたとき
MARK_ALIASES = {"○": "ok", "〇": "ok", "o": "ok", "✓": "ok", "✔": "ok", "レ": "ok", "×": "ng", "x": "ng", "✕": "ng",
                "－": "na", "-": "na", "ー": "na", "—": "na", "/": "na", "／": "na", "？": "?", "空": ""}
MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.8-flash")
MAX_PAGES = 40
log = logging.getLogger(__name__)
PARALLEL = 4  # 同時に読ませるページ数
THINKING = os.environ.get("GEMINI_THINKING", "LOW")  # MINIMAL / LOW / MEDIUM / HIGH

SCHEMA = {
    "type": "object",
    "properties": {
        "pages": {"type": "array", "items": {
            "type": "object",
            "properties": {
                "page": {"type": "integer", "description": "PDF のページ番号（1 から）"},
                "sheet_id": {"anyOf": [{"type": "integer"}, {"type": "null"}],
                             "description": "どのチェック表か。一覧にないときは null"},
                "title_on_paper": {"type": "string", "description": "紙に書かれている設備名・題名"},
                "columns": {"type": "array", "description": "点検欄の列（左から順に）。何も書かれていない列も含める", "items": {
                    "type": "object",
                    "properties": {
                        "date": {"anyOf": [{"type": "string"}, {"type": "null"}], "description": "YYYY-MM-DD。読めなければ null"},
                        "date_text": {"type": "string", "description": "紙に書かれている日付をそのまま（例: 12/9）"},
                        "date_unsure": {"type": "boolean", "description": "日付の数字に自信がなければ true"},
                        "timing": {"type": "string", "enum": TIMINGS},
                        "checked_by": {"anyOf": [{"type": "string"}, {"type": "null"}],
                                       "description": "その列の「確認者」（または「点検者」）の行の名前。読めなければ null"},
                        "name_text": {"type": "string", "description": "名前の欄に書かれている字をそのまま"},
                        "name_unsure": {"type": "boolean", "description": "名前に自信がなければ true"},
                    },
                    "required": ["date", "date_text", "date_unsure", "timing", "checked_by", "name_text", "name_unsure"], "additionalProperties": False}},
                "rows": {"type": "array", "items": {
                    "type": "object",
                    "properties": {
                        "row": {"type": "integer", "description": "紙の表の上から何行目か（1 から）"},
                        "point_id": {"type": "integer", "description": "一覧の点検箇所。分からなければ 0"},
                        "marks": {"type": "array", "items": {"type": "string", "enum": MARKS},
                                  "description": "columns と同じ順・同じ数"},
                    },
                    "required": ["row", "point_id", "marks"], "additionalProperties": False}},
                "notes": {"type": "array", "description": "× の行に書かれた異常の内容", "items": {
                    "type": "object",
                    "properties": {"row": {"type": "integer"}, "point_id": {"type": "integer"}, "column": {"type": "integer", "description": "columns の番号（0 から）"},
                                   "note": {"type": "string"}},
                    "required": ["row", "point_id", "column", "note"], "additionalProperties": False}},
                "comment": {"type": "string", "description": "読み取りで気になったこと（なければ空）"},
            },
            "required": ["page", "sheet_id", "title_on_paper", "columns", "rows", "notes", "comment"],
            "additionalProperties": False}},
    },
    "required": ["pages"],
    "additionalProperties": False,
}

PAGE_SCHEMA = SCHEMA["properties"]["pages"]["items"]

SYSTEM = """あなたは食品工場の「プラスチック部品チェック表」（紙）を読み取る係です。
渡す画像はスキャンした紙のチェック表の 1 ページで、1 枚（1 設備）の表があります。
表は左に「点検箇所」「項目」の行があり、右に日付ごとの「始業時」「終業時（終了時と書かれていることもある）」の欄が並びます。
各マスには手書きで ○ や ✓（異常なし）、×（異常あり）、－ や斜線（稼働なし・使っていない）が書かれます。空欄は未点検です。
表の下の「確認者」の行（表によっては「点検者」の行）には、列ごとに点検した人の名前（姓だけのことが多い）や印が書かれます。
右上の「製造課長」「リーダー」の欄の印は読まなくてかまいません。

やること:
- 各ページがどのチェック表か、渡す一覧の sheet_id で答える。一覧にない表なら null。
- 列ごとに日付（YYYY-MM-DD）と始業時/終業時を読む。
  1 枚の表が月や年をまたぐことがある。日付は列ごとに決め、全部の列を同じ月だと決めつけない。
  年や月が省かれていたら、同じ紙のほかの場所（題名の近くの年月、ほかの列の日付）から補う。
  右へ進んで日が小さくなったら（30, 31, 1, 2 など）次の月、12 月の次の 1 月は次の年にする。
  月日だけで年がどこにもなければ、渡す「今日」を過ぎない一番近い年にする。
  月がどこにも書かれていなければ、推測せず date を null にする。
  日付は手書きで、似た数字を取り違えやすい。とくに 9 と 7（9 は上が丸く閉じる、7 は上が横棒で角ばる）、
  1 と 7、4 と 9、3 と 8、6 と 0。1 字ずつ形を見て読み、date_text に紙の書き方のまま入れる。
  少しでも迷った日付は date_unsure を true にする（人が画像で確かめます）。
  日付は左から右へ増えていく。始業時と終業時の 2 列で 1 つの日付を共有することが多い。
- 列ごとに「確認者」（または「点検者」）の行の名前を読み、checked_by に入れる。始業時と終業時で人が違うこともある。
  手書きの崩し字が多いので、渡す「名前の候補」と形を見比べる。候補の姓と同じに読めて、その姓の人が候補に 1 人だけならフルネームで入れる。
  候補にない名前は読めたとおりに入れる（無理に候補に合わせない）。name_text には紙の字をそのまま入れる。
  少しでも迷ったら name_unsure を true にする。名前がなければ checked_by は null。
- 紙の表のすべての行を上から順に rows に入れる。row は上から何行目か（1 から）。
  一覧の点検箇所に当たれば point_id に入れ、分からなければ 0 にする（行番号で照合します）。
  各列のマークを ok / ng / na / 空文字 / ? で返す。
  書いてあるが ○ か × か判断できないマークは ? にする。推測で ok にしない。
- × のマスの近くや備考に異常の内容が書かれていれば notes に入れる。
- どのチェック表か分からないときも、sheet_id を null にして、紙の題名と rows（行番号とマーク）は必ず返す。
読み取れたことだけを返し、書かれていないことを作らないでください。"""


def sheets_for_prompt(sheets):
    out = []
    for s in sheets:
        out.append({"sheet_id": s["id"], "process": s.get("process") or "", "title": s["title"], "excel_sheet": s.get("sheet_name") or "",
                    "points": [{"point_id": p["id"], "location": p.get("location") or "", "item": p["item_text"]} for p in s["points"]]})
    return out


def chat_prompt(sheets, names=()):
    """ブラウザの Gemini（チャット）に PDF と一緒に貼る文章。答えは SCHEMA の形の JSON で返してもらう。"""
    system = SYSTEM.replace("渡す画像はスキャンした紙のチェック表の 1 ページで、1 枚（1 設備）の表があります。",
                            "添付の PDF はスキャンした紙のチェック表で、1 ページに 1 枚（1 設備）の表があります。")
    return f"""{system}

添付の PDF を読み取って、下の「答えの形」の JSON だけを返してください。説明の文章は要りません。
- pages はページごとに 1 つ。page は PDF のページ番号（1 から）。
- columns は表の点検欄の列を左から順に（何も書かれていない列も含める）。timing は「始業時」か「終業時」。
- rows の marks は columns と同じ順・同じ数で、"ok"（○・✓）/ "ng"（×）/ "na"（－・斜線）/ ""（空欄）/ "?"（読めない）のどれか。
- notes の column は columns の番号（0 から）。

答えの形:
{{"pages": [{{"page": 1, "sheet_id": 12, "title_on_paper": "紙の題名", "columns": [{{"date": "2026-12-01", "date_text": "12/1", "date_unsure": false, "timing": "始業時", "checked_by": "山田 太郎", "name_text": "山田", "name_unsure": false}}], "rows": [{{"row": 1, "point_id": 34, "marks": ["ok"]}}], "notes": [{{"row": 1, "point_id": 34, "column": 0, "note": "異常の内容"}}], "comment": ""}}]}}

今日: {dt.date.today().isoformat()}
PDF には前工程・後工程・タレ工程のどの表が混ざっていてもかまいません。

名前の候補（点検する人）:
{json.dumps(list(names), ensure_ascii=False)}

全工程のチェック表と点検箇所の一覧:
{json.dumps(sheets_for_prompt(sheets), ensure_ascii=False)}
"""


def parse_pasted(text):
    """チャットの答えから JSON を取り出す（```json で囲まれていても、前後に文章があってもよい）。"""
    text = (text or "").strip()
    start, end = text.find("{"), text.rfind("}")
    if start < 0:
        raise ScanError("貼り付けた中に JSON が見つかりません。Gemini の答えをそのまま全部コピーしてください", 400)
    if end <= start:
        raise ScanError("貼り付けた JSON が途中で切れています。PDF を数ページずつに分けて読ませてください", 400)
    try:
        data = json.loads(text[start:end + 1])
    except ValueError as e:
        raise ScanError(f"貼り付けた JSON の形が正しくありません（{e.msg}、{e.pos}文字目あたり）。答えが途中で切れていないか確認してください", 400)
    if isinstance(data, dict) and "pages" not in data and "sheet_id" in data:  # 1 ページだけで返ってきたとき
        data = {"pages": [data | {"page": data.get("page") or 1}]}
    if not isinstance(data, dict) or not isinstance(data.get("pages"), list):
        raise ScanError("貼り付けた JSON に pages がありません。プロンプトをコピーし直してやり直してください", 400)
    for i, pg in enumerate(data["pages"]):
        if not isinstance(pg, dict):
            raise ScanError("貼り付けた JSON の形が正しくありません", 400)
        pg.setdefault("page", i + 1)
        for k in ("columns", "rows", "notes"):
            if not isinstance(pg.get(k), list):
                pg[k] = []
        pg["columns"] = [c for c in pg["columns"] if isinstance(c, dict)]
        pg["rows"] = [r for r in pg["rows"] if isinstance(r, dict) and isinstance(r.get("marks"), list)]
        pg["notes"] = [n for n in pg["notes"] if isinstance(n, dict)]
        pg["sheet_id"] = _int(pg.get("sheet_id"))
        for x in pg["rows"] + pg["notes"]:
            x["point_id"] = _int(x.get("point_id"))
            x["row"] = _int(x.get("row"))
        for n in pg["notes"]:
            n["column"] = _int(n.get("column"))
        for c in pg["columns"]:
            c["date"] = str(c["date"]).strip().replace("/", "-") if c.get("date") else None
            c["date_text"] = str(c.get("date_text") or "").strip()
            c["date_unsure"] = c.get("date_unsure") in (True, "true", "True", 1)
            c["name_text"] = str(c.get("name_text") or "").strip()
            c["name_unsure"] = c.get("name_unsure") in (True, "true", "True", 1)
            c["checked_by"] = str(c["checked_by"]).strip() if c.get("checked_by") else None
            c["timing"] = "終業時" if str(c.get("timing") or "") in ("終業時", "終了時", "終業", "終了") else "始業時"
        for r in pg["rows"]:
            r["marks"] = [MARK_ALIASES.get(m, m) if MARK_ALIASES.get(m, m) in MARKS else "?"
                          for m in (str(x or "").strip().lower() for x in r["marks"])]
    return data


def _int(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def api_available():
    return bool(os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY"))


class ScanError(Exception):
    """読み取りに失敗したとき。画面にそのまま出せるメッセージを持つ。status は HTTP のステータス。"""

    def __init__(self, message, status=502):
        super().__init__(message)
        self.status = status


def page_images(pdf_bytes):
    """確認画面で紙と見比べるためのページ画像（JPEG の data URL）。"""
    import pymupdf
    try:
        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    except Exception:
        raise ScanError("PDF を開けませんでした。壊れていないか確認してください", 400)
    if doc.page_count > MAX_PAGES:
        raise ScanError(f"ページが多すぎます（{doc.page_count}ページ）。{MAX_PAGES}ページずつに分けてください", 400)
    out = []
    for page in doc:
        zoom = min(3.0, 1600 / page.rect.width)  # 横 1600px（日付の数字が読める大きさ）
        jpg = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=pymupdf.csGRAY).tobytes("jpeg", jpg_quality=70)
        out.append("data:image/jpeg;base64," + base64.b64encode(jpg).decode())
    return out


def render_pages(pdf_bytes):
    """PDF をページごとの PNG にする。PDF のまま渡すと解像度が落ちて小さい ○ や － を見落とすため。"""
    import pymupdf
    try:
        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    except Exception:
        raise ScanError("PDF を開けませんでした。壊れていないか確認してください", 400)
    if doc.page_count > MAX_PAGES:
        raise ScanError(f"ページが多すぎます（{doc.page_count}ページ）。{MAX_PAGES}ページずつに分けてアップロードしてください", 400)
    out = []
    for page in doc:
        # 長い辺が 2000px くらいになるように（A4 で 170dpi 前後）
        zoom = min(4.0, 2000 / max(page.rect.width, page.rect.height))
        out.append(page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=pymupdf.csGRAY).tobytes("png"))
    return out


def _read_page(client, types, errors, png, page_no, total, prompt):
    try:
        resp = client.models.generate_content(
            model=MODEL,
            contents=[types.Part.from_bytes(data=png, mime_type="image/png",
                                            media_resolution=types.PartMediaResolutionLevel.MEDIA_RESOLUTION_HIGH),
                      f"これは PDF の {page_no} / {total} ページ目です。\n\n{prompt}"],
            config=types.GenerateContentConfig(
                system_instruction=SYSTEM,
                response_mime_type="application/json",
                response_json_schema=PAGE_SCHEMA,
                temperature=0,
                thinking_config=types.ThinkingConfig(thinking_level=THINKING),
            ),
        )
    except errors.ClientError as e:
        if e.code in (401, 403) or "API key" in str(e.message):
            raise ScanError("Gemini の API キーが正しくありません。サーバーの GEMINI_API_KEY を確認してください", 503)
        if e.code == 429:
            raise ScanError("読み取りの回数の上限に達しました。しばらくしてからやり直してください", 503)
        raise ScanError(f"{page_no}ページ目を読み取れませんでした（{e.code}）: {e.message}")
    except errors.APIError as e:
        raise ScanError(f"Gemini 側でエラーになりました（{e.code}）。しばらくしてからやり直してください")
    except Exception as e:  # 通信できない・途中で切れた（プロキシなど）
        raise ScanError(f"Gemini につながりませんでした。インターネット接続を確認してください（{type(e).__name__}: {e}）")
    u = resp.usage_metadata
    if u:
        log.info("プラ点検の読み取り %sページ目: 入力 %s / 出力 %s / 思考 %s トークン", page_no, u.prompt_token_count,
                 u.candidates_token_count, u.thoughts_token_count)
    cand = (resp.candidates or [None])[0]
    reason = str(getattr(cand, "finish_reason", "") or "")
    if not resp.text:
        raise ScanError(f"{page_no}ページ目の読み取り結果が返ってきませんでした（{reason or getattr(resp.prompt_feedback, 'block_reason', '') or '理由不明'}）")
    try:
        data = json.loads(resp.text)
    except ValueError:
        raise ScanError(f"{page_no}ページ目の読み取り結果の形が正しくありませんでした。もう一度やり直してください")
    return data | {"page": page_no}


def read_pdf(pdf_bytes, sheets, names=()):
    """PDF を 1 ページずつ画像にして Gemini に読ませ、ページごとの読み取り結果（SCHEMA の形）を返す。"""
    try:  # 使うときだけ読み込む（入っていなくてもアプリ本体は動くように）
        from google import genai
        from google.genai import errors, types
    except ImportError:
        raise ScanError("読み取りに使う google-genai パッケージが入っていません（pip install -r requirements.txt）", 503)
    if not (os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")):
        raise ScanError("サーバーに GEMINI_API_KEY が設定されていません", 503)
    pngs = render_pages(pdf_bytes)
    prompt = (f"今日: {dt.date.today().isoformat()}\n"
              "前工程・後工程・タレ工程のどの表のページでもかまいません。\n\n"
              f"名前の候補（点検する人）:\n{json.dumps(list(names), ensure_ascii=False)}\n\n"
              f"全工程のチェック表と点検箇所の一覧:\n{json.dumps(sheets_for_prompt(sheets), ensure_ascii=False)}")
    client = genai.Client()
    try:
        with ThreadPoolExecutor(max_workers=PARALLEL) as ex:
            futures = [ex.submit(_read_page, client, types, errors, png, i + 1, len(pngs), prompt) for i, png in enumerate(pngs)]
            return {"pages": [f.result() for f in futures]}
    finally:
        client.close()


def title_key(s):
    """題名の照合用。全角半角（Ｄ/D、７４５/745、①/1）、～/~、空白、記号の違いをそろえる。"""
    s = unicodedata.normalize("NFKC", str(s or "")).lower()
    s = re.sub(r"^(プラスチック部品)?チェック(表)?", "", s.strip())
    return re.sub(r"[\s~〜～\-ー・･()（）「」]", "", s)


def pick_sheet(pg, sheets):
    """ページがどのチェック表か決める。(sheet, 決め方) を返す。

    Gemini の sheet_id はよく間違えるので、1) 行の point_id が一番多く入っている表、2) sheet_id、3) 紙の題名 の順に使う。
    """
    owner = {p["id"]: s for s in sheets for p in s["points"]}
    votes = Counter(owner[r["point_id"]]["id"] for r in pg.get("rows", []) if r.get("point_id") in owner)
    by_id = {s["id"]: s for s in sheets}
    if votes:
        return by_id[votes.most_common(1)[0][0]], "points"
    if pg.get("sheet_id") in by_id:
        return by_id[pg["sheet_id"]], "sheet_id"
    k = title_key(pg.get("title_on_paper"))
    hits = [s for s in sheets if k and title_key(s["title"]) == k]
    if len(hits) == 1:
        return hits[0], "title"
    return None, "ambiguous" if hits else None


def to_draft(data, sheets, existing):
    """読み取り結果を画面で直せる形にする。一覧にない ID や不正な日付は落として warnings に入れる。

    existing: {(point_id, date, timing): 保存済みの結果} … 上書きになるマスを画面で示す。
    """
    pages, warnings = [], []
    for pg in data.get("pages", []):
        no = pg.get("page")
        sheet, how = pick_sheet(pg, sheets)
        if not sheet:
            warnings.append(f"{no}ページ目「{pg.get('title_on_paper') or '題名なし'}」はどのチェック表か分かりませんでした"
                            + ("（同じ題名の表が複数あります）" if how == "ambiguous" else ""))
            continue
        if how == "title" and not pg.get("rows"):
            warnings.append(f"{no}ページ目「{sheet['title']}」は題名から表を当てましたが、Gemini が点検箇所を読めていません。"
                            "このページだけもう一度読ませてください")
            continue
        point_ids = {p["id"] for p in sheet["points"]}
        cols = []
        for c in pg.get("columns", []):
            date = c.get("date")
            try:
                date = dt.date.fromisoformat(date).isoformat() if date else None
            except (TypeError, ValueError):
                date = None
            cols.append({"date": date, "timing": c.get("timing") if c.get("timing") in TIMINGS else TIMINGS[0],
                         "checked_by": (c.get("checked_by") or "").strip(),
                         "date_text": c.get("date_text") or "", "date_unsure": bool(c.get("date_unsure")),
                         "name_text": c.get("name_text") or "", "name_unsure": bool(c.get("name_unsure"))})
        # 日付は左から右へ増えるはず。前の列より前の日付なら、どちらかの読み違い
        dated = [c for c in cols if c["date"]]
        for a, b in zip(dated, dated[1:]):
            if b["date"] < a["date"]:
                a["date_unsure"] = b["date_unsure"] = True
        marks = {}
        def pid(x):  # point_id が違えば、紙の行番号で点検箇所を当てる
            if x.get("point_id") in point_ids:
                return x["point_id"]
            row = x.get("row")
            return sheet["points"][row - 1]["id"] if isinstance(row, int) and 1 <= row <= len(sheet["points"]) else None
        for r in pg.get("rows", []):
            if not pid(r):
                continue
            for i, m in enumerate((r.get("marks") or [])[:len(cols)]):
                if m:
                    marks[(pid(r), i)] = {"result": m}
        for n in pg.get("notes", []):
            cell = marks.get((pid(n), n.get("column")))
            if cell is not None and n.get("note"):
                cell["note"] = n["note"].strip()
        # 何も書かれていない列は出さない
        used = sorted({i for (_, i) in marks})
        out_cols = []
        for i in used:
            c = cols[i]
            cells = {}
            for p in sheet["points"]:
                cell = marks.get((p["id"], i))
                if not cell:
                    continue
                old = existing.get((p["id"], c["date"], c["timing"])) if c["date"] else None
                if old:
                    cell["existing"] = {"result": old["result"], "note": old.get("note"), "checked_by": old.get("checked_by")}
                cells[p["id"]] = cell
            out_cols.append(c | {"cells": cells})
        if not out_cols:
            warnings.append(f"{no}ページ目「{sheet['title']}」は記入がありませんでした")
            continue
        today = dt.date.today().isoformat()
        if any(c["date"] and c["date"] > today for c in out_cols):
            warnings.append(f"{no}ページ目「{sheet['title']}」に今日より先の日付があります。年月を確認してください")
        if any(c["date_unsure"] for c in out_cols):
            warnings.append(f"{no}ページ目「{sheet['title']}」に自信のない日付があります（黄色）。紙の画像と見比べてください")
        if any(c["name_unsure"] or not c["checked_by"] for c in out_cols):
            warnings.append(f"{no}ページ目「{sheet['title']}」に読めなかった・自信のない点検者があります（黄色）。紙と見比べてください")
        if any(not c["date"] for c in out_cols):
            warnings.append(f"{no}ページ目「{sheet['title']}」に日付の分からない列があります。日付を入れてください")
        pages.append({"page": no, "sheet_id": sheet["id"], "process": sheet.get("process") or "", "title": sheet["title"], "title_on_paper": pg.get("title_on_paper") or "",
                      "comment": pg.get("comment") or "", "columns": out_cols,
                      "points": [{"id": p["id"], "location": p.get("location"), "item_text": p["item_text"]} for p in sheet["points"]]})
    return {"pages": pages, "warnings": warnings}
