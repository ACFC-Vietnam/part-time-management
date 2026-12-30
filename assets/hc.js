/* ACFC Part-time 2.0 — full-time headcount per store: yearly plan, monthly actual, new hires.
   The Excel files are read here, in the browser. Only counts per store and position are sent: never a name, MSNV or sales figure.
   Rules live in the database (migration 0031). Uses the toolkit app.js puts on window.PTR_UI. */
(function () {
  "use strict";
  const U = () => window.PTR_UI, esc = s => U().esc(s);
  const H = { data: null, year: null, q: "", brand: "", st: "", all: false };
  const n = v => v === null || v === undefined ? "–" : Number(v).toLocaleString("vi-VN");
  const dmy = iso => iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4) : "";
  const fold = s => String(s == null ? "" : s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").replace(/\s+/g, " ").trim().toUpperCase();
  const key = s => fold(s).replace(/\s*-\s*CS$/, "");

  // gap against the plan: people working + new hires + accepted offers. Still recruiting is shown apart.
  const have = h => h.actual === null ? null : h.actual + h.done + h.accept;
  const gap = h => h.plan === null || h.actual === null ? null : have(h) - h.plan;
  const gapTag = h => { const g = gap(h); return g === null ? '<span class="hint">–</span>' : g > 0 ? `<span class="tag tag--warn">Vượt ${n(g)}</span>` : g < 0 ? `<span class="tag atag--info">Thiếu ${n(-g)}</span>` : '<span class="tag tag--ok">Đủ</span>'; };

  // Full-time headcount of a store: actual / approved plan, and what NEW MASTER says has changed since the actual file.
  // link = the store's name: the line opens the details (request cards, Ca cần xếp). Shown to HRBP, Manager, Admin, TA Lead.
  function row(h, big, link) {
    if (!h || h.plan === null && h.actual === null) return big ? '<p class="hint">Chưa có số liệu headcount của cửa hàng này.</p>' : "";
    // on a card, Onboarded and Accept Offer are the chips next to FT đang tuyển
    const ch = [!link && h.done ? `<b>+${n(h.done)}</b> Onboarded` : "", !link && h.accept ? `<b>${n(h.accept)}</b> Accept Offer` : "", h.opened ? `<b>${n(h.opened)}</b> yêu cầu mới mở` : "", h.cancel ? `<b class="is-cancel">${n(h.cancel)}</b> Cancel` : "", h.hold ? `<b class="is-hold">${n(h.hold)}</b> On hold` : ""].filter(Boolean);
    const moved = h.done + h.accept > 0 && gap(h) !== null;      // the tag compares the plan with everyone who is in or coming, so it sits next to that figure
    const tag = link ? "button" : "div";
    const text = h.actual === null ? "Chưa có file thực tế" + (ch.length ? " · " + ch.join(" · ") : "") : ch.length ? `Từ ${esc((h.asOf || "").slice(0, 5))}: ${ch.join(" · ")}` : moved ? "" : `Từ ${esc((h.asOf || "").slice(0, 5))}: chưa có thay đổi`;
    return `<${tag} class="hcrow"${link ? ` type="button" data-hco="${link.id}" data-hcn="${esc(link.name)}"` : ""}>
      <span class="hcrow__main"><span class="hcrow__k">Headcount FT</span> <span class="hcrow__v"><b>${n(h.actual)}</b>/${n(h.plan)}</span> ${gap(h) === null || moved ? "" : gapTag(h)}<span class="hint">thực tế / kế hoạch ${h.year}</span></span>
      <span class="hcrow__chg">${text}${moved ? `${text ? " → dự" : "Dự"} kiến <b>${n(have(h))}</b>/${n(h.plan)} ${gapTag(h)}` : ""}</span></${tag}>`;
  }
  // Onboarded / Accept Offer next to the "FT đang tuyển" chip of a card
  const chips = (h, link) => !h ? "" : [["ob", "Onboarded", h.done, "+"], ["ao", "Accept Offer", h.accept, ""]].filter(c => c[2]).map(c =>
    `<button type="button" class="ftchip ftchip--${c[0]}" data-hco="${link.id}" data-hcn="${esc(link.name)}" title="${c[0] === "ob" ? `Đã nhận việc từ ${esc(h.asOf || "")}` : "Đã nhận offer, chưa đi làm"}"><span class="ftchip__k">${c[1]}</span> <b>${c[3]}${n(c[2])}</b></button>`).join("");
  const CHG = { done: ["Onboarded", "ok"], accept: ["Accept Offer", "info"], open: ["Yêu cầu mới mở", "warn"], cancel: ["Cancel", "err"], hold: ["On hold", "warn"] };
  const chgTable = r => !r.changes || !r.changes.length ? "" : `<h3 class="subhead">Thay đổi tuyển dụng FT${r.sum.asOf ? " từ " + esc(r.sum.asOf) : ""}</h3>
    <table class="daytable hcchg"><tbody>${r.changes.map(c => `<tr><td>${c.d ? esc(dmy(c.d)) : "–"}</td><td>${esc(c.pos)}</td><td><span class="tag ${CHG[c.k][1] === "info" ? "atag--info" : "tag--" + CHG[c.k][1]}">${CHG[c.k][0]}</span></td></tr>`).join("")}</tbody></table>`;
  // details from a card
  async function open(id, name) {
    const draw = body => U().openModal(`<h2 class="modal__title" id="modalTitle">${esc(name)}</h2>${body}<div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Đóng</button></div>`, true);
    draw('<p class="hint"><span class="spinner"></span> Đang tải…</p>');
    const r = await U().api("hc_store", { store: id });
    if (!document.getElementById("modal").hidden) draw(r.ok ? row(r.sum, true) + chgTable(r) + `<h3 class="subhead">Theo vị trí</h3>${posTable(r)}` : `<div class="notice atn notice--err">${esc(r.error)}</div>`);
  }
  document.addEventListener("click", e => { const b = e.target.closest && e.target.closest("[data-hco]"); if (!b) return; e.stopPropagation(); open(Number(b.dataset.hco), b.dataset.hcn); }, true);
  function posTable(r) {
    return `<table class="daytable hcpos"><thead><tr><td>Vị trí</td><td>Kế hoạch</td><td>Thực tế</td><td>Nhận mới</td><td>Accept Offer</td><td>Đang tuyển</td></tr></thead><tbody>${r.positions.map(p =>
      `<tr><td>${esc(p.pos || "Tổng (file không chia vị trí)")}</td><td>${n(p.plan)}</td><td>${n(p.actual)}</td><td>${p.done || "–"}</td><td>${p.accept || "–"}</td><td>${p.open || "–"}</td></tr>`).join("")}</tbody></table>`;
  }
  async function openStore(id) {
    const x = H.data.rows.find(s => s.id === id);
    const draw = body => U().openModal(`<h2 class="modal__title" id="modalTitle">${esc(x.store)}</h2>${row(x, true)}<div style="margin-top:12px">${body}</div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Đóng</button></div>`, true);
    draw('<p class="hint"><span class="spinner"></span> Đang tải…</p>');
    const r = await U().api("hc_store", { store: id, year: H.data.year });
    draw(r.ok ? chgTable(r) + `<h3 class="subhead">Theo vị trí</h3>` + posTable(r) : `<div class="notice atn notice--err">${esc(r.error)}</div>`);
  }

  // ---------------------------------------------------------------- page
  async function page(view, fresh) {
    if (!H.data || fresh) {
      if (!H.data) view.innerHTML = `<h1 class="page-title">Headcount cửa hàng</h1><div class="skeleton"></div>`;
      const r = await U().api("hc_page", { year: H.year });
      if (!r.ok) { if (!r.relogin) view.innerHTML = `<div class="notice atn notice--err">${esc(r.error)}</div>`; return; }
      H.data = r; if (!document.body.contains(view)) return;
    }
    draw(view);
  }
  function draw(view) {
    const D = H.data, plans = D.uploads.filter(u => u.kind === "plan"), acts = D.uploads.filter(u => u.kind === "actual"), act = acts[0];
    const upl = (list, label) => list.length ? `<ul class="hcuplist">${list.slice(0, 4).map(u => `<li><span><b>${label(u)}</b> · ${n(u.total)} người · ${n(u.stores)} cửa hàng<br><span class="hint">${esc(u.by || "")} · ${esc(new Date(u.at).toLocaleDateString("vi-VN"))} · ${esc(u.file)}</span></span>
      ${u.mine ? `<button class="linkbtn" type="button" data-hdel="${u.id}">Xóa</button>` : ""}</li>`).join("")}</ul>` : `<p class="hint" style="margin:0">Chưa có file nào.</p>`;
    const need = D.unmatched.filter(u => !u.isNew), waiting = D.unmatched.length - need.length;
    const years = [...new Set([D.year, Number(D.today.slice(0, 4))].concat(plans.map(p => p.year)))].sort();
    const list = D.rows.filter(r => (!H.brand || r.brand === H.brand) && (!H.q || fold(r.store + " " + r.brand + " " + r.city).includes(fold(H.q))) &&
      (!H.st || (H.st === "over" ? gap(r) > 0 : H.st === "short" ? gap(r) !== null && gap(r) < 0 : H.st === "noplan" ? r.plan === null : r.actual === null)));
    const sum = k => list.reduce((a, r) => a + (r[k] || 0), 0), shown = H.all ? list : list.slice(0, 50);
    view.innerHTML = `
      <div class="listhead"><div><h1 class="page-title">Headcount cửa hàng</h1><p class="page-sub" style="margin:0">Nhân sự full-time: kế hoạch năm so với thực tế từng cửa hàng.</p></div>
        <button class="btn btn--ghost btn--sm" type="button" id="hcRe">↻ Làm mới</button></div>
      <div class="hcups">
        <section class="card pad hcup" style="margin:0"><h2 class="section__title">Kế hoạch năm</h2><p class="hint" style="margin:0">File Workforce Planning. Tải lại cùng năm sẽ thay số cũ.</p>${upl(plans, u => "Năm " + u.year)}
          <button class="btn btn--primary btn--sm" type="button" data-hup="plan">⬆ Tải kế hoạch</button></section>
        <section class="card pad hcup" style="margin:0"><h2 class="section__title">Thực tế hàng tháng</h2><p class="hint" style="margin:0">Danh sách nhân viên cửa hàng từ C&B. Kỳ thường: ngày 20 tháng trước đến 19 tháng này.</p>${upl(acts, u => "Đến " + dmy(u.asOf))}
          <button class="btn btn--primary btn--sm" type="button" data-hup="actual">⬆ Tải thực tế</button></section></div>
      ${need.length && D.canMap ? `<section class="card pad"><h2 class="section__title">Cần ghép cửa hàng · ${need.length}</h2><p class="hint" style="margin:4px 0 8px">Tên trong file khác tên trên hệ thống nên số của các cửa hàng này chưa được tính. Ghép một lần, lần tải sau hệ thống tự nhớ.</p>
        <datalist id="hcNames">${D.storeNames.map(s => `<option value="${esc(s)}"></option>`).join("")}</datalist>
        ${need.map((u, i) => `<div class="hcmap" data-hm="${i}"><div><b>${esc(u.name)}</b><div class="hint">${u.src.map(s => ({ plan: "Kế hoạch", actual: "Thực tế", hired: "Tuyển dụng" })[s]).join(", ")} · ${n(u.n)} người</div></div>
          <input class="input" list="hcNames" value="${esc(suggest(u.key, D.storeNames.filter(x => { const r = D.rows.find(y => y.store === x); return !r || !u.src.some(k => (k === "plan" || k === "actual") && r[k] !== null); })))}" placeholder="Chọn cửa hàng" aria-label="Cửa hàng trên hệ thống">
          <div style="display:flex;gap:8px"><button class="btn btn--primary btn--sm" type="button" data-hok>Ghép</button><button class="btn btn--ghost btn--sm" type="button" data-hskip>Không phải cửa hàng</button></div></div>`).join("")}</section>` : ""}
      ${D.maps.length && D.canMap ? `<details class="card pad"><summary><b>Tên đã ghép · ${D.maps.length}</b></summary><ul class="hcuplist" style="margin-top:10px">${D.maps.map(m => `<li><span>${esc(m.key)} → <b>${esc(m.store || "Không phải cửa hàng")}</b></span><button class="linkbtn" type="button" data-hclr="${esc(m.key)}">Bỏ ghép</button></li>`).join("")}</ul></details>` : ""}
      ${D.view ? `<div class="toolbar"><select class="select" id="hcY" aria-label="Năm kế hoạch">${years.map(y => `<option value="${y}" ${y === D.year ? "selected" : ""}>Kế hoạch ${y}</option>`).join("")}</select>
        <select class="select" id="hcB" aria-label="Brand"><option value="">Tất cả brand</option>${[...new Set(D.rows.map(r => r.brand))].sort().map(b => `<option ${b === H.brand ? "selected" : ""}>${esc(b)}</option>`).join("")}</select>
        <select class="select" id="hcS" aria-label="So với kế hoạch">${[["", "Mọi cửa hàng"], ["over", "Vượt kế hoạch"], ["short", "Còn thiếu"], ["noplan", "Chưa có kế hoạch"], ["noact", "Chưa có thực tế"]].map(o => `<option value="${o[0]}" ${o[0] === H.st ? "selected" : ""}>${o[1]}</option>`).join("")}</select>
        <input class="input" id="hcQ" type="search" placeholder="Tìm cửa hàng…" value="${esc(H.q)}" autocomplete="off"></div>
      ${!D.rows.length ? `<div class="card empty"><div>Chưa có số liệu. Tải kế hoạch và thực tế ở trên để bắt đầu.</div></div>` : `<div class="card tscroll tablecard"><table class="dtable atsticky hctable"><thead><tr><th class="l">Cửa hàng</th><th>Kế hoạch ${D.year}</th><th>Thực tế${act ? " " + dmy(act.asOf).slice(0, 5) : ""}</th><th>Nhận mới</th><th>Accept Offer</th><th>Đang tuyển</th><th>So với kế hoạch</th></tr></thead>
        <tbody>${shown.map(r => `<tr class="atrow" data-hs="${r.id}"><td class="l"><b>${esc(r.store)}</b><div class="hint">${esc(r.brand)} · ${esc(r.city || "")}</div></td><td data-l="Kế hoạch">${n(r.plan)}</td><td data-l="Thực tế">${n(r.actual)}</td><td data-l="Nhận mới">${r.done || "–"}</td><td data-l="Accept Offer">${r.accept || "–"}</td><td data-l="Đang tuyển">${r.open || "–"}</td><td data-l="So với KH">${gapTag(r)}</td></tr>`).join("") || '<tr><td class="l hint" colspan="7">Không có cửa hàng phù hợp.</td></tr>'}</tbody>
        <tfoot><tr class="dtotal"><td class="l">Tổng ${n(list.length)} cửa hàng</td><td data-l="Kế hoạch">${n(sum("plan"))}</td><td data-l="Thực tế">${n(sum("actual"))}</td><td data-l="Nhận mới">${n(sum("done"))}</td><td data-l="Accept Offer">${n(sum("accept"))}</td><td data-l="Đang tuyển">${n(sum("open"))}</td><td></td></tr></tfoot></table></div>
      ${list.length > 50 ? `<button class="linkbtn" type="button" id="hcAll">${H.all ? "Thu gọn" : `Hiện tất cả ${list.length} cửa hàng`}</button>` : ""}`}
      <p class="hint dnote">Bấm một cửa hàng để xem theo vị trí. <b>Nhận mới</b> = Onboarded và Transfer trong NEW MASTER sau ngày chốt file thực tế. <b>So với kế hoạch</b> = Thực tế + Nhận mới + Accept Offer − Kế hoạch; chưa trừ người nghỉ việc sau ngày chốt.${waiting ? ` Kế hoạch có ${waiting} cửa hàng mới chưa có trên hệ thống; số sẽ tự hiện khi cửa hàng được thêm vào Store Info.` : ""}</p>` : `<p class="hint">Số liệu từng cửa hàng do HRBP, Manager, Admin và TA Lead xem.</p>`}`;
    const re = () => page(view, true), on = (sel, ev, f) => view.querySelectorAll(sel).forEach(x => x.addEventListener(ev, f));
    on("#hcRe", "click", re);
    on("[data-hup]", "click", e => openUpload(e.currentTarget.dataset.hup, view));
    on("[data-hdel]", "click", async e => { if (!confirm("Xóa file headcount này? Số liệu của kỳ đó sẽ mất trên hệ thống.")) return; done(await U().api("hc_upload_delete", { id: Number(e.currentTarget.dataset.hdel) }), "Đã xóa.", re); });
    on("[data-hclr]", "click", async e => done(await U().api("hc_map", { payload: { key: e.currentTarget.dataset.hclr, clear: true } }), "Đã bỏ ghép.", re));
    view.querySelectorAll("[data-hm]").forEach(b => {
      const u = need[Number(b.dataset.hm)], send = async (btn, p, msg) => { U().busy(btn, true); const r = await U().api("hc_map", { payload: Object.assign({ key: u.key }, p) }); U().busy(btn, false); done(r, msg, re); };
      b.querySelector("[data-hok]").addEventListener("click", e => send(e.currentTarget, { store: b.querySelector("input").value.trim() }, "Đã ghép."));
      b.querySelector("[data-hskip]").addEventListener("click", e => send(e.currentTarget, { skip: true }, "Đã bỏ qua."));
    });
    on("#hcY", "change", e => { H.year = Number(e.target.value); re(); });
    on("#hcB", "change", e => { H.brand = e.target.value; draw(view); });
    on("#hcS", "change", e => { H.st = e.target.value; draw(view); });
    on("#hcAll", "click", () => { H.all = !H.all; draw(view); });
    on("#hcQ", "input", e => { H.q = e.target.value; clearTimeout(H.t); H.t = setTimeout(() => { draw(view); const x = view.querySelector("#hcQ"); x.focus(); x.setSelectionRange(x.value.length, x.value.length); }, 250); });
    on("[data-hs]", "click", e => openStore(Number(e.currentTarget.dataset.hs)));
  }
  function done(r, msg, then) { if (r.ok) { U().toast(msg); then(); } else U().toast(r.error, true); }
  // the store on the system that shares most words with a name in the file; "" when nothing is close
  function suggest(k, names) {
    const w = new Set(k.split(" ")); let best = "", top = 0;
    names.forEach(x => { const y = key(x).split(" "), hit = y.filter(t => w.has(t)).length, s = hit / Math.max(w.size, y.length); if (s > top) { top = s; best = x; } });
    return top >= 0.6 ? best : "";
  }

  // ---------------------------------------------------------------- read the files
  const cell = v => String(v == null ? "" : v).normalize("NFC").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  const isoDate = v => v instanceof Date && !isNaN(v) ? v.getFullYear() + "-" + U().pad(v.getMonth() + 1) + "-" + U().pad(v.getDate()) : "";
  const num = v => typeof v === "number" ? Math.round(v) : /^\d+$/.test(cell(v)) ? Number(cell(v)) : 0;
  // Workforce Planning → [{ year, rows }]: the plan by position, and "Approved Headcount Plan <year>" (store totals) when the file has it
  function readPlan(sheets) {
    for (const g of sheets) {
      const h = g.findIndex(r => r && r.some(c => /^store name$/i.test(cell(c))) && r.some(c => /headcount plan\s*20\d\d/i.test(cell(c)))); if (h < 0) continue;
      const H1 = g[h].map(cell), H2 = (g[h + 1] || []).map(cell), at = re => H1.findIndex(c => re.test(c));
      const cN = at(/^store name$/i), cB = at(/^brand code$/i), cS = at(/^store status$/i), cO = at(/expected opening/i), out = [];
      const cT = at(/^total headcount plan/i), cP = at(/^headcount plan\s*20\d\d$/i), cA = at(/^approved headcount plan/i), yr = i => Number(/20\d\d/.exec(H1[i])[0]);
      const data = g.slice(h + 1).filter(r => r && cell(r[cN]) && cell(r[cB]));                       // the "TOTAL ALL BRAND" row has no brand
      const base = (r, pos, v) => [cell(r[cN]), cell(r[cB]), cS < 0 ? "" : cell(r[cS]), cO < 0 ? "" : isoDate(r[cO]), pos, v];
      if (cA >= 0) out.push({ year: yr(cA), split: false, rows: data.filter(r => num(r[cA])).map(r => base(r, "", num(r[cA]))) });
      if (cP >= 0 && cT > cP) {
        const rows = []; let bad = 0;
        data.forEach(r => { let s = 0; for (let c = cP; c < cT; c++) { const v = num(r[c]); if (v) { rows.push(base(r, H2[c], v)); s += v; } } if (s !== num(r[cT])) bad++; });
        out.push({ year: yr(cP), split: true, rows, bad });
      } else if (cT >= 0) out.push({ year: yr(cT), split: false, rows: data.filter(r => num(r[cT])).map(r => base(r, "", num(r[cT]))) });
      return out.filter(x => x.rows.length);
    }
    return null;
  }
  // C&B employee list: one row per person → people per store and position
  function readActual(sheets) {
    for (const g of sheets) {
      const h = g.findIndex(r => r && r.some(c => /^bộ phận$/i.test(cell(c))) && r.some(c => /^chức vụ$/i.test(cell(c)))); if (h < 0) continue;
      const H1 = g[h].map(cell), cN = H1.findIndex(c => /^bộ phận$/i.test(c)), cP = H1.findIndex(c => /^chức vụ$/i.test(c)), m = new Map(); let skipped = 0;
      g.slice(h + 1).forEach(r => { if (!r) return; const s = cell(r[cN]), p = cell(r[cP]); if (!s && !p) return; if (!s || !p) { skipped++; return; }
        const k = key(s) + "|" + p; if (!m.has(k)) m.set(k, [s.replace(/\s*-\s*CS$/i, ""), "", "", "", p, 0]); m.get(k)[5]++; });
      return { rows: [...m.values()], skipped };
    }
    return null;
  }
  async function readFile(f) {
    await window.PTR_ATT.loadXlsx(); const X = window.XLSX, wb = X.read(await f.arrayBuffer(), { type: "array", cellDates: true });
    return wb.SheetNames.map(s => { const ws = wb.Sheets[s]; if (!ws["!ref"]) return []; const r = X.utils.decode_range(ws["!ref"]); r.e.c = Math.min(r.e.c, 59); r.e.r = Math.min(r.e.r, 20000);   // some files claim 16,000 columns
      return X.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, range: r }); });
  }

  function openUpload(kind, view) {
    const D = H.data, plan = kind === "plan", t = D.today; let parts = null;
    const def = (() => { if (t.slice(8) >= "19") return t.slice(0, 8) + "19"; const d = U().toDate(t.slice(0, 8) + "01"); d.setDate(0); return U().isoOf(d).slice(0, 8) + "19"; })();
    const M = U().openModal(`<h2 class="modal__title" id="modalTitle">${plan ? "Tải kế hoạch headcount" : "Tải headcount thực tế"}</h2>
      <p class="hint" style="margin-top:0">${plan ? "Chọn file Workforce Planning (.xlsx), không cần sửa gì." : "Chọn danh sách nhân viên cửa hàng từ C&B (.xlsx), cần có cột Bộ Phận và Chức vụ."} File được đọc ngay trên máy bạn; hệ thống chỉ nhận số người theo cửa hàng và vị trí, không nhận tên hay MSNV.</p>
      ${plan ? "" : `<label class="field"><span class="field__label">Số liệu đến ngày</span><input class="input" type="date" id="huD" value="${def}" max="${t}"><span class="hint" id="huP"></span></label>`}
      <label class="field"><span class="field__label">File</span><input class="input" type="file" id="huF" accept=".xlsx,.xls"></label><div id="huBox"></div>
      <div class="modal__actions"><button class="btn btn--ghost" type="button" data-close>Đóng</button><button class="btn btn--primary" type="button" id="huGo" disabled>Tải lên</button></div>`, true);
    const box = M.querySelector("#huBox"), go = M.querySelector("#huGo"), dEl = M.querySelector("#huD");
    const known = new Set(D.storeNames.map(key).concat(D.maps.map(m => m.key)));
    const period = () => { if (!dEl) return; const v = dEl.value; if (!v) { M.querySelector("#huP").textContent = ""; return; } const p = D.uploads.filter(u => u.kind === "actual" && u.asOf < v)[0], a = p ? U().toDate(p.asOf) : U().toDate(v); if (!p) a.setMonth(a.getMonth() - 1); a.setDate(a.getDate() + 1); M.querySelector("#huP").textContent = `Kỳ ${dmy(U().isoOf(a))} – ${dmy(v)}`; };
    period(); if (dEl) dEl.addEventListener("change", period);
    const line = (title, rows, extra) => { const st = new Map(); rows.forEach(r => st.set(key(r[0]), r)); const miss = [...st].filter(([k, r]) => !known.has(k) && !/^new store$/i.test(r[2])).map(x => x[1][0]);
      return `<div class="notice atn notice--info" style="margin-top:10px"><b>${title}</b><br>${n(rows.reduce((a, r) => a + r[5], 0))} người · ${n(st.size)} cửa hàng${extra || ""}${miss.length ? `<br>${miss.length} tên cần ghép sau khi tải: ${esc(miss.slice(0, 5).join(", "))}${miss.length > 5 ? "…" : ""}` : ""}</div>`; };
    M.querySelector("#huF").addEventListener("change", async e => {
      const f = e.target.files[0]; parts = null; go.disabled = true; if (!f) { box.innerHTML = ""; return; }
      box.innerHTML = `<p class="hint"><span class="spinner"></span> Đang đọc file…</p>`;
      try {
        const g = await readFile(f), r = plan ? readPlan(g) : readActual(g);
        if (!r || !(plan ? r.length : r.rows.length)) throw new Error(plan ? "Không tìm thấy bảng kế hoạch. File cần có cột “Store name” và “Headcount Plan <năm>”." : "Không tìm thấy cột “Bộ Phận” và “Chức vụ”.");
        parts = plan ? r : [r];
        box.innerHTML = plan ? r.map((p, i) => `<label class="check" style="margin-top:10px"><input type="checkbox" data-pt="${i}" checked> Kế hoạch ${p.year}${p.split ? " (theo vị trí)" : " (tổng cửa hàng)"}</label>${line("Năm " + p.year, p.rows, p.bad ? ` · <span class="urgtxt">${p.bad} cửa hàng có tổng khác tổng các vị trí</span>` : "")}`).join("") : line("Thực tế", r.rows, r.skipped ? ` · bỏ qua ${r.skipped} dòng thiếu cửa hàng hoặc chức vụ` : "");
        go.disabled = false;
      } catch (x) { box.innerHTML = `<div class="notice atn notice--err">${esc(x.message || "Không đọc được file.")}</div>`; }
    });
    go.addEventListener("click", async () => {
      const file = M.querySelector("#huF").files[0].name, todo = plan ? parts.filter((p, i) => M.querySelector(`[data-pt="${i}"]`).checked) : parts;
      if (!todo.length) { U().toast("Chọn ít nhất một năm.", true); return; }
      if (!plan && !dEl.value) { U().toast("Chọn ngày chốt số liệu.", true); return; }
      U().busy(go, true, "Đang tải…");
      for (const p of todo) { const r = await U().api("hc_upload", { payload: plan ? { kind, year: p.year, file, rows: p.rows } : { kind, asOf: dEl.value, file, rows: p.rows } }); if (!r.ok) { U().busy(go, false); U().toast(r.error, true); return; } }
      U().busy(go, false); U().closeModal(); U().toast("Đã tải headcount."); page(view, true);
    });
  }
  window.PTR_HC = { page, row, chips, _read: { readPlan, readActual }, reset: () => { H.data = null; } };
})();
