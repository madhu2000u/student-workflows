(() => {
  const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const WS_URL = `${wsProto}//${window.location.host}/ws/scans`;

  const connBadge = document.getElementById("connBadge");
  const mainCard = document.getElementById("mainCard");
  const historyList = document.getElementById("historyList");
  const historyCount = document.getElementById("historyCount");
  const searchForm = document.getElementById("searchForm");
  const searchInput = document.getElementById("searchInput");
  const searchResults = document.getElementById("searchResults");

  let searchDebounce = null;
  let searchMatches = [];
  let activeResultIndex = -1;
  let searchAbort = null;

  const scanIdBtn = document.getElementById("scanIdBtn");
  const scannerModal = document.getElementById("scannerModal");
  const closeScannerBtn = document.getElementById("closeScannerBtn");
  const scannerStatus = document.getElementById("scannerStatus");

  let history = [];
  let ws = null;
  let reconnectTimer = null;
  let currentEvent = null;
  let isEditing = false;
  let saveBanner = null;

  let html5QrCode = null;
  let isScanning = false;
  let handlingScan = false;

  function escapeHtml(val) {
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  function kvRow(label, value, type = "text") {
    const display = value === null || value === undefined || value === "" ? "—" : value;
    let valueHtml = escapeHtml(display);
    if (display !== "—" && type === "email") {
      valueHtml = `<a href="mailto:${encodeURIComponent(display)}">${escapeHtml(display)}</a>`;
    } else if (display !== "—" && type === "tel") {
      const telClean = String(display).replace(/\s+/g, "");
      valueHtml = `<a href="tel:${escapeHtml(telClean)}">${escapeHtml(display)}</a>`;
    }
    return `
      <div class="kv-row">
        <span class="kv-label">${escapeHtml(label)}</span>
        <span class="kv-value">${valueHtml}</span>
      </div>
    `;
  }

  function triggerFlash() {
    mainCard.classList.remove("flash");
    void mainCard.offsetWidth;
    mainCard.classList.add("flash");
  }

  function kvEditRow(label, field, value) {
    const val = value === null || value === undefined ? "" : String(value);
    return `
      <div class="kv-row">
        <label class="kv-label" for="edit_${escapeHtml(field)}">${escapeHtml(label)}</label>
        <input class="edit-input" id="edit_${escapeHtml(field)}" name="${escapeHtml(field)}" type="text" value="${escapeHtml(val)}" />
      </div>
    `;
  }

  function renderScanEvent(evt, shouldFlash = false) {
    if (!evt) return;
    currentEvent = evt;

    if (!evt.found || !evt.student) {
      isEditing = false;
      mainCard.className = "card empty-state";
      mainCard.innerHTML = `
        <div class="empty-inner">
          <div class="empty-icon">⚠</div>
          <h2>Student Not Found</h2>
          <p>No student record matched <strong>Cmp ID: ${escapeHtml(evt.cmp_id)}</strong>.</p>
          <p class="muted" style="margin-top:8px;">
            Source: ${escapeHtml(evt.source || "unknown")} • ${escapeHtml(formatTime(evt.scanned_at))}
          </p>
        </div>
      `;
      if (shouldFlash) triggerFlash();
      return;
    }

    const s = evt.student;
    const bannerHtml = saveBanner
      ? `<div class="save-banner ${escapeHtml(saveBanner.type)}">${escapeHtml(saveBanner.text)}</div>`
      : "";

    if (isEditing) {
      mainCard.className = "card";
      mainCard.innerHTML = `
        <form id="editStudentForm">
          <div class="student-header">
            <div>
              <h2>Editing: ${escapeHtml(s.student_name || s.cmp_id)}</h2>
              <div class="chips">
                <span class="chip">Cmp ID: ${escapeHtml(s.cmp_id)} (locked)</span>
              </div>
            </div>
            <div class="edit-actions">
              <button type="button" id="cancelEditBtn" class="btn-sm">Cancel</button>
              <button type="submit" id="saveEditBtn" class="btn-sm btn-save">Save to Excel</button>
            </div>
          </div>

          ${bannerHtml}

          <div class="sections-grid">
            <div class="info-panel">
              <h3>Identity &amp; Academic</h3>
              <div class="kv-list">
                ${kvEditRow("Student Name", "student_name", s.student_name)}
                ${kvEditRow("Grade / Sec", "grade_section", s.grade_section)}
                ${kvEditRow("Stream", "stream", s.stream)}
                ${kvEditRow("Role", "role", s.role)}
                ${kvEditRow("Core", "core", s.core)}
                ${kvEditRow("5th Subject", "fifth_subject", s.fifth_subject)}
                ${kvEditRow("I/L", "islamic_or_ls", s.islamic_or_ls)}
                ${kvEditRow("STS", "sts", s.sts)}
                ${kvEditRow("CBSE Pre-Reg", "cbse_pre_reg", s.cbse_pre_reg)}
                ${kvEditRow("Gems Id", "gems_id", s.gems_id)}
              </div>
            </div>

            <div class="info-panel">
              <h3>Contact Info</h3>
              <div class="kv-list">
                ${kvEditRow("Student Email", "student_email", s.student_email)}
                ${kvEditRow("Father Email", "father_email", s.father_email)}
                ${kvEditRow("Mother Email", "mother_email", s.mother_email)}
                ${kvEditRow("Father Mobile", "father_mobile", s.father_mobile)}
                ${kvEditRow("Mother Mobile", "mother_mobile", s.mother_mobile)}
                ${kvEditRow("Email Combined", "email_combined", s.email_combined)}
                ${kvEditRow("Wrong Email IDs", "wrong_email_ids", s.wrong_email_ids)}
              </div>
            </div>
          </div>
        </form>
      `;

      document.getElementById("cancelEditBtn").addEventListener("click", () => {
        isEditing = false;
        saveBanner = null;
        renderScanEvent(currentEvent, false);
      });

      document.getElementById("editStudentForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const saveBtn = document.getElementById("saveEditBtn");
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving…";

        const formData = new FormData(e.target);
        const updates = {};
        for (const [k, v] of formData.entries()) {
          updates[k] = String(v);
        }

        try {
          const res = await fetch(`/api/students/${encodeURIComponent(s.cmp_id)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(updates),
          });
          const data = await res.json();
          if (!res.ok) {
            saveBanner = { type: "err", text: data.detail || "Failed to save changes." };
            renderScanEvent(currentEvent, false);
            return;
          }

          isEditing = false;
          saveBanner = { type: "ok", text: "Saved directly to student-data.xlsx." };
          const updatedEvt = {
            event: "scan",
            cmp_id: data.cmp_id,
            found: true,
            student: data,
            source: "edited",
            scanned_at: new Date().toISOString(),
          };
          renderScanEvent(updatedEvt, true);
          setTimeout(() => {
            if (saveBanner && saveBanner.type === "ok") {
              saveBanner = null;
              if (!isEditing) renderScanEvent(currentEvent, false);
            }
          }, 3500);
        } catch (err) {
          saveBanner = { type: "err", text: err.message || "Network error while saving." };
          renderScanEvent(currentEvent, false);
        }
      });
      return;
    }

    const roleBadge = s.role ? `<span class="badge badge-role">${escapeHtml(s.role)}</span>` : "";
    const wrongEmailAlert = s.wrong_email_ids
      ? `<div class="alert"><strong>Wrong Email IDs flagged:</strong> ${escapeHtml(s.wrong_email_ids)}</div>`
      : "";

    mainCard.className = "card";
    mainCard.innerHTML = `
      <div class="student-header">
        <div>
          <h2>${escapeHtml(s.student_name || "Unnamed Student")}</h2>
          <div class="chips">
            <span class="chip">Cmp ID: ${escapeHtml(s.cmp_id)}</span>
            ${s.grade_section ? `<span class="chip">${escapeHtml(s.grade_section)}</span>` : ""}
            ${s.stream ? `<span class="chip">${escapeHtml(s.stream)}</span>` : ""}
            ${s.serial_no ? `<span class="chip">S1 #: ${escapeHtml(s.serial_no)}</span>` : ""}
            ${roleBadge}
          </div>
        </div>
        <div class="scan-meta">
          <button type="button" id="editStudentBtn" class="btn-sm">Edit</button>
          <div>${escapeHtml(evt.source || "scan")} • ${escapeHtml(formatTime(evt.scanned_at))}</div>
        </div>
      </div>

      ${bannerHtml}
      ${wrongEmailAlert}

      <div class="sections-grid">
        <div class="info-panel">
          <h3>Academic Info</h3>
          <div class="kv-list">
            ${kvRow("Core", s.core)}
            ${kvRow("5th Subject", s.fifth_subject)}
            ${kvRow("I/L", s.islamic_or_ls)}
            ${kvRow("STS", s.sts)}
            ${kvRow("CBSE Pre-Reg", s.cbse_pre_reg)}
            ${kvRow("Gems Id", s.gems_id)}
          </div>
        </div>

        <div class="info-panel">
          <h3>Contact Info</h3>
          <div class="kv-list">
            ${kvRow("Student Email", s.student_email, "email")}
            ${kvRow("Father Email", s.father_email, "email")}
            ${kvRow("Mother Email", s.mother_email, "email")}
            ${kvRow("Father Mobile", s.father_mobile, "tel")}
            ${kvRow("Mother Mobile", s.mother_mobile, "tel")}
            ${kvRow("Email Combined", s.email_combined)}
          </div>
        </div>
      </div>
    `;

    document.getElementById("editStudentBtn").addEventListener("click", () => {
      isEditing = true;
      saveBanner = null;
      renderScanEvent(currentEvent, false);
    });

    if (shouldFlash) triggerFlash();
  }

  function renderHistory() {
    historyCount.textContent = `${history.length} scan${history.length === 1 ? "" : "s"}`;
    if (history.length === 0) {
      historyList.innerHTML = `<p class="muted">No scans yet in this session.</p>`;
      return;
    }

    historyList.innerHTML = "";
    history.forEach((evt) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "history-item" + (evt.found ? "" : " not-found");
      const name = evt.found && evt.student ? evt.student.student_name : "Not found";
      btn.textContent = `${evt.cmp_id} — ${name} (${formatTime(evt.scanned_at)})`;
      btn.addEventListener("click", () => renderScanEvent(evt, false));
      historyList.appendChild(btn);
    });
  }

  function recordScanEvent(evt, shouldFlash = true) {
    if (!evt) return;
    const isDuplicateTop =
      history.length > 0 &&
      history[0].cmp_id === evt.cmp_id &&
      history[0].scanned_at === evt.scanned_at;
    if (!isDuplicateTop) {
      history.unshift(evt);
      if (history.length > 10) history = history.slice(0, 10);
      renderHistory();
    }
    renderScanEvent(evt, shouldFlash && !isDuplicateTop);
  }

  function setConnStatus(status) {
    if (status === "live") {
      connBadge.className = "badge badge-ok";
      connBadge.textContent = "Live";
    } else if (status === "connecting") {
      connBadge.className = "badge badge-warn";
      connBadge.textContent = "Connecting…";
    } else {
      connBadge.className = "badge badge-err";
      connBadge.textContent = "Reconnecting…";
    }
  }

  async function loadInitialState() {
    try {
      const res = await fetch("/api/scans/history");
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.scans) && data.scans.length > 0) {
        history = data.scans;
        renderHistory();
        renderScanEvent(history[0], false);
      }
    } catch (_) {}
  }

  function connectWebSocket() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    setConnStatus("connecting");
    ws = new WebSocket(WS_URL);

    ws.onopen = () => setConnStatus("live");

    ws.onmessage = (message) => {
      try {
        const evt = JSON.parse(message.data);
        if (evt && evt.event === "scan") {
          recordScanEvent(evt, true);
        }
      } catch (_) {}
    };

    ws.onclose = () => {
      setConnStatus("error");
      reconnectTimer = setTimeout(connectWebSocket, 2500);
    };

    ws.onerror = () => {
      try { ws.close(); } catch (_) {}
    };
  }

  async function submitScannedCode(cmpId) {
    try {
      const res = await fetch("/api/webhook/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cmp_id: cmpId,
          source: "integrated-scanner",
          scanned_at: new Date().toISOString(),
        }),
      });
      if (res.ok) {
        const evt = await res.json();
        recordScanEvent(evt, true);
      }
    } catch (_) {
      renderScanEvent(
        {
          event: "scan",
          cmp_id: cmpId,
          found: false,
          student: null,
          source: "integrated-scanner",
          scanned_at: new Date().toISOString(),
        },
        true
      );
    }
  }

  async function closeScanner() {
    scannerModal.classList.add("hidden");
    if (html5QrCode && isScanning) {
      try {
        await html5QrCode.stop();
        html5QrCode.clear();
      } catch (_) {}
    }
    isScanning = false;
    handlingScan = false;
  }

  async function openScanner() {
    scannerModal.classList.remove("hidden");
    scannerStatus.textContent = "Starting camera…";
    handlingScan = false;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      scannerStatus.textContent =
        "Camera blocked by browser (requires HTTPS or localhost).";
      return;
    }

    if (typeof Html5Qrcode === "undefined") {
      scannerStatus.textContent = "Could not load barcode scanner library.";
      return;
    }

    try {
      html5QrCode = new Html5Qrcode("reader", {
        formatsToSupport: [
          Html5QrcodeSupportedFormats.CODE_128,
          Html5QrcodeSupportedFormats.CODE_39,
          Html5QrcodeSupportedFormats.EAN_13,
          Html5QrcodeSupportedFormats.EAN_8,
          Html5QrcodeSupportedFormats.UPC_A,
          Html5QrcodeSupportedFormats.UPC_E,
          Html5QrcodeSupportedFormats.CODABAR,
          Html5QrcodeSupportedFormats.ITF,
          Html5QrcodeSupportedFormats.QR_CODE,
        ],
        verbose: false,
      });

      await html5QrCode.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 260, height: 140 } },
        async (decodedText) => {
          if (handlingScan) return;
          const cmpId = String(decodedText || "").trim();
          if (!cmpId) return;

          handlingScan = true;
          scannerStatus.textContent = `Scanned ${cmpId} — loading…`;
          await closeScanner();
          await submitScannedCode(cmpId);
        },
        () => {}
      );

      isScanning = true;
      scannerStatus.textContent = "Point camera at the student's ID barcode";
    } catch (err) {
      scannerStatus.textContent = `Camera error: ${err.message || err}`;
    }
  }

  scanIdBtn.addEventListener("click", openScanner);
  closeScannerBtn.addEventListener("click", closeScanner);
  scannerModal.addEventListener("click", (e) => {
    if (e.target === scannerModal) closeScanner();
  });

  function hideSearchResults() {
    searchResults.classList.add("hidden");
    searchResults.innerHTML = "";
    searchMatches = [];
    activeResultIndex = -1;
  }

  function selectStudent(student) {
    if (!student) return;
    const evt = {
      event: "scan",
      cmp_id: student.cmp_id,
      found: true,
      student,
      source: "manual-lookup",
      scanned_at: new Date().toISOString(),
    };
    renderScanEvent(evt, true);
    searchInput.value = "";
    hideSearchResults();
  }

  function renderSearchResults(items) {
    searchMatches = items;
    activeResultIndex = -1;
    searchResults.innerHTML = "";

    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "search-result-empty";
      empty.textContent = "No matching students found.";
      searchResults.appendChild(empty);
      searchResults.classList.remove("hidden");
      return;
    }

    items.forEach((student, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "search-result-item";
      btn.setAttribute("role", "option");

      const metaSpan = document.createElement("span");
      metaSpan.className = "search-result-meta";
      metaSpan.textContent = student.grade_section || "—";

      const nameSpan = document.createElement("span");
      nameSpan.className = "search-result-name";
      nameSpan.textContent = student.student_name || "Unnamed Student";

      btn.appendChild(metaSpan);
      btn.appendChild(nameSpan);

      btn.addEventListener("mousedown", (e) => {
        // Use mousedown so selection happens before input blur hides the menu
        e.preventDefault();
        selectStudent(student);
      });
      btn.addEventListener("mouseenter", () => {
        activeResultIndex = idx;
        updateActiveResult();
      });

      searchResults.appendChild(btn);
    });

    searchResults.classList.remove("hidden");
  }

  function updateActiveResult() {
    const items = searchResults.querySelectorAll(".search-result-item");
    items.forEach((el, idx) => {
      el.classList.toggle("active", idx === activeResultIndex);
    });
  }

  async function runLiveSearch(query) {
    if (searchAbort) {
      searchAbort.abort();
    }
    searchAbort = new AbortController();

    try {
      const res = await fetch(`/api/students?q=${encodeURIComponent(query)}`, {
        signal: searchAbort.signal,
      });
      if (!res.ok) return;
      const data = await res.json();
      const items = Array.isArray(data.students) ? data.students.slice(0, 12) : [];
      renderSearchResults(items);
    } catch (err) {
      if (err.name !== "AbortError") {
        hideSearchResults();
      }
    }
  }

  searchInput.addEventListener("input", () => {
    const query = searchInput.value.trim();
    if (searchDebounce) clearTimeout(searchDebounce);

    if (!query) {
      hideSearchResults();
      return;
    }

    searchDebounce = setTimeout(() => {
      runLiveSearch(query);
    }, 100);
  });

  searchInput.addEventListener("keydown", (e) => {
    if (searchResults.classList.contains("hidden") || !searchMatches.length) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeResultIndex = (activeResultIndex + 1) % searchMatches.length;
      updateActiveResult();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      activeResultIndex = (activeResultIndex - 1 + searchMatches.length) % searchMatches.length;
      updateActiveResult();
    } else if (e.key === "Escape") {
      hideSearchResults();
    } else if (e.key === "Enter" && activeResultIndex >= 0) {
      e.preventDefault();
      selectStudent(searchMatches[activeResultIndex]);
    }
  });

  searchInput.addEventListener("blur", () => {
    setTimeout(hideSearchResults, 120);
  });

  searchForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const query = searchInput.value.trim();
    if (!query) return;

    // If live search already has an exact Cmp ID match or single match, select it directly
    const exactId = searchMatches.find(
      (s) => String(s.cmp_id).toLowerCase() === query.toLowerCase()
    );
    if (exactId) {
      selectStudent(exactId);
      return;
    }
    if (searchMatches.length === 1) {
      selectStudent(searchMatches[0]);
      return;
    }

    try {
      const res = await fetch(`/api/students?q=${encodeURIComponent(query)}`);
      if (!res.ok) return;
      const data = await res.json();
      const items = Array.isArray(data.students) ? data.students : [];
      const exact = items.find(
        (s) => String(s.cmp_id).toLowerCase() === query.toLowerCase()
      );
      if (exact) {
        selectStudent(exact);
      } else if (items.length === 1) {
        selectStudent(items[0]);
      } else if (items.length > 1) {
        renderSearchResults(items.slice(0, 12));
      } else {
        hideSearchResults();
        renderScanEvent(
          {
            event: "scan",
            cmp_id: query,
            found: false,
            student: null,
            source: "manual-lookup",
            scanned_at: new Date().toISOString(),
          },
          true
        );
      }
    } catch (_) {
      alert("Could not reach backend server.");
    }
  });

  loadInitialState();
  connectWebSocket();
})();
