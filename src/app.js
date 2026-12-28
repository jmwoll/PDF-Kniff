/*
 * PDF-Kniff Browser Application Controller
 * Zero external network calls. Strict CSP compliant (no eval, no inline style attrs, no inline handlers).
 */
(function () {
  "use strict";

  const { PdfDocument, buildPdf } = window.PdfKniffEngine;
  const pdfjsLib = window.pdfjsLib;

  const DOC_COLORS = [
    "#4f8cff", "#2ecc71", "#f59e0b", "#ec4899", "#a855f7", "#06b6d4", "#ef4444", "#84cc16"
  ];

  const COMMENT_COLORS = [
    { name: "Yellow", hex: "#ffe066", rgb: [1.0, 0.88, 0.4] },
    { name: "Blue",   hex: "#74c0fc", rgb: [0.45, 0.75, 0.99] },
    { name: "Green",  hex: "#8ce99a", rgb: [0.55, 0.91, 0.6] },
    { name: "Pink",   hex: "#faa2c1", rgb: [0.98, 0.64, 0.76] },
    { name: "Orange", hex: "#ffc078", rgb: [1.0, 0.75, 0.47] },
  ];

  // Application State
  const state = {
    nextDocId: 1,
    nextPageUid: 1,
    nextCommentId: 1,
    docs: new Map(),        // docId -> { id, filename, size, color, engineDoc, pdfjsDoc }
    pages: [],              // [{ uid, docId, pageIndex, rotationDelta, comments: [...] }]
    selected: new Set(),    // Set<uid>
    lastSelectedUid: null,
    undoStack: [],
    redoStack: [],
    dragUid: null,
    inspector: {
      open: false,
      pageUid: null,
      viewport: null,
      draftPdfCoord: null,  // { x, y }
      editingCommentId: null,
      selectedColorIdx: 0,
    },
    renderQueue: [],
    renderingThumb: false,
  };

  // DOM References
  const el = {
    dropOverlay: document.getElementById("drop-overlay"),
    fileInput: document.getElementById("file-input"),
    btnAddFiles: document.getElementById("btn-add-files"),
    btnEmptyPick: document.getElementById("btn-empty-pick"),
    emptyDropzone: document.getElementById("empty-dropzone"),
    btnUndo: document.getElementById("btn-undo"),
    btnRedo: document.getElementById("btn-redo"),
    btnReverse: document.getElementById("btn-reverse"),
    btnClear: document.getElementById("btn-clear"),
    sourcesBar: document.getElementById("sources-bar"),
    sourcesList: document.getElementById("sources-list"),
    selectionBar: document.getElementById("selection-bar"),
    selectionCount: document.getElementById("selection-count"),
    btnSelStart: document.getElementById("btn-sel-start"),
    btnSelLeft: document.getElementById("btn-sel-left"),
    btnSelRight: document.getElementById("btn-sel-right"),
    btnSelEnd: document.getElementById("btn-sel-end"),
    btnSelRotate: document.getElementById("btn-sel-rotate"),
    btnSelDuplicate: document.getElementById("btn-sel-duplicate"),
    btnSelDelete: document.getElementById("btn-sel-delete"),
    btnSelClear: document.getElementById("btn-sel-clear"),
    emptyState: document.getElementById("empty-state"),
    pageGrid: document.getElementById("page-grid"),
    optMinify: document.getElementById("opt-minify"),
    optStripMeta: document.getElementById("opt-strip-meta"),
    exportFilename: document.getElementById("export-filename"),
    exportStats: document.getElementById("export-stats"),
    btnExport: document.getElementById("btn-export"),
    // Inspector
    inspectorModal: document.getElementById("inspector-modal"),
    inspectorBackdrop: document.getElementById("inspector-backdrop"),
    inspectorTitle: document.getElementById("inspector-title"),
    inspectorMeta: document.getElementById("inspector-meta"),
    btnInspPrev: document.getElementById("btn-insp-prev"),
    btnInspNext: document.getElementById("btn-insp-next"),
    btnInspRotate: document.getElementById("btn-insp-rotate"),
    btnInspClose: document.getElementById("btn-insp-close"),
    inspectorStage: document.getElementById("inspector-stage"),
    inspectorCanvas: document.getElementById("inspector-canvas"),
    inspectorPins: document.getElementById("inspector-pins"),
    composerHeading: document.getElementById("composer-heading"),
    composerCoord: document.getElementById("composer-coord"),
    commentType: document.getElementById("comment-type"),
    commentAuthor: document.getElementById("comment-author"),
    colorSwatches: document.getElementById("color-swatches"),
    commentText: document.getElementById("comment-text"),
    btnSaveComment: document.getElementById("btn-save-comment"),
    btnCancelEdit: document.getElementById("btn-cancel-edit"),
    commentsCount: document.getElementById("comments-count"),
    commentsList: document.getElementById("comments-list"),
    existingCommentsSection: document.getElementById("existing-comments-section"),
    existingCommentsList: document.getElementById("existing-comments-list"),
    // Security modal
    btnSecurityInfo: document.getElementById("btn-security-info"),
    securityModal: document.getElementById("security-modal"),
    securityBackdrop: document.getElementById("security-backdrop"),
    btnSecurityClose: document.getElementById("btn-security-close"),
    activeCspText: document.getElementById("active-csp-text"),
    toastContainer: document.getElementById("toast-container"),
  };

  // =========================================================================
  // Utilities
  // =========================================================================
  function formatBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function toast(msg, kind = "info") {
    const node = document.createElement("div");
    node.className = "toast" + (kind === "error" ? " toast-error" : kind === "ok" ? " toast-ok" : "");
    node.textContent = msg;
    el.toastContainer.appendChild(node);
    setTimeout(() => node.remove(), 4200);
  }

  function rgbToCss(rgb) {
    const r = Math.round((rgb[0] ?? 1) * 255);
    const g = Math.round((rgb[1] ?? 0.88) * 255);
    const b = Math.round((rgb[2] ?? 0.4) * 255);
    return `rgb(${r}, ${g}, ${b})`;
  }

  function clonePagesSnapshot() {
    return state.pages.map((p) => ({
      uid: p.uid,
      docId: p.docId,
      pageIndex: p.pageIndex,
      rotationDelta: p.rotationDelta,
      comments: p.comments.map((c) => ({ ...c, color: c.color.slice() })),
    }));
  }

  function pushUndo() {
    state.undoStack.push(clonePagesSnapshot());
    if (state.undoStack.length > 60) state.undoStack.shift();
    state.redoStack.length = 0;
    updateToolbarButtons();
  }

  function undo() {
    if (state.undoStack.length === 0) return;
    state.redoStack.push(clonePagesSnapshot());
    state.pages = state.undoStack.pop();
    pruneSelection();
    renderAll();
    if (state.inspector.open) refreshInspectorAfterMutation();
  }

  function redo() {
    if (state.redoStack.length === 0) return;
    state.undoStack.push(clonePagesSnapshot());
    state.pages = state.redoStack.pop();
    pruneSelection();
    renderAll();
    if (state.inspector.open) refreshInspectorAfterMutation();
  }

  function pruneSelection() {
    const valid = new Set(state.pages.map((p) => p.uid));
    for (const uid of Array.from(state.selected)) {
      if (!valid.has(uid)) state.selected.delete(uid);
    }
  }

  // =========================================================================
  // Loading & Concatenating PDFs
  // =========================================================================
  async function loadPdfFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) =>
      f.type === "application/pdf" || /\.pdf$/i.test(f.name)
    );
    if (files.length === 0) {
      toast("Please drop or select valid .pdf files.", "error");
      return;
    }

    let addedPagesTotal = 0;
    const prevSnapshot = state.pages.length > 0 ? clonePagesSnapshot() : null;
    let firstNewFilename = null;

    for (const file of files) {
      try {
        const arrayBuf = await file.arrayBuffer();
        const bytes = new Uint8Array(arrayBuf);
        // Copy buffer for pdf.js so pdf.js never detaches our engine's immutable buffer
        const renderCopy = bytes.slice();

        // 1. Parse with our pure-JS manipulation engine
        const engineDoc = new PdfDocument(bytes, file.name);
        await engineDoc.parse();
        if (engineDoc.pages.length === 0) {
          throw new Error(`"${file.name}" contains 0 pages.`);
        }

        // 2. Load with hardened offline pdf.js strictly for canvas rendering
        const loadingTask = pdfjsLib.getDocument({
          data: renderCopy,
          isEvalSupported: false,
          useSystemFonts: true,
          disableFontFace: false,
        });
        const pdfjsDoc = await loadingTask.promise;

        const docId = state.nextDocId++;
        const color = DOC_COLORS[(docId - 1) % DOC_COLORS.length];
        state.docs.set(docId, {
          id: docId,
          filename: file.name,
          size: bytes.length,
          color,
          engineDoc,
          pdfjsDoc,
        });

        if (!firstNewFilename) firstNewFilename = file.name;

        if (prevSnapshot !== null && addedPagesTotal === 0) {
          state.undoStack.push(prevSnapshot);
          state.redoStack.length = 0;
        } else if (prevSnapshot === null && addedPagesTotal === 0) {
          state.undoStack.push([]);
          state.redoStack.length = 0;
        }

        for (let i = 0; i < engineDoc.pages.length; i++) {
          state.pages.push({
            uid: state.nextPageUid++,
            docId,
            pageIndex: i,
            rotationDelta: 0,
            comments: [],
          });
          addedPagesTotal++;
        }
      } catch (err) {
        console.error(err);
        toast(`Failed to load "${file.name}": ${err.message || err}`, "error");
      }
    }

    if (addedPagesTotal > 0) {
      if (state.docs.size === 1 && firstNewFilename) {
        const stem = firstNewFilename.replace(/\.pdf$/i, "");
        el.exportFilename.value = `${stem}-kniff.pdf`;
      } else if (state.docs.size > 1) {
        el.exportFilename.value = "merged-kniff.pdf";
      }
      renderAll();
      toast(`Appended ${addedPagesTotal} page${addedPagesTotal === 1 ? "" : "s"}`, "ok");
    }
  }

  // =========================================================================
  // Rendering Workspace & Thumbnails
  // =========================================================================
  function getActiveSourceDocs() {
    const usedIds = new Set(state.pages.map((p) => p.docId));
    return Array.from(state.docs.values()).filter((d) => usedIds.has(d.id));
  }

  function updateToolbarButtons() {
    const hasPages = state.pages.length > 0;
    el.btnUndo.disabled = state.undoStack.length === 0;
    el.btnRedo.disabled = state.redoStack.length === 0;
    el.btnReverse.disabled = state.pages.length < 2;
    el.btnClear.disabled = !hasPages;
    el.btnExport.disabled = !hasPages;

    const selCount = state.selected.size;
    el.selectionBar.classList.toggle("hidden", selCount === 0);
    el.selectionCount.textContent = `${selCount} page${selCount === 1 ? "" : "s"} selected`;
  }

  function updateStatsIdle() {
    if (state.pages.length === 0) {
      el.exportStats.textContent = "No pages loaded";
      return;
    }
    const activeDocs = getActiveSourceDocs();
    const totalInput = activeDocs.reduce((acc, d) => acc + d.size, 0);
    const totalComments = state.pages.reduce((acc, p) => acc + p.comments.length, 0);
    const commentPart = totalComments > 0 ? ` · ${totalComments} comment${totalComments === 1 ? "" : "s"}` : "";
    el.exportStats.textContent = `${state.pages.length} page${state.pages.length === 1 ? "" : "s"} from ${activeDocs.length} PDF${activeDocs.length === 1 ? "" : "s"} (${formatBytes(totalInput)} input${commentPart})`;
  }

  function renderSourcesBar() {
    const activeDocs = getActiveSourceDocs();
    el.sourcesBar.classList.toggle("hidden", activeDocs.length === 0);
    el.sourcesList.textContent = "";
    for (const d of activeDocs) {
      const count = state.pages.filter((p) => p.docId === d.id).length;
      const chip = document.createElement("div");
      chip.className = "source-chip";

      const dot = document.createElement("span");
      dot.className = "source-dot";
      dot.style.backgroundColor = d.color;

      const name = document.createElement("span");
      name.textContent = d.filename;

      const meta = document.createElement("span");
      meta.className = "source-meta";
      meta.textContent = `${count}p · ${formatBytes(d.size)}`;

      chip.append(dot, name, meta);
      el.sourcesList.appendChild(chip);
    }
  }

  function enqueueThumbRender(canvas, page) {
    state.renderQueue.push({ canvas, page });
    if (!state.renderingThumb) processThumbQueue();
  }

  async function processThumbQueue() {
    state.renderingThumb = true;
    while (state.renderQueue.length > 0) {
      const job = state.renderQueue.shift();
      if (!job.canvas.isConnected) continue;
      const doc = state.docs.get(job.page.docId);
      if (!doc) continue;
      try {
        const pdfPage = await doc.pdfjsDoc.getPage(job.page.pageIndex + 1);
        const totalRot = (((pdfPage.rotate || 0) + (job.page.rotationDelta || 0)) % 360 + 360) % 360;
        const baseVp = pdfPage.getViewport({ scale: 1, rotation: totalRot });
        const maxW = 190;
        const maxH = 215;
        const scale = Math.min(maxW / baseVp.width, maxH / baseVp.height);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const vp = pdfPage.getViewport({ scale: scale * dpr, rotation: totalRot });

        job.canvas.width = Math.max(1, Math.floor(vp.width));
        job.canvas.height = Math.max(1, Math.floor(vp.height));
        job.canvas.style.width = `${Math.round(vp.width / dpr)}px`;
        job.canvas.style.height = `${Math.round(vp.height / dpr)}px`;

        const ctx = job.canvas.getContext("2d", { alpha: false });
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, job.canvas.width, job.canvas.height);
        await pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;
      } catch (err) {
        console.warn("Thumbnail render error:", err);
      }
      // Yield briefly to keep scrolling and drag interactions smooth
      await new Promise((r) => requestAnimationFrame(r));
    }
    state.renderingThumb = false;
  }

  function renderGrid() {
    const hasPages = state.pages.length > 0;
    el.emptyState.classList.toggle("hidden", hasPages);
    el.pageGrid.classList.toggle("hidden", !hasPages);
    state.renderQueue.length = 0;
    el.pageGrid.textContent = "";

    state.pages.forEach((page, idx) => {
      const doc = state.docs.get(page.docId);
      if (!doc) return;
      const srcPage = doc.engineDoc.pages[page.pageIndex];
      const existingCount = srcPage ? srcPage.existingComments.length : 0;
      const totalComments = page.comments.length + existingCount;

      const card = document.createElement("div");
      card.className = "page-card" + (state.selected.has(page.uid) ? " selected" : "");
      card.draggable = true;
      card.dataset.uid = String(page.uid);

      // Selection click handler
      card.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        handleCardSelect(page.uid, e);
      });
      card.addEventListener("dblclick", (e) => {
        if (e.target.closest("button")) return;
        openInspector(page.uid);
      });

      // Drag-and-drop reordering
      card.addEventListener("dragstart", (e) => {
        state.dragUid = page.uid;
        card.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(page.uid));
      });
      card.addEventListener("dragend", () => {
        state.dragUid = null;
        card.classList.remove("dragging");
        clearDragIndicators();
      });
      card.addEventListener("dragover", (e) => {
        if (state.dragUid === null || state.dragUid === page.uid) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const rect = card.getBoundingClientRect();
        const isLeft = (e.clientX - rect.left) < rect.width / 2;
        clearDragIndicators();
        card.classList.add(isLeft ? "drag-over-left" : "drag-over-right");
      });
      card.addEventListener("dragleave", () => {
        card.classList.remove("drag-over-left", "drag-over-right");
      });
      card.addEventListener("drop", (e) => {
        if (state.dragUid === null) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = card.getBoundingClientRect();
        const insertBefore = (e.clientX - rect.left) < rect.width / 2;
        reorderDraggedTo(page.uid, insertBefore);
        clearDragIndicators();
      });

      // Thumbnail
      const thumbWrap = document.createElement("div");
      thumbWrap.className = "card-thumb-wrap";
      const canvas = document.createElement("canvas");
      thumbWrap.appendChild(canvas);

      const orderBadge = document.createElement("span");
      orderBadge.className = "card-order-badge";
      orderBadge.textContent = String(idx + 1);
      thumbWrap.appendChild(orderBadge);

      if (totalComments > 0) {
        const cBadge = document.createElement("span");
        cBadge.className = "card-comment-badge";
        cBadge.textContent = `${totalComments} note${totalComments === 1 ? "" : "s"}`;
        thumbWrap.appendChild(cBadge);
      }

      // Footer
      const footer = document.createElement("div");
      footer.className = "card-footer";

      const srcRow = document.createElement("div");
      srcRow.className = "card-source-row";
      const dot = document.createElement("span");
      dot.className = "source-dot";
      dot.style.backgroundColor = doc.color;
      const srcName = document.createElement("span");
      srcName.className = "card-source-name";
      srcName.textContent = `${doc.filename} · p.${page.pageIndex + 1}`;
      srcRow.title = `${doc.filename} (original page ${page.pageIndex + 1})`;
      srcRow.append(dot, srcName);

      const actions = document.createElement("div");
      actions.className = "card-actions";

      const btnComment = document.createElement("button");
      btnComment.type = "button";
      btnComment.className = "icon-btn icon-btn-comment";
      btnComment.textContent = totalComments > 0 ? `Comments (${totalComments})` : "Comment";
      btnComment.addEventListener("click", () => openInspector(page.uid));

      const btnRot = document.createElement("button");
      btnRot.type = "button";
      btnRot.className = "icon-btn";
      btnRot.title = "Rotate 90° clockwise";
      btnRot.textContent = "↻";
      btnRot.addEventListener("click", () => {
        pushUndo();
        page.rotationDelta = (page.rotationDelta + 90) % 360;
        renderAll();
      });

      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "icon-btn icon-btn-danger";
      btnDel.title = "Delete page";
      btnDel.textContent = "✕";
      btnDel.addEventListener("click", () => {
        pushUndo();
        state.pages = state.pages.filter((p) => p.uid !== page.uid);
        state.selected.delete(page.uid);
        renderAll();
      });

      actions.append(btnComment, btnRot, btnDel);
      footer.append(srcRow, actions);
      card.append(thumbWrap, footer);
      el.pageGrid.appendChild(card);

      enqueueThumbRender(canvas, page);
    });
  }

  function clearDragIndicators() {
    el.pageGrid.querySelectorAll(".drag-over-left, .drag-over-right").forEach((n) => {
      n.classList.remove("drag-over-left", "drag-over-right");
    });
  }

  function handleCardSelect(uid, event) {
    if (event.shiftKey && state.lastSelectedUid !== null) {
      const i1 = state.pages.findIndex((p) => p.uid === state.lastSelectedUid);
      const i2 = state.pages.findIndex((p) => p.uid === uid);
      if (i1 >= 0 && i2 >= 0) {
        const [lo, hi] = i1 < i2 ? [i1, i2] : [i2, i1];
        for (let i = lo; i <= hi; i++) state.selected.add(state.pages[i].uid);
      }
    } else if (event.metaKey || event.ctrlKey) {
      if (state.selected.has(uid)) state.selected.delete(uid);
      else state.selected.add(uid);
      state.lastSelectedUid = uid;
    } else {
      if (state.selected.size === 1 && state.selected.has(uid)) {
        state.selected.clear();
        state.lastSelectedUid = null;
      } else {
        state.selected.clear();
        state.selected.add(uid);
        state.lastSelectedUid = uid;
      }
    }
    updateSelectionVisuals();
  }

  function updateSelectionVisuals() {
    el.pageGrid.querySelectorAll(".page-card").forEach((card) => {
      const uid = Number(card.dataset.uid);
      card.classList.toggle("selected", state.selected.has(uid));
    });
    updateToolbarButtons();
  }

  function reorderDraggedTo(targetUid, insertBefore) {
    const movingUids = state.selected.has(state.dragUid)
      ? new Set(state.selected)
      : new Set([state.dragUid]);
    if (movingUids.has(targetUid)) return;

    pushUndo();
    const moving = state.pages.filter((p) => movingUids.has(p.uid));
    const remaining = state.pages.filter((p) => !movingUids.has(p.uid));
    let targetIdx = remaining.findIndex((p) => p.uid === targetUid);
    if (targetIdx < 0) return;
    if (!insertBefore) targetIdx++;
    remaining.splice(targetIdx, 0, ...moving);
    state.pages = remaining;
    renderAll();
  }

  function moveSelected(mode) {
    if (state.selected.size === 0) return;
    pushUndo();
    if (mode === "start" || mode === "end") {
      const moving = state.pages.filter((p) => state.selected.has(p.uid));
      const rest = state.pages.filter((p) => !state.selected.has(p.uid));
      state.pages = mode === "start" ? [...moving, ...rest] : [...rest, ...moving];
    } else if (mode === "left") {
      for (let i = 1; i < state.pages.length; i++) {
        if (state.selected.has(state.pages[i].uid) && !state.selected.has(state.pages[i - 1].uid)) {
          [state.pages[i - 1], state.pages[i]] = [state.pages[i], state.pages[i - 1]];
        }
      }
    } else if (mode === "right") {
      for (let i = state.pages.length - 2; i >= 0; i--) {
        if (state.selected.has(state.pages[i].uid) && !state.selected.has(state.pages[i + 1].uid)) {
          [state.pages[i], state.pages[i + 1]] = [state.pages[i + 1], state.pages[i]];
        }
      }
    }
    renderAll();
  }

  function renderAll() {
    renderSourcesBar();
    renderGrid();
    updateToolbarButtons();
    updateStatsIdle();
  }

  // =========================================================================
  // Page & Comment Inspector Modal
  // =========================================================================
  function buildColorSwatches() {
    el.colorSwatches.textContent = "";
    COMMENT_COLORS.forEach((c, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "swatch" + (idx === state.inspector.selectedColorIdx ? " active" : "");
      btn.title = c.name;
      btn.style.backgroundColor = c.hex;
      btn.addEventListener("click", () => {
        state.inspector.selectedColorIdx = idx;
        buildColorSwatches();
      });
      el.colorSwatches.appendChild(btn);
    });
  }

  async function openInspector(pageUid) {
    const idx = state.pages.findIndex((p) => p.uid === pageUid);
    if (idx < 0) return;
    state.inspector.open = true;
    state.inspector.pageUid = pageUid;
    state.inspector.editingCommentId = null;
    state.inspector.draftPdfCoord = null;
    el.commentText.value = "";
    el.btnSaveComment.textContent = "Add Comment";
    el.btnCancelEdit.classList.add("hidden");
    el.composerHeading.textContent = "Add Comment";
    el.inspectorModal.classList.remove("hidden");
    buildColorSwatches();
    await renderInspectorPage();
  }

  function closeInspector() {
    state.inspector.open = false;
    state.inspector.pageUid = null;
    el.inspectorModal.classList.add("hidden");
    renderAll();
  }

  function refreshInspectorAfterMutation() {
    const page = state.pages.find((p) => p.uid === state.inspector.pageUid);
    if (!page) {
      closeInspector();
      return;
    }
    renderInspectorPage();
  }

  async function renderInspectorPage() {
    const idx = state.pages.findIndex((p) => p.uid === state.inspector.pageUid);
    if (idx < 0) return;
    const page = state.pages[idx];
    const doc = state.docs.get(page.docId);
    if (!doc) return;
    const srcPage = doc.engineDoc.pages[page.pageIndex];

    el.inspectorTitle.textContent = `Page ${idx + 1} of ${state.pages.length}`;
    el.inspectorMeta.textContent = `${doc.filename} (original p.${page.pageIndex + 1})`;
    el.btnInspPrev.disabled = idx === 0;
    el.btnInspNext.disabled = idx === state.pages.length - 1;

    const pdfPage = await doc.pdfjsDoc.getPage(page.pageIndex + 1);
    const totalRot = (((pdfPage.rotate || 0) + (page.rotationDelta || 0)) % 360 + 360) % 360;
    const baseVp = pdfPage.getViewport({ scale: 1, rotation: totalRot });
    const targetW = Math.min(720, Math.max(360, window.innerWidth - 430));
    const scale = Math.min(targetW / baseVp.width, 760 / baseVp.height, 2.0);
    const cssVp = pdfPage.getViewport({ scale, rotation: totalRot });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const renderVp = pdfPage.getViewport({ scale: scale * dpr, rotation: totalRot });

    state.inspector.viewport = cssVp;
    el.inspectorCanvas.width = Math.max(1, Math.floor(renderVp.width));
    el.inspectorCanvas.height = Math.max(1, Math.floor(renderVp.height));
    el.inspectorCanvas.style.width = `${Math.round(cssVp.width)}px`;
    el.inspectorCanvas.style.height = `${Math.round(cssVp.height)}px`;

    const ctx = el.inspectorCanvas.getContext("2d", { alpha: false });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, el.inspectorCanvas.width, el.inspectorCanvas.height);
    await pdfPage.render({ canvasContext: ctx, viewport: renderVp }).promise;

    if (!state.inspector.draftPdfCoord) {
      const [cx1, cy1, cx2, cy2] = srcPage.cropBox;
      state.inspector.draftPdfCoord = {
        x: Math.min(cx1, cx2) + 48,
        y: Math.max(cy1, cy2) - 48,
      };
    }

    updateCoordLabel();
    renderInspectorPins(page, srcPage);
    renderInspectorCommentsList(page, srcPage);
  }

  function updateCoordLabel() {
    const c = state.inspector.draftPdfCoord;
    if (!c) {
      el.composerCoord.textContent = "Click on the page to choose position";
    } else {
      el.composerCoord.textContent = `PDF Position: x=${c.x.toFixed(1)}, y=${c.y.toFixed(1)} pt`;
    }
  }

  function renderInspectorPins(page, srcPage) {
    const vp = state.inspector.viewport;
    el.inspectorPins.textContent = "";
    if (!vp) return;

    // Existing PDF comments (read-only indicators)
    for (const ex of srcPage.existingComments) {
      const [x1, , , y2] = ex.rect;
      const [vx, vy] = vp.convertToViewportPoint(x1, y2);
      const pin = document.createElement("div");
      pin.className = "pin-marker pin-existing";
      pin.style.left = `${vx}px`;
      pin.style.top = `${vy}px`;
      pin.style.backgroundColor = rgbToCss(ex.color);
      pin.textContent = "i";
      pin.title = `[Existing] ${ex.author ? ex.author + ": " : ""}${ex.text}`;
      el.inspectorPins.appendChild(pin);
    }

    // User-added comments
    page.comments.forEach((c, idx) => {
      const [vx, vy] = vp.convertToViewportPoint(c.x, c.y);
      if (c.subtype === "FreeText") {
        const box = document.createElement("div");
        box.className = "pin-freetext";
        box.style.left = `${vx}px`;
        box.style.top = `${vy}px`;
        box.style.backgroundColor = rgbToCss(c.color);
        box.textContent = c.text;
        box.title = "Click to edit comment";
        box.addEventListener("click", (e) => {
          e.stopPropagation();
          startEditingComment(c);
        });
        el.inspectorPins.appendChild(box);
      } else {
        const pin = document.createElement("div");
        pin.className = "pin-marker";
        pin.style.left = `${vx}px`;
        pin.style.top = `${vy}px`;
        pin.style.backgroundColor = rgbToCss(c.color);
        pin.textContent = String(idx + 1);
        pin.title = `${c.author}: ${c.text} (click to edit)`;
        pin.addEventListener("click", (e) => {
          e.stopPropagation();
          startEditingComment(c);
        });
        el.inspectorPins.appendChild(pin);
      }
    });

    // Draft placement pin
    if (state.inspector.draftPdfCoord) {
      const [vx, vy] = vp.convertToViewportPoint(
        state.inspector.draftPdfCoord.x,
        state.inspector.draftPdfCoord.y
      );
      const draft = document.createElement("div");
      draft.className = "pin-marker pin-draft";
      draft.style.left = `${vx}px`;
      draft.style.top = `${vy}px`;
      draft.style.backgroundColor = COMMENT_COLORS[state.inspector.selectedColorIdx].hex;
      draft.textContent = "+";
      el.inspectorPins.appendChild(draft);
    }
  }

  function startEditingComment(comment) {
    state.inspector.editingCommentId = comment.id;
    state.inspector.draftPdfCoord = { x: comment.x, y: comment.y };
    el.commentType.value = comment.subtype || "Text";
    el.commentAuthor.value = comment.author || "PDF-Kniff";
    el.commentText.value = comment.text || "";
    // Match closest swatch
    let bestIdx = 0;
    let bestDist = Infinity;
    COMMENT_COLORS.forEach((sw, i) => {
      const d = Math.hypot(sw.rgb[0] - comment.color[0], sw.rgb[1] - comment.color[1], sw.rgb[2] - comment.color[2]);
      if (d < bestDist) { bestDist = d; bestIdx = i; }
    });
    state.inspector.selectedColorIdx = bestIdx;
    buildColorSwatches();
    el.composerHeading.textContent = "Edit Comment";
    el.btnSaveComment.textContent = "Update Comment";
    el.btnCancelEdit.classList.remove("hidden");
    updateCoordLabel();
    const page = state.pages.find((p) => p.uid === state.inspector.pageUid);
    if (page) {
      const doc = state.docs.get(page.docId);
      renderInspectorPins(page, doc.engineDoc.pages[page.pageIndex]);
    }
    el.commentText.focus();
  }

  function cancelEditingComment() {
    state.inspector.editingCommentId = null;
    el.commentText.value = "";
    el.composerHeading.textContent = "Add Comment";
    el.btnSaveComment.textContent = "Add Comment";
    el.btnCancelEdit.classList.add("hidden");
  }

  function renderInspectorCommentsList(page, srcPage) {
    el.commentsCount.textContent = String(page.comments.length);
    el.commentsList.textContent = "";
    if (page.comments.length === 0) {
      const empty = document.createElement("div");
      empty.className = "comments-empty";
      empty.textContent = "No comments added to this page yet. Click on the page preview and write a note above.";
      el.commentsList.appendChild(empty);
    } else {
      page.comments.forEach((c, idx) => {
        const item = document.createElement("div");
        item.className = "comment-item";

        const head = document.createElement("div");
        head.className = "comment-item-head";

        const badge = document.createElement("span");
        badge.className = "comment-item-badge";
        const dot = document.createElement("span");
        dot.className = "comment-color-dot";
        dot.style.backgroundColor = rgbToCss(c.color);
        const label = document.createElement("span");
        label.textContent = `#${idx + 1} · ${c.subtype === "FreeText" ? "Text Box" : "Sticky Note"} · ${c.author}`;
        badge.append(dot, label);

        const pos = document.createElement("span");
        pos.textContent = `(${Math.round(c.x)}, ${Math.round(c.y)})`;
        head.append(badge, pos);

        const body = document.createElement("div");
        body.className = "comment-item-text";
        body.textContent = c.text;

        const actions = document.createElement("div");
        actions.className = "comment-item-actions";

        const btnEdit = document.createElement("button");
        btnEdit.type = "button";
        btnEdit.className = "icon-btn";
        btnEdit.textContent = "Edit";
        btnEdit.addEventListener("click", () => startEditingComment(c));

        const btnDel = document.createElement("button");
        btnDel.type = "button";
        btnDel.className = "icon-btn icon-btn-danger";
        btnDel.textContent = "Delete";
        btnDel.addEventListener("click", () => {
          pushUndo();
          page.comments = page.comments.filter((x) => x.id !== c.id);
          if (state.inspector.editingCommentId === c.id) cancelEditingComment();
          renderInspectorPins(page, srcPage);
          renderInspectorCommentsList(page, srcPage);
        });

        actions.append(btnEdit, btnDel);
        item.append(head, body, actions);
        el.commentsList.appendChild(item);
      });
    }

    // Existing comments in original PDF
    el.existingCommentsSection.classList.toggle("hidden", srcPage.existingComments.length === 0);
    el.existingCommentsList.textContent = "";
    for (const ex of srcPage.existingComments) {
      const item = document.createElement("div");
      item.className = "comment-item";
      const head = document.createElement("div");
      head.className = "comment-item-head";
      head.textContent = `${ex.subtype}${ex.author ? " · " + ex.author : ""} (preserved from source)`;
      const body = document.createElement("div");
      body.className = "comment-item-text";
      body.textContent = ex.text || "(empty)";
      item.append(head, body);
      el.existingCommentsList.appendChild(item);
    }
  }

  function saveCommentFromComposer() {
    const page = state.pages.find((p) => p.uid === state.inspector.pageUid);
    if (!page) return;
    const text = el.commentText.value.trim();
    if (!text) {
      toast("Please enter comment text first.", "error");
      el.commentText.focus();
      return;
    }
    const coord = state.inspector.draftPdfCoord || { x: 48, y: 720 };
    const color = COMMENT_COLORS[state.inspector.selectedColorIdx].rgb.slice();
    const author = el.commentAuthor.value.trim() || "PDF-Kniff";
    const subtype = el.commentType.value === "FreeText" ? "FreeText" : "Text";

    pushUndo();
    if (state.inspector.editingCommentId !== null) {
      const existing = page.comments.find((c) => c.id === state.inspector.editingCommentId);
      if (existing) {
        existing.text = text;
        existing.author = author;
        existing.subtype = subtype;
        existing.color = color;
        existing.x = coord.x;
        existing.y = coord.y;
      }
      cancelEditingComment();
    } else {
      page.comments.push({
        id: state.nextCommentId++,
        subtype,
        x: coord.x,
        y: coord.y,
        text,
        author,
        color,
        createdAt: Date.now(),
      });
      el.commentText.value = "";
    }

    const doc = state.docs.get(page.docId);
    const srcPage = doc.engineDoc.pages[page.pageIndex];
    renderInspectorPins(page, srcPage);
    renderInspectorCommentsList(page, srcPage);
    updateStatsIdle();
  }

  // =========================================================================
  // Export & Minify
  // =========================================================================
  async function exportCurrentPdf() {
    if (state.pages.length === 0) return;
    el.btnExport.disabled = true;
    el.btnExport.textContent = "Exporting...";

    try {
      const engineDocsById = new Map();
      for (const [id, d] of state.docs) engineDocsById.set(id, d.engineDoc);

      const pageSpecs = state.pages.map((p) => ({
        docId: p.docId,
        pageIndex: p.pageIndex,
        rotationDelta: p.rotationDelta,
        comments: p.comments,
      }));

      const minify = el.optMinify.checked;
      const stripMetadata = el.optStripMeta.checked;

      const { bytes, stats } = await buildPdf(engineDocsById, pageSpecs, {
        minify,
        useObjectStreams: minify,
        dedupStreams: minify,
        recompressStreams: minify,
        stripMetadata,
      });

      const activeDocs = getActiveSourceDocs();
      const inputTotal = activeDocs.reduce((acc, d) => acc + d.size, 0);
      const diffPct = inputTotal > 0 ? ((bytes.length - inputTotal) / inputTotal) * 100 : 0;
      const pctLabel = diffPct <= 0 ? `${diffPct.toFixed(1)}%` : `+${diffPct.toFixed(1)}%`;

      const details = [];
      if (stats.streamsDeduplicated > 0) details.push(`${stats.streamsDeduplicated} dup streams merged`);
      if (stats.streamsRecompressed > 0) details.push(`${stats.streamsRecompressed} streams compressed`);
      const detailStr = details.length > 0 ? ` · ${details.join(", ")}` : "";

      el.exportStats.textContent = "";
      const strong = document.createElement("strong");
      strong.textContent = `Exported ${formatBytes(bytes.length)}`;
      el.exportStats.append(
        strong,
        document.createTextNode(` (input ${formatBytes(inputTotal)}, ${pctLabel}${detailStr})`)
      );

      let outName = (el.exportFilename.value || "pdf-kniff-output.pdf").trim();
      if (!/\.pdf$/i.test(outName)) outName += ".pdf";

      const blob = new Blob([bytes], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = outName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);

      toast(`Downloaded "${outName}" (${formatBytes(bytes.length)})`, "ok");
    } catch (err) {
      console.error(err);
      toast(`Export failed: ${err.message || err}`, "error");
    } finally {
      el.btnExport.textContent = "Export PDF";
      el.btnExport.disabled = state.pages.length === 0;
    }
  }

  // =========================================================================
  // Event Wiring
  // =========================================================================
  function wireEvents() {
    el.btnAddFiles.addEventListener("click", () => el.fileInput.click());
    el.btnEmptyPick.addEventListener("click", (e) => {
      e.stopPropagation();
      el.fileInput.click();
    });
    el.emptyDropzone.addEventListener("click", () => el.fileInput.click());
    el.emptyDropzone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        el.fileInput.click();
      }
    });

    el.fileInput.addEventListener("change", () => {
      if (el.fileInput.files && el.fileInput.files.length > 0) {
        loadPdfFiles(el.fileInput.files);
        el.fileInput.value = "";
      }
    });

    // Global file drag-and-drop (distinct from internal card drag-and-drop)
    let dragDepth = 0;
    window.addEventListener("dragenter", (e) => {
      if (state.dragUid !== null) return;
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
        dragDepth++;
        el.dropOverlay.classList.remove("hidden");
      }
    });
    window.addEventListener("dragover", (e) => {
      if (state.dragUid !== null) return;
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }
    });
    window.addEventListener("dragleave", () => {
      if (state.dragUid !== null) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) el.dropOverlay.classList.add("hidden");
    });
    window.addEventListener("drop", (e) => {
      if (state.dragUid !== null) return;
      dragDepth = 0;
      el.dropOverlay.classList.add("hidden");
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        loadPdfFiles(e.dataTransfer.files);
      }
    });

    // Toolbar actions
    el.btnUndo.addEventListener("click", undo);
    el.btnRedo.addEventListener("click", redo);
    el.btnReverse.addEventListener("click", () => {
      if (state.pages.length < 2) return;
      pushUndo();
      state.pages.reverse();
      renderAll();
    });
    el.btnClear.addEventListener("click", () => {
      if (state.pages.length === 0) return;
      pushUndo();
      state.pages = [];
      state.selected.clear();
      renderAll();
    });

    // Selection actions
    el.btnSelStart.addEventListener("click", () => moveSelected("start"));
    el.btnSelLeft.addEventListener("click", () => moveSelected("left"));
    el.btnSelRight.addEventListener("click", () => moveSelected("right"));
    el.btnSelEnd.addEventListener("click", () => moveSelected("end"));
    el.btnSelRotate.addEventListener("click", () => {
      if (state.selected.size === 0) return;
      pushUndo();
      for (const p of state.pages) {
        if (state.selected.has(p.uid)) p.rotationDelta = (p.rotationDelta + 90) % 360;
      }
      renderAll();
    });
    el.btnSelDuplicate.addEventListener("click", () => {
      if (state.selected.size === 0) return;
      pushUndo();
      const next = [];
      for (const p of state.pages) {
        next.push(p);
        if (state.selected.has(p.uid)) {
          next.push({
            uid: state.nextPageUid++,
            docId: p.docId,
            pageIndex: p.pageIndex,
            rotationDelta: p.rotationDelta,
            comments: p.comments.map((c) => ({ ...c, id: state.nextCommentId++, color: c.color.slice() })),
          });
        }
      }
      state.pages = next;
      renderAll();
    });
    el.btnSelDelete.addEventListener("click", () => {
      if (state.selected.size === 0) return;
      pushUndo();
      state.pages = state.pages.filter((p) => !state.selected.has(p.uid));
      state.selected.clear();
      renderAll();
    });
    el.btnSelClear.addEventListener("click", () => {
      state.selected.clear();
      updateSelectionVisuals();
    });

    // Export
    el.btnExport.addEventListener("click", exportCurrentPdf);

    // Inspector events
    el.inspectorBackdrop.addEventListener("click", closeInspector);
    el.btnInspClose.addEventListener("click", closeInspector);
    el.btnInspPrev.addEventListener("click", () => {
      const idx = state.pages.findIndex((p) => p.uid === state.inspector.pageUid);
      if (idx > 0) openInspector(state.pages[idx - 1].uid);
    });
    el.btnInspNext.addEventListener("click", () => {
      const idx = state.pages.findIndex((p) => p.uid === state.inspector.pageUid);
      if (idx >= 0 && idx < state.pages.length - 1) openInspector(state.pages[idx + 1].uid);
    });
    el.btnInspRotate.addEventListener("click", () => {
      const page = state.pages.find((p) => p.uid === state.inspector.pageUid);
      if (!page) return;
      pushUndo();
      page.rotationDelta = (page.rotationDelta + 90) % 360;
      renderInspectorPage();
    });
    el.inspectorStage.addEventListener("click", (e) => {
      if (!state.inspector.viewport) return;
      const rect = el.inspectorCanvas.getBoundingClientRect();
      const vx = e.clientX - rect.left;
      const vy = e.clientY - rect.top;
      const [px, py] = state.inspector.viewport.convertToPdfPoint(vx, vy);
      state.inspector.draftPdfCoord = { x: px, y: py };
      updateCoordLabel();
      const page = state.pages.find((p) => p.uid === state.inspector.pageUid);
      if (page) {
        const doc = state.docs.get(page.docId);
        renderInspectorPins(page, doc.engineDoc.pages[page.pageIndex]);
      }
      el.commentText.focus();
    });
    el.btnSaveComment.addEventListener("click", saveCommentFromComposer);
    el.btnCancelEdit.addEventListener("click", cancelEditingComment);

    // Security modal
    el.btnSecurityInfo.addEventListener("click", () => {
      const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
      el.activeCspText.textContent = meta ? meta.getAttribute("content") : "(not set)";
      el.securityModal.classList.remove("hidden");
    });
    el.securityBackdrop.addEventListener("click", () => el.securityModal.classList.add("hidden"));
    el.btnSecurityClose.addEventListener("click", () => el.securityModal.classList.add("hidden"));

    // Keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!el.securityModal.classList.contains("hidden")) {
          el.securityModal.classList.add("hidden");
          return;
        }
        if (state.inspector.open) {
          closeInspector();
          return;
        }
      }
      const inInput = e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT");
      if ((e.metaKey || e.ctrlKey) && !inInput) {
        if (e.key.toLowerCase() === "z") {
          e.preventDefault();
          if (e.shiftKey) redo();
          else undo();
        } else if (e.key.toLowerCase() === "a" && state.pages.length > 0 && !state.inspector.open) {
          e.preventDefault();
          for (const p of state.pages) state.selected.add(p.uid);
          updateSelectionVisuals();
        }
      } else if ((e.key === "Delete" || e.key === "Backspace") && !inInput && !state.inspector.open && state.selected.size > 0) {
        e.preventDefault();
        pushUndo();
        state.pages = state.pages.filter((p) => !state.selected.has(p.uid));
        state.selected.clear();
        renderAll();
      }
    });
  }

  // Expose tiny read-only debug hook for E2E verification (no side effects)
  window.__PDF_KNIFF_APP__ = {
    getStateSummary: () => ({
      docCount: state.docs.size,
      pageCount: state.pages.length,
      totalComments: state.pages.reduce((a, p) => a + p.comments.length, 0),
    }),
    loadPdfFiles,
    exportCurrentPdf,
  };

  wireEvents();
  updateToolbarButtons();
})();
