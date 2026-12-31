// Funciones complementarias: solo usan el DOM de la app, no tocan el motor de audio.
(() => {
  const $ = id => document.getElementById(id);
  const power = $('powerBtn'), slider = $('gainSlider'), stop = $('proStop');
  const get = k => { try { return localStorage.getItem(k); } catch { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } };
  const on = () => power.getAttribute('aria-pressed') === 'true';
  const dayKey = () => 'pa_time_' + new Date().toLocaleDateString('sv');
  let last = null, streak = 0;

  function tick() {
    const now = Date.now();
    let total = Number(get(dayKey())) || 0;
    if (last !== null) { const d = now - last; total += d; streak += d; set(dayKey(), total); }
    last = on() ? now : null;
    if (!on()) streak = 0;
    $('proToday').textContent = Math.floor(total / 60000) + ' min';
    $('proBreak').textContent = streak >= 3600000
      ? 'Llevas más de 60 minutos seguidos. Haz una pausa.'
      : 'Se sugiere una pausa cada 60 minutos seguidos.';
  }

  function sync() { stop.hidden = !on(); tick(); }
  new MutationObserver(sync).observe(power, { attributes: true, attributeFilter: ['aria-pressed'] });
  document.addEventListener('visibilitychange', () => { tick(); });
  stop.addEventListener('click', () => { if (on()) power.click(); });
  setInterval(tick, 1000);

  const saved = () => { const v = get('pa_gain'); return v === null ? null : Number(v); };
  function paint() {
    const v = saved();
    $('proSaved').textContent = v === null ? 'sin guardar' : '+' + v.toFixed(1) + ' dB';
    $('proLoad').disabled = v === null;
  }
  $('proSave').addEventListener('click', () => {
    if (!set('pa_gain', slider.value)) alert('El navegador no permitió guardar el ajuste.');
    paint();
  });
  $('proLoad').addEventListener('click', () => {
    const v = saved();
    if (v === null || !Number.isFinite(v)) return;
    if (v - Number(slider.value) > 6 && !confirm('Vas a subir el volumen más de 6 dB de golpe. ¿Continuar?')) return;
    slider.value = v;
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  });
  paint(); sync();
})();
