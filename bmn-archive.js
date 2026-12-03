(() => {
  const webAppUrl = 'https://script.google.com/macros/s/AKfycbyrZbYtNwk5OhDNA958y9WmbKKjxiipkYIozwLeIO1DTAilEfxNkoOpG7SEujEQI3Z-/exec';
  const archiveTypes = {
    'bmn:loan-saved': { type: 'form', previewId: 'loanPreview', mode: 'printing-loan', label: 'Formulir Peminjaman' },
    'bmn:extension-saved': { type: 'form', previewId: 'extensionPreview', mode: 'printing-extension', label: 'Formulir Perpanjangan' },
    'bmn:return-saved': { type: 'form', previewId: 'returnPreview', mode: 'printing-return', label: 'Formulir Pengembalian' },
    'bmn:bast-saved': { type: 'bast', previewId: 'documentPreview', mode: 'printing-bast', label: 'Berita Acara' }
  };
  const pendingSaves = new Map();

  function makeInlineImage(sourceImage) {
    if (!sourceImage || !sourceImage.getAttribute('src')) return '';
    const source = sourceImage.getAttribute('src');
    if (/^data:image\//i.test(source)) return source;
    if (!sourceImage.complete || !sourceImage.naturalWidth) {
      throw new Error(`Gambar dokumen belum siap dimuat: ${sourceImage.alt || source}`);
    }
    const canvas = sourceImage.ownerDocument.createElement('canvas');
    canvas.width = sourceImage.naturalWidth;
    canvas.height = sourceImage.naturalHeight;
    canvas.getContext('2d').drawImage(sourceImage, 0, 0);
    return canvas.toDataURL('image/png');
  }

  function createDocument(documentObject, eventType, entity) {
    const config = archiveTypes[eventType];
    if (!config) return null;
    const preview = documentObject.getElementById(config.previewId);
    if (!preview || !preview.innerHTML.trim()) {
      throw new Error(`Pratinjau ${config.label} belum tersedia.`);
    }

    const clone = preview.cloneNode(true);
    clone.classList.add('archive-document');
    const originalImages = [...preview.querySelectorAll('img')];
    const clonedImages = [...clone.querySelectorAll('img')];
    clonedImages.forEach((image, index) => {
      const source = makeInlineImage(originalImages[index]);
      if (source) image.setAttribute('src', source);
    });

    const styles = [...documentObject.querySelectorAll('style')]
      .map((style) => style.textContent)
      .join('\n');
    const overrides = `
      @page { size: A4 portrait; margin: 1cm 1.5cm 2cm; }
      html, body {
        width: auto !important; height: auto !important; min-width: 0 !important;
        min-height: 0 !important; margin: 0 !important; padding: 0 !important;
        overflow: visible !important; background: #fff !important;
      }
      body.${config.mode} { display: block !important; color: #111 !important; font-family: Arial, sans-serif !important; font-size: 12pt !important; }
      .archive-document {
        display: block !important; width: 100% !important; max-width: none !important;
        min-width: 0 !important; margin: 0 !important; padding: 0 !important;
        overflow: visible !important; border: 0 !important; border-radius: 0 !important;
        box-shadow: none !important; background: #fff !important; color: #111 !important;
        font-family: Arial, sans-serif !important; font-size: 12pt !important;
      }
      .archive-document, .archive-document * { font-family: Arial, sans-serif !important; font-size: 12pt !important; }
      .archive-document img { max-width: 100% !important; object-fit: contain !important; }
    `;
    const html = `<!doctype html><html lang="id"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${config.label}</title><style>${styles}\n${overrides}</style></head><body class="${config.mode}">${clone.outerHTML}</body></html>`;
    return { type: config.type, label: config.label, entity, html };
  }

  function jsonp(parameters) {
    return new Promise((resolve, reject) => {
      const callbackName = `__bmnArchive${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
      const script = document.createElement('script');
      let timeoutId;
      const finish = (error, value) => {
        window.clearTimeout(timeoutId);
        delete window[callbackName];
        script.remove();
        if (error) reject(error);
        else resolve(value);
      };
      window[callbackName] = (value) => finish(null, value);
      script.onerror = () => finish(new Error('Tidak dapat membaca data dari Apps Script.'));
      timeoutId = window.setTimeout(() => finish(new Error('Apps Script tidak merespons.'), null), 15000);
      const query = new URLSearchParams({ ...parameters, callback: callbackName, _: String(Date.now()) });
      script.src = `${webAppUrl}?${query.toString()}`;
      document.head.appendChild(script);
    });
  }

  function delay(milliseconds) {
    return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
  }

  async function save(record, archiveDocument) {
    if (!record || !record.id || !archiveDocument || !archiveDocument.type) {
      throw new Error('Data pengajuan atau dokumen PDF tidak lengkap.');
    }
    const key = `${record.id}:${archiveDocument.type}`;
    if (pendingSaves.has(key)) return pendingSaves.get(key);

    const pending = saveToDrive(record, archiveDocument);
    pendingSaves.set(key, pending);
    try {
      return await pending;
    } finally {
      if (pendingSaves.get(key) === pending) pendingSaves.delete(key);
    }
  }

  async function saveToDrive(record, archiveDocument) {
    await fetch(webAppUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ source: 'bmn-user', event: 'submission-upsert', record, archiveDocument })
    });

    let response;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      response = await jsonp({ action: 'submission', id: record.id });
      const archivedPdf = response && response.ok && response.record && response.record.pdfUrls
        ? response.record.pdfUrls[archiveDocument.type]
        : null;
      if (archivedPdf && archivedPdf.url) {
        if (archivedPdf.sharingError) {
          const error = new Error(`PDF sudah tersimpan, tetapi tautan berbagi Drive tidak aktif: ${archivedPdf.sharingError}`);
          error.recordSaved = true;
          error.pdfSaved = true;
          throw error;
        }
        return response.record;
      }
      await delay(800);
    }
    const recordSaved = Boolean(response && response.ok && response.record);
    const error = new Error(recordSaved
      ? `Pengajuan sudah masuk ke Spreadsheet, tetapi PDF ${archiveDocument.label || archiveDocument.type} belum tersedia di Google Drive.`
      : response && response.error
        ? response.error
        : `PDF ${archiveDocument.label || archiveDocument.type} belum tersedia di Google Drive.`);
    error.recordSaved = recordSaved;
    throw error;
  }

  async function list() {
    const response = await jsonp({ action: 'list' });
    if (!response.ok || !Array.isArray(response.records)) {
      throw new Error(response.error || 'Daftar arsip Google Drive tidak valid.');
    }
    return response.records;
  }

  function retainSubmissions(records) {
    if (!Array.isArray(records)) throw new Error('Data pengajuan pengguna tidak valid.');

    const baselineKey = 'bmn-user-submission-baseline-v1';
    let baseline;
    try {
      baseline = JSON.parse(localStorage.getItem(baselineKey) || 'null');
    } catch (error) {
      console.error('Data batas awal pengajuan tidak dapat dibaca.', error);
      throw new Error('Data batas awal pengajuan tidak valid.');
    }

    if (!baseline) {
      const initialRecords = records
        .filter((record) => record && record.id)
        .slice()
        .sort((left, right) => String(right.submittedAt || '').localeCompare(String(left.submittedAt || '')));
      baseline = {
        startedAt: new Date().toISOString(),
        retainedIds: initialRecords.slice(0, 8).map((record) => String(record.id)),
        excludedIds: initialRecords.slice(8).map((record) => String(record.id))
      };
      localStorage.setItem(baselineKey, JSON.stringify(baseline));
    }

    if (!baseline || typeof baseline.startedAt !== 'string' || !Array.isArray(baseline.retainedIds)) {
      throw new Error('Data batas awal pengajuan tidak valid.');
    }
    const startedAt = Date.parse(baseline.startedAt);
    if (!Number.isFinite(startedAt)) throw new Error('Waktu batas awal pengajuan tidak valid.');

    const retainedIds = new Set(baseline.retainedIds.map(String));
    const excludedIds = new Set((baseline.excludedIds || []).map(String));
    const olderRecords = records
      .filter((record) => record && record.id &&
        Date.parse(record.submittedAt || '') < startedAt &&
        !retainedIds.has(String(record.id)) &&
        !excludedIds.has(String(record.id)))
      .slice()
      .sort((left, right) => String(right.submittedAt || '').localeCompare(String(left.submittedAt || '')));
    const additionalRetained = olderRecords.slice(0, Math.max(0, 8 - retainedIds.size));
    additionalRetained.forEach((record) => retainedIds.add(String(record.id)));
    olderRecords.slice(additionalRetained.length).forEach((record) => excludedIds.add(String(record.id)));
    if (additionalRetained.length || olderRecords.length > additionalRetained.length) {
      baseline = {
        ...baseline,
        retainedIds: [...retainedIds],
        excludedIds: [...excludedIds]
      };
      localStorage.setItem(baselineKey, JSON.stringify(baseline));
    }

    return records.filter((record) => {
      if (!record || !record.id) return false;
      if (excludedIds.has(String(record.id))) return false;
      if (retainedIds.has(String(record.id))) return true;
      const submittedAt = Date.parse(record.submittedAt || '');
      return Number.isFinite(submittedAt) && submittedAt >= startedAt;
    });
  }

  function getSubmissionCount(records) {
    const retained = retainSubmissions(records);
    const baseline = JSON.parse(localStorage.getItem('bmn-user-submission-baseline-v1') || 'null');
    const baselineIds = new Set((baseline && baseline.retainedIds || []).map(String));
    return 8 + retained.filter((record) => !baselineIds.has(String(record.id))).length;
  }

  window.BmnArchive = { createDocument, save, list, retainSubmissions, getSubmissionCount };
})();
