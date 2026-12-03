/* Control de gastos (app 1.10.0; 1.17.0: principales + «Los demás» plegable y elección para comparar mes a mes): cuánto se gasta por categoría, producto y centro de costo, mes a mes y en el año.
   Desde 1.11.0 también lista los respaldos pendientes (falta la factura o boleta, o el comprobante de pago de Mercado Pago).
   El servidor entrega los gastos en compacto (acción "control") y aquí se arman las vistas. Sin librerías. */
const Control = (() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const demo = new URLSearchParams(location.search).has('demo');
  const CLAVE = (demo ? 'cc-demo' : 'cc') + '.control';
  // Paleta categórica validada (daltonismo y contraste) sobre el fondo oscuro de la marca y sobre blanco. El orden es fijo.
  const COLORES = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9'];
  const GRIS = '#7b8794', DORADO = '#c99a3f', OTROS = 'Los demás', SIN_DETALLE = 'Sin detalle de producto', SIN_CECO = 'Sin centro de costo', SIN_CLASIFICAR = 'Sin clasificar';
  const DIMS = { cat: 'categoría', fam: 'familia', prod: 'producto', tipo: 'producto o servicio', ceco: 'centro de costo' };
  // Dimensiones que se cuentan por línea del documento (desglose), no por documento
  const POR_LINEA = { prod: 0, fam: 5, tipo: 4 };
  const ALCANCES = { oficina: 'Gastos de oficina', proyectos: 'Proyectos y servicios', todo: 'Todos los gastos' };
  const PLURAL = { cat: 'categorías', fam: 'familias', prod: 'productos', tipo: 'tipos', ceco: 'centros de costo' };
  // 1.17.0 (Cristian 03-12): el ranking muestra solo los principales (el resto va junto en "Los demás", que se despliega),
  // y se pueden elegir uno o más para ver su comportamiento mes a mes
  const PRINCIPALES = 6, MAX_ELEGIDOS = COLORES.length;
  // Meses de la tabla: 4 en el teléfono (cabe sin desplazarse), 6 en pantallas anchas
  const mesesTabla = () => (window.innerWidth < 480 ? 4 : 6);

  let ganchos = {}, D = null, cargando = false, error = null, detalle = null, verTodos = false, verPendientes = false, animar = true, volverA = null, focoPrevio = null;
  // Elegidos para comparar: [{ k, c }] — el color queda fijo mientras siga elegido (no cambia al quitar otro)
  let elegidos = [], buscando = false, textoBuscar = '', mesesTodos = false;
  const E = { alcance: 'oficina', dim: 'cat', periodo: 'mes', anio: null, mes: null };

  // ---------- Formato ----------
  const miles = n => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const clp = n => (n < 0 ? '-$' : '$') + miles(Math.abs(n));
  function corto(n) {
    const a = Math.abs(n);
    if (a >= 1e6) return '$' + (a / 1e6).toFixed(a >= 1e7 ? 1 : 2).replace('.', ',').replace(/,?0+$/, '') + ' M';
    if (a >= 10000) return '$' + Math.round(a / 1000) + ' k';
    if (a >= 1000) return '$' + (a / 1000).toFixed(1).replace('.', ',').replace(/,0$/, '') + ' k';
    return '$' + Math.round(a);
  }
  const nombreMes = m => MESES[Number(m.slice(5, 7)) - 1];
  const mesCorto = m => { const n = nombreMes(m); return n.charAt(0).toUpperCase() + n.slice(1, 3); };
  const mayus = s => s.charAt(0).toUpperCase() + s.slice(1);
  const pct = (a, b) => (b ? Math.round(a / b * 100) : 0);
  const pctTexto = (a, b) => { const p = pct(a, b); return (a > 0 && p === 0 ? '<1' : p) + '%'; };

  // ---------- Datos ----------
  function normalizar(r) {
    return {
      generado: r.generado, conDetalle: r.conDetalle || 0, cecos: r.cecos || {},
      gastos: (Array.isArray(r.gastos) ? r.gastos : []).filter(g => Array.isArray(g) && /^\d{4}-\d{2}-\d{2}/.test(String(g[1]))).map(g => ({
        id: String(g[0]), fecha: String(g[1]).slice(0, 10), mes: String(g[1]).slice(0, 7), cat: String(g[2] || 'Sin categoría'), ceco: String(g[3] || '') || SIN_CECO,
        prov: String(g[4] || ''), monto: Number(g[5]) || 0, det: String(g[6] || ''), mov: String(g[7] || ''),
        lineas: Array.isArray(g[8]) && g[8].length ? g[8].map(l => [String(l[0]), Number(l[1]) || 0, l[2], String(l[3] || ''), String(l[4] || ''), String(l[5] || '')]) : null,
        pend: Array.isArray(g[9]) ? g[9].map(String).filter(Boolean) : [] }))
    };
  }
  const esOficina = g => /^ADM/i.test(g.ceco);
  const enAlcance = g => E.alcance === 'todo' || (E.alcance === 'oficina') === esOficina(g);
  const delAnio = g => g.mes.slice(0, 4) === String(E.anio);

  /** Una fila por gasto (o por línea de producto) con la clave de la dimensión elegida. */
  function hechos(dim) {
    const filas = [];
    D.gastos.forEach(g => {
      if (!enAlcance(g)) return;
      if (dim in POR_LINEA) {
        if (!g.lineas) filas.push({ k: SIN_DETALLE, m: g.monto, g, linea: [SIN_DETALLE, g.monto, null, g.det] });
        else g.lineas.forEach(l => filas.push({ k: l[POR_LINEA[dim]] || SIN_CLASIFICAR, m: l[1], g, linea: l }));
      }
      else filas.push({ k: dim === 'cat' ? g.cat : g.ceco, m: g.monto, g });
    });
    return filas;
  }

  function anios() {
    const s = new Set(D.gastos.map(g => Number(g.mes.slice(0, 4))));
    return [...s].sort();
  }

  /** Meses del eje: desde el primero con gastos del año hasta el último (o el mes actual si es este año). */
  function mesesDelAnio() {
    const con = D.gastos.filter(delAnio).map(g => g.mes).sort();
    if (!con.length) return [];
    const hoy = new Date(), actual = hoy.getFullYear() + '-' + String(hoy.getMonth() + 1).padStart(2, '0');
    let fin = con[con.length - 1];
    if (actual.slice(0, 4) === String(E.anio) && actual > fin) fin = actual;
    const r = [];
    for (let m = Number(con[0].slice(5)); m <= Number(fin.slice(5)); m++) r.push(E.anio + '-' + String(m).padStart(2, '0'));
    return r;
  }

  const mesAnterior = m => { const a = Number(m.slice(0, 4)), n = Number(m.slice(5, 7)); return n === 1 ? (a - 1) + '-12' : a + '-' + String(n - 1).padStart(2, '0'); };

  function calcular() {
    const meses = mesesDelAnio(), todos = hechos(E.dim), H = todos.filter(h => delAnio(h.g));
    // Diciembre del año anterior: solo para comparar enero
    const dic = (E.anio - 1) + '-12', previoAnio = { total: 0, por: {} };
    todos.forEach(h => { if (h.g.mes === dic) { previoAnio.total += h.m; previoAnio.por[h.k] = (previoAnio.por[h.k] || 0) + h.m; } });
    const porClave = new Map();
    H.forEach(h => {
      let x = porClave.get(h.k);
      if (!x) porClave.set(h.k, x = { k: h.k, total: 0, meses: {}, docs: new Set(), hechos: [] });
      x.total += h.m;
      x.meses[h.g.mes] = (x.meses[h.g.mes] || 0) + h.m;
      x.docs.add(h.g.id);
      x.hechos.push(h);
    });
    const orden = [...porClave.values()].sort((a, b) => b.total - a.total || a.k.localeCompare(b.k, 'es'));
    // El color sigue a la entidad (su lugar en el año), no al mes que se esté mirando
    orden.forEach((x, i) => { x.color = i < COLORES.length && x.k !== SIN_DETALLE ? COLORES[i] : GRIS; x.serie = x.color !== GRIS; });
    // Si hay muchas entidades chicas (típico por producto), apilar 7 colores y un gran resto no dice nada: un solo color y manda el ranking
    const totalOrden = orden.reduce((t, x) => t + x.total, 0), cubren = orden.filter(x => x.serie).reduce((t, x) => t + x.total, 0);
    const unico = totalOrden > 0 && cubren / totalOrden < 0.6 ? { color: DORADO } : null;
    if (unico) orden.forEach(x => { x.color = DORADO; x.serie = false; });
    const totalMes = {}, docsMes = {};
    meses.forEach(m => { totalMes[m] = 0; docsMes[m] = new Set(); });
    H.forEach(h => { if (totalMes[h.g.mes] !== undefined) { totalMes[h.g.mes] += h.m; docsMes[h.g.mes].add(h.g.id); } });
    const totalAnio = orden.reduce((s, x) => s + x.total, 0);
    if (previoAnio.total) { totalMes[dic] = previoAnio.total; orden.forEach(x => { if (previoAnio.por[x.k]) x.meses[dic] = previoAnio.por[x.k]; }); }
    // Meses cerrados con gasto: base de todos los promedios (el mes en curso no cuenta mientras no termine)
    const hoy = new Date(), actual = hoy.getFullYear() + '-' + String(hoy.getMonth() + 1).padStart(2, '0');
    let base = meses.filter(m => totalMes[m] > 0 && m < actual);
    if (!base.length) base = meses.filter(m => totalMes[m] > 0);
    const promedio = x => (base.length ? base.reduce((s, m) => s + ((x ? x.meses[m] : totalMes[m]) || 0), 0) / base.length : 0);
    return { promedio, base, unico, meses, orden, totalMes, docsMes, totalAnio, series: orden.filter(x => x.serie), docsAnio: new Set(H.map(h => h.g.id)).size };
  }

  // ---------- Carga ----------
  async function abrir() {
    let previo = null;
    try { previo = JSON.parse(localStorage.getItem(CLAVE)); } catch (e) { previo = null; }
    try {
      if (!D && previo) D = normalizar(previo);
      animar = true;
      pintar();
    } catch (e) {                                       // copia guardada de otra versión o dañada: se descarta y se pide de nuevo
      try { localStorage.removeItem(CLAVE); } catch (x) { /* nada */ }
      D = null;
      pintar();
    }
    const reabrir = volverA;
    volverA = null;
    if (reabrir && D) abrirDetalle(reabrir);            // se vuelve de la ficha de un documento: sigue en el detalle donde estaba
    refrescar(false);
  }

  async function refrescar(avisar) {
    if (cargando) return;
    cargando = true; error = null;
    if (!D) pintar();
    try {
      const r = await Api.llamar('control', avisar ? { refrescar: true } : {}, { espera: 60000 });
      try { localStorage.setItem(CLAVE, JSON.stringify(r)); } catch (e) { /* sin espacio */ }
      const antes = D && D.generado;
      const nuevo = normalizar(r), anterior = D;
      cargando = false;
      animar = !antes;
      D = nuevo;
      try { pintar(); if (detalle) pintarDetalle(); } catch (e) { D = anterior; if (D) pintar(); throw new Error('Los datos del control no se pudieron mostrar'); }
      if (avisar && ganchos.toast) ganchos.toast('Actualizado');
    } catch (e) {
      cargando = false;
      error = e.message || 'No se pudo cargar';
      if (!D) pintar();
      else if (avisar && ganchos.toast) ganchos.toast(error, 5000);
    }
  }

  // ---------- Pintado ----------
  function segmentos() {
    const grupo = (id, valor, opciones) => {
      const el = $(id);
      el.innerHTML = opciones.map(o => `<button type="button" data-v="${o[0]}" aria-pressed="${o[0] === valor}">${esc(o[1])}</button>`).join('');
    };
    grupo('#ctAlcance', E.alcance, [['oficina', 'Oficina'], ['proyectos', 'Proyectos'], ['todo', 'Todo']]);
    grupo('#ctDim', E.dim, [['cat', 'Categoría'], ['fam', 'Familia'], ['prod', 'Producto'], ['tipo', 'Prod./servicio'], ['ceco', 'CeCo']]);
    const a = anios(), per = [['mes', 'Mes a mes'], ['anio', 'Año ' + E.anio]];
    grupo('#ctPeriodo', E.periodo, per);
    const sel = $('#ctAnio');
    sel.hidden = a.length < 2;
    sel.innerHTML = a.map(x => `<option value="${x}"${x === E.anio ? ' selected' : ''}>${x}</option>`).join('');
  }

  function pintar() {
    const hero = $('#ctHero'), cuerpo = $('#ctCuerpo'), pie = $('#ctPie');
    if (!hero) return;
    $('#ctFiltros').hidden = !D;
    if (!D) {
      cuerpo.innerHTML = ''; pie.textContent = '';
      hero.innerHTML = error
        ? `<div class="ct-vacio"><strong>No se pudo cargar el control</strong><span>${esc(error)}</span><button type="button" class="btn btn-principal btn-chico" id="ctReintentar">Reintentar</button></div>`
        : '<div class="ct-vacio"><span class="ct-pulso"></span><span>Cargando el control de gastos…</span></div>';
      const b = $('#ctReintentar');
      if (b) b.onclick = () => refrescar(true);
      return;
    }
    const a = anios();
    if (!a.length) {
      $('#ctFiltros').hidden = true;
      hero.innerHTML = '<div class="ct-vacio"><strong>Aún no hay gastos registrados</strong><span>Cuando registres boletas o facturas, aquí verás en qué se gasta.</span></div>';
      cuerpo.innerHTML = ''; pie.textContent = '';
      return;
    }
    if (!a.includes(E.anio)) E.anio = a[a.length - 1];
    const C = calcular();
    if (!E.mes || !C.meses.includes(E.mes)) {
      E.mes = [...C.meses].reverse().find(m => D.gastos.some(g => g.mes === m)) || C.meses[C.meses.length - 1];
    }
    segmentos();
    pintarHero(C);
    pintarCuerpo(C);
    const cobertura = cubierto();
    pie.innerHTML = `${cobertura.pct}% del gasto con detalle de producto (${cobertura.con} de ${cobertura.docs} documentos) · Actualizado ${esc(horaDe(D.generado))}`;
    animar = false;
  }

  function cubierto() {
    const g = D.gastos.filter(x => enAlcance(x) && delAnio(x));
    const total = g.reduce((s, x) => s + x.monto, 0), con = g.filter(x => x.lineas);
    return { docs: g.length, con: con.length, pct: pct(con.reduce((s, x) => s + x.monto, 0), total) };
  }
  const horaDe = iso => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)} ${iso.slice(11, 16)}` : '');

  function variacion(actual, previo, etiqueta) {
    if (!previo) return actual ? `<span class="ct-delta nuevo">Nuevo${etiqueta ? ' ' + esc(etiqueta) : ''}</span>` : '';
    const d = (actual - previo) / previo * 100, r = Math.round(d);
    if (Math.abs(d) < 0.5) return `<span class="ct-delta igual">= igual${etiqueta ? ' ' + esc(etiqueta) : ''}</span>`;
    // En un control de gastos, subir es lo que hay que mirar: flecha y signo, además del color
    return `<span class="ct-delta ${d > 0 ? 'sube' : 'baja'}">${d > 0 ? '▲ +' : '▼ −'}${Math.abs(r)}%${etiqueta ? ' ' + esc(etiqueta) : ''}</span>`;
  }

  function pintarHero(C) {
    const hero = $('#ctHero'), i = C.meses.indexOf(E.mes), previo = C.totalMes[mesAnterior(E.mes)] !== undefined ? mesAnterior(E.mes) : null;
    const conGasto = C.meses.filter(m => C.totalMes[m] > 0), promedio = C.promedio();
    const esMes = E.periodo === 'mes', total = esMes ? C.totalMes[E.mes] || 0 : C.totalAnio;
    let kpis, titulo, bajo = '';
    if (esMes) {
      titulo = `<div class="ct-nav"><button type="button" id="ctAntes" aria-label="Mes anterior"${i <= 0 ? ' disabled' : ''}>‹</button>
        <strong>${esc(mayus(nombreMes(E.mes)))} ${E.anio}</strong>
        <button type="button" id="ctDespues" aria-label="Mes siguiente"${i >= C.meses.length - 1 ? ' disabled' : ''}>›</button></div>`;
      bajo = previo ? variacion(total, C.totalMes[previo], 'vs. ' + nombreMes(previo)) : '';
      kpis = [['Promedio mensual', corto(promedio)], ['Acumulado ' + E.anio, corto(C.totalAnio)], ['Documentos', C.docsMes[E.mes] ? C.docsMes[E.mes].size : 0]];
    } else {
      const alto = conGasto.slice().sort((x, y) => C.totalMes[y] - C.totalMes[x])[0];
      titulo = `<div class="ct-nav"><strong>Año ${E.anio}</strong></div>`;
      bajo = conGasto.length ? `<span class="ct-delta igual">${conGasto.length} ${conGasto.length === 1 ? 'mes' : 'meses'} con gastos</span>` : '';
      kpis = [['Promedio mensual', corto(promedio)], ['Mes más alto', alto ? mesCorto(alto) + ' · ' + corto(C.totalMes[alto]) : '—'], ['Documentos', C.docsAnio]];
    }
    // Lo que más subió respecto del mes anterior (solo en la vista mensual)
    let aviso = '';
    if (esMes && previo) {
      const sube = C.orden.map(x => ({ x, d: (x.meses[E.mes] || 0) - (x.meses[previo] || 0) })).sort((p, q) => q.d - p.d)[0];
      if (sube && sube.d > 0) aviso = `<div class="ct-aviso"><span>Lo que más subió</span><strong>${esc(etiqueta(sube.x.k))}</strong><em>+${clp(sube.d)}</em></div>`;
    }
    hero.innerHTML = `<div class="ct-ceja">${esc(ALCANCES[E.alcance])} · por ${esc(DIMS[E.dim])}</div>
      ${titulo}
      <div class="ct-total"><strong id="ctNumero" data-n="${total}">${clp(animar ? 0 : total)}</strong>${bajo}</div>
      <div class="ct-kpis">${kpis.map(k => `<div><span>${esc(k[0])}</span><strong>${esc(k[1])}</strong></div>`).join('')}</div>
      ${esMes || C.unico ? '' : dona(C)}
      <div class="ct-grafico" id="ctGrafico">${barras(C.meses, C.series, C.orden.filter(x => !x.serie), C.totalMes, esMes ? E.mes : null, C.unico)}</div>
      <div class="ct-leyenda"${C.unico ? ' hidden' : ''}>${C.series.map(x => `<button type="button" data-k="${esc(x.k)}"><i style="background:${x.color}"></i>${esc(etiqueta(x.k))}</button>`).join('')}${
        C.orden.some(x => !x.serie) ? `<span><i style="background:${GRIS}"></i>${OTROS}</span>` : ''}</div>
      ${aviso}${sinCeco()}<div class="ct-tip" id="ctTip" hidden></div>`;
    if (animar) contar($('#ctNumero'), total);
    const antes = $('#ctAntes'), despues = $('#ctDespues');
    if (antes) antes.onclick = () => { E.mes = C.meses[i - 1]; animar = false; pintar(); };
    if (despues) despues.onclick = () => { E.mes = C.meses[i + 1]; animar = false; pintar(); };
    hero.querySelectorAll('.ct-leyenda button').forEach(b => { b.onclick = () => abrirDetalle(b.dataset.k); });
    const g = $('#ctGrafico');
    g.querySelectorAll('.ct-col').forEach(col => {
      const m = col.dataset.m;
      col.onclick = () => { if (E.periodo === 'mes' && m !== E.mes) { E.mes = m; animar = false; pintar(); } };
      col.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); col.onclick(); } };
      col.onpointerenter = e => { if (e.pointerType === 'mouse') tip(C, m, col); };
      col.onpointerleave = () => { $('#ctTip').hidden = true; };
    });
  }

  /** Un gasto sin centro de costo no se puede saber si es de oficina: queda en "Proyectos" y se avisa. */
  function sinCeco() {
    if (E.alcance === 'todo') return '';
    const g = D.gastos.filter(x => delAnio(x) && x.ceco === SIN_CECO);
    if (!g.length) return '';
    return `<div class="ct-aviso ct-ojo"><span>${g.length === 1 ? '1 documento' : g.length + ' documentos'} sin centro de costo (${clp(g.reduce((s, x) => s + x.monto, 0))}): ${
      (g.length === 1 ? (E.alcance === 'oficina' ? 'no está en esta vista' : 'está en esta vista') : (E.alcance === 'oficina' ? 'no están en esta vista' : 'están en esta vista'))} hasta que se ${g.length === 1 ? 'clasifique' : 'clasifiquen'}.</span></div>`;
  }

  function tip(C, m, col) {
    const t = $('#ctTip'), filas = C.series.filter(x => x.meses[m]).map(x => [x.color, etiqueta(x.k), x.meses[m]]);
    const otros = C.orden.filter(x => !x.serie).reduce((s, x) => s + (x.meses[m] || 0), 0);
    if (otros) filas.push([GRIS, OTROS, otros]);
    t.innerHTML = `<strong>${esc(mayus(nombreMes(m)))} · ${clp(C.totalMes[m] || 0)}</strong>` + filas.map(f =>
      `<div><i style="background:${f[0]}"></i><span>${esc(f[1])}</span><b>${clp(f[2])}</b></div>`).join('');
    t.hidden = false;
    const caja = $('#ctHero').getBoundingClientRect(), c = col.getBoundingClientRect();
    const x = Math.min(Math.max(c.left + c.width / 2 - caja.left - t.offsetWidth / 2, 8), caja.width - t.offsetWidth - 8);
    t.style.left = x + 'px';
    t.style.top = Math.max(c.top - caja.top - t.offsetHeight - 6, 8) + 'px';
  }

  function contar(el, hasta) {
    if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) { if (el) el.textContent = clp(hasta); return; }
    const t0 = performance.now(), dur = 700;
    const paso = t => {
      const p = Math.min((t - t0) / dur, 1), e = 1 - Math.pow(1 - p, 3);
      if (!el.isConnected) return;
      el.textContent = clp(hasta * e);
      if (p < 1) requestAnimationFrame(paso);
    };
    requestAnimationFrame(paso);
  }

  const etiqueta = k => k;
  const subCeco = k => (E.dim === 'ceco' && D.cecos[k] ? D.cecos[k] : '');

  /** Barras apiladas por mes. series: entidades con color; resto: van juntas como "Otros". elegido: mes destacado (o null). */
  function barras(meses, series, resto, totalMes, elegido, unico, fijo) {
    const W = 320, H = 168, base = 138, alto = 112, n = meses.length || 1, paso = W / n, ancho = Math.min(38, paso * 0.62);
    const max = Math.max(1, ...meses.map(m => totalMes[m] || 0));
    const activas = !fijo && elegido, muchos = meses.length > 8;
    let s = `<svg viewBox="0 0 ${W} ${H}"${activas ? '' : ' role="img"'} aria-label="Gasto por mes">`;
    [0.5, 1].forEach(f => { s += `<line class="ct-guia" x1="0" x2="${W}" y1="${base - alto * f}" y2="${base - alto * f}"/>`; });
    s += `<line class="ct-base" x1="0" x2="${W}" y1="${base}" y2="${base}"/>`;
    meses.forEach((m, i) => {
      const x = paso * i + (paso - ancho) / 2, total = totalMes[m] || 0, activo = !elegido || elegido === m;
      const partes = unico ? [[unico.color, total]] : series.map(x2 => [x2.color, x2.meses[m] || 0]);
      if (!unico) partes.push([GRIS, resto.reduce((t, x2) => t + (x2.meses[m] || 0), 0)]);
      const vivas = partes.filter(p => p[1] > 0);
      let y = base, cuerpo = '';
      vivas.forEach((p, j) => {
        const h = Math.max(p[1] / max * alto, 1.5), ultimo = j === vivas.length - 1, hh = Math.max(h - (ultimo ? 0 : 2), 1);
        y -= h;
        const r = ultimo ? Math.min(4, hh, ancho / 2) : 0;
        cuerpo += r
          ? `<path fill="${p[0]}" d="M${x},${y + hh}V${y + r}a${r},${r} 0 0 1 ${r},-${r}H${x + ancho - r}a${r},${r} 0 0 1 ${r},${r}V${y + hh}Z"/>`
          : `<rect fill="${p[0]}" x="${x}" y="${y + (ultimo ? 0 : 2)}" width="${ancho}" height="${hh}"/>`;
      });
      s += `<g class="ct-col${activo ? '' : ' tenue'}${elegido === m ? ' elegido' : ''}" data-m="${m}"${activas ? ' tabindex="0" role="button"' : ''} aria-label="${esc(mayus(nombreMes(m)))}: ${clp(total)}">
        <rect class="ct-toque" x="${paso * i}" y="0" width="${paso}" height="${H}"/>
        <g class="ct-crece" style="animation-delay:${i * 55}ms">${cuerpo}</g>
        <text class="ct-valor" x="${x + ancho / 2}" y="${Math.min(y, base) - 6}">${total && (!muchos || elegido === m || total === max) ? corto(total).replace('$', '') : ''}</text>
        <text class="ct-mes" x="${x + ancho / 2}" y="${base + 17}">${mesCorto(m)}</text></g>`;
    });
    return s + '</svg>';
  }

  function dona(C) {
    const R = 44, P = 2 * Math.PI * R, total = C.totalAnio || 1;
    const partes = C.series.map(x => [x.color, x.total, etiqueta(x.k)]);
    const otros = C.orden.filter(x => !x.serie).reduce((s, x) => s + x.total, 0);
    if (otros) partes.push([GRIS, otros, OTROS]);
    let acumulado = 0, arcos = '';
    partes.forEach((p, i) => {
      const largo = p[1] / total * P, hueco = partes.length > 1 ? 2 : 0;
      if (largo > hueco) {
        arcos += `<circle class="ct-arco" r="${R}" cx="60" cy="60" stroke="${p[0]}" stroke-dasharray="${largo - hueco} ${P - largo + hueco}" stroke-dashoffset="${-acumulado}" style="animation-delay:${i * 70}ms"/>`;
      }
      acumulado += largo;
    });
    return `<div class="ct-dona"><svg viewBox="0 0 120 120" role="img" aria-label="Participación en el año"><g transform="rotate(-90 60 60)">${arcos}</g>
      <text class="ct-dona-a" x="60" y="56">${E.anio}</text><text class="ct-dona-b" x="60" y="72">${corto(C.totalAnio)}</text></svg>
      <ul>${partes.slice(0, 5).map(p => `<li><i style="background:${p[0]}"></i><span>${esc(p[2])}</span><b>${pctTexto(p[1], total)}</b></li>`).join('')}</ul></div>`;
  }

  function chispa(x, meses, max) {
    const w = 5, g = 2, h = 20;
    return `<svg class="ct-chispa" viewBox="0 0 ${meses.length * (w + g) - g} ${h}" aria-hidden="true">` + meses.map((m, i) => {
      const v = x.meses[m] || 0, a = v ? Math.max(v / max * h, 2) : 1;
      return `<rect x="${i * (w + g)}" y="${h - a}" width="${w}" height="${a}" rx="1" class="${m === E.mes && E.periodo === 'mes' ? 'hoy' : ''}${v ? '' : ' cero'}"/>`;
    }).join('') + '</svg>';
  }

  function pintarCuerpo(C) {
    const cuerpo = $('#ctCuerpo'), esMes = E.periodo === 'mes', previo = C.totalMes[mesAnterior(E.mes)] !== undefined ? mesAnterior(E.mes) : null;
    const valor = x => (esMes ? x.meses[E.mes] || 0 : x.total), total = esMes ? C.totalMes[E.mes] || 0 : C.totalAnio;
    // Solo lo que tuvo gasto en el período; lo que dejó de comprarse va en una nota, no como filas en $0
    const filas = C.orden.filter(x => valor(x) > 0).sort((a, b) => valor(b) - valor(a) || b.total - a.total);
    const ceros = esMes && previo ? C.orden.filter(x => !valor(x) && x.meses[previo]) : [];
    const tope = Math.max(1, ...filas.map(valor)), plegar = filas.length > PRINCIPALES + 1, limite = verTodos || !plegar ? filas.length : PRINCIPALES;
    let s = pendientes() + `<div class="seccion-titulo"><h2>${esMes ? esc(mayus(nombreMes(E.mes))) : 'Año ' + E.anio} · por ${esc(DIMS[E.dim])}</h2></div>`;
    if (!filas.length) s += '<div class="ct-tarjeta ct-nada">Sin gastos en este período</div>';
    else {
      const resto = filas.slice(limite), vResto = resto.reduce((t, x) => t + valor(x), 0);
      const demas = resto.length ? `<li><button type="button" class="ct-fila ct-demas" id="ctVerTodos" aria-expanded="false">
          <i class="ct-punto" style="background:${GRIS}"></i>
          <span class="ct-nombre">${OTROS} (${resto.length})</span>
          <span class="ct-monto">${clp(vResto)}</span>
          <span class="ct-sub">${esc(pctTexto(vResto, total))} del total</span>
          <span class="ct-lado"><span class="ct-abrir">Ver desglose ›</span></span>
          <span class="ct-barra"><b style="width:${Math.min(Math.max(vResto / tope * 100, 1.5), 100)}%;background:${GRIS}"></b></span>
        </button></li>` : '';
      s += '<ul class="ct-ranking">' + filas.slice(0, limite).map((x, n) => {
        const v = valor(x), maxSerie = Math.max(1, ...C.meses.map(m => x.meses[m] || 0));
        const sub = [pctTexto(v, total) + ' del total', esMes ? '' : 'prom. ' + corto(C.promedio(x)) + '/mes', subCeco(x.k)].filter(Boolean).join(' · ');
        return `<li><button type="button" class="ct-fila" data-k="${esc(x.k)}" style="animation-delay:${animar ? n * 35 : 0}ms">
          <i class="ct-punto" style="background:${x.color}"></i>
          <span class="ct-nombre">${esc(etiqueta(x.k))}</span>
          <span class="ct-monto">${clp(v)}</span>
          <span class="ct-sub">${esc(sub)}</span>
          <span class="ct-lado">${esMes && previo ? variacion(v, x.meses[previo] || 0) : ''}${chispa(x, C.meses, maxSerie)}</span>
          <span class="ct-barra"><b style="width:${Math.max(v / tope * 100, v ? 1.5 : 0)}%;background:${x.color}"></b></span>
        </button></li>`;
      }).join('') + demas + '</ul>';
      if (verTodos && plegar) s += `<button type="button" class="btn-texto bloque" id="ctVerTodos" aria-expanded="true">Ver solo los principales</button>`;
      if (ceros.length) {
        s += `<p class="ct-nota">Sin gasto en ${esc(nombreMes(E.mes))}: ${ceros.length === 1 ? '1 que' : ceros.length + ' que'} sí ${ceros.length === 1 ? 'tuvo' : 'tuvieron'} en ${
          esc(nombreMes(previo))} (${clp(ceros.reduce((t, x) => t + x.meses[previo], 0))}).</p>`;
      }
    }
    s += evolucion(C) + matriz(C);
    cuerpo.innerHTML = s;
    enlazarEvolucion(C);
    cuerpo.querySelectorAll('[data-k]').forEach(b => { b.onclick = () => abrirDetalle(b.dataset.k); });
    cuerpo.querySelectorAll('[data-pend]').forEach(b => {
      b.onclick = () => {
        const g = D.gastos.find(z => z.id === b.dataset.pend);
        if (g && ganchos.abrirRegistro) ganchos.abrirRegistro({ id: g.id, fecha: g.fecha, proveedor: g.prov, detalle: g.det, monto: g.monto, categoria: g.cat, ceco: g.ceco, movimiento: g.mov });
      };
    });
    const vp = $('#ctVerPendientes');
    if (vp) vp.onclick = () => { verPendientes = !verPendientes; animar = false; pintar(); };
    const todos = $('#ctVerTodos');
    if (todos) todos.onclick = () => { verTodos = !verTodos; animar = false; pintar(); const b = $('#ctVerTodos'); if (b) { b.focus({ preventScroll: true }); b.scrollIntoView({ block: 'nearest' }); } };
    const mt = $('#ctMesesTodos');
    if (mt) mt.onclick = () => { mesesTodos = !mesesTodos; animar = false; pintar(); const b = $('#ctMesesTodos'); if (b) b.focus({ preventScroll: true }); };
  }

  /**
   * Respaldos pendientes del año (todos los gastos, sin importar el filtro Oficina/Proyectos): la factura o boleta y,
   * si se pagó con Mercado Pago, su comprobante de pago. Al agregar la página que falta, sale solo de la lista (las marcas a mano
   * de A&F, como facturas que no suman el monto, las quita quien las puso).
   */
  function pendientes() {
    const g = D.gastos.filter(x => delAnio(x) && x.pend.length).sort((a, b) => (a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0));
    if (!g.length) return '';
    const total = g.reduce((s, x) => s + x.monto, 0), limite = verPendientes ? g.length : 5;
    return `<div class="ct-tarjeta ct-pend">
      <div class="ct-pend-cab"><svg class="ico"><use href="#i-alerta"/></svg><div><strong>${g.length === 1 ? '1 respaldo pendiente' : g.length + ' respaldos pendientes'} · ${clp(total)}</strong>
        <span>Cada gasto va con su factura o boleta y, si se pagó con Mercado Pago, con su comprobante de pago (o su cargo en la cartola, ya asociado por Conciliación). Toca uno y usa «Respaldos» para agregar la página que falta.</span></div></div>
      <ul class="lista">${g.slice(0, limite).map(x => `<li><button type="button" class="fila-registro" data-pend="${esc(x.id)}">
        <span class="lista-prov">${esc(x.prov || x.det || x.id)}</span><span class="lista-monto">${clp(x.monto)}</span>
        <span class="lista-sub">${esc(x.fecha.slice(8, 10) + '-' + x.fecha.slice(5, 7))} · ${esc(x.id)} · ${esc(x.pend.join(' · '))}</span><span></span></button></li>`).join('')}</ul>
      ${g.length > 5 ? `<button type="button" class="btn-texto bloque" id="ctVerPendientes">${verPendientes ? 'Ver menos' : 'Ver los ' + g.length}</button>` : ''}</div>`;
  }

  /** Elegidos que existen en la vista actual, con su entidad calculada. */
  const vivos = C => elegidos.map(e => ({ c: e.c, x: C.orden.find(o => o.k === e.k) })).filter(e => e.x);
  const sinTildes = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  /** Selector para ver el comportamiento de uno o más (chips + buscador) y, si hay elegidos, su gráfico mes a mes. */
  function evolucion(C) {
    if (C.meses.length < 2 || !C.orden.length) return '';
    elegidos = elegidos.filter(e => C.orden.some(o => o.k === e.k));
    const sel = vivos(C), plural = PLURAL[E.dim];
    const chips = sel.map(e => `<button type="button" class="ct-chip" data-quitar="${esc(e.x.k)}" aria-label="Quitar ${esc(etiqueta(e.x.k))}">
      <i style="background:${e.c}"></i><span>${esc(etiqueta(e.x.k))}</span><b aria-hidden="true">×</b></button>`).join('');
    let s = `<div class="seccion-titulo"><h2>Mes a mes · ${E.anio}</h2></div>
      <div class="ct-tarjeta ct-elegir">
        ${sel.length ? '' : `<p>Elige uno o más ${esc(plural)} para ver su comportamiento mes a mes.</p>`}
        <div class="ct-chips">${chips}<button type="button" class="ct-chip-mas" id="ctElegir" aria-expanded="${buscando}">${buscando ? 'Cerrar' : sel.length ? '+ Agregar' : 'Elegir ' + esc(plural)}</button>${
          sel.length ? '<button type="button" class="btn-texto suave" id="ctQuitarTodos">Quitar todos</button>' : ''}</div>
        ${buscando ? `<div class="ct-buscar"><div class="campo"><input type="search" id="ctBuscar" placeholder="Buscar ${esc(DIMS[E.dim])}" aria-label="Buscar ${esc(DIMS[E.dim])}" value="${esc(textoBuscar)}" autocomplete="off"></div>
          <ul class="ct-opciones" id="ctOpciones">${opciones(C)}</ul></div>` : ''}
      </div>`;
    if (sel.length) {
      const meses = {}, series = sel.map(e => ({ color: e.c, meses: e.x.meses }));
      C.meses.forEach(m => { meses[m] = sel.reduce((t, e) => t + (e.x.meses[m] || 0), 0); });
      s += `<div class="ct-hero ct-evol"><div class="ct-ceja">${sel.length === 1 ? esc(etiqueta(sel[0].x.k)) : sel.length + ' ' + esc(plural) + ' elegidos'} · ${E.anio}</div>
        <div class="ct-grafico">${barras(C.meses, series, [], meses, E.periodo === 'mes' ? E.mes : null, sel.length === 1 ? { color: sel[0].c } : null, true)}</div>
        ${sel.length > 1 ? `<div class="ct-leyenda">${sel.map(e => `<span><i style="background:${e.c}"></i>${esc(etiqueta(e.x.k))}</span>`).join('')}</div>` : ''}</div>`;
    }
    return s;
  }

  /** Lista del buscador: los del año ordenados por monto; si no se escribe nada, los 30 principales. */
  function opciones(C) {
    const q = sinTildes(textoBuscar.trim()), todas = C.orden.filter(x => !q || sinTildes(etiqueta(x.k)).includes(q)), max = 30;
    if (!todas.length) return '<li class="ct-sin">Sin resultados</li>';
    const marcado = new Set(elegidos.map(e => e.k));
    return todas.slice(0, max).map(x => `<li><button type="button" data-elegir="${esc(x.k)}" aria-pressed="${marcado.has(x.k)}">
      <i class="ct-check" aria-hidden="true"></i><span>${esc(etiqueta(x.k))}</span><b>${corto(x.total)}</b></button></li>`).join('') +
      (todas.length > max ? `<li class="ct-sin">y ${todas.length - max} más: escribe para buscar</li>` : '');
  }

  function enlazarEvolucion(C) {
    const cuerpo = $('#ctCuerpo'), repintar = () => { animar = false; pintar(); };
    const el = $('#ctElegir');
    if (el) el.onclick = () => { buscando = !buscando; repintar(); const b = $(buscando ? '#ctBuscar' : '#ctElegir'); if (b) b.focus(); };
    const qt = $('#ctQuitarTodos');
    if (qt) qt.onclick = () => { elegidos = []; repintar(); const b = $('#ctElegir'); if (b) b.focus(); };
    cuerpo.querySelectorAll('[data-quitar]').forEach(b => { b.onclick = () => { elegidos = elegidos.filter(e => e.k !== b.dataset.quitar); repintar(); const f = $('#ctElegir'); if (f) f.focus(); }; });
    const enlazarOpciones = () => cuerpo.querySelectorAll('[data-elegir]').forEach(b => {
      b.onclick = () => {
        const k = b.dataset.elegir;
        if (elegidos.some(e => e.k === k)) elegidos = elegidos.filter(e => e.k !== k);
        else {
          if (elegidos.length >= MAX_ELEGIDOS) { if (ganchos.toast) ganchos.toast('Puedes comparar hasta ' + MAX_ELEGIDOS + ' a la vez'); return; }
          elegidos.push({ k, c: COLORES.find(c => !elegidos.some(e => e.c === c)) });
        }
        repintar();
        const igual = [...document.querySelectorAll('#ctOpciones [data-elegir]')].find(o => o.dataset.elegir === k);
        if (igual) igual.focus({ preventScroll: true });
      };
    });
    enlazarOpciones();
    const bu = $('#ctBuscar');
    if (bu) bu.oninput = () => { textoBuscar = bu.value; $('#ctOpciones').innerHTML = opciones(C); enlazarOpciones(); };
  }

  /**
   * Tabla mes a mes (también es la vista de tabla del gráfico): intensidad = monto dentro de la tabla.
   * Filas: los elegidos o, si no hay, los 5 principales del año + "Los demás". Columnas: en "Mes a mes", los 6 meses
   * que terminan en el mes mirado (con opción de ver el año completo); en la vista anual, todo el año.
   */
  function matriz(C) {
    if (C.meses.length < 2 || !C.orden.length) return '';
    const sel = vivos(C);
    let meses = C.meses, cortados = false;
    const N = mesesTabla();
    if (E.periodo === 'mes' && !mesesTodos && meses.length > N) {
      const fin = Math.max(meses.indexOf(E.mes) + 1, N);
      meses = meses.slice(fin - N, fin); cortados = true;
    }
    let filas, pie;
    if (sel.length) {
      filas = sel.map(e => ({ nombre: etiqueta(e.x.k), k: e.x.k, meses: e.x.meses, total: e.x.total, color: e.c }));
      const tm = {};
      C.meses.forEach(m => { tm[m] = sel.reduce((t, e) => t + (e.x.meses[m] || 0), 0); });
      pie = { nombre: sel.length === 1 ? 'Total' : 'Total elegidos', meses: tm, total: sel.reduce((t, e) => t + e.x.total, 0) };
    } else {
      // Los 5 que más gastaron en los meses que se ven (no en el año): así no aparecen filas vacías
      const enVista = x => meses.reduce((t, m) => t + (x.meses[m] || 0), 0);
      const ord = C.orden.filter(x => enVista(x) > 0).sort((a, b) => enVista(b) - enVista(a));
      const arriba = ord.slice(0, 5), resto = C.orden.filter(x => !arriba.includes(x)), nResto = ord.length - arriba.length;
      filas = arriba.map(x => ({ nombre: etiqueta(x.k), k: x.k, meses: x.meses, total: x.total }));
      if (resto.length) {
        const ms = {};
        resto.forEach(x => Object.keys(x.meses).forEach(m => { ms[m] = (ms[m] || 0) + x.meses[m]; }));
        filas.push({ nombre: nResto ? `${OTROS} (${nResto})` : OTROS, k: null, meses: ms, total: resto.reduce((s, x) => s + x.total, 0) });
      }
      pie = { nombre: 'Total', meses: C.totalMes, total: C.totalAnio };
    }
    const max = Math.max(1, ...filas.map(f => Math.max(0, ...meses.map(m => f.meses[m] || 0))));
    const celda = v => {
      if (!v) return '<td class="cero">–</td>';
      const a = 0.1 + 0.75 * Math.sqrt(v / max);
      return `<td style="background:rgba(201,154,63,${a.toFixed(2)})" title="${clp(v)}">${corto(v).replace('$', '')}</td>`;
    };
    const nombre = f => (f.color ? `<i style="background:${f.color}"></i>` : '') + esc(f.nombre);
    const cambio = E.periodo === 'mes' && C.meses.length > N
      ? `<button type="button" class="btn-texto" id="ctMesesTodos">${cortados ? 'Ver todo el año' : 'Ver solo ' + N + ' meses'}</button>` : '';
    return `<div class="ct-tarjeta ct-matriz"><table><thead><tr><th>${esc(mayus(DIMS[E.dim]))}</th>${meses.map(m => `<th${m === E.mes && E.periodo === 'mes' ? ' class="hoy"' : ''}>${mesCorto(m)}</th>`).join('')}<th>Año</th></tr></thead>
      <tbody>${filas.map(f => `<tr><th>${f.k ? `<button type="button" data-k="${esc(f.k)}">${nombre(f)}</button>` : nombre(f)}</th>${meses.map(m => celda(f.meses[m] || 0)).join('')}<td class="total">${corto(f.total).replace('$', '')}</td></tr>`).join('')}</tbody>
      <tfoot><tr><th>${esc(pie.nombre)}</th>${meses.map(m => `<td>${pie.meses[m] ? corto(pie.meses[m]).replace('$', '') : '–'}</td>`).join('')}<td class="total">${corto(pie.total).replace('$', '')}</td></tr></tfoot></table>
      <div class="ct-matriz-pie"><p>Montos en pesos, con IVA. k = miles · M = millones. «Año» = acumulado ${E.anio}.</p>${cambio}</div></div>`;
  }

  // ---------- Detalle de una categoría, producto o centro de costo ----------
  function abrirDetalle(k) {
    if (detalle) return;
    detalle = k;
    if (!pintarDetalle()) return;
    focoPrevio = document.activeElement;
    $('#capaControl').hidden = false;
    $('#capaControl').scrollTop = 0;
    if (ganchos.abrirCapa) ganchos.abrirCapa('control');
    $('#ctCerrar').focus();
  }

  function ocultarDetalle() {
    detalle = null;
    const c = $('#capaControl');
    if (c) c.hidden = true;
    if (focoPrevio && focoPrevio.isConnected) focoPrevio.focus();
    focoPrevio = null;
  }

  function agrupar(hs, clave) {
    const m = new Map();
    hs.forEach(h => { const k = clave(h); if (!k) return; const x = m.get(k) || { k, t: 0, n: new Set() }; x.t += h.m; x.n.add(h.g.id); m.set(k, x); });
    return [...m.values()].sort((a, b) => b.t - a.t);
  }

  function pintarDetalle() {
    const C = calcular(), x = C.orden.find(o => o.k === detalle);
    if (!x) { detalle = null; return false; }
    const esMes = E.periodo === 'mes', previo = C.totalMes[mesAnterior(E.mes)] !== undefined ? mesAnterior(E.mes) : null;
    const hs = x.hechos.filter(h => !esMes || h.g.mes === E.mes), v = hs.reduce((s, h) => s + h.m, 0);
    const totalPeriodo = esMes ? C.totalMes[E.mes] || 0 : C.totalAnio;
    const periodo = esMes ? mayus(nombreMes(E.mes)) + ' ' + E.anio : 'Año ' + E.anio;
    const lista = (titulo, filas, max) => (filas.length ? `<h3>${esc(titulo)}</h3><ul class="ct-mini">${filas.slice(0, max).map(f =>
      `<li><span>${esc(f.k)}</span><b>${clp(f.t)}</b><i><u style="width:${Math.max(f.t / filas[0].t * 100, 2)}%;background:${x.color}"></u></i></li>`).join('')}</ul>${
      filas.length > max ? `<p class="ct-mas">y ${filas.length - max} más</p>` : ''}` : '');
    let productos = '';
    if (E.dim === 'fam' || E.dim === 'tipo') {
      // Productos de esta familia, o de este tipo (producto o servicio)
      productos = lista('Productos', agrupar(hs, h => (h.linea ? h.linea[0] : '')), 10);
      if (E.dim === 'tipo') productos = lista('Familias', agrupar(hs, h => (h.linea ? h.linea[5] || SIN_CLASIFICAR : '')), 8) + productos;
    } else if (E.dim !== 'prod') {
      // Productos dentro de esta categoría o centro de costo (según el desglose de cada documento)
      const lineas = [];
      hs.forEach(h => (h.g.lineas || [[SIN_DETALLE, h.g.monto]]).forEach(l => lineas.push({ k: l[0], m: l[1], g: h.g })));
      productos = lista('Productos', agrupar(lineas, h => h.k), 10);
    }
    const docs = new Map();
    hs.forEach(h => { const d = docs.get(h.g.id) || { g: h.g, m: 0, lineas: [] }; d.m += h.m; if (h.linea) d.lineas.push(h.linea); docs.set(h.g.id, d); });
    const listaDocs = [...docs.values()].sort((a, b) => (a.g.fecha < b.g.fecha ? 1 : a.g.fecha > b.g.fecha ? -1 : b.m - a.m));
    $('#ctDetTitulo').textContent = etiqueta(x.k);
    $('#ctDetCuerpo').innerHTML = `<div class="ct-hero ct-hero-det">
        <div class="ct-ceja">${esc(mayus(DIMS[E.dim]))} · ${esc(periodo)}${subCeco(x.k) ? ' · ' + esc(subCeco(x.k)) : ''}</div>
        <div class="ct-total"><strong>${clp(v)}</strong>${esMes && previo ? variacion(v, x.meses[previo] || 0, 'vs. ' + nombreMes(previo)) : ''}</div>
        <div class="ct-kpis"><div><span>Del total</span><strong>${pctTexto(v, totalPeriodo)}</strong></div>
          <div><span>Promedio mensual</span><strong>${corto(C.promedio(x))}</strong></div>
          <div><span>Acumulado ${E.anio}</span><strong>${corto(x.total)}</strong></div></div>
        <div class="ct-grafico">${barras(C.meses, [], [], x.meses, esMes ? E.mes : null, { color: x.color === GRIS ? DORADO : x.color }, true)}</div>
      </div>
      <div class="ct-det-listas">${productos}${E.dim !== 'cat' ? lista('Categorías', agrupar(hs, h => h.g.cat), 6) : ''}${lista('Proveedores', agrupar(hs, h => h.g.prov), 6)}
      <h3>Documentos · ${esc(periodo)} (${listaDocs.length})</h3>
      <ul class="lista ct-docs">${listaDocs.slice(0, 60).map(d => `<li><button type="button" class="fila-registro" data-id="${esc(d.g.id)}">
        <span class="lista-prov">${esc(d.g.prov || d.g.det || d.g.id)}</span><span class="lista-monto">${clp(d.m)}</span>
        <span class="lista-sub">${esc(d.g.fecha.slice(8, 10) + '-' + d.g.fecha.slice(5, 7))} · ${esc(d.g.id)} · ${esc(d.lineas.length ? d.lineas.map(l => l[3] || l[0]).join(', ') : d.g.det)}</span>
        ${d.m !== d.g.monto ? `<span class="chip">de ${clp(d.g.monto)}</span>` : d.g.pend.length ? '<span class="chip chip-ambar">Respaldo pendiente</span>' : '<span></span>'}</button></li>`).join('')}</ul></div>`;
    $('#ctDetCuerpo').querySelectorAll('[data-id]').forEach(b => {
      b.onclick = () => {
        const g = D.gastos.find(z => z.id === b.dataset.id);
        if (!g || !ganchos.cerrarCapa) return;
        const clave = detalle;
        ganchos.cerrarCapa(() => (volverA = clave, ganchos.abrirRegistro({ id: g.id, fecha: g.fecha, proveedor: g.prov, detalle: g.det, monto: g.monto, categoria: g.cat, ceco: g.ceco, movimiento: g.mov })));
      };
    });
    return true;
  }

  // ---------- Inicio ----------
  function iniciar(g) {
    ganchos = g || {};
    const al = (id, fn) => { const el = $(id); if (el) el.addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (b) fn(b.dataset.v); }); };
    const cambiar = (campo, v) => {
      if (E[campo] === v) return;
      E[campo] = v; verTodos = false; animar = true;
      if (campo === 'dim') { elegidos = []; buscando = false; textoBuscar = ''; }   // lo elegido es de otra dimensión
      pintar();
    };
    al('#ctAlcance', v => cambiar('alcance', v));
    al('#ctDim', v => cambiar('dim', v));
    al('#ctPeriodo', v => cambiar('periodo', v));
    const sel = $('#ctAnio');
    if (sel) sel.onchange = () => { E.anio = Number(sel.value); E.mes = null; animar = true; pintar(); };
    const r = $('#ctRefrescar');
    if (r) r.onclick = () => refrescar(true);
    let ancho = window.innerWidth < 480;
    window.addEventListener('resize', () => { const a = window.innerWidth < 480; if (a !== ancho && D && $('#v-control.activa')) { ancho = a; animar = false; pintar(); } else ancho = a; });
    const c = $('#ctCerrar');
    if (c) c.onclick = () => (ganchos.cerrarCapa ? ganchos.cerrarCapa() : ocultarDetalle());
  }

  /** Solo para las pruebas: pinta con una respuesta dada. */
  function _probar(r) { D = normalizar(r); animar = false; pintar(); }

  return { iniciar, abrir, ocultarDetalle, _probar };
})();
