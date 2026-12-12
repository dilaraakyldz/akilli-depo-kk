/* Akıllı Depo Kalite Kontrol – uygulama mantığı
 * Teachable Machine'den dışa aktarılan model (model/ klasörü) tarayıcıda
 * TensorFlow.js ile çalıştırılır. Hiçbir görüntü sunucuya gönderilmez.
 */
(function () {
  'use strict';

  // ---------------- Ayarlar ----------------
  const MODEL_URL = 'model/model.json';
  const METADATA_URL = 'model/metadata.json';
  const CONFIDENCE_THRESHOLD = 0.60;   // altındaki tahminler "belirsiz" sayılır
  const SNAPSHOT_SIZE = 448;           // analiz edilen kare görüntünün kenarı (px)
  const MAX_FILE_MB = 25;
  const LOG_KEY = 'dkk-kayitlar-v1';

  // Sınıf adı (Teachable Machine'de verilen) -> görünüm ve depo işlemi
  const CLASS_INFO = {
    saglam:  { name: 'Sağlam',  css: 'cls-ok',   action: 'Kabul et: stok kaydını aç ve ürünü rafa yerleştir.' },
    hasarli: { name: 'Hasarlı', css: 'cls-bad',  action: 'Hasar tutanağı düzenle, tedarikçiye / kargo firmasına bildir ve ürünü hasarlı ürün alanına ayır.' },
    acik:    { name: 'Açık',    css: 'cls-open', action: 'İçerik ve adet sayımı yap; eksik kontrolü tamamlanana kadar karantina alanında beklet.' },
    paketyok: { name: 'Paket Yok', css: 'cls-unk', action: 'Görüntüde paket algılanmadı; paketi kadrajın ortasına alıp yeniden çek.' }
  };
  const UNCERTAIN_ACTION = 'Paketi yeniden çek; sonuç yine belirsizse manuel kalite kontrole ayır.';

  // ---------------- Durum ----------------
  let model = null;
  let labels = [];
  let modelState = 'loading';   // loading | ready | error
  let pending = null;           // model hazır olmadan gelen görüntü
  let busy = false;
  let stream = null;
  let facingMode = 'environment';
  let mode = 'upload';          // upload | camera

  // ---------------- DOM ----------------
  const $ = (id) => document.getElementById(id);
  const el = {
    status: $('modelStatus'), statusText: $('modelStatusText'),
    errorBanner: $('errorBanner'), errorText: $('errorBannerText'),
    tabUpload: $('tabUpload'), tabCamera: $('tabCamera'),
    viewer: $('viewer'), placeholder: $('placeholder'), video: $('video'), canvas: $('snapshot'),
    inputMsg: $('inputMsg'),
    uploadControls: $('uploadControls'), fileInput: $('fileInput'),
    cameraControls: $('cameraControls'), btnStartCam: $('btnStartCam'), btnCapture: $('btnCapture'),
    btnSwitchCam: $('btnSwitchCam'), btnStopCam: $('btnStopCam'), btnReset: $('btnReset'),
    resultEmpty: $('resultEmpty'), resultBox: $('resultBox'), verdict: $('verdict'),
    verdictClass: $('verdictClass'), verdictConf: $('verdictConf'), uncertainNote: $('uncertainNote'),
    actionText: $('actionText'), bars: $('bars'),
    kpis: $('kpis'), logBody: $('logBody'), btnExport: $('btnExport'), btnClear: $('btnClear')
  };

  // ---------------- Yardımcılar ----------------
  function normalize(s) {
    return String(s)
      .toLocaleLowerCase('tr-TR')
      .replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's')
      .replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ç/g, 'c')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]/g, '');
  }

  function classInfo(label) {
    return CLASS_INFO[normalize(label)] || { name: label, css: 'cls-unk', action: 'Bu sınıf için tanımlı bir depo işlemi yok.' };
  }

  function pct(p) {
    return '%' + (p * 100).toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function showInputMsg(text) {
    el.inputMsg.textContent = text;
    el.inputMsg.hidden = !text;
  }

  function setStatus(state, text) {
    el.status.className = 'status status-' + state;
    el.statusText.textContent = text;
  }

  // ---------------- Model ----------------
  async function loadModel() {
    setStatus('loading', 'Model yükleniyor…');

    if (location.protocol === 'file:') {
      return modelFailed('Sayfa doğrudan dosya olarak açılmış. Tarayıcılar bu durumda model dosyalarını okumaya izin vermez; sayfayı bir web sunucusu üzerinden açın (yerel test için: python -m http.server 8000).');
    }
    if (typeof window.tmImage === 'undefined' || typeof window.tf === 'undefined') {
      return modelFailed('Yapay zekâ kütüphaneleri indirilemedi. İnternet bağlantınızı kontrol edip sayfayı yenileyin.');
    }

    try {
      model = await window.tmImage.load(MODEL_URL, METADATA_URL);
      labels = model.getClassLabels();
      // İlk tahmin yavaş olduğu için boş bir görüntüyle ısınma turu
      const warm = document.createElement('canvas');
      warm.width = warm.height = 224;
      await model.predict(warm);

      modelState = 'ready';
      setStatus('ready', 'Model hazır · ' + labels.length + ' sınıf');
      renderKpis();
      if (pending) { const p = pending; pending = null; analyze(p.source); }
    } catch (err) {
      console.error('Model yükleme hatası:', err);
      let msg = 'Model dosyaları okunamadı. Sayfayı yenileyip tekrar deneyin.';
      try {
        const r = await fetch(MODEL_URL, { method: 'GET', cache: 'no-store' });
        if (!r.ok) msg = 'Model dosyaları sunucuda bulunamadı (model/model.json). Teachable Machine\'den indirilen model.json, metadata.json ve weights.bin dosyalarının "model" klasöründe olduğundan emin olun.';
      } catch (_) {
        msg = 'Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edip sayfayı yenileyin.';
      }
      modelFailed(msg);
    }
  }

  function modelFailed(message) {
    modelState = 'error';
    pending = null;
    setStatus('error', 'Model kullanılamıyor');
    el.errorText.textContent = message;
    el.errorBanner.hidden = false;
  }

  // ---------------- Görüntü işleme ----------------
  // Kaynağın ortasından kare kırpıp snapshot tuvaline çizer (model de kare görüntü bekler).
  function drawSquare(source, w, h) {
    const side = Math.min(w, h);
    const sx = (w - side) / 2;
    const sy = (h - side) / 2;
    el.canvas.width = el.canvas.height = SNAPSHOT_SIZE;
    const ctx = el.canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, sx, sy, side, side, 0, 0, SNAPSHOT_SIZE, SNAPSHOT_SIZE);
  }

  function showSnapshot() {
    el.placeholder.hidden = true;
    el.video.hidden = true;
    el.canvas.hidden = false;
    el.viewer.classList.add('has-image');
    el.btnReset.hidden = false;
  }

  async function analyze(sourceLabel) {
    if (modelState === 'error') {
      showInputMsg('Model yüklenemediği için analiz yapılamıyor. Sayfanın üstündeki hata mesajına bakın.');
      return;
    }
    if (modelState === 'loading') {
      pending = { source: sourceLabel };
      showInputMsg('Model henüz yükleniyor; yükleme bitince görüntü otomatik olarak analiz edilecek.');
      return;
    }
    if (busy) return;
    busy = true;
    showInputMsg('');
    try {
      const preds = await model.predict(el.canvas);
      renderResult(preds, sourceLabel);
    } catch (err) {
      console.error('Tahmin hatası:', err);
      showInputMsg('Görüntü analiz edilirken bir hata oluştu. Farklı bir fotoğrafla tekrar deneyin.');
    } finally {
      busy = false;
    }
  }

  // ---------------- Sonuç ----------------
  function renderResult(preds, sourceLabel) {
    let top = preds[0];
    preds.forEach((p) => { if (p.probability > top.probability) top = p; });
    const info = classInfo(top.className);
    const uncertain = top.probability < CONFIDENCE_THRESHOLD;

    el.resultEmpty.hidden = true;
    el.resultBox.hidden = false;
    el.verdict.className = 'verdict ' + (uncertain ? 'cls-unk' : info.css);
    el.verdictClass.textContent = uncertain ? 'Belirsiz (' + info.name + '?)' : info.name;
    el.verdictConf.textContent = pct(top.probability);
    el.uncertainNote.hidden = !uncertain;
    el.actionText.textContent = uncertain ? UNCERTAIN_ACTION : info.action;

    el.bars.innerHTML = preds.map((p) => {
      const ci = classInfo(p.className);
      const isTop = p === top;
      return '<li class="bar-row ' + ci.css + (isTop ? ' top' : '') + '">' +
        '<span class="bar-name">' + escapeHtml(ci.name) + '</span>' +
        '<span class="bar-track"><span class="bar-fill" style="width:' + (p.probability * 100).toFixed(1) + '%"></span></span>' +
        '<span class="bar-val">' + pct(p.probability) + '</span></li>';
    }).join('');

    addLog({
      t: new Date().toISOString(),
      src: sourceLabel,
      label: info.name,
      css: info.css,
      prob: top.probability,
      uncertain: uncertain
    });
  }

  function clearResult() {
    el.resultBox.hidden = true;
    el.resultEmpty.hidden = false;
  }

  // ---------------- Dosya yükleme ----------------
  function handleFile(file) {
    showInputMsg('');
    if (!file) return;
    if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|gif|bmp)$/i.test(file.name)) {
      showInputMsg('Seçilen dosya bir görüntü değil. Lütfen JPG veya PNG formatında bir fotoğraf seçin.');
      return;
    }
    if (file.size > MAX_FILE_MB * 1024 * 1024) {
      showInputMsg('Dosya çok büyük (' + (file.size / 1048576).toFixed(1) + ' MB). En fazla ' + MAX_FILE_MB + ' MB olmalı.');
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      drawSquare(img, img.naturalWidth, img.naturalHeight);
      URL.revokeObjectURL(url);
      showSnapshot();
      analyze('Yükleme');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      showInputMsg('Bu fotoğraf açılamadı (desteklenmeyen biçim olabilir, ör. HEIC). Fotoğrafı JPG veya PNG olarak kaydedip tekrar deneyin.');
    };
    img.src = url;
  }

  el.fileInput.addEventListener('change', (e) => {
    handleFile(e.target.files[0]);
    e.target.value = '';   // aynı dosya tekrar seçilebilsin
  });

  ['dragenter', 'dragover'].forEach((ev) => el.viewer.addEventListener(ev, (e) => {
    if (mode !== 'upload') return;
    e.preventDefault();
    el.viewer.classList.add('dragover');
  }));
  ['dragleave', 'drop'].forEach((ev) => el.viewer.addEventListener(ev, (e) => {
    e.preventDefault();
    el.viewer.classList.remove('dragover');
  }));
  el.viewer.addEventListener('drop', (e) => {
    if (mode !== 'upload') return;
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    handleFile(f);
  });

  // ---------------- Kamera ----------------
  async function startCamera() {
    showInputMsg('');
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showInputMsg('Kamera bu bağlantıda kullanılamıyor (güvenli https bağlantısı gerekir). "Fotoğraf Yükle" sekmesini kullanabilirsiniz.');
      return;
    }
    stopCamera();
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      });
    } catch (err) {
      console.error('Kamera hatası:', err);
      const msgs = {
        NotAllowedError: 'Kamera izni verilmedi. Tarayıcının adres çubuğundaki kamera simgesinden izin verip tekrar deneyin veya "Fotoğraf Yükle" sekmesini kullanın.',
        NotFoundError: 'Bu cihazda kamera bulunamadı. "Fotoğraf Yükle" sekmesini kullanabilirsiniz.',
        NotReadableError: 'Kamera başka bir uygulama tarafından kullanılıyor. Diğer uygulamayı kapatıp tekrar deneyin.',
        OverconstrainedError: 'Kamera istenen ayarlarla açılamadı. "Kamerayı Değiştir" ile diğer kamerayı deneyin.'
      };
      showInputMsg(msgs[err.name] || 'Kamera açılamadı. "Fotoğraf Yükle" sekmesini kullanabilirsiniz.');
      return;
    }
    el.video.srcObject = stream;
    await el.video.play().catch(() => {});
    el.placeholder.hidden = true;
    el.canvas.hidden = true;
    el.video.hidden = false;
    el.viewer.classList.add('has-image');
    el.btnStartCam.hidden = true;
    el.btnCapture.hidden = false;
    el.btnStopCam.hidden = false;
    el.btnReset.hidden = true;

    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      el.btnSwitchCam.hidden = devices.filter((d) => d.kind === 'videoinput').length < 2;
    } catch (_) { el.btnSwitchCam.hidden = true; }
  }

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    el.video.srcObject = null;
    el.btnCapture.hidden = true;
    el.btnSwitchCam.hidden = true;
    el.btnStopCam.hidden = true;
    el.btnStartCam.hidden = false;
  }

  function capture() {
    const w = el.video.videoWidth, h = el.video.videoHeight;
    if (!w || !h) {
      showInputMsg('Kamera görüntüsü henüz hazır değil, bir saniye sonra tekrar deneyin.');
      return;
    }
    drawSquare(el.video, w, h);
    stopCamera();
    showSnapshot();
    analyze('Kamera');
  }

  el.btnStartCam.addEventListener('click', startCamera);
  el.btnStopCam.addEventListener('click', () => { stopCamera(); resetViewer(); });
  el.btnCapture.addEventListener('click', capture);
  el.btnSwitchCam.addEventListener('click', () => {
    facingMode = facingMode === 'environment' ? 'user' : 'environment';
    startCamera();
  });

  // ---------------- Sekmeler / sıfırlama ----------------
  function resetViewer() {
    el.canvas.hidden = true;
    el.video.hidden = true;
    el.placeholder.hidden = false;
    el.viewer.classList.remove('has-image');
    el.btnReset.hidden = true;
    pending = null;
    showInputMsg('');
  }

  function setMode(m) {
    mode = m;
    const cam = m === 'camera';
    el.tabCamera.classList.toggle('active', cam);
    el.tabUpload.classList.toggle('active', !cam);
    el.tabCamera.setAttribute('aria-selected', String(cam));
    el.tabUpload.setAttribute('aria-selected', String(!cam));
    el.cameraControls.hidden = !cam;
    el.uploadControls.hidden = cam;
    stopCamera();
    resetViewer();
  }

  el.tabUpload.addEventListener('click', () => setMode('upload'));
  el.tabCamera.addEventListener('click', () => setMode('camera'));

  el.btnReset.addEventListener('click', () => {
    clearResult();
    if (mode === 'camera') { resetViewer(); startCamera(); }
    else { resetViewer(); el.fileInput.click(); }
  });

  // ---------------- Mal kabul kayıtları ----------------
  function loadLog() {
    try { return JSON.parse(localStorage.getItem(LOG_KEY)) || []; } catch (_) { return []; }
  }
  function saveLog(log) {
    try { localStorage.setItem(LOG_KEY, JSON.stringify(log)); } catch (_) { /* gizli mod vb. */ }
  }
  let log = loadLog();

  function addLog(entry) {
    log.push(entry);
    saveLog(log);
    renderLog();
  }

  function actionFor(e) {
    if (e.uncertain) return UNCERTAIN_ACTION;
    return classInfo(e.label).action;
  }

  function renderKpis() {
    const names = labels.length ? labels.map((l) => classInfo(l).name) : Object.values(CLASS_INFO).map((c) => c.name);
    const items = [{ label: 'Toplam Analiz', value: log.length, css: '' }];
    names.forEach((n) => {
      const ci = classInfo(n);
      items.push({ label: n, value: log.filter((e) => !e.uncertain && e.label === n).length, css: ci.css });
    });
    items.push({ label: 'Belirsiz', value: log.filter((e) => e.uncertain).length, css: 'cls-unk' });
    el.kpis.innerHTML = items.map((k) =>
      '<div class="kpi ' + k.css + '"><div class="kpi-label">' + escapeHtml(k.label) + '</div><div class="kpi-value">' + k.value + '</div></div>'
    ).join('');
  }

  function renderLog() {
    renderKpis();
    el.btnExport.disabled = el.btnClear.disabled = log.length === 0;
    if (!log.length) {
      el.logBody.innerHTML = '<tr class="log-empty"><td colspan="6">Henüz kayıt yok.</td></tr>';
      return;
    }
    const rows = [];
    for (let i = log.length - 1; i >= 0 && rows.length < 50; i--) {
      const e = log[i];
      const time = new Date(e.t).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const css = e.uncertain ? 'cls-unk' : e.css;
      const name = e.uncertain ? 'Belirsiz (' + e.label + '?)' : e.label;
      rows.push('<tr><td>' + (i + 1) + '</td><td>' + time + '</td><td>' + escapeHtml(e.src) + '</td>' +
        '<td><span class="tag ' + css + '">' + escapeHtml(name) + '</span></td>' +
        '<td>' + pct(e.prob) + '</td><td>' + escapeHtml(actionFor(e)) + '</td></tr>');
    }
    el.logBody.innerHTML = rows.join('');
  }

  el.btnClear.addEventListener('click', () => {
    if (!confirm('Tüm mal kabul kayıtları silinsin mi?')) return;
    log = [];
    saveLog(log);
    renderLog();
  });

  el.btnExport.addEventListener('click', () => {
    const q = (v) => '"' + String(v).replace(/"/g, '""') + '"';
    const lines = [['No', 'Tarih', 'Saat', 'Kaynak', 'Sonuç', 'Güven (%)', 'Belirsiz', 'Önerilen İşlem'].map(q).join(';')];
    log.forEach((e, i) => {
      const d = new Date(e.t);
      lines.push([
        i + 1, d.toLocaleDateString('tr-TR'), d.toLocaleTimeString('tr-TR'), e.src, e.label,
        (e.prob * 100).toFixed(1).replace('.', ','), e.uncertain ? 'Evet' : 'Hayır', actionFor(e)
      ].map(q).join(';'));
    });
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'mal-kabul-kayitlari-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // ---------------- Başlat ----------------
  window.addEventListener('pagehide', stopCamera);
  renderLog();
  loadModel();
})();
