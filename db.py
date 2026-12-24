"""SQLite スキーマと接続ヘルパー。"""
import datetime as dt
import os
import re
import sqlite3
import unicodedata

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("MAINT_DB", os.path.join(BASE_DIR, "data", "maintenance.db"))

# 記入者の名簿の初期値（staff テーブルを作ったときに 1 回だけ入れる。以降は画面の「記入者名簿」で編集）
DEFAULT_STAFF = [
    "矢代 顕久", "矢野 新悟", "塚本 雅行", "小森 吉貞", "髙橋 和也", "川東 忠司", "山本 浩善", "西村 憲弘",
    "筒井 祐司", "米林 威作人", "中村 徳秀", "大家 輝彦", "中野 翔吾", "浅野 冬弥", "杉本 陸", "冨永 悠士",
    "辻 隼正", "原田 翔太", "碇 大稀", "山嵜 悠", "北林 陸", "林 佑耶", "中野 倖多", "清原 憲",
    "藤本 昌樹", "大南 正人", "山本 剛",
    "秋葉 裕樹", "梶田 博幸", "山下 隆雄", "鈴川 剛史", "松本 憲二", "若井 春孝", "橋本 政幸", "中野 健志",
    "今宿 伸吾", "橋本 慎吾", "木村 真人", "木場田 智武", "西中 寿", "脇坂 翼", "大籠 恭二", "宮川 明",
    "長田 豊貴",
]

# 作業履歴（Excel の 1 行 = 1 レコード）。工事は設備なしで場所だけのこともある
RECORDS_COLUMNS = """(
    id INTEGER PRIMARY KEY,
    equipment_id INTEGER REFERENCES equipment(id),
    kind TEXT,                 -- 定期 / 不定期 / 臨時 / 工事
    status TEXT DEFAULT '完了',
    done_date TEXT,            -- YYYY-MM-DD（不明なら NULL）
    date_raw TEXT,             -- 取り込み元の表記
    date_uncertain INTEGER DEFAULT 0,
    downtime_min INTEGER,      -- ライン停止時間（分）
    downtime_raw TEXT,
    hour_meter REAL,           -- 部品・設備の稼働時間（h）
    content TEXT, reason TEXT, result TEXT, countermeasure TEXT,
    author TEXT,
    cost INTEGER,              -- 費用（円）
    part_serial TEXT,
    rule_id INTEGER REFERENCES rules(id),
    source TEXT,               -- 'xls' / 'app'
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT,
    location TEXT,             -- 工事の場所
    start_time TEXT,           -- 工事の開始時刻（HH:MM）
    end_time TEXT              -- 工事の終了時刻（HH:MM）
)"""

SCHEMA = """
CREATE TABLE IF NOT EXISTS vendors (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    tel TEXT, fax TEXT, address TEXT, contact TEXT, mobile TEXT
);

CREATE TABLE IF NOT EXISTS equipment (
    id INTEGER PRIMARY KEY,
    code TEXT,                 -- 設備No (K001 など)
    name TEXT NOT NULL,
    model TEXT,
    maker TEXT,
    vendor_id INTEGER REFERENCES vendors(id),
    supplier TEXT,             -- 納入業者名
    asset_no TEXT,
    serial_no TEXT,
    manufactured TEXT,
    delivered TEXT,
    renewed TEXT,              -- 更新年月日（設備を入れ替えた・オーバーホールした日。YYYY-MM-DD）
    area TEXT DEFAULT '前処理',
    status TEXT DEFAULT '稼働', -- 稼働 / 廃止
    note TEXT,
    current_hours REAL,        -- 最新アワーメーター値
    hours_updated TEXT,
    sheet_name TEXT,
    source_file TEXT,
    nickname TEXT,             -- 通称（Excel のシート名。現場での呼び名）
    category TEXT              -- 種類（成型・包装など。台帳のグループ分けに使う）
);

CREATE TABLE IF NOT EXISTS records """ + RECORDS_COLUMNS + """;

-- 定期交換・点検ルール（作業計画）
CREATE TABLE IF NOT EXISTS rules (
    id INTEGER PRIMARY KEY,
    equipment_id INTEGER NOT NULL REFERENCES equipment(id),
    title TEXT NOT NULL,
    interval_days INTEGER,
    interval_hours REAL,
    last_done_date TEXT,
    last_hours REAL,
    keyword TEXT,              -- 履歴から前回実施日を拾うキーワード
    note TEXT,
    active INTEGER DEFAULT 1,
    target_date TEXT           -- 臨時（1回だけ）の項目の期限日。入っていれば間隔は使わず、完了したら停止にする
);

-- シリアル管理部品（フィルタースクリュー等）
CREATE TABLE IF NOT EXISTS parts (
    id INTEGER PRIMARY KEY,
    part_type TEXT NOT NULL,
    serial TEXT NOT NULL UNIQUE,
    equipment_id INTEGER REFERENCES equipment(id),
    grind_count INTEGER DEFAULT 0,
    grind_limit INTEGER DEFAULT 10,
    status TEXT DEFAULT '予備', -- 使用中 / 予備 / 研磨中 / 使用禁止 / 廃棄
    location TEXT,             -- 保管場所
    note TEXT
);

CREATE TABLE IF NOT EXISTS part_events (
    id INTEGER PRIMARY KEY,
    part_id INTEGER NOT NULL REFERENCES parts(id),
    event_date TEXT,
    event TEXT,                -- 装着 / 取外し / 研磨 / 返品 / 廃棄 / 交換記録 / メモ
    hour_meter REAL,
    record_id INTEGER REFERENCES records(id),
    note TEXT
);

-- 交換アラートの通知先（area='*' は全エリア共通）
CREATE TABLE IF NOT EXISTS notify_recipients (
    id INTEGER PRIMARY KEY,
    area TEXT NOT NULL,
    email TEXT NOT NULL,
    UNIQUE(area, email)
);

-- 記入者の名簿（右上の記入者・作業記録の記入者などの選択肢。sort_order の順で上に出す）
CREATE TABLE IF NOT EXISTS staff (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    sort_order INTEGER NOT NULL DEFAULT 0
);

-- 通知済みの記録（同じ内容を毎朝送らないため）
CREATE TABLE IF NOT EXISTS notify_log (
    key TEXT PRIMARY KEY,      -- rule:<id>:<前回実施日>:<状態> / part:<id>:<研磨回数>:<状態>
    area TEXT,
    sent_at TEXT DEFAULT (datetime('now','localtime'))
);

-- 部品一覧（価格表）。シリアルを持たない交換部品・消耗品
CREATE TABLE IF NOT EXISTS part_catalog (
    id INTEGER PRIMARY KEY,
    group_name TEXT,           -- 区分（Aライン・コンベアネット など。価格表のシート名）
    machine TEXT,              -- 機械・場所（DeJong成型機 など。価格表の見出し）
    name TEXT NOT NULL,
    unit_price INTEGER,        -- 単価（円）
    qty REAL,                  -- 数量（一度に使う数）
    note TEXT,                 -- 備考
    memo TEXT,                 -- 補足（価格表の E 列）
    location TEXT,             -- 保管場所
    equipment_id INTEGER REFERENCES equipment(id),
    area TEXT,
    sort_order INTEGER,
    source TEXT,               -- 取り込み元ファイル名 / 'app' / 'excel'
    updated_at TEXT
);

-- プラ・樹脂箇所の点検（プラ点検）
CREATE TABLE IF NOT EXISTS pla_items (        -- 点検箇所（プラ樹脂点検リストの 1 行）
    id INTEGER PRIMARY KEY,
    process TEXT NOT NULL,     -- 前工程 / 後工程 / タレ工程
    equipment TEXT NOT NULL,   -- 設備名（点検表の表記のまま）
    item TEXT NOT NULL,        -- 機械・器具
    color TEXT,
    material TEXT,             -- 材質大括り（ぷらしる）
    material_pct TEXT,         -- ％（ぷらしる）
    material_maker TEXT,       -- 材質（メーカー提示）
    hazard TEXT,               -- 危害度 A〜D
    methods TEXT,              -- 点検方法（始業前点検表,プラリスク点検表 などをカンマ区切り）
    is_new INTEGER DEFAULT 0,
    frequency TEXT,            -- ２回／日 など
    severity TEXT, possibility TEXT, evaluation TEXT,
    note TEXT,
    active INTEGER DEFAULT 1,  -- 0 = 撤去・項目から外した（記録のため残す）
    sort_order INTEGER,
    source TEXT,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS pla_sheets (       -- チェック表（紙の「プラスチック部品チェック表」1 枚）
    id INTEGER PRIMARY KEY,
    process TEXT NOT NULL,
    file TEXT, sheet_name TEXT,
    title TEXT NOT NULL,
    active INTEGER DEFAULT 1,  -- 0 = 古い版・撤去済み（記録のため残す）
    sort_order INTEGER,
    note TEXT,                 -- 改定履歴など
    source TEXT,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS pla_points (       -- チェック表の 1 行（点検する箇所）
    id INTEGER PRIMARY KEY,
    sheet_id INTEGER NOT NULL REFERENCES pla_sheets(id),
    location TEXT,             -- 点検箇所（場所）
    item_text TEXT NOT NULL,   -- 項目
    sort_order INTEGER,
    active INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS pla_point_items (  -- チェック表の行 ⇔ プラリストの行
    point_id INTEGER NOT NULL REFERENCES pla_points(id),
    item_id INTEGER NOT NULL REFERENCES pla_items(id),
    PRIMARY KEY (point_id, item_id)
);
CREATE TABLE IF NOT EXISTS pla_photos (       -- 写真（point_id が空ならチェック表全体の「場所の写真」）
    id INTEGER PRIMARY KEY,
    sheet_id INTEGER NOT NULL REFERENCES pla_sheets(id),
    point_id INTEGER REFERENCES pla_points(id),
    file TEXT NOT NULL,        -- data/pla_photos/ の中のファイル名
    sort_order INTEGER,
    caption TEXT,
    source TEXT,               -- xls / app
    created_at TEXT
);
CREATE TABLE IF NOT EXISTS pla_checks (       -- 点検結果（箇所 × 日 × 始業時/終業時）
    id INTEGER PRIMARY KEY,
    point_id INTEGER NOT NULL REFERENCES pla_points(id),
    check_date TEXT NOT NULL,
    timing TEXT NOT NULL,      -- 始業時 / 終業時
    result TEXT NOT NULL,      -- ok / ng / na（稼働なし）
    note TEXT,                 -- 異常の内容
    checked_by TEXT,
    checked_at TEXT,
    UNIQUE(point_id, check_date, timing)
);
CREATE TABLE IF NOT EXISTS pla_reviews (      -- 確認（工程 × 日 × 始業時/終業時 ごとに確認者が見た記録）
    id INTEGER PRIMARY KEY,
    process TEXT NOT NULL,
    check_date TEXT NOT NULL,
    timing TEXT NOT NULL,
    reviewer TEXT,
    reviewed_at TEXT,
    comment TEXT,
    UNIQUE(process, check_date, timing)
);
CREATE INDEX IF NOT EXISTS idx_pla_checks_date ON pla_checks(check_date);
CREATE INDEX IF NOT EXISTS idx_pla_points_sheet ON pla_points(sheet_id);

-- 作業記録の添付ファイル（PDF・写真）
CREATE TABLE IF NOT EXISTS record_files (
    id INTEGER PRIMARY KEY,
    record_id INTEGER NOT NULL REFERENCES records(id),
    file TEXT NOT NULL,        -- data/record_files/ の中のファイル名
    name TEXT,                 -- 元のファイル名（表示・ダウンロード用）
    size INTEGER,
    created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_record_files_rec ON record_files(record_id);

-- 設備台帳の添付ファイル（取扱説明書・図面・銘板の写真など。本体は record_files と同じ data/record_files/）
CREATE TABLE IF NOT EXISTS equipment_files (
    id INTEGER PRIMARY KEY,
    equipment_id INTEGER NOT NULL REFERENCES equipment(id),
    file TEXT NOT NULL,
    name TEXT,
    size INTEGER,
    created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_equipment_files_eq ON equipment_files(equipment_id);

-- 設備台帳の変更履歴（1 項目の変更 = 1 行。追加のときは field が空）
CREATE TABLE IF NOT EXISTS equipment_history (
    id INTEGER PRIMARY KEY,
    equipment_id INTEGER NOT NULL REFERENCES equipment(id),
    changed_at TEXT NOT NULL,
    changed_by TEXT,           -- 記入者（右上の欄。空なら不明）
    action TEXT NOT NULL,      -- 追加 / 変更 / Excel取込
    field TEXT,                -- equipment の列名
    old_value TEXT,
    new_value TEXT
);
CREATE INDEX IF NOT EXISTS idx_equipment_history_eq ON equipment_history(equipment_id);

-- 新着（アプリでの登録・変更・削除を 1 操作 1 行で残す。ダッシュボードの「新着」に出す）
CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,          -- YYYY-MM-DDTHH:MM:SS
    by TEXT,                   -- 記入者
    area TEXT,                 -- エリアで絞り込むため（設備・工程から決まらなければ空）
    kind TEXT NOT NULL,        -- 作業記録 / 設備台帳 / 交換アラート / 部品 / プラ点検 / 取引業者 / 通知
    action TEXT NOT NULL,      -- 登録 / 変更 / 削除 など
    target TEXT,               -- 何に対して（「K001 玉葱ダイサー」など）
    detail TEXT,
    ref_type TEXT,             -- 画面で開く先（record / equipment / rule / part / catalog / pla / vendor / notify）
    ref_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_activity_at ON activity(at);

-- 測定機器（「測定機器毎の管理台帳.xls」の 1 行 = 1 台。kind で秤量器・温度計などを分ける）
CREATE TABLE IF NOT EXISTS instruments (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,        -- 秤量器 など（管理台帳のシート名）
    no TEXT NOT NULL,          -- № （前1・後12・予備3 など）
    rank TEXT,                 -- ランク（AA / A / B / C / D）
    ledger_no TEXT,            -- 台帳№
    plant TEXT,                -- プラント（置き場所）
    process TEXT,              -- 工程
    purpose TEXT,              -- 用途
    maker TEXT,
    type TEXT,                 -- 秤の種類（電気抵抗式など）
    model TEXT,                -- 型式番号
    serial_no TEXT,            -- 秤量器番号
    capacity TEXT,             -- 最大秤量
    division TEXT,             -- 表示目量
    accuracy_class TEXT,       -- 精度等級
    trade_cert TEXT,           -- 取引証明
    purchased TEXT,            -- 購入日（YYYY-MM-DD。読めなければ NULL）
    purchased_raw TEXT,        -- 購入日の元の表記
    asset_no TEXT,
    area TEXT,                 -- 前処理 / 後処理（予備機は NULL = どのエリアでも出す）
    status TEXT DEFAULT '使用中', -- 使用中 / 故障中 / 運休 / 予備 / 廃棄 / 欠番
    note TEXT,
    xls_memo TEXT,             -- 取り込み元の右側の欄（経緯メモ）の原文
    sort_order INTEGER,
    source TEXT,               -- 取り込み元ファイル名 / 'app'
    updated_at TEXT,
    UNIQUE(kind, no)
);
CREATE TABLE IF NOT EXISTS instrument_events (   -- 測定機器の履歴（故障・新規購入・修理など）
    id INTEGER PRIMARY KEY,
    instrument_id INTEGER NOT NULL REFERENCES instruments(id),
    event_date TEXT,           -- YYYY-MM-DD
    date_raw TEXT,
    date_uncertain INTEGER DEFAULT 0,
    event TEXT,                -- 故障 / 新規・購入 / 修理 / 変更・交換 / 運休 / 廃棄 / 校正 / メモ
    note TEXT,
    author TEXT,
    source TEXT,               -- 'xls' / 'app' / 'calib'（校正記録から自動で作ったもの）
    created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_instrument_events_inst ON instrument_events(instrument_id);
CREATE TABLE IF NOT EXISTS calibrations (   -- 校正（検査記録書）1 回分。様式は calibration.FORMS
    id INTEGER PRIMARY KEY,
    form TEXT NOT NULL,        -- 様式（'庫内温度計' など）
    inspected_on TEXT,         -- 検査年月日 YYYY-MM-DD
    inspector TEXT,            -- 検査者
    reference TEXT,            -- 使用基準器（検査済みデジタル温度計の台帳№）
    approved_qc TEXT,          -- 確認（品管）
    approved_manager TEXT,     -- 確認（工場長）
    note TEXT,
    created_by TEXT,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS calibration_rows (   -- 検査記録書の 1 行（1 台）
    id INTEGER PRIMARY KEY,
    calibration_id INTEGER NOT NULL REFERENCES calibrations(id),
    instrument_id INTEGER REFERENCES instruments(id),
    sort_order INTEGER,
    daily_ok INTEGER,          -- 日常点検 1=合 0=否
    zone TEXT,                 -- 検査温度（冷蔵区 / 冷凍区）
    min_display REAL,          -- 庫内温度計の最小表示（0.1 / 0.5 / 1.0）
    ref_display REAL,          -- 基準温度計 表示
    ref_corrected REAL,        -- 基準温度計 補正温度（Ａ）
    rounded REAL,              -- 四捨五入等の処理後の温度
    inst_display REAL,         -- 庫内温度計 表示温度（Ｂ）
    error REAL,                -- 器差 = Ｂ − 処理後
    result TEXT,               -- 合 / 否
    correction REAL,           -- 補正温度 = −器差
    action_no TEXT             -- 不合格時の処置記録の№
);
CREATE INDEX IF NOT EXISTS idx_calibration_rows_cal ON calibration_rows(calibration_id);
CREATE TABLE IF NOT EXISTS scale_actions (   -- 秤量器の日常点検不合格時の処置記録書（scale_action.py）。校正記録の否の行 1 台に 1 枚
    id INTEGER PRIMARY KEY,
    calibration_id INTEGER NOT NULL REFERENCES calibrations(id),
    instrument_id INTEGER NOT NULL REFERENCES instruments(id),
    category TEXT,             -- 検査の評価（目視のみ / 器差のみ / 目視及び器差）
    done INTEGER DEFAULT 0,    -- 処置済み（機器の処置 ＋ 要るなら出荷判断）
    data TEXT,                 -- JSON（処置の中身。項目は scale_action.TEXT_FIELDS / CHOICES）
    created_by TEXT,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT,
    UNIQUE (calibration_id, instrument_id)
);
CREATE TABLE IF NOT EXISTS calib_presets (   -- 校正の初期値（秤ごとの分銅など）。原紙から取り込み、検査で使った値で上書き
    form TEXT NOT NULL,
    instrument_id INTEGER NOT NULL REFERENCES instruments(id),
    data TEXT,                 -- JSON（秤: {"w1": "10kg", "w2": "5kg", "w3": "2kg"}）
    PRIMARY KEY (form, instrument_id)
);

-- ロス調査（ロス調査シートの 1 行）。列の意味・Excel の並びは losses.XLS_COLS
CREATE TABLE IF NOT EXISTS losses (
    id INTEGER PRIMARY KEY,
    plant TEXT,                -- 工場
    occurred_date TEXT,        -- 製造日（YYYY-MM-DD）
    occurred_time TEXT,        -- 発生時刻（HH:MM）
    end_time TEXT,             -- 終了時刻（HH:MM。シートにはない列。停止時間の計算用）
    loss_type TEXT,            -- ロス分類（ライン停止 / 検品・手直し / 配合ミス / 廃棄ロス）
    cause_type TEXT,           -- ロス原因（設備由来 / 原材料由来 / 作業者由来 / 方法・手順由来 / その他）
    recurrence TEXT,           -- 初発 / 再発
    product_class TEXT, line TEXT, process TEXT,
    equipment_text TEXT,       -- 対象設備名（シートに書かれたまま）
    equipment_id INTEGER REFERENCES equipment(id),
    equipment_confirmed INTEGER DEFAULT 1,  -- 0 = 取り込んだときの候補のまま（画面で確定する）
    record_id INTEGER REFERENCES records(id),  -- 一緒に作った・つないだ作業記録
    product_code TEXT, product_name TEXT,
    situation TEXT, direct_cause TEXT, temp_action TEXT, perm_action TEXT,
    responsible TEXT, confirmer TEXT,
    stop_min REAL, stop_people REAL, stop_hours REAL,
    inspect_min REAL, inspect_people REAL, inspect_hours REAL,
    loss_amount INTEGER,       -- ロス金額（円）=（停止ロス時間 + 検品ロス時間）× hourly_rate
    hourly_rate INTEGER,       -- 計算に使った時間単価（取り込み分は空）
    waste_code TEXT, waste_name TEXT, waste_qty REAL, waste_unit_cost REAL, waste_amount INTEGER,
    note TEXT,
    gd_sheet TEXT, gd_issued TEXT, gd_valid TEXT, gd_effective TEXT,  -- GDシート
    ct_sheet TEXT, ct_issued TEXT, ct_valid TEXT, ct_effective TEXT,  -- 出荷停止・トラブル是正処置
    author TEXT,
    source TEXT,               -- 'xls' / 'app'
    source_file TEXT, source_sheet TEXT, source_no INTEGER, source_row INTEGER,
    created_at TEXT, updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_losses_date ON losses(occurred_date);
CREATE INDEX IF NOT EXISTS idx_losses_eq ON losses(equipment_id);

-- 稟議（稟議書関連書類 1 件分）。選択肢・ルールは ringi.py。書類ごとの追加項目は docs（JSON）
CREATE TABLE IF NOT EXISTS ringi (
    id INTEGER PRIMARY KEY,
    dept_code TEXT,            -- （起案部署番号）
    ringi_no TEXT,             -- 稟第 ○－○ 号 の ○－○
    title TEXT,                -- 件名
    plant TEXT, dept TEXT,     -- 工場・起案部署名
    status TEXT DEFAULT '起案中',  -- ringi.STATUSES
    drafted_on TEXT, decided_on TEXT, decision_no TEXT, decision_result TEXT,  -- 起案日・決裁日・決裁番号・決裁内容
    registration_no TEXT, registered_on TEXT,   -- 総務部記入欄（管理台帳の登録№）
    report_required TEXT,      -- 実施後の報告 要 / 不要
    budget_type TEXT, budget_month TEXT, budget_amount INTEGER,  -- 予算内 / 予算外、予算月（YYYY-MM）、予算金額（千円）
    contract_required TEXT,    -- 契約書 要 / 不要
    custom_spec INTEGER DEFAULT 0,      -- 特注仕様・開発機（機械製造契約書の条件）
    machine_contract INTEGER DEFAULT 1, -- 機械製造契約書を作る（契約書「要」のとき）
    nda_required INTEGER DEFAULT 0,     -- 秘密保持契約書を作る
    disposal INTEGER DEFAULT 0,         -- 除却稟議（一般稟議書【除却】）
    purpose TEXT, summary TEXT, vendor TEXT, invest_class TEXT,
    delivery_date TEXT, acceptance_month TEXT,  -- 納入日（YYYY-MM-DD）・検収予定月（YYYY-MM）
    items TEXT,                -- 明細 JSON [{desc, qty, unit, unit_price, amount}]
    discount INTEGER,          -- 値引き（円）
    amount INTEGER,            -- 投資金額（税抜・円）= 明細の合計 − 値引き
    payment TEXT, payment_note TEXT,
    attachments TEXT, attach_pages INTEGER,      -- 添付書類 有 / 無、枚数
    circulation TEXT,          -- 回議部署 JSON [{dept, date}]
    opinion TEXT,
    skip_stamps TEXT,          -- 決裁上申の不要（／）欄 JSON。空なら決裁区分の初期値
    approval_level TEXT,       -- 決裁区分（保存時に計算）
    capex TEXT,                -- 資本的支出か修繕費かの判定 JSON {answers, result}
    docs TEXT,                 -- 書類ごとの項目 JSON {mokuromi: {...}, env: {...}, ...}
    note TEXT,
    author TEXT, created_at TEXT, updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ringi_drafted ON ringi(drafted_on);

CREATE TABLE IF NOT EXISTS ringi_equipment (    -- 稟議 ⇔ 設備（検収完了で設備ごとに作業記録を作る）
    ringi_id INTEGER NOT NULL REFERENCES ringi(id),
    equipment_id INTEGER NOT NULL REFERENCES equipment(id),
    record_id INTEGER REFERENCES records(id),
    PRIMARY KEY (ringi_id, equipment_id)
);
CREATE INDEX IF NOT EXISTS idx_ringi_eq ON ringi_equipment(equipment_id);

CREATE TABLE IF NOT EXISTS ringi_files (        -- 添付（見積書・図面など）。本体は data/record_files/
    id INTEGER PRIMARY KEY,
    ringi_id INTEGER NOT NULL REFERENCES ringi(id),
    kind TEXT,                 -- ringi.FILE_KINDS
    file TEXT NOT NULL, name TEXT, size INTEGER, created_at TEXT
);

-- 画面で変えられる設定（ロスの時間単価など）
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT
);

CREATE INDEX IF NOT EXISTS idx_records_eq ON records(equipment_id);
CREATE INDEX IF NOT EXISTS idx_records_date ON records(done_date);
CREATE INDEX IF NOT EXISTS idx_part_events_part ON part_events(part_id);
"""


def connect(path=None):
    path = path or DB_PATH
    os.makedirs(os.path.dirname(path), exist_ok=True)
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


# 設備の種類（上から順に判定。台帳でもこの順に並べる）
CATEGORY_RULES = [
    # 検査室の機器は「冷蔵庫」「殺菌」などほかの種類の言葉も含むので先に判定する
    ("細菌検査", r"細菌|微生物|培養|培地|インキュベーター|孵卵器|ふ卵器|クリーンベンチ|オートクレーブ|ATP"),
    ("検査機（X線・金検）", r"X線|金検|ウェイト"),  # 「品管金検」は検査機
    ("品質管理", r"品質|品管|糖度計|塩分計|水分計|色差計|粘度計|pH計"),
    ("冷凍・冷蔵・解凍", r"フリーザー|予冷|冷蔵|冷凍|解凍|製氷"),
    ("成型", r"成型|包餡|包あん|丸目|ハントマン|メガフォーマ|ロトフォーム"),
    ("包装・充填・計数", r"包装|ムルチ|ポリスター|封函|カートン|計数|インクジェット|印字|充填"),
    ("搬送", r"コンベア|バーチカル|シャトル"),  # 「玉ねぎコンベアー」は搬送のまま
    ("玉葱", r"玉葱|玉ねぎ|玉ネギ|たまねぎ|タマネギ|オニオン"),  # 「玉ネギダイサー」は肉処理より先に判定する
    ("肉処理", r"カッター|ダイサー|チョッパー|グラインダー|セパレーター|フレーカー"),
    ("配合・混合", r"配合|ミキサー|ニーダー"),
    ("洗浄", r"発泡|洗浄|ジェッター"),
    ("空調・換気", r"GHP|ガスヒート|換気|ファン|排気"),
    ("加熱・殺菌", r"焼き|蒸煮|フライヤー|炒め|殺菌"),
    ("排水処理", r"排水|汚泥|原水|調整槽|加圧浮上|脱水"),
    ("ボイラー・蒸気", r"ボイラ|蒸気"),
    ("給水・圧縮空気", r"コンプレッサー|受水|貯水|井水"),
]
# 台帳での表示順（工程の流れ → 検査・搬送 → 付帯設備）
CATEGORIES = [
    "肉処理", "玉葱", "配合・混合", "成型", "加熱・殺菌", "冷凍・冷蔵・解凍", "包装・充填・計数",
    "検査機（X線・金検）", "細菌検査", "品質管理", "搬送", "洗浄", "ボイラー・蒸気", "給水・圧縮空気", "空調・換気", "排水処理", "その他",
]
assert set(CATEGORIES) == {c for c, _ in CATEGORY_RULES} | {"その他"}
# 台帳での小分類の並び順（ここにない小分類は設備Noの順で後ろに。英数字で始まる小分類＝Aライン などは名前順）
SUBGROUP_ORDER = {
    "肉処理": ["フローズンカッター", "サイレントカッター", "チョッパー", "ミートセパレーター", "キャリア"],
    "加熱・殺菌": ["焼き", "蒸煮"],
    "包装・充填・計数": ["包装", "充填", "計数", "印字"],
    "検査機（X線・金検）": ["X線", "金検"],
    "搬送": ["バケットコンベア", "検品コンベア", "バーコンベア"],
}


def norm(s):
    """半角カナと全角英数だけを正規化する（①や㈱はそのまま残す）。"""
    if s is None:
        return ""
    s = str(s)
    s = re.sub(r"[｡-ﾟ]+", lambda m: unicodedata.normalize("NFKC", m.group()), s)
    s = re.sub(r"[！-～]+", lambda m: unicodedata.normalize("NFKC", m.group()), s)
    return s.replace("　", " ").strip()


def guess_category(*texts):
    joined = " ".join(norm(t) for t in texts if t)
    for category, pattern in CATEGORY_RULES:
        if re.search(pattern, joined):
            return category
    return "その他"


def make_nickname(sheet_name, name):
    """シート名を通称にする（「Sheet1」や複製の「 (2)」は除く。正式名と同じなら不要）。"""
    nick = re.sub(r"\s*\(\d+\)$", "", norm(sheet_name or ""))
    if not nick or re.fullmatch(r"Sheet\d+", nick) or nick == norm(name):
        return None
    return nick


def log_equipment(conn, eq_id, action, changes=None, by=None, note=None):
    """設備台帳の変更履歴を残す。changes は {列名: (前の値, 新しい値)}。取引業者は ID でなく会社名で残す。"""
    at = dt.datetime.now().isoformat(timespec="seconds")
    if not changes:
        conn.execute("INSERT INTO equipment_history(equipment_id, changed_at, changed_by, action, new_value) VALUES (?,?,?,?,?)",
                     (eq_id, at, by, action, note))
        return

    def text(field, v):
        if v in (None, ""):
            return None
        if field == "vendor_id":
            row = conn.execute("SELECT name FROM vendors WHERE id = ?", (v,)).fetchone()
            return row["name"] if row else str(v)
        if isinstance(v, float) and v.is_integer():
            v = int(v)  # アワーメーターの 120.0 は 120 と出す
        return str(v)

    conn.executemany(
        "INSERT INTO equipment_history(equipment_id, changed_at, changed_by, action, field, old_value, new_value) VALUES (?,?,?,?,?,?,?)",
        [(eq_id, at, by, action, f, text(f, old), text(f, new)) for f, (old, new) in changes.items()])


def migrate_records(conn):
    """records を設備なし（工事）でも入る形に作り直す。SQLite は NOT NULL を外せないのでコピーして入れ替える。"""
    cols = {r["name"]: r for r in conn.execute("PRAGMA table_info(records)")}
    if not cols["equipment_id"]["notnull"] and "location" in cols:
        return
    names = ", ".join(cols)
    conn.commit()
    conn.execute("PRAGMA foreign_keys = OFF")  # 添付・部品履歴が records を参照しているため
    try:
        conn.execute("BEGIN")
        conn.execute("CREATE TABLE records_new " + RECORDS_COLUMNS)
        conn.execute(f"INSERT INTO records_new ({names}) SELECT {names} FROM records")
        conn.execute("DROP TABLE records")
        conn.execute("ALTER TABLE records_new RENAME TO records")
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(SCHEMA)  # 消えた索引を作り直す


EQ_FIELD_LABELS = {
    "code": "設備No", "name": "正式名", "nickname": "通称", "category": "種類", "subgroup": "小分類", "model": "型式", "maker": "メーカー",
    "vendor_id": "取引業者", "supplier": "納入業者", "asset_no": "資産No", "serial_no": "製造番号", "manufactured": "製造年",
    "delivered": "納入年月日", "renewed": "更新年月日", "area": "エリア", "status": "状態", "note": "メモ", "current_hours": "アワーメーター",
    "files": "添付ファイル",
}


def seed_activity(conn):
    """新着を始めたときに、それまでの作業記録（アプリで入れた・直したもの）と設備台帳の変更履歴を入れておく。"""
    conn.execute(
        """INSERT INTO activity(at, by, area, kind, action, target, detail, ref_type, ref_id)
           SELECT REPLACE(MAX(COALESCE(r.created_at, ''), COALESCE(REPLACE(r.updated_at, 'T', ' '), '')), ' ', 'T'), r.author, e.area,
                  '作業記録', CASE WHEN r.updated_at IS NULL THEN '登録' ELSE '変更' END,
                  TRIM(COALESCE(e.code || ' ', '') || COALESCE(e.nickname, e.name, '場所 ' || r.location, '')), r.content, 'record', r.id
           FROM records r LEFT JOIN equipment e ON e.id = r.equipment_id
           WHERE (r.source = 'app' OR r.updated_at IS NOT NULL) AND COALESCE(r.created_at, r.updated_at) IS NOT NULL""")
    for x in conn.execute(
            """SELECT h.equipment_id, h.changed_at, h.changed_by, h.action, e.area, e.code, e.name, e.nickname,
                      GROUP_CONCAT(h.field) AS fields, MAX(h.new_value) AS note
               FROM equipment_history h JOIN equipment e ON e.id = h.equipment_id
               GROUP BY h.equipment_id, h.changed_at, h.changed_by, h.action""").fetchall():
        detail = "・".join(EQ_FIELD_LABELS.get(f, f) for f in x["fields"].split(",")) if x["fields"] else x["note"]
        conn.execute(
            "INSERT INTO activity(at, by, area, kind, action, target, detail, ref_type, ref_id) VALUES (?,?,?,?,?,?,?,?,?)",
            (x["changed_at"], x["changed_by"], x["area"], "設備台帳", "登録" if x["action"] == "追加" else x["action"],
             " ".join(filter(None, [x["code"], x["nickname"] or x["name"]])), detail, "equipment", x["equipment_id"]))


def init_db(conn):
    new_activity = not conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'activity'").fetchone()
    new_staff = not conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'staff'").fetchone()
    conn.executescript(SCHEMA)
    if new_staff:  # 名簿を作ったときだけ初期の名簿を入れる（あとで全員消しても戻さない）
        conn.executemany("INSERT OR IGNORE INTO staff(name, sort_order) VALUES (?, ?)",
                         [(n, i) for i, n in enumerate(DEFAULT_STAFF)])
    migrate_records(conn)
    # 既存 DB への列追加（取り込み済みデータは残したまま）
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(records)")}
    for col in ("start_time", "end_time"):
        if col not in cols:
            conn.execute(f"ALTER TABLE records ADD COLUMN {col} TEXT")
    if "end_time" not in {r["name"] for r in conn.execute("PRAGMA table_info(losses)")}:
        conn.execute("ALTER TABLE losses ADD COLUMN end_time TEXT")  # ロスの終了時刻（停止時間の自動計算用）
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(equipment)")}
    for col in ("source_file", "nickname", "category", "subgroup", "renewed"):  # subgroup = 小分類（種類の中の枠）、renewed = 更新年月日
        if col not in cols:
            conn.execute(f"ALTER TABLE equipment ADD COLUMN {col} TEXT")
    # 箇所ごとの点検結果（pla_results）はチェック表ごと（pla_checks）に置き換えた。記録がなければ消す
    if conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'pla_results'").fetchone():
        if not conn.execute("SELECT 1 FROM pla_results LIMIT 1").fetchone():
            conn.execute("DROP TABLE pla_results")
    if "calibration_id" not in {r["name"] for r in conn.execute("PRAGMA table_info(instrument_events)")}:
        conn.execute("ALTER TABLE instrument_events ADD COLUMN calibration_id INTEGER")  # 校正記録から作った履歴
    if "scale_action_id" not in {r["name"] for r in conn.execute("PRAGMA table_info(instrument_events)")}:
        conn.execute("ALTER TABLE instrument_events ADD COLUMN scale_action_id INTEGER")  # 処置記録書から作った履歴
    # 校正の様式を増やした（タイマー・蒸煮コンベア）: 見出しの項目は extra（JSON）、行の中身は data（JSON）
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(calibrations)")}
    for col in ("extra", "approved_staff", "result"):  # result = 記録全体の判定（合 / 否）
        if col not in cols:
            conn.execute(f"ALTER TABLE calibrations ADD COLUMN {col} TEXT")
    if "data" not in {r["name"] for r in conn.execute("PRAGMA table_info(calibration_rows)")}:
        conn.execute("ALTER TABLE calibration_rows ADD COLUMN data TEXT")
    if "target_date" not in {r["name"] for r in conn.execute("PRAGMA table_info(rules)")}:
        conn.execute("ALTER TABLE rules ADD COLUMN target_date TEXT")  # 臨時の項目（期限日だけ・1回だけ）
    for table in ("parts", "part_catalog"):
        if "location" not in {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN location TEXT")  # 保管場所
    conn.execute("UPDATE equipment SET category = '肉処理' WHERE category = '切断・粉砕'")  # 種類の名前を変えた（バックアップから戻した DB 用）
    for e in conn.execute("SELECT id, name, sheet_name FROM equipment WHERE category IS NULL").fetchall():
        conn.execute("UPDATE equipment SET category=?, nickname=COALESCE(nickname, ?) WHERE id=?",
                     (guess_category(e["sheet_name"], e["name"]), make_nickname(e["sheet_name"], e["name"]), e["id"]))
    if new_activity:
        seed_activity(conn)
    conn.commit()
