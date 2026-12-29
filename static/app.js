"use strict";

/* ================================================================ 共通 */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const view = $("#view");
const state = { meta: null, equipment: [], recordQuery: { q: "", sort: "done_date", dir: "desc" }, wrap: false, area: "" };
/* 画面右上で選んだエリア（前処理・後処理など）を API に渡す */
const areaQS = (sep = "?") => (state.area ? `${sep}area=${encodeURIComponent(state.area)}` : "");
const inArea = e => !state.area || e.area === state.area;

function h(v) {
  return String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const fmtDate = d => (d ? d.replaceAll("-", "/") : "");
const fmtNum = n => (n == null ? "" : Number(n).toLocaleString("ja-JP"));
const yen = n => (n ? "¥" + fmtNum(n) : "");

async function api(path, opts = {}) {
  const init = { headers: {}, ...opts };
  if (opts.body && typeof opts.body !== "string" && !(opts.body instanceof FormData)) {
    init.body = JSON.stringify(opts.body);
    init.headers["Content-Type"] = "application/json";
  }
  // 記入者は変更履歴に残す（日本語はヘッダーに入らないので URL エンコード）
  if (currentUser()) init.headers["X-Maint-User"] = encodeURIComponent(currentUser());
  const res = await fetch("/api" + path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `エラー (${res.status})`);
  return data;
}

function toast(msg, ms = 2600) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}

/* 共有リンク: この PC で localhost として開いていても、ほかの端末から開ける LAN の URL にする */
function shareUrl(hash = location.hash) {
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const base = local && state.meta?.share_base ? state.meta.share_base : location.origin;
  return base + "/" + (hash || "");
}
async function copyLink(hash, label = "リンク") {
  const url = shareUrl(hash);
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; } catch { /* http（LAN）では使えないので下で代わりにコピー */ }
  if (!ok) {
    const ta = Object.assign(document.createElement("textarea"), { value: url });
    ta.style.cssText = "position:fixed;opacity:0";
    (modal.open ? modal : document.body).appendChild(ta);
    ta.select();
    try { ok = document.execCommand("copy"); } catch { /* noop */ }
    ta.remove();
  }
  if (ok) toast(`${label}をコピーしました: ${url}`, 4000);
  else window.prompt("このリンクをコピーしてください", url);
}

function statusBadge(s) {
  return `<span class="status" style="background:var(--st-${h(s || "完了")})">${h(s || "完了")}</span>`;
}
function kindBadge(k) {
  if (k === "定期") return `<span class="kind teiki">定期</span>`;
  if (k === "不定期") return `<span class="kind futeiki">不定期</span>`;
  if (k === "工事") return `<span class="kind koji">工事</span>`;
  if (k === "臨時") return `<span class="kind rinji">臨時</span>`;
  return `<span class="muted">—</span>`;
}
const LV_LABEL = { over: "⚠ 期限超過", soon: "● まもなく", ok: "✓ 余裕あり", unknown: "？ 基準なし", none: "—" };
function lvBadge(lv, text) {
  return `<span class="lv ${lv}">${h(text || LV_LABEL[lv])}</span>`;
}
function eqLabel(r) {
  const loc = r.location ? `<span class="loc">場所 ${h(r.location)}</span>` : "";
  return `${r.equipment_code ? `<span class="code">${h(r.equipment_code)}</span> ` : ""}${h(r.equipment_name)}${r.equipment_name && loc ? " " : ""}${loc}`;
}
function dateCell(r) {
  const shown = r.done_date ? fmtDate(r.done_date) : r.date_raw || "日付なし";
  const chip = r.date_uncertain ? `<span class="chip-uncertain" title="元の表記: ${h(r.date_raw)}">要確認</span>` : "";
  const time = timeRange(r);
  return `${h(shown)}${time ? ` <span class="time">${h(time)}</span>` : ""}${chip}`;
}
/* 工事の時間（9:00〜12:00 / 9:00〜 / 〜12:00） */
function timeRange(r) {
  if (!r.start_time && !r.end_time) return "";
  const t = s => (s ? s.replace(/^0(\d)/, "$1") : "");
  return `${t(r.start_time)}〜${t(r.end_time)}`;
}
function currentUser() {
  return $("#current-user").value.trim();
}
/* モーダル下部（キャンセルの横）に置く記入者の欄。右上の記入者と同じ値で、保存時に右上へ書き戻す */
function footAuthorField() {
  return `<label class="left foot-author"><span>記入者 *</span><input id="foot-author" list="author-list" value="${h(currentUser())}" placeholder="名前を入力" autocomplete="off"></label>`;
}
/* 記入者の欄を確かめて右上に反映する。空なら false（エラーを出して欄にフォーカス） */
function takeFootAuthor(errEl) {
  const inp = $("#foot-author");
  const name = inp.value.replace(/\s+/g, " ").trim();
  if (!name) {
    inp.classList.add("invalid");
    inp.focus();
    if (errEl) { errEl.textContent = "記入者を入力してください（変更履歴に残ります）"; errEl.hidden = false; }
    return false;
  }
  inp.classList.remove("invalid");
  $("#current-user").value = name;
  rememberUser(name);
  return true;
}

/* ツールチップ */
const tip = $("#tip");
document.addEventListener("mousemove", e => {
  const el = e.target.closest("[data-tip]");
  if (!el) { tip.hidden = true; return; }
  tip.innerHTML = el.dataset.tip;
  tip.hidden = false;
  const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
  const y = Math.min(e.clientY + 14, window.innerHeight - tip.offsetHeight - 8);
  tip.style.left = x + "px";
  tip.style.top = y + "px";
});

/* ================================================================ ルーティング */
const routes = {
  dashboard: ["ダッシュボード", renderDashboard],
  records: ["作業計画/履歴", renderRecords],
  losses: ["ロス調査", renderLosses],
  ringi: ["稟議書", renderRingi],
  calendar: ["工事点検計画", renderCalendar],
  plans: ["交換アラート", renderPlans],
  equipment: ["設備台帳", renderEquipment],
  instruments: ["測定機器", renderInstruments],
  parts: ["部品・研磨管理", renderParts],
  analytics: ["分析", renderAnalytics],
  vendors: ["取引業者", renderVendors],
  notify: ["通知設定", renderNotify],
  staff: ["記入者名簿", renderStaff],
  pla: ["プラ点検", renderPla],
};

async function router() {
  const [name, arg] = (location.hash.replace(/^#\//, "") || "dashboard").split("/");
  const route = routes[name] || routes.dashboard;
  $$("#sidebar nav a").forEach(a => a.classList.toggle("active", a.dataset.nav === name));
  $("#page-title").textContent = route[0];
  document.title = `${route[0]} | 設備保全`;
  document.body.classList.remove("nav-open");
  $("#scrim").hidden = true;
  view.innerHTML = `<p class="muted">読み込み中…</p>`;
  try {
    await route[1](arg);
  } catch (e) {
    view.innerHTML = `<div class="card"><p class="err">${h(e.message)}</p></div>`;
  }
  refreshBadges();
}

async function refreshBadges() {
  try {
    const d = await api("/dashboard" + areaQS());
    setBadge("#badge-plans", d.rules_over.length + d.rules_soon.length);
    setBadge("#badge-parts", d.parts_alert.length);
    setBadge("#badge-losses", d.losses_pending);
    setBadge("#badge-ringi", d.ringi_open);
    setBadge("#badge-news", unreadNews(d.news).length);
  } catch { /* バッジは補助表示なので無視 */ }
}
function setBadge(sel, n) {
  const b = $(sel);
  b.hidden = !n;
  b.textContent = n > 99 ? "99+" : n;
}

/* ================================================================ ダッシュボード */
/* 新着: どこまで見たかはブラウザごとに覚える（初めて開いたときは今までの分を見たことにする） */
function newsSeen(news) {
  let seen = null;
  try { seen = localStorage.getItem("maint-news-seen"); } catch { /* noop */ }
  if (seen == null && news?.length) { seen = news[0].at; markNewsSeen(seen); }
  return seen || "";
}
function markNewsSeen(at) {
  try { localStorage.setItem("maint-news-seen", at); } catch { /* 保存できなくても動作には影響しない */ }
}
/* 自分（右上の記入者）の書き込みは未読にしない */
const isUnread = (n, seen) => n.at > seen && !(n.by && n.by === currentUser());
const unreadNews = news => { const seen = newsSeen(news); return (news || []).filter(n => isUnread(n, seen)); };

const NEWS_KIND_CLASS = { 作業記録: "record", 設備台帳: "equipment", 交換アラート: "rule", 部品: "part", プラ点検: "pla", 取引業者: "vendor", 通知: "notify", 測定機器: "instrument", ロス調査: "loss", 稟議: "ringi" };
const NEWS_PAGE = { catalog: "#/parts/catalog", pla: "#/pla", vendor: "#/vendors", notify: "#/notify" };

function newsWhen(at) {
  const day = at.slice(0, 10), time = at.slice(11, 16);
  const y = new Date(Date.parse(state.meta.today) - 86400000).toISOString().slice(0, 10);
  return day === state.meta.today ? `今日 ${time}` : day === y ? `昨日 ${time}` : `${fmtDate(day)} ${time}`;
}

/* 開く先（消したものは開けないのでリンクにしない） */
function newsLink(n) {
  if (/削除/.test(n.action)) return "";
  if (NEWS_PAGE[n.ref_type]) return `data-href="${NEWS_PAGE[n.ref_type]}"`;
  if (!n.ref_id) return "";
  if (n.ref_type === "instrument") return `data-href="#/instruments${n.ref_id ? `/${n.ref_id}` : ""}"`;
  if (n.ref_type === "calibration") return `data-href="#/instruments/c${n.ref_id}"`;
  if (n.ref_type === "loss") return `data-href="#/losses/${n.ref_id}"`;
  if (n.ref_type === "ringi") return `data-href="#/ringi/${n.ref_id}"`;
  return { record: `data-record="${n.ref_id}"`, equipment: `data-eq="${n.ref_id}"`, rule: `data-rule="${n.ref_id}"`, part: `data-part="${n.ref_id}"` }[n.ref_type] || "";
}

function newsItem(n, seen) {
  const link = newsLink(n);
  return `<li class="news-item ${isUnread(n, seen) ? "unread" : ""} ${link ? "link" : ""}" ${link}>
    <span class="news-when">${h(newsWhen(n.at))}</span>
    <span class="news-kind k-${NEWS_KIND_CLASS[n.kind] || "other"}">${h(n.kind)}</span>
    <span class="news-text"><strong>${h(n.action)}</strong>${n.target ? ` ${h(n.target)}` : ""}${n.detail ? ` <span class="news-detail">${h(n.detail)}</span>` : ""}</span>
    <span class="news-by">${h(n.by || "記入者なし")}</span>
  </li>`;
}

function newsCorner(news) {
  const seen = newsSeen(news);
  const unread = news.filter(n => isUnread(n, seen)).length;
  return `<div class="card news" id="news">
    <div class="news-head">
      <h3>新着 ${unread ? `<span class="news-count">${unread}件</span>` : '<span class="sub">新しい書き込みはありません</span>'}</h3>
      ${unread ? '<button class="btn small" id="news-read">既読にする</button>' : ""}
    </div>
    ${news.length ? `<ul class="news-list">${news.map(n => newsItem(n, seen)).join("")}</ul>
      ${news.length > 8 ? `<button class="btn small" id="news-more">もっと見る（${news.length}件まで）</button>` : ""}` : `<p class="empty">まだ書き込みはありません</p>`}
  </div>`;
}

function bindNews(news) {
  const box = $("#news");
  const items = $$(".news-item", box);
  items.forEach((li, i) => (li.hidden = i >= 8));
  $("#news-more")?.addEventListener("click", e => { items.forEach(li => (li.hidden = false)); e.target.remove(); });
  $("#news-read")?.addEventListener("click", () => {
    markNewsSeen(news[0].at);
    items.forEach(li => li.classList.remove("unread"));
    $(".news-head h3", box).innerHTML = '新着 <span class="sub">新しい書き込みはありません</span>';
    $("#news-read").remove();
    setBadge("#badge-news", 0);
  });
  $$("[data-href]", box).forEach(el => el.addEventListener("click", () => (location.hash = el.dataset.href)));
}

async function renderDashboard() {
  const d = await api("/dashboard" + areaQS());
  const ruleRow = r => `
    <tr data-rule="${r.id}">
      <td>${lvBadge(r.level)}</td>
      <td class="eqcol">${eqLabel(r)}</td>
      <td>${h(r.title)}</td>
      <td class="nowrap">${r.due_date ? fmtDate(r.due_date) : "—"}</td>
      <td class="nowrap num">${r.days_left != null ? (r.days_left < 0 ? `<span class="warn-date">${-r.days_left}日超過</span>` : `あと${r.days_left}日`) : "—"}</td>
    </tr>`;
  const alertRules = [...d.rules_over, ...d.rules_soon];
  view.innerHTML = `
    ${newsCorner(d.news)}
    <div class="grid kpi">
      <a class="kpi-tile" href="#/plans"><div class="kpi-label">${lvBadge("over", "⚠ 期限超過")}</div><div class="kpi-value">${d.rules_over.length}<small>項目</small></div></a>
      <a class="kpi-tile" href="#/plans"><div class="kpi-label">${lvBadge("soon", "● 14日以内")}</div><div class="kpi-value">${d.rules_soon.length}<small>項目</small></div></a>
      <a class="kpi-tile" href="#/records" id="kpi-open"><div class="kpi-label">未完了の作業</div><div class="kpi-value">${d.open_records.length}<small>件</small></div></a>
      <a class="kpi-tile" href="#/parts"><div class="kpi-label">研磨上限が近い部品</div><div class="kpi-value">${d.parts_alert.length}<small>個</small></div></a>
      <a class="kpi-tile" href="#/records" id="kpi-uncertain"><div class="kpi-label">日付が要確認の履歴</div><div class="kpi-value">${d.uncertain_count}<small>件</small></div></a>
    </div>
    <div class="grid cols-2">
      <div class="card">
        <h3>交換・点検アラート <span class="sub">期限超過と14日以内</span></h3>
        ${alertRules.length ? `<div class="table-wrap"><table class="list"><thead><tr><th>状態</th><th>設備</th><th>項目</th><th>期限</th><th class="num">残り</th></tr></thead><tbody>${alertRules.slice(0, 10).map(ruleRow).join("")}</tbody></table></div>
        ${alertRules.length > 10 ? `<p><a href="#/plans">ほか ${alertRules.length - 10} 項目を見る →</a></p>` : ""}` : `<p class="empty">期限が近い項目はありません</p>`}
      </div>
      <div class="card">
        <h3>未完了の作業</h3>
        ${d.open_records.length ? `<div class="table-wrap"><table class="list"><tbody>${d.open_records.map(r => `
          <tr data-record="${r.id}"><td class="nowrap">${dateCell(r)}</td><td class="eqcol">${eqLabel(r)}</td><td class="clip">${h(r.content)}</td><td class="st-cell">${statusBadge(r.status)}</td></tr>`).join("")}
        </tbody></table></div>` : `<p class="empty">未完了の作業はありません</p>`}
      </div>
      <div class="card">
        <h3>最近の作業</h3>
        <ul class="timeline">${d.recent.map(timelineItem).join("")}</ul>
      </div>
      <div class="card">
        <h3>研磨上限が近い部品</h3>
        ${d.parts_alert.length ? `<div class="table-wrap"><table class="list"><tbody>${d.parts_alert.map(p => `
          <tr data-part="${p.id}"><td>${lvBadge(p.level, p.level === "over" ? "⚠ 上限到達" : "● 残りわずか")}</td><td class="code">${h(p.serial)}</td><td>${h(p.equipment_name || "")}</td><td>${grindMeter(p)}</td></tr>`).join("")}
        </tbody></table></div>` : `<p class="empty">該当なし</p>`}
        ${d.rules_unknown.length ? `<p class="muted" style="font-size:13px;margin-top:12px">※ ${d.rules_unknown.length} 項目は前回実施日またはアワーメーターが未入力のため判定できません（<a href="#/plans">交換アラート</a>で確認）</p>` : ""}
      </div>
      <div class="card full">
        <h3>作業履歴の更新 <span class="sub">登録・編集した順に10件。行を押すとその記録を開く</span></h3>
        ${d.rec_updates.length ? `<div class="table-wrap"><table class="list responsive"><thead><tr><th>更新日時</th><th></th><th>実施日</th><th>設備</th><th>実施内容</th><th>記入者</th><th>作業状況</th></tr></thead><tbody>${d.rec_updates.map(r => `
          <tr data-record="${r.id}">
            <td class="nowrap" data-label="更新日時">${h(fmtStamp(r.touched_at))}${r.touched_at.startsWith(state.meta.today) ? ' <span class="lv ok">今日</span>' : ""}</td>
            <td class="nowrap" data-label="">${r.touch === "新規" ? "<strong>新規</strong>" : '<span class="muted">編集</span>'}</td>
            <td class="nowrap" data-label="実施日">${dateCell(r)}</td>
            <td class="eqcol" data-label="設備">${eqLabel(r)}</td>
            <td class="clip" data-label="実施内容">${h(r.content)}</td>
            <td data-label="記入者">${h(r.author || "—")}</td>
            <td class="st-cell" data-label="作業状況">${statusBadge(r.status)}</td>
          </tr>`).join("")}</tbody></table></div>` : `<p class="empty">まだ更新はありません</p>`}
      </div>
      <div class="card full">
        <h3>設備台帳の更新 <span class="sub">新しい順に10件。行を押すとその設備へ</span></h3>
        ${d.eq_updates.length ? `<div class="table-wrap"><table class="list responsive"><thead><tr><th>日時</th><th>設備</th><th>記入者</th><th>操作</th><th>内容</th></tr></thead><tbody>${d.eq_updates.map(u => `
          <tr data-eq="${u.equipment_id}">
            <td class="nowrap" data-label="日時">${h(fmtStamp(u.changed_at))}${u.changed_at.startsWith(state.meta.today) ? ' <span class="lv ok">今日</span>' : ""}</td>
            <td class="eqcol" data-label="設備">${eqLabel({ ...u, equipment_name: u.equipment_nickname || u.equipment_name })}</td>
            <td data-label="記入者">${h(u.changed_by || "—")}</td>
            <td class="nowrap" data-label="操作">${h(u.action)}</td>
            <td data-label="内容">${eqChangeLines(u.items)}</td>
          </tr>`).join("")}</tbody></table></div>` : `<p class="empty">まだ更新はありません</p>`}
      </div>
    </div>`;
  $("#kpi-uncertain").addEventListener("click", () => {
    state.recordQuery = { q: "", sort: "done_date", dir: "desc", uncertain: "1" };
  });
  $("#kpi-open").addEventListener("click", () => {
    state.recordQuery = { q: "", sort: "done_date", dir: "desc", status: state.meta.record_statuses.filter(s => s !== "完了").join(",") };
  });
  bindRowClicks();
  bindNews(d.news);
}

/* 添付ファイル 1 件の表示（url があればリンク、btnAttr のボタンで外す） */
function fileChip(name, size, url, btnAttr, isNew = false) {
  const icon = /\.pdf$/i.test(name) ? "PDF" : "写真";
  const kb = size ? (size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)}MB` : `${Math.ceil(size / 1024)}KB`) : "";
  const label = `<span class="rf-name"><span class="rf-type">${icon}</span>${h(name)} <span class="hint">${kb}${isNew ? "・未保存" : ""}</span></span>`;
  return `<span class="rf-item">${url ? `<a href="${h(url)}" target="_blank" rel="noopener">${label}</a>` : label}
    <button type="button" class="rf-del" ${btnAttr} aria-label="外す">✕</button></span>`;
}

/* フォームの添付ファイル欄（作業記録・設備台帳で共通）。bindFileAttach と組で使う */
function fileAttachField(examples) {
  return `<div class="field full"><span>添付ファイル<em class="hint" style="font-weight:400">（PDF・写真。${h(examples)}）</em></span>
    <div class="rf-list" id="rf-list"></div>
    <div><button type="button" class="btn small" id="rf-add">ファイルを追加</button> <span class="hint">1ファイル30MBまで。保存すると添付されます</span></div>
  </div>`;
}

/* 添付ファイル: 登録済みはすぐ外せる（delBase/{id} を DELETE）。新しく選んだものは返す配列に入るので、保存のときに送る */
function bindFileAttach(savedFiles, delBase) {
  const pending = [];
  const drawFiles = () => {
    $("#rf-list").innerHTML = [
      ...savedFiles.map(f => fileChip(f.name, f.size, `/record-files/${f.file}`, `data-rf="${f.id}"`)),
      ...pending.map((f, i) => fileChip(f.name, f.size, "", `data-pend="${i}"`, true)),
    ].join("") || `<span class="hint">なし</span>`;
    $$("#rf-list [data-rf]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("この添付ファイルを外しますか？")) return;
      try {
        await api(`${delBase}/${b.dataset.rf}`, { method: "DELETE" });
        savedFiles.splice(savedFiles.findIndex(f => f.id == b.dataset.rf), 1);
        drawFiles();
      } catch (ex) { toast(ex.message); }
    }));
    $$("#rf-list [data-pend]").forEach(b => b.addEventListener("click", () => { pending.splice(+b.dataset.pend, 1); drawFiles(); }));
  };
  $("#rf-add").addEventListener("click", () => {
    const inp = document.createElement("input");
    inp.type = "file"; inp.multiple = true;
    inp.accept = "application/pdf,.pdf,image/jpeg,.jpg,.jpeg,image/png,.png";
    inp.onchange = () => {
      const big = [...inp.files].filter(f => f.size > 30 * 1024 * 1024);
      if (big.length) toast(`30MB を超えるファイルは添付できません: ${big.map(f => f.name).join("、")}`, 4000);
      pending.push(...[...inp.files].filter(f => f.size <= 30 * 1024 * 1024));
      drawFiles();
    };
    inp.click();
  });
  drawFiles();
  return pending;
}

function timelineItem(r) {
  return `<li class="${r.kind === "定期" ? "teiki" : r.kind === "不定期" ? "futeiki" : ""}" data-record="${r.id}">
    <div class="tl-date">${dateCell(r)} ${kindBadge(r.kind)} ${r.equipment_name || r.location ? eqLabel(r) : ""}${r.file_count ? ` <span class="rf-count" title="添付ファイル">📎${r.file_count}</span>` : ""}</div>
    <div class="tl-title">${h(r.content)}</div>
    ${r.reason ? `<div class="tl-body">${h(r.reason)}</div>` : ""}
  </li>`;
}

function bindRowClicks(root = view) {
  $$("[data-record]", root).forEach(el => el.addEventListener("click", () => openRecordForm(+el.dataset.record)));
  $$("[data-part]", root).forEach(el => el.addEventListener("click", () => openPartDetail(+el.dataset.part)));
  $$("[data-rule]", root).forEach(el => el.addEventListener("click", () => openRuleActions(+el.dataset.rule)));
  $$("[data-eq]", root).forEach(el => el.addEventListener("click", () => (location.hash = `#/equipment/${el.dataset.eq}`)));
}

/* ================================================================ 作業計画/履歴 */
async function renderRecords() {
  await loadEquipment();
  const q = state.recordQuery;
  const statuses = state.meta.record_statuses;
  view.innerHTML = `
    <div class="toolbar">
      <div class="search"><span>🔍</span><input id="q" type="search" placeholder="キーワード検索（例：ベアリング、異音、大家）" value="${h(q.q)}"></div>
      <button class="btn primary lg" id="new-record">新規作成</button>
      <a class="btn" id="csv" href="#">CSV出力</a>
    </div>
    <div class="filters">
      <label>設備 <select id="f-eq"><option value="">すべて</option>${equipmentOptions(inArea, q.equipment_id)}</select></label>
      <label>区分 <select id="f-kind"><option value="">すべて</option><option ${q.kind === "定期" ? "selected" : ""}>定期</option><option ${q.kind === "不定期" ? "selected" : ""}>不定期</option><option ${q.kind === "臨時" ? "selected" : ""}>臨時</option><option ${q.kind === "工事" ? "selected" : ""}>工事</option></select></label>
      <label>作業状況 <select id="f-status"><option value="">すべて</option><option value="${statuses.filter(s => s !== "完了").join(",")}" ${q.status && q.status !== "完了" ? "selected" : ""}>未完了のみ</option>${statuses.map(s => `<option ${q.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></label>
      <label>期間 <input type="date" id="f-from" value="${h(q.from || "")}">〜<input type="date" id="f-to" value="${h(q.to || "")}"></label>
      <label><input type="checkbox" id="f-uncertain" ${q.uncertain === "1" ? "checked" : ""}>日付要確認のみ</label>
      <button class="btn small" id="f-reset">条件をリセット</button>
    </div>
    <div class="count-line"><label><input type="checkbox" id="wrap" ${state.wrap ? "checked" : ""}> 改行して表示</label><strong id="rec-count"></strong></div>
    <div class="table-wrap ${state.wrap ? "wrap-on" : ""}" id="rec-wrap"><table class="list responsive" id="rec-table">
      <thead><tr>
        <th class="sortable" data-sort="done_date">実施日</th>
        <th class="sortable" data-sort="kind">区分</th>
        <th class="sortable" data-sort="equipment_code">設備</th>
        <th>実施内容</th><th>理由・状況</th><th>今後の対策</th>
        <th class="sortable num" data-sort="downtime_min">停止・修理(分)</th>
        <th class="sortable" data-sort="author">記入者</th>
        <th class="sortable" data-sort="status">作業状況</th>
      </tr></thead><tbody></tbody></table></div>`;

  const reload = async () => {
    const params = new URLSearchParams(Object.entries({ ...q, area: state.area }).filter(([, v]) => v));
    const recs = await api("/records?" + params);
    $("#rec-count").textContent = `${recs.length}件が検索されました`;
    $("#csv").href = "/api/records.csv?" + params;
    $$("#rec-table th[data-sort]").forEach(th => {
      th.classList.toggle("sort-asc", th.dataset.sort === q.sort && q.dir === "asc");
      th.classList.toggle("sort-desc", th.dataset.sort === q.sort && q.dir !== "asc");
    });
    $("#rec-table tbody").innerHTML = recs.length ? recs.map(r => `
      <tr data-record="${r.id}">
        <td class="nowrap" data-label="実施日">${dateCell(r)}</td>
        <td class="nowrap">${kindBadge(r.kind)}</td>
        <td class="eqcol" data-label="設備">${eqLabel(r)}</td>
        <td class="clip" data-label="内容">${h(r.content)}</td>
        <td class="clip" data-label="理由">${h(r.reason)}${r.result ? `\n→ ${h(r.result)}` : ""}</td>
        <td class="clip" data-label="対策">${h(r.countermeasure)}</td>
        <td class="num" data-label="停止・修理(分)">${r.downtime_min != null ? fmtNum(r.downtime_min) : r.hour_meter != null ? `<span class="muted">${r.hour_meter}h</span>` : ""}</td>
        <td class="nowrap" data-label="記入者">${h(r.author)}</td>
        <td class="st-cell">${statusBadge(r.status)}</td>
      </tr>`).join("") : `<tr><td colspan="9" class="empty">該当する履歴はありません</td></tr>`;
    bindRowClicks($("#rec-table"));
  };

  let timer;
  $("#q").addEventListener("input", e => { clearTimeout(timer); timer = setTimeout(() => { q.q = e.target.value; reload(); }, 250); });
  const bindF = (id, key, ev = "change") => $(id).addEventListener(ev, e => { q[key] = e.target.type === "checkbox" ? (e.target.checked ? "1" : "") : e.target.value; reload(); });
  bindF("#f-eq", "equipment_id"); bindF("#f-kind", "kind"); bindF("#f-status", "status");
  bindF("#f-from", "from"); bindF("#f-to", "to"); bindF("#f-uncertain", "uncertain");
  $("#f-reset").addEventListener("click", () => { state.recordQuery = { q: "", sort: "done_date", dir: "desc" }; renderRecords(); });
  $("#wrap").addEventListener("change", e => { state.wrap = e.target.checked; $("#rec-wrap").classList.toggle("wrap-on", state.wrap); });
  $$("#rec-table th[data-sort]").forEach(th => th.addEventListener("click", () => {
    q.dir = q.sort === th.dataset.sort && q.dir !== "asc" ? "asc" : "desc";
    q.sort = th.dataset.sort;
    reload();
  }));
  $("#new-record").addEventListener("click", () => openRecordForm(null, { equipment_id: q.equipment_id }));
  await reload();
}

/* ================================================================ ロス調査（ロス調査シート。列は losses.py の XLS_COLS） */
const lossState = { tab: "list", month: "", q: "", type: "", cause: "", line: "", from: "", to: "" };
let lossMeta = null;
async function loadLossMeta(force) { if (force || !lossMeta) lossMeta = await api("/losses/meta"); return lossMeta; }
const LOSS_TYPE_CLASS = { ライン停止: "over", "検品・手直し": "soon", 配合ミス: "unknown", 廃棄ロス: "none" };
const lossTypeBadge = t => (t ? `<span class="lv ${LOSS_TYPE_CLASS[t] || "unknown"}">${h(t)}</span>` : "");
const shiftMonth = (s, n) => { const [y, m] = s.split("-").map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`; };
const fmtMonth = s => `${+s.slice(0, 4)}年${+s.slice(5, 7)}月`;
const lossFyStart = s => { const [y, m] = s.split("-").map(Number); return `${m >= 3 ? y : y - 1}-03`; };  // ロス調査シートは 3 月から
const hrs = v => (v == null ? "" : Number(v).toLocaleString("ja-JP", { maximumFractionDigits: 2 }));
const sum = (list, key) => list.reduce((a, x) => a + (+x[key] || 0), 0);
const optList = (vals, cur) => vals.map(v => `<option ${v === cur ? "selected" : ""}>${h(v)}</option>`).join("");
const unconfirmedChip = x => (x.equipment_confirmed ? "" : `<span class="chip-uncertain" title="取り込んだときの候補です。「設備の確認」で確定してください">未確定</span>`);
function lossEqCell(x) {
  if (x.equipment_id) return `${h(x.equipment_name)}${unconfirmedChip(x)}${x.equipment_text && norm(x.equipment_text) !== norm(x.equipment_name) ? `<div class="muted small">${h(x.equipment_text)}</div>` : ""}`;
  return x.equipment_text ? `<span class="muted">${h(x.equipment_text)}</span>${unconfirmedChip(x)}` : "";
}

async function renderLosses(id) {
  if (["list", "confirm", "summary"].includes(id)) { lossState.tab = id; id = null; }  // #/losses/confirm などでタブを開く
  await Promise.all([loadLossMeta(true), loadEquipment()]);
  const thisMonth = state.meta.today.slice(0, 7);
  if (!lossState.month) lossState.month = lossMeta.months.includes(thisMonth) || !lossMeta.months.length ? thisMonth : lossMeta.months[0];
  const tabs = [["list", "一覧"], ["confirm", `設備の確認${lossMeta.pending ? ` <span class="tab-count">${lossMeta.pending}</span>` : ""}`], ["summary", "集計"]];
  view.innerHTML = `
    <div class="tabs-row">
      <nav class="tabs">${tabs.map(([k, l]) => `<a href="#/losses" data-tab="${k}" class="${k === lossState.tab ? "on" : ""}">${l}</a>`).join("")}</nav>
      <div class="tabs-actions">
        <button class="btn" id="loss-rate" title="ロス金額 =（ライン停止ロス時間 + 検品ロス時間）× 時間単価">単価 ${fmtNum(lossMeta.hourly_rate)}円/h</button>
        <button class="btn" id="loss-export">Excel出力</button>
        <button class="btn" id="loss-autosave" title="登録・変更すると、その年度のシートを共有フォルダへ自動で保存します">共有フォルダ <span id="loss-as-st" class="muted small"></span></button>
      </div>
    </div>
    <div id="loss-body"></div>`;
  $$(".tabs [data-tab]").forEach(a => a.addEventListener("click", e => { e.preventDefault(); lossState.tab = a.dataset.tab; renderLosses(); }));
  $("#loss-rate").addEventListener("click", openLossRate);
  $("#loss-export").addEventListener("click", openLossExport);
  $("#loss-autosave").addEventListener("click", openLossAutosave);
  showAutosaveMark();
  const el = $("#loss-body");
  if (lossState.tab === "confirm") await drawLossConfirm(el);
  else if (lossState.tab === "summary") await drawLossSummary(el);
  else await drawLossList(el);
  if (id) openLossForm(+id);  // 新着から #/losses/<id> で開いたとき
}

async function drawLossList(el) {
  const list = await api(`/losses?month=${lossState.month}` + areaQS("&"));
  const lines = [...new Set(list.map(x => x.line).filter(Boolean))].sort();
  el.innerHTML = `
    <div class="toolbar">
      <div class="month-nav"><button class="btn" id="lm-prev" aria-label="前の月">‹</button>
        <input type="month" id="lm" value="${h(lossState.month)}" aria-label="月"><button class="btn" id="lm-next" aria-label="次の月">›</button></div>
      <div class="search"><span>🔍</span><input id="l-q" type="search" placeholder="品名・設備・発生状況・原因・対策・担当者で絞り込み" value="${h(lossState.q)}"></div>
      <button class="btn primary lg" id="new-loss">ロスを登録</button>
    </div>
    <div class="filters">
      <label>ロス分類 <select id="l-type"><option value="">すべて</option>${optList(lossMeta.loss_types, lossState.type)}</select></label>
      <label>ロス原因 <select id="l-cause"><option value="">すべて</option>${optList(lossMeta.causes, lossState.cause)}</select></label>
      <label>ライン <select id="l-line"><option value="">すべて</option>${optList(lines, lossState.line)}</select></label>
    </div>
    <div class="grid kpi" id="l-kpi"></div>
    <div id="l-table"></div>`;
  const no = new Map(list.map((x, i) => [x.id, i + 1]));  // Excel の№（月の中の順番）
  const draw = () => {
    const words = norm(lossState.q).toLowerCase().split(/\s+/).filter(Boolean);
    const hit = list.filter(x => (!lossState.type || x.loss_type === lossState.type) && (!lossState.cause || x.cause_type === lossState.cause) &&
      (!lossState.line || x.line === lossState.line) &&
      (!words.length || (t => words.every(w => t.includes(w)))(norm([x.product_code, x.product_name, x.equipment_name, x.equipment_text, x.line, x.process,
        x.situation, x.direct_cause, x.temp_action, x.perm_action, x.responsible, x.confirmer, x.note].filter(Boolean).join(" ")).toLowerCase())));
    const stop = sum(hit, "stop_min");
    $("#l-kpi").innerHTML = `
      <div class="kpi-tile"><div class="kpi-label">件数</div><div class="kpi-value">${hit.length}<small>件</small></div></div>
      <div class="kpi-tile"><div class="kpi-label">ライン停止</div><div class="kpi-value">${fmtNum(stop)}<small>分</small></div></div>
      <div class="kpi-tile"><div class="kpi-label">ロス金額</div><div class="kpi-value">${fmtNum(sum(hit, "loss_amount"))}<small>円</small></div></div>
      <div class="kpi-tile"><div class="kpi-label">廃棄・差損額</div><div class="kpi-value">${fmtNum(sum(hit, "waste_amount"))}<small>円</small></div></div>`;
    $("#l-table").innerHTML = hit.length ? `<div class="table-wrap"><table class="list responsive loss-table"><thead><tr>
        <th>№</th><th>製造日</th><th>ロス</th><th>ライン・工程</th><th>対象設備</th><th>品名</th><th>発生状況・原因</th><th class="num">停止</th><th class="num">ロス金額</th><th class="num">廃棄・差損</th>
      </tr></thead><tbody>${hit.map(x => `
        <tr data-loss="${x.id}">
          <td class="num" data-label="№">${no.get(x.id)}</td>
          <td class="nowrap" data-label="製造日">${fmtDate(x.occurred_date).slice(5) || h(x.occurred_date || "")}${x.occurred_time ? ` <span class="time">${h(x.occurred_time.replace(/^0/, ""))}${x.end_time ? `〜${h(x.end_time.replace(/^0/, ""))}` : ""}</span>` : ""}</td>
          <td data-label="ロス">${lossTypeBadge(x.loss_type)}<div class="muted small">${h(x.cause_type || "")}${x.recurrence === "再発" ? ' ・<strong class="recur">再発</strong>' : x.recurrence ? `・${h(x.recurrence)}` : ""}</div></td>
          <td data-label="ライン・工程">${h(x.line || "")}<div class="muted small">${h(x.process || "")}</div></td>
          <td data-label="対象設備">${lossEqCell(x)}</td>
          <td data-label="品名">${h(x.product_name || "")}</td>
          <td class="clip" data-label="発生状況・原因">${h(x.situation || "")}${x.direct_cause ? `<div class="muted small">原因: ${h(x.direct_cause)}</div>` : ""}</td>
          <td class="num nowrap" data-label="停止">${x.stop_min != null ? `${fmtNum(x.stop_min)}分` : ""}${x.stop_people != null ? `<div class="muted small">${fmtNum(x.stop_people)}人</div>` : ""}</td>
          <td class="num nowrap" data-label="ロス金額">${yen(x.loss_amount)}</td>
          <td class="num nowrap" data-label="廃棄・差損">${yen(x.waste_amount)}</td>
        </tr>`).join("")}</tbody></table></div>` : `<p class="empty">${list.length ? "該当するロスはありません" : `${fmtMonth(lossState.month)}のロスは登録されていません`}</p>`;
    $$("#l-table [data-loss]").forEach(tr => tr.addEventListener("click", () => openLossForm(+tr.dataset.loss)));
  };
  const go = m => { if (m) { lossState.month = m; drawLossList(el); } };
  $("#lm-prev").addEventListener("click", () => go(shiftMonth(lossState.month, -1)));
  $("#lm-next").addEventListener("click", () => go(shiftMonth(lossState.month, 1)));
  $("#lm").addEventListener("change", e => go(e.target.value));
  let timer;
  $("#l-q").addEventListener("input", e => { clearTimeout(timer); timer = setTimeout(() => { lossState.q = e.target.value; draw(); }, 200); });
  [["#l-type", "type"], ["#l-cause", "cause"], ["#l-line", "line"]].forEach(([sel, key]) =>
    $(sel).addEventListener("change", e => { lossState[key] = e.target.value; draw(); }));
  $("#new-loss").addEventListener("click", () => openLossForm(null));
  draw();
}

/* 取り込んだロスの設備を確定する（候補は対象設備名とラインから推定したもの） */
async function drawLossConfirm(el) {
  const list = await api("/losses?pending=1");
  const allEq = state.equipment.filter(e => e.status !== "廃止")
    .map(e => `<option value="${e.id}">${h([e.area, e.code, eqTitle(e)].filter(Boolean).join(" ／ "))}</option>`).join("");
  el.innerHTML = `
    <p class="lc-help">Excel から取り込んだロスの「対象設備名」とラインから、設備台帳の設備を推定しました。正しい設備を選んで<strong>確定</strong>してください（設備と関係ないもの・台帳にないものは「設備なし」）。<br>
      「作業記録」にチェックがあると、確定したときにその設備の作業記録（不定期）を作ります。設備の作業履歴・分析に現場のトラブルが入ります。</p>
    ${list.length ? `<div class="toolbar"><button class="btn primary" id="lc-all">表示中の ${list.length} 件を選んだ内容で確定</button></div>
    <div class="table-wrap"><table class="list responsive plain lc-table"><thead><tr>
      <th>製造日</th><th>ロス</th><th>ライン</th><th>対象設備名（シート）</th><th>発生状況・原因</th><th>設備台帳の設備</th><th>作業記録</th><th></th>
    </tr></thead><tbody>${list.map(x => `
      <tr data-lc="${x.id}">
        <td class="nowrap" data-label="製造日">${fmtDate(x.occurred_date)}</td>
        <td data-label="ロス">${lossTypeBadge(x.loss_type)}<div class="muted small">${h(x.cause_type || "")}</div></td>
        <td class="nowrap" data-label="ライン">${h(x.line || "")}</td>
        <td data-label="対象設備名"><strong>${h(x.equipment_text || "（空欄）")}</strong></td>
        <td class="clip" data-label="発生状況" title="${h([x.situation, x.direct_cause].filter(Boolean).join("\n"))}">${h(x.situation || "")}${x.direct_cause ? `<div class="muted small">原因: ${h(x.direct_cause)}</div>` : ""}</td>
        <td data-label="設備"><select class="lc-eq"><option value="">設備なし</option>
          ${x.candidates.length ? `<optgroup label="候補（近い順）">${x.candidates.map(c => `<option value="${c.id}" ${c.id === x.equipment_id ? "selected" : ""}>${h(c.label)}${c.status === "廃止" ? "（廃止）" : ""}　${Math.round(c.score * 100)}%</option>`).join("")}</optgroup>` : ""}
          <optgroup label="すべての設備">${allEq}</optgroup></select></td>
        <td data-label="作業記録"><label class="nowrap"><input type="checkbox" class="lc-rec" ${x.cause_type === "設備由来" ? "checked" : ""}> 作る</label></td>
        <td class="nowrap"><button class="btn small primary lc-ok">確定</button> <button class="btn small lc-open">詳細</button></td>
      </tr>`).join("")}</tbody></table></div>` : `<p class="empty">確認待ちのロスはありません</p>`}`;
  const sync = tr => { const rec = $(".lc-rec", tr); rec.disabled = !$(".lc-eq", tr).value; };
  const confirmRow = async tr => {
    const eqId = $(".lc-eq", tr).value;
    await api(`/losses/${tr.dataset.lc}/confirm`, { method: "POST", body: { equipment_id: eqId || null, make_record: !!eqId && $(".lc-rec", tr).checked } });
    tr.remove();
  };
  $$("[data-lc]", el).forEach(tr => {
    sync(tr);
    $(".lc-eq", tr).addEventListener("change", () => sync(tr));
    $(".lc-ok", tr).addEventListener("click", async () => {
      try { await confirmRow(tr); toast("確定しました"); checkAutosaveLater(); refreshBadges(); if (!$("[data-lc]", el)) renderLosses(); }
      catch (ex) { toast(ex.message); }
    });
    $(".lc-open", tr).addEventListener("click", () => openLossForm(+tr.dataset.lc));
  });
  $("#lc-all")?.addEventListener("click", async () => {
    const rowsLeft = $$("[data-lc]", el);
    const recs = rowsLeft.filter(tr => $(".lc-eq", tr).value && $(".lc-rec", tr).checked).length;
    if (!confirm(`${rowsLeft.length} 件を確定します（作業記録を作るもの ${recs} 件）。よろしいですか？`)) return;
    try { for (const tr of rowsLeft) await confirmRow(tr); toast(`${rowsLeft.length} 件を確定しました`); }
    catch (ex) { toast(ex.message); }
    renderLosses();
  });
}

async function drawLossSummary(el) {
  const thisMonth = state.meta.today.slice(0, 7);
  lossState.to ||= thisMonth;
  lossState.from ||= lossFyStart(thisMonth);
  const list = await api(`/losses?from=${lossState.from}&to=${lossState.to}` + areaQS("&"));
  const total = sum(list, "loss_amount") + sum(list, "waste_amount");
  const months = [];
  for (let m = lossState.from; m <= lossState.to && months.length < 60; m = shiftMonth(m, 1)) months.push(m);
  const row = (label, l, attrs = "") => `<tr ${attrs}><td class="nowrap">${label}</td><td class="num">${l.length}</td>
    <td class="num">${l.filter(x => x.cause_type === "設備由来").length}</td><td class="num">${l.filter(x => x.recurrence === "再発").length}</td>
    <td class="num">${fmtNum(sum(l, "stop_min"))}</td><td class="num">${hrs(sum(l, "stop_hours") + sum(l, "inspect_hours"))}</td>
    <td class="num">${fmtNum(sum(l, "loss_amount"))}</td><td class="num">${fmtNum(sum(l, "waste_amount"))}</td>
    <td class="num"><strong>${fmtNum(sum(l, "loss_amount") + sum(l, "waste_amount"))}</strong></td></tr>`;
  const head = first => `<thead><tr><th>${first}</th><th class="num">件数</th><th class="num">設備由来</th><th class="num">再発</th><th class="num">停止(分)</th><th class="num">ロス時間(h)</th><th class="num">ロス金額</th><th class="num">廃棄・差損</th><th class="num">合計(円)</th></tr></thead>`;
  const bar = v => `<span class="ls-bar"><span style="width:${total ? Math.round(v / total * 100) : 0}%"></span></span>`;
  const byCause = groupBy(list, x => x.cause_type || "（未記入）", lossMeta.causes);
  const byEq = groupBy(list.filter(x => x.equipment_id && x.equipment_confirmed), x => x.equipment_id)
    .map(([, l]) => l).sort((a, b) => sum(b, "loss_amount") - sum(a, "loss_amount") || b.length - a.length).slice(0, 15);
  // シート「記載すべきロス」の分類ごとに集計し、基準に届かないもの・記入もれを拾う
  const guide = lossMeta.loss_guide || [];
  const blank = v => v == null || v === "";
  const issues = new Map();  // ロス id → 要確認の理由
  const flag = (x, why) => { if (!issues.has(x.id)) issues.set(x.id, { x, why: [] }); issues.get(x.id).why.push(why); };
  const kinds = guide.map(g => {
    const l = list.filter(x => x.loss_type === g.type);
    const missing = l.filter(x => g.need.some(([k]) => blank(x[k])));
    missing.forEach(x => flag(x, `記入もれ: ${g.need.filter(([k]) => blank(x[k])).map(([, label]) => label).join("・")}`));
    const below = g.min ? l.filter(x => !blank(x[g.min[0]]) && +x[g.min[0]] < g.min[1]) : [];
    below.forEach(x => flag(x, `基準未満（${g.min_label}）`));
    return { ...g, l, missing, below };
  });
  const known = new Set(guide.map(g => g.type));
  const others = guide.length ? list.filter(x => !known.has(x.loss_type)) : [];  // サーバーが古く基準が来ないときは出さない
  others.forEach(x => flag(x, x.loss_type ? `分類「${x.loss_type}」はシートの分類にない` : "ロス分類が未記入"));
  if (others.length) kinds.push({ type: "分類なし・その他", rule: "シートの分類（ライン停止・検品・手直し・配合ミス・廃棄ロス・評価減）のどれかに直してください", need: [], l: others, missing: [], below: [], other: true });
  const chip = (cls, text) => `<span class="lv ${cls}" style="margin:0 4px 2px 0">${text}</span>`;
  const kindRow = k => `<tr>
    <td>${k.other ? `<strong>${h(k.type)}</strong>` : lossTypeBadge(k.type)}<div class="muted small ls-rule">${h(k.rule)}</div>
      ${k.need.length ? `<div class="muted small">書くこと: ${k.need.map(([, label]) => h(label)).join("・")}</div>` : ""}</td>
    <td class="num">${k.l.length}</td><td class="num">${fmtNum(sum(k.l, "stop_min"))}</td><td class="num">${fmtNum(sum(k.l, "inspect_min"))}</td>
    <td class="num">${fmtNum(sum(k.l, "loss_amount"))}</td><td class="num">${fmtNum(sum(k.l, "waste_amount"))}</td>
    <td class="num"><strong>${fmtNum(sum(k.l, "loss_amount") + sum(k.l, "waste_amount"))}</strong></td>
    <td>${bar(sum(k.l, "loss_amount") + sum(k.l, "waste_amount"))}</td>
    <td>${k.missing.length ? chip("soon", `記入もれ ${k.missing.length}件`) : ""}${k.below.length ? chip("unknown", `${h(k.min_label)} ${k.below.length}件`) : ""}${k.other && k.l.length ? chip("over", `分類を直す ${k.l.length}件`) : ""}${!k.missing.length && !k.below.length && !k.other && k.l.length ? '<span class="muted small">OK</span>' : ""}</td>
  </tr>`;
  const issueList = [...issues.values()].sort((a, b) => (a.x.occurred_date || "").localeCompare(b.x.occurred_date || ""));
  el.innerHTML = `
    <div class="toolbar"><label class="month-nav">期間 <input type="month" id="ls-from" value="${h(lossState.from)}"> 〜 <input type="month" id="ls-to" value="${h(lossState.to)}"></label>
      <span class="muted">金額は円。ロス時間 = 停止・検品の時間 × 人数</span></div>
    ${guide.length ? `<div class="section-title"><h2>記載すべきロス（ロス分類別）</h2></div>
    <p class="muted small" style="margin:0 0 8px">ロス調査シート「記載すべきロス」の分類と基準です。「記入もれ」は書くことが空のもの、「基準未満」は記載が要らないかもしれないものです。</p>
    <div class="table-wrap"><table class="list plain ls-kinds"><thead><tr><th>ロス分類と記載の基準</th><th class="num">件数</th><th class="num">停止(分)</th><th class="num">検品(分)</th><th class="num">ロス金額</th><th class="num">廃棄・差損</th><th class="num">合計(円)</th><th>構成比</th><th>要確認</th></tr></thead><tbody>
      ${kinds.map(kindRow).join("")}
      <tr class="ls-total"><td><strong>合計</strong></td><td class="num">${list.length}</td><td class="num">${fmtNum(sum(list, "stop_min"))}</td><td class="num">${fmtNum(sum(list, "inspect_min"))}</td>
        <td class="num">${fmtNum(sum(list, "loss_amount"))}</td><td class="num">${fmtNum(sum(list, "waste_amount"))}</td><td class="num"><strong>${fmtNum(total)}</strong></td><td></td>
        <td>${issueList.length ? `${issueList.length}件` : ""}</td></tr></tbody></table></div>
    ${issueList.length ? `<details class="ls-issues" ${issueList.length <= 10 ? "open" : ""}><summary>要確認のロス <b>${issueList.length}件</b> <span class="muted small">クリックで開いて直せます</span></summary>
      <div class="table-wrap"><table class="list"><thead><tr><th>製造日</th><th>ロス分類</th><th>ライン</th><th>品名・発生状況</th><th>確認すること</th></tr></thead><tbody>
      ${issueList.map(({ x, why }) => `<tr data-loss="${x.id}" style="cursor:pointer">
        <td class="nowrap">${fmtDate(x.occurred_date)}</td><td>${lossTypeBadge(x.loss_type) || '<span class="muted">（未記入）</span>'}</td><td class="nowrap">${h(x.line || "")}</td>
        <td class="clip">${h(x.product_name || "")}<div class="muted small">${h(x.situation || "")}</div></td>
        <td>${why.map(w => `<div>${h(w)}</div>`).join("")}</td></tr>`).join("")}</tbody></table></div></details>` : ""}` : ""}
    <div class="section-title"><h2>月別</h2></div>
    <div class="table-wrap"><table class="list plain">${head("月")}<tbody>
      ${months.map(m => row(fmtMonth(m), list.filter(x => (x.occurred_date || "").startsWith(m)))).join("")}
      ${row("<strong>合計</strong>", list, 'class="ls-total"')}</tbody></table></div>
    <div class="section-title"><h2>ロス原因別</h2></div>
    <div class="table-wrap"><table class="list plain">${head("ロス原因").replace("</tr>", '<th>構成比</th></tr>')}<tbody>
      ${byCause.map(([c, l]) => row(h(c), l).replace(/<\/tr>$/, `<td>${bar(sum(l, "loss_amount") + sum(l, "waste_amount"))}</td></tr>`)).join("")}</tbody></table></div>
    <div class="section-title"><h2>設備別（ロス金額の多い順 ${byEq.length}台）</h2></div>
    ${byEq.length ? `<div class="table-wrap"><table class="list">${head("設備")}<tbody>
      ${byEq.map(l => row(`${h(l[0].equipment_code ? l[0].equipment_code + " " : "")}${h(l[0].equipment_name)}`, l, `data-eq="${l[0].equipment_id}"`)).join("")}</tbody></table></div>`
      : `<p class="muted">設備が確定したロスはありません</p>`}`;
  const go = () => { const f = $("#ls-from").value, t = $("#ls-to").value; if (f && t && f <= t) { lossState.from = f; lossState.to = t; drawLossSummary(el); } };
  $("#ls-from").addEventListener("change", go);
  $("#ls-to").addEventListener("change", go);
  $$(".ls-issues [data-loss]", el).forEach(tr => tr.addEventListener("click", () => openLossForm(+tr.dataset.loss)));
  bindRowClicks(el);
}

function openLossRate() {
  openModal("ロス金額の時間単価", `
    <div class="form-grid">
      <label class="field"><span>時間単価（円/h）</span><input type="number" min="1" step="1" name="hourly_rate" value="${h(lossMeta.hourly_rate)}" inputmode="numeric"></label>
      <p class="hint full">ロス金額 =（ライン停止ロス時間 + 検品ロス時間）× 時間単価。変えた単価は、これから登録するロスと、停止時間・人数を直したロスに使います（今までの金額はそのまま）。</p>
    </div><p class="err" id="form-err" hidden></p>`, `
    <button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">保存</button>`);
  $("#modal-form").onsubmit = async e => {
    e.preventDefault();
    try {
      await api("/losses/rate", { method: "PUT", body: { hourly_rate: $("#modal-form").hourly_rate.value } });
      closeModal(); toast("時間単価を変更しました"); router();
    } catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  };
}

function openLossExport() {
  const to = lossState.tab === "summary" && lossState.to ? lossState.to : lossState.month || state.meta.today.slice(0, 7);
  const from = lossState.tab === "summary" && lossState.from ? lossState.from : lossFyStart(to);
  openModal("ロス調査シートを Excel で出力", `
    <div class="form-grid">
      <label class="field"><span>から</span><input type="month" id="lx-from" value="${h(from)}"></label>
      <label class="field"><span>まで</span><input type="month" id="lx-to" value="${h(to)}"></label>
      <p class="hint full">今のロス調査シートと同じ並び（1 か月 1 シート、新しい月が左）の .xlsx を作ります。提出用にそのまま使えます。</p>
    </div>`, `
    <button type="button" class="btn" data-close>閉じる</button><a class="btn primary" id="lx-go" download>出力</a>`);
  const upd = () => { $("#lx-go").href = `/api/losses/export.xlsx?from=${$("#lx-from").value}&to=${$("#lx-to").value}`; };
  $("#lx-from").addEventListener("change", upd);
  $("#lx-to").addEventListener("change", upd);
  $("#lx-go").addEventListener("click", () => setTimeout(closeModal, 300));
  upd();
}

/* 共有フォルダへの自動保存（losses.py の schedule_export）。状態の表示と「今すぐ保存」 */
async function showAutosaveMark() {
  const st = await api("/losses/autosave").catch(() => null);
  const mark = $("#loss-as-st");
  if (!st || !mark) return st;
  const bad = st.files.filter(f => !f.ok);
  mark.textContent = !st.dir ? "（未設定）" : bad.length ? "⚠ 未保存" : st.pending.length ? "保存待ち" : st.files.length ? "✓" : "";
  mark.style.color = bad.length ? "var(--danger, #c00)" : "";
  return st;
}
/* ロスを保存したあと、共有フォルダに書けたか少し待って確かめる（書けなければ知らせる） */
function checkAutosaveLater() {
  setTimeout(async () => {
    const st = await showAutosaveMark();
    const bad = st?.files.filter(f => !f.ok) || [];
    if (bad.length) toast(`共有フォルダの Excel を保存できませんでした: ${bad[0].error}`, 6000);
  }, 6000);
}
async function openLossAutosave() {
  const st = await api("/losses/autosave");
  const month = lossState.month || state.meta.today.slice(0, 7);
  const fy = +lossFyStart(month).slice(0, 4);
  const fmtAt = s => s ? s.replace("T", " ").slice(0, 16).replace(/-/g, "/") : "";
  openModal("共有フォルダへの自動保存", `
    <p class="hint">ロスを登録・変更・削除・設備確定すると、その年度（3月〜翌2月）のロス調査シートを共有フォルダへ自動で保存します。
      Excel で開かれていて書けないときは、閉じたあと 1 分以内に自動でやり直します。</p>
    <p><span class="muted small">保存先</span><br><code style="word-break:break-all">${h(st.dir || "（未設定）")}</code></p>
    ${st.files.length ? `<div class="table-wrap"><table class="list plain"><thead><tr><th>年度</th><th>状態</th><th>日時</th></tr></thead><tbody>
      ${st.files.map(f => `<tr><td class="nowrap">${f.fy}年度</td>
        <td>${f.ok ? "保存しました" : `<span style="color:var(--danger, #c00)">⚠ ${h(f.error)}</span>`}<div class="muted small" style="word-break:break-all">${h(f.path)}</div></td>
        <td class="nowrap">${h(fmtAt(f.at))}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="muted small">このアプリを起動してから、まだ保存していません。</p>`}
    ${st.pending.length ? `<p class="muted small">保存待ち: ${st.pending.map(y => `${y}年度`).join("・")}</p>` : ""}`, `
    <button type="button" class="btn" data-close>閉じる</button>
    <button type="button" class="btn primary" id="las-go" ${st.dir ? "" : "disabled"}>${fy}年度を今すぐ保存</button>`);
  $("#las-go").addEventListener("click", async () => {
    const b = $("#las-go");
    b.disabled = true; b.textContent = "保存中…";
    try { await api("/losses/autosave", { method: "POST", body: { month } }); toast(`${fy}年度のシートを共有フォルダに保存しました`); closeModal(); }
    catch (ex) { toast(ex.message, 6000); b.disabled = false; b.textContent = `${fy}年度を今すぐ保存`; }
    showAutosaveMark();
  });
}

/* ロス入力の一時保存（localStorage）。キーは新規 = new、編集 = ロスの id。古すぎるものは捨てる */
const LOSS_DRAFT_PREFIX = "maint-loss-draft:";
const LOSS_DRAFT_DAYS = 14;
function readLossDraft(key) {
  try {
    const d = JSON.parse(localStorage.getItem(key) || "null");
    if (d && d.data && Date.now() - new Date(d.at) < LOSS_DRAFT_DAYS * 864e5) return d;
    localStorage.removeItem(key);
  } catch { /* 読めない一時保存は無視する */ }
  return null;
}
const fmtDraftAt = iso => {
  const d = new Date(iso), p = n => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/* ロスの登録・編集。preset.record_id があれば、その作業記録から開いた（保存するとつなぐ） */
async function openLossForm(id, preset = {}) {
  await Promise.all([loadEquipment(), loadLossMeta()]);
  const x = id ? await api(`/losses/${id}`)
    : { plant: lossMeta.plant, occurred_date: state.meta.today, recurrence: "初発", product_class: lossMeta.product_classes[0] || "", ...preset };
  const linkRec = !id && preset.record_id;
  const dl = (dlId, vals) => `<datalist id="${dlId}">${vals.map(v => `<option value="${h(v)}">`).join("")}</datalist>`;
  const txt = (name, label, attrs = "") => `<label class="field"><span>${label}</span><input name="${name}" value="${h(x[name] ?? "")}" ${attrs}></label>`;
  const area = (name, label, rows = 2) => `<label class="field full"><span>${label}</span><textarea name="${name}" rows="${rows}">${h(x[name] ?? "")}</textarea></label>`;
  const sel = (name, label, vals, req) => `<label class="field"><span>${label}${req ? '<em class="req">*</em>' : ""}</span><select name="${name}"><option value="">—</option>${optList(vals, x[name])}${x[name] && !vals.includes(x[name]) ? `<option selected>${h(x[name])}</option>` : ""}</select></label>`;
  const num = (name, label) => `<label class="field"><span>${label}</span><input type="number" min="0" step="any" name="${name}" value="${h(x[name] ?? "")}" inputmode="decimal"></label>`;
  const isoOrBlank = v => (/^\d{4}-\d\d-\d\d$/.test(v || "") ? v : "");
  const date = (name, label) => `<label class="field"><span>${label}</span><input type="date" name="${name}" value="${h(isoOrBlank(x[name]))}">${x[name] && !isoOrBlank(x[name]) ? `<span class="hint">シートの表記: ${h(x[name])}</span>` : ""}</label>`;
  const calc = (cid, label, v) => `<div class="field"><span>${label}</span><output id="${cid}" class="calc-out">${v}</output></div>`;
  const cands = (x.candidates || []).filter(c => c.id !== x.equipment_id).slice(0, 4);
  const sheetFollow = (pre, label) => `
    <fieldset class="full sub-fs"><legend>${label}</legend><div class="form-grid four">
      ${sel(pre + "_sheet", "有無", lossMeta.yes_no)}${date(pre + "_issued", "発行日")}${date(pre + "_valid", "妥当性確認日")}${date(pre + "_effective", "有効性確認日")}
    </div></fieldset>`;
  const hasFollow = ["gd_sheet", "gd_issued", "ct_sheet", "ct_issued"].some(k => x[k]);
  openModal(id ? `ロスの編集（${fmtDate(x.occurred_date)} ${x.loss_type || ""}）` : "ロスを登録", `
    <div class="form-grid">
      <h3 class="form-sec full">発生</h3>
      ${date("occurred_date", '製造日<em class="req">*</em>')}
      <div class="field"><span>発生時刻〜終了時刻 <em class="hint" style="font-weight:400">両方入れると停止時間を計算します</em></span>
        <div class="time-row"><input type="time" name="occurred_time" value="${h(x.occurred_time || "")}" aria-label="発生時刻">〜<input type="time" name="end_time" value="${h(x.end_time || "")}" aria-label="終了時刻"></div>
        <span class="hint" id="lf-span"></span></div>
      ${sel("loss_type", "ロス分類", lossMeta.loss_types, true)}${sel("cause_type", "ロス原因", lossMeta.causes, true)}
      ${sel("recurrence", "初発・再発", lossMeta.recurrences)}${txt("plant", "工場")}

      <h3 class="form-sec full">不具合の発生場所</h3>
      ${txt("product_class", "分類", 'list="ls-class" placeholder="HB など"')}${txt("line", "ライン", 'list="ls-line" placeholder="Aライン など"')}
      ${txt("process", "工程", 'list="ls-process" placeholder="前工程・後工程 など"')}${txt("equipment_text", "対象設備名（シートの表記）", 'placeholder="空欄なら設備台帳の名前を使います"')}
      <div class="field full"><span>設備台帳の設備<em class="hint" style="font-weight:400">（設備と関係ないロスは空欄）</em></span>
        <select name="equipment_id"><option value="">なし</option>${equipmentOptions(e => e.status !== "廃止" || e.id == x.equipment_id, x.equipment_id)}</select>
        ${cands.length ? `<div class="lf-cands"><span class="hint">候補:</span>${cands.map(c => `<button type="button" class="chip" data-cand="${c.id}">${h(c.label)} <b>${Math.round(c.score * 100)}%</b></button>`).join("")}</div>` : ""}
        ${id && !x.equipment_confirmed ? `<span class="hint">⚠ 取り込んだときの候補です。保存すると確定します</span>` : ""}</div>
      <div class="field full" id="lf-rec">
        ${x.record_id ? `<span>作業記録</span><div><button type="button" class="btn small" id="lf-open-rec">つながっている作業記録を開く</button> <span class="hint">発生状況・対策などを直すと作業記録にも反映します</span></div>`
          : linkRec ? `<span>作業記録</span><div class="hint">保存すると、元の作業記録とつなぎます</div>`
          : `<label class="check"><input type="checkbox" name="make_record"> この設備の作業記録（不定期）も作る</label>`}
      </div>

      <h3 class="form-sec full">対象製品</h3>
      ${txt("product_code", "コード", 'inputmode="numeric"')}${txt("product_name", "品名", 'list="ls-product"')}

      <h3 class="form-sec full">不具合の内容</h3>
      ${area("situation", "発生状況")}${area("direct_cause", "直接の原因")}${area("temp_action", "暫定対策")}${area("perm_action", "恒久対策（再発防止対策）")}
      ${txt("responsible", "実施責任者", 'list="ls-people"')}${txt("confirmer", "確認者（L・課長）", 'list="ls-people"')}

      <h3 class="form-sec full">ロス時間 <span class="hint" style="font-weight:400">時間単価 ${fmtNum(x.hourly_rate || lossMeta.hourly_rate)}円/h</span></h3>
      <div class="form-grid three full">
        ${num("stop_min", "ライン停止時間（分）")}<div class="field"><span>ライン配置人数（人）</span><input type="number" min="0" step="any" name="stop_people" value="${h(x.stop_people ?? "")}" inputmode="decimal">
          <div class="lf-cands" id="lf-people"></div></div>${calc("lf-stop-h", "ライン停止ロス時間（h）", hrs(x.stop_hours))}
        ${num("inspect_min", "検品時間（分）")}${num("inspect_people", "検品配置人数（人）")}${calc("lf-insp-h", "検品ロス時間（h）", hrs(x.inspect_hours))}
      </div>
      ${calc("lf-amount", "ロス金額", yen(x.loss_amount) || "—")}

      <h3 class="form-sec full">廃棄または差損</h3>
      ${txt("waste_code", "コード（廃棄）")}${txt("waste_name", "品名（廃棄）", 'list="ls-product"')}
      ${num("waste_qty", "廃棄または処分数量")}${num("waste_unit_cost", "原価＠または差損＠（円）")}
      ${calc("lf-waste", "廃棄または差損額", yen(x.waste_amount) || "—")}
      ${area("note", "備考")}

      <details class="full lf-follow" ${hasFollow ? "open" : ""}><summary>GDシート・出荷停止／トラブル是正処置</summary>
        ${sheetFollow("gd", "GDシート")}${sheetFollow("ct", "出荷停止・トラブル是正処置")}
      </details>
    </div>
    ${dl("ls-class", lossMeta.product_classes)}${dl("ls-line", lossMeta.lines)}${dl("ls-process", lossMeta.processes)}${dl("ls-people", lossMeta.people)}
    <datalist id="ls-product">${lossMeta.products.map(p => `<option value="${h(p.name)}">${h(p.code || "")}</option>`).join("")}</datalist>
    <p class="hint" id="lf-draft-st"></p>
    <p class="err" id="form-err" hidden></p>`, `
    ${id ? `<button type="button" class="btn danger" id="lf-del">削除</button><button type="button" class="btn left" id="lf-link">リンクをコピー</button>` : ""}
    <button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">保存</button>`);
  modal.classList.add("wide");
  const form = $("#modal-form");
  const rate = x.hourly_rate || lossMeta.hourly_rate;
  const val = n => (form[n].value === "" ? null : +form[n].value);
  const recalc = () => {
    const hh = (m, p) => (val(m) != null && val(p) != null ? val(m) * val(p) / 60 : null);
    const sh = hh("stop_min", "stop_people"), ih = hh("inspect_min", "inspect_people");
    $("#lf-stop-h").textContent = hrs(sh);
    $("#lf-insp-h").textContent = hrs(ih);
    $("#lf-amount").textContent = sh != null || ih != null ? yen(Math.round(((sh || 0) + (ih || 0)) * rate)) || "¥0" : "—";
  };
  const recalcWaste = () => {
    $("#lf-waste").textContent = val("waste_qty") != null && val("waste_unit_cost") != null ? yen(Math.round(val("waste_qty") * val("waste_unit_cost"))) || "¥0" : "—";
  };
  ["stop_min", "stop_people", "inspect_min", "inspect_people"].forEach(n => form[n].addEventListener("input", recalc));
  /* 発生時刻〜終了時刻 → ライン停止時間（分）。終了が発生より前なら日をまたいだとみなす */
  const toMin = t => (/^\d\d:\d\d/.test(t) ? +t.slice(0, 2) * 60 + +t.slice(3, 5) : null);
  const syncSpan = (fill = true) => {
    const s = toMin(form.occurred_time.value), e = toMin(form.end_time.value);
    const m = s == null || e == null ? null : (e - s + 1440) % 1440;
    $("#lf-span").textContent = m == null ? ""
      : `停止 ${m}分${m >= 60 ? `（${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ""}）` : ""}${e < s ? "・日をまたぐ" : ""}`;
    if (fill && m != null) {
      form.stop_min.value = m;
      recalc();
    }
  };
  ["occurred_time", "end_time"].forEach(n => form[n].addEventListener("change", () => syncSpan()));
  syncSpan(false);
  /* ライン別 配置人数（losses.LINE_PEOPLE）: ラインに合う人数を候補に出し、1 つに決まれば空欄（または自動で入れた値）に入れる */
  const lpBox = $("#lf-people"), sp = form.stop_people;
  const linePeople = () => {
    const lp = lossMeta.line_people || [], keys = new Set(lp.map(([ln]) => ln));
    // 「Aライン」「A、B、Cライン」「ADライン」→ A / A・B・C / A・D（英字だけの塊で、全部がラインの記号のもの）
    const found = new Set(norm(form.line.value).toUpperCase().split(/[^A-Z]+/).filter(w => w && [...w].every(ch => keys.has(ch))).flatMap(w => [...w]));
    const hit = lp.filter(([ln]) => found.has(ln));
    return { hit, opts: hit.flatMap(([ln, ps]) => ps.map(([k, n]) => ({ label: `${ln}${k ? " " + k : ""}`, n }))) };
  };
  const syncPeople = (auto = true) => {
    const { hit, opts } = linePeople();
    const all = (lossMeta.line_people || []).map(([ln, ps]) => `${ln} ${ps.map(([k, n]) => `${k}${n}人`).join("・")}`).join("　");
    lpBox.innerHTML = opts.length
      ? `<span class="hint">参考:</span>${opts.map(o => `<button type="button" class="chip" data-people="${o.n}">${h(o.label)} <b>${o.n}人</b></button>`).join("")}`
      : `<span class="hint">参考（ライン別 配置人数）: ${h(all)}</span>`;
    $$("[data-people]", lpBox).forEach(b => b.addEventListener("click", () => { sp.value = b.dataset.people; sp.dataset.auto = ""; recalc(); }));
    const uniq = [...new Set(opts.map(o => o.n))];
    if (!auto) return;
    if (hit.length === 1 && uniq.length === 1 && (sp.value === "" || sp.dataset.auto === "1")) { sp.value = uniq[0]; sp.dataset.auto = "1"; recalc(); }
    else if (sp.dataset.auto === "1" && uniq.length !== 1) { sp.value = ""; sp.dataset.auto = ""; recalc(); }  // 自動で入れた値はラインを変えたら消す
  };
  sp.addEventListener("input", () => { sp.dataset.auto = ""; });
  form.line.addEventListener("input", () => syncPeople());
  form.line.addEventListener("change", () => syncPeople());
  syncPeople(!id);  // 既存のロスを開いたときは人数を書き換えない（候補だけ出す）
  ["waste_qty", "waste_unit_cost"].forEach(n => form[n].addEventListener("input", recalcWaste));
  /* 作業記録を作るかのチェック: 設備を選んでいるときだけ。設備由来なら最初からチェック */
  const mk = form.make_record;
  const syncMk = () => {
    if (!mk) return;
    mk.closest("label").hidden = !form.equipment_id.value;
    if (!mk.dataset.touched) mk.checked = !!form.equipment_id.value && form.cause_type.value === "設備由来";
  };
  mk?.addEventListener("change", () => (mk.dataset.touched = "1"));
  form.equipment_id.addEventListener("change", syncMk);
  form.cause_type.addEventListener("change", syncMk);
  syncMk();
  $$(".lf-cands [data-cand]").forEach(b => b.addEventListener("click", () => { form.equipment_id.value = b.dataset.cand; syncMk(); }));
  /* 品名を選んだらコードも入れる */
  const byName = new Map(lossMeta.products.map(p => [p.name, p.code]));
  form.product_name.addEventListener("change", () => { if (!form.product_code.value && byName.get(form.product_name.value)) form.product_code.value = byName.get(form.product_name.value); });
  form.waste_name.addEventListener("change", () => { if (!form.waste_code.value && byName.get(form.waste_name.value)) form.waste_code.value = byName.get(form.waste_name.value); });
  $("#lf-open-rec")?.addEventListener("click", () => openRecordForm(x.record_id));
  /* 入力途中の一時保存（このパソコンのブラウザに保存。保存・削除したら消す。閉じてもまた開けば戻せる） */
  const draftKey = LOSS_DRAFT_PREFIX + (id ? id : linkRec ? `new-rec${preset.record_id}` : "new");
  const draftSt = $("#lf-draft-st");
  const formValues = () => {
    const d = Object.fromEntries(new FormData(form));
    if (mk) d.make_record = mk.checked;
    return d;
  };
  let draftTimer = null;
  const saveDraft = () => {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      const at = new Date();
      try {
        localStorage.setItem(draftKey, JSON.stringify({ at: at.toISOString(), data: formValues() }));
        draftSt.textContent = `入力途中の内容をこのパソコンに一時保存しました（${at.toTimeString().slice(0, 5)}）`;
      } catch { draftSt.textContent = "一時保存できませんでした（ブラウザの設定を確認してください）"; }
    }, 400);
  };
  const dropDraft = () => { clearTimeout(draftTimer); try { localStorage.removeItem(draftKey); } catch { /* noop */ } };
  const draft = readLossDraft(draftKey);
  if (draft) {
    const box = document.createElement("div");
    box.className = "draft-bar";
    box.innerHTML = `<span>前回の入力途中の内容があります（${h(fmtDraftAt(draft.at))} に一時保存）</span>
      <button type="button" class="btn small primary" data-draft="restore">戻す</button><button type="button" class="btn small" data-draft="drop">破棄</button>`;
    $("#modal-body").prepend(box);
    box.addEventListener("click", ev => {
      const act = ev.target.closest("[data-draft]")?.dataset.draft;
      if (!act) return;
      if (act === "restore") {
        for (const [k, v] of Object.entries(draft.data)) {
          if (k === "make_record") { if (mk) { mk.checked = !!v; mk.dataset.touched = "1"; } continue; }
          if (form[k] && form[k].type !== "checkbox") form[k].value = v;
        }
        syncSpan(false); recalc(); recalcWaste(); syncMk(); syncPeople(false);
        draftSt.textContent = "一時保存した内容を戻しました";
      } else {
        dropDraft();
        draftSt.textContent = "";
      }
      box.remove();
    });
  }
  form.addEventListener("input", saveDraft);
  form.addEventListener("change", saveDraft);
  form.onsubmit = async e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    data.make_record = !!mk?.checked && !mk.closest("label").hidden;
    if (linkRec) data.record_id = preset.record_id;
    const err = $("#form-err");
    const missing = [["occurred_date", "製造日"], ["loss_type", "ロス分類"], ["cause_type", "ロス原因"]].filter(([k]) => !data[k]).map(([, l]) => l);
    if (missing.length) { err.textContent = `${missing.join("・")} は必須です`; err.hidden = false; return; }
    try {
      if (id) await api(`/losses/${id}`, { method: "PUT", body: data });
      else await api("/losses", { method: "POST", body: data });
      dropDraft();
      if (data.occurred_date && location.hash.startsWith("#/losses")) lossState.month = data.occurred_date.slice(0, 7);
      closeModal();
      toast(data.make_record ? "保存しました（作業記録も作りました）" : "保存しました");
      checkAutosaveLater();
      router();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };
  $("#lf-link")?.addEventListener("click", () => copyLink(`#/losses/${id}`, "このロスのリンク"));
  $("#lf-del")?.addEventListener("click", async () => {
    if (!confirm(`このロスを削除しますか？${x.record_id ? "\n（一緒に作った作業記録は設備の履歴として残ります）" : ""}`)) return;
    try { await api(`/losses/${id}`, { method: "DELETE" }); dropDraft(); closeModal(); toast("削除しました"); checkAutosaveLater(); router(); }
    catch (ex) { toast(ex.message); }
  });
}

/* 作業記録（不定期・停止15分以上）を保存したあと、ロス調査にも登録するか聞く */
const LOSS_SUGGEST_MIN = 15;
function suggestLoss(recId, d) {
  const eq = state.equipment.find(e => e.id == d.equipment_id);
  const letter = eq && (/^([A-D])(?![A-Za-z])/.exec(norm(eq.nickname || eq.name)) || [])[1];
  const preset = {
    record_id: recId, equipment_id: eq ? eq.id : null, equipment_text: eq ? eqTitle(eq) : "", occurred_date: d.done_date || state.meta.today,
    loss_type: "ライン停止", cause_type: "設備由来", line: letter ? `${letter}ライン` : "", stop_min: d.downtime_min,
    situation: d.reason, temp_action: d.content, perm_action: d.countermeasure, responsible: d.author,
  };
  openModal("ロス調査にも登録しますか？", `
    <p>停止 <strong>${h(d.downtime_min)}分</strong> のトラブルです。ロス調査シートは「原因を問わず15分以上のライン停止」を記載することになっています。</p>
    <p class="muted">設備・日付・停止時間・内容を入れた状態でロスの入力画面を開きます。配置人数・品名などを足して保存してください。</p>`, `
    <button type="button" class="btn" data-close>登録しない</button><button type="submit" class="btn primary">ロスに登録</button>`);
  $("#modal-form").onsubmit = e => { e.preventDefault(); openLossForm(null, preset); };
}

/* ================================================================ 稟議（稟議書関連書類。ルールは ringi.py、様式の印刷は /print/ringi） */
const ringiState = { tab: "list", status: "active", q: "" };
let ringiMeta = null;
async function loadRingiMeta(force) { if (force || !ringiMeta) ringiMeta = await api("/ringi/meta"); return ringiMeta; }
const RINGI_ST_CLASS = { 起案中: "unknown", 回議中: "soon", 再検討: "soon", 決裁済: "ok", 発注済: "ok", 検収完了: "none", 否認: "over", 取下げ: "none" };
const RINGI_ACTIVE = ["起案中", "回議中", "再検討", "決裁済", "発注済"];
const ringiBadge = s => `<span class="lv ${RINGI_ST_CLASS[s] || "unknown"}">${h(s || "起案中")}</span>`;
const ringiNoText = r => (r.ringi_no ? `稟第${r.ringi_no}号` : "");
const ringiNo = r => (r.ringi_no ? h(ringiNoText(r)) : `<span class="muted">番号なし</span>`);
const senYen = v => (v == null ? "" : `${Math.round(v / 1000).toLocaleString("ja-JP")}千円`);
const RINGI_NEED = { required: ["必要", "over"], conditional: ["機器・装置の場合必要", "soon"], optional: ["任意", "unknown"], none: ["不要", "none"], after: ["決裁後", "unknown"] };
function ringiApproval(amount, bt) {
  const lim = ringiMeta.approval_limits[bt];
  if (amount == null || !lim) return null;
  for (const [who, l] of lim) if (l == null || amount <= l) return who;
  return null;
}
const radioGroup = (name, opts, cur) => `<div class="radio-row">${opts.map(o => `<label class="check"><input type="radio" name="${name}" value="${h(o)}" ${o === cur ? "checked" : ""}> ${h(o)}</label>`).join("")}</div>`;

async function renderRingi(arg) {
  if (["list", "capex", "rules"].includes(arg)) { ringiState.tab = arg; arg = null; }
  await loadRingiMeta(true);
  if (arg && /^\d+$/.test(arg)) return renderRingiDetail(+arg);
  const tabs = [["list", "一覧"], ["capex", "投資区分の判定"], ["rules", "決まり・必要書類"]];
  view.innerHTML = `
    <div class="tabs-row">
      <nav class="tabs">${tabs.map(([k, l]) => `<a href="#/ringi/${k}" data-tab="${k}" class="${k === ringiState.tab ? "on" : ""}">${l}</a>`).join("")}</nav>
      <div class="tabs-actions">
        <button class="btn" id="rg-company" title="注文書・検収書類・契約書に入れる会社名・工場長・FAXなど">自社情報</button>
        <button class="btn" id="rg-blank" title="手書き用の白紙の様式">白紙の様式</button>
      </div>
    </div>
    ${ringiMeta.template_ok ? "" : `<p class="err">Excel 出力のひな形（templates/ringi_template.xlsx）がありません。python ringi.py --make-template で作ってください。</p>`}
    <div id="rg-body"></div>`;
  $("#rg-company").addEventListener("click", openRingiCompany);
  $("#rg-blank").addEventListener("click", () => openRingiOutput(null));
  const el = $("#rg-body");
  if (ringiState.tab === "capex") {
    el.innerHTML = `<div class="card"><div class="capex-text">${ringiMeta.capex_text.map(t => `<p>${h(t)}</p>`).join("")}</div><div id="capex-box"></div></div>`;
    drawCapex($("#capex-box"), { amount: null });
  } else if (ringiState.tab === "rules") drawRingiRules(el);
  else await drawRingiList(el);
}

async function drawRingiList(el) {
  const st = ringiState.status;
  const statusQ = st === "active" ? RINGI_ACTIVE.join(",") : st === "open" ? ringiMeta.open_statuses.join(",") : st;
  const list = await api(`/ringi${statusQ ? `?status=${encodeURIComponent(statusQ)}` : ""}` + areaQS(statusQ ? "&" : "?"));
  const statusOpts = [["active", "進行中（検収完了・否認・取下げ以外）"], ["open", "決裁待ち"], ["", "すべて"], ...ringiMeta.statuses.map(s => [s, s])];
  el.innerHTML = `
    <div class="toolbar">
      <label class="filters" style="margin:0">状態 <select id="rg-status">${statusOpts.map(([v, l]) => `<option value="${h(v)}" ${v === st ? "selected" : ""}>${h(l)}</option>`).join("")}</select></label>
      <div class="search"><span>🔍</span><input id="rg-q" type="search" placeholder="件名・稟議番号・相手先・概要・設備で絞り込み" value="${h(ringiState.q)}"></div>
      <a class="btn" id="rg-ledger" download>一覧をExcel</a>
      <button class="btn primary lg" id="rg-new">稟議を起案</button>
    </div>
    <div class="grid kpi" id="rg-kpi"></div>
    <div id="rg-table"></div>`;
  const draw = () => {
    const words = norm(ringiState.q).toLowerCase().split(/\s+/).filter(Boolean);
    const hit = list.filter(r => !words.length || (t => words.every(w => t.includes(w)))(norm([r.ringi_no, r.title, r.vendor, r.summary, r.purpose, r.dept,
      ...r.equipment.map(e => `${e.code || ""} ${e.name}`)].filter(Boolean).join(" ")).toLowerCase()));
    const open = hit.filter(r => ringiMeta.open_statuses.includes(r.status));
    const after = hit.filter(r => ["決裁済", "発注済"].includes(r.status));
    $("#rg-kpi").innerHTML = `
      <div class="kpi-tile"><div class="kpi-label">表示中</div><div class="kpi-value">${hit.length}<small>件</small></div></div>
      <div class="kpi-tile"><div class="kpi-label">決裁待ち</div><div class="kpi-value">${open.length}<small>件</small></div></div>
      <div class="kpi-tile"><div class="kpi-label">発注・検収待ち</div><div class="kpi-value">${after.length}<small>件</small></div></div>
      <div class="kpi-tile"><div class="kpi-label">投資金額の合計</div><div class="kpi-value">${fmtNum(Math.round(sum(hit, "amount") / 1000))}<small>千円</small></div></div>`;
    $("#rg-table").innerHTML = hit.length ? `<div class="table-wrap"><table class="list responsive"><thead><tr>
        <th>稟議番号</th><th>起案日</th><th>件名</th><th class="num">投資金額</th><th>決裁区分</th><th>相手先</th><th>状態</th>
      </tr></thead><tbody>${hit.map(r => `
        <tr data-ringi="${r.id}">
          <td class="nowrap" data-label="稟議番号">${ringiNo(r)}${r.dept_code ? `<div class="muted small">${h(r.dept_code)}</div>` : ""}</td>
          <td class="nowrap" data-label="起案日">${fmtDate(r.drafted_on)}</td>
          <td data-label="件名"><strong>${h(r.title)}</strong>${r.disposal ? ' <span class="lv unknown">除却</span>' : ""}
            <div class="muted small">${[r.purpose, r.invest_class, ...r.equipment.map(e => [e.code, e.name].filter(Boolean).join(" "))].filter(Boolean).map(h).join("・")}</div></td>
          <td class="num nowrap" data-label="投資金額">${senYen(r.amount)}<div class="muted small">${h(r.budget_type || "")}</div></td>
          <td class="nowrap" data-label="決裁区分">${h(r.approval_level || "")}</td>
          <td data-label="相手先">${h(r.vendor || "")}</td>
          <td class="nowrap" data-label="状態">${ringiBadge(r.status)}${r.decided_on ? `<div class="muted small">決裁 ${fmtDate(r.decided_on)}</div>` : ""}</td>
        </tr>`).join("")}</tbody></table></div>` : `<p class="empty">${list.length ? "該当する稟議はありません" : "稟議はまだありません。「稟議を起案」から作れます"}</p>`;
    $$("#rg-table [data-ringi]").forEach(tr => tr.addEventListener("click", () => (location.hash = `#/ringi/${tr.dataset.ringi}`)));
  };
  $("#rg-status").addEventListener("change", e => { ringiState.status = e.target.value; drawRingiList(el); });
  let timer;
  $("#rg-q").addEventListener("input", e => { clearTimeout(timer); timer = setTimeout(() => { ringiState.q = e.target.value; draw(); }, 200); });
  $("#rg-ledger").href = `/api/ringi/export.xlsx${statusQ ? `?status=${encodeURIComponent(statusQ)}` : ""}` + areaQS(statusQ ? "&" : "?");
  $("#rg-new").addEventListener("click", () => openRingiForm(null));
  draw();
}

/* 稟議 1 件の画面（書類の一覧・判定・設備・添付・進み具合） */
async function renderRingiDetail(id) {
  const [r] = await Promise.all([api(`/ringi/${id}`), loadEquipment()]);
  $("#page-title").textContent = r.title || "稟議";
  const docsData = r.docs || {};
  const filled = k => k === "ringi" || k === "contract_ringi" || Object.values(docsData[k] || {}).some(v => (Array.isArray(v) ? v.some(x => x && (typeof x !== "object" || Object.values(x).some(Boolean))) : v));
  const fileCount = kind => r.files.filter(f => f.kind === kind).length;
  const docRow = d => {
    const [needLabel, cls] = RINGI_NEED[d.need] || ["", "unknown"];
    const isFile = d.file;
    const status = isFile ? (fileCount(d.key) ? `<span class="lv ok">添付 ${fileCount(d.key)}件</span>` : d.need === "required" ? `<span class="muted">未添付</span>` : "")
      : d.key === "ringi" || d.key === "contract_ringi" ? `<span class="muted small">稟議の内容から作ります</span>` : filled(d.key) ? `<span class="lv ok">入力あり</span>` : `<span class="muted small">未入力（稟議の内容で作ります）</span>`;
    const btns = isFile ? `<button class="btn small" data-attach="${h(d.key)}">添付</button>`
      : `<button class="btn small" data-doc="${d.key}">入力</button> <button class="btn small" data-print="${d.key}">印刷</button>`;
    return `<tr class="${d.need === "none" ? "rg-off" : ""}"><td data-label="書類"><strong>${h(d.label)}</strong>${d.reason && d.need !== "none" ? `<div class="muted small">${h(d.reason)}</div>` : ""}</td>
      <td data-label="要否"><span class="lv ${cls}">${needLabel}</span></td><td data-label="状況">${status}</td><td class="nowrap">${btns}</td></tr>`;
  };
  const route = r.route ? ringiMeta.flow[r.route] : null;
  const nextSteps = {
    起案中: [["circulate", "回議に回した", "primary"]],
    回議中: [["decide", "決裁を記録", "primary"], ["rethink", "再検討に戻す", ""]],
    再検討: [["circulate", "回議に回し直した", "primary"]],
    決裁済: [["order", "発注を記録", "primary"]],
    発注済: [["complete", "検収完了を記録", "primary"]],
  }[r.status] || [];
  const items = r.items.length ? `<div class="table-wrap"><table class="list plain"><thead><tr><th>摘要</th><th class="num">数量</th><th class="num">単価</th><th class="num">金額</th></tr></thead><tbody>
      ${r.items.map(i => `<tr><td>${h(i.desc || "")}</td><td class="num">${i.qty != null ? fmtNum(i.qty) + h(i.unit || "") : ""}</td><td class="num">${i.unit_price != null ? fmtNum(i.unit_price) : ""}</td><td class="num">${i.amount != null ? fmtNum(i.amount) : ""}</td></tr>`).join("")}
      ${r.discount ? `<tr><td colspan="3" class="num">〔値引き〕</td><td class="num">−${fmtNum(r.discount)}</td></tr>` : ""}
      <tr class="ls-total"><td colspan="3" class="num"><strong>合計（税抜）</strong></td><td class="num"><strong>${fmtNum(r.amount)}円</strong></td></tr></tbody></table></div>` : `<p class="muted">明細なし</p>`;
  const dd = (label, v) => `<dt>${label}</dt><dd>${v || '<span class="muted">—</span>'}</dd>`;
  view.innerHTML = `
    <div class="eq-nav"><a class="back" href="#/ringi">← 稟議一覧へ戻る</a></div>
    <div class="card rg-head">
      <div class="rg-head-main">
        <div class="muted small">${h(r.dept_code ? `（${r.dept_code}）` : "")}${ringiNo(r)}　起案 ${fmtDate(r.drafted_on) || "—"}${r.author ? `・${h(r.author)}` : ""}</div>
        <h2>${h(r.title)} ${r.disposal ? '<span class="lv unknown">除却</span>' : ""}</h2>
        <div>${ringiBadge(r.status)} <span class="muted">${h(r.purpose || "目的未選択")}・${senYen(r.amount) || "金額未入力"}・決裁区分 <strong>${h(r.approval_level || "—")}</strong></span></div>
      </div>
      <div class="rg-head-actions">
        ${nextSteps.map(([k, l, c]) => `<button class="btn ${c}" data-step="${k}">${l}</button>`).join("")}
        <button class="btn" id="rg-edit">稟議書を編集</button>
        <button class="btn" id="rg-out">印刷・Excel</button>
      </div>
    </div>
    ${r.warnings.length ? `<div class="rg-warn">${r.warnings.map(([lv, t]) => `<p class="${lv}">${lv === "warn" ? "⚠" : "ℹ"} ${h(t)}</p>`).join("")}</div>` : ""}
    <div class="section-title"><h2>書類</h2><span class="muted small">提出資料チェックシート（目的「${h(r.purpose || "未選択")}」）と契約書の条件から判定</span></div>
    <div class="table-wrap"><table class="list responsive plain rg-docs"><thead><tr><th>書類</th><th>要否</th><th>状況</th><th></th></tr></thead>
      <tbody>${r.required_docs.map(docRow).join("")}</tbody></table></div>
    <div class="grid cols-2" style="margin-top:14px">
      <div class="card"><h3>稟議書の内容</h3><dl class="info">
        ${dd("起案部署", h([r.dept, r.plant ? `${r.plant}工場` : ""].filter(Boolean).join(" ／ ")))}
        ${dd("予算", h([r.budget_type, r.budget_type === "予算内" && r.budget_month ? fmtMonth(r.budget_month) : "", r.budget_type === "予算内" && r.budget_amount ? `${fmtNum(r.budget_amount)}千円` : ""].filter(Boolean).join("　")))}
        ${dd("投資区分", h(r.invest_class || "") + (r.capex?.result ? ` <span class="muted small">（判定: ${h(r.capex.result)}）</span>` : ""))}
        ${dd("相手先", h(r.vendor || ""))}
        ${dd("納入日・検収予定", h([fmtDate(r.delivery_date), r.acceptance_month ? `検収 ${fmtMonth(r.acceptance_month)}` : ""].filter(Boolean).join("　")))}
        ${dd("支払条件", h([r.payment, r.payment_note].filter(Boolean).join("　")))}
        ${dd("契約書", h([r.contract_required, r.contract_required === "要" ? [r.machine_contract ? "機械製造" : "", r.nda_required ? "秘密保持" : ""].filter(Boolean).join("・") : ""].filter(Boolean).join("　")) + (r.contract_suggest && r.contract_required !== "要" ? ' <span class="lv soon">要の可能性</span>' : ""))}
        ${dd("実施後の報告", h(r.report_required || ""))}
        ${dd("概要", `<span class="pre">${h(r.summary || "")}</span>`)}
        ${dd("回議部署", h(r.circulation.map(c => [c.dept, c.date ? fmtDate(c.date).slice(5) : ""].filter(Boolean).join(" ")).join("、")))}
        ${dd("決裁", h([fmtDate(r.decided_on), r.decision_no ? `決裁番号 ${r.decision_no}` : "", r.decision_result].filter(Boolean).join("　")))}
        ${dd("総務登録№", h([r.registration_no, fmtDate(r.registered_on)].filter(Boolean).join("　")))}
        ${r.note ? dd("メモ", `<span class="pre">${h(r.note)}</span>`) : ""}
      </dl></div>
      <div class="card"><h3>決裁区分・回付の流れ</h3>
        <p style="font-size:20px;margin:4px 0"><strong>${h(r.approval_level || "—")}</strong> <span class="muted small">${h(r.budget_type || "予算内外未選択")}・${senYen(r.amount) || "金額未入力"}</span></p>
        <p class="muted small">決裁上申の不要欄（／）：${h(r.skip_stamps_effective.map(k => (ringiMeta.stamps.find(s => s[0] === k) || [k, k])[1]).join("・") || "なし")}</p>
        ${route ? `<p class="muted small" style="margin-top:10px">一般稟議フロー（${r.route === 1 ? "1）予算内100万円以下" : "2）予算内100万円超・予算外20万円超"}</p>
          <ol class="rg-flow">${route.map(([who, what]) => `<li><strong>${h(who)}</strong>${what ? `<span class="muted small">　${h(what)}</span>` : ""}</li>`).join("")}</ol>`
          : `<p class="muted">予算内外と金額を入れると回付の流れが出ます</p>`}
      </div>
    </div>
    <div class="section-title"><h2>明細</h2></div>${items}
    <div class="section-title"><h2>設備（${r.equipment.length}台）</h2><span class="muted small">検収完了にすると、設備ごとに作業記録（工事）を作ります</span></div>
    ${r.equipment.length ? `<div class="rg-eqs">${r.equipment.map(e => `<div class="rg-eq"><a href="#/equipment/${e.id}">${h([e.code, e.name].filter(Boolean).join(" "))}</a> <span class="muted small">${h(e.area || "")}</span>
        ${e.record_id ? `<button class="btn small" data-record="${e.record_id}">作業記録</button>` : ""}</div>`).join("")}</div>` : `<p class="muted">紐づけた設備はありません（「稟議書を編集」で選べます）</p>`}
    <div class="section-title"><h2>添付（見積書・図面など ${r.files.length}件）</h2>
      <div><select id="rg-file-kind">${ringiMeta.file_kinds.map(k => `<option>${h(k)}</option>`).join("")}</select> <button class="btn small" id="rg-file-add">ファイルを追加</button></div></div>
    ${r.files.length ? `<div class="rf-list">${r.files.map(f => fileChip(`［${f.kind || "その他"}］${f.name}`, f.size, `/record-files/${f.file}`, `data-rgf="${f.id}"`)).join("")}</div>` : `<p class="muted">PDF・写真を添付できます（1ファイル30MBまで）</p>`}
    <div style="margin-top:24px"><button class="btn danger" id="rg-del">この稟議を削除</button></div>`;
  $("#rg-edit").addEventListener("click", () => openRingiForm(r));
  $("#rg-out").addEventListener("click", () => openRingiOutput(r));
  $$("[data-step]").forEach(b => b.addEventListener("click", () => openRingiStep(r, b.dataset.step)));
  $$("[data-doc]").forEach(b => b.addEventListener("click", () => (["ringi", "contract_ringi"].includes(b.dataset.doc) ? openRingiForm(r) : openRingiDoc(r, b.dataset.doc))));
  $$("[data-print]").forEach(b => b.addEventListener("click", () => window.open(`/print/ringi/${r.id}?docs=${b.dataset.print}`, "_blank")));
  const upload = kind => {
    const inp = document.createElement("input");
    inp.type = "file"; inp.multiple = true;
    inp.accept = "application/pdf,.pdf,image/jpeg,.jpg,.jpeg,image/png,.png";
    inp.onchange = async () => {
      const fd = new FormData();
      [...inp.files].forEach(f => fd.append("file", f));
      fd.append("kind", kind);
      try { await api(`/ringi/${r.id}/files`, { method: "POST", body: fd }); toast("添付しました"); router(); } catch (ex) { toast(ex.message); }
    };
    inp.click();
  };
  $$("[data-attach]").forEach(b => b.addEventListener("click", () => upload(b.dataset.attach)));
  $("#rg-file-add").addEventListener("click", () => upload($("#rg-file-kind").value));
  $$("[data-rgf]").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("この添付ファイルを外しますか？")) return;
    try { await api(`/ringi-files/${b.dataset.rgf}`, { method: "DELETE" }); router(); } catch (ex) { toast(ex.message); }
  }));
  $("#rg-del").addEventListener("click", async () => {
    if (!confirm(`この稟議を削除しますか？${r.equipment.some(e => e.record_id) ? "\n（作った作業記録は設備の履歴として残ります）" : ""}`)) return;
    try { await api(`/ringi/${r.id}`, { method: "DELETE" }); toast("削除しました"); location.hash = "#/ringi"; } catch (ex) { toast(ex.message); }
  });
  bindRowClicks();
}

/* 稟議書（一般稟議書・契約稟議書の項目）の入力。r が null なら起案。preset は設備の画面から開いたときなど */
async function openRingiForm(r, preset = {}) {
  await Promise.all([loadRingiMeta(), loadEquipment()]);
  const m = ringiMeta;
  const x = r ? structuredClone(r) : {
    status: "起案中", drafted_on: state.meta.today, plant: m.company.plant, report_required: "不要", budget_type: "予算内",
    contract_required: "不要", machine_contract: 1, attachments: "有", items: [{}, {}], circulation: [], equipment: [], ...preset,
  };
  if (!x.items.length) x.items = [{}];
  const eqIds = new Set((x.equipment || []).map(e => e.id).concat(preset.equipment_ids || []));
  let stampsTouched = x.skip_stamps != null;
  let capex = x.capex || null;
  const txt = (name, label, attrs = "") => `<label class="field"><span>${label}</span><input name="${name}" value="${h(x[name] ?? "")}" ${attrs}></label>`;
  const sel = (name, label, vals, blank = "—") => `<label class="field"><span>${label}</span><select name="${name}"><option value="">${blank}</option>${optList(vals, x[name])}</select></label>`;
  const dl = (id, vals) => `<datalist id="${id}">${vals.map(v => `<option value="${h(v)}">`).join("")}</datalist>`;
  const circ = [...x.circulation, {}, {}, {}].slice(0, 3);
  openModal(r ? `稟議書の編集（${ringiNoText(r) || r.title}）` : "稟議を起案", `
    <div class="form-grid">
      <h3 class="form-sec full">起案</h3>
      <div class="form-grid three full">
        ${txt("dept_code", "起案部署番号", 'list="rg-dl-code" placeholder="（　）稟第…の（　）"')}${txt("ringi_no", "稟議番号（稟第 ○－○ 号）", 'placeholder="7-12"')}
        <label class="field"><span>起案年月日</span><input type="date" name="drafted_on" value="${h(x.drafted_on || "")}"></label>
        ${txt("plant", "工場（○○工場）", 'list="rg-dl-plant"')}${txt("dept", "起案部署名", 'list="rg-dl-dept"')}
        ${sel("status", "状態", m.statuses, "起案中")}
      </div>
      <label class="field full"><span>件名<em class="req">*</em></span><input name="title" value="${h(x.title || "")}" required></label>
      <div class="field"><span>１．目的</span>${radioGroup("purpose", m.purposes, x.purpose)}<span class="hint" id="rf-purpose-note"></span></div>
      <div class="field"><span>実施後の報告</span>${radioGroup("report_required", ["要", "不要"], x.report_required)}
        <label class="check" style="margin-top:6px"><input type="checkbox" name="disposal" ${x.disposal ? "checked" : ""}> 除却稟議（一般稟議書【除却】）</label></div>
      <label class="field full"><span>２．概要 <em class="hint" style="font-weight:400">（様式は 3 行。長いときは目論見書・添付に）</em></span><textarea name="summary" rows="3">${h(x.summary || "")}</textarea></label>

      <h3 class="form-sec full">予算・金額</h3>
      <div class="field"><span>予算内・予算外</span>${radioGroup("budget_type", ["予算内", "予算外"], x.budget_type)}</div>
      <div class="form-grid full" style="grid-column:auto">
        <label class="field"><span>予算月（予算内）</span><input type="month" name="budget_month" value="${h(x.budget_month || "")}"></label>
        <label class="field"><span>予算金額（千円）</span><input type="number" name="budget_amount" min="0" value="${h(x.budget_amount ?? "")}" inputmode="numeric"></label>
      </div>
      <div class="field full"><span>明細（摘要・数量・単価・金額。税抜。数量×単価で金額を出します）</span>
        <div class="table-wrap"><table class="rg-items"><thead><tr><th>摘要</th><th style="width:80px">数量</th><th style="width:60px">単位</th><th style="width:120px">単価(円)</th><th style="width:130px">金額(円)</th><th style="width:34px"></th></tr></thead><tbody id="rg-items"></tbody></table></div>
        <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-top:6px"><button type="button" class="btn small" id="rg-item-add">行を追加</button>
          <label class="nowrap">値引き(円) <input type="number" name="discount" min="0" value="${h(x.discount ?? "")}" style="width:120px" inputmode="numeric"></label>
          <span>合計 <strong id="rg-total">—</strong></span><span>決裁区分 <strong id="rg-level">—</strong></span></div>
        <span class="hint">様式の明細は 4 行です。5 行以上は印刷で「その他 ○件（明細は見積書のとおり）」にまとめます</span></div>
      <div class="field"><span>５．投資区分</span>${radioGroup("invest_class", m.invest_classes, x.invest_class)}</div>
      <div class="field"><span>支払条件</span>${radioGroup("payment", m.payments, x.payment)}<input name="payment_note" value="${h(x.payment_note || "")}" placeholder="支払いの詳細（任意）" style="margin-top:6px"></div>
      <details class="full rg-capex-det"><summary>資本的支出か修繕費か判定する（経理部「資本的支出と修繕費の区分」のフロー）</summary><div id="rg-capex"></div></details>

      <h3 class="form-sec full">相手先・納期</h3>
      ${txt("vendor", "４．相手先", 'list="rg-dl-vendor"')}
      <label class="field"><span>６．納入日（納期）</span><input type="date" name="delivery_date" value="${h(x.delivery_date || "")}"></label>
      <label class="field"><span>７．検収予定月</span><input type="month" name="acceptance_month" value="${h(x.acceptance_month || "")}"></label>

      <h3 class="form-sec full">契約書</h3>
      <div class="field"><span>契約書</span>${radioGroup("contract_required", ["要", "不要"], x.contract_required)}<span class="hint" id="rg-contract-hint"></span></div>
      <div class="field"><span>条件</span>
        <label class="check"><input type="checkbox" name="custom_spec" ${x.custom_spec ? "checked" : ""}> 特注仕様・開発機</label>
        <label class="check"><input type="checkbox" name="machine_contract" ${x.machine_contract ? "checked" : ""}> 機械製造契約書を作る</label>
        <label class="check"><input type="checkbox" name="nda_required" ${x.nda_required ? "checked" : ""}> 秘密保持契約書を作る（新規契約で特注・開発機、図面・処方・能力等の社内機密）</label></div>

      <h3 class="form-sec full">設備 <em class="hint" style="font-weight:400">（検収完了にすると設備ごとに作業記録を作ります）</em></h3>
      <div class="field full"><div class="rg-eq-chips" id="rg-eq-chips"></div>
        <select id="rg-eq-add"><option value="">設備を追加…</option>${equipmentOptions(e => e.status !== "廃止", null)}</select></div>

      <h3 class="form-sec full">押印・回議</h3>
      <div class="field full"><span>決裁上申の不要欄（／を付ける欄）<em class="hint" style="font-weight:400" id="rg-stamp-hint"></em></span>
        <div class="radio-row">${m.stamps.map(([k, l]) => `<label class="check"><input type="checkbox" name="stamp_${k}"> ${h(l)}</label>`).join("")}
          <button type="button" class="btn small" id="rg-stamp-reset">決裁区分に合わせる</button></div></div>
      ${circ.map((c, i) => `<label class="field"><span>回議部署 ${i + 1}</span><input name="circ_dept_${i}" value="${h(c.dept || "")}" list="rg-dl-circ"></label>
        <label class="field"><span>押印の月日</span><input type="date" name="circ_date_${i}" value="${h(c.date || "")}"></label>`).join("")}
      <label class="field full"><span>意見</span><textarea name="opinion" rows="2">${h(x.opinion || "")}</textarea></label>
      <div class="field"><span>添付書類</span>${radioGroup("attachments", ["有", "無"], x.attachments)}</div>
      <label class="field"><span>添付の枚数</span><input type="number" name="attach_pages" min="0" value="${h(x.attach_pages ?? "")}" inputmode="numeric"></label>

      <h3 class="form-sec full">決裁</h3>
      <div class="form-grid three full">
        <label class="field"><span>決裁年月日</span><input type="date" name="decided_on" value="${h(x.decided_on || "")}"></label>
        ${txt("decision_no", "決裁番号")}${sel("decision_result", "決裁内容", m.decisions)}
        ${txt("registration_no", "総務部 登録№")}<label class="field"><span>登録日</span><input type="date" name="registered_on" value="${h(x.registered_on || "")}"></label>
      </div>
      <label class="field full"><span>メモ（書類には出ません）</span><textarea name="note" rows="2">${h(x.note || "")}</textarea></label>
    </div>
    ${dl("rg-dl-code", m.dept_codes)}${dl("rg-dl-plant", m.plants)}${dl("rg-dl-dept", m.depts)}${dl("rg-dl-vendor", m.vendors)}${dl("rg-dl-circ", m.circ_depts)}
    <p class="err" id="form-err" hidden></p>`, `
    <button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">保存</button>`);
  modal.classList.add("wide");
  const form = $("#modal-form");
  const radio = n => form.querySelector(`input[name="${n}"]:checked`)?.value || "";
  /* 明細 */
  const items = x.items.map(i => ({ ...i }));
  const numOf = v => (v === "" || v == null || isNaN(+String(v).replace(/,/g, "")) ? null : +String(v).replace(/,/g, ""));
  const itemAmount = i => (numOf(i.qty) != null && numOf(i.unit_price) != null ? Math.round(numOf(i.qty) * numOf(i.unit_price)) : numOf(i.amount));
  const total = () => { const has = items.some(i => itemAmount(i) != null) || numOf(form.elements.discount.value); return has ? items.reduce((a, i) => a + (itemAmount(i) || 0), 0) - (numOf(form.elements.discount.value) || 0) : null; };
  const drawItems = () => {
    $("#rg-items").innerHTML = items.map((i, n) => `<tr data-i="${n}">
      <td><input data-k="desc" value="${h(i.desc ?? "")}"></td><td><input data-k="qty" value="${h(i.qty ?? "")}" inputmode="decimal"></td>
      <td><input data-k="unit" value="${h(i.unit ?? "")}" placeholder="台"></td><td><input data-k="unit_price" value="${h(i.unit_price ?? "")}" inputmode="numeric"></td>
      <td><input data-k="amount" value="${h(itemAmount(i) ?? "")}" inputmode="numeric" ${numOf(i.qty) != null && numOf(i.unit_price) != null ? "readonly" : ""}></td>
      <td><button type="button" class="btn small" data-del="${n}" aria-label="行を削除">✕</button></td></tr>`).join("");
    $$("#rg-items input").forEach(inp => inp.addEventListener("input", () => {
      const tr = inp.closest("tr"), it = items[+tr.dataset.i];
      it[inp.dataset.k] = inp.value;
      const amt = $('[data-k="amount"]', tr);
      const auto = numOf(it.qty) != null && numOf(it.unit_price) != null;
      amt.readOnly = auto;
      if (auto) { it.amount = itemAmount(it); amt.value = it.amount; }
      recalc();
    }));
    $$("#rg-items [data-del]").forEach(b => b.addEventListener("click", () => { items.splice(+b.dataset.del, 1); if (!items.length) items.push({}); drawItems(); recalc(); }));
  };
  /* 決裁区分・契約書の目安・押印欄 */
  const stampBoxes = () => m.stamps.map(([k]) => form.elements[`stamp_${k}`]);
  const setStamps = keys => stampBoxes().forEach(b => (b.checked = keys.includes(b.name.slice(6))));
  const recalc = () => {
    const t = total(), lv = ringiApproval(t, radio("budget_type"));
    $("#rg-total").textContent = t == null ? "—" : `${fmtNum(t)}円（${senYen(t)}）`;
    $("#rg-level").textContent = lv || "—";
    $("#rg-stamp-hint").textContent = lv ? `　決裁区分「${lv}」の初期値: ${(m.default_skip[lv] || []).map(k => m.stamps.find(s => s[0] === k)[1]).join("・") || "なし"}` : "";
    if (!stampsTouched) setStamps(m.default_skip[lv] || ["shacho", "blank", "senmu"]);
    const need = form.elements.custom_spec.checked || (t != null && t >= 5000000);
    $("#rg-contract-hint").textContent = need ? "特注仕様・開発機、又は500万円以上なので機械製造契約書が必要です" : "";
    $("#rf-purpose-note").textContent = m.purpose_note[radio("purpose")] || "";
    if (capexCtl) capexCtl.setAmount(t);
  };
  /* 設備 */
  const drawEq = () => {
    $("#rg-eq-chips").innerHTML = [...eqIds].map(id => { const e = state.equipment.find(q => q.id == id); return e ? `<span class="chip">${h([e.code, eqTitle(e)].filter(Boolean).join(" "))} <button type="button" data-rmeq="${id}" aria-label="外す">✕</button></span>` : ""; }).join("") || `<span class="hint">なし</span>`;
    $$("#rg-eq-chips [data-rmeq]").forEach(b => b.addEventListener("click", () => { eqIds.delete(+b.dataset.rmeq); drawEq(); }));
  };
  $("#rg-eq-add").addEventListener("change", e => { if (e.target.value) { eqIds.add(+e.target.value); e.target.value = ""; drawEq(); } });
  stampBoxes().forEach(b => b.addEventListener("change", () => (stampsTouched = true)));
  $("#rg-stamp-reset").addEventListener("click", () => { stampsTouched = false; recalc(); });
  if (stampsTouched) setStamps(x.skip_stamps);
  $("#rg-item-add").addEventListener("click", () => { items.push({}); drawItems(); });
  form.elements.discount.addEventListener("input", recalc);
  $$('input[name="budget_type"], input[name="purpose"]', form).forEach(i => i.addEventListener("change", recalc));
  form.elements.custom_spec.addEventListener("change", recalc);
  const capexCtl = drawCapex($("#rg-capex"), { amount: total(), answers: capex?.answers || {}, onPick: res => {
    capex = res;
    const cls = res.result === "資本的支出" ? "固定資産" : "修繕費";
    const inp = form.querySelector(`input[name="invest_class"][value="${cls}"]`);
    if (inp) inp.checked = true;
    toast(`投資区分を「${cls}」にしました`);
  } });
  drawItems(); drawEq(); recalc();
  form.onsubmit = async e => {
    e.preventDefault();
    const err = $("#form-err");
    const fd = Object.fromEntries(new FormData(form));
    if (!fd.title?.trim()) { err.textContent = "件名は必須です"; err.hidden = false; form.elements.title.focus(); return; }
    const data = {};
    ["dept_code", "ringi_no", "drafted_on", "plant", "dept", "status", "title", "summary", "budget_month", "budget_amount", "discount",
      "payment_note", "vendor", "delivery_date", "acceptance_month", "opinion", "attach_pages", "decided_on", "decision_no", "decision_result",
      "registration_no", "registered_on", "note"].forEach(k => (data[k] = fd[k] ?? ""));
    ["purpose", "report_required", "budget_type", "invest_class", "payment", "contract_required", "attachments"].forEach(k => (data[k] = radio(k)));
    ["disposal", "custom_spec", "machine_contract", "nda_required"].forEach(k => (data[k] = form.elements[k].checked ? 1 : 0));
    data.status ||= "起案中";
    data.items = items.map(i => ({ ...i, amount: itemAmount(i) }));
    data.circulation = [0, 1, 2].map(i => ({ dept: fd[`circ_dept_${i}`], date: fd[`circ_date_${i}`] }));
    data.skip_stamps = stampsTouched ? stampBoxes().filter(b => b.checked).map(b => b.name.slice(6)) : null;
    data.capex = capex;
    data.equipment_ids = [...eqIds];
    try {
      if (r) {
        const res = await api(`/ringi/${r.id}`, { method: "PUT", body: data });
        closeModal(); toast(res.records_made ? `保存しました（作業記録を ${res.records_made} 件作りました）` : "保存しました"); router();
      } else {
        const res = await api("/ringi", { method: "POST", body: data });
        closeModal(); toast("起案しました。書類の「入力」「印刷」から作れます"); location.hash = `#/ringi/${res.id}`;
      }
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };
}

/* 書類ごとの追加項目（空欄は稟議書の内容・自社情報を使う） */
const RINGI_DOC_FIELDS = {
  mokuromi: [["created_on", "作成日（空欄なら起案日）", "date"], ["author", "作成者（空欄なら起案者）"], ["env_kind", "環境の種類（目的が「環境」のとき）", "select", ["作業環境", "地球環境"]],
    ["current", "２．現状と概要（空欄なら稟議書の概要）", "textarea", 4], ["effect", "３．目論見（効果）", "textarea", 8],
    ["invest_item", "６．投資科目（空欄なら投資区分）", "select", ["固定資産", "修繕費", "消耗品", "経費", "その他"]], ["schedule", "７．納期、工期（空欄なら納入日）"], ["other", "９．その他", "textarea", 2]],
  env: [["target", "対象物（空欄なら件名）"], ["maker", "メーカー、能力等"], ["place", "設置場所"],
    ["q1", "1　省エネ、省資源、廃棄物抑制に有効", "check", ["省エネ", "省資源", "廃棄物"]], ["q2", "2　近隣住環境への影響はないか？", "check", ["騒音", "臭気", "該当無し"]],
    ["q3", "3　法規制等の確認（届出、有資格者、教育訓練は必要か？）", "select", ["該当無し", "該当"]],
    ["q4", "4　異常時、緊急時に重大な環境影響（汚染、火災など）が発生しないか", "select", ["しない", "する"]],
    ["q5", "5　使用した際、廃棄物に大きな変化はないか", "select", ["しない", "する"]], ["q6", "6　定期的に監視測定が新たに必要になるか", "select", ["しない", "する"]],
    ["q7", "7　工事の際に、汚染や騒音の発生はないか", "select", ["なし", "あり"]], ["q8", "8　設備を廃棄する際、油やガスの抜き取りなどが必要か", "select", ["なし", "あり"]],
    ["q9", "9　新たな廃棄物処理業者の契約が必要か", "select", ["なし", "あり"]], ["significant", "評価結果：著しい環境側面の登録が", "select", ["必要", "不要"]],
    ["instruction", "対応指示 等", "textarea", 3]],
  acceptance: [["issued_on", "日付（甲の記名の日付）", "date"], ["delivery_month", "納入予定年月（空欄なら納入日）", "month"],
    ["completion_month", "検収完了予定年月（空欄なら検収予定月）", "month"], ["attend", "検収立ち会い", "select", ["要", "不要"]]],
  order: [["ordered_on", "注文日", "date"], ["estimate_date", "御見積書の日付", "date"], ["estimate_no", "見積NO."], ["delivery_month", "納品期日（空欄なら納入日）", "month"],
    ["place", "納入場所（○○工場の○○。空欄なら工場名）"], ["staff", "担当者名（空欄なら起案者）"], ["rep", "代表者名（空欄なら自社情報）"],
    ["terms", "支払条件（1 行ずつ。空欄なら自社情報）", "textarea", 3]],
  completion: [["issued_on", "日付", "date"], ["delivered_on", "納入年月日（空欄なら納入日）", "date"], ["completed_on", "検収完了日", "date"],
    ["attendee1", "検収立会い者　甲"], ["attendee2", "検収立会い者　甲（2 人目）"], ["vendor_attendee", "検収立会い者　乙"], ["receiver", "取扱仕様書受領者　甲"],
    ["rows", "項目・計画・実績・差異（5 行まで）", "rows"]],
  contract: [["machine", "本機械（空欄なら件名）"], ["price", "売買価格（円。空欄なら投資金額）", "number"], ["contract_date", "契約日", "date"],
    ["court", "管轄裁判所（空欄なら自社情報）"], ["a_address", "甲 住所（空欄なら自社情報）"], ["a_company", "甲 会社名（空欄なら自社情報）"],
    ["a_rep", "甲 代表者名（生産本部長。空欄なら自社情報）"], ["b_address", "乙 住所"], ["b_company", "乙 会社名（空欄なら相手先）"], ["b_rep", "乙 代表者名"]],
  nda: [["subject", "委託した「○○」の製作（空欄なら件名）"], ["drawing", "添付図面"], ["drawing_nos", "図番（4 つまで）", "list4"],
    ["contract_date", "契約日（空欄なら機械製造契約書と同じ）", "date"]],
};
function openRingiDoc(r, key) {
  const v = structuredClone((r.docs || {})[key] || {});
  const fields = RINGI_DOC_FIELDS[key];
  const field = ([k, label, type = "text", opt]) => {
    if (type === "textarea") return `<label class="field full"><span>${h(label)}</span><textarea name="${k}" rows="${opt}">${h(v[k] || "")}</textarea></label>`;
    if (type === "select") return `<label class="field"><span>${h(label)}</span><select name="${k}"><option value="">—</option>${optList(opt, v[k])}</select></label>`;
    if (type === "check") return `<div class="field"><span>${h(label)}</span><div class="radio-row">${opt.map(o => `<label class="check"><input type="checkbox" name="${k}" value="${h(o)}" ${(v[k] || []).includes(o) ? "checked" : ""}> ${h(o)}</label>`).join("")}</div></div>`;
    if (type === "list4") return `<div class="field full"><span>${h(label)}</span><div class="form-grid four">${[0, 1, 2, 3].map(i => `<input name="${k}_${i}" value="${h((v[k] || [])[i] || "")}">`).join("")}</div></div>`;
    if (type === "rows") {
      const rowsV = [...(v[k] || []), {}, {}, {}, {}, {}].slice(0, 5);
      return `<div class="field full"><span>${h(label)}</span><table class="rg-items"><thead><tr><th>項目</th><th>計画</th><th>実績</th><th>差異</th></tr></thead><tbody>
        ${rowsV.map((x, i) => `<tr>${["item", "plan", "actual", "diff"].map(c => `<td><input name="${k}_${i}_${c}" value="${h(x[c] || "")}"></td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    }
    return `<label class="field"><span>${h(label)}</span><input type="${type}" name="${k}" value="${h(v[k] ?? "")}"></label>`;
  };
  const guide = key === "mokuromi" && r.purpose ? `<p class="hint full">目的「${h(r.purpose)}」の目論見書に書くこと：${(ringiMeta.mokuromi_guide[r.purpose] || []).map(h).join("　")}</p>` : "";
  const tax = key === "contract" && r.stamp_tax != null ? `<p class="hint full">収入印紙：${fmtNum(r.stamp_tax)}円（売買価格 ${fmtNum(r.amount)}円）。秘密保持契約書は印紙不要。</p>` : "";
  const rules = ringiMeta.contract_rules[key] ? `<p class="hint full">取り交わしの条件：${ringiMeta.contract_rules[key].map(h).join("／")}</p>` : "";
  openModal(`${ringiMeta.docs[key]}（${r.title}）`, `<div class="form-grid">${guide}${tax}${rules}${fields.map(field).join("")}</div><p class="err" id="form-err" hidden></p>`, `
    <button type="button" class="btn left" id="rd-print">保存して印刷</button>
    <button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">保存</button>`);
  if (key === "mokuromi" || key === "env" || key === "completion") modal.classList.add("wide");
  const form = $("#modal-form");
  const collect = () => {
    const out = {};
    fields.forEach(([k, , type = "text"]) => {
      if (type === "check") out[k] = $$(`input[name="${k}"]:checked`, form).map(i => i.value);
      else if (type === "list4") out[k] = [0, 1, 2, 3].map(i => form.elements[`${k}_${i}`].value.trim());
      else if (type === "rows") out[k] = [0, 1, 2, 3, 4].map(i => Object.fromEntries(["item", "plan", "actual", "diff"].map(c => [c, form.elements[`${k}_${i}_${c}`].value.trim()]))).filter(x => Object.values(x).some(Boolean));
      else out[k] = form.elements[k].value.trim();
    });
    return out;
  };
  const save = async print => {
    try {
      await api(`/ringi/${r.id}`, { method: "PUT", body: { docs: { [key]: collect() } } });
      closeModal(); toast("保存しました");
      if (print) window.open(`/print/ringi/${r.id}?docs=${key}`, "_blank");
      router();
    } catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  };
  form.onsubmit = e => { e.preventDefault(); save(false); };
  $("#rd-print").addEventListener("click", () => save(true));
}

/* 進み具合を記録する（回議・決裁・発注・検収完了） */
function openRingiStep(r, step) {
  const t = state.meta.today;
  const put = async (body, msg) => {
    try {
      const res = await api(`/ringi/${r.id}`, { method: "PUT", body });
      closeModal(); toast(res.records_made ? `${msg}（設備の作業記録を ${res.records_made} 件作りました）` : msg); router();
    } catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  };
  const err = `<p class="err" id="form-err" hidden></p>`;
  const foot = label => `<button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">${label}</button>`;
  const form = () => $("#modal-form");
  if (step === "circulate" || step === "rethink") {
    const to = step === "rethink" ? "再検討" : "回議中";
    openModal(step === "rethink" ? "再検討に戻す" : "回議に回した", `<p>状態を「${to}」にします。${step === "rethink" ? "" : "回議部署と押印の月日は「稟議書を編集」で入れられます。"}</p>${err}`, foot("記録"));
    form().onsubmit = e => { e.preventDefault(); put({ status: to }, `「${to}」にしました`); };
  } else if (step === "decide") {
    openModal("決裁を記録", `<div class="form-grid">
      <label class="field"><span>決裁年月日</span><input type="date" name="decided_on" value="${h(r.decided_on || t)}"></label>
      <label class="field"><span>決裁番号</span><input name="decision_no" value="${h(r.decision_no || "")}"></label>
      <div class="field full"><span>決裁内容</span>${radioGroup("decision_result", ringiMeta.decisions, r.decision_result || "承認")}</div>
      <label class="field"><span>総務部 登録№</span><input name="registration_no" value="${h(r.registration_no || "")}"></label>
      <label class="field"><span>登録日</span><input type="date" name="registered_on" value="${h(r.registered_on || "")}"></label>
      <p class="hint full">承認・修正承認なら「決裁済」、否認なら「否認」になります。${r.contract_required === "要" ? "契約書は発注前に取り交わしてください。" : ""}</p></div>${err}`, foot("記録"));
    form().onsubmit = e => {
      e.preventDefault();
      const f = form(), res = f.querySelector('input[name="decision_result"]:checked')?.value || "承認";
      put({ decided_on: f.decided_on.value, decision_no: f.decision_no.value, decision_result: res, registration_no: f.registration_no.value,
        registered_on: f.registered_on.value, status: res === "否認" ? "否認" : "決裁済" }, res === "否認" ? "否認を記録しました" : "決裁を記録しました");
    };
  } else if (step === "order") {
    const o = r.docs.order || {};
    openModal("発注を記録", `<div class="form-grid">
      <label class="field"><span>注文日</span><input type="date" name="ordered_on" value="${h(o.ordered_on || t)}"></label>
      <label class="field"><span>御見積書の日付</span><input type="date" name="estimate_date" value="${h(o.estimate_date || "")}"></label>
      <label class="field"><span>見積NO.</span><input name="estimate_no" value="${h(o.estimate_no || "")}"></label>
      <label class="check full"><input type="checkbox" name="print" checked> 注文書を印刷する</label></div>${err}`, foot("記録"));
    form().onsubmit = e => {
      e.preventDefault();
      const f = form();
      if (f.print.checked) window.open(`/print/ringi/${r.id}?docs=order`, "_blank");
      put({ status: "発注済", docs: { order: { ...o, ordered_on: f.ordered_on.value, estimate_date: f.estimate_date.value, estimate_no: f.estimate_no.value } } }, "発注を記録しました");
    };
  } else if (step === "complete") {
    const c = r.docs.completion || {};
    openModal("検収完了を記録", `<div class="form-grid">
      <label class="field"><span>検収完了日</span><input type="date" name="completed_on" value="${h(c.completed_on || t)}"></label>
      <label class="field"><span>納入年月日</span><input type="date" name="delivered_on" value="${h(c.delivered_on || r.delivery_date || "")}"></label>
      <label class="field"><span>検収立会い者（甲）</span><input name="attendee1" value="${h(c.attendee1 || currentUser())}" list="author-list"></label>
      <label class="check full"><input type="checkbox" name="print" checked> 検収完了書を印刷する</label>
      <p class="hint full">${r.equipment.length ? `紐づけた設備 ${r.equipment.length} 台に作業記録（工事・検収完了日）を作ります。` : "設備を紐づけていないので、作業記録は作りません。"}</p></div>${err}`, foot("記録"));
    form().onsubmit = e => {
      e.preventDefault();
      const f = form();
      if (f.print.checked) window.open(`/print/ringi/${r.id}?docs=completion`, "_blank");
      put({ status: "検収完了", docs: { completion: { ...c, completed_on: f.completed_on.value, delivered_on: f.delivered_on.value, attendee1: f.attendee1.value } } }, "検収完了を記録しました");
    };
  }
}

/* 印刷・Excel（書類を選ぶ）。r が null なら白紙の様式 */
function openRingiOutput(r) {
  const def = r ? r.default_docs : ["ringi", "mokuromi", "env", "acceptance"];
  const need = r ? Object.fromEntries(r.required_docs.map(d => [d.key, d.need])) : {};
  openModal(r ? "書類を印刷・Excel 出力" : "白紙の様式", `
    <p class="hint">${r ? "チェックした書類をまとめて出します（最初は、いま要る書類にチェック）。押印は印刷した紙で行ってください。" : "手書き用の白紙です。"}</p>
    <div class="rg-out-list">${ringiMeta.doc_order.map(k => `<label class="check"><input type="checkbox" value="${k}" ${def.includes(k) ? "checked" : ""}> ${h(ringiMeta.docs[k])}
      ${need[k] ? `<span class="lv ${(RINGI_NEED[need[k]] || [])[1] || "unknown"}" style="margin-left:6px">${(RINGI_NEED[need[k]] || [""])[0]}</span>` : ""}</label>`).join("")}</div>
    <p class="hint">Excel は元の様式（稟議書関連書類.xls）のひな形に書き込みます。丸囲みは〔 〕で表します。</p>`, `
    <button type="button" class="btn" data-close>閉じる</button><a class="btn" id="ro-xlsx" download>Excel</a><button type="button" class="btn primary" id="ro-print">印刷</button>`);
  const picked = () => $$(".rg-out-list input:checked").map(i => i.value).join(",");
  const upd = () => { $("#ro-xlsx").href = r ? `/api/ringi/${r.id}/export.xlsx?docs=${picked()}` : `/api/ringi/blank.xlsx?docs=${picked()}`; };
  $$(".rg-out-list input").forEach(i => i.addEventListener("change", upd));
  upd();
  $("#ro-xlsx").addEventListener("click", e => { if (!picked()) { e.preventDefault(); toast("書類を選んでください"); } });
  $("#ro-print").addEventListener("click", () => {
    if (!picked()) return toast("書類を選んでください");
    window.open(r ? `/print/ringi/${r.id}?docs=${picked()}` : `/print/ringi/blank?docs=${picked()}`, "_blank");
  });
}

function openRingiCompany() {
  const co = ringiMeta.company;
  openModal("自社情報（書類に入れる会社・工場の情報）", `<div class="form-grid">
    ${ringiMeta.company_labels.map(([k, l]) => k === "order_terms" ? `<label class="field full"><span>${h(l)}</span><textarea name="${k}" rows="3">${h(co[k] || "")}</textarea></label>`
      : `<label class="field"><span>${h(l)}</span><input name="${k}" value="${h(co[k] || "")}"></label>`).join("")}</div><p class="err" id="form-err" hidden></p>`, `
    <button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">保存</button>`);
  $("#modal-form").onsubmit = async e => {
    e.preventDefault();
    try { await api("/ringi/company", { method: "PUT", body: Object.fromEntries(new FormData($("#modal-form"))) }); closeModal(); toast("保存しました"); router(); }
    catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  };
}

/* 資本的支出か修繕費かの判定（参考資料シートのフロー）。el に描く。onPick があれば結論を投資区分に反映するボタンを出す */
function drawCapex(el, opts = {}) {
  const steps = ringiMeta.capex_steps;
  const answers = { ...(opts.answers || {}) };
  let amount = opts.amount ?? null;
  const judge = () => {
    const path = [];
    for (const s of steps) {
      let a = answers[s.key];
      if (s.auto && amount != null) a = amount < s.auto[1] ? "yes" : "no";
      if (a !== "yes" && a !== "no") return { result: null, path, next: s.key };
      path.push({ key: s.key, answer: a });
      if (a === "yes") return { result: s.yes, path, ref: s.ref };
      if (s.no) return { result: s.no, path, ref: s.ref };
    }
    return { result: null, path };
  };
  const draw = () => {
    const j = judge();
    const done = new Map(j.path.map(p => [p.key, p.answer]));
    const shown = steps.filter(s => done.has(s.key) || s.key === j.next);
    el.innerHTML = `
      <div class="capex-amount"><label>一の修理・改良に要した費用（円） <input type="number" id="cx-amount" min="0" value="${h(amount ?? "")}" inputmode="numeric" style="width:160px"></label>
        <span class="hint">金額を入れると 20万円・60万円の質問は自動で答えます</span></div>
      <ol class="capex-steps">${shown.map(s => {
        const a = done.get(s.key), auto = s.auto && amount != null;
        return `<li class="${a ? "answered" : "current"}"><div><strong>${h(s.q)}</strong> <span class="muted small">（${h(s.ref)}）</span></div>
          <div class="muted small">${h(s.hint || "")}</div>
          <div class="capex-btns">${auto ? `<span class="lv unknown">金額から自動：${a === "yes" ? "YES" : "NO"}</span>`
            : `<button type="button" class="btn small ${a === "yes" ? "primary" : ""}" data-cx="${s.key}" data-a="yes">YES</button>
               <button type="button" class="btn small ${a === "no" ? "primary" : ""}" data-cx="${s.key}" data-a="no">NO</button>`}</div></li>`;
      }).join("")}</ol>
      ${j.result ? `<div class="capex-result ${j.result === "資本的支出" ? "capex" : "repair"}">結論：<strong>${h(j.result)}</strong>${j.result === "資本的支出" ? "（固定資産）" : ""} <span class="muted small">${h(j.ref || "")}</span>
        ${opts.onPick ? `<button type="button" class="btn small primary" id="cx-pick">投資区分に反映</button>` : ""}</div>
        <p class="hint">判断に迷う場合は、事前に経理部に相談してください。</p>` : ""}
      <button type="button" class="btn small" id="cx-reset">最初からやり直す</button>`;
    $$("[data-cx]", el).forEach(b => b.addEventListener("click", () => {
      answers[b.dataset.cx] = b.dataset.a;
      const idx = steps.findIndex(s => s.key === b.dataset.cx);  // 答えを変えたら、その先の答えは消す
      steps.slice(idx + 1).forEach(s => delete answers[s.key]);
      draw();
    }));
    $("#cx-amount", el).addEventListener("change", e => { amount = e.target.value === "" ? null : +e.target.value; draw(); });
    $("#cx-reset", el).addEventListener("click", () => { Object.keys(answers).forEach(k => delete answers[k]); draw(); });
    $("#cx-pick", el)?.addEventListener("click", () => opts.onPick({ answers: { ...answers }, result: j.result, amount }));
  };
  draw();
  return { setAmount: v => { if (v !== amount) { amount = v; draw(); } } };
}

function drawRingiRules(el) {
  const m = ringiMeta;
  const colLabel = k => m.docs[k] || k;
  el.innerHTML = `
    <div class="grid cols-2">
      <div class="card"><h3>起案が要る案件</h3>
        <p>予算内外を問わず<strong>資産扱いとなる20万円以上</strong>の案件は、一般稟議書の起案が必要。<br>（但し、予算内で資産とならない50万円以下の案件は起案の必要はない）</p>
        <p class="muted small">※予算内・外：500万以上の場合は起案部署が生産本部長へ説明、決裁伺い必要。遠方（関西BF・九州BF等）は電話・メール等で事前連絡。<br>
          ※一件の支払が1千万円超の場合は、決裁承認後速やかに支払予定通知書を経理部長へ提出。</p>
        <h3 style="margin-top:14px">経費・設備予算 決裁権限範囲</h3>
        <div class="table-wrap"><table class="list plain"><thead><tr><th>決裁者</th><th>予算内</th><th>予算外（予算内の基準額の5分の1）</th></tr></thead><tbody>
          ${m.approval_table.map(([a, b, c]) => `<tr><td class="nowrap">${h(a)}</td><td>${h(b)}</td><td>${h(c)}</td></tr>`).join("")}</tbody></table></div>
      </div>
      <div class="card"><h3>一般稟議フロー</h3>
        ${[1, 2].map(n => `<p style="margin:8px 0 2px"><strong>${n === 1 ? "（1）予算内100万円以下" : "（2）予算内100万円超・予算外20万円超"}</strong></p>
          <ol class="rg-flow">${m.flow[n].map(([who, what]) => `<li><strong>${h(who)}</strong>${what ? `<span class="muted small">　${h(what)}</span>` : ""}</li>`).join("")}</ol>`).join("")}
      </div>
    </div>
    <div class="section-title"><h2>稟議書添付必要資料（提出資料チェックシート）</h2><span class="muted small">○ 必要　△ 機器、装置の場合必要　－ 不要。投資の回収、償却目安は２年</span></div>
    <div class="table-wrap"><table class="list plain"><thead><tr><th>目的</th>${m.check_cols.map(k => `<th class="c">${h(colLabel(k))}</th>`).join("")}<th>内容</th><th>目論見書に書くこと</th></tr></thead><tbody>
      ${m.check_sheet.map(([p, marks]) => { const key = p === "修繕・消耗" ? "修繕" : p; return `<tr><td class="nowrap"><strong>${h(p)}</strong></td>
        ${[...marks].map(c => `<td class="c">${c === "任" ? "任意" : h(c)}</td>`).join("")}<td class="small">${h(m.purpose_note[key] || "")}</td>
        <td class="small">${(m.mokuromi_guide[key] || []).map(h).join("<br>")}</td></tr>`; }).join("")}</tbody></table></div>
    <div class="grid cols-2" style="margin-top:14px">
      <div class="card"><h3>稟議書記載事項</h3><ol class="small">${m.ringi_items.map(t => `<li>${h(t)}</li>`).join("")}</ol>
        <p class="muted small">※予算金額と起案金額に大きな差異がある場合は、その理由を記載する。</p></div>
      <div class="card"><h3>契約書取り交わしの条件</h3>
        <p><strong>機械製造契約書</strong></p><ul class="small">${m.contract_rules.contract.map(t => `<li>${h(t)}</li>`).join("")}</ul>
        <p><strong>秘密保持契約書</strong></p><ul class="small">${m.contract_rules.nda.map(t => `<li>${h(t)}</li>`).join("")}</ul>
        <p><strong>収入印紙</strong>（機械製造契約書は必要・秘密保持契約書は不要）</p>
        <table class="list plain small"><tbody>${m.stamp_tax.filter(([, t]) => t).map(([lim, t], i, arr) => `<tr><td>${i === 0 ? "1万円以上" : `${fmtNum(arr[i - 1][0] / 10000)}万円を超え`} ${fmtNum(lim / 10000)}万円以下</td><td class="num">${fmtNum(t)}円</td></tr>`).join("")}</tbody></table>
      </div>
    </div>`;
}

/* ================================================================ 作業記録フォーム */
async function openRecordForm(id, preset = {}) {
  await loadEquipment();
  const rec = id ? await api(`/records/${id}`) : {
    kind: "不定期", status: "完了", done_date: state.meta.today, author: currentUser(), ...preset,
  };
  const eqOptions = equipmentOptions(e => (e.status !== "廃止" && inArea(e)) || e.id == rec.equipment_id, rec.equipment_id);
  /* 工事は設備に限らない（建屋・配管など）。設備は任意にして場所を入れられるようにする */
  const koji = rec.kind === "工事";
  const body = `
    <div class="form-grid">
      <div class="field full"><span>設備<em class="req" id="eq-req">*</em></span>
        <div class="eq-row"><select name="equipment_id"><option value="">選択してください</option>${eqOptions}</select>
          <button type="button" class="btn koji-toggle" id="koji-toggle" aria-pressed="${koji}">工事</button></div></div>
      <label class="field full" id="loc-field"><span>場所<em class="req">*</em><em class="hint" style="font-weight:400">（設備を選ばない場合）</em></span><input name="location" list="location-list" value="${h(rec.location || "")}" placeholder="例: 2階 前処理室 天井配管"><datalist id="location-list"></datalist></label>
      <input type="hidden" name="koji" value="${koji ? "1" : ""}">
      <div class="field" id="kind-field"><span>区分</span><div class="seg">
        <label><input type="radio" name="kind" value="定期" ${rec.kind === "定期" ? "checked" : ""}>定期</label>
        <label><input type="radio" name="kind" value="不定期" ${rec.kind === "不定期" ? "checked" : ""}>不定期（故障）</label>
        <label><input type="radio" name="kind" value="臨時" ${rec.kind === "臨時" ? "checked" : ""}>臨時</label>
      </div></div>
      <label class="field"><span>作業状況</span><select name="status">${state.meta.record_statuses.map(s => `<option ${rec.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></label>
      <label class="field"><span>実施日<em class="hint" style="font-weight:400">（未完了なら予定日）</em></span><input type="date" name="done_date" value="${h(rec.done_date || "")}">
        ${rec.date_uncertain ? `<span class="hint">⚠ 元の表記「${h(rec.date_raw)}」。正しい日付を入れると要確認が外れます</span>` : ""}</label>
      <div class="field" id="time-field"><span>時間</span>
        <div class="time-row"><input type="time" name="start_time" value="${h(rec.start_time || "")}" aria-label="開始時刻">〜<input type="time" name="end_time" value="${h(rec.end_time || "")}" aria-label="終了時刻"></div></div>
      <label class="field"><span>記入者</span><input name="author" list="author-list" value="${h(rec.author || "")}"></label>
      <label class="field full"><span>実施内容<em class="req">*</em></span><textarea name="content" rows="2" required>${h(rec.content || "")}</textarea></label>
      <label class="field full"><span>実施の理由・状況</span><textarea name="reason" rows="3">${h(rec.reason || "")}</textarea></label>
      <label class="field full"><span>実施の結果</span><textarea name="result" rows="2">${h(rec.result || "")}</textarea></label>
      <label class="field full"><span>備考（今後の対策）</span><textarea name="countermeasure" rows="2">${h(rec.countermeasure || "")}</textarea></label>
      <label class="field"><span>停止・修理時間（分）</span><input type="number" min="0" name="downtime_min" value="${h(rec.downtime_min ?? "")}" inputmode="numeric">
        ${rec.downtime_raw && rec.downtime_min == null && rec.hour_meter == null ? `<span class="hint">元の表記: ${h(rec.downtime_raw)}</span>` : ""}</label>
      <label class="field"><span>部品の稼働時間（h）</span><input type="number" min="0" step="0.1" name="hour_meter" value="${h(rec.hour_meter ?? "")}" inputmode="decimal"><span class="hint">フィルタースクリュー交換時のアワーメーター等</span></label>
      <label class="field"><span>関連する定期項目</span><select name="rule_id"><option value="">なし</option></select><span class="hint">完了で保存すると前回実施日が更新されます</span></label>
      <label class="field"><span>部品シリアル</span><input name="part_serial" list="serial-list" value="${h(rec.part_serial || "")}" placeholder="例: M1005.1"><datalist id="serial-list"></datalist></label>
      <label class="field"><span>費用（円）</span><input type="number" min="0" name="cost" value="${h(rec.cost ?? "")}" inputmode="numeric"></label>
      ${rec.loss ? `<div class="field full"><span>ロス調査</span><div>${fmtDate(rec.loss.occurred_date)} ${lossTypeBadge(rec.loss.loss_type)} ${yen(rec.loss.loss_amount)}
        <button type="button" class="btn small" id="open-loss">ロスを開く</button></div></div>` : ""}
      ${fileAttachField("報告書・見積書・現場写真など")}
    </div>
    <p class="err" id="form-err" hidden></p>`;
  const foot = `
    ${id ? `<button type="button" class="btn danger left" id="del">削除</button>` : ""}
    <button type="button" class="btn" data-close>キャンセル</button>
    <button type="submit" class="btn primary" value="save">保存</button>`;
  openModal(id ? "作業記録の編集" : "作業を記録", body, foot);

  const form = $("#modal-form");
  const fillEqLinked = async () => {
    const eqId = form.equipment_id.value;
    const ruleSel = form.rule_id;
    ruleSel.innerHTML = `<option value="">なし</option>`;
    $("#serial-list").innerHTML = "";
    if (!eqId) return;
    const eq = await api(`/equipment/${eqId}`);
    ruleSel.innerHTML += eq.rules.map(r => `<option value="${r.id}" ${rec.rule_id == r.id ? "selected" : ""}>${h(r.title)}</option>`).join("");
    $("#serial-list").innerHTML = eq.parts.map(p => `<option value="${h(p.serial)}">${h(p.status)}</option>`).join("");
  };
  form.equipment_id.addEventListener("change", fillEqLinked);
  await fillEqLinked();

  const setKoji = on => {
    form.koji.value = on ? "1" : "";
    $("#koji-toggle").setAttribute("aria-pressed", on);
    $("#eq-req").hidden = on;
    $("#loc-field").hidden = !on;
    $("#time-field").hidden = !on;
    $("#kind-field").hidden = on;
  };
  $("#koji-toggle").addEventListener("click", () => {
    setKoji(!form.koji.value);
    if (form.koji.value) form.location.focus();
  });
  setKoji(koji);
  api("/records/locations").then(locs => {
    $("#location-list").innerHTML = locs.map(l => `<option value="${h(l)}">`).join("");
  }).catch(() => { /* 候補は補助なので無視 */ });

  const pending = bindFileAttach(rec.files || [], "/record-files");

  form.onsubmit = async e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const isKoji = !!data.koji;
    delete data.koji;
    data.kind = isKoji ? "工事" : data.kind || null;
    if (!isKoji) data.location = data.start_time = data.end_time = "";
    const err = $("#form-err");
    const msg = !data.content.trim() ? "実施内容は必須です"
      : isKoji ? (!data.equipment_id && !data.location.trim() ? "工事は設備か場所のどちらかを入力してください" : "")
      : !data.equipment_id ? "設備と実施内容は必須です" : "";
    if (msg) {
      err.textContent = msg;
      err.hidden = false;
      return;
    }
    let recId = id;
    try {
      if (id) await api(`/records/${id}`, { method: "PUT", body: data });
      else recId = (await api("/records", { method: "POST", body: data })).id;
      if (data.author) rememberUser(data.author);
      if (pending.length) {
        const fd = new FormData();
        pending.forEach(f => fd.append("file", f));
        try { await api(`/records/${recId}/files`, { method: "POST", body: fd }); }
        catch (ex) {  // 記録は保存できているので、開き直してファイルだけ付け直してもらう
          closeModal(); router();
          toast(`記録は保存しましたが、ファイルを添付できませんでした: ${ex.message}`, 6000);
          return;
        }
      }
      closeModal();
      toast(pending.length ? `保存しました（ファイル ${pending.length} 件を添付）` : "保存しました");
      router();
      // 故障で15分以上止まったときは、ロス調査にも登録するか聞く（まだつながっていない記録だけ）
      if (!isKoji && data.kind === "不定期" && +data.downtime_min >= LOSS_SUGGEST_MIN && !rec.loss) suggestLoss(recId, data);
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }
  };
  $("#open-loss")?.addEventListener("click", () => openLossForm(rec.loss.id));
  if (id) $("#del").addEventListener("click", async () => {
    if (!confirm("この作業記録を削除しますか？")) return;
    await api(`/records/${id}`, { method: "DELETE" });
    closeModal();
    toast("削除しました");
    router();
  });
}

/* ================================================================ 交換アラート（定期項目） */
/* 場所の絞り込み（エリア → 種類 → 小分類）。画面を移っても覚えておく */
const planLoc = { area: "", cat: "", sub: "" };
async function renderPlans() {
  const rules = await api("/rules" + areaQS());
  const counts = { over: 0, soon: 0, unknown: 0, ok: 0 };
  rules.filter(r => r.active).forEach(r => counts[r.level]++);
  view.innerHTML = `
    <div class="toolbar">
      <div class="filters" style="margin:0;flex:1">
        ${["over", "soon", "unknown", "ok"].map(l => `<label><input type="checkbox" class="lv-filter" value="${l}" checked> ${lvBadge(l)} ${counts[l]}</label>`).join("")}
      </div>
      <button class="btn primary lg" id="new-rule">項目を追加</button>
    </div>
    <div class="loc-filter" id="plan-loc"></div>
    <p class="muted" style="font-size:13px;margin:0 0 10px">日数基準は前回実施日から、稼働時間基準は設備のアワーメーター（設備台帳で入力）から、臨時の項目は期限日から判定します。「14日以内」または「残り2割以下」で「まもなく」になります。臨時の項目は完了の作業記録を保存すると終わります。</p>
    <div class="table-wrap"><table class="list responsive"><thead><tr>
      <th>状態</th><th>設備・場所</th><th>項目</th><th>間隔</th><th>前回実施</th><th>次回期限（日数）</th><th>稼働時間</th><th></th>
    </tr></thead><tbody id="rules-body"></tbody></table></div>`;

  const areaOf = r => r.area || "その他";
  const catOf = r => r.equipment_category || "その他";
  const subOf = r => r.equipment_subgroup || "その他";
  /* ボタン 1 つ分。件数と、期限超過・まもなくの数を添える */
  const locChip = (key, value, label, list, cur, color) => {
    const over = list.filter(r => r.level === "over").length, soon = list.filter(r => r.level === "soon").length;
    return `<button type="button" class="chip ${color ? "cat" : ""} ${cur === value ? "on" : ""}" data-lk="${key}" data-lv="${h(value)}" ${color ? catStyle(label) : ""}>
      ${h(label)} <b>${list.length}</b>${over ? `<span class="loc-n over" title="期限超過">${over}</span>` : ""}${soon ? `<span class="loc-n soon" title="まもなく">${soon}</span>` : ""}</button>`;
  };
  const locRow = (key, title, list, of, order, color) => {
    const groups = groupBy(list, of, order);
    if (groups.length < 2 && !planLoc[key]) return "";
    return `<div class="loc-row"><span class="ctl-label">${title}</span>
      ${locChip(key, "", "すべて", list, planLoc[key])}${groups.map(([v, l]) => locChip(key, v, v, l, planLoc[key], color)).join("")}</div>`;
  };

  const draw = () => {
    const show = new Set($$(".lv-filter").filter(c => c.checked).map(c => c.value));
    const byLv = rules.filter(r => show.has(r.level));
    // 選んだ場所が今の絞り込みで無くなっていたら外す
    if (planLoc.area && !byLv.some(r => areaOf(r) === planLoc.area)) planLoc.area = "";
    const inA = state.area ? byLv : byLv.filter(r => !planLoc.area || areaOf(r) === planLoc.area);
    if (planLoc.cat && !inA.some(r => catOf(r) === planLoc.cat)) planLoc.cat = "";
    const inC = inA.filter(r => !planLoc.cat || catOf(r) === planLoc.cat);
    if (planLoc.sub && !inC.some(r => subOf(r) === planLoc.sub)) planLoc.sub = "";
    const list = inC.filter(r => !planLoc.sub || subOf(r) === planLoc.sub);

    $("#plan-loc").innerHTML =
      (state.area ? "" : locRow("area", "エリア", byLv, areaOf, state.meta.areas || [])) +
      locRow("cat", "種類", inA, catOf, state.meta.categories || [], true) +
      (planLoc.cat ? locRow("sub", "小分類", inC, subOf, state.meta.subgroup_order?.[planLoc.cat] || []) : "");
    $$("#plan-loc [data-lk]").forEach(b => b.addEventListener("click", () => {
      planLoc[b.dataset.lk] = b.dataset.lv;
      if (b.dataset.lk === "area") planLoc.cat = planLoc.sub = "";
      if (b.dataset.lk === "cat") planLoc.sub = "";
      draw();
    }));

    $("#rules-body").innerHTML = list.map(r => `
      <tr data-rule="${r.id}" style="${r.active ? "" : "opacity:.5"}">
        <td>${lvBadge(r.level)}${ruleOff(r)}</td>
        <td class="eqcol" data-label="設備">${eqLabel(r)}<div class="loc-path">${h([state.area ? "" : r.area, r.equipment_category, r.equipment_subgroup].filter(Boolean).join(" ＞ "))}</div></td>
        <td data-label="項目"><strong>${h(r.title)}</strong>${r.note ? `<div class="muted" style="font-size:12px">${h(r.note)}</div>` : ""}</td>
        <td class="nowrap" data-label="間隔">${ruleInterval(r)}</td>
        <td class="nowrap" data-label="前回">${r.last_done_date ? fmtDate(r.last_done_date) : '<span class="muted">未登録</span>'}</td>
        <td class="nowrap" data-label="期限">${r.due_date ? `${fmtDate(r.due_date)}<br>${r.days_left < 0 ? `<span class="warn-date">${-r.days_left}日超過</span>` : `<span class="muted">あと${r.days_left}日</span>`}` : "—"}</td>
        <td data-label="稼働">${r.interval_hours ? hoursMeter(r) : '<span class="muted">—</span>'}</td>
        <td class="nowrap"><button class="btn small do-rule" data-id="${r.id}">実施を記録</button></td>
      </tr>`).join("") || `<tr><td colspan="8" class="empty">該当なし</td></tr>`;
    bindRowClicks($("#rules-body"));
    $$(".do-rule").forEach(b => b.addEventListener("click", e => { e.stopPropagation(); recordForRule(rules.find(r => r.id == b.dataset.id)); }));
  };
  $$(".lv-filter").forEach(c => c.addEventListener("change", draw));
  $("#new-rule").addEventListener("click", () => openRuleForm(null));
  draw();
}

/* 項目の間隔の表示。臨時（期限日だけの 1 回きり）の項目は「臨時」 */
function ruleInterval(r) {
  if (r.target_date) return `<span class="kind rinji">臨時</span>`;
  return [r.interval_days ? `${r.interval_days}日` : "", r.interval_hours ? `${r.interval_hours}h` : ""].filter(Boolean).join(" / ");
}
/* 停止中の表示。臨時の項目が止まっているのは実施済み（完了） */
const ruleOff = r => r.active ? "" : ` <span class="muted">${r.target_date ? "完了" : "停止中"}</span>`;

function hoursMeter(r) {
  if (r.current_hours == null) return `<span class="muted">メーター未入力</span>`;
  const pct = Math.max(0, Math.min(100, (r.hours_used / r.interval_hours) * 100));
  const cls = r.hours_left < 0 ? "over" : r.hours_left <= r.interval_hours * 0.2 ? "soon" : "";
  return `<div class="meter" data-tip="${h(`<div class='tip-title'>${h(r.title)}</div>前回から ${r.hours_used}h / 基準 ${r.interval_hours}h<br>メーター更新: ${h(fmtDate(r.hours_updated) || "—")}`)}">
    <div class="meter-bar"><div class="meter-fill ${cls}" style="width:${pct}%"></div></div>
    <span class="meter-text">${r.hours_used}/${r.interval_hours}h</span></div>`;
}

function recordForRule(r) {
  openRecordForm(null, { equipment_id: r.equipment_id, rule_id: r.id, kind: r.target_date ? "臨時" : "定期", content: r.title });
}

async function openRuleActions(id) {
  const rules = await api("/rules");
  const r = rules.find(x => x.id === id);
  if (!r) return;
  openModal(r.title, `
    <dl class="info">
      <dt>設備</dt><dd>${eqLabel(r)}</dd>
      <dt>状態</dt><dd>${lvBadge(r.level)}</dd>
      <dt>間隔</dt><dd>${r.target_date ? `臨時（1回だけ）${r.active ? "" : "・完了"}` : [r.interval_days ? `${r.interval_days}日ごと` : "", r.interval_hours ? `${r.interval_hours}時間ごと` : ""].filter(Boolean).join("、")}</dd>
      <dt>前回実施</dt><dd>${fmtDate(r.last_done_date) || "未登録"}</dd>
      <dt>次回期限</dt><dd>${fmtDate(r.due_date) || "—"}</dd>
      ${r.interval_hours ? `<dt>稼働時間</dt><dd>${hoursMeter(r)}</dd>` : ""}
      <dt>根拠・メモ</dt><dd>${h(r.note || "")}</dd>
    </dl>`, `
    <button type="button" class="btn left" id="edit-rule">設定を変更</button>
    <a class="btn" href="#/equipment/${r.equipment_id}" data-close>設備を見る</a>
    <button type="button" class="btn primary" id="do-rule">実施を記録</button>`);
  $("#edit-rule").addEventListener("click", () => openRuleForm(r));
  $("#do-rule").addEventListener("click", () => recordForRule(r));
}

async function openRuleForm(rule, preset = {}) {
  await loadEquipment();
  const r = rule || { active: 1, ...preset };
  const oneTime = !!r.target_date;
  openModal(rule ? "項目の設定" : "項目を追加", `
    <div class="form-grid">
      <div class="field full"><span>種別</span><div class="rule-type">
        <label><input type="radio" name="rule_type" value="regular" ${oneTime ? "" : "checked"}> 定期（間隔ごとにくり返す）</label>
        <label><input type="radio" name="rule_type" value="once" ${oneTime ? "checked" : ""}> 臨時（1回だけ・期限日を決めて修理する）</label>
      </div></div>
      <label class="field full"><span>設備<em class="req">*</em></span><select name="equipment_id">${equipmentOptions(e => (e.status !== "廃止" && inArea(e)) || e.id == r.equipment_id, r.equipment_id)}</select></label>
      <label class="field full"><span>項目名<em class="req">*</em></span><input name="title" value="${h(r.title || "")}" placeholder="例: フィルタースクリュー交換／ベアリング異音のため交換"></label>
      <label class="field rt-once"><span>期限日<em class="req">*</em></span><input type="date" name="target_date" value="${h(r.target_date || "")}"><span class="hint">この日を過ぎると「期限超過」、14日前から「まもなく」になります。完了の作業記録を保存すると終わります</span></label>
      <label class="field rt-regular"><span>間隔（日数）</span><input type="number" min="1" name="interval_days" value="${h(r.interval_days ?? "")}"></label>
      <label class="field rt-regular"><span>間隔（稼働時間 h）</span><input type="number" min="1" step="0.1" name="interval_hours" value="${h(r.interval_hours ?? "")}"></label>
      <label class="field rt-regular"><span>前回実施日</span><input type="date" name="last_done_date" value="${h(r.last_done_date || "")}"></label>
      <label class="field rt-regular"><span>前回実施時のメーター値（h）</span><input type="number" min="0" step="0.1" name="last_hours" value="${h(r.last_hours ?? "")}"></label>
      <label class="field full"><span>根拠・メモ</span><textarea name="note">${h(r.note || "")}</textarea></label>
      <label class="field"><span>有効</span><select name="active"><option value="1" ${r.active ? "selected" : ""}>有効</option><option value="0" ${r.active ? "" : "selected"}>${oneTime ? "完了・停止" : "停止"}</option></select></label>
    </div><p class="err" id="form-err" hidden></p>`, `
    ${rule ? `<button type="button" class="btn danger left" id="del">削除</button>` : ""}
    <button type="button" class="btn" data-close>キャンセル</button>
    <button type="submit" class="btn primary">保存</button>`);
  const form = $("#modal-form");
  const syncType = () => {
    const once = form.rule_type.value === "once";
    $$(".rt-once", form).forEach(el => (el.hidden = !once));
    $$(".rt-regular", form).forEach(el => (el.hidden = once));
  };
  $$('[name="rule_type"]', form).forEach(el => el.addEventListener("change", syncType));
  syncType();
  form.onsubmit = async e => {
    e.preventDefault();
    const { rule_type, ...data } = Object.fromEntries(new FormData(form));
    if (rule_type === "once") {
      if (!data.target_date) { $("#form-err").textContent = "臨時の項目は期限日を入れてください"; $("#form-err").hidden = false; return; }
      Object.assign(data, { interval_days: "", interval_hours: "", last_hours: "" });
    } else data.target_date = "";
    try {
      if (rule) await api(`/rules/${rule.id}`, { method: "PUT", body: data });
      else await api("/rules", { method: "POST", body: data });
      closeModal(); toast("保存しました"); router();
    } catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  };
  if (rule) $("#del").addEventListener("click", async () => {
    if (!confirm("この項目を削除しますか？（作業履歴は残ります）")) return;
    await api(`/rules/${rule.id}`, { method: "DELETE" });
    closeModal(); toast("削除しました"); router();
  });
}

/* ================================================================ 工事点検計画（カレンダー） */
const pad2 = n => String(n).padStart(2, "0");
const isoDate = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const parseISO = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
/* 色だけに頼らないよう、種類はラベルでも示す */
const EV_TYPES = {
  planned: { label: "予定", desc: "日付を決めた作業（未完了）" },
  due: { label: "期限", desc: "定期項目の次回期限" },
  projected: { label: "見込み", desc: "期限どおりに実施した場合のその次" },
  done: { label: "実績", desc: "完了した定期・その他の作業" },
  failure: { label: "故障", desc: "完了した不定期（故障）の作業" },
};
const evKey = ev => (ev.type === "done" && ev.kind === "不定期" ? "failure" : ev.type);
const calState = {
  mode: "month", ym: null, year: null, selected: null,
  show: { planned: true, due: true, projected: true, done: true, failure: false },
};

async function renderCalendar(arg) {
  const today = state.meta.today;
  calState.mode = arg === "year" ? "year" : "month";
  calState.ym ||= today.slice(0, 7);
  calState.year ||= +today.slice(0, 4);
  view.innerHTML = `
    <div class="toolbar cal-toolbar">
      <div class="seg small" id="cal-mode">
        <label><input type="radio" name="cal-mode" value="month" ${calState.mode === "month" ? "checked" : ""}>月</label>
        <label><input type="radio" name="cal-mode" value="year" ${calState.mode === "year" ? "checked" : ""}>年間計画表</label>
      </div>
      <div class="cal-nav">
        <button class="btn small" id="cal-prev" aria-label="前へ">‹</button>
        <strong id="cal-label"></strong>
        <button class="btn small" id="cal-next" aria-label="次へ">›</button>
        <button class="btn small" id="cal-today">今日</button>
      </div>
      <span class="spacer"></span>
      <button class="btn" id="cal-print">印刷</button>
      <button class="btn primary" id="cal-add">予定を追加</button>
    </div>
    <div id="cal-body"></div>`;
  $$("#cal-mode input").forEach(r => r.addEventListener("change", () => { setCalMode(r.value); drawCalendar(); }));
  const move = step => {
    if (calState.mode === "year") calState.year += step;
    else {
      const d = parseISO(calState.ym + "-01");
      d.setMonth(d.getMonth() + step);
      calState.ym = isoDate(d).slice(0, 7);
    }
    drawCalendar();
  };
  $("#cal-prev").addEventListener("click", () => move(-1));
  $("#cal-next").addEventListener("click", () => move(1));
  $("#cal-today").addEventListener("click", () => {
    calState.ym = today.slice(0, 7); calState.year = +today.slice(0, 4); calState.selected = today; drawCalendar();
  });
  $("#cal-print").addEventListener("click", () => window.print());
  $("#cal-add").addEventListener("click", () => openPlanForm(calState.selected || today));
  await drawCalendar();
}

/* 表示切替は URL にも残す（#/calendar/year で年間計画表を直接開ける） */
function setCalMode(mode) {
  calState.mode = mode;
  history.replaceState(null, "", mode === "year" ? "#/calendar/year" : "#/calendar");
}

async function drawCalendar() {
  return calState.mode === "year" ? drawYearPlan() : drawMonth();
}

/* 未完了（未着手）の作業として予定を入れる。完了にすると定期項目の前回実施日が更新される */
function openPlanForm(date, preset = {}) {
  openRecordForm(null, { status: "未着手", kind: "定期", done_date: date, ...preset });
}
async function scheduleRule(ruleInfo, date) {
  await api("/records", {
    method: "POST",
    body: { equipment_id: ruleInfo.equipment_id, rule_id: ruleInfo.rule_id, kind: ruleInfo.target_date ? "臨時" : "定期", status: "未着手",
            done_date: date, content: ruleInfo.title, author: currentUser() },
  });
  toast(`${fmtDate(date)} に予定を入れました`);
}
async function completePlanned(ev) {
  // 予定日より前に終わった場合は今日の日付で完了にする
  const date = ev.date > state.meta.today ? state.meta.today : ev.date;
  await api(`/records/${ev.id}`, { method: "PUT", body: { status: "完了", done_date: date } });
  toast("完了にしました");
}

function evChip(ev, i) {
  const key = evKey(ev);
  const late = ev.type === "planned" && ev.date < state.meta.today;
  const cls = ["ev", `ev-${key}`, ev.type === "due" ? ev.level : "", late ? "late" : ""].join(" ");
  const eq = ev.equipment_nickname || ev.equipment_name || ev.location || "";
  const drag = ev.type === "planned" || ev.type === "due";
  const start = ev.start_time ? ev.start_time.replace(/^0(\d)/, "$1") : "";
  /* 1 段目: 種類・時刻・設備（場所）、2 段目: 作業内容（2 行まで） */
  return `<div class="${cls}" data-ev="${i}" ${drag ? 'draggable="true"' : ""} title="${h(`${EV_TYPES[key].label}${late ? "（遅れ）" : ""}：${timeRange(ev)} ${eq}\n${ev.title || ""}`)}">
    <div class="ev-head"><span class="ev-tag">${late ? "遅れ" : EV_TYPES[key].label}</span>${ev.kind === "工事" || ev.kind === "臨時" ? `<span class="ev-kind">${ev.kind}</span>` : ""}${start ? `<span class="ev-time">${start}</span>` : ""}<span class="ev-eq">${h(eq)}</span></div>
    ${ev.title ? `<div class="ev-title">${h(ev.title)}</div>` : ""}</div>`;
}

async function drawMonth() {
  const today = state.meta.today;
  const first = parseISO(calState.ym + "-01");
  const month = first.getMonth();
  const gridStart = new Date(first);
  gridStart.setDate(1 - first.getDay());
  const last = new Date(first.getFullYear(), month + 1, 0);
  const gridEnd = new Date(last);
  gridEnd.setDate(last.getDate() + (6 - last.getDay()));
  $("#cal-label").textContent = `${first.getFullYear()}年${month + 1}月`;

  const d = await api(`/schedule?from=${isoDate(gridStart)}&to=${isoDate(gridEnd)}${areaQS("&")}`);
  if (!calState.selected || calState.selected.slice(0, 7) !== calState.ym) {
    calState.selected = today.slice(0, 7) === calState.ym ? today : calState.ym + "-01";
  }
  const byDate = {};
  d.events.forEach((ev, i) => { ev.i = i; (byDate[ev.date] ||= []).push(ev); });
  const visible = ev => calState.show[evKey(ev)];
  const counts = {};
  d.events.filter(ev => ev.date.slice(0, 7) === calState.ym).forEach(ev => (counts[evKey(ev)] = (counts[evKey(ev)] || 0) + 1));

  const cells = [];
  for (let c = new Date(gridStart); c <= gridEnd; c.setDate(c.getDate() + 1)) {
    const iso = isoDate(c);
    const evs = (byDate[iso] || []).filter(visible);
    const MAX = 3;
    cells.push(`<div class="cal-day ${c.getMonth() !== month ? "out" : ""} ${iso === today ? "today" : ""} ${iso === calState.selected ? "sel" : ""} wd${c.getDay()}" data-date="${iso}" tabindex="0">
      <div class="cal-dnum">${c.getDate()}${evs.length ? `<span class="cal-dots" aria-label="${evs.length}件">${evs.length}</span>` : ""}</div>
      <div class="cal-evs">${evs.slice(0, MAX).map(ev => evChip(ev, ev.i)).join("")}
        ${evs.length > MAX ? `<div class="ev-more">他 ${evs.length - MAX} 件</div>` : ""}</div>
    </div>`);
  }

  $("#cal-body").innerHTML = `
    ${overduePanel(d.overdue)}
    <div class="filters cal-legend">
      ${Object.entries(EV_TYPES).map(([k, t]) => `<label title="${h(t.desc)}"><input type="checkbox" data-show="${k}" ${calState.show[k] ? "checked" : ""}>
        <span class="ev ev-${k} ${k === "due" ? "soon" : ""} legend-chip"><span class="ev-tag">${t.label}</span></span>${counts[k] || 0}</label>`).join("")}
      <span class="muted cal-hint">予定・期限はドラッグで別の日へ動かせます</span>
    </div>
    <div class="cal-layout">
      <div class="cal-grid" role="grid">
        ${WEEKDAYS.map((w, i) => `<div class="cal-wd wd${i}">${w}</div>`).join("")}
        ${cells.join("")}
      </div>
      <aside class="card cal-side" id="cal-side"></aside>
    </div>
    ${d.hours_only.length ? `<p class="muted" style="font-size:13px">※ 稼働時間だけで管理している ${d.hours_only.length} 項目は日付が決まらないためカレンダーには出ません（<a href="#/plans">交換アラート</a>で確認）。</p>` : ""}`;

  const drawSide = () => {
    const iso = calState.selected;
    const evs = byDate[iso] || [];
    const dd = parseISO(iso);
    $("#cal-side").innerHTML = `
      <h3>${dd.getMonth() + 1}月${dd.getDate()}日（${WEEKDAYS[dd.getDay()]}）${iso === today ? '<span class="sub">今日</span>' : ""}</h3>
      ${evs.length ? `<ul class="day-list">${evs.map(ev => dayItem(ev)).join("")}</ul>` : `<p class="empty">予定はありません</p>`}
      <button class="btn small" id="day-add">＋ この日に予定を追加</button>`;
    $("#day-add").addEventListener("click", () => openPlanForm(iso));
    $$("#cal-side [data-act]").forEach(b => b.addEventListener("click", async e => {
      e.stopPropagation();
      const ev = d.events[+b.dataset.i];
      try {
        if (b.dataset.act === "open") openRecordForm(ev.id);
        else if (b.dataset.act === "complete") { await completePlanned(ev); router(); }
        else if (b.dataset.act === "schedule") { await scheduleRule(ev, iso); router(); }
        else if (b.dataset.act === "record") recordForRule({ id: ev.rule_id, equipment_id: ev.equipment_id, title: ev.title, target_date: ev.target_date });
        else if (b.dataset.act === "rule") openRuleActions(ev.rule_id);
      } catch (ex) { toast(ex.message); }
    }));
  };
  const select = iso => {
    calState.selected = iso;
    $$(".cal-day.sel").forEach(x => x.classList.remove("sel"));
    $(`.cal-day[data-date="${iso}"]`)?.classList.add("sel");
    drawSide();
  };

  $$(".cal-day").forEach(cell => {
    cell.addEventListener("click", () => select(cell.dataset.date));
    cell.addEventListener("keydown", e => { if (e.key === "Enter") select(cell.dataset.date); });
    cell.addEventListener("dblclick", () => openPlanForm(cell.dataset.date));
    cell.addEventListener("dragover", e => { e.preventDefault(); cell.classList.add("drop"); });
    cell.addEventListener("dragleave", () => cell.classList.remove("drop"));
    cell.addEventListener("drop", async e => {
      e.preventDefault();
      cell.classList.remove("drop");
      const date = cell.dataset.date;
      try {
        const src = JSON.parse(e.dataTransfer.getData("text/plain") || "{}");
        if (src.record) {
          await api(`/records/${src.record}`, { method: "PUT", body: { done_date: date } });
          toast(`${fmtDate(date)} に移しました`);
        } else if (src.rule) {
          await scheduleRule(src.rule, date);
        } else return;
        calState.selected = date;
        router();
      } catch (ex) { toast(ex.message); }
    });
  });
  $$(".cal-grid .ev[draggable]").forEach(chip => chip.addEventListener("dragstart", e => {
    const ev = d.events[+chip.dataset.ev];
    e.dataTransfer.setData("text/plain", JSON.stringify(ev.type === "planned" ? { record: ev.id } : { rule: pickRule(ev) }));
  }));
  $$(".cal-grid .ev").forEach(chip => chip.addEventListener("click", e => {
    // チップを押したらその日を選ぶ（詳細は右の一覧から操作する）
    e.stopPropagation();
    select(chip.closest(".cal-day").dataset.date);
  }));
  $$("[data-show]").forEach(c => c.addEventListener("change", () => { calState.show[c.dataset.show] = c.checked; drawMonth(); }));
  bindOverdue(d.overdue);
  drawSide();
}
const pickRule = r => ({ rule_id: r.rule_id, equipment_id: r.equipment_id, title: r.title, target_date: r.target_date });

function dayItem(ev) {
  const key = evKey(ev);
  const late = ev.type === "planned" && ev.date < state.meta.today;
  const btn = (act, label, primary) => `<button class="btn small ${primary ? "primary" : ""}" data-act="${act}" data-i="${ev.i}">${label}</button>`;
  const actions = {
    planned: btn("complete", "完了にする", true) + btn("open", "開く"),
    due: btn("schedule", "この日に予定を入れる", true) + btn("record", "実施を記録") + btn("rule", "設定"),
    projected: btn("rule", "設定"),
    done: btn("open", "開く"),
    failure: btn("open", "開く"),
  }[key];
  return `<li class="day-item">
    <div class="day-head"><span class="ev ev-${key} ${ev.type === "due" ? ev.level : ""} ${late ? "late" : ""} legend-chip"><span class="ev-tag">${late ? "遅れ" : EV_TYPES[key].label}</span></span>
      ${ev.type === "planned" && ev.status !== "未着手" ? statusBadge(ev.status) : ""}</div>
    <div class="day-eq">${ev.kind === "工事" || ev.kind === "臨時" ? kindBadge(ev.kind) + " " : ""}${eqLabel({ equipment_code: ev.equipment_code, equipment_name: ev.equipment_nickname || ev.equipment_name, location: ev.location })}</div>
    <div class="day-title">${timeRange(ev) ? `<span class="time">${h(timeRange(ev))}</span> ` : ""}${h(ev.title || "")}</div>
    ${ev.type === "projected" ? `<div class="muted" style="font-size:12px">${ev.interval_days}日ごと。前回の実施日によって前後します</div>` : ""}
    ${ev.author ? `<div class="muted" style="font-size:12px">記入者 ${h(ev.author)}</div>` : ""}
    <div class="day-actions">${actions}</div>
  </li>`;
}

function overduePanel(list) {
  if (!list.length) return "";
  return `<details class="card overdue-panel" ${calState.overdueOpen ? "open" : ""}>
    <summary>${lvBadge("over", `⚠ 期限超過・予定未定 ${list.length}項目`)}<span class="muted">日付を決めて予定に入れてください（カレンダーへドラッグしても入れられます）</span></summary>
    <div class="table-wrap"><table class="list responsive plain"><thead><tr><th>設備</th><th>項目</th><th>前回実施</th><th>期限</th><th>予定日</th></tr></thead><tbody>
      ${list.map((r, i) => `<tr>
        <td class="eqcol" data-label="設備"><span class="ev-grip" draggable="true" data-od="${i}" title="カレンダーの日付へドラッグ">⠿</span> ${eqLabel({ equipment_code: r.equipment_code, equipment_name: r.equipment_nickname || r.equipment_name })}</td>
        <td data-label="項目"><strong>${h(r.title)}</strong> ${r.target_date ? ruleInterval(r) : `<span class="muted">${r.interval_days}日ごと</span>`}</td>
        <td class="nowrap" data-label="前回">${fmtDate(r.last_done_date) || '<span class="muted">未登録</span>'}</td>
        <td class="nowrap" data-label="期限">${r.due_date ? `${fmtDate(r.due_date)} <span class="warn-date">${-r.days_left}日超過</span>` : '<span class="muted">前回不明</span>'}</td>
        <td class="nowrap"><input type="date" class="od-date" data-od="${i}" value="${state.meta.today}"> <button class="btn small primary od-go" data-od="${i}">予定に入れる</button></td>
      </tr>`).join("")}
    </tbody></table></div>
  </details>`;
}
function bindOverdue(list) {
  const panel = $(".overdue-panel");
  if (!panel) return;
  panel.addEventListener("toggle", () => (calState.overdueOpen = panel.open));
  $$(".od-go").forEach(b => b.addEventListener("click", async () => {
    const date = $(`.od-date[data-od="${b.dataset.od}"]`).value;
    if (!date) return toast("予定日を入れてください");
    try { await scheduleRule(list[+b.dataset.od], date); router(); } catch (ex) { toast(ex.message); }
  }));
  $$(".ev-grip").forEach(g => g.addEventListener("dragstart", e => {
    e.dataTransfer.setData("text/plain", JSON.stringify({ rule: pickRule(list[+g.dataset.od]) }));
  }));
}

/* 年間計画表：定期項目 × 12か月。工場でよく使う「年間保全計画表」の形 */
async function drawYearPlan() {
  const y = calState.year;
  $("#cal-label").textContent = `${y}年`;
  const d = await api(`/schedule?from=${y}-01-01&to=${y}-12-31${areaQS("&")}`);
  const marks = {}; // rule_id → month(1-12) → Set(種類)
  const put = (rid, date, kind) => {
    if (!rid || !date || +date.slice(0, 4) !== y) return;
    ((marks[rid] ||= {})[+date.slice(5, 7)] ||= new Set()).add(kind);
  };
  d.events.forEach(ev => put(ev.rule_id, ev.date, ev.type === "planned" && ev.date < d.today ? "late" : ev.type));
  d.rules.forEach(r => put(r.id, r.last_done_date, "done"));
  const overdue = new Set(d.overdue.map(r => r.rule_id));
  const curMonth = +d.today.slice(0, 4) === y ? +d.today.slice(5, 7) : 0;
  const SYM = { done: ["●", "実施済み"], planned: ["◎", "予定"], late: ["◎", "予定（遅れ）"], due: ["○", "期限"], projected: ["◌", "見込み"] };
  const cell = (r, m) => {
    const set = marks[r.id]?.[m];
    let inner = set ? ["done", "late", "planned", "due", "projected"].filter(k => set.has(k)).map(k => `<span class="ym ym-${k}" title="${SYM[k][1]}">${SYM[k][0]}</span>`).join("") : "";
    if (!inner && overdue.has(r.id) && m === curMonth) inner = `<span class="ym ym-over" title="期限超過">⚠</span>`;
    return `<td class="ym-cell ${m === curMonth ? "cur" : ""}">${inner}</td>`;
  };
  const byCode = [...d.rules].sort((x, z) => (x.equipment_code || "ZZZ").localeCompare(z.equipment_code || "ZZZ") || x.equipment_id - z.equipment_id);
  const groups = groupBy(byCode, r => String(r.equipment_id));
  const eqName = r => `${r.equipment_code || ""} ${r.equipment_nickname || r.equipment_name}`.trim();
  $("#cal-body").innerHTML = `
    <div class="filters ym-legend">${Object.entries(SYM).filter(([k]) => k !== "late").map(([k, [s, l]]) => `<span><span class="ym ym-${k}">${s}</span> ${l}</span>`).join("")}
      <span><span class="ym ym-over">⚠</span> 期限超過（今月に表示）</span>
      <span class="muted">月の見出しを押すとその月のカレンダーを開きます</span></div>
    ${d.rules.length ? `<div class="table-wrap"><table class="list plain year-plan"><thead><tr>
      <th>設備</th><th>項目</th><th>間隔</th>${Array.from({ length: 12 }, (_, i) => `<th class="ym-head ${i + 1 === curMonth ? "cur" : ""}" data-month="${i + 1}">${i + 1}月</th>`).join("")}
    </tr></thead><tbody>
      ${groups.map(([, rs]) => rs.map((r, i) => `<tr>
        ${i === 0 ? `<td rowspan="${rs.length}" class="eqcol"><a href="#/equipment/${r.equipment_id}">${h(eqName(r))}</a></td>` : ""}
        <td><a href="#" data-rule-open="${r.id}">${h(r.title)}</a>${overdue.has(r.id) ? ` ${lvBadge("over", "超過")}` : ""}</td>
        <td class="nowrap muted">${ruleInterval(r)}</td>
        ${Array.from({ length: 12 }, (_, m) => cell(r, m + 1)).join("")}
      </tr>`).join("")).join("")}
    </tbody></table></div>` : `<p class="empty">定期項目がありません。<a href="#/plans">交換アラート</a>から追加してください</p>`}`;
  $$(".ym-head").forEach(th => th.addEventListener("click", () => {
    setCalMode("month");
    calState.ym = `${y}-${pad2(th.dataset.month)}`;
    $(`#cal-mode input[value="month"]`).checked = true;
    drawMonth();
  }));
  $$("[data-rule-open]").forEach(a => a.addEventListener("click", e => { e.preventDefault(); openRuleActions(+a.dataset.ruleOpen); }));
}

/* ================================================================ 設備台帳 */
function equipmentOptions(filter, selected) {
  const groups = {};
  state.equipment.filter(filter).forEach(e => (groups[e.area || "未分類"] ||= []).push(e));
  const opt = e => `<option value="${e.id}" ${selected == e.id ? "selected" : ""}>${h((e.code ? e.code + " " : "") + eqTitle(e))}${e.status === "廃止" ? "（廃止）" : ""}</option>`;
  const names = Object.keys(groups);
  if (names.length === 1) return groups[names[0]].map(opt).join("");
  return names.map(a => `<optgroup label="${h(a)}">${groups[a].map(opt).join("")}</optgroup>`).join("");
}

async function loadEquipment(force) {
  if (!state.meta) state.meta = await api("/meta");
  if (force || !state.equipment.length) state.equipment = await api("/equipment");
  return state.equipment;
}

const eqTitle = e => e.nickname || e.name;
const eqPrefs = (() => {
  const def = { view: "card", group: "area", retired: false };
  try { return { ...def, ...JSON.parse(localStorage.getItem("maint-eq-prefs") || "{}") }; } catch { return def; }
})();
function saveEqPrefs() {
  try { localStorage.setItem("maint-eq-prefs", JSON.stringify(eqPrefs)); } catch { /* 保存できなくても動作には影響しない */ }
}
const eqCollapsed = new Set();

/* 配列を key ごとにまとめる（並び順は order の順、なければ出てきた順） */
function groupBy(list, key, order = []) {
  const map = new Map(order.map(k => [k, []]));
  list.forEach(x => { const k = key(x) || "その他"; if (!map.has(k)) map.set(k, []); map.get(k).push(x); });
  return [...map].filter(([, v]) => v.length);
}

/* 種類ごとの色（台帳の見出し・カード・種類チップで同じ色を使う。隣り合う種類は色相を離す） */
const CAT_COLORS = {
  "肉処理": "#d35400", "玉葱": "#d6567a", "配合・混合": "#b7950b", "成型": "#8e44ad", "加熱・殺菌": "#c0392b",
  "冷凍・冷蔵・解凍": "#3498db", "包装・充填・計数": "#16a085", "検査機（X線・金検）": "#34495e", "細菌検査": "#a93f7a",
  "品質管理": "#5b6abf", "搬送": "#6d8b2f", "洗浄": "#17a2b8", "ボイラー・蒸気": "#a0522d",
  "給水・圧縮空気": "#1a5276", "空調・換気": "#58a55c", "排水処理": "#7f6a4f", "その他": "#8a8984",
};
const catStyle = c => `style="--cat:${CAT_COLORS[c] || CAT_COLORS["その他"]}"`;

function alertChips(list) {
  const over = list.reduce((s, e) => s + e.alerts.over, 0);
  const soon = list.reduce((s, e) => s + e.alerts.soon, 0);
  return `${over ? lvBadge("over", `⚠ 期限超過 ${over}`) : ""}${soon ? lvBadge("soon", `● まもなく ${soon}`) : ""}`;
}

function eqCard(e) {
  return `<div class="eq-card ${e.status === "廃止" ? "retired" : ""}" data-eq="${e.id}" ${catStyle(e.category)}>
    <div class="eq-name">${h(eqTitle(e))}${e.status === "廃止" ? ' <span class="lv unknown">廃止</span>' : ""}</div>
    ${e.nickname ? `<div class="eq-formal" title="${h(e.name)}">${h(e.name)}</div>` : ""}
    <div class="eq-meta">${e.code ? `<span class="code">${h(e.code)}</span>` : ""}<span title="全${e.record_count}件のうち故障${e.failure_count}件">故障 ${e.failure_count}/${e.record_count}件</span><span>最終 ${h(fmtDate(e.last_date) || "—")}</span></div>
    ${e.alerts.over || e.alerts.soon || e.current_hours != null ? `<div class="eq-badges">${alertChips([e])}${e.current_hours != null ? `<span class="lv unknown">メーター ${e.current_hours}h</span>` : ""}</div>` : ""}
  </div>`;
}

function eqTable(list) {
  return `<div class="table-wrap"><table class="list responsive eq-table"><thead><tr>
    <th>設備No</th><th>通称</th><th>正式名</th><th>メーカー</th><th class="num">故障</th><th class="num">履歴</th><th>最終作業</th><th>アラート</th>
  </tr></thead><tbody>${list.map(e => `<tr data-eq="${e.id}" class="${e.status === "廃止" ? "retired" : ""}">
    <td class="code nowrap" data-label="設備No">${h(e.code || "—")}</td>
    <td data-label="通称"><strong>${h(eqTitle(e))}</strong>${e.status === "廃止" ? ' <span class="lv unknown">廃止</span>' : ""}</td>
    <td class="clip muted" data-label="正式名">${e.nickname ? h(e.name) : ""}</td>
    <td class="clip" data-label="メーカー">${h(e.maker)}</td>
    <td class="num" data-label="故障">${e.failure_count}</td>
    <td class="num" data-label="履歴">${e.record_count}</td>
    <td class="nowrap" data-label="最終作業">${h(fmtDate(e.last_date) || "—")}</td>
    <td data-label="アラート">${alertChips([e])}</td>
  </tr>`).join("")}</tbody></table></div>`;
}

async function renderEquipment(id) {
  if (id) return renderEquipmentDetail(+id);
  const all = await loadEquipment(true);
  // 設備の画面のパンくずから来たときは、その種類で絞り込んで、押した分類の枠まで移動する
  const focus = state.eqFocus;
  state.eqFocus = null;
  let category = focus?.category || "";
  view.innerHTML = `
    <div class="toolbar">
      <div class="search"><span>🔍</span><input id="eq-q" type="search" placeholder="通称・正式名・設備No・メーカーで絞り込み"></div>
      <a class="btn" href="/api/equipment/export.xlsx" download>Excel出力</a>
      <button class="btn" id="eq-import">Excel取込</button>
      <button class="btn primary lg" id="new-eq">設備を追加</button>
    </div>
    <div class="filters eq-controls">
      <span class="ctl-label">まとめ方</span>
      <div class="seg small" id="eq-group">
        <label><input type="radio" name="eq-group" value="area" ${eqPrefs.group === "area" ? "checked" : ""}>エリア → 種類</label>
        <label><input type="radio" name="eq-group" value="category" ${eqPrefs.group === "category" ? "checked" : ""}>種類だけ</label>
      </div>
      <span class="ctl-label">表示</span>
      <div class="seg small" id="eq-view">
        <label><input type="radio" name="eq-view" value="card" ${eqPrefs.view === "card" ? "checked" : ""}>カード</label>
        <label><input type="radio" name="eq-view" value="list" ${eqPrefs.view === "list" ? "checked" : ""}>一覧</label>
      </div>
      <label><input type="checkbox" id="eq-retired" ${eqPrefs.retired ? "checked" : ""}> 廃止設備も表示</label>
      <span class="spacer"></span>
      <button class="btn small" id="eq-open">すべて開く</button>
      <button class="btn small" id="eq-close">すべて閉じる</button>
    </div>
    <div class="cat-chips" id="cat-chips"></div>
    <div id="eq-body"></div>`;

  const itemsHtml = list => eqPrefs.view === "list" ? eqTable(list) : `<div class="eq-grid">${list.map(eqCard).join("")}</div>`;
  /* 小分類の枠。小分類は「X線／Aライン」のように「／」で区切ると枠の中にさらに枠を作る。
     depth 段目の言葉で分け、その段に言葉のない設備は最後に「その他」 */
  const subPath = eqSubPath;
  const subsHtml = (key, list, depth, order) => {
    if (!list.some(e => subPath(e)[depth])) return itemsHtml(list);
    // 枠の並びは db.py の SUBGROUP_ORDER の順、なければ稼働中の設備の順（廃止を表示しても枠の順が変わらないように）。
    // ただし SUBGROUP_ORDER にない枠は、英数字で始まるもの（Aライン・Bライン など）を名前順で先に、
    // それ以外はその後ろに、「その他」という名前の枠は最後に置く
    const active = [...list].sort((a, b) => (a.status === "廃止") - (b.status === "廃止"));
    const seg = e => subPath(e)[depth];
    let subs = groupBy([...active.filter(seg), ...active.filter(e => !seg(e))], seg, order);
    const alnum = s => /^[A-Za-z0-9]/.test(norm(s));
    const named = subs.filter(([s, l]) => seg(l[0]) && s !== "その他");
    if (!order.length || named.every(([s]) => alnum(s))) {
      subs = [...named.filter(([s]) => alnum(s)).sort(([a], [b]) => norm(a).localeCompare(norm(b), "ja", { numeric: true })),
        ...named.filter(([s]) => !alnum(s)),
        ...subs.filter(([s, l]) => !seg(l[0]) || s === "その他")];
    }
    return `<div class="eq-subs">${subs.map(([s, l]) => {
      const k = `${key}|${s}`;
      return `<details class="eq-sub" data-key="${h(k)}" ${eqCollapsed.has(k) ? "" : "open"}>
        <summary><span class="s-title">${h(s)}</span><span class="g-count">${l.length}台</span>${alertChips(l)}</summary>
        ${seg(l[0]) ? subsHtml(k, l, depth + 1, []) : itemsHtml(l)}
      </details>`;
    }).join("")}</div>`;
  };
  /* 種類の枠 */
  const groupHtml = (key, label, list, level) => `
    <details class="eq-group lv${level}" data-key="${h(key)}" ${catStyle(label)} ${eqCollapsed.has(key) ? "" : "open"}>
      <summary><span class="g-title">${h(label)}</span><span class="g-count">${list.length}台</span>${alertChips(list)}</summary>
      ${subsHtml(key, list, 0, state.meta.subgroup_order?.[label] || [])}
    </details>`;

  const draw = () => {
    const q = norm($("#eq-q").value).toLowerCase();
    const base = all.filter(e => inArea(e) && (eqPrefs.retired || e.status !== "廃止") &&
      (!q || norm([e.code, e.name, e.nickname, e.maker, e.vendor_name, e.category, e.subgroup].join(" ")).toLowerCase().includes(q)));
    // 種類チップ（件数つき）
    const cats = groupBy(base, e => e.category, state.meta.categories);
    $("#cat-chips").innerHTML = `<button class="chip ${category ? "" : "on"}" data-cat="">すべて <b>${base.length}</b></button>` +
      cats.map(([c, l]) => `<button class="chip cat ${category === c ? "on" : ""}" data-cat="${h(c)}" ${catStyle(c)}>${h(c)} <b>${l.length}</b></button>`).join("");
    $$("#cat-chips .chip").forEach(b => b.addEventListener("click", () => { category = b.dataset.cat; draw(); }));

    const list = base.filter(e => !category || e.category === category);
    if (!list.length) { $("#eq-body").innerHTML = `<p class="empty">該当する設備はありません</p>`; return; }
    const byCat = items => groupBy(items, e => e.category, state.meta.categories);
    let html;
    if (eqPrefs.group === "area" && !state.area) {
      html = groupBy(list, e => e.area, state.meta.areas).map(([area, items]) => `
        <section class="eq-area">
          <h2 class="area-title">${h(area)} <span class="g-count">${items.length}台</span>${alertChips(items)}</h2>
          ${byCat(items).map(([c, l]) => groupHtml(`${area}|${c}`, c, l, 2)).join("")}
        </section>`).join("");
    } else {
      html = byCat(list).map(([c, l]) => groupHtml(`*|${c}`, c, l, 1)).join("");
    }
    // 検索中・種類で絞り込み中は全部開いて見せる
    $("#eq-body").innerHTML = html;
    if (q || category) $$("#eq-body details").forEach(d => (d.open = true));
    $$("#eq-body details").forEach(d => d.addEventListener("toggle", () => {
      if (q || category) return;
      d.open ? eqCollapsed.delete(d.dataset.key) : eqCollapsed.add(d.dataset.key);
    }));
    bindRowClicks($("#eq-body"));
  };

  $("#eq-q").addEventListener("input", draw);
  $$("#eq-group input").forEach(r => r.addEventListener("change", () => { eqPrefs.group = r.value; saveEqPrefs(); draw(); }));
  $$("#eq-view input").forEach(r => r.addEventListener("change", () => { eqPrefs.view = r.value; saveEqPrefs(); draw(); }));
  $("#eq-retired").addEventListener("change", e => { eqPrefs.retired = e.target.checked; saveEqPrefs(); draw(); });
  $("#eq-open").addEventListener("click", () => { $$("#eq-body details").forEach(d => (d.open = true)); });
  $("#eq-close").addEventListener("click", () => { $$("#eq-body details").forEach(d => (d.open = false)); });
  $("#new-eq").addEventListener("click", () => openEquipmentForm(null));
  $("#eq-import").addEventListener("click", () => openXlsxImport(EQUIPMENT_IMPORT));
  draw();
  if (focus) {
    const key = [eqPrefs.group === "area" && !state.area ? focus.area : "*", focus.category, ...focus.path].join("|");
    const target = $$("#eq-body details").find(d => d.dataset.key === key);
    if (target) {
      target.scrollIntoView({ block: "start" });
      target.classList.add("flash");
      setTimeout(() => target.classList.remove("flash"), 2000);
    }
  }
}

/* 小分類を段ごとに分ける（「X線／Aライン」→ ["X線", "Aライン"]） */
function eqSubPath(e) {
  return (e.subgroup || "").split(/\s*[\/／]\s*/).filter(Boolean);
}

/* 設備の画面の上のリンク。「← 設備台帳へ戻る」「← ひとつ上の分類へ戻る」と、エリア ＞ 種類 ＞ 小分類… のパンくず */
function eqCrumbs(eq) {
  const path = eqSubPath(eq);
  const levels = [{ label: eq.category, path: [] }, ...path.map((s, i) => ({ label: s, path: path.slice(0, i + 1) }))];
  const link = (lv, i) => `<a href="#/equipment" data-focus="${i}">${h(lv.label)}</a>`;
  return {
    levels,
    html: `<div class="eq-nav">
      <a class="back" href="#/equipment">← 設備台帳へ戻る</a>
      ${eq.category ? `<a class="back" href="#/equipment" data-focus="${levels.length - 1}">← ${h(levels.at(-1).label)} へ戻る</a>` : ""}
      <span class="muted crumb">${h(eq.area)}${eq.category ? ` ＞ ${levels.map(link).join(" ＞ ")}` : ""}</span>
    </div>`,
  };
}

/* 半角カナ・全角英数をそろえる（サーバー側の norm と同じ考え方） */
function norm(s) {
  return String(s ?? "").normalize("NFKC").trim();
}

/* 設備台帳の変更履歴（ふだんは閉じておく。同じ時刻・同じ人の変更は 1 行にまとめる） */
const EQ_FIELD_LABELS = {
  code: "設備No", name: "正式名", nickname: "通称", category: "種類", subgroup: "小分類", model: "型式", maker: "メーカー",
  vendor_id: "取引業者", supplier: "納入業者", asset_no: "資産No", serial_no: "製造番号", manufactured: "製造年",
  delivered: "納入年月日", renewed: "更新年月日", area: "エリア", status: "状態", note: "メモ", current_hours: "アワーメーター", files: "添付ファイル",
};
/* 変更内容の行（「設備No: 空欄 → K9」）。追加のときは field が空 */
function eqChangeLines(items) {
  const val = v => v == null ? '<span class="muted">（空欄）</span>' : h(v);
  return items.map(c => c.field
    ? `<div><strong>${h(EQ_FIELD_LABELS[c.field] || c.field)}</strong>: ${val(c.old_value)} → ${val(c.new_value)}</div>`
    : `<div>${h(c.new_value || "新しく登録")}</div>`).join("");
}
const fmtStamp = s => s.replace("T", " ").slice(0, 16);

function eqHistory(list) {
  if (!list?.length) return "";
  const groups = groupBy(list, x => `${x.changed_at}|${x.changed_by || ""}|${x.action}`);
  return `<details class="eq-history card" style="margin-top:18px">
    <summary><strong>設備台帳の変更履歴</strong> <span class="muted">（${groups.length}件）</span></summary>
    <div class="table-wrap"><table class="list responsive"><thead><tr><th>日時</th><th>記入者</th><th>操作</th><th>内容</th></tr></thead><tbody>
      ${groups.map(([, items]) => { const x = items[0]; return `<tr style="cursor:default">
        <td class="nowrap" data-label="日時">${h(fmtStamp(x.changed_at))}</td>
        <td data-label="記入者">${h(x.changed_by || "—")}</td>
        <td class="nowrap" data-label="操作">${h(x.action)}</td>
        <td data-label="内容">${eqChangeLines(items)}</td>
      </tr>`; }).join("")}
    </tbody></table></div>
  </details>`;
}

async function renderEquipmentDetail(id) {
  const [eq, recs] = await Promise.all([api(`/equipment/${id}`), api(`/records?equipment_id=${id}`)]);
  $("#page-title").textContent = eqTitle(eq);
  const crumbs = eqCrumbs(eq);
  view.innerHTML = `
    ${crumbs.html}
    <div class="grid cols-2">
      <div class="card">
        <h3>${h(eq.code || "設備No未採番")} ${h(eqTitle(eq))} ${eq.status === "廃止" ? '<span class="lv unknown">廃止</span>' : ""}</h3>
        <dl class="info">
          <dt>正式名</dt><dd>${h(eq.name)}</dd>
          <dt>エリア・種類</dt><dd>${h(eq.area)} ／ ${h(eq.category)}${eq.subgroup ? ` ／ ${h(eq.subgroup)}` : ""}</dd>
          <dt>型式</dt><dd>${h(eq.model)}</dd>
          <dt>メーカー</dt><dd>${h(eq.maker)}</dd>
          <dt>納入業者</dt><dd>${h(eq.supplier)}</dd>
          <dt>資産No</dt><dd class="code">${h(eq.asset_no)}</dd>
          <dt>製造番号</dt><dd>${h(eq.serial_no)}</dd>
          <dt>製造年</dt><dd>${h(eq.manufactured)}</dd>
          <dt>納入年月日</dt><dd>${h(eq.delivered)}</dd>
          ${eq.renewed ? `<dt>更新年月日</dt><dd>${fmtDate(eq.renewed)}</dd>` : ""}
          <dt>メモ</dt><dd>${h(eq.note)}</dd>
          <dt>添付ファイル</dt><dd>${eq.files.length ? `<div class="rf-list">${eq.files.map(f => `<span class="rf-item"><a href="/record-files/${h(f.file)}" target="_blank" rel="noopener"><span class="rf-name"><span class="rf-type">${/\.pdf$/i.test(f.name) ? "PDF" : "写真"}</span>${h(f.name)}</span></a></span>`).join("")}</div>` : `<span class="muted">なし</span>`}</dd>
        </dl>
        <div style="margin-top:12px"><button class="btn small" id="edit-eq">設備情報を編集</button> <button class="btn small" id="copy-eq">この設備をコピー</button></div>
      </div>
      <div class="card">
        <h3>取引業者</h3>
        ${eq.vendor_name ? `<dl class="info">
          <dt>会社名</dt><dd>${h(eq.vendor_name)}</dd>
          <dt>担当者</dt><dd>${h(eq.vendor_contact)}</dd>
          <dt>TEL</dt><dd>${eq.vendor_tel ? `<a href="tel:${h(eq.vendor_tel)}">${h(eq.vendor_tel)}</a>` : ""}</dd>
          <dt>携帯</dt><dd>${eq.vendor_mobile ? `<a href="tel:${h(eq.vendor_mobile)}">${h(eq.vendor_mobile)}</a>` : ""}</dd>
          <dt>FAX</dt><dd>${h(eq.vendor_fax)}</dd>
          <dt>住所</dt><dd>${h(eq.vendor_address)}</dd>
        </dl>` : `<p class="empty">未登録</p>`}
        <h3 style="margin-top:18px">アワーメーター</h3>
        <form id="hours-form" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <input type="number" step="0.1" min="0" name="current_hours" value="${h(eq.current_hours ?? "")}" placeholder="現在値 (h)" inputmode="decimal" style="width:140px;padding:8px;border:1px solid #cfcec9;border-radius:6px">
          <button class="btn primary">更新</button>
          <span class="muted" style="font-size:13px">${eq.hours_updated ? `最終更新 ${fmtDate(eq.hours_updated)}` : "未入力"}</span>
        </form>
      </div>
    </div>

    <div class="section-title"><h2>定期交換・点検項目 <span class="muted" style="font-size:13px;font-weight:normal">（臨時の修理も登録できます）</span></h2><button class="btn small" id="add-rule">項目を追加</button></div>
    ${eq.rules.length ? `<div class="table-wrap"><table class="list responsive"><thead><tr><th>状態</th><th>項目</th><th>間隔</th><th>前回</th><th>次回期限</th><th>稼働時間</th></tr></thead><tbody>
      ${eq.rules.map(r => `<tr data-rule="${r.id}" style="${r.active ? "" : "opacity:.5"}"><td>${lvBadge(r.level)}${ruleOff(r)}</td><td><strong>${h(r.title)}</strong></td>
        <td class="nowrap">${ruleInterval(r)}</td>
        <td class="nowrap">${fmtDate(r.last_done_date) || "—"}</td>
        <td class="nowrap">${fmtDate(r.due_date) || "—"}</td>
        <td>${r.interval_hours ? hoursMeter(r) : "—"}</td></tr>`).join("")}
    </tbody></table></div>` : `<p class="muted">登録なし</p>`}

    ${eq.parts.length ? `<div class="section-title"><h2>専用部品</h2></div>
    <div class="table-wrap"><table class="list responsive"><thead><tr><th>シリアル</th><th>種別</th><th>状態</th><th>研磨回数</th><th>保管場所</th></tr></thead><tbody>
      ${eq.parts.map(p => `<tr data-part="${p.id}"><td class="code">${h(p.serial)}</td><td>${h(p.part_type)}</td><td>${h(p.status)}</td><td>${grindMeter(p)}</td><td>${h(p.location || "")}</td></tr>`).join("")}
    </tbody></table></div>` : ""}

    ${eq.catalog.length ? `<div class="section-title"><h2>交換部品・単価（${eq.catalog.length}件）</h2><a class="btn small" href="#/parts/catalog">部品一覧へ</a></div>
    <div class="table-wrap"><table class="list responsive"><thead><tr><th>部品名</th><th class="num">単価</th><th class="num">数量</th><th>保管場所</th><th>備考</th></tr></thead><tbody>
      ${eq.catalog.map(c => `<tr style="cursor:default"><td data-label="部品名"><strong>${h(c.name)}</strong></td><td class="num nowrap" data-label="単価">${c.unit_price != null ? yen(c.unit_price) : '<span class="muted">未登録</span>'}</td><td class="num" data-label="数量">${c.qty != null ? fmtNum(c.qty) : ""}</td><td data-label="保管場所">${h(c.location || "")}</td><td class="clip" data-label="備考">${h([c.note, c.memo].filter(Boolean).join(" ／ "))}</td></tr>`).join("")}
    </tbody></table></div>` : ""}

    ${eqHistory(eq.history)}

    ${eq.losses.length ? `<div class="section-title"><h2>ロス（${eq.losses.length}件・ロス金額 ${yen(sum(eq.losses, "loss_amount")) || "¥0"}）</h2><a class="btn small" href="#/losses">ロス調査へ</a></div>
    <div class="table-wrap"><table class="list responsive"><thead><tr><th>製造日</th><th>ロス</th><th>発生状況・原因</th><th class="num">停止</th><th class="num">ロス金額</th></tr></thead><tbody>
      ${eq.losses.map(l => `<tr data-loss="${l.id}">
        <td class="nowrap" data-label="製造日">${fmtDate(l.occurred_date)}${unconfirmedChip(l)}</td>
        <td data-label="ロス">${lossTypeBadge(l.loss_type)} <span class="muted small">${h(l.cause_type || "")}${l.recurrence === "再発" ? ' ・<strong class="recur">再発</strong>' : ""}</span></td>
        <td class="clip" data-label="発生状況・原因">${h(l.situation || "")}${l.direct_cause ? ` <span class="muted">／${h(l.direct_cause)}</span>` : ""}</td>
        <td class="num nowrap" data-label="停止">${l.stop_min != null ? `${fmtNum(l.stop_min)}分` : ""}</td>
        <td class="num nowrap" data-label="ロス金額">${yen(l.loss_amount)}</td></tr>`).join("")}
    </tbody></table></div>` : ""}

    <div class="section-title"><h2>稟議（${eq.ringi.length}件）</h2><button class="btn small" id="add-ringi">この設備の稟議を起案</button></div>
    ${eq.ringi.length ? `<div class="table-wrap"><table class="list responsive"><thead><tr><th>稟議番号</th><th>起案日</th><th>件名</th><th class="num">投資金額</th><th>状態</th></tr></thead><tbody>
      ${eq.ringi.map(g => `<tr data-ringi="${g.id}"><td class="nowrap" data-label="稟議番号">${ringiNo(g)}</td><td class="nowrap" data-label="起案日">${fmtDate(g.drafted_on)}</td>
        <td data-label="件名"><strong>${h(g.title)}</strong> <span class="muted small">${h(g.purpose || "")}</span></td><td class="num nowrap" data-label="投資金額">${senYen(g.amount)}</td>
        <td class="nowrap" data-label="状態">${ringiBadge(g.status)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">なし</p>`}

    <div class="section-title"><h2 id="rec-count">作業履歴（${recs.length}件）</h2><button class="btn primary" id="add-rec">作業を記録</button></div>
    ${recs.length ? `<form class="toolbar rec-tools" id="rec-search">
      <div class="search"><span>🔍</span><input id="rec-q" type="search" placeholder="作業内容・原因・結果・対策・作業者・日付で絞り込み" aria-label="作業履歴を検索"></div>
      <button type="submit" class="btn primary">検索</button>
    </form>
    <div class="rec-kinds" id="rec-kinds" role="group" aria-label="区分で絞り込み"></div>` : ""}
    <div class="card"><ul class="timeline" id="rec-list"></ul></div>`;

  /* 作業履歴の絞り込み（スペース区切りで AND 検索） */
  const recText = r => norm([r.done_date, r.date_raw, r.kind, r.status, r.content, r.reason, r.result,
    r.countermeasure, r.author, r.part_serial, r.rule_title, r.file_names].filter(Boolean).join(" ")).toLowerCase();
  /* 区分（定期・不定期など）のボタン。件数つき。「すべて」= 空 */
  const NO_KIND = "区分なし";
  const kindOf = r => r.kind || NO_KIND;
  const kindList = [...new Set(["定期", "不定期", ...recs.map(kindOf)])].filter(k => recs.some(r => kindOf(r) === k));
  let recKind = "";
  const drawKinds = () => {
    const box = $("#rec-kinds");
    if (!box) return;
    box.innerHTML = [["", "すべて", recs.length], ...kindList.map(k => [k, k, recs.filter(r => kindOf(r) === k).length])]
      .map(([k, label, n]) => `<button type="button" class="chip${k === recKind ? " on" : ""}" data-rec-kind="${h(k)}" aria-pressed="${k === recKind}">${h(label)} <b>${n}</b></button>`).join("");
  };
  const drawRecs = () => {
    const words = norm($("#rec-q")?.value).toLowerCase().split(/\s+/).filter(Boolean);
    const hit = recs.filter(r => (!recKind || kindOf(r) === recKind) && (!words.length || (t => words.every(w => t.includes(w)))(recText(r))));
    $("#rec-count").textContent = words.length || recKind ? `作業履歴（${hit.length} / ${recs.length}件）` : `作業履歴（${recs.length}件）`;
    $("#rec-list").innerHTML = hit.map(r => timelineItem({ ...r, equipment_name: "" })).join("")
      || `<li class="muted">${recs.length ? "該当する履歴なし" : "履歴なし"}</li>`;
    bindRowClicks($("#rec-list"));
  };
  // パンくず: 押した分類を覚えてから設備台帳へ（リンク先の #/equipment への移動はブラウザに任せる）
  $$(".eq-nav [data-focus]").forEach(a => a.addEventListener("click", () => {
    state.eqFocus = { area: eq.area, category: eq.category, path: crumbs.levels[+a.dataset.focus].path };
  }));
  $("#edit-eq").addEventListener("click", () => openEquipmentForm(eq));
  $("#copy-eq").addEventListener("click", () => openEquipmentForm(null, eq));
  $("#add-rule").addEventListener("click", () => openRuleForm(null, { equipment_id: id }));
  $("#add-rec").addEventListener("click", () => openRecordForm(null, { equipment_id: id }));
  $("#add-ringi").addEventListener("click", () => openRingiForm(null, { equipment_ids: [id] }));
  $$("[data-ringi]").forEach(tr => tr.addEventListener("click", () => (location.hash = `#/ringi/${tr.dataset.ringi}`)));
  $$("[data-loss]").forEach(tr => tr.addEventListener("click", () => openLossForm(+tr.dataset.loss)));
  $("#hours-form").addEventListener("submit", async e => {
    e.preventDefault();
    try {
      await api(`/equipment/${id}/hours`, { method: "PUT", body: { current_hours: e.target.current_hours.value } });
      toast("アワーメーターを更新しました");
      router();
    } catch (ex) { toast(ex.message); }
  });
  bindRowClicks();
  drawKinds();
  drawRecs();  // 履歴のクリックは drawRecs 側で付ける（上の bindRowClicks と二重にしない）
  $("#rec-q")?.addEventListener("input", drawRecs);  // 打つたびにも絞り込む（検索ボタン・Enter でも同じ）
  $("#rec-search")?.addEventListener("submit", e => { e.preventDefault(); drawRecs(); });
  $("#rec-kinds")?.addEventListener("click", e => {
    const b = e.target.closest("[data-rec-kind]");
    if (!b) return;
    recKind = b.dataset.recKind;
    drawKinds();
    drawRecs();
  });
}

/* src を渡すとその設備をコピーした内容で「追加」の画面を開く（1台ごとに違う設備No・資産No・製造番号などは空にする） */
async function openEquipmentForm(eq, src) {
  const [vendors] = await Promise.all([api("/vendors"), loadEquipment()]);  // 設備一覧は小分類の入力候補に使う
  const e = eq || (src ? { ...src, code: "", asset_no: "", serial_no: "", manufactured: "", delivered: "", renewed: "", status: "稼働" }
    : { status: "稼働", area: "前処理" });
  const f = (name, label, cls = "") => `<label class="field ${cls}"><span>${label}</span><input name="${name}" value="${h(e[name] ?? "")}"></label>`;
  const copyRules = src?.rules?.length
    ? `<label class="field full"><span><input type="checkbox" name="copy_rules_from" value="${src.id}" checked> 定期交換・点検項目もコピーする（${src.rules.length}件。前回実施日は空になります）</span></label>` : "";
  openModal(eq ? "設備情報の編集" : src ? `「${eqTitle(src)}」をコピーして追加` : "設備を追加", `
    <div class="form-grid">
      ${f("code", "設備No")}${f("nickname", "通称（現場での呼び名）")}
      ${f("name", "正式名 *", "full")}
      <label class="field"><span>種類</span><select name="category">${state.meta.categories.map(c => `<option ${e.category === c ? "selected" : ""}>${h(c)}</option>`).join("")}</select></label>
      <label class="field"><span>小分類</span><input name="subgroup" value="${h(e.subgroup ?? "")}" list="subgroup-list" placeholder="例：サイレントカッター、X線／Aライン"><span class="hint">同じ言葉の設備が種類の中で 1 つの枠にまとまります。「／」で区切ると枠の中にさらに枠を作ります</span></label>
      <datalist id="subgroup-list">${[...new Set(state.equipment.map(x => x.subgroup).filter(Boolean))].map(s => `<option value="${h(s)}">`).join("")}</datalist>
      ${f("model", "型式")}${f("maker", "メーカー")}
      ${f("supplier", "納入業者名")}
      <label class="field"><span>取引業者</span><select name="vendor_id"><option value="">なし</option>${vendors.map(v => `<option value="${v.id}" ${e.vendor_id == v.id ? "selected" : ""}>${h(v.name)}</option>`).join("")}</select></label>
      ${f("asset_no", "資産No")}${f("serial_no", "製造番号")}
      ${f("manufactured", "製造年")}${f("delivered", "納入年月日")}
      ${eq ? `<label class="field"><span>更新年月日</span><input type="date" name="renewed" value="${h(e.renewed ?? "")}"><span class="hint">設備を入れ替えた・オーバーホールした日。日付を入れて保存すると作業履歴にも「設備更新」として残ります</span></label>
      <label class="field"><span>更新の内容</span><input name="renewal_note" placeholder="例：新機種へ入替、オーバーホール"><span class="hint">作業履歴の実施内容に入ります（空欄でも可）</span></label>` : ""}
      <label class="field"><span>状態</span><select name="status"><option ${e.status === "稼働" ? "selected" : ""}>稼働</option><option ${e.status === "廃止" ? "selected" : ""}>廃止</option></select></label>
      ${f("area", "エリア")}
      <label class="field full"><span>メモ</span><textarea name="note">${h(e.note || "")}</textarea></label>
      ${fileAttachField("取扱説明書・図面・銘板や設備の写真など")}
      ${copyRules}
    </div><p class="err" id="form-err" hidden></p>`, `
    ${footAuthorField()}<button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">保存</button>`);
  const pending = bindFileAttach(eq?.files || [], "/equipment-files");  // コピーのときは元の設備のファイルを引き継がない
  const form = $("#modal-form");
  $("#foot-author").addEventListener("input", e => e.target.classList.remove("invalid"));
  form.onsubmit = async ev => {
    ev.preventDefault();
    if (!takeFootAuthor($("#form-err"))) return;
    const data = Object.fromEntries(new FormData(form));
    try {
      let eqId = eq?.id;
      if (eq) await api(`/equipment/${eq.id}`, { method: "PUT", body: data });
      else { eqId = (await api("/equipment", { method: "POST", body: data })).id; location.hash = `#/equipment/${eqId}`; }
      state.equipment = [];
      if (pending.length) {
        const fd = new FormData();
        pending.forEach(f => fd.append("file", f));
        try { await api(`/equipment/${eqId}/files`, { method: "POST", body: fd }); }
        catch (ex) {  // 設備情報は保存できているので、開き直してファイルだけ付け直してもらう
          closeModal(); router();
          toast(`設備情報は保存しましたが、ファイルを添付できませんでした: ${ex.message}`, 6000);
          return;
        }
      }
      closeModal(); toast(pending.length ? `保存しました（ファイル ${pending.length} 件を添付）` : "保存しました"); router();
    } catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  };
}

/* ================================================================ 測定機器（秤量器など。「測定機器毎の管理台帳」） */
const instState = { kind: "", q: "", status: "active", rank: "" };
const INST_ACTIVE = ["使用中", "故障中", "予備"];
const INST_ST_CLASS = { 使用中: "ok", 故障中: "over", 運休: "soon", 予備: "unknown", 廃棄: "none", 欠番: "none" };
const instBadge = s => `<span class="lv ${INST_ST_CLASS[s] || "unknown"}">${h(s || "")}</span>`;
let instMeta = null;
/* 項目名は種類ごとに読み替える（秤量器の「最大秤量」はノギスでは「使用範囲」など） */
const instLabel = (kind, key, def) => instMeta?.labels?.[kind]?.[key] || def;
async function loadInstMeta() { return (instMeta ||= await api("/instruments/meta")); }

async function renderInstruments(id) {
  const [list] = await Promise.all([api("/instruments" + areaQS()), loadInstMeta()]);
  const kinds = [...new Set([...instMeta.kinds, ...list.map(i => i.kind)])];
  if (/^c\d+$/.test(id || "")) instState.kind = CALIB_TAB;  // 新着から #/instruments/c<id> で校正記録を開いたとき
  if (!kinds.includes(instState.kind) && instState.kind !== CALIB_TAB) instState.kind = kinds[0] || "";
  const tabs = `<nav class="tabs">${[...kinds, CALIB_TAB].map(k => `<a href="#/instruments" data-kind="${h(k)}" class="${k === instState.kind ? "on" : ""}${k === CALIB_TAB ? " tab-calib" : ""}">${h(k)}</a>`).join("")}</nav>`;
  const bindTabs = () => $$(".tabs [data-kind]").forEach(a => a.addEventListener("click", e => { e.preventDefault(); instState.kind = a.dataset.kind; instState.rank = ""; renderInstruments(); }));
  if (instState.kind === CALIB_TAB) {
    view.innerHTML = `<div class="tabs-row">${tabs}</div><div id="cal-body"></div>`;
    bindTabs();
    await drawCalibrations($("#cal-body"));
    if (id) openCalibration(+id.slice(1));
    return;
  }
  view.innerHTML = `
    <div class="tabs-row">
      ${tabs}
      <div class="tabs-actions">
        <a class="btn" href="/api/instruments/export.xlsx" download>Excel出力</a>
        <button class="btn" id="inst-import">Excel取込</button>
      </div>
    </div>
    <div class="toolbar">
      <div class="search"><span>🔍</span><input id="i-q" type="search" placeholder="№・プラント・工程・メーカー・型式・メモで絞り込み" value="${h(instState.q)}"></div>
      <button class="btn primary lg" id="new-inst">追加</button>
    </div>
    <div class="filters">
      <label>状態 <select id="i-status">
        <option value="active">使用中・故障中・予備</option><option value="all">すべて</option>
        ${instMeta.statuses.map(s => `<option>${h(s)}</option>`).join("")}</select></label>
      <label>ランク <select id="i-rank"><option value="">すべて</option></select></label>
    </div>
    <div id="i-body"></div>`;
  $("#i-status").value = instState.status;
  const draw = () => {
    const inKind = list.filter(i => i.kind === instState.kind);
    const ranks = [...new Set(inKind.map(i => i.rank).filter(Boolean))].sort();
    $("#i-rank").innerHTML = `<option value="">すべて</option>` + ranks.map(r => `<option ${r === instState.rank ? "selected" : ""}>${h(r)}</option>`).join("");
    const q = norm(instState.q).toLowerCase();
    const hit = inKind.filter(i =>
      (instState.status === "all" || (instState.status === "active" ? INST_ACTIVE.includes(i.status) : i.status === instState.status)) &&
      (!instState.rank || i.rank === instState.rank) &&
      (!q || norm([i.no, i.plant, i.process, i.purpose, i.maker, i.model, i.serial_no, i.capacity, i.note, i.xls_memo, i.last_note].join(" ")).toLowerCase().includes(q)));
    const groups = groupBy(hit, i => i.area || "エリアなし（予備機など）", [...state.meta.areas, "エリアなし（予備機など）"]);
    const k = instState.kind, L = (key, def) => h(instLabel(k, key, def));
    const hasRank = inKind.some(i => i.rank);  // ノギスなどランクのない種類は列を出さない
    $("#i-body").innerHTML = groups.length ? groups.map(([g, l]) => `
      <section class="cat-group">
        <h2 class="area-title">${h(g)} <span class="g-count">${l.length}台</span></h2>
        <div class="table-wrap"><table class="list responsive inst-table"><thead><tr>
          <th>№</th>${hasRank ? "<th>ランク</th>" : ""}<th>${L("plant", "プラント")}</th><th>工程・用途</th><th>メーカー・${L("model", "型式")}</th><th class="num">${L("capacity", "最大秤量")}</th><th>${L("division", "表示目量")}</th><th>購入日</th><th>状態</th><th>最新の記録</th>
        </tr></thead><tbody>${l.map(i => `
          <tr data-inst="${i.id}">
            <td class="code" data-label="№"><strong>${h(i.no)}</strong></td>
            ${hasRank ? `<td data-label="ランク">${h(i.rank || "")}</td>` : ""}
            <td data-label="${L("plant", "プラント")}">${h(i.plant || "")}</td>
            <td data-label="工程・用途">${h([i.process, i.purpose].filter(Boolean).join("・"))}</td>
            <td data-label="メーカー・${L("model", "型式")}">${h(i.maker || "")} ${i.model || i.type ? `<span class="muted">${h([i.model, i.type].filter(Boolean).join(" "))}</span>` : ""}</td>
            <td class="num nowrap" data-label="${L("capacity", "最大秤量")}">${h(i.capacity || "")}</td>
            <td data-label="${L("division", "表示目量")}">${h(i.division || "")}</td>
            <td class="nowrap" data-label="購入日">${i.purchased ? fmtDate(i.purchased) : h(i.purchased_raw || "")}</td>
            <td data-label="状態">${instBadge(i.status)}</td>
            <td class="clip" data-label="最新の記録">${i.last_event ? `<span class="nowrap">${fmtDate(i.last_date) || "日付なし"}</span> ${h(i.last_event)} <span class="muted">${h(i.last_note || "")}</span>` : '<span class="muted">—</span>'}</td>
          </tr>`).join("")}</tbody></table></div>
      </section>`).join("") : `<p class="empty">該当する測定機器はありません</p>`;
    $$("#i-body [data-inst]").forEach(tr => tr.addEventListener("click", () => openInstrument(+tr.dataset.inst)));
  };
  bindTabs();
  let timer;
  $("#i-q").addEventListener("input", e => { clearTimeout(timer); timer = setTimeout(() => { instState.q = e.target.value; draw(); }, 200); });
  $("#i-status").addEventListener("change", e => { instState.status = e.target.value; draw(); });
  $("#i-rank").addEventListener("change", e => { instState.rank = e.target.value; draw(); });
  $("#new-inst").addEventListener("click", () => openInstrumentForm(null));
  $("#inst-import").addEventListener("click", () => openXlsxImport(INSTRUMENTS_IMPORT));
  draw();
  if (id) openInstrument(+id);  // 新着から #/instruments/<id> で開いたとき
}

const INST_INFO = [["rank", "ランク"], ["ledger_no", "台帳№"], ["plant", "プラント"], ["process", "工程"], ["purpose", "用途"],
  ["maker", "メーカー"], ["type", "方式"], ["model", "型式番号"], ["serial_no", "機器番号"], ["capacity", "最大秤量"], ["division", "表示目量"],
  ["accuracy_class", "精度等級"], ["trade_cert", "取引証明"], ["asset_no", "資産№"], ["area", "エリア"]];

async function openInstrument(id) {
  const [i] = await Promise.all([api(`/instruments/${id}`), loadInstMeta()]);
  const purchased = i.purchased ? fmtDate(i.purchased) + (i.purchased_raw && i.purchased_raw !== i.purchased ? `（${i.purchased_raw}）` : "") : i.purchased_raw;
  openModal(`${i.kind} ${i.no}${i.plant ? `　${i.plant}` : ""}`, `
    <dl class="info">
      <dt>状態</dt><dd>${instBadge(i.status)}</dd>
      ${INST_INFO.filter(([k]) => i[k]).map(([k, l]) => `<dt>${h(instLabel(i.kind, k, l))}</dt><dd>${h(i[k])}</dd>`).join("")}
      ${purchased ? `<dt>購入日</dt><dd>${h(purchased)}</dd>` : ""}
      ${i.note ? `<dt>メモ</dt><dd>${h(i.note)}</dd>` : ""}
      ${i.xls_memo ? `<dt>台帳の記載</dt><dd class="muted" style="font-size:13px">${h(i.xls_memo)}</dd>` : ""}
    </dl>
    <h3 style="margin:18px 0 8px;font-size:15px">記録を追加</h3>
    <div class="form-grid" id="iev-form">
      <label class="field"><span>内容</span><select name="event">${instMeta.events.map(e => `<option>${h(e)}</option>`).join("")}</select></label>
      <label class="field"><span>日付</span><input type="date" name="event_date" value="${state.meta.today}"></label>
      <label class="field full"><span>メモ</span><input name="note" placeholder="例：落下で画面割れ、A&D SC-60KAM を発注"></label>
      <label class="field"><span>状態も変える</span><select name="status"><option value="">変えない（${h(i.status)}）</option>${instMeta.statuses.map(s => `<option>${h(s)}</option>`).join("")}</select></label>
    </div>
    <h3 style="margin:18px 0 8px;font-size:15px">履歴 <span class="sub">${i.events.length}件</span></h3>
    <ul class="timeline">${i.events.map(ev => `<li class="${ev.event === "故障" || ev.event === "廃棄" ? "futeiki" : ""}" style="cursor:default">
      <div class="tl-date">${ev.event_date ? fmtDate(ev.event_date) : "日付なし"}${ev.date_uncertain ? `<span class="chip-uncertain" title="元の表記: ${h(ev.date_raw)}">要確認</span>` : ""}
        ・ ${h(ev.event)}${ev.author ? ` ・ ${h(ev.author)}` : ""}${ev.source === "xls" ? ' <span class="muted">（台帳から）</span>' : ""}
        ${ev.action_cal_id  // 処置記録書から作った履歴は処置記録書の方で直す・消す
          ? `<button type="button" class="btn small iev-act" data-cal="${ev.action_cal_id}" style="float:right">処置記録書を開く</button>`
          : ev.calibration_id  // 校正記録から作った履歴は検査記録の方で直す・消す
          ? `<button type="button" class="btn small iev-cal" data-cal="${ev.calibration_id}" style="float:right">検査記録を開く</button>`
          : `<button type="button" class="btn small iev-del" data-id="${ev.id}" style="float:right">削除</button>`}</div>
      ${ev.note ? `<div class="tl-title">${h(ev.note)}</div>` : ""}</li>`).join("") || '<li class="muted" style="cursor:default">記録なし</li>'}</ul>`, `
    <button type="button" class="btn left" id="edit-inst">機器情報を編集</button>
    <button type="button" class="btn" data-close>閉じる</button>
    <button type="submit" class="btn primary">記録する</button>`);
  $("#iev-form [name=event]").addEventListener("change", e => {  // 故障・廃棄・運休は状態も合わせておく
    const to = { 故障: "故障中", 廃棄: "廃棄", 運休: "運休", "新規・購入": i.status === "使用中" ? "" : "使用中", 修理: i.status === "故障中" ? "使用中" : "" }[e.target.value];
    $("#iev-form [name=status]").value = to && to !== i.status ? to : "";
  });
  $("#edit-inst").addEventListener("click", () => openInstrumentForm(i));
  $$(".iev-cal").forEach(b => b.addEventListener("click", () => openCalibration(+b.dataset.cal)));
  $$(".iev-act").forEach(b => b.addEventListener("click", () => openScaleAction(+b.dataset.cal, id)));
  $$(".iev-del").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("この記録を削除しますか？")) return;
    try { await api(`/instrument-events/${b.dataset.id}`, { method: "DELETE" }); toast("削除しました"); openInstrument(id); }
    catch (ex) { toast(ex.message); }
  }));
  $("#modal-form").onsubmit = async e => {
    e.preventDefault();
    const data = Object.fromEntries($$("#iev-form [name]").map(el => [el.name, el.value]));
    if (!data.note.trim() && data.event === "メモ") { toast("メモを入れてください"); return; }
    try {
      await api(`/instruments/${id}/events`, { method: "POST", body: data });
      closeModal(); toast("記録しました"); router();
    } catch (ex) { toast(ex.message); }
  };
}

async function openInstrumentForm(inst) {
  await loadInstMeta();
  const v = inst || { kind: instState.kind || instMeta.kinds[0], status: "使用中", area: state.area || "" };
  const f = (name, label, attrs = "") => `<label class="field"><span>${instLabel(v.kind, name, label)}</span><input name="${name}" value="${h(v[name] ?? "")}" ${attrs}></label>`;
  openModal(inst ? `${inst.kind} ${inst.no} の編集` : "測定機器を追加", `
    <div class="form-grid">
      <label class="field"><span>種類<em class="req">*</em></span><input name="kind" list="inst-kinds" value="${h(v.kind || "")}"><datalist id="inst-kinds">${instMeta.kinds.map(k => `<option value="${h(k)}">`).join("")}</datalist></label>
      ${f("no", '№<em class="req">*</em>', 'placeholder="例：前27・後44"')}
      <label class="field"><span>状態</span><select name="status">${instMeta.statuses.map(s => `<option ${s === v.status ? "selected" : ""}>${h(s)}</option>`).join("")}</select></label>
      <label class="field"><span>エリア</span><select name="area"><option value="">なし（予備機など）</option>${state.meta.areas.map(a => `<option ${a === v.area ? "selected" : ""}>${h(a)}</option>`).join("")}</select></label>
      ${f("rank", "ランク", 'placeholder="AA / A / B / C / D"')}${f("ledger_no", "台帳№")}
      ${f("plant", "プラント（置き場所）")}${f("process", "工程")}
      ${f("purpose", "用途")}${f("maker", "メーカー")}
      ${f("type", "方式", 'placeholder="電気抵抗式など"')}${f("model", "型式番号")}
      ${f("serial_no", "機器番号")}${f("capacity", "最大秤量")}
      ${f("division", "表示目量")}${f("accuracy_class", "精度等級")}
      ${f("trade_cert", "取引証明")}
      <label class="field"><span>購入日</span><input type="date" name="purchased" value="${h(v.purchased || "")}">${v.purchased_raw && !v.purchased ? `<span class="hint">台帳の表記: ${h(v.purchased_raw)}</span>` : ""}</label>
      ${f("asset_no", "資産№")}
      <label class="field full"><span>メモ</span><textarea name="note" rows="2">${h(v.note || "")}</textarea></label>
    </div><p class="err" id="form-err" hidden></p>`, `
    <button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">保存</button>`);
  const form = $("#modal-form");
  form.onsubmit = async ev => {
    ev.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    if (inst && !data.purchased && inst.purchased_raw && !inst.purchased) delete data.purchased;  // 読めない表記のまま残す
    try {
      let id = inst?.id;
      if (inst) await api(`/instruments/${inst.id}`, { method: "PUT", body: data });
      else { id = (await api("/instruments", { method: "POST", body: data })).id; instState.kind = data.kind; }
      closeModal(); toast("保存しました");
      await renderInstruments();
      openInstrument(id);
    } catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  };
}

/* ================================================================ 測定機器の校正（検査記録書。様式は calibration.py の FORMS） */
const CALIB_TAB = "校正";
const calibState = { form: "" };
let calMeta = null;
async function loadCalMeta(force) { if (force || !calMeta) calMeta = await api("/calibrations/meta"); return calMeta; }
/* 数字の入力 → 数字（空欄・読めないものは null）。全角・「−」・℃ などの単位も受け付ける（サーバーの calibration.to_num と同じ） */
const calNum = v => {
  if (v === "" || v == null) return null;
  if (typeof v === "number") return v;
  const t = String(v).replace(/℃/g, "").normalize("NFKC").replace(/[−ー‐－]/g, "-").replace(/°C|℃|秒|分|Hz|%|″|′|\s/g, "");
  return t === "" || isNaN(+t) ? null : +t;
};
const calFmt = (v, sign) => (v == null ? "" : sign && v === 0 ? "±0.0" : (sign && v > 0 ? "+" : "") + v.toFixed(1));

/* 基準温度計の補正温度（Ａ）を最小表示に合わせて処理する（0.1 そのまま / 0.5 二捨三入 / 1.0 四捨五入。保存時はサーバーで計算し直す） */
function calRound(a, step) {
  if (a == null || step == null) return null;
  const sign = a < 0 ? -1 : 1, x = Math.abs(a);
  let tenths;
  if (step === 0.1) tenths = Math.round(x * 10 + 1e-9);
  else if (step === 0.5) {
    const t = Math.round(x * 10 + 1e-9), d = t % 10;
    tenths = t - d + (d <= 2 ? 0 : d <= 7 ? 5 : 10);
  } else if (step === 1) tenths = Math.round(x + 1e-9) * 10;
  else return null;
  return (sign * tenths) / 10 || 0;
}
function calCompute(r, limit, inclusive = false) {  // inclusive: ±limit 以下なら合（デジタル温度計）。false: ±limit 未満なら合（庫内温度計）
  const rounded = calRound(r.ref_corrected ?? r.ref_display, r.min_display);  // Ａが空欄なら基準温度計の表示をそのまま使う（保存時も同じ）
  const error = rounded != null && r.inst_display != null ? Math.round((r.inst_display - rounded) * 10) / 10 || 0 : null;
  const over = error != null && (inclusive ? Math.abs(error) > limit + 1e-9 : Math.abs(error) >= limit - 1e-9);
  const result = r.daily_ok === "否" ? "否" : error == null ? null : over ? "否" : "合";
  return { rounded, error, result, correction: error == null ? null : -error || 0 };
}
const calResult = r => (r ? `<span class="lv ${r === "合" ? "ok" : "over"}">${r}</span>` : "");

/* タイマー・蒸煮コンベア（calibration.py の compute_free と同じ計算。保存時はサーバーで計算し直す） */
const calSec = (m, s) => (m == null && s == null ? null : (m || 0) * 60 + (s || 0));
const calRound2 = x => (x < 0 ? -1 : 1) * Math.round(Math.abs(x) * 100 + 1e-7) / 100 || 0;
function calComputeFree(type, d, limit) {
  let a, b, diff = null;
  if (type === "timer") { a = calSec(d.set_min, d.set_sec); b = calSec(d.act_min, d.act_sec); if (a != null && b != null) diff = calRound2(b - a); }
  else { a = calSec(d.ref_min, d.ref_sec); b = calSec(d.act_min, d.act_sec); if (a && b != null) diff = calRound2((b / a - 1) * 100); }
  return { a, b, diff, result: diff == null ? null : Math.abs(diff) <= limit + 1e-9 ? "合" : "否" };
}
/* 記録全体の判定（蒸煮コンベアは 5 回とも合で合。calibration.overall_result と同じ） */
function calOverall(f, results) {
  if (results.includes("否")) return "否";
  if (f.type === "conveyor") return results.filter(r => r === "合").length >= f.rows ? "合" : null;
  return results.includes("合") ? "合" : null;
}
const calNumText = v => (v == null ? "" : String(+v.toFixed(2)));
/* 一覧の 2 列目（記録の中身がひと目で分かるもの） */
function calSummary(f, c) {
  const x = c.extra || {};
  if (f.type === "timer") return [x.line_name, x.process_name].filter(Boolean).join("・");
  if (f.type === "conveyor") return [x.ccp_no && `CCP№${x.ccp_no}`, x.product_name || x.product_code].filter(Boolean).join("　");
  if (f.type === "scale") return c.approved_staff || "";
  return c.inspector || "";
}

/* 校正タブの最初の画面: 様式ごとの最新の記録 ＋ すべての様式の記録の一覧 */
const CAL_ALL = "";
const calUnit = f => ({ temp: "台", dt: "件", scale: "台", heat: "台", magnet: "か所", timer: "件", conveyor: "回" }[f.type]);
const calIsTemp = f => f.type === "temp" || f.type === "dt" || f.type === "scale" || f.type === "heat" || f.type === "magnet";
/* 一覧の「使用基準器」欄 */
const calRefText = (f, c) => f.type === "temp" ? (c.reference ? `デジタル温度計 台帳№${c.reference}` : "")
  : [c.reference, c.extra?.ref_no && `台帳№${c.extra.ref_no}`].filter(Boolean).join(" ");
function calVerdict(f, c) {
  if (f.type === "conveyor") return c.result ? calResult(c.result) : '<span class="muted">未判定</span>';
  const u = calUnit(f);
  return `${c.ng_count ? `<span class="lv over">否 ${c.ng_count}${u}</span> ` : ""}${c.ok_count ? `<span class="lv ok">合 ${c.ok_count}${u}</span>` : ""}${calActionBadge(f, c)}`;
}
/* 秤: 否の秤の処置記録書（日常点検不合格時の処置記録書）が済んだか */
const calActionBadge = (f, c) => f.type !== "scale" || !c.ng_count ? ""
  : (c.action_done || 0) >= c.ng_count ? ' <span class="lv ok" title="否の秤はすべて処置記録書が済んでいます">処置済</span>'
  : ` <span class="lv soon" title="否の秤の処置記録書が済んでいません">処置 未 ${c.ng_count - (c.action_done || 0)}台</span>`;
async function drawCalibrationsAll(el, forms) {
  const list = await api("/calibrations");
  const byForm = new Map(forms.map(k => [k, list.filter(c => c.form === k)]));
  const formSelect = `<select id="cal-form"><option value="${CAL_ALL}" selected>すべての様式（一覧）</option>${forms.map(k => `<option value="${h(k)}">${h(calMeta.forms[k].title)}</option>`).join("")}</select>`;
  el.innerHTML = `
    <div class="toolbar"><div class="cal-title">${formSelect}<span class="muted">記録 ${list.length}件</span></div></div>
    <div class="table-wrap"><table class="list responsive"><thead><tr>
      <th>様式</th><th>記録</th><th>最新の検査日</th><th>最新の判定</th><th></th>
    </tr></thead><tbody>${forms.map(k => {
      const f = calMeta.forms[k], recs = byForm.get(k), last = recs[0];
      const canNew = !calIsTemp(f) || f.instruments.length;
      return `<tr data-form="${h(k)}">
        <td data-label="様式"><strong>${h(f.title)}</strong> <span class="muted">${h(f.code || "")}</span></td>
        <td data-label="記録">${recs.length}件</td>
        <td class="nowrap" data-label="最新の検査日">${last ? `<a href="#" data-open-cal="${last.id}" data-stop>${fmtDate(last.inspected_on)}</a>` : '<span class="muted">まだありません</span>'}</td>
        <td data-label="最新の判定">${last ? calVerdict(f, last) : ""}</td>
        <td class="nowrap"><button class="btn small" data-new-cal="${h(k)}" data-stop ${canNew ? "" : "disabled"}>${calIsTemp(f) ? "検査を記録" : "校正を記録"}</button></td>
      </tr>`;
    }).join("")}</tbody></table></div>
    <h3 class="cal-all-h">すべての記録</h3>
    <div class="table-wrap"><table class="list responsive"><thead><tr>
      <th>検査年月日</th><th>様式</th><th>内容</th><th>件数</th><th>判定</th><th>確認</th><th></th>
    </tr></thead><tbody>${list.map(c => {
      const f = calMeta.forms[c.form];
      if (!f) return "";
      return `<tr data-cal="${c.id}">
        <td class="nowrap" data-label="検査年月日"><strong>${fmtDate(c.inspected_on)}</strong>${c.extra?.inspected_time ? ` <span class="muted">${h(c.extra.inspected_time)}</span>` : ""}</td>
        <td data-label="様式">${h(f.title)}</td>
        <td data-label="内容">${h(calSummary(f, c))}</td>
        <td data-label="件数">${c.row_count}${calUnit(f)}</td>
        <td data-label="判定">${calVerdict(f, c)}</td>
        <td data-label="確認">${h(f.approvals.filter(([k]) => c[k]).map(([k, l]) => `${l} ${c[k]}`).join("・"))}</td>
        <td><a class="btn small" href="/print/calibrations/${c.id}" target="_blank" rel="noopener" data-stop>印刷</a></td>
      </tr>`;
    }).join("") || `<tr><td colspan="7" class="empty">まだ記録はありません。上の表の「記録」ボタンから入れてください。</td></tr>`}
    </tbody></table></div>`;
  $("#cal-form").addEventListener("change", e => { calibState.form = e.target.value; drawCalibrations(el); });
  $$("[data-form]", el).forEach(tr => tr.addEventListener("click", e => { if (!e.target.closest("[data-stop]")) { calibState.form = tr.dataset.form; drawCalibrations(el); } }));
  $$("[data-new-cal]", el).forEach(b => b.addEventListener("click", () => openCalibration(null, b.dataset.newCal)));
  $$("[data-open-cal]", el).forEach(a => a.addEventListener("click", e => { e.preventDefault(); openCalibration(+a.dataset.openCal); }));
  $$("[data-cal]", el).forEach(tr => tr.addEventListener("click", e => { if (!e.target.closest("[data-stop]")) openCalibration(+tr.dataset.cal); }));
}

async function drawCalibrations(el) {
  await loadCalMeta(true);  // 庫内温度計が増えたときのため毎回読み直す
  const forms = calMeta.order || Object.keys(calMeta.forms);
  if (calibState.form === CAL_ALL || !forms.includes(calibState.form)) { calibState.form = CAL_ALL; return drawCalibrationsAll(el, forms); }
  const f = calMeta.forms[calibState.form];
  const temp = calIsTemp(f);  // 測定機器ごとの行がある様式
  const list = await api("/calibrations?form=" + encodeURIComponent(calibState.form));
  const col2 = { temp: "検査者", dt: "検査者", heat: "検査者", magnet: "検査者", scale: "実施者", timer: "ライン名・工程名", conveyor: "CCP№・品名" }[f.type];
  const unit = calUnit(f);
  const verdict = c => f.type === "conveyor"
    ? (c.result ? calResult(c.result) : '<span class="muted">未判定</span>')
    : `${c.ng_count ? `<span class="lv over">否 ${c.ng_count}${unit}</span> ` : ""}${c.ok_count ? `<span class="lv ok">合 ${c.ok_count}${unit}</span>` : ""}${calActionBadge(f, c)}`;
  const refHead = temp && f.type !== "magnet" ? "使用基準器" : f.reference_label, countHead = f.type === "magnet" ? "か所数" : temp ? "台数" : "測定";
  el.innerHTML = `
    <div class="toolbar">
      <div class="cal-title">
        ${forms.length > 1 ? `<select id="cal-form"><option value="${CAL_ALL}">すべての様式（一覧）</option>${forms.map(k => `<option value="${h(k)}" ${k === calibState.form ? "selected" : ""}>${h(calMeta.forms[k].title)}</option>`).join("")}</select>`
          : `<strong>${h(f.title)}</strong>`}
        <span class="muted">様式：${h(f.code)}</span>
      </div>
      <a class="btn" href="/print/calibrations/blank?form=${encodeURIComponent(calibState.form)}" target="_blank" rel="noopener">白紙を印刷</a>
      <button class="btn primary lg" id="new-cal" ${!temp || f.instruments.length ? "" : "disabled"}>${temp ? "検査を記録" : "校正を記録"}</button>
    </div>
    ${f.type === "scale" ? `<p class="muted cal-targets">対象：測定機器の${h(f.kind)} ${f.instruments.length}台（廃棄・欠番は除く。No・プラント・型式・表示目盛は${h(f.kind)}の台帳から）</p>`
      : f.type === "magnet" ? (f.instruments.length ? `<p class="muted cal-targets">対象：測定機器の${h(f.kind)} ${f.instruments.length}か所（廃棄・欠番は除く。設置場所・使用方法・本数・メーカー・購入年月は${h(f.kind)}の台帳から。場所を増やす・撤去するときは「${h(f.kind)}」タブで）</p>`
        : `<p class="err">${h(f.kind)}が測定機器に登録されていません。<code>python calibration.py</code> で記録書から登録するか、「${h(f.kind)}」タブで追加してください。</p>`)
      : !temp ? "" : f.instruments.length ? `<p class="muted cal-targets">対象：${f.instruments.map(i => h(`${f.kind} ${i.no}（${[i.plant, i.type].filter(Boolean).join(" ")}）`)).join("、")}</p>`
      : `<p class="err">${h(f.kind)}が測定機器に登録されていません。先に「${h(f.kind)}」タブで追加してください。</p>`}
    <div class="table-wrap"><table class="list responsive"><thead><tr>
      <th>検査年月日</th><th>${col2}</th><th>${h(refHead)}</th><th>${countHead}</th><th>判定</th><th>確認</th><th></th>
    </tr></thead><tbody>${list.map(c => `
      <tr data-cal="${c.id}">
        <td class="nowrap" data-label="検査年月日"><strong>${fmtDate(c.inspected_on)}</strong>${c.extra?.inspected_time ? ` <span class="muted">${h(c.extra.inspected_time)}</span>` : ""}</td>
        <td data-label="${col2}">${h(calSummary(f, c))}</td>
        <td data-label="${h(refHead)}">${h(calRefText(f, c))}</td>
        <td data-label="${countHead}">${c.row_count}${unit}</td>
        <td data-label="判定">${verdict(c)}</td>
        <td data-label="確認">${h(f.approvals.filter(([k]) => c[k]).map(([k, l]) => `${l} ${c[k]}`).join("・"))}</td>
        <td><a class="btn small" href="/print/calibrations/${c.id}" target="_blank" rel="noopener" data-stop>印刷</a></td>
      </tr>`).join("") || `<tr><td colspan="7" class="empty">まだ記録はありません。「${temp ? "検査を記録" : "校正を記録"}」から入れてください。</td></tr>`}
    </tbody></table></div>`;
  $("#cal-form")?.addEventListener("change", e => { calibState.form = e.target.value; drawCalibrations(el); });
  $("#new-cal").addEventListener("click", () => openCalibration(null));
  $$("[data-cal]", el).forEach(tr => tr.addEventListener("click", e => { if (!e.target.closest("[data-stop]")) openCalibration(+tr.dataset.cal); }));
}

/* 様式ごとの入力の表。html: 表、help: 判定基準の説明、read(tr): 1 行の値、update(tr): 計算結果を表示（判定を返す） */
function calTempBody(f, c) {
  const saved = new Set(c.rows.map(r => r.instrument_id));
  const order = new Map(f.instruments.map((i, n) => [i.id, n]));  // 機器の並び順（管理番号順）。廃棄にした機器などは最後
  const lines = [...c.rows.map(r => ({ ...r, daily_ok: r.daily_ok === 1 ? "合" : r.daily_ok === 0 ? "否" : "" })),
    ...f.instruments.filter(i => !saved.has(i.id)).map(i => ({ instrument_id: i.id, no: i.no, plant: i.plant, type: i.type, min_display: i.default_min, daily_ok: "", zone: "" }))]
    .sort((a, b) => (order.get(a.instrument_id) ?? 1e9) - (order.get(b.instrument_id) ?? 1e9));
  const num = (name, v) => `<input name="${name}" type="text" inputmode="decimal" autocomplete="off" value="${v ?? ""}">`;
  const minOpt = cur => f.min_displays.map(v => `<option value="${v}" ${+cur === v ? "selected" : ""}>${v.toFixed(1)}℃</option>`).join("");
  return {
    help: `<summary>日常点検項目・合否判定基準・器差の求め方</summary>
      <p><strong>日常点検項目</strong></p><ol>${f.daily_items.map(t => `<li>${h(t)}</li>`).join("")}</ol>
      <p><strong>合否判定基準</strong>　器差 ±${f.limit.toFixed(1)}℃未満 … 合（器差分を補正して使用可能）／ ±${f.limit.toFixed(1)}℃以上 … 否（不合格とし、処置する）</p>
      <p><strong>器差の求め方</strong>（庫内温度計の最小表示ごと）</p>
      <ul><li>0.1℃ … 基準温度計の補正温度（Ａ）と庫内温度計の表示温度（Ｂ）をそのまま比べる</li>
        <li>0.5℃ … Ａを「二捨三入」してＢと比べる（小数第1位が 0〜2 → .0、3〜7 → .5、8〜9 → 繰り上げ）</li>
        <li>1.0℃ … Ａを「四捨五入」してＢと比べる</li></ul>
      <p class="muted">器差 ＝ Ｂ − 処理後の温度。補正温度 ＝ −器差（庫内温度計の表示にこの値を足すと基準温度）。処理後の温度・器差・判定・補正温度は自動で計算します。</p>`,
    html: `<table class="cal-table"><thead><tr>
      <th>管理番号</th><th>使用エリア</th><th>${h(f.name_label)}</th><th>最小表示</th><th>日常点検</th><th>検査温度</th>
      <th>基準温度計<br>表示(℃)</th><th>基準温度計<br>補正温度(℃)(Ａ)</th><th>処理後の<br>温度(℃)</th><th>庫内温度計<br>表示温度(℃)(Ｂ)</th>
      <th>器差(℃)</th><th>判定</th><th>補正温度(℃)</th><th>不合格時の<br>処置記録№</th>
    </tr></thead><tbody>${lines.map((r, n) => `
      <tr data-n="${n}">
        <td class="code"><strong>${h(r.no || "")}</strong></td><td>${h(r.plant || "")}</td><td>${h(r.type || "")}</td>
        <td><select name="min_display">${minOpt(r.min_display)}</select></td>
        <td><select name="daily_ok">${calOpt(["合", "否"], r.daily_ok)}</select></td>
        <td><select name="zone">${calOpt(f.zones, r.zone)}</select></td>
        <td>${num("ref_display", r.ref_display)}</td><td>${num("ref_corrected", r.ref_corrected)}</td>
        <td class="calc" data-out="rounded"></td>
        <td>${num("inst_display", r.inst_display)}</td>
        <td class="calc" data-out="error"></td><td class="calc" data-out="result"></td><td class="calc" data-out="correction"></td>
        <td><input name="action_no" value="${h(r.action_no || "")}" class="short"></td>
      </tr>`).join("")}</tbody></table>
      <p class="hint">灰色の欄（処理後の温度・器差・判定・補正温度）は自動で入ります。補正温度（Ａ）が空欄のときは基準温度計の表示をそのまま使います。検査しなかった機器の行は空欄のままにすると残りません。</p>`,
    read: tr => {
      const g = name => $(`[name=${name}]`, tr).value;
      return { instrument_id: lines[+tr.dataset.n].instrument_id, min_display: calNum(g("min_display")), daily_ok: g("daily_ok"), zone: g("zone"),
        ref_display: calNum(g("ref_display")), ref_corrected: calNum(g("ref_corrected")), inst_display: calNum(g("inst_display")), action_no: g("action_no") };
    },
    update(tr) {
      const r = this.read(tr);
      $("[name=ref_corrected]", tr).placeholder = r.ref_display ?? "";
      const out = calCompute(r, f.limit);
      $("[data-out=rounded]", tr).textContent = calFmt(out.rounded);
      $("[data-out=error]", tr).textContent = calFmt(out.error, true);
      $("[data-out=correction]", tr).textContent = calFmt(out.correction, true);
      $("[data-out=result]", tr).innerHTML = calResult(out.result);
      return out.result;
    },
  };
}

/* 加熱装置に付属している温度計（蒸煮BOX・たれ）: 行 = 測定機器 1 台。処理後温度の欄はなく、器差 ＝ 検査温度計の表示 − 基準温度計の補正温度。
   ±1.0℃以下なら合。検査温度は行ごとに入れる（初期値は記録書の 98℃ か前回の値） */
function calHeatBody(f, c) {
  const saved = new Set(c.rows.map(r => r.instrument_id));
  const order = new Map(f.instruments.map((i, n) => [i.id, n]));
  const zoneNum = z => (z || "").replace(/℃/g, "");
  const lines = [...c.rows.map(r => ({ ...r, daily_ok: r.daily_ok === 1 ? "合" : r.daily_ok === 0 ? "否" : "" })),
    ...f.instruments.filter(i => !saved.has(i.id)).map(i => ({ instrument_id: i.id, no: i.no, plant: i.plant, type: i.type, daily_ok: "", zone: i.preset?.zone || "" }))]
    .sort((a, b) => (order.get(a.instrument_id) ?? 1e9) - (order.get(b.instrument_id) ?? 1e9));
  const num = (name, v) => `<input name="${name}" type="text" inputmode="decimal" autocomplete="off" value="${v ?? ""}">`;
  return {
    help: `<summary>日常点検項目・合否判定基準</summary>
      <p><strong>日常点検項目</strong></p><ol>${f.daily_items.map(t => `<li>${h(t)}</li>`).join("")}</ol>
      <p><strong>合否判定基準</strong>　器差 ±${f.limit.toFixed(1)}℃以下 … 合（器差分を補正して使用可能）／ ±${f.limit.toFixed(1)}℃超 … 否（不合格とし、処置する）</p>
      <p class="muted">器差 ＝ 検査温度計の表示 − 基準温度計の補正温度。補正温度 ＝ −器差。器差・判定・補正温度は自動で計算します。</p>`,
    html: `<table class="cal-table"><thead><tr>
      <th>${f.no_is_row ? "№" : "管理番号"}</th><th>${h(f.plant_label)}</th><th>${h(f.name_label)}</th><th>日常点検</th><th>検査温度(℃)</th>
      <th>基準温度計<br>表示(℃)</th><th>基準温度計<br>補正温度(℃)</th><th>検査温度計<br>表示(℃)</th>
      <th>器差(℃)</th><th>判定</th><th>補正温度(℃)</th><th>不合格時の<br>処置記録№</th>
    </tr></thead><tbody>${lines.map((r, n) => `
      <tr data-n="${n}">
        <td class="code"><strong>${h(r.no || "")}</strong></td><td>${h(r.plant || "")}</td><td>${h(r.type || "")}</td>
        <td><select name="daily_ok">${calOpt(["合", "否"], r.daily_ok)}</select></td>
        <td><input name="zone" class="short" inputmode="decimal" value="${h(zoneNum(r.zone))}"></td>
        <td>${num("ref_display", r.ref_display)}</td><td>${num("ref_corrected", r.ref_corrected)}</td>
        <td>${num("inst_display", r.inst_display)}</td>
        <td class="calc" data-out="error"></td><td class="calc" data-out="result"></td><td class="calc" data-out="correction"></td>
        <td><input name="action_no" value="${h(r.action_no || "")}" class="short"></td>
      </tr>`).join("")}</tbody></table>
      <p class="hint">灰色の欄（器差・判定・補正温度）は自動で入ります。補正温度が空欄のときは基準温度計の表示をそのまま使います。検査しなかった機器の行は空欄のままにすると残りません（検査温度だけでは残りません）。</p>`,
    read: tr => {
      const g = name => $(`[name=${name}]`, tr).value;
      return { instrument_id: lines[+tr.dataset.n].instrument_id, min_display: 0.1, daily_ok: g("daily_ok"), zone: g("zone"),
        ref_display: calNum(g("ref_display")), ref_corrected: calNum(g("ref_corrected")), inst_display: calNum(g("inst_display")), action_no: g("action_no") };
    },
    update(tr) {
      const r = this.read(tr);
      $("[name=ref_corrected]", tr).placeholder = r.ref_display ?? "";
      const out = calCompute(r, f.limit, true);
      $("[data-out=error]", tr).textContent = calFmt(out.error, true);
      $("[data-out=correction]", tr).textContent = calFmt(out.correction, true);
      $("[data-out=result]", tr).innerHTML = calResult(out.result);
      return out.result;
    },
  };
}

/* デジタル温度計（ランクA・B）: 様式で決めた行（1 台に高温側・低温側の 2 行があるものあり）。保存した行は sort_order（= 行の番号）で突き合わせる */
function calDtBody(f, c) {
  const byIdx = new Map(c.rows.map(r => [r.sort_order, r]));
  const lines = (f.lines || []).filter(l => l.instrument_id).map(l => {
    const r = byIdx.get(l.idx) || {};
    return { ...l, ...r, no: l.no, daily_ok: r.daily_ok === 1 ? "合" : r.daily_ok === 0 ? "否" : "", zone: r.zone || (l.zones.length === 1 ? l.zones[0] : ""),
      min_display: r.min_display ?? 0.1, canRound: f.rounding === "low" && l.low };
  });
  const missing = (f.lines || []).filter(l => !l.instrument_id).map(l => l.no);
  const num = (name, v) => `<input name="${name}" type="text" inputmode="decimal" autocomplete="off" value="${v ?? ""}">`;
  const rounding = !!f.rounding;
  return {
    help: `<summary>日常点検項目・合否判定基準${rounding ? "・低温側の器差の求め方" : ""}</summary>
      <p><strong>日常点検項目</strong></p><ol>${f.daily_items.map(t => `<li>${h(t)}</li>`).join("")}</ol>
      <p><strong>合否判定基準</strong>　器差 ±${f.limit.toFixed(1)}℃以下 … 合（器差分を補正して使用可能）／ ±${f.limit.toFixed(1)}℃超 … 否（不合格とし、処置する）</p>
      ${(f.notes || []).map(t => `<p>※${h(t)}</p>`).join("")}
      ${rounding ? `<p><strong>低温側：器差の求め方</strong>（検査する温度計の最小表示ごと）　0.1℃ … ａをそのまま／0.5℃ … ａを「二捨三入」／1.0℃ … ａを「四捨五入」してｂと比べる</p>` : ""}
      <p class="muted">器差 ＝ ｂ − ａ${rounding ? "（低温側は処理後の温度）" : ""}。補正温度 ＝ −（ｂ − ａ）。${rounding ? "処理後の温度・" : ""}器差・判定・補正温度は自動で計算します。</p>`,
    html: `${missing.length ? `<p class="err">測定機器の温度計に ${missing.map(h).join("・")} がないため、その行は出していません。</p>` : ""}
      <table class="cal-table"><thead><tr>
      <th>№</th><th>管理番号</th><th>ﾗﾝｸ</th><th>使用エリア</th><th>型式</th><th>日常点検</th><th>検査温度</th>
      <th>標準温度計<br>表示(℃)</th><th>標準温度計<br>補正後温度(℃)<br>ａ</th>${rounding ? "<th>最小表示</th><th>処理後<br>温度(℃)</th>" : ""}
      <th>検査温度計<br>表示(℃)<br>ｂ</th><th>器差(℃)<br>ｂ−ａ</th><th>判定</th><th>補正温度<br>−(ｂ−ａ)</th><th>不合格時の<br>処置記録№</th>
    </tr></thead><tbody>${lines.map((r, n) => `
      <tr data-n="${n}" class="${r.first ? "" : "dt-sub"}">
        ${r.first ? `<td rowspan="${r.span}">${r.entry}</td><td class="code" rowspan="${r.span}"><strong>${h(r.no)}</strong></td><td rowspan="${r.span}">${h(r.rank || "")}</td>
          <td rowspan="${r.span}">${h(r.plant || "")}</td><td rowspan="${r.span}">${h(r.model || "")}</td>` : ""}
        <td><select name="daily_ok">${calOpt(["合", "否"], r.daily_ok)}</select></td>
        <td>${r.zones.length > 1 ? `<select name="zone">${calOpt(r.zones, r.zone)}</select>` : `<input type="hidden" name="zone" value="${h(r.zones[0])}">${h(r.zones[0])}`}</td>
        <td>${num("ref_display", r.ref_display)}</td><td>${num("ref_corrected", r.ref_corrected)}</td>
        ${rounding ? `<td>${r.canRound ? `<select name="min_display">${f.min_displays.map(v => `<option value="${v}" ${+r.min_display === v ? "selected" : ""}>${v.toFixed(1)}℃</option>`).join("")}</select>` : '<input type="hidden" name="min_display" value="0.1"><span class="muted">—</span>'}</td>
          <td class="calc" data-out="rounded"></td>` : ""}
        <td>${rounding ? "" : '<input type="hidden" name="min_display" value="0.1">'}${num("inst_display", r.inst_display)}</td>
        <td class="calc" data-out="error"></td><td class="calc" data-out="result"></td><td class="calc" data-out="correction"></td>
        <td><input name="action_no" value="${h(r.action_no || "")}" class="short"></td>
      </tr>`).join("")}</tbody></table>
      <p class="hint">灰色の欄は自動で入ります。ａが空欄のときは標準温度計の表示をそのまま使います。検査しなかった行は空欄のままにすると残りません。</p>`,
    read: tr => {
      const g = name => $(`[name=${name}]`, tr)?.value ?? "";
      return { instrument_id: lines[+tr.dataset.n].instrument_id, min_display: calNum(g("min_display")), daily_ok: g("daily_ok"), zone: g("zone"),
        ref_display: calNum(g("ref_display")), ref_corrected: calNum(g("ref_corrected")), inst_display: calNum(g("inst_display")), action_no: g("action_no") };
    },
    update(tr) {
      const line = lines[+tr.dataset.n];
      const r = this.read(tr);
      $("[name=ref_corrected]", tr).placeholder = r.ref_display ?? "";
      const out = calCompute(r, f.limit, true);
      const rc = $("[data-out=rounded]", tr);
      if (rc) rc.textContent = line.canRound ? calFmt(out.rounded) : "";
      $("[data-out=error]", tr).textContent = calFmt(out.error, true);
      $("[data-out=correction]", tr).textContent = calFmt(out.correction, true);
      $("[data-out=result]", tr).innerHTML = calResult(out.result);
      return out.result;
    },
  };
}

/* 秤の校正: 行 = 測定機器の秤量器（No・プラント・型式・表示目盛は台帳から）。分銅 3 つの表示が 許容差（表示目盛 × 倍率）以内か見る。
   表示目盛の読み取り（ranges）はサーバー（calibration.parse_division）が済ませて渡す */
function calParseMass(t) {
  const m = norm(t).replace(/㎏/g, "kg").replace(/\s/g, "").toLowerCase().match(/^([0-9]*\.?[0-9]+)(kg|k|g)?$/);
  if (!m) return [null, null];
  const factor = m[2] === "g" ? 1 : 1000;  // 数字だけは kg（原紙の見出しが「分銅k」）
  return [+m[1] * factor, factor];
}
function calScaleTol(ranges, wg) {
  if (!ranges?.length || wg == null) return null;
  const hit = ranges.find(([cap]) => cap == null || wg <= cap) || ranges[ranges.length - 1];
  return hit[1] * (wg <= 100 ? 1 : wg <= 12000 ? 2 : 3);
}
const calG = v => `${v > 0 ? "+" : ""}${+v.toFixed(3)}g`;
function calScaleBody(f, c) {
  const saved = new Map(c.rows.map(r => [r.instrument_id, r]));
  const lines = f.instruments.map(i => ({ inst: i, d: saved.get(i.id)?.data || { ...i.preset } }));
  for (const r of c.rows) if (!f.instruments.some(i => i.id === r.instrument_id))  // 記録のあとで廃棄にした秤など
    lines.push({ inst: { id: r.instrument_id, no: r.no, plant: r.plant, model: r.model, division: r.division, ranges: [] }, d: r.data || {} });
  const areas = [...new Set(f.instruments.map(i => i.area).filter(Boolean))];
  const pick = (name, cur) => `<select name="${name}">${calOpt(["合", "否"], cur)}</select>`;
  const w = (i, d) => `<td class="w"><input name="w${i}" value="${h(d[`w${i}`] || "")}" class="mini" placeholder="10kg"></td>
    <td><input name="r${i}" type="text" inputmode="decimal" autocomplete="off" class="short" value="${d[`r${i}`] ?? ""}"><div class="cal-sub" data-out="d${i}"></div></td>`;
  return {
    help: `<summary>許容差と判定のしかた</summary>
      <p>許容差（定期検査・使用分銅ランクA）：100g以下 … ±表示目盛　100g超え～12kg以下 … ±表示目盛×2　12kg超え～ … ±表示目盛×3</p>
      <p>表示目盛が「6/15/30、2g/5g/10g」のように範囲で変わる秤は、分銅の重さが入る範囲の目盛を使います。表示は分銅と同じ単位で入れてください（10kg の分銅なら 10.005）。</p>
      <p class="muted">外観・水平器が否、または分銅の表示が許容差を超えたら自動で否。判定の欄で合・否を選ぶと、そちらを優先します。分銅は台数ごとに前回の値が入ります（初めは原紙の値）。</p>`,
    html: `${areas.length > 1 ? `<p><label>エリア <select id="cal-area"><option value="">すべて</option>${areas.map(a => `<option>${h(a)}</option>`).join("")}</select></label>
      <span class="hint">絞り込んでも、入れた値はすべて保存されます。</span></p>` : ""}
      <table class="cal-table cal-scale"><thead>
      <tr><th rowspan="2">No</th><th rowspan="2">プラント</th><th rowspan="2">型式</th><th rowspan="2">表示目盛</th><th colspan="2">目視点検</th>
        <th colspan="6">分銅点検</th><th rowspan="2">判定</th><th rowspan="2">備考</th></tr>
      <tr><th>外観</th><th>水平器</th><th>分銅</th><th>表示</th><th>分銅</th><th>表示</th><th>分銅</th><th>表示</th></tr>
    </thead><tbody>${lines.map(({ inst: i, d }, n) => `
      <tr data-n="${n}" data-area="${h(i.area || "")}">
        <td class="code"><strong>${h(i.no)}</strong></td><td class="l">${h(i.plant || "")}</td><td>${h(i.model || "")}</td>
        <td class="l small">${h(i.division || "")}${i.ranges?.length ? "" : '<div class="cal-sub">判定は手で</div>'}</td>
        <td>${pick("appearance", d.appearance)}</td><td>${pick("level", d.level)}</td>
        ${w(1, d)}${w(2, d)}${w(3, d)}
        <td><span data-out="result"></span><select name="result_manual" title="選ぶと自動の判定より優先">${calOpt(["合", "否"], d.result_manual, "自動")}</select>${calActionButton(c, saved.get(i.id))}</td>
        <td><input name="remark" value="${h(d.remark || "")}" class="short"></td>
      </tr>`).join("")}</tbody></table>
      <p class="hint">検査しなかった秤は空欄のままにすると残りません（分銅の欄だけでは残りません）。否の秤は保存すると「処置記録書」ボタンが出ます（日常点検不合格時の処置記録書）。</p>`,
    bind: () => $$(".cal-act").forEach(b => b.addEventListener("click", () => openScaleAction(c.id, +b.dataset.inst))),
    read: tr => {
      const g = name => $(`[name=${name}]`, tr).value;
      return { instrument_id: lines[+tr.dataset.n].inst.id, appearance: g("appearance"), level: g("level"), result_manual: g("result_manual"), remark: g("remark"),
        w1: g("w1"), w2: g("w2"), w3: g("w3"), r1: calNum(g("r1")), r2: calNum(g("r2")), r3: calNum(g("r3")) };
    },
    update(tr) {
      const r = this.read(tr), ranges = lines[+tr.dataset.n].inst.ranges;
      const checks = [];
      for (const i of [1, 2, 3]) {
        const [wg, factor] = calParseMass(r[`w${i}`]);
        const out = $(`[data-out=d${i}]`, tr);
        out.textContent = ""; out.className = "cal-sub";
        if (wg == null || r[`r${i}`] == null) continue;
        const diff = Math.round((r[`r${i}`] * factor - wg) * 1e6) / 1e6;
        const tol = calScaleTol(ranges, wg);
        const ok = tol == null ? null : Math.abs(diff) <= tol + 1e-9;
        checks.push(ok);
        out.textContent = `${calG(diff)}${tol != null ? ` / ±${+tol.toFixed(3)}g` : ""}`;
        if (ok === false) out.classList.add("ng-text");
      }
      const auto = r.appearance === "否" || r.level === "否" || checks.includes(false) ? "否" : checks.length && checks.every(x => x === true) ? "合" : null;
      $("[data-out=result]", tr).innerHTML = auto ? `${calResult(auto)}<br>` : "";
      return r.result_manual || auto;
    },
  };
}

/* マグネットトラップ 磁力確認記録: 行 = 測定機器のマグネットバー（設置場所 1 か所）。1 本ごとのガウス数（最高値）を入れ、
   全部が基準値（手持 3000G / 取付 5000G 以上。サーバーが場所ごとの limit を渡す）以上なら合、1 本でも下回れば否（calibration.compute_magnet と同じ） */
const calGauss = v => (v == null ? "" : v.toLocaleString("ja-JP"));
function calMagnetBody(f, c) {
  const saved = new Map(c.rows.map(r => [r.instrument_id, r]));
  const lines = f.instruments.map(i => ({ inst: i, d: saved.get(i.id)?.data || {} }));
  for (const r of c.rows) if (!f.instruments.some(i => i.id === r.instrument_id))  // 記録のあとで廃棄にした場所など
    lines.push({ inst: { id: r.instrument_id, no: r.no, plant: r.plant, bars: (r.data?.g || []).length || 1, limit: r.data?.limit || f.limits["取付"] }, d: r.data || {} });
  const areas = [...new Set(f.instruments.map(i => i.area).filter(Boolean))];
  const num = (k, v) => `<input name="g${k}" type="text" inputmode="numeric" autocomplete="off" class="mini" value="${v ?? ""}" title="${k}本目">`;
  return {
    help: `<summary>基準値と判定のしかた</summary>
      <p>基準値：${f.criteria.map(h).join("　")}</p>
      ${f.notes.map(([a, b]) => `<p>${h(a)} ${h(b)}</p>`).join("")}
      <p class="muted">本数ぶんのガウス数を入れると、全部が基準値（手持 ${calGauss(f.limits["手持"])}G・取付 ${calGauss(f.limits["取付"])}G 以上）なら合、1 本でも下回れば否になります。判定の欄で合・否を選ぶと、そちらを優先します。新しく記録するときは、グレーの小さい数字で前回の値を出します。</p>`,
    html: `${areas.length > 1 ? `<p><label>エリア <select id="cal-area"><option value="">すべて</option>${areas.map(a => `<option>${h(a)}</option>`).join("")}</select></label>
      <span class="hint">絞り込んでも、入れた値はすべて保存されます。</span></p>` : ""}
      <table class="cal-table cal-scale cal-mag"><thead>
      <tr><th>No</th><th>プラント</th><th>工程名</th><th>手持/取付</th><th>本数</th><th>ガウス数（実測/本毎）</th><th>判定</th><th>改善処置</th></tr>
    </thead><tbody>${lines.map(({ inst: i, d }, n) => `
      <tr data-n="${n}" data-area="${h(i.area || "")}">
        <td class="code"><strong>${h(i.no)}</strong></td><td class="l">${h(i.plant || "")}</td><td class="l">${h(i.process || "")}</td>
        <td>${h(i.purpose || "")}<div class="cal-sub">${calGauss(i.limit)}G以上</div></td><td>${i.bars === 1 ? "単" : `複（${i.bars}本）`}</td>
        <td class="l"><div class="mag-g">${Array.from({ length: i.bars }, (_, k) => `<span>${num(k + 1, d.g?.[k])}${!c.id && i.last?.g?.[k] != null ? `<i class="cal-sub">${calGauss(i.last.g[k])}</i>` : ""}</span>`).join("")}</div>
          <div class="cal-sub" data-out="min"></div></td>
        <td><span data-out="result"></span><select name="result_manual" title="選ぶと自動の判定より優先">${calOpt(["合", "否"], d.result_manual, "自動")}</select></td>
        <td><input name="action" value="${h(d.action || "")}" placeholder="例：1本交換予定"></td>
      </tr>`).join("")}</tbody></table>
      <p class="hint">検査しなかった場所は空欄のままにすると残りません。${!c.id && f.instruments.some(i => i.last) ? `グレーの数字は前回（${h(fmtDate(f.instruments.find(i => i.last).last.date))} など）の値です。` : ""}</p>`,
    read: tr => {
      const ln = lines[+tr.dataset.n];
      return { instrument_id: ln.inst.id, result_manual: $("[name=result_manual]", tr).value, action: $("[name=action]", tr).value,
        g: Array.from({ length: ln.inst.bars }, (_, k) => calNum($(`[name=g${k + 1}]`, tr).value)) };
    },
    update(tr) {
      const r = this.read(tr), { limit, bars } = lines[+tr.dataset.n].inst;
      const vals = r.g.filter(v => v != null);
      r.g.forEach((v, k) => $(`[name=g${k + 1}]`, tr).classList.toggle("low", v != null && v < limit));
      const min = vals.length ? Math.min(...vals) : null;
      $("[data-out=min]", tr).textContent = bars > 1 && min != null ? `最低 ${calGauss(min)}G（${vals.length}/${bars}本）` : "";
      const auto = min != null && min < limit ? "否" : vals.length >= bars ? "合" : null;
      $("[data-out=result]", tr).innerHTML = auto ? `${calResult(auto)}<br>` : "";
      return r.result_manual || auto;
    },
  };
}

const CAL_FREE_NUMS = { timer: ["set_min", "set_sec", "act_min", "act_sec"], conveyor: ["freq", "ref_min", "ref_sec", "act_min", "act_sec"] };
function calFreeBody(f, c) {
  const rows = c.rows.map(r => r.data || {});
  while (rows.length < f.rows) rows.push({});
  const num = (name, v, cls = "mini") => `<input name="${name}" type="text" inputmode="decimal" autocomplete="off" class="${cls}" value="${v ?? ""}">`;
  const devices = `<datalist id="cal-devices">${(f.suggest.device || []).map(v => `<option value="${h(v)}">`).join("")}</datalist>`;
  const timerRow = (d = {}) => `<tr>
      <td><input name="device" list="cal-devices" value="${h(d.device || "")}" placeholder="例：A蒸煮①"></td>
      <td class="nowrap">${num("set_min", d.set_min)} 分 ${num("set_sec", d.set_sec)} 秒</td>
      <td class="nowrap">${num("act_min", d.act_min)} 分 ${num("act_sec", d.act_sec)} 秒</td>
      <td class="calc" data-out="diff"></td><td data-out="result"></td>
      <td><input name="remark" value="${h(d.remark || "")}"></td></tr>`;
  const convRow = (d = {}, n) => `<tr>
      <td>${n + 1}</td><td>${num("freq", d.freq, "short")}</td>
      <td class="nowrap">${num("ref_min", d.ref_min)} ′ ${num("ref_sec", d.ref_sec)} ″</td><td class="calc" data-out="a"></td>
      <td class="nowrap">${num("act_min", d.act_min)} ′ ${num("act_sec", d.act_sec)} ″</td><td class="calc" data-out="b"></td>
      <td class="calc thick" data-out="diff"></td><td data-out="result"></td>
      <td><input name="remark" value="${h(d.remark || "")}"></td></tr>`;
  const timer = f.type === "timer";
  return {
    timerRow,
    help: timer
      ? `<summary>測定回数・合否判定基準</summary><p>【測定回数】 ${h(f.measure_note || "")}　【合否判定基準】 ±${f.limit.toFixed(2)}秒以内</p>
         <p class="muted">差異 ＝ 実測時間② − タイマー設定時間①（秒）。差異と判定は自動で計算します。秒は 0.01 秒まで入れられます。</p>`
      : `<summary>判定のしかた</summary><p>${f.rows}回の測定を実施し、基準通過時間との差異が${f.rows}回とも±${f.limit}％以内であれば判定合格、1回でも外れたら判定否とし、改善措置をとる。</p>
         <p class="muted">差異 ＝ (実測通過時間② ÷ 基準通過時間① − 1) × 100（％、小数第2位まで）。①②の秒・差異・判定は自動で計算します（ちょうど ±1.00％ は合）。</p>`,
    html: timer
      ? `<table class="cal-table cal-free"><thead><tr><th>加熱装置の<br>名前又は番号</th><th>タイマー設定時間（①）</th><th>実測時間（②）</th><th>差異<br>（②−①）秒</th><th>判定</th><th>備考</th></tr></thead>
         <tbody>${rows.map(d => timerRow(d)).join("")}</tbody></table>${devices}
         <p><button type="button" class="btn small" id="cal-add-row">＋ 行を追加</button> <span class="hint">空欄の行は残りません。</span></p>`
      : `<table class="cal-table cal-free"><thead><tr><th>№</th><th>設定周波数<br>(Hz)</th><th>基準通過時間<br>(分′秒″)</th><th>(秒)①</th><th>実測通過時間<br>(分′秒″)</th><th>(秒)②</th><th class="thick">差異(％)<br>(②/①−1)×100</th><th>判定</th><th>備考</th></tr></thead>
         <tbody>${rows.slice(0, Math.max(f.rows, rows.length)).map((d, n) => convRow(d, n)).join("")}</tbody></table>
         <p><button type="button" class="btn small" id="cal-copy-first">1行目の設定周波数・基準通過時間をほかの行にも入れる</button></p>
         <div class="cal-verdict">判定：<span id="cal-overall"></span></div>`,
    read: tr => Object.fromEntries($$("[name]", tr).map(el => [el.name, CAL_FREE_NUMS[f.type].includes(el.name) ? calNum(el.value) : el.value])),
    update(tr) {
      const out = calComputeFree(f.type, this.read(tr), f.limit);
      $("[data-out=diff]", tr).textContent = out.diff == null ? "" : (out.diff > 0 ? "+" : "") + out.diff.toFixed(2);
      if (!timer) { $("[data-out=a]", tr).textContent = calNumText(out.a); $("[data-out=b]", tr).textContent = calNumText(out.b); }
      $("[data-out=result]", tr).innerHTML = calResult(out.result);
      return out.result;
    },
  };
}

async function openCalibration(id, form = calibState.form) {
  await loadCalMeta();
  const c = id ? await api(`/calibrations/${id}`) : { form, inspected_on: state.meta.today, inspector: currentUser(), rows: [], extra: {} };
  const f = calMeta.forms[c.form];
  if (!f) { toast("様式が見つかりません"); return; }
  const temp = calIsTemp(f);  // 測定機器ごとの行がある様式
  const body = f.type === "dt" ? calDtBody(f, c) : f.type === "scale" ? calScaleBody(f, c) : f.type === "heat" ? calHeatBody(f, c)
    : f.type === "magnet" ? calMagnetBody(f, c)
    : temp ? calTempBody(f, c) : calFreeBody(f, c);
  const sug = f.suggest || {};
  const refs = [...new Set([...f.references.map(r => r.no), ...(sug.reference || [])])];
  const list = (key, vals) => vals?.length ? `list="cal-sug-${key}"` : "";
  const datalist = (key, vals) => vals?.length ? `<datalist id="cal-sug-${key}">${vals.map(v => `<option value="${h(v)}">`).join("")}</datalist>` : "";
  const extra = c.extra || {};
  if (!id && !f.has_inspector) c.approved_staff = currentUser();  // 担当者・実施者は右上の記入者
  if (!id && f.reference_default) c.reference = f.reference_default;
  openModal(`${f.title}${id ? "" : "（新規）"}`, `
    <div class="form-grid" id="cal-head">
      <label class="field"><span>検査年月日<em class="req">*</em></span><input type="date" name="inspected_on" value="${h(c.inspected_on || "")}" required></label>
      ${f.extra_fields.filter(([k]) => k === "inspected_time").map(([k, l]) => `<label class="field"><span>${h(l)}</span><input type="time" data-extra name="${k}" value="${h(extra[k] || "")}"></label>`).join("")}
      ${f.has_inspector ? `<label class="field"><span>検査者</span><input name="inspector" list="author-list" value="${h(c.inspector || "")}"></label>` : ""}
      ${f.extra_fields.filter(([k]) => k !== "inspected_time" && k !== "ref_no").map(([k, l]) => `<label class="field"><span>${h(l)}</span><input data-extra name="${k}" ${list(k, sug[k])} value="${h(extra[k] || "")}">${datalist(k, sug[k])}</label>`).join("")}
      <label class="field"><span>${h(f.reference_label)}</span>${f.reference_options
        ? `<select name="reference">${calOpt([...new Set([...f.reference_options, ...(c.reference ? [c.reference] : [])])], c.reference)}</select>`
        : `<input name="reference" ${list("reference", refs)} value="${h(c.reference || "")}">${datalist("reference", refs)}`}</label>
      ${f.extra_fields.filter(([k]) => k === "ref_no").map(([k, l]) => `<label class="field"><span>${h(l)}</span><input data-extra name="${k}" ${list("ref_no", refs)} value="${h(extra[k] || "")}">${datalist("ref_no", refs)}</label>`).join("")}
      ${f.approvals.map(([k, l]) => `<label class="field"><span>${f.has_inspector && l !== "確認" ? `確認（${h(l)}）` : h(l)}</span><input name="${k}" ${k === "approved_staff" ? 'list="author-list"' : ""} value="${h(c[k] || "")}"></label>`).join("")}
      <label class="field full"><span>${h(f.note_label)}</span>${temp ? `<input name="note" value="${h(c.note || "")}">` : `<textarea name="note" rows="3">${h(c.note || "")}</textarea>`}</label>
    </div>
    <details class="cal-help">${body.help}</details>
    <div class="table-wrap">${body.html}</div>${body.after || ""}
    <p class="err" id="form-err" hidden></p>`, `
    ${id ? `<button type="button" class="btn left danger" id="del-cal">削除</button>
      <a class="btn" href="/print/calibrations/${id}" target="_blank" rel="noopener" title="保存した内容を印刷します">印刷</a>` : ""}
    <button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">保存</button>`);
  modal.classList.add("wide");
  const rowsEl = () => $$(".cal-table tbody tr");
  const refresh = () => {
    const results = rowsEl().map(tr => { const r = body.update(tr); tr.classList.toggle("ng", r === "否"); return r; });
    if ($("#cal-overall")) { const o = calOverall(f, results); $("#cal-overall").innerHTML = o ? calResult(o) : '<span class="muted">未判定（5回とも入れると判定します）</span>'; }
  };
  const tbody = $(".cal-table tbody");
  tbody.addEventListener("input", refresh);
  tbody.addEventListener("change", refresh);
  refresh();
  $("#cal-area")?.addEventListener("change", e => rowsEl().forEach(tr => { tr.hidden = !!e.target.value && tr.dataset.area !== e.target.value; }));
  $("#cal-add-row")?.addEventListener("click", () => { tbody.insertAdjacentHTML("beforeend", body.timerRow()); refresh(); });
  body.bind?.();
  $("#cal-copy-first")?.addEventListener("click", () => {
    const [first, ...rest] = rowsEl();
    rest.forEach(tr => ["freq", "ref_min", "ref_sec"].forEach(k => { if (!$(`[name=${k}]`, tr).value) $(`[name=${k}]`, tr).value = $(`[name=${k}]`, first).value; }));
    refresh();
  });
  $("#del-cal")?.addEventListener("click", async () => {
    if (!confirm(temp ? `この検査記録を削除しますか？（機器の履歴の「校正」${f.type === "scale" ? "と、否の秤の処置記録書" : ""}も消えます）` : "この校正記録を削除しますか？")) return;
    try { await api(`/calibrations/${id}`, { method: "DELETE" }); closeModal(); toast("削除しました"); router(); }
    catch (ex) { toast(ex.message); }
  });
  $("#modal-form").onsubmit = async e => {
    e.preventDefault();
    const head = $$("#cal-head [name]");
    const data = { form: c.form, ...Object.fromEntries(head.filter(el => !("extra" in el.dataset)).map(el => [el.name, el.value])),
      extra: Object.fromEntries(head.filter(el => "extra" in el.dataset).map(el => [el.name, el.value])),
      rows: rowsEl().map(tr => body.read(tr)) };
    if (body.extra) Object.assign(data.extra, body.extra());
    try {
      const res = await api(id ? `/calibrations/${id}` : "/calibrations", { method: id ? "PUT" : "POST", body: data });
      const results = rowsEl().map(tr => body.update(tr));
      const ng = results.filter(r => r === "否").length;
      closeModal();
      toast(ng ? `保存しました。否が ${ng} ${temp ? "台" : "件"}あります（${temp ? "処置記録" : "改善措置"}を残してください）` : "保存しました", ng ? 5000 : 2600);
      instState.kind = CALIB_TAB;
      if (location.hash.startsWith("#/instruments")) await renderInstruments();
      else location.hash = `#/instruments/c${res.id}`;
    } catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  };
}
/* 秤の否の行のボタン（保存済みの行だけ。処置記録書があれば済・未済を出す） */
function calActionButton(c, row) {
  if (!c.id || !row || (row.result !== "否" && !row.action)) return "";
  const a = row.action;
  return `<button type="button" class="btn small cal-act${a?.done ? "" : " danger"}" data-inst="${row.instrument_id}" title="秤量器の日常点検不合格時の処置記録書">${a ? (a.done ? "処置済" : "処置中") : "処置記録書"}</button>`;
}

/* ================================================================ 秤量器の日常点検不合格時の処置記録書（scale_action.py）
   校正の「秤」で否になった秤 1 台に 1 枚。検査日・台帳の項目・点検結果は校正記録から転記、前回合格日も自動 */
async function openScaleAction(calId, instId) {
  const x = await api(`/calibrations/${calId}/actions/${instId}`);
  const { cal, inst, row, choices } = x, a = x.action, d = a?.data || {}, rd = row?.data || {};
  const category = a?.category || x.auto_category || "";
  const ok = v => v === true ? calResult("合") : v === false ? calResult("否") : "";
  const weights = [1, 2, 3].filter(i => rd[`w${i}`] || rd[`r${i}`] != null).map(i => `<tr>
    <td>${h(rd[`w${i}`] || "")}</td><td class="num">${rd[`r${i}`] ?? ""}</td>
    <td class="num">${rd[`diff${i}`] != null ? calG(rd[`diff${i}`]) : ""}${rd[`tol${i}`] != null ? ` <span class="muted">/ ±${rd[`tol${i}`]}g</span>` : ""}</td><td>${ok(rd[`ok${i}`])}</td></tr>`).join("");
  const field = (name, label, val, attrs = "") => `<label class="field"><span>${label}</span><input name="${name}" value="${h(val || "")}" ${attrs}></label>`;
  const dateField = (name, label, val) => field(name, label, val, 'type="date"');
  const catOptions = `<option value="">選んでください</option>` + Object.entries(choices.categories)
    .map(([k, label]) => `<option value="${h(k)}" ${k === category ? "selected" : ""}>${h(label)}</option>`).join("");
  openModal(`${x.title}　${inst.kind} ${inst.no}`, `
    <p class="muted" style="margin-top:0">様式№ ${h(x.code)}　${h(cal.form)} ${fmtDate(cal.inspected_on)} の検査記録とリンクしています（点検結果は検査記録から）。</p>
    <dl class="info">
      <dt>検査日</dt><dd>${fmtDate(cal.inspected_on)}</dd>
      <dt>台帳番号</dt><dd>${h(inst.ledger_no || inst.no)}</dd><dt>ランク</dt><dd>${h(inst.rank || "")}</dd>
      <dt>メーカー・型式</dt><dd>${h([inst.maker, inst.model].filter(Boolean).join(" "))}</dd>
      <dt>用途</dt><dd>${h([inst.plant, inst.purpose].filter(Boolean).join(" "))}</dd>
      <dt>最大秤量・目量</dt><dd>${h([inst.capacity, inst.division].filter(Boolean).join(" ／ "))}</dd>
    </dl>
    <h3 class="sa-h">◆日常点検不具合結果 ${row ? calResult(row.result) : '<span class="err">（検査記録にこの秤の行がありません）</span>'}</h3>
    <div class="sa-res">
      <table class="list"><thead><tr><th>(1) 目視点検</th><th>判定</th></tr></thead><tbody>
        <tr><td>① 外観の損傷・不具合がないこと</td><td>${rd.appearance ? calResult(rd.appearance) : ""}</td></tr>
        <tr><td>② 秤の水平がとれること</td><td>${rd.level ? calResult(rd.level) : ""}</td></tr></tbody></table>
      <table class="list"><thead><tr><th>分銅重量</th><th>表示重量</th><th>器差</th><th>判定</th></tr></thead><tbody>
        ${weights || '<tr><td colspan="4" class="muted">分銅点検の記録なし</td></tr>'}</tbody></table>
    </div>
    ${rd.remark ? `<p class="muted">備考：${h(rd.remark)}</p>` : ""}
    <h3 class="sa-h">検査の評価</h3>
    <div class="form-grid" id="sa-form">
      <label class="field full"><span>不合格の内容${x.auto_category ? `<span class="hint">（点検結果からは「${h(x.auto_category)}」）</span>` : ""}</span>
        <select name="category">${catOptions}</select></label>
      ${field("checker", "担当者（品管）", a ? d.checker : currentUser(), 'list="author-list"')}${dateField("checker_on", "日付", a ? d.checker_on : state.meta.today)}
      ${field("leader", "確認 品管L", d.leader, 'list="author-list"')}${dateField("leader_on", "日付", d.leader_on)}
      <h3 class="sa-h full">★不適合時の処置記録</h3>
      ${field("manager", "担当：品質管理責任者 氏名", d.manager, 'list="author-list"')}
      <div class="field full"><span>１．機器の処置</span>${radioGroup("equip_action", choices.equip_actions, d.equip_action)}</div>
      ${field("equip_other", "その他の内容", d.equip_other)}
      <label class="field full"><span>処置の内容（任意）</span><textarea name="equip_detail" rows="2" placeholder="例：メーカー修理後、分銅点検で合を確認">${h(d.equip_detail || "")}</textarea></label>
      <div class="full sa-product">
        <h3 class="sa-h">２．製品の処置</h3>
        <div class="form-grid">
          ${dateField("retro_from", `遡及期間　前回合格日${x.prev_pass ? `<span class="hint">（記録上 ${fmtDate(x.prev_pass)}）</span>` : '<span class="hint">（前回合格の記録なし）</span>'}`, a ? d.retro_from : x.prev_pass)}
          <div class="field"><span>～ 検査日</span><div style="padding-top:8px">${fmtDate(cal.inspected_on)}</div></div>
          <div class="field full"><span>検査記録の妥当性評価（器差を補正し、検査結果を再評価した結果）</span>${radioGroup("validity", choices.validity, d.validity)}</div>
          <label class="field full"><span>問題補足説明</span><textarea name="validity_note" rows="2">${h(d.validity_note || "")}</textarea></label>
          <div class="field full"><span>妥当性不明時の再確認</span><div class="radio-row">${choices.rechecks.map(v => `<label class="check"><input type="checkbox" name="rechecks" value="${h(v)}" ${(d.rechecks || []).includes(v) ? "checked" : ""}> ${h(v)}</label>`).join("")}</div></div>
          ${field("recheck_eval", "評価", d.recheck_eval)}
          <div class="field full"><span>３．製品出荷の判断</span>${radioGroup("ship", choices.ship, d.ship)}</div>
        </div>
      </div>
    </div>
    <p class="err" id="form-err" hidden></p>`, `
    <button type="button" class="btn left" id="sa-back">検査記録に戻る</button>
    ${a ? `<button type="button" class="btn danger" id="sa-del">削除</button>` : ""}
    <a class="btn" href="/print/calibrations/${calId}/actions/${instId}" target="_blank" rel="noopener" title="保存した内容を印刷します（まだなら検査記録の内容だけ）">印刷</a>
    <button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">保存</button>`);
  modal.classList.add("wide");
  const form = $("#sa-form");
  const sync = () => {  // 目視のみ不合格は製品に影響なし（製品の処置は不要）、「その他」の内容はその他のときだけ
    $(".sa-product", form).hidden = $("[name=category]", form).value === "目視のみ";
    $("[name=equip_other]", form).closest(".field").hidden = $("[name=equip_action]:checked", form)?.value !== "その他";
  };
  form.addEventListener("change", sync);
  sync();
  $("#sa-back").addEventListener("click", () => openCalibration(calId));
  $("#sa-del")?.addEventListener("click", async () => {
    if (!confirm("この処置記録を削除しますか？（秤の履歴の「処置」も消えます）")) return;
    try { await api(`/calibrations/${calId}/actions/${instId}`, { method: "DELETE" }); toast("削除しました"); openCalibration(calId); }
    catch (ex) { toast(ex.message); }
  });
  $("#modal-form").onsubmit = async e => {
    e.preventDefault();
    const data = { rechecks: $$("[name=rechecks]:checked", form).map(el => el.value) };
    for (const el of $$("[name]", form)) if (el.type !== "checkbox" && (el.type !== "radio" || el.checked)) data[el.name] = el.value;
    for (const k of ["equip_action", "validity", "ship"]) data[k] ??= "";
    try {
      const res = await api(`/calibrations/${calId}/actions/${instId}`, { method: "PUT", body: data });
      toast(res.done ? "保存しました（処置済み）" : "保存しました（処置中。機器の処置・出荷の判断を入れると処置済みになります）", res.done ? 2600 : 5000);
      openCalibration(calId);
    } catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  };
}
const calOpt = (vals, cur, blank = "—") => `<option value="">${blank}</option>` + vals.map(v => `<option ${String(v) === String(cur ?? "") ? "selected" : ""}>${h(v)}</option>`).join("");

/* ================================================================ 部品・研磨管理 */
/* 保管場所の入力候補（今までに入れた場所） */
const locList = () => `<datalist id="loc-list">${(state.meta.locations || []).map(l => `<option value="${h(l)}">`).join("")}</datalist>`;

function grindMeter(p) {
  if (p.grind_count == null) return `<span class="muted">研磨回数不明</span>`;
  const limit = p.grind_limit || 10;
  const pct = Math.min(100, (p.grind_count / limit) * 100);
  const cls = p.grind_count >= limit ? "over" : p.grind_count >= limit - 2 ? "soon" : "";
  return `<div class="meter" data-tip="研磨 ${p.grind_count} 回 / 上限 ${limit} 回">
    <div class="meter-bar"><div class="meter-fill ${cls}" style="width:${pct}%"></div></div>
    <span class="meter-text">${p.grind_count}/${limit}回</span></div>`;
}

/* 部品・研磨管理の上のタブと Excel ボタン（両タブ共通。1つの Excel に両方のシートが入る） */
function partsHeader(tab) {
  return `<div class="tabs-row">
    <nav class="tabs">
      <a href="#/parts" class="${tab === "serial" ? "on" : ""}">研磨管理（シリアル）</a>
      <a href="#/parts/catalog" class="${tab === "catalog" ? "on" : ""}">部品一覧（価格表）</a>
    </nav>
    <div class="tabs-actions">
      <a class="btn" href="/api/parts/export.xlsx" download>Excel出力</a>
      <button class="btn" id="xlsx-import">Excel取込</button>
    </div>
  </div>`;
}

async function renderParts(tab) {
  if (tab === "catalog") return renderCatalog();
  const parts = await api("/parts");
  view.innerHTML = `
    ${partsHeader("serial")}
    <div class="toolbar">
      <div class="filters" style="margin:0;flex:1">
        <label>状態 <select id="p-status"><option value="">使用可能のみ（使用中・予備・研磨中）</option><option value="all">すべて</option>${state.meta.part_statuses.map(s => `<option>${s}</option>`).join("")}</select></label>
      </div>
      <button class="btn primary lg" id="new-part">部品を登録</button>
    </div>
    <p class="muted" style="font-size:13px;margin:0 0 10px">肉盛り研磨は一般に10回まで（フィルターは内径φ110が限界、メーカーで現物判断）。「研磨出し」を記録すると回数が増えます。</p>
    <div class="table-wrap"><table class="list responsive"><thead><tr>
      <th>シリアル</th><th>種別</th><th>専用機</th><th>状態</th><th>研磨回数</th><th>保管場所</th><th>最終記録</th><th>メモ</th>
    </tr></thead><tbody id="parts-body"></tbody></table></div>`;
  const draw = () => {
    const f = $("#p-status").value;
    const list = parts.filter(p => f === "all" ? true : f ? p.status === f : ["使用中", "予備", "研磨中"].includes(p.status));
    $("#parts-body").innerHTML = list.map(p => `
      <tr data-part="${p.id}">
        <td class="code" data-label="シリアル"><strong>${h(p.serial)}</strong></td>
        <td data-label="種別">${h(p.part_type)}</td>
        <td data-label="専用機">${p.equipment_name ? eqLabel(p) : '<span class="muted">共通/不明</span>'}</td>
        <td data-label="状態">${h(p.status)}</td>
        <td>${grindMeter(p)}</td>
        <td data-label="保管場所">${h(p.location || "")}</td>
        <td class="nowrap" data-label="最終記録">${fmtDate(p.last_event_date)}</td>
        <td class="clip" data-label="メモ">${h(p.note)}</td>
      </tr>`).join("") || `<tr><td colspan="8" class="empty">該当なし</td></tr>`;
    bindRowClicks($("#parts-body"));
  };
  $("#p-status").addEventListener("change", draw);
  $("#new-part").addEventListener("click", () => openPartForm(null));
  $("#xlsx-import").addEventListener("click", () => openXlsxImport(PARTS_IMPORT));
  draw();
}

/* ---------------------------------------------------------------- 部品一覧（価格表） */
const catState = { q: "", group: "" };

async function renderCatalog() {
  const [items] = await Promise.all([api("/catalog" + areaQS()), loadEquipment()]);
  view.innerHTML = `
    ${partsHeader("catalog")}
    <div class="toolbar">
      <div class="search"><span>🔍</span><input id="c-q" type="search" placeholder="部品名・型番・機械・保管場所・備考で絞り込み" value="${h(catState.q)}"></div>
      <button class="btn primary lg" id="new-cat">部品を追加</button>
    </div>
    <div class="cat-chips" id="c-groups"></div>
    <p class="muted" style="font-size:13px;margin:0 0 10px">交換部品・消耗品の単価の一覧です。まとめて直すときは「Excel出力」で書き出し、直したファイルを「Excel取込」で読み込みます。</p>
    <div id="c-body"></div>`;

  const draw = () => {
    const q = norm(catState.q).toLowerCase();
    const hit = items.filter(c => !q || norm([c.group_name, c.machine, c.name, c.note, c.memo, c.location, c.equipment_nickname, c.equipment_name].join(" ")).toLowerCase().includes(q));
    const groups = groupBy(hit, c => c.group_name || "未分類");
    if (catState.group && !groups.some(([g]) => g === catState.group)) catState.group = "";
    $("#c-groups").innerHTML = `<button class="chip ${catState.group ? "" : "on"}" data-g="">すべて <b>${hit.length}</b></button>` +
      groups.map(([g, l]) => `<button class="chip ${catState.group === g ? "on" : ""}" data-g="${h(g)}">${h(g)} <b>${l.length}</b></button>`).join("");
    $$("#c-groups .chip").forEach(b => b.addEventListener("click", () => { catState.group = b.dataset.g; draw(); }));
    const shown = groups.filter(([g]) => !catState.group || g === catState.group);
    $("#c-body").innerHTML = shown.length ? shown.map(([g, list]) => `
      <section class="cat-group">
        <h2 class="area-title">${h(g)} <span class="g-count">${list.length}件</span></h2>
        <div class="table-wrap"><table class="list responsive cat-table"><thead><tr>
          <th>機械・場所</th><th>部品名</th><th class="num">単価</th><th class="num">数量</th><th>保管場所</th><th>備考</th><th>設備</th>
        </tr></thead><tbody>${list.map(c => `
          <tr data-cat="${c.id}">
            <td data-label="機械・場所">${h(c.machine || "")}</td>
            <td data-label="部品名"><strong>${h(c.name)}</strong></td>
            <td class="num nowrap" data-label="単価">${c.unit_price != null ? yen(c.unit_price) : '<span class="muted">未登録</span>'}</td>
            <td class="num" data-label="数量">${c.qty != null ? fmtNum(c.qty) : ""}</td>
            <td data-label="保管場所">${c.location ? h(c.location) : '<span class="muted">—</span>'}</td>
            <td class="clip" data-label="備考">${h(c.note || "")}${c.memo ? `<div class="muted" style="font-size:12px">${h(c.memo)}</div>` : ""}</td>
            <td data-label="設備">${c.equipment_id ? `<a href="#/equipment/${c.equipment_id}" class="eq-link">${eqLabel({ equipment_code: c.equipment_code, equipment_name: c.equipment_nickname || c.equipment_name })}</a>` : '<span class="muted">—</span>'}</td>
          </tr>`).join("")}</tbody></table></div>
      </section>`).join("") : `<p class="empty">該当する部品はありません</p>`;
    $$("#c-body [data-cat]").forEach(tr => tr.addEventListener("click", e => {
      if (e.target.closest(".eq-link")) return;
      openCatalogForm(items.find(c => c.id == tr.dataset.cat));
    }));
  };
  let timer;
  $("#c-q").addEventListener("input", e => { clearTimeout(timer); timer = setTimeout(() => { catState.q = e.target.value; draw(); }, 200); });
  $("#new-cat").addEventListener("click", () => openCatalogForm(null, { group_name: catState.group || "" }));
  $("#xlsx-import").addEventListener("click", () => openXlsxImport(PARTS_IMPORT));
  draw();
}

async function openCatalogForm(c, preset = {}) {
  await loadEquipment();
  const v = c || { area: state.area || "前処理", ...preset };
  const groups = [...new Set((await api("/catalog")).map(x => x.group_name).filter(Boolean))];
  openModal(c ? "部品の編集" : "部品を追加", `
    <div class="form-grid">
      <label class="field"><span>区分</span><input name="group_name" list="cat-groups" value="${h(v.group_name || "")}" placeholder="例: Aライン"><datalist id="cat-groups">${groups.map(g => `<option value="${h(g)}">`).join("")}</datalist></label>
      <label class="field"><span>機械・場所</span><input name="machine" value="${h(v.machine || "")}" placeholder="例: DeJong成型機"></label>
      <label class="field full"><span>部品名<em class="req">*</em></span><input name="name" value="${h(v.name || "")}" placeholder="例: 打ち出しベルト"></label>
      <label class="field"><span>単価（円）</span><input type="number" min="0" name="unit_price" value="${h(v.unit_price ?? "")}" inputmode="numeric"></label>
      <label class="field"><span>数量</span><input type="number" min="0" step="any" name="qty" value="${h(v.qty ?? "")}" inputmode="decimal"><span class="hint">一度の交換で使う数</span></label>
      <label class="field full"><span>保管場所</span><input name="location" list="loc-list" value="${h(v.location || "")}" placeholder="例: 部品庫 棚A-2">${locList()}</label>
      <label class="field full"><span>備考</span><textarea name="note" rows="2">${h(v.note || "")}</textarea></label>
      <label class="field full"><span>補足</span><textarea name="memo" rows="2">${h(v.memo || "")}</textarea></label>
      <label class="field"><span>紐づける設備</span><select name="equipment_id"><option value="">なし</option>${equipmentOptions(e => e.status !== "廃止" || e.id == v.equipment_id, v.equipment_id)}</select><span class="hint">設備台帳の詳しい画面にも表示されます</span></label>
      <label class="field"><span>エリア</span><select name="area">${state.meta.areas.map(a => `<option ${a === v.area ? "selected" : ""}>${h(a)}</option>`).join("")}</select></label>
    </div><p class="err" id="form-err" hidden></p>`, `
    ${c ? `<button type="button" class="btn danger left" id="del">削除</button>` : ""}
    <button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">保存</button>`);
  const form = $("#modal-form");
  form.onsubmit = async ev => {
    ev.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    if (!data.name.trim()) { $("#form-err").textContent = "部品名は必須です"; $("#form-err").hidden = false; return; }
    try {
      if (c) await api(`/catalog/${c.id}`, { method: "PUT", body: data });
      else await api("/catalog", { method: "POST", body: data });
      state.meta.locations = (await api("/meta")).locations;  // 保管場所の候補を最新にする
      closeModal(); toast("保存しました"); router();
    } catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  };
  if (c) $("#del").addEventListener("click", async () => {
    if (!confirm(`「${c.name}」を部品一覧から削除しますか？`)) return;
    await api(`/catalog/${c.id}`, { method: "DELETE" });
    closeModal(); toast("削除しました"); router();
  });
}

/* ---------------------------------------------------------------- Excel 取込（確認してから反映） */
const IMPORT_LABELS = {
  group_name: "区分", machine: "機械・場所", name: "部品名", unit_price: "単価", qty: "数量", note: "備考", memo: "補足",
  location: "保管場所", equipment_id: "紐づけ設備", area: "エリア",
  category: "種類", subgroup: "小分類", code: "設備No", nickname: "通称", model: "型式", maker: "メーカー", supplier: "納入業者", vendor_id: "取引業者",
  asset_no: "資産No", serial_no: "製造番号", manufactured: "製造年", delivered: "納入年月日", part_type: "種別", status: "状態", grind_count: "研磨回数", grind_limit: "研磨上限",
};

/* Excel 取込の画面（部品・設備台帳で共通）。cfg で送り先と確認内容の出し方を変える */
async function openXlsxImport(cfg) {
  await loadEquipment();
  openModal(cfg.title, `
    <p style="margin-top:0">「Excel出力」で書き出して直したファイル（.xlsx）を選んでください。<br>取り込む前に、${cfg.what}される内容を表示します。</p>
    <input type="file" id="imp-file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
    <div id="imp-result" style="margin-top:14px"></div>`, `
    <button type="button" class="btn" data-close>閉じる</button>
    <button type="submit" class="btn primary" id="imp-apply" disabled>この内容で取り込む</button>`);
  let file = null;
  const send = async apply => {
    const fd = new FormData();
    fd.append("file", file);
    return api(`${cfg.endpoint}${apply ? "?apply=1" : ""}`, { method: "POST", body: fd });
  };
  $("#imp-file").addEventListener("change", async e => {
    file = e.target.files[0];
    $("#imp-apply").disabled = true;
    if (!file) return;
    $("#imp-result").innerHTML = `<p class="muted">読み込み中…</p>`;
    try {
      const plan = await send(false);
      const n = cfg.count(plan);
      $("#imp-result").innerHTML = `
        ${plan.errors.length ? `<div class="imp-errors"><strong>直してから取り込んでください（${plan.errors.length}件）</strong><ul>${plan.errors.map(e => `<li>${h(e)}</li>`).join("")}</ul></div>` : ""}
        ${!plan.errors.length && !n ? `<p class="empty">変更はありません（Excel の内容は今のデータと同じです）</p>` : ""}
        ${cfg.preview(plan)}`;
      $("#imp-apply").disabled = !!plan.errors.length || !n;
    } catch (ex) {
      $("#imp-result").innerHTML = `<p class="err">${h(ex.message)}</p>`;
    }
  });
  $("#modal-form").onsubmit = async ev => {
    ev.preventDefault();
    if (!file) return;
    try {
      const r = (await send(true)).applied;
      closeModal();
      toast(cfg.done(r), 6000);
      if (cfg.after) await cfg.after();
      router();
    } catch (ex) {
      $("#imp-result").insertAdjacentHTML("afterbegin", `<p class="err">${h(ex.message)}</p>`);
    }
  };
}
const impSection = (title, list, fmt) => list.length
  ? `<details class="imp-sec" ${list.length <= 15 ? "open" : ""}><summary>${title} <b>${list.length}件</b></summary><ul>${list.map(fmt).join("")}</ul></details>` : "";
const impChanges = (ch, val, labels = IMPORT_LABELS) => Object.entries(ch).map(([k, [a, b]]) =>
  `<div class="chg"><b>${h(labels[k] || k)}</b> ${h(val(k, a))} → <strong>${h(val(k, b))}</strong></div>`).join("");

const PARTS_IMPORT = {
  title: "部品の Excel取込", what: "追加・変更・削除", endpoint: "/parts/import",
  count: p => ["add", "update", "delete"].reduce((s, k) => s + p.catalog[k].length, 0) + p.serial.add.length + p.serial.update.length,
  preview: p => {
    const c = p.catalog, s = p.serial;
    const eqName = id => { const e = state.equipment.find(x => x.id == id); return e ? (e.code ? e.code + " " : "") + eqTitle(e) : "なし"; };
    const val = (k, v) => (v == null || v === "" ? "（空欄）" : k === "equipment_id" ? eqName(v) : k === "unit_price" ? yen(v) : String(v));
    return `
      ${impSection("部品一覧：追加", c.add, a => `<li><span class="muted">${h(a.row)}行目</span> ${h([a.group_name, a.machine].filter(Boolean).join(" / "))} ／ <strong>${h(a.name)}</strong> ${a.unit_price != null ? yen(a.unit_price) : ""}</li>`)}
      ${impSection("部品一覧：変更", c.update, u => `<li><span class="muted">${h(u.row)}行目</span> <strong>${h(u.name)}</strong>${impChanges(u.changes, val)}</li>`)}
      ${impSection("部品一覧：削除", c.delete, d => `<li><span class="muted">${h(d.row)}行目</span> <strong>${h(d.name)}</strong></li>`)}
      ${impSection("研磨管理部品：追加", s.add, a => `<li><span class="muted">${h(a.row)}行目</span> <strong>${h(a.serial)}</strong> ${h(a.part_type || "")} ${h(a.status || "")}</li>`)}
      ${impSection("研磨管理部品：変更", s.update, u => `<li><span class="muted">${h(u.row)}行目</span> <strong>${h(u.serial)}</strong>${impChanges(u.changes, val)}</li>`)}`;
  },
  done: r => `取り込みました（部品一覧 追加${r.catalog.add}・変更${r.catalog.update}・削除${r.catalog.delete}／研磨管理 追加${r.serial.add}・変更${r.serial.update}）`,
};

const EQUIPMENT_IMPORT = {
  title: "設備台帳の Excel取込", what: "追加・変更", endpoint: "/equipment/import",
  count: p => p.add.length + p.update.length,
  preview: p => {
    const val = (k, v) => (v == null || v === "" ? "（空欄）" : k === "vendor_id" ? p.vendors[v] || v : String(v));
    return `
      ${impSection("設備：追加", p.add, a => `<li><span class="muted">${h(a.row)}行目</span> ${a.code ? `<span class="code">${h(a.code)}</span> ` : ""}<strong>${h(a.label)}</strong> <span class="muted">${h(a.area)} ／ ${h(a.category)}</span></li>`)}
      ${impSection("設備：変更", p.update, u => `<li><span class="muted">${h(u.row)}行目</span> <strong>${h(u.label)}</strong>${impChanges(u.changes, val, { ...IMPORT_LABELS, name: "正式名", note: "メモ" })}</li>`)}`;
  },
  done: r => `取り込みました（設備 追加${r.add}・変更${r.update}）`,
  after: async () => { state.equipment = []; state.meta = await api("/meta"); },  // 設備・エリアの一覧を読み直す
};

const INSTRUMENTS_IMPORT = {
  title: "測定機器の Excel取込", what: "追加・変更", endpoint: "/instruments/import",
  count: p => p.add.length + p.update.length,
  preview: p => {
    const labels = Object.fromEntries(INST_INFO.concat([["kind", "種類"], ["no", "№"], ["status", "状態"], ["purchased", "購入日"], ["note", "メモ"]]));
    const val = (k, v) => (v == null || v === "" ? "（空欄）" : String(v));
    return `
      ${impSection("測定機器：追加", p.add, a => `<li><span class="muted">${h(a.row)}行目</span> <strong>${h(a.label)}</strong> <span class="muted">${h(a.area || "エリアなし")} ／ ${h(a.status)}</span></li>`)}
      ${impSection("測定機器：変更", p.update, u => `<li><span class="muted">${h(u.row)}行目</span> <strong>${h(u.label)}</strong>${impChanges(u.changes, val, labels)}</li>`)}`;
  },
  done: r => `取り込みました（測定機器 追加${r.add}・変更${r.update}）`,
};

async function openPartDetail(id) {
  const p = await api(`/parts/${id}`);
  await loadEquipment();
  const eq = state.equipment.find(e => e.id === p.equipment_id);
  openModal(`部品 ${p.serial}`, `
    <dl class="info">
      <dt>種別</dt><dd>${h(p.part_type)}</dd>
      <dt>専用機</dt><dd>${eq ? h(eq.name) : "共通/不明"}</dd>
      <dt>状態</dt><dd>${h(p.status)}</dd>
      <dt>研磨回数</dt><dd>${grindMeter(p)}</dd>
      <dt>保管場所</dt><dd>${h(p.location || "")}</dd>
      <dt>メモ</dt><dd>${h(p.note)}</dd>
    </dl>
    <h3 style="margin:18px 0 8px;font-size:15px">記録を追加</h3>
    <div class="form-grid" id="ev-form">
      <label class="field"><span>内容</span><select name="event">${state.meta.part_events.map(e => `<option>${e}</option>`).join("")}</select></label>
      <label class="field"><span>日付</span><input type="date" name="event_date" value="${state.meta.today}"></label>
      <label class="field"><span>アワーメーター（h）</span><input type="number" step="0.1" name="hour_meter" inputmode="decimal"></label>
      <label class="field"><span>メモ</span><input name="note"></label>
    </div>
    <h3 style="margin:18px 0 8px;font-size:15px">履歴</h3>
    <ul class="timeline">${p.events.map(ev => `<li style="cursor:default"><div class="tl-date">${fmtDate(ev.event_date) || "日付不明"}${ev.hour_meter != null ? ` ・ ${ev.hour_meter}h` : ""}${ev.equipment_name ? ` ・ ${h(ev.equipment_name)}` : ""}</div><div class="tl-title">${h(ev.event)}</div>${ev.note ? `<div class="tl-body">${h(ev.note)}</div>` : ""}</li>`).join("") || '<li class="muted">記録なし</li>'}</ul>`, `
    <button type="button" class="btn left" id="edit-part">部品情報を編集</button>
    <button type="button" class="btn" data-close>閉じる</button>
    <button type="submit" class="btn primary">記録する</button>`);
  $("#edit-part").addEventListener("click", () => openPartForm(p));
  $("#modal-form").onsubmit = async e => {
    e.preventDefault();
    const data = Object.fromEntries($$("#ev-form [name]").map(el => [el.name, el.value]));
    try {
      const r = await api(`/parts/${id}/events`, { method: "POST", body: data });
      closeModal();
      toast(r.message || "記録しました", r.message ? 6000 : 2600);
      router();
    } catch (ex) { toast(ex.message); }
  };
}

async function openPartForm(p) {
  await loadEquipment();
  const v = p || { part_type: "フィルタースクリュー", grind_count: 0, grind_limit: 10, status: "予備" };
  openModal(p ? "部品情報の編集" : "部品を登録", `
    <div class="form-grid">
      <label class="field"><span>種別 *</span><input name="part_type" value="${h(v.part_type)}"></label>
      <label class="field"><span>シリアル *</span><input name="serial" value="${h(v.serial || "")}" ${p ? "readonly" : ""}></label>
      <label class="field"><span>専用機</span><select name="equipment_id"><option value="">共通/不明</option>${equipmentOptions(e => inArea(e) || e.id == v.equipment_id, v.equipment_id)}</select></label>
      <label class="field"><span>状態</span><select name="status">${state.meta.part_statuses.map(s => `<option ${v.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></label>
      <label class="field"><span>研磨回数</span><input type="number" min="0" name="grind_count" value="${h(v.grind_count ?? "")}"></label>
      <label class="field"><span>研磨上限</span><input type="number" min="1" name="grind_limit" value="${h(v.grind_limit ?? 10)}"></label>
      <label class="field full"><span>保管場所</span><input name="location" list="loc-list" value="${h(v.location || "")}" placeholder="例: 部品庫 棚A-2">${locList()}</label>
      <label class="field full"><span>メモ</span><textarea name="note">${h(v.note || "")}</textarea></label>
    </div><p class="err" id="form-err" hidden></p>`, `
    <button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">保存</button>`);
  const form = $("#modal-form");
  form.onsubmit = async e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    try {
      if (p) await api(`/parts/${p.id}`, { method: "PUT", body: data });
      else await api("/parts", { method: "POST", body: data });
      state.meta.locations = (await api("/meta")).locations;  // 保管場所の候補を最新にする
      closeModal(); toast("保存しました"); router();
    } catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  };
}

/* ================================================================ プラ点検 */
/* チェック表（紙の「プラスチック部品チェック表」）の 1 行ごとに ○×－ をつける。行はプラリストの行と紐づく */
const PLA_DEFECTS = ["破損", "欠け", "割れ", "変形", "紛失", "ゆるみ", "摩耗"];
const plaState = {
  meta: null, process: null, date: null, timing: null, sheet: null, onlyTodo: false,
  month: null, q: "", showInactive: false, onlyUnlinked: false, editSheet: null, showOldSheets: false,
};
const plaStamp = () => `${state.meta.today}T${new Date().toTimeString().slice(0, 5)}`;
const hazardBadge = hz => (hz ? `<span class="hz hz-${h(hz)}" title="危害度 ${h(hz)}">${h(hz)}</span>` : "");
const photoUrl = f => `/pla-photos/${encodeURIComponent(f)}`;

async function plaInit() {
  plaState.meta ||= await api("/pla/meta");
  if (!plaState.process) {
    // 右上のエリア（前処理・後処理・タレ工程）に合わせて工程を選んでおく
    const byArea = Object.entries(plaState.meta.process_area).find(([, a]) => a === state.area);
    plaState.process = byArea ? byArea[0] : plaState.meta.processes[0];
  }
  plaState.date ||= state.meta.today;
  plaState.timing ||= new Date().getHours() < 12 ? "始業時" : "終業時";
  plaState.month ||= state.meta.today.slice(0, 7);
}

function plaHeader(tab) {
  const p = plaState.meta.processes;
  const t = (key, label) => `<a href="#/pla${key ? "/" + key : ""}" class="${tab === (key || "check") ? "on" : ""}">${label}</a>`;
  return `<div class="tabs-row">
    <nav class="tabs">${t("", "点検する")}${t("review", "確認・記録")}${t("sheets", "チェック表")}${t("items", "プラリスト")}</nav>
    <div class="seg small" id="pla-proc">${p.map(x => `<label><input type="radio" name="pla-proc" value="${h(x)}" ${x === plaState.process ? "checked" : ""}>${h(x)}</label>`).join("")}</div>
  </div>`;
}
function bindPlaHeader() {
  $$("#pla-proc input").forEach(r => r.addEventListener("change", () => {
    plaState.process = r.value; plaState.sheet = null; plaState.editSheet = null; router();
  }));
}

async function renderPla(tab) {
  await plaInit();
  if (tab === "review") return renderPlaReview();
  if (tab === "items") return renderPlaItems();
  if (tab === "sheets") return renderPlaSheets();
  return renderPlaCheck();
}

/* 写真を大きく見る（← → で切り替え） */
function openLightbox(photos, start = 0, caption = "") {
  let i = start;
  const box = document.createElement("div");
  box.className = "lightbox";
  const draw = () => {
    box.innerHTML = `<button class="lb-close" aria-label="閉じる">✕</button>
      ${photos.length > 1 ? `<button class="lb-prev" aria-label="前の写真">‹</button><button class="lb-next" aria-label="次の写真">›</button>` : ""}
      <img src="${photoUrl(photos[i].file)}" alt="">
      <div class="lb-cap">${h(caption)}${photos.length > 1 ? `　${i + 1} / ${photos.length}` : ""}</div>`;
    box.querySelector(".lb-close").onclick = close;
    box.querySelector(".lb-prev")?.addEventListener("click", e => { e.stopPropagation(); i = (i + photos.length - 1) % photos.length; draw(); });
    box.querySelector(".lb-next")?.addEventListener("click", e => { e.stopPropagation(); i = (i + 1) % photos.length; draw(); });
  };
  const key = e => {
    if (e.key === "Escape") close();
    if (e.key === "ArrowLeft" && photos.length > 1) { i = (i + photos.length - 1) % photos.length; draw(); }
    if (e.key === "ArrowRight" && photos.length > 1) { i = (i + 1) % photos.length; draw(); }
  };
  const close = () => { box.remove(); document.removeEventListener("keydown", key); };
  box.addEventListener("click", e => { if (e.target === box) close(); });
  document.addEventListener("keydown", key);
  draw();
  document.body.append(box);
}

const pointPhotos = p => (p.photos.length
  ? `<button type="button" class="pla-thumb" data-lb="${p.id}"><img src="${photoUrl(p.photos[0].file)}" alt="写真" loading="lazy">${p.photos.length > 1 ? `<span>${p.photos.length}</span>` : ""}</button>`
  : `<div class="pla-thumb none">写真なし</div>`);
const pointLinks = p => (p.items.length
  ? `<details class="pla-links"><summary>プラリスト ${p.items.length}件 ${[...new Set(p.items.map(i => i.hazard).filter(Boolean))].sort().map(hazardBadge).join("")}</summary>
      <ul>${p.items.map(i => `<li>${hazardBadge(i.hazard)}${h(i.item)} <span class="muted">${h([i.color, i.material_maker || i.material].filter(Boolean).join(" ・ "))}</span></li>`).join("")}</ul></details>`
  : "");

/* ---------------------------------------------------------------- 点検する */
async function renderPlaCheck() {
  const qs = `process=${encodeURIComponent(plaState.process)}&date=${plaState.date}&timing=${encodeURIComponent(plaState.timing)}`;
  const d = await api(`/pla/check?${qs}`);
  const res = d.results;  // point_id → 結果
  const sheets = d.sheets;
  const allPoints = sheets.flatMap(s => s.points);
  if (!plaState.sheet || !sheets.some(s => s.id === plaState.sheet)) {
    plaState.sheet = (sheets.find(s => s.points.some(p => !res[p.id])) || sheets[0] || {}).id;
  }
  view.innerHTML = `
    ${plaHeader("check")}
    <div class="pla-bar">
      <label class="pla-date">日付 <input type="date" id="pla-date" value="${h(plaState.date)}"></label>
      <div class="seg" id="pla-timing">${plaState.meta.timings.map(t => `<label><input type="radio" name="pla-timing" value="${t}" ${t === plaState.timing ? "checked" : ""}>${t}</label>`).join("")}</div>
      <div class="pla-progress" id="pla-progress"></div>
    </div>
    ${d.review ? `<p class="pla-reviewed">✓ ${h(d.review.reviewer)} さんが確認済みです（${h(fmtDate(d.review.reviewed_at.slice(0, 10)))}）。直したときは確認をやり直してもらってください。</p>` : ""}
    ${!currentUser() ? `<p class="err" style="font-size:15px">右上の「記入者」に名前を入れてから点検してください。</p>` : ""}
    <div class="pla-layout">
      <aside class="pla-eqs card">
        <select id="pla-eq-select" class="pla-eq-select">${sheets.map(s => `<option value="${s.id}" ${s.id === plaState.sheet ? "selected" : ""}>${h(s.title)}</option>`).join("")}</select>
        <ul id="pla-eq-list"></ul>
      </aside>
      <section class="pla-main" id="pla-main"></section>
    </div>`;
  bindPlaHeader();
  $("#pla-date").addEventListener("change", e => { if (e.target.value) { plaState.date = e.target.value; router(); } });
  $$("#pla-timing input").forEach(r => r.addEventListener("change", () => { plaState.timing = r.value; router(); }));
  if (!sheets.length) { $("#pla-main").innerHTML = `<p class="empty">チェック表がありません。「チェック表」タブで作ってください。</p>`; return; }

  const stat = pts => ({ done: pts.filter(p => res[p.id]).length, ng: pts.filter(p => res[p.id]?.result === "ng").length, total: pts.length });
  const drawProgress = () => {
    const s = stat(allPoints);
    const sh = sheets.filter(x => stat(x.points).done === x.points.length).length;
    $("#pla-progress").innerHTML = `
      <div class="meter-bar"><div class="meter-fill ${s.done === s.total ? "ok" : ""}" style="width:${Math.round((s.done / s.total) * 100)}%"></div></div>
      <span>表 <b>${sh}</b>/${sheets.length}・箇所 <b>${s.done}</b>/${s.total}</span>${s.ng ? `<span class="lv over">× 異常 ${s.ng}</span>` : ""}`;
  };
  const drawList = () => {
    $("#pla-eq-list").innerHTML = sheets.map(s => {
      const st = stat(s.points);
      const cls = st.ng ? "ng" : st.done === st.total ? "done" : st.done ? "part" : "";
      return `<li class="${cls} ${s.id === plaState.sheet ? "on" : ""}" data-s="${s.id}"><span class="pla-eq-name">${h(s.title)}</span><span class="pla-eq-count">${st.ng ? "× " : st.done === st.total ? "✓ " : ""}${st.done}/${st.total}</span></li>`;
    }).join("");
    $$("#pla-eq-list li").forEach(li => li.addEventListener("click", () => select(+li.dataset.s)));
    $$("#pla-eq-select option").forEach(o => {
      const st = stat(sheets.find(s => s.id == o.value).points);
      o.textContent = `${st.ng ? "× " : st.done === st.total ? "✓ " : ""}${sheets.find(s => s.id == o.value).title}（${st.done}/${st.total}）`;
    });
  };
  const save = async list => {
    try {
      await api("/pla/results", { method: "PUT", body: { date: plaState.date, timing: plaState.timing, checked_by: currentUser(), results: list } });
      return true;
    } catch (ex) { toast(ex.message, 4000); return false; }
  };
  const drawMain = () => {
    const sheet = sheets.find(s => s.id === plaState.sheet);
    const shown = plaState.onlyTodo ? sheet.points.filter(p => !res[p.id]) : sheet.points;
    const idx = sheets.indexOf(sheet);
    const next = sheets.slice(idx + 1).find(s => s.points.some(p => !res[p.id])) || sheets[idx + 1];
    $("#pla-main").innerHTML = `
      <div class="pla-eq-head">
        <h2>${h(sheet.title)}</h2>
        <div class="pla-eq-actions">
          <label class="muted" style="font-size:13px"><input type="checkbox" id="pla-todo" ${plaState.onlyTodo ? "checked" : ""}> 未点検だけ表示</label>
          <button class="btn" id="pla-all-ok">残りをすべて ○</button>
        </div>
      </div>
      ${sheet.photos.length ? `<div class="pla-place"><span class="muted">場所の写真</span>${sheet.photos.map((ph, i) => `<button type="button" class="pla-place-ph" data-i="${i}"><img src="${photoUrl(ph.file)}" alt="場所の写真" loading="lazy"></button>`).join("")}</div>` : ""}
      <ul class="pla-items">${shown.map((p, n) => {
        const r = res[p.id];
        return `<li class="pla-item ${r ? "r-" + r.result : ""}" data-id="${p.id}">
          ${pointPhotos(p)}
          <div class="pla-item-info">
            ${p.location ? `<div class="pla-loc">📍 ${h(p.location)}</div>` : ""}
            <div class="pla-item-name">${h(p.item_text)}</div>
            ${pointLinks(p)}
            ${r?.result === "ng" ? `<div class="pla-ng-note">× ${h(r.note || "")}</div>` : ""}
            ${r ? `<div class="pla-who">${h(r.checked_by || "")} ${h((r.checked_at || "").slice(11, 16))}</div>` : ""}
          </div>
          <div class="pla-btns">
            <button class="pla-btn ok ${r?.result === "ok" ? "on" : ""}" data-r="ok" title="異常なし">○</button>
            <button class="pla-btn ng ${r?.result === "ng" ? "on" : ""}" data-r="ng" title="異常あり">×</button>
            <button class="pla-btn na ${r?.result === "na" ? "on" : ""}" data-r="na" title="稼働なし・使っていない">－</button>
          </div>
        </li>`;
      }).join("") || `<li class="empty">このチェック表はすべて点検済みです</li>`}</ul>
      ${next && next !== sheet ? `<div class="pla-next"><button class="btn primary lg" id="pla-next">次のチェック表へ：${h(next.title)} →</button></div>` : ""}`;

    $("#pla-todo").addEventListener("change", e => { plaState.onlyTodo = e.target.checked; drawMain(); });
    $$(".pla-place-ph").forEach(b => b.addEventListener("click", () => openLightbox(sheet.photos, +b.dataset.i, `${sheet.title}　場所の写真`)));
    $$("#pla-main [data-lb]").forEach(b => b.addEventListener("click", () => {
      const p = sheet.points.find(x => x.id == b.dataset.lb);
      openLightbox(p.photos, 0, [p.location, p.item_text.replace(/\n/g, " ")].filter(Boolean).join("　"));
    }));
    $("#pla-all-ok").addEventListener("click", async () => {
      const todo = sheet.points.filter(p => !res[p.id]);
      if (!todo.length) return toast("このチェック表はすべて点検済みです");
      if (!(await save(todo.map(p => ({ point_id: p.id, result: "ok" }))))) return;
      todo.forEach(p => (res[p.id] = { result: "ok", checked_by: currentUser(), checked_at: plaStamp() }));
      toast(`${todo.length} 箇所を ○ にしました`);
      redraw();
    });
    $("#pla-next")?.addEventListener("click", () => { select(next.id); window.scrollTo({ top: 0, behavior: "smooth" }); });
    $$("#pla-main .pla-item").forEach(li => {
      const id = +li.dataset.id;
      li.querySelectorAll(".pla-btn").forEach(b => b.addEventListener("click", async () => {
        const cur = res[id];
        const r = b.dataset.r;
        if (r === "ng") return openPlaNg(sheet, sheet.points.find(p => p.id === id), cur, async note => {
          if (!(await save([{ point_id: id, result: "ng", note }]))) return false;
          res[id] = { result: "ng", note, checked_by: currentUser(), checked_at: plaStamp() };
          redraw();
          return true;
        });
        const clear = cur?.result === r;  // 同じボタンをもう一度押したら取り消し
        if (!(await save([{ point_id: id, result: clear ? "" : r }]))) return;
        if (clear) delete res[id];
        else res[id] = { result: r, checked_by: currentUser(), checked_at: plaStamp() };
        redraw();
      }));
    });
  };
  const redraw = () => { drawProgress(); drawList(); drawMain(); };
  const select = id => { plaState.sheet = id; $("#pla-eq-select").value = id; drawList(); drawMain(); };
  $("#pla-eq-select").addEventListener("change", e => select(+e.target.value));
  redraw();
}

function openPlaNg(sheet, p, cur, onSave) {
  openModal("異常あり", `
    <div class="pla-ng-head">
      ${p.photos.length ? `<img src="${photoUrl(p.photos[0].file)}" alt="">` : ""}
      <p><b>${h(sheet.title)}</b><br>${p.location ? h(p.location) + "／" : ""}${h(p.item_text.replace(/\n/g, " "))}</p>
    </div>
    <div class="pla-defects">${PLA_DEFECTS.map(x => `<button type="button" class="chip" data-x="${x}">${x}</button>`).join("")}</div>
    <label class="field full" style="margin-top:12px"><span>異常の内容<em class="req">*</em></span>
      <textarea name="ng_note" rows="3" placeholder="例: 角が欠けている。欠片は見つからず">${h(cur?.result === "ng" ? cur.note || "" : "")}</textarea></label>
    <p class="muted" style="font-size:13px">欠片が見つからないときは、製品への混入がないか責任者にすぐ報告してください。</p>
    <p class="err" id="form-err" hidden></p>`, `
    <button type="button" class="btn" data-close>キャンセル</button>
    <button type="submit" class="btn danger-fill">× 異常ありで記録</button>`);
  const ta = $("#modal-form [name=ng_note]");
  $$(".pla-defects .chip").forEach(c => c.addEventListener("click", () => {
    ta.value = ta.value.includes(c.dataset.x) ? ta.value : (ta.value ? ta.value + "、" : "") + c.dataset.x;
    ta.focus();
  }));
  $("#modal-form").onsubmit = async e => {
    e.preventDefault();
    if (!ta.value.trim()) { $("#form-err").textContent = "異常の内容を書いてください"; $("#form-err").hidden = false; return; }
    if (await onSave(ta.value.trim())) { closeModal(); toast("異常ありで記録しました"); }
  };
  setTimeout(() => ta.focus(), 50);
}

/* ---------------------------------------------------------------- 確認・記録 */
async function renderPlaReview() {
  const d = await api(`/pla/summary?process=${encodeURIComponent(plaState.process)}&month=${plaState.month}`);
  const [y, m] = plaState.month.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  const dates = [];
  for (let i = last; i >= 1; i--) {
    const iso = `${plaState.month}-${String(i).padStart(2, "0")}`;
    if (iso <= state.meta.today) dates.push(iso);
  }
  const cell = (iso, t) => {
    const c = d.days[iso]?.[t];
    if (!c || (!c.done && !c.review)) return `<td class="pla-cell" data-d="${iso}" data-t="${t}"><span class="muted">未実施</span></td>`;
    return `<td class="pla-cell ${c.ng ? "has-ng" : ""}" data-d="${iso}" data-t="${t}">
      <div class="pla-cell-top"><b>${c.done}</b>/${d.total}${c.done >= d.total ? ' <span class="lv ok">完了</span>' : ' <span class="lv soon">途中</span>'}${c.ng ? ` <span class="lv over">× ${c.ng}</span>` : ""}</div>
      <div class="pla-cell-sub">${c.checkers ? "点検 " + h(c.checkers.replaceAll(",", "、")) : ""}</div>
      <div class="pla-cell-sub">${c.review ? `<span class="pla-ok">✓ 確認 ${h(c.review.reviewer)}</span>` : '<span class="muted">未確認</span>'}</div>
    </td>`;
  };
  const wd = iso => "日月火水木金土"[new Date(iso + "T00:00").getDay()];
  view.innerHTML = `
    ${plaHeader("review")}
    <div class="toolbar">
      <div class="cal-nav">
        <button class="btn small" id="pm-prev" aria-label="前の月">‹</button>
        <strong>${y}年${m}月</strong>
        <button class="btn small" id="pm-next" aria-label="次の月">›</button>
      </div>
      <span style="flex:1"></span>
      <button class="btn" id="pla-scan">紙のチェック表（PDF）を取り込む</button>
      <a class="btn" href="/api/pla/export.xlsx?process=${encodeURIComponent(plaState.process)}&month=${plaState.month}" download>この月の点検記録をExcel出力</a>
    </div>
    ${d.ng.length ? `<div class="card pla-ng-card"><h3>この月の異常 <span class="sub">${d.ng.length}件</span></h3>
      <div class="table-wrap"><table class="list responsive"><thead><tr><th>日付</th><th>チェック表・箇所</th><th>内容</th><th>点検者</th><th></th></tr></thead><tbody>
      ${d.ng.map(r => `<tr><td class="nowrap" data-label="日付">${fmtDate(r.check_date)} ${h(r.timing)}</td>
        <td data-label="チェック表・箇所"><b>${h(r.sheet_title)}</b><br>${h([r.location, r.item_text.replace(/\n/g, " ")].filter(Boolean).join("／"))}</td>
        <td data-label="内容">${h(r.note || "")}</td><td class="nowrap" data-label="点検者">${h(r.checked_by || "")}</td>
        <td class="nowrap"><button class="btn small pla-fix" data-i="${r.id}">修理を記録</button></td></tr>`).join("")}
      </tbody></table></div></div>` : ""}
    <p class="muted" style="font-size:13px;margin:8px 0">使っているチェック表の箇所は ${d.total} 箇所です。マスを押すと中身を見て「確認」できます。</p>
    <div class="table-wrap"><table class="list pla-month"><thead><tr><th>日付</th>${plaState.meta.timings.map(t => `<th>${t}</th>`).join("")}</tr></thead><tbody>
      ${dates.map(iso => `<tr class="${wd(iso) === "日" ? "sun" : wd(iso) === "土" ? "sat" : ""}"><td class="nowrap"><b>${Number(iso.slice(8))}日</b>（${wd(iso)}）</td>${plaState.meta.timings.map(t => cell(iso, t)).join("")}</tr>`).join("") || `<tr><td colspan="3" class="empty">まだ日付がありません</td></tr>`}
    </tbody></table></div>`;
  const move = step => { const dd = new Date(y, m - 1 + step, 1); plaState.month = `${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, "0")}`; router(); };
  $("#pm-prev").addEventListener("click", () => move(-1));
  $("#pm-next").addEventListener("click", () => move(1));
  $$(".pla-cell").forEach(td => td.addEventListener("click", () => openPlaDay(td.dataset.d, td.dataset.t)));
  $("#pla-scan").addEventListener("click", openPlaScan);
  $$(".pla-fix").forEach(b => b.addEventListener("click", () => {
    const r = d.ng.find(x => x.id == b.dataset.i);
    openRecordForm(null, { kind: "不定期", status: "未着手", content: `プラ点検で異常：${r.sheet_title}`, reason: `${fmtDate(r.check_date)} ${r.timing}　${r.sheet_title}／${[r.location, r.item_text.replace(/\n/g, " ")].filter(Boolean).join(" ")}：${r.note || ""}（点検者 ${r.checked_by || ""}）` });
  }));
  bindPlaHeader();
}

/* ---------------------------------------------------------------- 紙のチェック表（PDF）の取り込み
   PDF を Gemini に読ませて下書きを作り、マス目で見て直してから保存する。 */
const PLA_MARK = { ok: "○", ng: "×", na: "－", "?": "？" };

/* 文字をクリップボードへ（http の LAN では navigator.clipboard が使えないので代わりの方法も試す） */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* 下で代わりにコピー */ }
  const ta = Object.assign(document.createElement("textarea"), { value: text });
  ta.style.cssText = "position:fixed;opacity:0";
  (modal.open ? modal : document.body).appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { /* noop */ }
  ta.remove();
  return ok;
}

function openPlaScan() {
  const api_ = plaState.meta.scan_api;
  openModal("紙のチェック表を取り込む", `
    <p style="margin-top:0">スキャンした「プラスチック部品チェック表」の PDF を Gemini に読ませて、点検の記録にします。
      前工程・後工程・タレ工程の表が 1 つの PDF に混ざっていてもかまいません。
      読み取った結果は保存する前にマス目で確認・修正できます。</p>
    <label class="field"><span>読ませる PDF<em class="hint">（選んでおくと、確認画面に紙の画像が出て日付やマークを見比べられます）</em></span>
      <input type="file" name="file" accept="application/pdf,.pdf"></label>
    <ol class="scan-steps">
      <li><button type="button" class="btn" id="scan-copy">プロンプトをコピー</button>
        <span class="muted">全工程のチェック表の一覧と、答えの形の指示が入っています</span></li>
      <li><a class="btn" href="https://gemini.google.com/app" target="_blank" rel="noopener">Gemini を開く</a>
        <span class="muted">PDF を添付して、コピーした文章を貼り付けて送ります</span></li>
      <li>Gemini の答え（<code>{</code> から始まる JSON）を全部コピーして、ここに貼り付けます
        <textarea name="pasted" rows="6" placeholder='{"pages": [ ... ]}'></textarea></li>
    </ol>
    <p class="muted" style="font-size:13px">ページが多いと答えが途中で切れることがあります。5 ページくらいずつに分けると確実です。
      会社の記録を送るので、会社で使ってよいアカウントの Gemini を使ってください。</p>
    ${api_ ? `<details class="scan-api"><summary>API キーで自動で読み取る</summary>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px">
        <button type="button" class="btn" id="scan-go">上で選んだ PDF を読み取る</button>
      </div><p class="muted" style="font-size:13px">1 ページに数十秒かかります。</p></details>` : ""}
    <p class="err" id="form-err" hidden></p>`, `
    <button type="button" class="btn" data-close>キャンセル</button>
    <button type="submit" class="btn primary" id="scan-paste">貼り付けた答えを取り込む</button>`);
  const form = $("#modal-form");
  const err = msg => { $("#form-err").textContent = msg; $("#form-err").hidden = !msg; };
  const busy = async (b, label, fn) => {
    const old = b.textContent;
    b.disabled = true; b.textContent = label; err("");
    try {
      const file = form.elements.file.files[0];
      const fd = new FormData();
      if (file) fd.append("file", file);
      // 紙の画像は読み取りと同時に作る（失敗しても確認画面は出す）
      const [draft, imgs] = await Promise.all([fn(), file ? api("/pla/scan/pages", { method: "POST", body: fd }).catch(() => null) : null]);
      if (!draft.pages.length) return err(["読み取れたチェック表がありませんでした。", ...draft.warnings].join(" "));
      if (file && !imgs) toast("紙の画像を作れませんでした。画像なしで確認してください", 4000);
      openPlaScanDraft({ ...draft, images: imgs?.images || [] });
    } catch (ex) { err(ex.message); }
    finally { if (b.isConnected) { b.disabled = false; b.textContent = old; } }
  };
  $("#scan-copy").addEventListener("click", async () => {
    try {
      const r = await api("/pla/scan/prompt");
      if (await copyText(r.prompt)) toast("プロンプトをコピーしました。Gemini に PDF と一緒に貼り付けてください", 4000);
      else window.prompt("この文章をコピーしてください", r.prompt);
    } catch (ex) { err(ex.message); }
  });
  form.onsubmit = e => {
    e.preventDefault();
    const text = form.elements.pasted.value.trim();
    if (!text) return err("Gemini の答えを貼り付けてください");
    busy($("#scan-paste"), "取り込み中…", () => api("/pla/scan/paste", { method: "POST", body: { text } }));
  };
  $("#scan-go")?.addEventListener("click", () => {
    const file = form.elements.file.files[0];
    if (!file) return err("PDF を選んでください");
    const fd = new FormData();
    fd.append("file", file);
    busy($("#scan-go"), "読み取り中…", () => api("/pla/scan", { method: "POST", body: fd }));
  });
}

function openPlaScanDraft(draft) {
  const pages = draft.pages;
  const opened = new Set();  // 全体を広げて見ているページ
  const wd = d => d ? "（" + "日月火水木金土"[new Date(d + "T00:00").getDay()] + "）" : "";
  let overwrite = false;
  const cellsOf = (pi, ci) => pages[pi].columns[ci].cells;
  const draw = () => {
    const body = $("#modal-body");
    const top = body ? body.scrollTop : 0;
    const unsure = pages.reduce((n, p) => n + p.columns.reduce((m, c) => m + Object.values(c.cells).filter(x => x.result === "?").length, 0), 0);
    const clash = pages.reduce((n, p) => n + p.columns.reduce((m, c) => m + Object.values(c.cells).filter(x => x.existing && (x.existing.result !== x.result || (x.existing.note || "") !== (x.note || ""))).length, 0), 0);
    openModal(`読み取り結果の確認（${draft.file_name || "PDF"}）`, `
      <p style="margin-top:0">紙と見比べて、違うマスは選び直してください。<b>保存するまで記録には入りません。</b></p>
      ${draft.warnings.length ? `<ul class="scan-warn">${draft.warnings.map(w => `<li>${h(w)}</li>`).join("")}</ul>` : ""}
      <p class="scan-legend"><span class="scan-sw unsure"></span>読めなかったマス（${unsure}）
        <span class="scan-sw clash"></span>記録済みと違うマス（${clash}）</p>
      ${pages.map((p, pi) => `<section class="scan-page">
        <h3>${h(p.title)} <span class="sub">${h(p.process)}・${p.page}ページ目${p.title_on_paper && p.title_on_paper !== p.title ? `・紙の題名「${h(p.title_on_paper)}」` : ""}</span></h3>
        ${p.comment ? `<p class="muted" style="font-size:13px">読み取りのメモ: ${h(p.comment)}</p>` : ""}
        ${draft.images[p.page - 1] ? `<div class="scan-paper ${opened.has(pi) ? "open" : ""}" data-paper="${pi}" title="クリックで全体を表示／たたむ">
          <img src="${draft.images[p.page - 1]}" alt="${p.page}ページ目の紙"></div>` : ""}
        <div class="table-wrap"><table class="list plain scan-grid"><thead>
          <tr><th rowspan="3">点検箇所・項目</th>${p.columns.map((c, ci) => `<th class="${c.date_unsure ? "unsure" : ""}"><input type="date" data-col="${pi}:${ci}" data-k="date" value="${h(c.date || "")}" class="${c.date ? "" : "missing"}">
            <div class="scan-date-sub">${c.date_text ? `紙「${h(c.date_text)}」` : ""}${wd(c.date)}</div></th>`).join("")}</tr>
          <tr>${p.columns.map((c, ci) => `<th><select data-col="${pi}:${ci}" data-k="timing">${plaState.meta.timings.map(t => `<option ${t === c.timing ? "selected" : ""}>${t}</option>`).join("")}</select></th>`).join("")}</tr>
          <tr>${p.columns.map((c, ci) => `<th class="${c.name_unsure || !c.checked_by ? "unsure" : ""}"><input data-col="${pi}:${ci}" data-k="checked_by" value="${h(c.checked_by)}" placeholder="点検者" list="author-list">
            ${c.name_text && c.name_text !== c.checked_by ? `<div class="scan-date-sub">紙「${h(c.name_text)}」</div>` : ""}</th>`).join("")}</tr>
        </thead><tbody>
          ${p.points.map(pt => `<tr><td class="scan-pt">${pt.location ? `<span class="muted">${h(pt.location)}</span><br>` : ""}${h(pt.item_text.replace(/\n/g, " "))}</td>
            ${p.columns.map((c, ci) => {
              const x = c.cells[pt.id] || {};
              const ex = x.existing;
              const diff = ex && (ex.result !== x.result || (ex.note || "") !== (x.note || ""));
              return `<td class="scan-cell ${x.result === "?" ? "unsure" : ""} ${diff ? "clash" : ""} ${x.result === "ng" ? "ng" : ""}"
                ${ex ? `title="記録済み: ${h(PLA_MARK[ex.result] || "")}${ex.note ? " " + h(ex.note) : ""}（${h(ex.checked_by || "")}）"` : ""}>
                <select data-cell="${pi}:${ci}:${pt.id}"><option value=""></option>${["ok", "ng", "na"].map(k => `<option value="${k}" ${x.result === k ? "selected" : ""}>${PLA_MARK[k]}</option>`).join("")}${x.result === "?" ? `<option value="?" selected>？</option>` : ""}</select>
                ${x.result === "ng" ? `<input data-note="${pi}:${ci}:${pt.id}" value="${h(x.note || "")}" placeholder="異常の内容">` : ""}</td>`;
            }).join("")}</tr>`).join("")}
        </tbody></table></div></section>`).join("")}
      <p class="err" id="form-err" hidden></p>`, `
      <label class="left muted" style="font-size:13px"><input type="checkbox" id="scan-over" ${overwrite ? "checked" : ""}> 記録済みのマスも上書きする</label>
      <button type="button" class="btn" data-close>やめる</button>
      <button type="submit" class="btn primary">この内容で保存</button>`);
    modal.classList.add("wide");
    $("#modal-body").scrollTop = top;
    $("#scan-over").addEventListener("change", e => (overwrite = e.target.checked));
    $$("#modal-body [data-col]").forEach(el => el.addEventListener("change", () => {
      const [pi, ci] = el.dataset.col.split(":").map(Number);
      pages[pi].columns[ci][el.dataset.k] = el.value.trim() || (el.dataset.k === "date" ? null : "");
      if (el.dataset.k === "date") { pages[pi].columns[ci].date_unsure = false; draw(); }
      if (el.dataset.k === "checked_by") { pages[pi].columns[ci].name_unsure = false; draw(); }
    }));
    $$("#modal-body [data-paper]").forEach(el => el.addEventListener("click", () => {
      const pi = +el.dataset.paper;
      opened.has(pi) ? opened.delete(pi) : opened.add(pi);
      el.classList.toggle("open");
    }));
    $$("#modal-body [data-cell]").forEach(el => el.addEventListener("change", () => {
      const [pi, ci, id] = el.dataset.cell.split(":").map(Number);
      const cells = cellsOf(pi, ci);
      if (el.value) cells[id] = { ...cells[id], result: el.value };
      else if (cells[id]?.existing) cells[id] = { existing: cells[id].existing, result: "" };
      else delete cells[id];
      draw();
    }));
    $$("#modal-body [data-note]").forEach(el => el.addEventListener("input", () => {
      const [pi, ci, id] = el.dataset.note.split(":").map(Number);
      cellsOf(pi, ci)[id].note = el.value;
    }));
    $("#modal-form").onsubmit = e => { e.preventDefault(); save(); };
  };
  const save = async () => {
    const err = msg => { $("#form-err").textContent = msg; $("#form-err").hidden = false; };
    const byKey = new Map();
    for (const p of pages) {
      for (const c of p.columns) {
        const filled = Object.entries(c.cells).filter(([, x]) => x.result);
        if (!filled.length) continue;
        if (!c.date) return err(`「${p.title}」に日付が入っていない列があります`);
        if (!(c.checked_by || "").trim()) return err(`「${p.title}」${fmtDate(c.date)} ${c.timing} の点検者を入れてください`);
        const bad = filled.find(([, x]) => x.result === "?");
        if (bad) return err(`「${p.title}」${fmtDate(c.date)} ${c.timing} に読めなかったマス（？）があります。○・×・－ を選ぶか空にしてください`);
        const noNote = filled.find(([, x]) => x.result === "ng" && !(x.note || "").trim());
        if (noNote) return err(`「${p.title}」${fmtDate(c.date)} ${c.timing} の × に異常の内容を書いてください`);
        const k = `${c.date}|${c.timing}|${c.checked_by}`;
        if (!byKey.has(k)) byKey.set(k, { date: c.date, timing: c.timing, checked_by: c.checked_by, results: [] });
        byKey.get(k).results.push(...filled.map(([id, x]) => ({ point_id: +id, result: x.result, note: x.note || "" })));
      }
    }
    if (!byKey.size) return err("保存するマスがありません");
    try {
      const r = await api("/pla/scan/save", { method: "POST", body: {
        process: [...new Set(pages.map(p => p.process))].join("・"), file_name: draft.file_name, overwrite, checked_by: currentUser(), entries: [...byKey.values()] } });
      closeModal();
      toast(r.skipped ? `${r.saved} 箇所を保存しました（記録済みの ${r.skipped} 箇所はそのままです）` : `${r.saved} 箇所を保存しました`, 5000);
      router();
    } catch (ex) { err(ex.message); }
  };
  draw();
}

async function openPlaDay(date, timing) {
  const d = await api(`/pla/check?process=${encodeURIComponent(plaState.process)}&date=${date}&timing=${encodeURIComponent(timing)}`);
  const res = d.results;
  const pts = d.sheets.flatMap(s => s.points.map(p => ({ ...p, sheet: s.title })));
  const ng = pts.filter(p => res[p.id]?.result === "ng");
  const todo = d.sheets.map(s => [s.title, s.points.filter(p => !res[p.id]).length]).filter(([, n]) => n);
  const done = pts.filter(p => res[p.id]).length;
  const rv = d.review;
  openModal(`${fmtDate(date)} ${timing}　${plaState.process}`, `
    <p style="margin-top:0">点検 <b>${done}</b> / ${pts.length} 箇所${ng.length ? `　<span class="lv over">× 異常 ${ng.length}</span>` : ""}</p>
    ${ng.length ? `<h3 class="pla-h">異常</h3><ul class="pla-ng-list">${ng.map(p => `<li><b>${h(p.sheet)}</b> ／ ${h([p.location, p.item_text.replace(/\n/g, " ")].filter(Boolean).join(" "))}<div class="pla-ng-note">× ${h(res[p.id].note || "")}（${h(res[p.id].checked_by || "")}）</div></li>`).join("")}</ul>` : ""}
    ${todo.length && done ? `<h3 class="pla-h">終わっていないチェック表（${todo.length}）</h3><p class="pla-todo-list">${todo.map(([t, n]) => `${h(t)} <span class="muted">残り${n}</span>`).join("　/　")}</p>` : ""}
    ${!done ? `<p class="empty">まだ点検されていません</p>` : ""}
    <h3 class="pla-h">確認</h3>
    ${rv ? `<p class="pla-ok">✓ ${h(rv.reviewer)} さんが確認しました（${h(rv.reviewed_at.replace("T", " ").slice(0, 16))}）${rv.comment ? `<br>コメント: ${h(rv.comment)}` : ""}</p>` : ""}
    <label class="field full"><span>コメント（任意）</span><input name="comment" value="${h(rv?.comment || "")}" placeholder="例: 異常箇所は交換済みを確認"></label>
    <p class="muted" style="font-size:13px">確認者は右上の「記入者」（${h(currentUser() || "未入力")}）で記録されます。</p>
    <p class="err" id="form-err" hidden></p>`, `
    ${rv ? `<button type="button" class="btn left" id="rv-cancel">確認を取り消す</button>` : ""}
    <a class="btn" href="#/pla" id="rv-open">点検画面を開く</a>
    ${done ? `<button type="submit" class="btn primary">${rv ? "確認し直す" : "確認しました"}</button>` : ""}`);
  $("#rv-open").addEventListener("click", () => { plaState.date = date; plaState.timing = timing; closeModal(); });
  const send = async cancel => {
    try {
      await api("/pla/reviews", { method: "PUT", body: { process: plaState.process, date, timing, reviewer: currentUser(), comment: $("#modal-form [name=comment]").value, cancel } });
      closeModal(); toast(cancel ? "確認を取り消しました" : "確認しました"); router();
    } catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  };
  $("#modal-form").onsubmit = e => { e.preventDefault(); send(false); };
  $("#rv-cancel")?.addEventListener("click", () => send(true));
}

/* ---------------------------------------------------------------- チェック表（行・写真・プラリストとの紐づけを直す） */
/* スマホの写真は大きいので、長い辺 1600px の JPEG にしてから送る */
async function shrinkPhoto(file) {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return file;
  try {
    const img = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.85));
    return blob ? new File([blob], "photo.jpg", { type: "image/jpeg" }) : file;
  } catch { return file; }
}
function pickPhotos(onFiles) {
  const inp = document.createElement("input");
  inp.type = "file"; inp.accept = "image/*"; inp.multiple = true;
  inp.onchange = () => onFiles([...inp.files]);
  inp.click();
}
async function uploadPhotos(files, sheetId, pointId) {
  for (const f of files) {
    const fd = new FormData();
    fd.append("file", await shrinkPhoto(f));
    fd.append("sheet_id", sheetId);
    if (pointId) fd.append("point_id", pointId);
    await api("/pla/photos", { method: "POST", body: fd });
  }
}

async function renderPlaSheets() {
  const [sheets, items] = await Promise.all([
    api(`/pla/sheets?process=${encodeURIComponent(plaState.process)}&all=1`),
    api(`/pla/items?process=${encodeURIComponent(plaState.process)}`),
  ]);
  const shown = sheets.filter(s => plaState.showOldSheets || s.active || s.id === plaState.editSheet);
  if (!plaState.editSheet || !sheets.some(s => s.id === plaState.editSheet)) plaState.editSheet = (shown[0] || {}).id;
  const sheet = sheets.find(s => s.id === plaState.editSheet);
  view.innerHTML = `
    ${plaHeader("sheets")}
    <div class="pla-layout">
      <aside class="pla-eqs card">
        <select id="ps-select" class="pla-eq-select">${shown.map(s => `<option value="${s.id}" ${s.id === plaState.editSheet ? "selected" : ""}>${h(s.title)}${s.active ? "" : "（使わない）"}</option>`).join("")}</select>
        <label class="muted ps-old"><input type="checkbox" id="ps-old" ${plaState.showOldSheets ? "checked" : ""}> 使わない表（旧版・撤去）も表示</label>
        <ul id="pla-eq-list">${shown.map(s => {
          const unl = s.points.filter(p => !p.items.length).length;
          return `<li class="${s.id === plaState.editSheet ? "on" : ""} ${s.active ? "" : "old"}" data-s="${s.id}"><span class="pla-eq-name">${h(s.title)}</span><span class="pla-eq-count">${s.points.length}行</span></li>`;
        }).join("")}</ul>
        <button class="btn small" id="ps-new" style="margin:8px">＋ チェック表を追加</button>
      </aside>
      <section class="pla-main" id="ps-main"></section>
    </div>`;
  bindPlaHeader();
  $("#ps-old").addEventListener("change", e => { plaState.showOldSheets = e.target.checked; router(); });
  $$("#pla-eq-list li").forEach(li => li.addEventListener("click", () => { plaState.editSheet = +li.dataset.s; router(); }));
  $("#ps-select").addEventListener("change", e => { plaState.editSheet = +e.target.value; router(); });
  $("#ps-new").addEventListener("click", async () => {
    const title = prompt("新しいチェック表の名前");
    if (!title) return;
    const r = await api("/pla/sheets", { method: "POST", body: { process: plaState.process, title } });
    plaState.editSheet = r.id; router();
  });
  if (!sheet) { $("#ps-main").innerHTML = `<p class="empty">チェック表がありません</p>`; return; }

  $("#ps-main").innerHTML = `
    <div class="card ps-head">
      <div class="form-grid">
        <label class="field full"><span>チェック表の名前</span><input id="ps-title" value="${h(sheet.title)}"></label>
        <label class="field"><span>状態</span><select id="ps-active"><option value="1" ${sheet.active ? "selected" : ""}>使う（毎日点検する）</option><option value="0" ${sheet.active ? "" : "selected"}>使わない（旧版・撤去）</option></select></label>
        <div class="field"><span>元のファイル</span><div class="muted" style="font-size:13px;padding-top:6px">${h(sheet.file || "アプリで作成")}${sheet.sheet_name ? "／" + h(sheet.sheet_name) : ""}</div></div>
        <label class="field full"><span>改定履歴・メモ</span><textarea id="ps-note" rows="3">${h(sheet.note || "")}</textarea></label>
      </div>
      <div style="text-align:right"><button class="btn primary" id="ps-save">保存</button></div>
    </div>
    <div class="section-title"><h2>場所の写真</h2><button class="btn small" id="ps-add-place">📷 写真を追加</button></div>
    <div class="ps-photos">${sheet.photos.map((ph, i) => `<div class="ps-ph"><img src="${photoUrl(ph.file)}" data-i="${i}" alt=""><button class="ps-del" data-ph="${ph.id}" title="この写真を外す">✕</button></div>`).join("") || '<p class="muted">なし（設備全体や場所が分かる写真があると、初めての人でも探しやすくなります）</p>'}</div>
    <div class="section-title"><h2>点検する行（${sheet.points.length}）</h2></div>
    <ul class="ps-points">${sheet.points.map((p, n) => `
      <li class="ps-point ${p.active ? "" : "old"}" data-p="${p.id}">
        <div class="ps-point-photos">${p.photos.map((ph, i) => `<div class="ps-ph small"><img src="${photoUrl(ph.file)}" data-i="${i}" alt=""><button class="ps-del" data-ph="${ph.id}" title="この写真を外す">✕</button></div>`).join("")}
          <button class="ps-add-ph" title="写真を追加">📷<br>追加</button></div>
        <div class="ps-point-body">
          <div class="form-grid">
            <label class="field"><span>場所</span><input class="ps-loc" value="${h(p.location || "")}" placeholder="例: 操作BOX"></label>
            <label class="field"><span>項目<em class="req">*</em></span><textarea class="ps-text" rows="${Math.min(6, (p.item_text.match(/\n/g) || []).length + 1)}">${h(p.item_text)}</textarea></label>
          </div>
          <div class="ps-links">${p.items.map(i => `<span class="ps-link">${hazardBadge(i.hazard)}${h(i.item)}</span>`).join("") || '<span class="lv soon">プラリストと未紐づけ</span>'}
            <button class="btn small ps-link-btn">紐づけを変更</button></div>
          <div class="ps-actions">
            <button class="btn small ps-up" ${n === 0 ? "disabled" : ""}>↑</button><button class="btn small ps-down" ${n === sheet.points.length - 1 ? "disabled" : ""}>↓</button>
            <label class="muted"><input type="checkbox" class="ps-act" ${p.active ? "checked" : ""}> 点検する</label>
            <button class="btn small danger ps-del-point">行を削除</button>
          </div>
        </div>
      </li>`).join("")}</ul>
    <div class="card ps-add">
      <h3>行を追加</h3>
      <div class="form-grid">
        <label class="field"><span>場所</span><input id="ps-new-loc"></label>
        <label class="field"><span>項目<em class="req">*</em></span><textarea id="ps-new-text" rows="2" placeholder="例: 非常停止ボタン(赤)×1"></textarea></label>
      </div>
      <div style="text-align:right"><button class="btn primary" id="ps-new-point">追加</button></div>
    </div>`;

  const reload = () => router();
  const put = async (url, body, msg) => { try { await api(url, { method: "PUT", body }); if (msg) toast(msg); return true; } catch (ex) { toast(ex.message, 4000); return false; } };
  $("#ps-save").addEventListener("click", async () => {
    if (await put(`/pla/sheets/${sheet.id}`, { title: $("#ps-title").value, active: $("#ps-active").value, note: $("#ps-note").value }, "保存しました")) reload();
  });
  $("#ps-add-place").addEventListener("click", () => pickPhotos(async fs => { await uploadPhotos(fs, sheet.id, null); toast("写真を追加しました"); reload(); }));
  $$(".ps-photos img").forEach(img => img.addEventListener("click", () => openLightbox(sheet.photos, +img.dataset.i, sheet.title)));
  $$("#ps-main .ps-del").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("この写真を外しますか？")) return;
    await api(`/pla/photos/${b.dataset.ph}`, { method: "DELETE" }); reload();
  }));
  $$(".ps-point").forEach(li => {
    const p = sheet.points.find(x => x.id == li.dataset.p);
    li.querySelectorAll(".ps-point-photos img").forEach(img => img.addEventListener("click", () => openLightbox(p.photos, +img.dataset.i, p.item_text)));
    li.querySelector(".ps-add-ph").addEventListener("click", () => pickPhotos(async fs => { await uploadPhotos(fs, sheet.id, p.id); toast("写真を追加しました"); reload(); }));
    li.querySelector(".ps-loc").addEventListener("change", e => put(`/pla/points/${p.id}`, { location: e.target.value }, "保存しました"));
    li.querySelector(".ps-text").addEventListener("change", e => put(`/pla/points/${p.id}`, { item_text: e.target.value }, "保存しました"));
    li.querySelector(".ps-act").addEventListener("change", async e => { if (await put(`/pla/points/${p.id}`, { active: e.target.checked ? 1 : 0 }, "保存しました")) li.classList.toggle("old", !e.target.checked); });
    li.querySelector(".ps-up").addEventListener("click", async () => { if (await put(`/pla/points/${p.id}`, { move: "up" })) reload(); });
    li.querySelector(".ps-down").addEventListener("click", async () => { if (await put(`/pla/points/${p.id}`, { move: "down" })) reload(); });
    li.querySelector(".ps-del-point").addEventListener("click", async () => {
      if (!confirm("この行を削除しますか？")) return;
      try { await api(`/pla/points/${p.id}`, { method: "DELETE" }); reload(); } catch (ex) { toast(ex.message, 4000); }
    });
    li.querySelector(".ps-link-btn").addEventListener("click", () => openPlaLink(p, items, reload));
  });
  $("#ps-new-point").addEventListener("click", async () => {
    const text = $("#ps-new-text").value.trim();
    if (!text) return toast("項目を入れてください");
    await api("/pla/points", { method: "POST", body: { sheet_id: sheet.id, location: $("#ps-new-loc").value, item_text: text } });
    toast("行を追加しました"); reload();
  });
}

/* チェック表の 1 行に、プラリストのどの行が入っているかを選ぶ */
function openPlaLink(p, items, done) {
  const chosen = new Set(p.items.map(i => i.id));
  // 最初は、すでに紐づいている行の設備（なければ全部）を出す
  const eqs = [...new Set(p.items.map(i => i.equipment))];
  openModal("プラリストと紐づけ", `
    <p style="margin-top:0"><b>${h(p.location || "")}</b> ${h(p.item_text.replace(/\n/g, " "))}</p>
    <div class="search" style="margin-bottom:8px"><span>🔍</span><input id="lk-q" type="search" placeholder="設備名・箇所で探す" value="${h(eqs[0] || "")}"></div>
    <div id="lk-list" class="lk-list"></div>
    <p class="muted" style="font-size:13px" id="lk-count"></p>`, `
    <button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">保存</button>`);
  const draw = () => {
    const q = norm($("#lk-q").value).toLowerCase();
    const list = items.filter(i => i.active && (chosen.has(i.id) || !q || norm(i.equipment + " " + i.item).toLowerCase().includes(q))).slice(0, 300);
    $("#lk-list").innerHTML = groupBy(list, i => i.equipment).map(([g, l]) => `
      <div class="lk-group"><b>${h(g)}</b>${l.map(i => `<label><input type="checkbox" value="${i.id}" ${chosen.has(i.id) ? "checked" : ""}> ${hazardBadge(i.hazard)}${h(i.item)}</label>`).join("")}</div>`).join("") || `<p class="empty">見つかりません</p>`;
    $("#lk-count").textContent = `選んでいる行: ${chosen.size}`;
    $$("#lk-list input").forEach(c => c.addEventListener("change", () => { c.checked ? chosen.add(+c.value) : chosen.delete(+c.value); $("#lk-count").textContent = `選んでいる行: ${chosen.size}`; }));
  };
  let timer;
  $("#lk-q").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(draw, 200); });
  $("#modal-form").onsubmit = async e => {
    e.preventDefault();
    await api(`/pla/points/${p.id}`, { method: "PUT", body: { item_ids: [...chosen] } });
    closeModal(); toast("紐づけを保存しました"); done();
  };
  draw();
}

/* ---------------------------------------------------------------- プラリスト（危害度分析の一覧） */
async function renderPlaItems() {
  const items = await api(`/pla/items?process=${encodeURIComponent(plaState.process)}`);
  view.innerHTML = `
    ${plaHeader("items")}
    <div class="toolbar">
      <div class="search"><span>🔍</span><input id="pi-q" type="search" placeholder="設備名・箇所・色・材質・備考で絞り込み" value="${h(plaState.q)}"></div>
      <button class="btn primary lg" id="pi-new">行を追加</button>
    </div>
    <div class="filters">
      <label><input type="checkbox" id="pi-unlinked" ${plaState.onlyUnlinked ? "checked" : ""}> チェック表にない行だけ（日々の点検なのに、どのチェック表にも入っていない）</label>
      <label><input type="checkbox" id="pi-inactive" ${plaState.showInactive ? "checked" : ""}> 点検しない行（撤去・項目から外した）も表示</label>
      <span class="muted" id="pi-count"></span>
    </div>
    <div id="pi-body"></div>`;
  const draw = () => {
    const q = norm(plaState.q).toLowerCase();
    const list = items.filter(i => (plaState.showInactive || i.active) && (!plaState.onlyUnlinked || (i.daily && !i.sheets.length)) &&
      (!q || norm([i.equipment, i.item, i.color, i.material, i.material_maker, i.note].join(" ")).toLowerCase().includes(q)));
    const unlinked = items.filter(i => i.daily && !i.sheets.length).length;
    $("#pi-count").textContent = `全 ${items.length} 行（日々の点検 ${items.filter(i => i.daily).length}・うちチェック表にない ${unlinked}）／ 表示 ${list.length}`;
    const groups = groupBy(list, i => i.equipment);
    $("#pi-body").innerHTML = groups.length ? groups.map(([g, l]) => `
      <section class="cat-group">
        <h2 class="area-title">${h(g)} <span class="g-count">${l.length}行</span><button class="btn small pi-add" data-g="${h(g)}" style="margin-left:auto">＋ 行</button></h2>
        <div class="table-wrap"><table class="list responsive"><thead><tr>
          <th>危害度</th><th>機械・器具</th><th>色</th><th>材質</th><th>頻度</th><th>チェック表</th><th>備考</th>
        </tr></thead><tbody>${l.map(i => `
          <tr data-pi="${i.id}" class="${i.active ? "" : "retired"}">
            <td data-label="危害度">${hazardBadge(i.hazard) || '<span class="muted">—</span>'}</td>
            <td data-label="機械・器具"><strong>${h(i.item)}</strong>${i.active ? "" : ' <span class="lv unknown">点検しない</span>'}</td>
            <td data-label="色">${h(i.color || "")}</td>
            <td data-label="材質">${h([i.material, i.material_pct, i.material_maker].filter(Boolean).join(" ／ "))}</td>
            <td class="nowrap" data-label="頻度">${h(i.frequency || "")}</td>
            <td data-label="チェック表">${i.sheets.length ? [...new Map(i.sheets.map(s => [s.sheet_id, s])).values()].map(s => `<a href="#/pla/sheets" class="pi-sheet" data-s="${s.sheet_id}">${h(s.title)}</a>`).join("<br>") : i.daily ? '<span class="lv soon">なし</span>' : ""}</td>
            <td class="clip" data-label="備考">${h(i.note || "")}</td>
          </tr>`).join("")}</tbody></table></div>
      </section>`).join("") : `<p class="empty">該当する行はありません</p>`;
    $$("#pi-body [data-pi]").forEach(tr => tr.addEventListener("click", e => {
      if (e.target.closest(".pi-sheet")) return;
      openPlaItemForm(items.find(i => i.id == tr.dataset.pi), items);
    }));
    $$("#pi-body .pi-sheet").forEach(a => a.addEventListener("click", () => { plaState.editSheet = +a.dataset.s; plaState.showOldSheets = false; }));
    $$("#pi-body .pi-add").forEach(b => b.addEventListener("click", e => { e.stopPropagation(); openPlaItemForm(null, items, { equipment: b.dataset.g }); }));
  };
  let timer;
  $("#pi-q").addEventListener("input", e => { clearTimeout(timer); timer = setTimeout(() => { plaState.q = e.target.value; draw(); }, 200); });
  $("#pi-inactive").addEventListener("change", e => { plaState.showInactive = e.target.checked; draw(); });
  $("#pi-unlinked").addEventListener("change", e => { plaState.onlyUnlinked = e.target.checked; draw(); });
  $("#pi-new").addEventListener("click", () => openPlaItemForm(null, items));
  bindPlaHeader();
  draw();
}

function openPlaItemForm(it, items, preset = {}) {
  const v = it || { process: plaState.process, active: 1, frequency: "2回/日", methods: "プラリスク点検表", hazard: "C", ...preset };
  const methods = (v.methods || "").split(",").filter(Boolean);
  const eqs = [...new Set(items.map(i => i.equipment))];
  openModal(it ? "プラリストの行を編集" : "プラリストに行を追加", `
    <div class="form-grid">
      <label class="field full"><span>設備名<em class="req">*</em></span><input name="equipment" list="pla-eqs" value="${h(v.equipment || "")}"><datalist id="pla-eqs">${eqs.map(e => `<option value="${h(e)}">`).join("")}</datalist></label>
      <label class="field full"><span>機械・器具（点検箇所）<em class="req">*</em></span><input name="item" value="${h(v.item || "")}" placeholder="例: 非常停止ボタン(赤)×1"></label>
      <label class="field"><span>色</span><input name="color" value="${h(v.color || "")}"></label>
      <div class="field"><span>危害度</span><div class="seg">${["", ...plaState.meta.hazards].map(x => `<label><input type="radio" name="hazard" value="${x}" ${(v.hazard || "") === x ? "checked" : ""}>${x || "なし"}</label>`).join("")}</div></div>
      <label class="field"><span>材質（ぷらしる）</span><input name="material" value="${h(v.material || "")}" placeholder="例: PA"></label>
      <label class="field"><span>％（ぷらしる）</span><input name="material_pct" value="${h(v.material_pct || "")}"></label>
      <label class="field full"><span>材質（メーカー提示）</span><input name="material_maker" value="${h(v.material_maker || "")}"></label>
      <div class="field full"><span>点検方法</span><div class="pla-methods">${plaState.meta.methods.map(mt => `<label><input type="checkbox" name="m" value="${h(mt)}" ${methods.includes(mt) ? "checked" : ""}> ${h(mt)}</label>`).join("")}</div></div>
      <label class="field"><span>頻度</span><input name="frequency" list="pla-freq" value="${h(v.frequency || "")}"><datalist id="pla-freq"><option value="2回/日"><option value="配合毎"><option value="1時間毎"></datalist></label>
      <label class="field"><span>状態</span><select name="active"><option value="1" ${v.active ? "selected" : ""}>点検する</option><option value="0" ${v.active ? "" : "selected"}>点検しない（撤去・項目から外した）</option></select></label>
      <label class="field full"><span>備考（更新記録など）</span><textarea name="note" rows="2">${h(v.note || "")}</textarea></label>
      <label class="field full"><input type="checkbox" name="is_new" ${v.is_new ? "checked" : ""}> 新規</label>
      ${it?.sheets?.length ? `<div class="field full"><span>入っているチェック表</span><div style="font-size:14px">${[...new Set(it.sheets.map(s => s.title))].map(h).join("、")}</div></div>` : ""}
    </div><p class="err" id="form-err" hidden></p>`, `
    ${it ? `<button type="button" class="btn danger left" id="pi-del">削除</button>` : ""}
    <button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn primary">保存</button>`);
  const form = $("#modal-form");
  form.onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(form);
    const data = Object.fromEntries([...fd].filter(([k]) => k !== "m"));
    data.methods = fd.getAll("m").join(",");
    data.is_new = fd.get("is_new") ? 1 : 0;
    data.process = v.process;
    if (!data.equipment.trim() || !data.item.trim()) { $("#form-err").textContent = "設備名と機械・器具は必須です"; $("#form-err").hidden = false; return; }
    try {
      if (it) await api(`/pla/items/${it.id}`, { method: "PUT", body: data });
      else await api("/pla/items", { method: "POST", body: data });
      closeModal(); toast("保存しました"); router();
    } catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  };
  $("#pi-del")?.addEventListener("click", async () => {
    if (!confirm(`「${it.item}」をプラリストから削除しますか？（チェック表との紐づけも外れます）`)) return;
    try { await api(`/pla/items/${it.id}`, { method: "DELETE" }); closeModal(); toast("削除しました"); router(); }
    catch (ex) { $("#form-err").textContent = ex.message; $("#form-err").hidden = false; }
  });
}

/* ================================================================ 分析 */
async function renderAnalytics() {
  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const now = new Date();
  const todayStr = iso(now);
  const thisYear = now.getFullYear();
  // 期間プリセット（「直近N年」は N 年前の 1 月 1 日から今日まで）
  const monthStart = (y, m) => iso(new Date(y, m, 1));
  const presets = [
    ["今月", monthStart(thisYear, now.getMonth()), todayStr],
    ["先月", monthStart(thisYear, now.getMonth() - 1), iso(new Date(thisYear, now.getMonth(), 0))],
    ["今年", `${thisYear}-01-01`, todayStr],
    ["昨年", `${thisYear - 1}-01-01`, `${thisYear - 1}-12-31`],
    ...[3, 5, 10].map(n => [`直近${n}年`, `${thisYear - n + 1}-01-01`, todayStr]),
    ["全期間", "", todayStr],
  ];
  const range = state.analyticsRange || { from: `${thisYear - 4}-01-01`, to: todayStr };
  const qs = new URLSearchParams();
  if (range.from) qs.set("from", range.from);
  if (range.to) qs.set("to", range.to);
  const a = await api(`/analytics?${qs}${areaQS("&")}`);
  const byYear = a.by_year;
  const eqs = a.by_equipment.filter(e => e.downtime > 0 || e.futeiki > 0);
  const kw = a.keywords.filter(k => k.count > 0);
  const totalDown = eqs.reduce((s, e) => s + e.downtime, 0);
  const totalCost = byYear.reduce((s, y) => s + y.cost, 0);
  const totalFail = byYear.reduce((s, y) => s + (y.futeiki || 0), 0);
  const L = a.losses;

  view.innerHTML = `
    <div class="toolbar">
      <div class="filters" style="margin:0">
        <label>集計期間 <input type="date" id="a-from" value="${h(range.from || "")}" max="${h(range.to || todayStr)}">〜<input type="date" id="a-to" value="${h(range.to || "")}" min="${h(range.from || "")}"></label>
        <span class="a-presets" style="display:inline-flex;gap:4px;flex-wrap:wrap">${presets.map(([label, f, t], i) =>
          `<button type="button" class="btn${(range.from || "") === f && (range.to || "") === t ? " primary" : ""}" data-preset="${i}" style="padding:4px 10px;font-size:12px">${label}</button>`).join("")}</span>
      </div>
    </div>
    <div class="grid kpi">
      <div class="kpi-tile"><div class="kpi-label">故障（不定期）件数</div><div class="kpi-value">${totalFail}<small>件</small></div></div>
      <div class="kpi-tile"><div class="kpi-label">停止・修理時間（記録分）</div><div class="kpi-value">${fmtNum(Math.round(totalDown / 60 * 10) / 10)}<small>時間</small></div></div>
      <div class="kpi-tile"><div class="kpi-label">修繕費用（記録分）</div><div class="kpi-value">${totalCost ? fmtNum(Math.round(totalCost / 10000)) : 0}<small>万円</small></div></div>
      <a class="kpi-tile" href="#/losses/summary" style="color:inherit;text-decoration:none"><div class="kpi-label">ロス金額（ロス調査 ${L.count}件）</div><div class="kpi-value">${L.amount ? fmtNum(Math.round(L.amount / 10000)) : 0}<small>万円</small></div></a>
    </div>
    ${L.pending || L.no_record ? `<p class="muted" style="font-size:13px;margin:0 0 12px">
      ${L.pending ? `ロス調査のうち <a href="#/losses/confirm">${L.pending}件は設備の確認待ち</a>です。確認すると設備の作業記録（不定期）になり、上の故障件数・停止時間にも入ります。` : ""}
      ${L.no_record ? `設備が決まっていても作業記録を作っていないロスが ${L.no_record}件あります（ロスの編集で作れます）。` : ""}</p>` : ""}
    <div class="grid cols-2">
      <div class="card chart-card">
        <h3>年別の作業件数</h3>
        <div class="legend"><span><i class="sw" style="background:var(--series-1)"></i>定期</span><span><i class="sw" style="background:var(--series-2)"></i>不定期（故障）</span></div>
        ${stackedYearChart(byYear)}
        ${tableView(["年", "定期", "不定期", "区分なし", "停止・修理(分)"], byYear.map(y => [y.year, y.teiki, y.futeiki, y.other, y.downtime]))}
      </div>
      <div class="card chart-card">
        <h3>設備別の停止・修理時間 <span class="sub">分・時間の記載がある履歴のみ</span></h3>
        ${hbarChart(eqs.filter(e => e.downtime > 0).slice(0, 10).map(e => ({ label: e.name, eq: e.id, value: e.downtime, tip: `<div class='tip-title'>${h(e.name)}</div>停止・修理 ${fmtNum(e.downtime)}分 / 故障 ${e.futeiki}件` })), v => `${fmtNum(v)}分`)}
        ${tableView(["設備", "停止・修理(分)", "故障件数", "費用"], eqs.map(e => [e.name, e.downtime, e.futeiki, yen(e.cost)]))}
      </div>
      <div class="card chart-card">
        <h3>故障内容のキーワード <span class="sub">不定期の履歴に出てくる回数</span></h3>
        ${hbarChart(kw.map(k => ({ label: k.keyword, kw: k.keyword, value: k.count, tip: `<div class='tip-title'>${h(k.keyword)}</div>${k.count}件` })), v => `${v}件`)}
        <p class="muted" style="font-size:12px">クリックすると、そのキーワードで履歴を検索します。</p>
      </div>
      <div class="card chart-card">
        <h3>設備別の故障件数</h3>
        ${hbarChart(eqs.filter(e => e.futeiki > 0).sort((x, y) => y.futeiki - x.futeiki).slice(0, 10).map(e => ({ label: e.name, eq: e.id, value: e.futeiki, tip: `<div class='tip-title'>${h(e.name)}</div>故障 ${e.futeiki}件 / 全${e.count}件` })), v => `${v}件`)}
      </div>
      <div class="card chart-card">
        <h3>ロス原因別のロス金額 <span class="sub">ロス調査（設備なし・確認待ちも含む）</span></h3>
        ${hbarChart(L.by_cause.filter(c => c.amount > 0).map(c => ({ label: c.cause, value: c.amount, tip: `<div class='tip-title'>${h(c.cause)}</div>${c.count}件 / 停止 ${fmtNum(c.stop_min)}分 / ${fmtNum(c.amount)}円` })), v => `${fmtNum(Math.round(v / 1000) / 10)}万円`)}
        ${tableView(["ロス原因", "件数", "停止(分)", "金額(円)"], L.by_cause.map(c => [c.cause, c.count, fmtNum(c.stop_min), fmtNum(c.amount)]))}
        <p style="font-size:12px;margin-top:8px"><a href="#/losses/summary">ロス調査の集計を開く</a></p>
      </div>
      <div class="card chart-card">
        <h3>設備別のロス金額 <span class="sub">設備を確定したロスのみ</span></h3>
        ${hbarChart(L.by_equipment.filter(e => e.amount > 0).map(e => ({ label: e.name, eq: e.id, value: e.amount, tip: `<div class='tip-title'>${h(e.name)}</div>${e.count}件 / 停止 ${fmtNum(e.stop_min)}分 / ${fmtNum(e.amount)}円` })), v => `${fmtNum(Math.round(v / 1000) / 10)}万円`)}
      </div>
    </div>`;
  const applyRange = (from, to) => {
    if (from && to && from > to) [from, to] = [to, from];  // 逆に選ばれたら入れ替える
    state.analyticsRange = { from, to };
    renderAnalytics();
  };
  ["#a-from", "#a-to"].forEach(sel => $(sel).addEventListener("change", () => applyRange($("#a-from").value, $("#a-to").value)));
  $$("[data-preset]").forEach(b => b.addEventListener("click", () => {
    const [, f, t] = presets[+b.dataset.preset];
    applyRange(f, t);
  }));
  $$(".hrow[data-kw]").forEach(r => r.addEventListener("click", () => {
    state.recordQuery = { q: r.dataset.kw.split("・")[0], sort: "done_date", dir: "desc", kind: "不定期" };
    location.hash = "#/records";
  }));
  $$(".hrow[data-eq]").forEach(r => r.addEventListener("click", () => (location.hash = `#/equipment/${r.dataset.eq}`)));
}

function niceMax(v) {
  if (v <= 5) return 5;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  return Math.ceil(v / p) * p;
}

function stackedYearChart(rowsIn) {
  if (!rowsIn.length) return `<p class="empty">データなし</p>`;
  const max = niceMax(Math.max(...rowsIn.map(y => (y.teiki || 0) + (y.futeiki || 0) + (y.other || 0))));
  const ticks = [0.5, 1].map(t => Math.round(max * t));
  const cols = rowsIn.map(y => {
    const segs = [["teiki", "var(--series-1)", "定期"], ["futeiki", "var(--series-2)", "不定期"]].filter(([k]) => y[k] > 0);
    const total = (y.teiki || 0) + (y.futeiki || 0) + (y.other || 0);
    const tipHtml = `<div class='tip-title'>${y.year}年</div>
      <div class='tip-row'><i class='sw' style='background:var(--series-1)'></i>定期 ${y.teiki || 0}件</div>
      <div class='tip-row'><i class='sw' style='background:var(--series-2)'></i>不定期 ${y.futeiki || 0}件</div>
      ${y.other ? `<div class='tip-row'>区分なし ${y.other}件</div>` : ""}`;
    return `<div class="vcol" data-tip="${h(tipHtml)}">
      <div class="total">${total}</div>
      ${segs.map(([k, c], i) => `<div class="seg-fill ${i === 0 ? "top" : ""}" style="height:${(y[k] / max) * 100}%;background:${c}"></div>`).join("")}
      ${y.other ? `<div class="seg-fill ${segs.length ? "" : "top"}" style="height:${(y.other / max) * 100}%;background:#b9b8b3"></div>` : ""}
    </div>`;
  }).join("");
  return `<div class="vbars">${ticks.map(t => `<div class="gridline" style="bottom:${(t / max) * 100}%"><span>${t}</span></div>`).join("")}${cols}</div>
    <div class="vlabels">${rowsIn.map(y => `<span>${y.year}</span>`).join("")}</div>`;
}

function hbarChart(items, fmt) {
  if (!items.length) return `<p class="empty">データなし</p>`;
  const max = Math.max(...items.map(i => i.value));
  return `<div class="hbars">${items.map(i => `
    <div class="hrow" data-tip="${h(i.tip)}" ${i.kw ? `data-kw="${h(i.kw)}" style="cursor:pointer"` : i.eq ? `data-eq="${h(i.eq)}" style="cursor:pointer"` : ""}>
      <span class="hname" title="${h(i.label)}">${h(i.label)}</span>
      <span class="htrack"><span class="hfill" style="width:${(i.value / max) * 85}%"></span><span class="hval">${fmt(i.value)}</span></span>
    </div>`).join("")}</div>`;
}

function tableView(head, body) {
  return `<details class="table-view"><summary>表で見る</summary>
    <table class="list plain"><thead><tr>${head.map(x => `<th>${h(x)}</th>`).join("")}</tr></thead>
    <tbody>${body.map(r => `<tr>${r.map((c, i) => `<td class="${i ? "num" : ""}">${h(c ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table></details>`;
}

/* ================================================================ 記入者名簿 */
async function renderStaff() {
  const d = await api("/staff");
  let list = d.staff.slice();
  let dirty = false;
  const others = d.others;

  view.innerHTML = `
    <div class="grid cols-2">
      <div class="card">
        <h3>名簿 <span class="sub" id="st-count"></span></h3>
        <p class="muted" style="font-size:13px">右上の「記入者」や作業記録の記入者の候補に、この順で出ます。名前を直接書き換えることもできます。</p>
        <form id="st-add" style="display:flex;gap:8px;margin:8px 0">
          <input name="name" placeholder="追加する名前（例: 山田 太郎）" autocomplete="off" style="flex:1;padding:8px;border:1px solid #cfcec9;border-radius:6px">
          <button class="btn">追加</button>
        </form>
        <div id="st-list"></div>
        <div style="display:flex;gap:8px;align-items:center;margin-top:12px">
          <button class="btn primary" id="st-save">名簿を保存</button>
          <button class="btn" id="st-reset">元に戻す</button>
          <span class="muted" id="st-dirty" hidden>未保存の変更があります</span>
          <span class="err" id="st-err" hidden></span>
        </div>
      </div>
      <div class="card">
        <h3>名簿にない記入者 <span class="sub">過去の作業記録の記入者。クリックで名簿に追加</span></h3>
        <div id="st-others"></div>
      </div>
    </div>`;

  const setDirty = v => { dirty = v; $("#st-dirty").hidden = !v; };
  const draw = () => {
    $("#st-count").textContent = `${list.length}人`;
    $("#st-list").innerHTML = list.length ? `<table class="list plain"><tbody>${list.map((n, i) => `
      <tr data-i="${i}">
        <td class="num muted" style="width:2.5em">${i + 1}</td>
        <td><input class="st-name" value="${h(n)}" style="width:100%;padding:4px 6px;border:1px solid #cfcec9;border-radius:4px"></td>
        <td class="nowrap" style="width:1%">
          <button type="button" class="icon-btn" data-act="up" title="上へ" ${i === 0 ? "disabled" : ""}>▲</button>
          <button type="button" class="icon-btn" data-act="down" title="下へ" ${i === list.length - 1 ? "disabled" : ""}>▼</button>
          <button type="button" class="icon-btn" data-act="del" title="名簿から外す">✕</button>
        </td>
      </tr>`).join("")}</tbody></table>` : `<p class="empty">名簿が空です</p>`;
    const inList = new Set(list);
    const rest = others.filter(o => !inList.has(o.name));
    $("#st-others").innerHTML = rest.length
      ? `<div style="display:flex;flex-wrap:wrap;gap:6px">${rest.map(o => `<button type="button" class="btn" data-add="${h(o.name)}" style="padding:4px 10px;font-size:13px">＋ ${h(o.name)} <span class="muted">${o.count}件</span></button>`).join("")}</div>`
      : `<p class="empty">ありません</p>`;
  };
  const add = name => {
    name = name.replace(/\s+/g, " ").trim();
    if (!name) return;
    if (list.includes(name)) { toast(`「${name}」はもう名簿にあります`); return; }
    list.push(name);
    setDirty(true);
    draw();
  };
  draw();

  $("#st-add").addEventListener("submit", e => { e.preventDefault(); add(e.target.name.value); e.target.name.value = ""; e.target.name.focus(); });
  $("#st-others").addEventListener("click", e => { const b = e.target.closest("[data-add]"); if (b) add(b.dataset.add); });
  $("#st-list").addEventListener("input", e => {
    if (!e.target.classList.contains("st-name")) return;
    list[+e.target.closest("tr").dataset.i] = e.target.value;
    setDirty(true);
  });
  $("#st-list").addEventListener("click", e => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const i = +b.closest("tr").dataset.i;
    if (b.dataset.act === "del") list.splice(i, 1);
    else {
      const j = b.dataset.act === "up" ? i - 1 : i + 1;
      [list[i], list[j]] = [list[j], list[i]];
    }
    setDirty(true);
    draw();
  });
  $("#st-reset").addEventListener("click", () => { list = d.staff.slice(); setDirty(false); draw(); });
  $("#st-save").addEventListener("click", async () => {
    try {
      const r = await api("/staff", { method: "PUT", body: { staff: list } });
      d.staff = r.staff;
      list = r.staff.slice();
      $("#st-err").hidden = true;
      setDirty(false);
      draw();
      // 記入者の候補（datalist）も更新する
      state.meta = await api("/meta");
      $("#author-list").innerHTML = state.meta.authors.map(a => `<option value="${h(a)}">`).join("");
      toast(`名簿を保存しました（${r.staff.length}人）`);
    } catch (ex) { $("#st-err").textContent = ex.message; $("#st-err").hidden = false; }
  });
}

/* ================================================================ 取引業者 */
/* ================================================================ 通知設定 */
async function renderNotify() {
  const d = await api("/notify");
  const st = d.status;
  const areas = ["*", ...state.meta.areas];
  const areaLabel = a => (a === "*" ? "全エリア共通" : a);
  view.innerHTML = `
    <div class="grid cols-2">
      <div class="card">
        <h3>送信設定 ${st.configured ? lvBadge("ok", "✓ 設定済み") : lvBadge("over", "未設定")}</h3>
        <dl class="info">
          ${st.method === "notes" ? `
          <dt>送信方法</dt><dd>Notes クライアント</dd>
          <dt>状態</dt><dd>${h(st.notes_info)}</dd>
          <dt>差出人</dt><dd>このパソコンの Notes にログインしている人</dd>` : `
          <dt>送信方法</dt><dd>SMTP（メールサーバー）</dd>
          <dt>メールサーバー</dt><dd>${st.host ? `${h(st.host)}:${st.port}${st.starttls ? "（STARTTLS）" : ""}${st.auth ? "（認証あり）" : ""}` : '<span class="muted">未設定</span>'}</dd>
          <dt>差出人</dt><dd>${h(st.from_addr) || '<span class="muted">未設定</span>'}</dd>`}
          <dt>本文のリンク</dt><dd>${h(st.app_url)}</dd>
          <dt>送るタイミング</dt><dd>平日の朝（タスクスケジューラで設定）。期限超過のままの項目は毎週${h(st.reminder_weekday)}曜にまとめて送る</dd>
          <dt>通知済み</dt><dd>${d.sent_count}件${d.last_sent ? `（最終 ${h(d.last_sent)}）` : ""}</dd>
        </dl>
        <p class="muted" style="font-size:13px">送信方法・サーバー・パスワードは画面からは変更できません。サーバー上の <span class="code">${h(st.config_path)}</span> を編集してください${st.config_exists ? "" : "（まだありません。notify.ini.example をコピーして作成）"}。</p>
        <form id="test-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
          <input type="email" name="email" placeholder="テスト送信先のアドレス" required style="flex:1;min-width:200px;padding:8px;border:1px solid #cfcec9;border-radius:6px">
          <button class="btn" ${st.configured ? "" : "disabled"}>テスト送信</button>
        </form>
      </div>
      <div class="card">
        <h3>宛先 <span class="sub">エリアごと。複数はカンマか改行で区切る</span></h3>
        <form id="recip-form" class="form-grid">
          ${areas.map(a => `<label class="field ${a === "*" ? "full" : ""}"><span>${h(areaLabel(a))}${a === "*" ? '<em class="hint" style="font-weight:400"> ・全エリアの通知が届く</em>' : ""}</span>
            <textarea name="${h(a)}" rows="2" placeholder="name@example.co.jp">${h((d.recipients[a] || []).join("\n"))}</textarea></label>`).join("")}
          <div class="full"><button class="btn primary">宛先を保存</button> <span class="err" id="recip-err" hidden></span></div>
        </form>
      </div>
    </div>
    <div class="section-title"><h2>送信内容のプレビュー</h2>
      <div style="display:flex;gap:8px;align-items:center">
        <label class="muted" style="font-size:13px"><input type="checkbox" id="pv-all"> 通知済みも含める</label>
        <button class="btn" id="pv-btn">今送るとどうなるか見る</button>
      </div>
    </div>
    <div id="preview"><p class="muted">ボタンを押すと、次回の送信で届くメールを表示します（実際には送りません）。</p></div>`;

  $("#recip-form").addEventListener("submit", async e => {
    e.preventDefault();
    try {
      const r = await api("/notify/recipients", { method: "PUT", body: Object.fromEntries(new FormData(e.target)) });
      $("#recip-err").hidden = true;
      toast(`宛先を保存しました（${r.count}件）`);
    } catch (ex) { $("#recip-err").textContent = ex.message; $("#recip-err").hidden = false; }
  });
  $("#test-form").addEventListener("submit", async e => {
    e.preventDefault();
    try {
      await api("/notify/test", { method: "POST", body: { email: e.target.email.value } });
      toast("テストメールを送信しました");
    } catch (ex) { toast(ex.message, 6000); }
  });
  $("#pv-btn").addEventListener("click", async () => {
    const r = await api("/notify/preview" + ($("#pv-all").checked ? "?all=1" : ""));
    $("#preview").innerHTML =
      r.warnings.map(w => `<p class="err">⚠ ${h(w)}</p>`).join("") +
      (r.messages.length ? r.messages.map(m => `
        <div class="card mail-preview">
          <div class="mail-head"><div><span class="muted">宛先</span> ${h(m.to.join(", "))}</div><div><span class="muted">件名</span> <strong>${h(m.subject)}</strong></div></div>
          <pre>${h(m.body)}</pre>
        </div>`).join("") : `<p class="empty">今送る項目はありません${r.warnings.length ? "（宛先未設定のエリアを除く）" : ""}</p>`);
  });
}

async function renderVendors() {
  const vendors = await api("/vendors");
  view.innerHTML = `<div class="table-wrap"><table class="list responsive plain"><thead><tr>
    <th>会社名</th><th>担当者</th><th>TEL</th><th>携帯</th><th>FAX</th><th>住所</th><th>担当設備</th></tr></thead><tbody>
    ${vendors.map(v => `<tr>
      <td><strong>${h(v.name)}</strong></td>
      <td data-label="担当者">${h(v.contact)}</td>
      <td class="nowrap" data-label="TEL">${v.tel ? `<a href="tel:${h(v.tel)}">${h(v.tel)}</a>` : ""}</td>
      <td class="nowrap" data-label="携帯">${v.mobile ? `<a href="tel:${h(v.mobile)}">${h(v.mobile)}</a>` : ""}</td>
      <td class="nowrap" data-label="FAX">${h(v.fax)}</td>
      <td data-label="住所">${h(v.address)}</td>
      <td data-label="設備" style="font-size:13px">${h(v.equipment_names)}</td></tr>`).join("")}
    </tbody></table></div>`;
}

/* ================================================================ モーダル */
const modal = $("#modal");
function openModal(title, body, foot) {
  $("#modal-title").textContent = title;
  $("#modal-body").innerHTML = body;
  $("#modal-foot").innerHTML = foot;
  $("#modal-form").onsubmit = e => e.preventDefault();
  modal.classList.remove("wide");  // 広いモーダルは開いたあとで付け直す（校正の検査記録など）
  if (!modal.open) modal.showModal();
  $("#modal-body").scrollTop = 0;
}
function closeModal() { modal.close(); }
modal.addEventListener("click", e => {
  if (e.target.closest("[data-close]")) closeModal();
  else if (e.target === modal) closeModal();
});

/* ================================================================ 起動 */
function rememberUser(name) {
  try { localStorage.setItem("maint-user", name); } catch { /* 保存できなくても動作には影響しない */ }
}

async function init() {
  try { $("#current-user").value = localStorage.getItem("maint-user") || ""; } catch { /* noop */ }
  $("#current-user").addEventListener("change", e => rememberUser(e.target.value.trim()));
  $("#menu-btn").addEventListener("click", () => { document.body.classList.add("nav-open"); $("#scrim").hidden = false; });
  $("#scrim").addEventListener("click", () => { document.body.classList.remove("nav-open"); $("#scrim").hidden = true; });
  $("#fab").addEventListener("click", () => openRecordForm(null));
  $("#share-btn").addEventListener("click", () => copyLink(location.hash, "この画面のリンク"));
  state.meta = await api("/meta");
  try { state.area = localStorage.getItem("maint-area") || ""; } catch { /* noop */ }
  if (state.area && !state.meta.areas.includes(state.area)) state.area = "";
  const areaSel = $("#area");
  areaSel.innerHTML = `<option value="">全エリア</option>` + state.meta.areas.map(a => `<option ${a === state.area ? "selected" : ""}>${h(a)}</option>`).join("");
  areaSel.addEventListener("change", () => {
    state.area = areaSel.value;
    try { localStorage.setItem("maint-area", state.area); } catch { /* noop */ }
    state.recordQuery.equipment_id = "";
    router();
  });
  $("#author-list").innerHTML = state.meta.authors.map(a => `<option value="${h(a)}">`).join("");
  window.addEventListener("hashchange", router);
  router();
}
init();
