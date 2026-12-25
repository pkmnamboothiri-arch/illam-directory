/* ============================================================================
   Illam Directory Mobile — Fixed-DB Offline Read-Only SQLite Viewer
   ============================================================================ */

const IDB_NAME = "illam_mobile_store";
const IDB_VERSION = 1;
const IDB_STORE = "db_files";
const IDB_KEY = "current";

const state = {
  SQL: null,
  households: [],
  filtered: [],
  filters: {
    q: "",
    blood_group: "",
  },
  dbMeta: null,
  activeMember: null,
  activeHousehold: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(msg, type = "success") {
  const toast = $("toast");
  toast.textContent = msg;
  toast.className = `m-toast toast-${type}`;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => {
    toast.classList.add("hidden");
  }, 3000);
}

/* -------------------- Theme -------------------- */
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  try {
    localStorage.setItem("illam_mobile_theme", theme);
  } catch {}
  $("themeIcon").textContent = theme === "dark" ? "☀️" : "🌙";
}

function initTheme() {
  let saved = "light";
  try {
    saved = localStorage.getItem("illam_mobile_theme") || "light";
  } catch {}
  applyTheme(saved);
  $("themeToggleBtn").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });
}

/* -------------------- IndexedDB Offline Cache -------------------- */
function openIdb() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
  });
}

async function saveDbToIdb(record) {
  try {
    const db = await openIdb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(record, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {}
}

async function loadDbFromIdb() {
  try {
    const db = await openIdb();
    const record = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return record;
  } catch {
    return null;
  }
}

/* -------------------- SQLite Loader (Same Format as Desktop) -------------------- */
async function ensureSqlEngine() {
  if (state.SQL) return state.SQL;
  if (typeof initSqlJs !== "function") {
    throw new Error("SQLite engine failed to load.");
  }
  state.SQL = await initSqlJs();
  return state.SQL;
}

function validateSqliteHeader(bytes) {
  if (!bytes || bytes.length < 16) return false;
  const sig = "SQLite format 3\0";
  for (let i = 0; i < sig.length; i++) {
    if (bytes[i] !== sig.charCodeAt(i)) return false;
  }
  return true;
}

function queryObjects(db, sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    if (params.length) stmt.bind(params);
    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    return rows;
  } finally {
    stmt.free();
  }
}

async function parseAndLoadDatabase(uint8Bytes, buildLabel = "", persistBuildId = "") {
  if (!validateSqliteHeader(uint8Bytes)) {
    throw new Error("Bundled file is not a valid SQLite (.db) database.");
  }
  const SQL = await ensureSqlEngine();
  const db = new SQL.Database(uint8Bytes);
  try {
    const tables = queryObjects(
      db,
      "SELECT name FROM sqlite_master WHERE type='table'"
    ).map((r) => r.name);

    if (!tables.includes("households") || !tables.includes("family_members")) {
      throw new Error("Database does not contain households / family_members tables.");
    }

    const householdRows = queryObjects(
      db,
      `
      SELECT *
      FROM households
      ORDER BY
        CASE WHEN member_uid GLOB '[0-9]*' THEN CAST(member_uid AS INTEGER) ELSE 999999999 END ASC,
        illam_name COLLATE NOCASE ASC,
        id ASC
      `
    );

    const memberRows = queryObjects(
      db,
      `
      SELECT *
      FROM family_members
      ORDER BY household_id ASC, sort_order ASC, id ASC
      `
    );

    const membersByHousehold = new Map();
    for (const m of memberRows) {
      const hid = Number(m.household_id);
      if (!membersByHousehold.has(hid)) membersByHousehold.set(hid, []);
      membersByHousehold.get(hid).push(m);
    }

    state.households = householdRows.map((h) => {
      const members = membersByHousehold.get(Number(h.id)) || [];
      return {
        ...h,
        id: Number(h.id),
        same_as_perm: Boolean(Number(h.same_as_perm ?? 1)),
        notes: h.notes || "",
        family_members: members,
        total_members: members.length,
      };
    });

    state.dbMeta = { buildLabel: buildLabel || window.ILLAM_BUILD_DATE || "" };

    if (persistBuildId) {
      await saveDbToIdb({
        bytes: uint8Bytes,
        buildId: persistBuildId,
        buildLabel: state.dbMeta.buildLabel,
      });
    }

    updateDbUiState();
    applyFiltersAndRender();
  } finally {
    db.close();
  }
}

function updateDbUiState(errorMsg = "") {
  const hasDb = state.dbMeta !== null;
  $("dbErrorCard").classList.toggle("hidden", hasDb || !errorMsg);
  if (errorMsg) {
    $("dbErrorText").textContent = errorMsg;
  }
  $("directoryList").classList.toggle("hidden", !hasDb);
  $("resultCountPill").classList.toggle("hidden", !hasDb);
  $("saveAllPdfBtn").disabled = !hasDb;
  $("printAllBtn").disabled = !hasDb;

  if (hasDb) {
    const totalMembers = state.households.reduce((sum, h) => sum + h.family_members.length, 0);
    const updatedPart = state.dbMeta.buildLabel ? ` • Updated ${escapeHtml(state.dbMeta.buildLabel)}` : "";
    $("dbStatusText").innerHTML = `<strong>${state.households.length} Illams</strong> • ${totalMembers} Members${updatedPart}`;
  } else {
    $("dbStatusText").textContent = errorMsg ? "Failed to load directory." : "Loading directory...";
  }
}

/* -------------------- Filtering & Rendering -------------------- */
function applyFiltersAndRender() {
  if (!state.dbMeta) return;

  const q = state.filters.q.trim().toLowerCase();
  const blood = state.filters.blood_group.trim().toUpperCase();

  state.filtered = state.households.filter((h) => {
    const members = h.family_members || [];
    if (blood) {
      const hasBlood = members.some(
        (m) => String(m.blood_group || "").trim().toUpperCase() === blood
      );
      if (!hasBlood) return false;
    }

    if (q) {
      const haystack = [
        h.member_uid,
        h.illam_name,
        h.head_name,
        h.old_upasabha,
        h.perm_house_name,
        h.perm_place,
        h.perm_po,
        h.curr_house_name,
        h.curr_place,
        h.gothra,
        h.pravara,
        h.veda,
        h.notes,
        ...members.flatMap((m) => [
          m.name,
          m.relation,
          m.mobile1,
          m.mobile2,
          m.job,
          m.qualification,
          m.illam,
          m.ammath,
        ]),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  $("resultCountPill").textContent = `${state.filtered.length} of ${state.households.length} Illams`;
  renderDirectory();
}

function formatPhoneForDial(raw) {
  return String(raw || "")
    .trim()
    .replace(/[^\d+]/g, "");
}

function renderDirectory() {
  const listEl = $("directoryList");
  const emptyEl = $("emptyState");

  if (!state.filtered.length) {
    listEl.innerHTML = "";
    emptyEl.classList.remove("hidden");
    return;
  }
  emptyEl.classList.add("hidden");

  const activeBlood = state.filters.blood_group.toUpperCase();

  listEl.innerHTML = state.filtered
    .map((h) => {
      const members = h.family_members || [];
      const memberRowsHtml = members.length
        ? members
            .map((m, idx) => {
              const isMatch =
                activeBlood && String(m.blood_group || "").trim().toUpperCase() === activeBlood;
              const bgBadge = m.blood_group
                ? `<span class="m-blood-badge">${escapeHtml(m.blood_group)}</span>`
                : "";
              const phones = [m.mobile1, m.mobile2]
                .map((p) => String(p || "").trim())
                .filter(Boolean);

              const phonesHtml = phones.length
                ? phones
                    .map(
                      (p) => `
                      <button
                        type="button"
                        class="m-phone-btn js-call-phone"
                        data-phone="${escapeHtml(p)}"
                        title="Tap to copy &amp; call ${escapeHtml(p)}"
                      >
                        📞 ${escapeHtml(p)}
                      </button>`
                    )
                    .join("")
                : `<span class="m-no-phone">No phone</span>`;

              return `
                <div class="m-member-row ${isMatch ? "highlight-blood" : ""}">
                  <button
                    type="button"
                    class="m-member-name-btn js-open-member"
                    data-hid="${h.id}"
                    data-midx="${idx}"
                  >
                    <span class="m-member-name-line">
                      <span>${escapeHtml(m.name || "Unnamed")}</span>
                      ${bgBadge}
                    </span>
                    <span class="m-member-relation-line">
                      <span>${escapeHtml(m.relation || "Member")}</span>
                      <span class="m-tap-hint">• Tap for details ›</span>
                    </span>
                  </button>
                  <div class="m-phones-col">${phonesHtml}</div>
                </div>
              `;
            })
            .join("")
        : `<div class="m-empty-members">No family members listed.</div>`;

      return `
        <article class="m-household-card" data-hid="${h.id}">
          <header class="m-card-header">
            <div class="m-card-head-top">
              <div class="m-card-titles">
                <span class="m-id-pill">ID #${escapeHtml(h.member_uid || "")} • ${members.length} Member${members.length === 1 ? "" : "s"}</span>
                <h2 class="m-illam-name">${escapeHtml(h.illam_name || "")}</h2>
                <div class="m-head-name">Head: <strong>${escapeHtml(h.head_name || "")}</strong></div>
              </div>
            </div>
            <div class="m-card-tools">
              <button type="button" class="m-btn m-btn-sm m-btn-ghost js-open-household" data-hid="${h.id}">ℹ️ Household Info</button>
              <button type="button" class="m-btn m-btn-sm m-btn-amber js-pdf-one" data-hid="${h.id}">📄 Save PDF</button>
              <button type="button" class="m-btn m-btn-sm m-btn-sky js-print-one" data-hid="${h.id}">🖨️ Print</button>
            </div>
          </header>

          <div class="m-members-list">
            ${memberRowsHtml}
          </div>
        </article>
      `;
    })
    .join("");
}

/* -------------------- Copy + Dial Phone -------------------- */
function copyTextFallback(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.setAttribute("inputmode", "none");
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  ta.style.fontSize = "16px";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {}
  ta.remove();
  return ok;
}

function copyAndDialPhone(rawPhone) {
  const display = String(rawPhone || "").trim();
  const dial = formatPhoneForDial(display);
  if (!dial) return;

  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    navigator.clipboard.writeText(display).catch(() => {
      copyTextFallback(display);
    });
  } else {
    copyTextFallback(display);
  }

  showToast(`Copied ${display} — Opening dialer...`, "success");
  window.location.href = `tel:${dial}`;
}

/* -------------------- Modals (Member Details & Household Info) -------------------- */
function openModal(id) {
  const el = $(id);
  el.classList.remove("hidden");
  el.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
}

function closeModal(id) {
  const el = $(id);
  el.classList.add("hidden");
  el.setAttribute("aria-hidden", "true");
  if (
    $("memberModal").classList.contains("hidden") &&
    $("householdModal").classList.contains("hidden")
  ) {
    document.body.style.overflow = "";
  }
}

function detailBox(label, value, full = false, htmlVal = null) {
  return `
    <div class="detail-item ${full ? "full" : ""}">
      <div class="detail-label">${escapeHtml(label)}</div>
      <div class="detail-val">${htmlVal !== null ? htmlVal : escapeHtml(value || "—")}</div>
    </div>
  `;
}

function openMemberDetails(householdId, memberIdx) {
  const h = state.households.find((item) => item.id === householdId);
  if (!h) return;
  const m = (h.family_members || [])[memberIdx];
  if (!m) return;

  state.activeHousehold = h;
  state.activeMember = m;

  $("memberModalSub").textContent = `${h.illam_name} • ID #${h.member_uid}`;
  $("memberModalTitle").textContent = m.name || "Member Details";

  const phoneBtn = (p) =>
    p && String(p).trim()
      ? `<button type="button" class="m-phone-btn js-call-phone" data-phone="${escapeHtml(p)}">📞 ${escapeHtml(p)}</button>`
      : "—";

  const married = m.is_married === "Yes" ? "Yes" : "No";
  const spouse = married === "Yes" ? m.spouse_name || "—" : "—";

  $("memberModalBody").innerHTML = `
    <div class="detail-grid">
      ${detailBox("Relation with Head", m.relation)}
      ${detailBox("Blood Group", m.blood_group)}
      ${detailBox("Mobile 1 (Tap to Call)", m.mobile1, false, phoneBtn(m.mobile1))}
      ${detailBox("Mobile 2 (Tap to Call)", m.mobile2, false, phoneBtn(m.mobile2))}
      ${detailBox("Date of Birth", m.dob)}
      ${detailBox("Married?", married)}
      ${detailBox("Spouse Name", spouse)}
      ${detailBox("Email", m.email)}
      ${detailBox("Illam", m.illam)}
      ${detailBox("Ammath", m.ammath)}
      ${detailBox("Birth Star", m.birth_star)}
      ${detailBox("Birth Month (Malayalam)", m.birth_month)}
      ${detailBox("Educational Qualification", m.qualification, true)}
      ${detailBox("Job / Occupation", m.job, true)}
    </div>
  `;

  openModal("memberModal");
}

function formatAddress(house, place, po, pin) {
  const parts = [house, place, po].map((x) => String(x || "").trim()).filter(Boolean);
  let line = parts.join(", ");
  const pinStr = String(pin || "").trim();
  if (pinStr) {
    line = line ? `${line} - ${pinStr}` : `PIN: ${pinStr}`;
  }
  return line || "—";
}

function openHouseholdDetails(householdId) {
  const h = state.households.find((item) => item.id === householdId);
  if (!h) return;
  state.activeHousehold = h;

  $("householdModalSub").textContent = `ID #${h.member_uid} • ${h.family_members.length} Members`;
  $("householdModalTitle").textContent = h.illam_name || "Household Details";

  const permAddr = formatAddress(h.perm_house_name, h.perm_place, h.perm_po, h.perm_pin);
  const currAddr = h.same_as_perm
    ? "Same as Permanent Address"
    : formatAddress(h.curr_house_name, h.curr_place, h.curr_po, h.curr_pin);

  $("householdModalBody").innerHTML = `
    <div class="detail-grid">
      ${detailBox("Head of Household", h.head_name, true)}
      ${detailBox("Gothra", h.gothra)}
      ${detailBox("Pravara", h.pravara)}
      ${detailBox("Veda", h.veda)}
      ${detailBox("Old Upasabha", h.old_upasabha)}
      ${detailBox("Annual Income", h.annual_income)}
      ${detailBox("Total Members", String(h.family_members.length))}
      ${detailBox("Permanent Address", permAddr, true)}
      ${detailBox("Residing Address", currAddr, true)}
      ${detailBox("Notes", h.notes || "—", true)}
    </div>
  `;

  openModal("householdModal");
}

/* -------------------- Print View (A4 Landscape Matching Desktop) -------------------- */
function buildPrintSheetsHtml(households) {
  const title = "Yogakshema Paravoor Upasabha — Illam Directory";
  const generatedOn = new Date().toLocaleString();
  const emblemSrc = $("brandEmblemImg")?.src || "./emblem.jpg";

  return households
    .map((h, idx) => {
      const members = h.family_members || [];
      const permAddr = formatAddress(h.perm_house_name, h.perm_place, h.perm_po, h.perm_pin);
      const currAddr = h.same_as_perm
        ? "Same as Permanent Address"
        : formatAddress(h.curr_house_name, h.curr_place, h.curr_po, h.curr_pin);

      const rowsHtml = members.length
        ? members
            .map((m, mIdx) => {
              const married = escapeHtml(m.is_married || "No");
              const spouse = married === "Yes" ? escapeHtml(m.spouse_name || "—") : "—";
              const bg = escapeHtml(m.blood_group || "—");
              const bgBadge = bg !== "—" ? `<span class="blood-badge">${bg}</span>` : "—";
              const m2 = m.mobile2 ? `<br/><span class="sub">${escapeHtml(m.mobile2)}</span>` : "";
              return `
                <tr>
                  <td class="col-center">${mIdx + 1}</td>
                  <td class="col-bold">${escapeHtml(m.name || "—")}</td>
                  <td>${escapeHtml(m.relation || "—")}</td>
                  <td class="col-nowrap">${escapeHtml(m.mobile1 || "—")}${m2}</td>
                  <td class="col-email">${escapeHtml(m.email || "—")}</td>
                  <td class="col-center">${married}</td>
                  <td>${spouse}</td>
                  <td>${escapeHtml(m.illam || "—")}</td>
                  <td>${escapeHtml(m.ammath || "—")}</td>
                  <td class="col-center">${bgBadge}</td>
                  <td class="col-nowrap">${escapeHtml(m.dob || "—")}</td>
                  <td>${escapeHtml(m.qualification || "—")}</td>
                  <td>${escapeHtml(m.job || "—")}</td>
                  <td class="col-nowrap">${escapeHtml(m.birth_star || "—")}</td>
                  <td class="col-nowrap">${escapeHtml(m.birth_month || "—")}</td>
                </tr>
              `;
            })
            .join("")
        : `<tr><td colspan="15" class="col-center">No family members entered.</td></tr>`;

      const notesText = String(h.notes || "").trim();

      return `
        <section class="sheet">
          <header class="sheet-header">
            <div class="header-left-wrap">
              <img src="${escapeHtml(emblemSrc)}" alt="Emblem" class="header-emblem" />
              <div class="header-left">
                <div class="eyebrow">${escapeHtml(title)} • Member Record Sheet</div>
                <h1 class="illam-title">${escapeHtml(h.illam_name || "")}</h1>
                <div class="head-sub">Head of Household: <strong>${escapeHtml(h.head_name || "")}</strong></div>
              </div>
            </div>
            <div class="header-right">
              <div class="id-pill">ID: #${escapeHtml(h.member_uid || "")}</div>
              <div class="page-meta">Page ${idx + 1} of ${households.length}</div>
            </div>
          </header>

          <div class="primary-cards">
            <div class="info-card">
              <div class="card-title">Primary &amp; Lineage Details</div>
              <div class="kv-grid">
                <div class="kv"><span>Gothra</span><strong>${escapeHtml(h.gothra || "—")}</strong></div>
                <div class="kv"><span>Pravara</span><strong>${escapeHtml(h.pravara || "—")}</strong></div>
                <div class="kv"><span>Veda</span><strong>${escapeHtml(h.veda || "—")}</strong></div>
                <div class="kv"><span>Old Upasabha</span><strong>${escapeHtml(h.old_upasabha || "—")}</strong></div>
                <div class="kv"><span>Annual Income</span><strong>${escapeHtml(h.annual_income || "—")}</strong></div>
                <div class="kv"><span>Total Members</span><strong>${members.length}</strong></div>
              </div>
            </div>
            <div class="info-card">
              <div class="card-title">Address Details</div>
              <div class="addr-block">
                <div class="addr-row"><span>Permanent Address</span><strong>${escapeHtml(permAddr)}</strong></div>
                <div class="addr-row"><span>Residing Address</span><strong>${escapeHtml(currAddr)}</strong></div>
              </div>
            </div>
          </div>

          <div class="secondary-section">
            <div class="section-bar">
              <span>Secondary Data — Details of Family Members</span>
              <span class="count-pill">Total Members: ${members.length}</span>
            </div>
            <table class="members-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Name</th>
                  <th>Relation</th>
                  <th>Mobile 1 / 2</th>
                  <th>Email</th>
                  <th>Married</th>
                  <th>Spouse Name</th>
                  <th>Illam</th>
                  <th>Ammath</th>
                  <th>Blood</th>
                  <th>DOB</th>
                  <th>Qualification</th>
                  <th>Job</th>
                  <th>Birth Star</th>
                  <th>Mal. Month</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>

          <div class="notes-card">
            <div class="notes-label">Notes</div>
            <div class="notes-body">${notesText ? escapeHtml(notesText) : "—"}</div>
          </div>

          <footer class="sheet-footer">
            <span>Generated on ${escapeHtml(generatedOn)}</span>
            <span>Illam Directory — ID #${escapeHtml(h.member_uid || "")} (${escapeHtml(h.illam_name || "")})</span>
          </footer>
        </section>
      `;
    })
    .join("");
}

function printHouseholds(households) {
  if (!households.length) {
    showToast("No matching records to print.", "error");
    return;
  }
  $("printRoot").innerHTML = buildPrintSheetsHtml(households);
  window.print();
}

/* -------------------- Offline PDF Generation (jsPDF A4 Landscape) -------------------- */
function savePdfHouseholds(households, filename = "illam_directory.pdf") {
  if (!households.length) {
    showToast("No matching records to save.", "error");
    return;
  }
  if (!window.jspdf || !window.jspdf.jsPDF) {
    showToast("PDF library not loaded; using Print dialog instead.", "error");
    printHouseholds(households);
    return;
  }

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const pageW = 297;
  const pageH = 210;
  const margin = 8;
  const contentW = pageW - margin * 2;
  const generatedOn = new Date().toLocaleString();

  households.forEach((h, pageIdx) => {
    if (pageIdx > 0) doc.addPage("a4", "landscape");

    let y = margin;
    const members = h.family_members || [];
    const permAddr = formatAddress(h.perm_house_name, h.perm_place, h.perm_po, h.perm_pin);
    const currAddr = h.same_as_perm
      ? "Same as Permanent Address"
      : formatAddress(h.curr_house_name, h.curr_place, h.curr_po, h.curr_pin);

    doc.setFillColor(49, 46, 129);
    doc.roundedRect(margin, y, contentW, 20, 2, 2, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text("YOGAKSHEMA PARAVOOR UPASABHA — ILLAM DIRECTORY • MEMBER RECORD SHEET", margin + 4, y + 5.2);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(13.5);
    doc.text(String(h.illam_name || ""), margin + 4, y + 11.5);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.8);
    doc.text(`Head of Household: ${h.head_name || ""}`, margin + 4, y + 17);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.text(`ID: #${h.member_uid || ""}`, pageW - margin - 4, y + 9.5, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text(`Page ${pageIdx + 1} of ${households.length}`, pageW - margin - 4, y + 15.5, {
      align: "right",
    });

    y += 23.5;

    const leftW = 158;
    const rightW = contentW - leftW - 4;
    const rightX = margin + leftW + 4;
    const cardH = 31;

    doc.setFillColor(248, 250, 255);
    doc.setDrawColor(219, 227, 240);
    doc.roundedRect(margin, y, leftW, cardH, 1.5, 1.5, "FD");
    doc.roundedRect(rightX, y, rightW, cardH, 1.5, 1.5, "FD");

    doc.setTextColor(67, 56, 202);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.8);
    doc.text("PRIMARY & LINEAGE DETAILS", margin + 3, y + 4.8);
    doc.text("ADDRESS DETAILS", rightX + 3, y + 4.8);

    const drawKv = (x, yy, label, val) => {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      doc.text(label.toUpperCase(), x, yy);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8.2);
      doc.setTextColor(15, 23, 42);
      doc.text(doc.splitTextToSize(String(val || "—"), 48).slice(0, 2), x, yy + 3.5);
    };

    const colW = (leftW - 6) / 3;
    drawKv(margin + 3, y + 9.5, "Gothra", h.gothra || "—");
    drawKv(margin + 3 + colW, y + 9.5, "Pravara", h.pravara || "—");
    drawKv(margin + 3 + colW * 2, y + 9.5, "Veda", h.veda || "—");
    drawKv(margin + 3, y + 20.5, "Old Upasabha", h.old_upasabha || "—");
    drawKv(margin + 3 + colW, y + 20.5, "Annual Income", h.annual_income || "—");
    drawKv(margin + 3 + colW * 2, y + 20.5, "Total Members", String(members.length));

    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.5);
    doc.setTextColor(100, 116, 139);
    doc.text("PERMANENT ADDRESS", rightX + 3, y + 9.5);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.6);
    doc.setTextColor(15, 23, 42);
    doc.text(doc.splitTextToSize(permAddr, rightW - 6).slice(0, 2), rightX + 3, y + 13);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.5);
    doc.setTextColor(100, 116, 139);
    doc.text("RESIDING ADDRESS", rightX + 3, y + 21);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.6);
    doc.setTextColor(15, 23, 42);
    doc.text(doc.splitTextToSize(currAddr, rightW - 6).slice(0, 2), rightX + 3, y + 24.5);

    y += cardH + 3.5;

    doc.setFillColor(238, 242, 255);
    doc.setDrawColor(199, 210, 254);
    doc.rect(margin, y, contentW, 6, "FD");
    doc.setTextColor(49, 46, 129);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.text(`SECONDARY DATA — DETAILS OF FAMILY MEMBERS (Total: ${members.length})`, margin + 3, y + 4.2);
    y += 6;

    const cols = [
      { key: "idx", label: "#", w: 7 },
      { key: "name", label: "Name", w: 30 },
      { key: "relation", label: "Relation", w: 18 },
      { key: "phones", label: "Mobile 1 / 2", w: 23 },
      { key: "email", label: "Email", w: 30 },
      { key: "married", label: "Mrd", w: 9 },
      { key: "spouse", label: "Spouse", w: 23 },
      { key: "illam", label: "Illam", w: 22 },
      { key: "ammath", label: "Ammath", w: 22 },
      { key: "blood", label: "Bld", w: 9 },
      { key: "dob", label: "DOB", w: 17 },
      { key: "qual", label: "Qualification", w: 22 },
      { key: "job", label: "Job", w: 22 },
      { key: "star", label: "Star", w: 14 },
      { key: "month", label: "Month", w: 13 },
    ];

    const drawTableHeader = (topY) => {
      doc.setFillColor(30, 41, 59);
      doc.rect(margin, topY, contentW, 6, "F");
      doc.setTextColor(255, 255, 255);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(6.4);
      let x = margin;
      for (const c of cols) {
        doc.text(c.label, x + 1, topY + 4.1);
        x += c.w;
      }
      return topY + 6;
    };

    y = drawTableHeader(y);

    const footerReserve = 24;
    const maxTableBottom = pageH - margin - footerReserve;

    if (!members.length) {
      doc.setDrawColor(203, 213, 225);
      doc.rect(margin, y, contentW, 7, "D");
      doc.setTextColor(100, 116, 139);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.text("No family members entered.", margin + contentW / 2, y + 4.7, { align: "center" });
      y += 7;
    } else {
      members.forEach((m, mIdx) => {
        const married = m.is_married === "Yes" ? "Yes" : "No";
        const rowData = {
          idx: String(mIdx + 1),
          name: m.name || "—",
          relation: m.relation || "—",
          phones: [m.mobile1, m.mobile2].filter(Boolean).join("\n") || "—",
          email: m.email || "—",
          married,
          spouse: married === "Yes" ? m.spouse_name || "—" : "—",
          illam: m.illam || "—",
          ammath: m.ammath || "—",
          blood: m.blood_group || "—",
          dob: m.dob || "—",
          qual: m.qualification || "—",
          job: m.job || "—",
          star: m.birth_star || "—",
          month: m.birth_month || "—",
        };

        doc.setFont("helvetica", "normal");
        doc.setFontSize(6.3);
        const wrapped = {};
        let maxLines = 1;
        for (const c of cols) {
          const lines = doc.splitTextToSize(String(rowData[c.key]), c.w - 1.8);
          wrapped[c.key] = lines;
          if (lines.length > maxLines) maxLines = lines.length;
        }
        const rowH = Math.max(5.5, maxLines * 3.1 + 2.2);

        if (y + rowH > maxTableBottom) {
          doc.addPage("a4", "landscape");
          y = drawTableHeader(margin);
        }

        if (mIdx % 2 === 1) {
          doc.setFillColor(248, 250, 252);
          doc.rect(margin, y, contentW, rowH, "F");
        }
        doc.setDrawColor(203, 213, 225);
        let x = margin;
        for (const c of cols) {
          doc.rect(x, y, c.w, rowH, "D");
          doc.setTextColor(15, 23, 42);
          doc.setFont("helvetica", c.key === "name" ? "bold" : "normal");
          doc.text(wrapped[c.key], x + 0.9, y + 3.4);
          x += c.w;
        }
        y += rowH;
      });
    }

    const notesText = String(h.notes || "").trim() || "—";
    const notesLines = doc.splitTextToSize(notesText, contentW - 6).slice(0, 3);
    const notesH = Math.max(12, notesLines.length * 3.5 + 7);
    const notesY = Math.max(y + 3, pageH - margin - 6 - notesH - 2);

    doc.setFillColor(248, 250, 255);
    doc.setDrawColor(219, 227, 240);
    doc.roundedRect(margin, notesY, contentW, notesH, 1.5, 1.5, "FD");
    doc.setTextColor(67, 56, 202);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.2);
    doc.text("NOTES", margin + 3, notesY + 4.3);
    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.8);
    doc.text(notesLines, margin + 3, notesY + 8.5);

    const footY = pageH - margin - 1.5;
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, footY - 3.5, pageW - margin, footY - 3.5);
    doc.setTextColor(100, 116, 139);
    doc.setFontSize(6.8);
    doc.text(`Generated on ${generatedOn}`, margin, footY);
    doc.text(
      `Illam Directory — ID #${h.member_uid || ""} (${h.illam_name || ""})`,
      pageW - margin,
      footY,
      { align: "right" }
    );
  });

  doc.save(filename);
  showToast(`Saved ${filename}`);
}

/* -------------------- Events & Boot -------------------- */
function bindEvents() {
  $("searchInput").addEventListener("input", (e) => {
    state.filters.q = e.target.value;
    $("clearSearchBtn").classList.toggle("hidden", !state.filters.q);
    applyFiltersAndRender();
  });

  $("clearSearchBtn").addEventListener("click", () => {
    state.filters.q = "";
    $("searchInput").value = "";
    $("clearSearchBtn").classList.add("hidden");
    applyFiltersAndRender();
  });

  $("bloodFilterPills").addEventListener("click", (e) => {
    const pill = e.target.closest(".m-blood-pill");
    if (!pill) return;
    $("bloodFilterPills")
      .querySelectorAll(".m-blood-pill")
      .forEach((p) => p.classList.remove("active"));
    pill.classList.add("active");
    state.filters.blood_group = pill.dataset.blood || "";
    applyFiltersAndRender();
  });

  $("saveAllPdfBtn").addEventListener("click", () => {
    savePdfHouseholds(state.filtered, "illam_directory.pdf");
  });

  $("printAllBtn").addEventListener("click", () => {
    printHouseholds(state.filtered);
  });

  document.addEventListener("click", (e) => {
    const phoneBtn = e.target.closest(".js-call-phone");
    if (phoneBtn) {
      e.stopPropagation();
      copyAndDialPhone(phoneBtn.dataset.phone);
      return;
    }

    const memberBtn = e.target.closest(".js-open-member");
    if (memberBtn) {
      openMemberDetails(Number(memberBtn.dataset.hid), Number(memberBtn.dataset.midx));
      return;
    }

    const householdBtn = e.target.closest(".js-open-household");
    if (householdBtn) {
      openHouseholdDetails(Number(householdBtn.dataset.hid));
      return;
    }

    const pdfOneBtn = e.target.closest(".js-pdf-one");
    if (pdfOneBtn) {
      const h = state.households.find((item) => item.id === Number(pdfOneBtn.dataset.hid));
      if (h) savePdfHouseholds([h], `illam_${h.member_uid || h.id}.pdf`);
      return;
    }

    const printOneBtn = e.target.closest(".js-print-one");
    if (printOneBtn) {
      const h = state.households.find((item) => item.id === Number(printOneBtn.dataset.hid));
      if (h) printHouseholds([h]);
      return;
    }

    if (e.target === $("memberModal")) closeModal("memberModal");
    if (e.target === $("householdModal")) closeModal("householdModal");
  });

  $("closeMemberModalBtn").addEventListener("click", () => closeModal("memberModal"));
  $("closeHouseholdModalBtn").addEventListener("click", () => closeModal("householdModal"));

  $("memberViewHouseholdBtn").addEventListener("click", () => {
    if (!state.activeHousehold) return;
    const hid = state.activeHousehold.id;
    closeModal("memberModal");
    openHouseholdDetails(hid);
  });

  $("memberPdfBtn").addEventListener("click", () => {
    if (!state.activeHousehold) return;
    savePdfHouseholds(
      [state.activeHousehold],
      `illam_${state.activeHousehold.member_uid || state.activeHousehold.id}.pdf`
    );
  });

  $("memberPrintBtn").addEventListener("click", () => {
    if (!state.activeHousehold) return;
    printHouseholds([state.activeHousehold]);
  });

  $("householdPdfBtn").addEventListener("click", () => {
    if (!state.activeHousehold) return;
    savePdfHouseholds(
      [state.activeHousehold],
      `illam_${state.activeHousehold.member_uid || state.activeHousehold.id}.pdf`
    );
  });

  $("householdPrintBtn").addEventListener("click", () => {
    if (!state.activeHousehold) return;
    printHouseholds([state.activeHousehold]);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("memberModal").classList.contains("hidden")) closeModal("memberModal");
    if (!$("householdModal").classList.contains("hidden")) closeModal("householdModal");
  });
}

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function init() {
  initTheme();
  bindEvents();
  updateDbUiState();

  if ("serviceWorker" in navigator && (location.protocol === "http:" || location.protocol === "https:")) {
    navigator.serviceWorker.register("./sw.js").then((reg) => reg.update().catch(() => {})).catch(() => {});
  }

  const buildId = String(window.ILLAM_BUILD_ID || "1");
  const buildLabel = String(window.ILLAM_BUILD_DATE || "");

  // 1. Standalone single-file mode: fixed DB embedded inside HTML
  if (typeof window.ILLAM_FIXED_DB_B64 === "string" && window.ILLAM_FIXED_DB_B64.length > 0) {
    try {
      const bytes = base64ToUint8Array(window.ILLAM_FIXED_DB_B64);
      await parseAndLoadDatabase(bytes, buildLabel, "");
      return;
    } catch (err) {
      updateDbUiState(err.message || "Failed to load embedded database.");
      return;
    }
  }

  // 2. Hosted PWA mode: check IndexedDB if buildId matches, else fetch bundled ./illam_directory.db
  const saved = await loadDbFromIdb();
  if (saved && saved.bytes && saved.buildId === buildId) {
    try {
      const bytes = saved.bytes instanceof Uint8Array ? saved.bytes : new Uint8Array(saved.bytes);
      await parseAndLoadDatabase(bytes, saved.buildLabel || buildLabel, "");
      return;
    } catch {}
  }

  try {
    const res = await fetch(`./illam_directory.db?v=${encodeURIComponent(buildId)}`, {
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(`Bundled database missing (HTTP ${res.status}).`);
    }
    const buf = await res.arrayBuffer();
    await parseAndLoadDatabase(new Uint8Array(buf), buildLabel, buildId);
  } catch (err) {
    if (saved && saved.bytes) {
      try {
        const bytes = saved.bytes instanceof Uint8Array ? saved.bytes : new Uint8Array(saved.bytes);
        await parseAndLoadDatabase(bytes, saved.buildLabel || buildLabel, "");
        return;
      } catch {}
    }
    updateDbUiState(err.message || "Could not load bundled directory database.");
  }
}

document.addEventListener("DOMContentLoaded", init);
