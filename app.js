(() => {
'use strict';

/* ---------- CONFIG ---------- */
const EQ_BANDS = [
  {freq:60,   label:'60'},
  {freq:250,  label:'250'},
  {freq:1000, label:'1k'},
  {freq:4000, label:'4k'},
  {freq:12000,label:'12k'},
];

const PRESETS = {
  conversacion: {
    name:'Conversación', eq:[-2,0,4,5,2], gate:-48, comp:{threshold:-16,ratio:6}, desc:'Realza voces cercanas y reduce graves.'
  },
  conferencia: {
    name:'Sala / Conferencia', eq:[-4,1,6,6,3], gate:-42, comp:{threshold:-14,ratio:8}, desc:'Voz a distancia en salas grandes.'
  },
  tv: {
    name:'TV / Distancia', eq:[-1,2,3,7,4], gate:-50, comp:{threshold:-18,ratio:5}, desc:'Realce de presencia para fuentes lejanas.'
  },
  exterior: {
    name:'Exterior / Viento', eq:[-6,-2,3,4,-2], gate:-36, comp:{threshold:-12,ratio:10}, desc:'Filtra ruido de viento y ambiente.'
  },
  estudio: {
    name:'Estudio · Monitoreo plano', eq:[0,0,0,0,0], gate:-60, comp:{threshold:-6,ratio:2.5}, desc:'Respuesta neutra para análisis y mezcla.'
  },
  voz: {
    name:'Voz / Podcast', eq:[-3,-1,3,4,1], gate:-44, comp:{threshold:-10,ratio:4}, desc:'Cálido y presente para grabación hablada.'
  },
};

const GATE_WORKLET_SRC = `
class GateProcessor extends AudioWorkletProcessor {
  constructor(options){
    super();
    const opts = options.processorOptions || {};
    this.envelope = 0;
    this.threshold = opts.threshold ?? -45;
    this.enabled = opts.enabled ?? true;
    this.attack = 0.006;
    this.release = 0.18;
    this.port.onmessage = (e) => {
      if (e.data.threshold !== undefined) this.threshold = e.data.threshold;
      if (e.data.enabled !== undefined) this.enabled = e.data.enabled;
    };
  }
  process(inputs, outputs){
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input[0] || !output[0]) return true;
    const inCh = input[0];
    const outCh = output[0];
    const sr = sampleRate;
    const aCoef = Math.exp(-1/(sr*this.attack));
    const rCoef = Math.exp(-1/(sr*this.release));
    const thLin = Math.pow(10, this.threshold/20);
    for (let i=0;i<inCh.length;i++){
      const s = inCh[i];
      const rect = Math.abs(s);
      const coef = rect > this.envelope ? aCoef : rCoef;
      this.envelope = coef*this.envelope + (1-coef)*rect;
      let gain = 1;
      if (this.enabled && thLin > 0){
        const ratio = this.envelope/thLin;
        gain = ratio < 1 ? Math.max(0, ratio*ratio) : 1;
      }
      outCh[i] = s * gain;
    }
    return true;
  }
}
registerProcessor('gate-processor', GateProcessor);
`;

/* ---------- STATE ---------- */
const state = {
  running:false,
  gainDb:0,
  eq:[0,0,0,0,0],
  preset:'conversacion',
  noiseGate:true,
  gateThreshold:-48,
  safeLimiter:true,
  ceilingDb:-3,
  sessionStart:null,
  presetComp:{threshold:-6, ratio:3},
};

/* ---------- DOM ---------- */
const $ = (id) => document.getElementById(id);
const powerBtn = $('powerBtn');
const powerSub = $('powerSub');
const gainReadout = $('gainReadout');
const statusDot = $('statusDot');
const statusText = $('statusText');
const sessionTimeEl = $('sessionTime');
const gainSlider = $('gainSlider');
const gainVal = $('gainVal');
const vuFill = $('vuFill');
const specCanvas = $('specCanvas');
const peakFreqLabel = $('peakFreqLabel');
const inLevel = $('inLevel');
const outLevel = $('outLevel');
const inBar = $('inBar');
const outBar = $('outBar');
const feedbackBanner = $('feedbackBanner');
const presetRow = $('presetRow');
const eqGrid = $('eqGrid');
const eqToggle = $('eqToggle');
const eqPanel = $('eqPanel');
const toggleList = $('toggleList');

const VU_CIRC = 2 * Math.PI * 98;
vuFill.setAttribute('stroke-dasharray', VU_CIRC.toFixed(1));

/* ---------- SONDEO DE CAPACIDAD (P0-4) ----------
   Detecta si el navegador soporta AudioWorklet sin pedir permiso de
   micrófono, para poder reflejar la capacidad real en el toggle del
   supresor de ruido desde el primer render, no solo tras iniciar. */
function probeGateSupport(){
  try{
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return false;
    const t = new Ctx();
    const supported = !!t.audioWorklet;
    t.close();
    return supported;
  }catch(e){ return false; }
}
const gateSupported = probeGateSupport();

/* ---------- HÁPTICA (P1-7) ---------- */
function vibrate(pattern){
  try{ if (navigator.vibrate) navigator.vibrate(pattern); }catch(e){}
}

/* ---------- MODAL ACCESIBLE (P0-2: focus trap + retorno de foco) ---------- */
let modalLastFocused = null;

function trapModalFocus(e){
  if (e.key !== 'Tab') return;
  const overlay = $('appModalOverlay');
  if (!overlay || !overlay.classList.contains('show')) return;
  const focusable = overlay.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
  if (!focusable.length) return;
  const first = focusable[0], last = focusable[focusable.length - 1];
  if (e.shiftKey && document.activeElement === first){ e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); }
}

function showModal({ title, bodyHtml }){
  modalLastFocused = document.activeElement;
  let overlay = $('appModalOverlay');
  if (!overlay){
    overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.id = 'appModalOverlay';
    overlay.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="modalTitle" id="modalSheet">
        <div class="modal-header">
          <h2 id="modalTitle"></h2>
          <button class="modal-close" id="modalCloseBtn" aria-label="Cerrar">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18"/><path d="M6 6l12 12"/></svg>
          </button>
        </div>
        <div class="modal-body" id="modalBody"></div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });
    overlay.querySelector('#modalCloseBtn').addEventListener('click', closeModal);
    overlay.addEventListener('keydown', trapModalFocus);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && overlay.classList.contains('show')) closeModal();
    });
  }
  $('modalTitle').textContent = title;
  $('modalBody').innerHTML = bodyHtml;
  overlay.classList.add('show');
  overlay.querySelector('#modalCloseBtn').focus();
}

function closeModal(){
  const overlay = $('appModalOverlay');
  if (overlay) overlay.classList.remove('show');
  if (modalLastFocused && typeof modalLastFocused.focus === 'function'){
    modalLastFocused.focus();
    modalLastFocused = null;
  }
}

/* ---------- BUILD PRESET CHIPS ---------- */
Object.entries(PRESETS).forEach(([key, p]) => {
  const chip = document.createElement('button');
  chip.className = 'chip' + (key === state.preset ? ' active' : '');
  chip.textContent = p.name;
  chip.dataset.key = key;
  chip.setAttribute('aria-pressed', key === state.preset ? 'true' : 'false');
  chip.addEventListener('click', () => applyPreset(key));
  presetRow.appendChild(chip);
});

/* ---------- BUILD EQ SLIDERS ---------- */
EQ_BANDS.forEach((band, i) => {
  const wrap = document.createElement('div');
  wrap.className = 'eq-band';
  wrap.innerHTML = `
    <div class="eq-val mono" id="eqVal${i}">0</div>
    <div class="eq-slider-vert">
      <input type="range" min="-12" max="12" step="1" value="0" id="eqSlider${i}"
        aria-label="Banda ${band.label} hercios" aria-valuetext="0 dB">
    </div>
    <div class="eq-freq mono">${band.label}</div>
  `;
  eqGrid.appendChild(wrap);
});
EQ_BANDS.forEach((band, i) => {
  const slider = $('eqSlider' + i);
  slider.addEventListener('input', () => {
    state.eq[i] = parseFloat(slider.value);
    const label = (state.eq[i] > 0 ? '+' : '') + state.eq[i];
    $('eqVal' + i).textContent = label;
    slider.setAttribute('aria-valuetext', label + ' decibeles');
    setEqBand(i, state.eq[i]);
    markCustom();
    saveSettings();
  });
});

eqToggle.addEventListener('click', () => {
  const willOpen = !eqPanel.classList.contains('open');
  eqPanel.classList.toggle('open');
  eqToggle.classList.toggle('open');
  eqToggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
});

/* ---------- TOGGLES (P0-4: role=switch + teclado) ---------- */
const TOGGLES = [
  {key:'noiseGate', label:'Supresor de ruido de fondo', sub:'Silencia sonidos por debajo del umbral', get:() => state.noiseGate, set:(v) => { state.noiseGate = v; if (gateNode) gateNode.port.postMessage({enabled:v}); }, disabledCheck:() => !gateSupported, disabledSub:'No disponible en este navegador (requiere AudioWorklet)'},
  {key:'safeLimiter', label:'Protección auditiva', sub:'Limita picos de volumen para proteger tus oídos', get:() => state.safeLimiter, set:(v) => { state.safeLimiter = v; updateLimiter(); }},
];
TOGGLES.forEach(t => {
  const isDisabled = t.disabledCheck ? t.disabledCheck() : false;
  const row = document.createElement('div');
  row.className = 'toggle-row';
  row.innerHTML = `
    <div><div class="t-label" id="lbl_${t.key}">${t.label}</div><div class="t-sub">${isDisabled ? t.disabledSub : t.sub}</div></div>
    <div class="switch ${t.get() && !isDisabled ? 'on' : ''} ${isDisabled ? 'disabled' : ''}" id="sw_${t.key}"
      role="switch" tabindex="${isDisabled ? '-1' : '0'}" aria-checked="${t.get() && !isDisabled ? 'true' : 'false'}"
      aria-disabled="${isDisabled ? 'true' : 'false'}" aria-labelledby="lbl_${t.key}"></div>
  `;
  toggleList.appendChild(row);
  const sw = row.querySelector('.switch');
  const activate = () => {
    if (sw.classList.contains('disabled')) return;
    const newVal = !t.get();
    t.set(newVal);
    sw.classList.toggle('on', newVal);
    sw.setAttribute('aria-checked', newVal ? 'true' : 'false');
    vibrate(15);
    saveSettings();
  };
  sw.addEventListener('click', activate);
  sw.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' '){ e.preventDefault(); activate(); }
  });
});

/* ---------- AUDIO ENGINE ---------- */
let audioCtx = null;
let mediaStream = null;
let sourceNode = null;
let highpassNode = null;
let eqNodes = [];
let gateNode = null;
let compressorNode = null;
let masterGainNode = null;
let inAnalyser = null;
let outAnalyser = null;
let rafId = null;
let sessionTimerId = null;
let wakeLock = null;

function dbToGain(db){ return Math.pow(10, db/20); }
function gainToDb(g){ return g <= 0 ? -Infinity : 20*Math.log10(g); }

/* ---------- WAKE LOCK (P1-5) ---------- */
async function acquireWakeLock(){
  try{
    if ('wakeLock' in navigator){
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  }catch(e){ wakeLock = null; }
}
function releaseWakeLock(){
  if (wakeLock){ wakeLock.release().catch(() => {}); wakeLock = null; }
}

function featureCheckOrWarn(){
  if (!(window.AudioContext || window.webkitAudioContext)){
    showModal({ title:'Navegador no compatible', bodyHtml:'<p>Este navegador no soporta Web Audio API. Actualiza tu navegador o usa Chrome/Edge/Firefox recientes.</p>' });
    return false;
  }
  const ctxTest = new (window.AudioContext || window.webkitAudioContext)();
  const hasWorklet = !!ctxTest.audioWorklet;
  ctxTest.close();
  if (!hasWorklet){
    showModal({ title:'Función limitada', bodyHtml:'<p>Tu navegador no soporta <strong>AudioWorklet</strong>, por lo que el supresor de ruido no estará disponible. El resto de funciones seguirán operando.</p>' });
  }
  return true;
}

async function startEngine(){
  if (!featureCheckOrWarn()) return;

  try{
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio:{
        echoCancellation:false,
        noiseSuppression:false,
        autoGainControl:false,
        channelCount:1,
      }
    });
  }catch(err){
    setStatus('error', 'Micrófono no disponible');
    powerSub.textContent = 'Permiso denegado';
    showModal({
      title:'No se pudo acceder al micrófono',
      bodyHtml:'<p>Revisa los permisos de esta app/navegador en <strong>Ajustes → Apps → Permisos → Micrófono</strong>, y vuelve a intentarlo.</p>'
    });
    return;
  }

  mediaStream.getTracks().forEach(track => {
    track.addEventListener('ended', () => {
      if (state.running){
        stopEngine();
        setStatus('error', 'Micrófono desconectado');
        showModal({
          title:'Micrófono desconectado',
          bodyHtml:'<p>El dispositivo de audio se desconectó o perdió el permiso durante la sesión. Vuelve a tocar el botón de encendido para reintentar.</p>'
        });
      }
    });
  });

  audioCtx = new (window.AudioContext || window.webkitAudioContext)();

  let hasGate = false;
  try{
    await audioCtx.audioWorklet.addModule(URL.createObjectURL(new Blob([GATE_WORKLET_SRC], {type:'application/javascript'})));
    hasGate = true;
  }catch(e){ hasGate = false; }

  sourceNode = audioCtx.createMediaStreamSource(mediaStream);

  highpassNode = audioCtx.createBiquadFilter();
  highpassNode.type = 'highpass';
  highpassNode.frequency.value = 80;
  highpassNode.Q.value = 0.7;

  inAnalyser = audioCtx.createAnalyser();
  inAnalyser.fftSize = 1024;
  inAnalyser.smoothingTimeConstant = 0.6;

  if (hasGate){
    gateNode = new AudioWorkletNode(audioCtx, 'gate-processor', {
      processorOptions:{ threshold: state.gateThreshold, enabled: state.noiseGate }
    });
  } else {
    gateNode = null;
  }

  eqNodes = EQ_BANDS.map((band, i) => {
    const f = audioCtx.createBiquadFilter();
    f.type = i === 0 ? 'lowshelf' : (i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking');
    f.frequency.value = band.freq;
    f.Q.value = 1.0;
    f.gain.value = state.eq[i];
    return f;
  });

  masterGainNode = audioCtx.createGain();
  masterGainNode.gain.value = dbToGain(state.gainDb);

  compressorNode = audioCtx.createDynamicsCompressor();
  updateLimiter();

  outAnalyser = audioCtx.createAnalyser();
  outAnalyser.fftSize = 1024;
  outAnalyser.smoothingTimeConstant = 0.6;

  const specAnalyser = audioCtx.createAnalyser();
  specAnalyser.fftSize = 2048;
  specAnalyser.smoothingTimeConstant = 0.78;
  window.__specAnalyser = specAnalyser;

  // graph: source -> highpass -> inAnalyser (tap) -> [gate] -> eq chain -> compressor -> masterGain -> outAnalyser -> spectrum -> destination
  sourceNode.connect(highpassNode);
  highpassNode.connect(inAnalyser);
  let node = highpassNode;
  if (gateNode){ highpassNode.connect(gateNode); node = gateNode; }
  eqNodes.forEach(f => { node.connect(f); node = f; });
  node.connect(compressorNode);
  compressorNode.connect(masterGainNode);
  masterGainNode.connect(outAnalyser);
  outAnalyser.connect(specAnalyser);
  specAnalyser.connect(audioCtx.destination);

  state.running = true;
  state.sessionStart = Date.now();
  powerBtn.classList.add('on');
  powerBtn.setAttribute('aria-pressed', 'true');
  powerBtn.setAttribute('aria-label', 'Detener amplificador');
  powerSub.textContent = 'Toca para detener';
  setStatus('live', 'Amplificando en vivo');
  startSessionTimer();
  startVisualLoop();
  acquireWakeLock();
  vibrate(20);
}

function stopEngine(){
  state.running = false;
  if (rafId) cancelAnimationFrame(rafId);
  if (sessionTimerId) clearInterval(sessionTimerId);
  if (mediaStream){ mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null; }
  if (audioCtx){ audioCtx.close(); audioCtx = null; }
  releaseWakeLock();
  powerBtn.classList.remove('on');
  powerBtn.setAttribute('aria-pressed', 'false');
  powerBtn.setAttribute('aria-label', 'Encender amplificador');
  powerSub.textContent = 'Toca para iniciar';
  vuFill.style.strokeDashoffset = VU_CIRC;
  inLevel.textContent = '−∞ dB'; outLevel.textContent = '−∞ dB';
  inBar.style.width = '0%'; outBar.style.width = '0%';
  peakFreqLabel.textContent = '—';
  sessionTimeEl.textContent = '00:00';
  feedbackBanner.classList.remove('show');
  clearCanvas();
  setStatus('idle', 'En espera');
  vibrate(20);
}

/* P0-1: cuando "Protección auditiva" está activa, el limitador de
   seguridad manda (prioridad de protección auditiva sobre estética).
   Cuando está desactivada, se usa la compresión propia de cada perfil
   (antes definida en PRESETS pero nunca aplicada — dato muerto). */
function getCompressorTarget(){
  if (state.safeLimiter){
    return { threshold: state.ceilingDb, knee: 2, ratio: 18, attack: 0.002, release: 0.12 };
  }
  const p = state.presetComp || { threshold:-6, ratio:3 };
  return { threshold: p.threshold, knee: 6, ratio: p.ratio, attack: 0.01, release: 0.2 };
}

function updateLimiter(){
  if (!compressorNode) return;
  const t = getCompressorTarget();
  compressorNode.threshold.value = t.threshold;
  compressorNode.knee.value = t.knee;
  compressorNode.ratio.value = t.ratio;
  compressorNode.attack.value = t.attack;
  compressorNode.release.value = t.release;
}

function setEqBand(i, db){
  if (eqNodes[i]) eqNodes[i].gain.value = db;
}

function setStatus(kind, text){
  statusText.textContent = text;
  statusDot.classList.toggle('live', kind === 'live');
}

function startSessionTimer(){
  sessionTimerId = setInterval(() => {
    const secs = Math.floor((Date.now() - state.sessionStart) / 1000);
    const m = String(Math.floor(secs/60)).padStart(2,'0');
    const s = String(secs%60).padStart(2,'0');
    sessionTimeEl.textContent = `${m}:${s}`;
    if (secs > 0 && secs % 3600 === 0){
      setStatus('live', 'Considera una pausa auditiva');
    }
  }, 1000);
}

/* ---------- VISUALIZER + METERING + FEEDBACK GUARD ---------- */
let feedbackStreak = 0;
let feedbackCooldown = 0;

/* Fix P0-2: el listener de resize se registra UNA sola vez (fuera del ciclo
   de encendido/apagado) para eliminar la fuga acumulativa de listeners. */
const dpr = Math.min(window.devicePixelRatio || 1, 2);
function resizeSpecCanvas(){
  const rect = specCanvas.getBoundingClientRect();
  specCanvas.width = rect.width * dpr;
  specCanvas.height = rect.height * dpr;
}
window.addEventListener('resize', resizeSpecCanvas);

function startVisualLoop(){
  const ctx = specCanvas.getContext('2d');
  resizeSpecCanvas();

  const specAnalyser = window.__specAnalyser;
  const freqData = new Uint8Array(specAnalyser.frequencyBinCount);
  const inTimeData = new Uint8Array(inAnalyser.fftSize);
  const outTimeData = new Uint8Array(outAnalyser.fftSize);

  function rms(data){
    let sum = 0;
    for (let i=0;i<data.length;i++){
      const v = (data[i]-128)/128;
      sum += v*v;
    }
    return Math.sqrt(sum/data.length);
  }

  function loop(){
    if (!state.running) return;
    specAnalyser.getByteFrequencyData(freqData);
    inAnalyser.getByteTimeDomainData(inTimeData);
    outAnalyser.getByteTimeDomainData(outTimeData);

    drawSpectrum(ctx, freqData, dpr);

    const inDb = gainToDb(rms(inTimeData));
    const outDb = gainToDb(rms(outTimeData));
    inLevel.textContent = isFinite(inDb) ? inDb.toFixed(1)+' dB' : '−∞ dB';
    outLevel.textContent = isFinite(outDb) ? outDb.toFixed(1)+' dB' : '−∞ dB';
    inBar.style.width = Math.max(0, Math.min(100, (inDb+60)*1.6)) + '%';
    outBar.style.width = Math.max(0, Math.min(100, (outDb+60)*1.6)) + '%';

    const vuPct = Math.max(0, Math.min(1, (outDb+50)/50));
    vuFill.style.strokeDashoffset = (VU_CIRC * (1 - vuPct)).toFixed(1);

    let maxV = 0, maxI = 0;
    for (let i=0;i<freqData.length;i++){ if (freqData[i] > maxV){ maxV = freqData[i]; maxI = i; } }
    if (maxV > 40){
      const freq = maxI * audioCtx.sampleRate / (specAnalyser.fftSize);
      peakFreqLabel.textContent = freq >= 1000 ? (freq/1000).toFixed(2)+' kHz' : Math.round(freq)+' Hz';
    }

    checkFeedback(freqData, maxV, maxI);

    rafId = requestAnimationFrame(loop);
  }
  rafId = requestAnimationFrame(loop);
}

function drawSpectrum(ctx, data, dpr){
  const w = specCanvas.width, h = specCanvas.height;
  ctx.clearRect(0,0,w,h);
  const bars = 56;
  const step = Math.floor(data.length / bars);
  const barW = w / bars;
  for (let i=0;i<bars;i++){
    let sum = 0;
    for (let j=0;j<step;j++) sum += data[i*step+j] || 0;
    const v = sum/step;
    const bh = (v/255) * h * 0.92;
    const grad = ctx.createLinearGradient(0, h-bh, 0, h);
    grad.addColorStop(0, '#E8A33D');
    grad.addColorStop(1, '#52C7C0');
    ctx.fillStyle = grad;
    ctx.fillRect(i*barW + barW*0.18, h-bh, barW*0.64, bh);
  }
}

function clearCanvas(){
  const ctx = specCanvas.getContext('2d');
  ctx.clearRect(0,0,specCanvas.width, specCanvas.height);
}

function checkFeedback(freqData, maxV, maxI){
  const total = freqData.reduce((a,b)=>a+b,0) || 1;
  const dominance = maxV / (total/freqData.length);
  const narrow = dominance > 9 && maxV > 190;

  if (feedbackCooldown > 0){ feedbackCooldown--; return; }

  if (narrow){
    feedbackStreak++;
    if (feedbackStreak > 12){
      state.gainDb = Math.max(0, state.gainDb - 8);
      gainSlider.value = state.gainDb;
      if (masterGainNode) masterGainNode.gain.setTargetAtTime(dbToGain(state.gainDb), audioCtx.currentTime, 0.05);
      updateGainLabel();
      feedbackBanner.classList.add('show');
      vibrate([40, 60, 40]); // refuerzo háptico (P1-8): el aviso visual solo puede pasar desapercibido
      feedbackStreak = 0;
      feedbackCooldown = 240;
      setTimeout(() => feedbackBanner.classList.remove('show'), 6000);
    }
  } else {
    feedbackStreak = Math.max(0, feedbackStreak - 1);
  }
}

/* ---------- CONTROLS ---------- */
powerBtn.addEventListener('click', () => {
  if (!state.running) startEngine(); else stopEngine();
});

gainSlider.addEventListener('input', () => {
  state.gainDb = parseFloat(gainSlider.value);
  updateGainLabel();
  if (masterGainNode) masterGainNode.gain.setTargetAtTime(dbToGain(state.gainDb), audioCtx.currentTime, 0.02);
  saveSettings();
});

function updateGainLabel(){
  gainVal.textContent = (state.gainDb >= 0 ? '+' : '') + state.gainDb.toFixed(1) + ' dB';
  gainReadout.textContent = dbToGain(state.gainDb).toFixed(1) + '×';
  gainSlider.setAttribute('aria-valuetext', gainVal.textContent);
}

function applyPreset(key){
  const p = PRESETS[key];
  if (!p) return;
  state.preset = key;
  state.eq = [...p.eq];
  state.gateThreshold = p.gate;
  EQ_BANDS.forEach((b, i) => {
    const val = state.eq[i];
    const label = (val > 0 ? '+' : '') + val;
    $('eqSlider'+i).value = val;
    $('eqVal'+i).textContent = label;
    $('eqSlider'+i).setAttribute('aria-valuetext', label + ' decibeles');
    setEqBand(i, val);
  });
  state.presetComp = { ...p.comp };
  if (gateNode) gateNode.port.postMessage({threshold: state.gateThreshold});
  if (compressorNode && !state.safeLimiter){
    const target = getCompressorTarget();
    const now = audioCtx ? audioCtx.currentTime : 0;
    compressorNode.threshold.setTargetAtTime(target.threshold, now, 0.05);
    compressorNode.ratio.setTargetAtTime(target.ratio, now, 0.05);
  }
  [...presetRow.children].forEach(c => {
    const active = c.dataset.key === key;
    c.classList.toggle('active', active);
    c.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  saveSettings();
}

function markCustom(){
  [...presetRow.children].forEach(c => {
    c.classList.remove('active');
    c.setAttribute('aria-pressed', 'false');
  });
}

/* ---------- PERSISTENCE ---------- */
function saveSettings(){
  try{
    localStorage.setItem('nexusaudio_settings', JSON.stringify({
      gainDb: state.gainDb, eq: state.eq, preset: state.preset,
      noiseGate: state.noiseGate, safeLimiter: state.safeLimiter,
    }));
  }catch(e){}
}

function clamp(v, min, max){
  return Math.min(max, Math.max(min, v));
}

function loadSettings(){
  try{
    const raw = localStorage.getItem('nexusaudio_settings');
    if (!raw) { applyPreset('conversacion'); return; }
    const s = JSON.parse(raw);
    if (s.preset && PRESETS[s.preset]) applyPreset(s.preset);
    if (Array.isArray(s.eq)) { s.eq.forEach((v,i) => {
      if (typeof v !== 'number' || !isFinite(v) || i >= EQ_BANDS.length) return;
      v = clamp(v, -12, 12);
      state.eq[i]=v;
      const label = (v>0?'+':'')+v;
      $('eqSlider'+i).value=v;
      $('eqVal'+i).textContent=label;
      $('eqSlider'+i).setAttribute('aria-valuetext', label + ' decibeles');
    }); }
    if (typeof s.gainDb === 'number' && isFinite(s.gainDb)){
      state.gainDb = clamp(s.gainDb, 0, 30);
      gainSlider.value = state.gainDb;
    }
    if (typeof s.noiseGate === 'boolean'){
      state.noiseGate = s.noiseGate;
      const gateOn = s.noiseGate && gateSupported;
      $('sw_noiseGate').classList.toggle('on', gateOn);
      $('sw_noiseGate').setAttribute('aria-checked', gateOn ? 'true' : 'false');
    }
    if (typeof s.safeLimiter === 'boolean'){
      state.safeLimiter = s.safeLimiter;
      $('sw_safeLimiter').classList.toggle('on', s.safeLimiter);
      $('sw_safeLimiter').setAttribute('aria-checked', s.safeLimiter ? 'true' : 'false');
    }
    updateGainLabel();
  }catch(e){ applyPreset('conversacion'); }
}

loadSettings();
updateGainLabel();

$('btnInfo').addEventListener('click', () => {
  showModal({
    title: 'Nexus Audio Pro',
    bodyHtml: `
      <ul>
        <li><strong>Amplificación de audio</strong> en tiempo real, 100% local.</li>
        <li>Sin grabación ni almacenamiento de audio.</li>
        <li>Sin conexión a servidores.</li>
        <li>Ecualizador de 5 bandas + supresor de ruido + limitador de protección auditiva.</li>
      </ul>
      <p>Usa audífonos para evitar retroalimentación acústica (efecto Larsen).</p>
    `
  });
});

/* ---------- INSTALAR APP (P1-6) ---------- */
let deferredInstallPrompt = null;
const installBtn = $('btnInstall');

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if (installBtn) installBtn.classList.add('show');
});

if (installBtn){
  installBtn.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installBtn.classList.remove('show');
  });
}

window.addEventListener('appinstalled', () => {
  if (installBtn) installBtn.classList.remove('show');
  deferredInstallPrompt = null;
});

/* ---------- PWA / SERVICE WORKER ---------- */
function showUpdateToast(){
  showModal({
    title:'Actualización disponible',
    bodyHtml:`<p>Hay una nueva versión de Nexus Audio Pro lista para usarse.</p>
      <button id="reloadAppBtn" class="chip active" style="margin-top:10px; width:100%;">Actualizar ahora</button>`
  });
  const btn = document.getElementById('reloadAppBtn');
  if (btn) btn.addEventListener('click', () => window.location.reload());
}

if ('serviceWorker' in navigator){
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller){
            showUpdateToast();
          }
        });
      });
    }).catch(() => {});
  });
}

/* ---------- RESILIENCIA DE SESIÓN (P1-9) ----------
   Reanuda el AudioContext y el Wake Lock si el sistema los suspendió
   (bloqueo de pantalla, cambio de app) mientras la sesión seguía activa. */
document.addEventListener('visibilitychange', async () => {
  if (!document.hidden && state.running){
    if (audioCtx && audioCtx.state === 'suspended'){
      try{ await audioCtx.resume(); }catch(e){}
    }
    if ('wakeLock' in navigator && !wakeLock){
      acquireWakeLock();
    }
  }
});

window.addEventListener('beforeunload', () => { if (state.running) stopEngine(); });

})();
