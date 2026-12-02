/* Comunicación con el servidor (Apps Script de la cuenta de Telconsulting) y cola sin conexión. */
const Api = (() => {
  const demo = new URLSearchParams(location.search).has('demo');
  const CLAVE = demo ? 'cc-demo.config' : 'cc.config';

  class ErrorApi extends Error {
    constructor(mensaje, codigo, datos) { super(mensaje); this.codigo = codigo; this.datos = datos; }
  }

  function config() {
    try { return JSON.parse(localStorage.getItem(CLAVE)) || {}; } catch (e) { return {}; }
  }
  function guardarConfig(cambios) {
    localStorage.setItem(CLAVE, JSON.stringify(Object.assign(config(), cambios)));
  }
  const configurada = () => demo || !!(config().url && config().token);

  async function llamar(accion, datos = {}, { espera = 60000 } = {}) {
    if (demo) return Demo.responder(accion, datos);
    const { url, token } = config();
    if (!url || !token) throw new ErrorApi('Falta vincular la app con Drive (Ajustes)', 'config');
    if (!navigator.onLine) throw new ErrorApi('Sin conexión a internet', 'red');
    const control = new AbortController(), reloj = setTimeout(() => control.abort(), espera);
    let respuesta;
    try {
      // Cuerpo en texto plano: evita la verificación previa (CORS) que Apps Script no responde.
      respuesta = await fetch(url, {
        method: 'POST', body: JSON.stringify(Object.assign({ accion, token }, datos)),
        signal: control.signal, redirect: 'follow', cache: 'no-store'
      });
    } catch (e) {
      throw new ErrorApi(e.name === 'AbortError' ? 'El servidor tardó demasiado en responder' : 'Sin conexión con el servidor', 'red');
    } finally {
      clearTimeout(reloj);
    }
    const texto = await respuesta.text();
    let j;
    try { j = JSON.parse(texto); } catch (e) {
      throw new ErrorApi(respuesta.ok ? 'Respuesta inesperada: revisa la dirección del servidor en Ajustes'
        : 'Error del servidor (' + respuesta.status + ')', 'servidor');
    }
    if (!j.ok) throw new ErrorApi(j.error || 'Error del servidor', j.codigo || 'servidor', j);
    return j;
  }

  // ---------- Cola sin conexión ----------

  /** Guarda un envío para cuando vuelva la conexión. accion: 'guardar' (documento) o 'entregarTarjeta' (acta). */
  async function encolar(payload, accion) {
    const id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await DB.guardar('cola', id, { id, accion: accion || 'guardar', payload, creado: new Date().toISOString(), intentos: 0 });
    return id;
  }

  const pendientes = async () => (await DB.todos('cola')) || [];

  /** Envía lo que esté en cola, de a un envío a la vez. Los que fallaron 3 veces solo se reintentan a pedido. */
  let envioEnCurso = null;
  function enviarCola(alAvanzar, incluirBloqueados, guardarRepetidos) {
    if (demo) return Promise.resolve(0);
    if (!envioEnCurso) {
      envioEnCurso = enviarPendientes(alAvanzar, !!incluirBloqueados, !!guardarRepetidos).finally(() => { envioEnCurso = null; });
    }
    return envioEnCurso;
  }

  const enVuelo = new Set();          // envíos que la app está mandando ahora mismo (la cola no los repite en paralelo)

  /**
   * Envía YA un elemento de la cola (el acta recién firmada: se guarda primero en el teléfono y después se manda).
   * Bien → se borra de la cola y devuelve la respuesta. Sin red o sin respuesta → queda en la cola y lanza el error.
   * El servidor la rechaza → se saca de la cola y lanza el error (para corregir los datos en pantalla).
   */
  async function enviarUno(id, espera) {
    const item = await DB.leer('cola', id);
    if (!item) throw new ErrorApi('El envío ya no está en el teléfono', 'servidor');
    enVuelo.add(id);
    try {
      const r = await llamar(item.accion || 'guardar', item.payload, { espera: espera || 150000 });
      await DB.borrar('cola', id);
      return r;
    } catch (e) {
      if (e.codigo !== 'red' && e.codigo !== 'config' && e.codigo !== 'clave') await DB.borrar('cola', id);
      throw e;
    } finally {
      enVuelo.delete(id);
    }
  }

  async function enviarPendientes(alAvanzar, incluirBloqueados, guardarRepetidos) {
    let enviados = 0;
    for (const item of await pendientes()) {
      if (enVuelo.has(item.id)) continue;
      if ((item.intentos || 0) >= 3 && !incluirBloqueados) continue;
      if (item.duplicado && !guardarRepetidos) continue;     // un "parecido" solo se guarda si la persona lo confirma
      try {
        const payload = item.duplicado ? Object.assign({}, item.payload, { forzar: true }) : item.payload;
        // Las actas llevan su idCliente: si ya habían llegado, el servidor devuelve la misma (no se duplican)
        const r = await llamar(item.accion || 'guardar', payload, { espera: 150000 });
        await DB.borrar('cola', item.id);
        enviados++;
        if (alAvanzar) alAvanzar(r, item, null);
      } catch (e) {
        if (e.codigo === 'red' || e.codigo === 'config' || e.codigo === 'clave') break;
        if (e.codigo === 'duplicado') {
          const dup = e.datos && e.datos.duplicado;
          if (dup && dup.mismoArchivo) {          // ya había llegado (se perdió la respuesta): no se repite
            await DB.borrar('cola', item.id);
            if (alAvanzar) alAvanzar(null, item, e);
            continue;
          }
          item.intentos = 3;                      // parecido a otro registro: queda retenido hasta que la persona decida
          item.duplicado = dup || true;
          item.ultimoError = dup ? `parece repetido de ${dup.id} (${dup.motivo})` : 'parece repetido';
          await DB.guardar('cola', item.id, item);
          continue;
        }
        item.intentos = (item.intentos || 0) + 1;
        item.ultimoError = e.message;
        await DB.guardar('cola', item.id, item);
      }
    }
    return enviados;
  }

  const descartar = id => DB.borrar('cola', id);

  return { demo, ErrorApi, config, guardarConfig, configurada, llamar, encolar, enviarUno, pendientes, enviarCola, descartar };
})();

/* Respuestas simuladas para probar la app sin servidor (?demo). */
const Demo = (() => {
  const espera = ms => new Promise(r => setTimeout(r, ms));
  let correlativo = 7;
  const listas = {
    movimientos: ['Desembolso MP', 'Ingreso caja chica', 'Rendición Santander'],
    tiposDoc: ['Boleta electrónica', 'Factura electrónica', 'Factura exenta electrónica', 'Boleta manual',
      'Comprobante de pago', 'Comprobante de transferencia', 'Nota de crédito', 'Guía de despacho', 'Otro'],
    categorias: [
      { nombre: 'Alimentación equipo', ceco: 'ADMVTA-GASVAR-GASADM' }, { nombre: 'Atención a clientes', ceco: 'ADMTVA-GASVAR-GASCOM' },
      { nombre: 'Movilización y estacionamiento', ceco: '' }, { nombre: 'Combustible', ceco: '' },
      { nombre: 'Materiales y ferretería', ceco: '' }, { nombre: 'Insumos de oficina', ceco: 'ADMVTA-GASVAR-GASADM' },
      { nombre: 'Aseo y cafetería', ceco: 'ADMVTA-GASVAR-GASADM' }, { nombre: 'Envíos y courier', ceco: '' },
      { nombre: 'Trámites y notaría', ceco: 'ADMVTA-GASVAR-GASADM' }, { nombre: 'Tecnología y accesorios', ceco: '' },
      { nombre: 'Recarga caja chica', ceco: '' }, { nombre: 'Otros', ceco: '' }
    ],
    medios: ['Tarjeta MP', 'QR Mercado Pago', 'Transferencia MP', 'Tarjeta Santander', 'Transferencia Santander', 'Efectivo'],
    estados: ['Ingresado', 'Revisado', 'Conciliado', 'Observado', 'Anulado'],
    cecos: [{ codigo: 'ADMVTA-GASVAR-GASADM', significado: 'Gastos administrativos variables' },
      { codigo: 'ADMTVA-GASVAR-GASCOM', significado: 'Gastos comerciales variables' },
      { codigo: 'nRC-INT-SAT', significado: 'Internet satelital no recurrente' }]
  };
  // Personas y rendiciones frecuentes ficticias (la app publicada no lleva datos reales)
  const personas = [
    { nombre: 'Ana María Demo Ejemplo', rut: '11.111.111-1', cargo: 'Técnica de terreno', area: 'Operaciones', correo: 'ana.demo@ejemplo.cl' },
    { nombre: 'Pedro Pablo Prueba Ficticio', rut: '22.222.222-2', cargo: 'Jefe de proyectos', area: 'Operaciones', correo: '' },
    { nombre: 'Rosa Muestra', rut: '', cargo: 'Servicios generales', area: 'Administración', correo: '' }
  ];
  let plantillas = [
    { nombre: 'Desayuno equipo', movimiento: 'Desembolso MP', categoria: 'Alimentación equipo', ceco: 'ADMVTA-GASVAR-GASADM',
      detalle: 'Desayuno del equipo en la oficina', proveedor: '', rut: '', tipoDoc: 'Factura electrónica', medio: 'Tarjeta MP', rinde: 'Rosa Muestra', monto: 28000 },
    { nombre: 'Ferretería terreno', movimiento: 'Desembolso MP', categoria: 'Materiales y ferretería', ceco: '',
      detalle: 'Insumos de ferretería para terreno', proveedor: 'Ferretería El Maestro Ltda.', rut: '', tipoDoc: 'Boleta electrónica', medio: 'Tarjeta MP', rinde: 'Pedro Pablo Prueba Ficticio', monto: 13600 }
  ];
  const proveedores = [{ fantasia: 'Copec', razonSocial: 'COPEC S.A.', rut: '99.520.000-7', usos: 3, ultimo: '2026-10-27', categoria: 'Combustible', ceco: '' },
    { fantasia: 'Ferretería El Maestro', razonSocial: 'Ferretería El Maestro Ltda.', rut: '76.543.210-3', usos: 1, ultimo: '2026-10-24',
      categoria: 'Materiales y ferretería', ceco: '' }];
  const cuerpo = r => String(r || '').toUpperCase().replace(/[^0-9K]/g, '').slice(0, -1).replace(/^0+/, '');
  const base = { movimiento: 'Desembolso MP', tipoDoc: 'Boleta electrónica', rut: '', ceco: '', medio: 'Tarjeta MP', rinde: 'Demo', observaciones: '', conciliacion: '' };
  const ultimos = [
    Object.assign({}, base, { id: 'CC-2026-0006', fecha: '2026-10-27', proveedor: 'COPEC S.A.', numero: '45872310', rut: '99.520.000-7', monto: 25990,
      detalle: 'Combustible camioneta', categoria: 'Combustible', estado: 'Ingresado', controlTarjeta: '✓ ****1234', respaldoUrl: '#' }),
    Object.assign({}, base, { id: 'CC-2026-0005', fecha: '2026-10-24', proveedor: 'Ferretería El Maestro Ltda.', numero: '7781', monto: 59500,
      detalle: 'Materiales instalación', categoria: 'Materiales y ferretería', estado: 'Conciliado', conciliacion: 'MP 24-10 op 1234',
      controlTarjeta: '✓ ****1234', respaldoUrl: '#' }),
    Object.assign({}, base, { id: 'CC-2026-0004', fecha: '2026-10-22', proveedor: 'Estacionamientos Central', numero: '', monto: 12490,
      tipoDoc: 'Comprobante de pago', detalle: 'Estacionamiento visita cliente', categoria: 'Movilización y estacionamiento',
      estado: 'Observado', controlTarjeta: '✗ Otra tarjeta ****5678', respaldoUrl: '#' })
  ];
  const buscar = id => ultimos.find(f => f.id === id);
  // Custodia simulada de las tarjetas: empieza sin entregas; cada acta cambia de titular. La MP ****1234 y las Bip! agregadas.
  let custodia = [], correlativoActa = 0;
  const huellas = {}, actas = {};
  const tarjetasDemo = [{ id: 'MP-1234', tipo: 'Mercado Pago', numero: '', ultimos4: '1234', activa: true, atribuyeGastos: true, nombre: 'Mercado Pago ****1234' }];
  const normal = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();
  const custodiaPublica = () => custodia.map(c => ({ tarjeta: c.tarjeta, ultimos4: c.ultimos4, tarjetaId: c.tarjetaId, tipoTarjeta: c.tipoTarjeta,
    titular: c.titular, rut: c.rut, desde: c.desde, id: c.id, tipo: c.tipo, devolucionPrevista: c.devolucionPrevista || '',
    atrasada: false, saldo: c.tipoTarjeta === 'Bip!' ? c.saldo : null, pendientes: [] }));

  /** Gastos inventados de los últimos meses, siempre los mismos (sin azar), para mostrar el control. */
  function controlDemo() {
    const hoy = new Date(), anio = hoy.getFullYear(), ultimo = hoy.getMonth() + 1, primero = Math.max(1, ultimo - 5), gastos = [];
    const base = [
      ['Alimentación equipo', 'ADMVTA-GASVAR-GASADM', 'Supermercado Demo', [['Café', 9800], ['Pan', 7400], ['Fruta', 8200], ['Jugo', 6100], ['Queso', 5300]]],
      ['Aseo y cafetería', 'ADMVTA-GASVAR-GASADM', 'Distribuidora Demo', [['Detergente', 6900], ['Papel higiénico', 11800], ['Bolsas de basura', 3400]]],
      ['Insumos de oficina', 'ADMVTA-GASVAR-GASADM', 'Librería Demo', [['Resma de papel', 15900], ['Tóner', 32900]]],
      ['Materiales y ferretería', 'ADMVTA-GASVAR-GASADM', 'Ferretería Demo', [['Tornillos', 4200], ['Pintura', 21900], ['Ampolleta', 5600]]],
      ['Movilización y estacionamiento', 'ADMVTA-GASVAR-GASADM', 'Estacionamiento Demo', [['Estacionamiento', 3800]]],
      ['Tecnología y accesorios', 'nRC-INT-FO', 'Electrónica Demo', [['Cable de red', 48000], ['Conector', 9500]]]
    ];
    let n = 0;
    for (let m = primero; m <= ultimo; m++) {
      base.forEach((b, i) => {
        if ((m + i) % 5 === 4) return;                              // no todo se compra todos los meses
        const factor = 0.7 + ((m * 7 + i * 3) % 9) / 10, lineas = b[3].map(l => [l[0], Math.round(l[1] * factor / 10) * 10, 1, l[0] + ' demo']);
        n++;
        gastos.push(['CC-' + anio + '-' + String(100 + n).slice(1).padStart(4, '0'), anio + '-' + String(m).padStart(2, '0') + '-' + String(3 + i * 4).padStart(2, '0'),
          b[0], b[1], b[2], lineas.reduce((s, l) => s + l[1], 0), 'Compra de demostración', 'Desembolso MP', i === 4 ? null : lineas,
          n % 9 === 2 ? ['Falta el comprobante de pago de Mercado Pago'] : n % 13 === 5 ? ['Falta la factura o boleta (el comprobante de pago no la reemplaza)'] : []]);
      });
    }
    return { ok: true, anio, anios: [anio], generado: new Date().toISOString(), gastos, conDetalle: gastos.filter(g => g[8]).length,
      cecos: { 'ADMVTA-GASVAR-GASADM': 'Gastos de administración', 'nRC-INT-FO': 'Internet fibra óptica' } };
  }

  async function responder(accion, datos) {
    await espera(accion === 'ocr' ? 1600 : accion === 'guardar' ? 1400 : 300);
    switch (accion) {
      case 'ping': return { ok: true, version: 'demo', cuenta: 'demo@telconsulting.cl' };
      case 'guardarTarjeta': {
        if (datos.id && !datos.numero) {
          const t = tarjetasDemo.find(x => x.id === datos.id);
          if (t) t.activa = datos.activa !== false;
        } else {
          const n = String(datos.numero || '').replace(/\D/g, ''), id = 'BIP-' + n;
          if (n.length < 4) return Promise.reject(new Api.ErrorApi('Escribe el número impreso en la tarjeta Bip! (solo dígitos)', 'servidor'));
          if (!tarjetasDemo.some(x => x.id === id)) tarjetasDemo.push({ id, tipo: 'Bip!', numero: n, ultimos4: n.slice(-4), activa: true, atribuyeGastos: false, nombre: 'Bip! N° ' + n });
        }
        return { ok: true, tarjetasLista: tarjetasDemo.map(t => Object.assign({}, t)) };
      }
      case 'aclararEntrega': return { ok: true, id: datos.id, custodia: custodiaPublica() };
      case 'config': return { ok: true, listas, tarjetas: { mp: '****1234', santander: '' }, tarjetasLista: tarjetasDemo.map(t => Object.assign({}, t)), planillaUrl: '#', version: 'demo',
        custodia: custodiaPublica(), huellasQr: Object.assign({}, huellas), personas: personas.slice(), plantillas: plantillas.slice(), proveedores };
      case 'proveedor': {
        const p = proveedores.find(x => cuerpo(x.rut) === cuerpo(datos.rut));
        return { ok: true, proveedor: p ? Object.assign({ fuente: 'Proveedores (demo)' }, p) : null };
      }
      case 'guardarPlantillas': {
        const nueva = datos.plantillas[0], clave = normal(nueva.nombre);
        plantillas = plantillas.filter(p => normal(p.nombre) !== clave).concat([Object.assign({ monto: null }, nueva)]);
        return { ok: true, agregadas: [nueva.nombre], actualizadas: [], avisos: [], plantillas: plantillas.slice() };
      }
      case 'agregarCategoria': {
        const nombre = String(datos.nombre || '').replace(/\s+/g, ' ').trim(), existe = listas.categorias.find(c => normal(c.nombre) === normal(nombre));
        if (existe) return { ok: true, creada: false, categoria: existe, categorias: listas.categorias.slice(), aviso: `Ya existe la categoría «${existe.nombre}»` };
        const nueva = { nombre, ceco: datos.ceco || '' }, i = listas.categorias.findIndex(c => c.nombre === 'Otros');
        listas.categorias.splice(i < 0 ? listas.categorias.length : i, 0, nueva);
        return { ok: true, creada: true, categoria: nueva, categorias: listas.categorias.slice() };
      }
      case 'quitarCategoria': {
        if (ultimos.some(f => normal(f.categoria) === normal(datos.nombre) && f.estado !== 'Anulado')) {
          return Promise.reject(new Api.ErrorApi(`«${datos.nombre}» ya se usó en gastos de este año: no se quita`, 'servidor'));
        }
        listas.categorias = listas.categorias.filter(c => normal(c.nombre) !== normal(datos.nombre));
        return { ok: true, quitada: true, categorias: listas.categorias.slice() };
      }
      case 'quitarPlantilla':
        plantillas = plantillas.filter(p => normal(p.nombre) !== normal(datos.nombre));
        return { ok: true, quitada: true, plantillas: plantillas.slice() };
      case 'configurar': return { ok: true, tarjetas: { mp: '****' + (datos.tarjetaMP || '1234'), santander: '' } };
      case 'resumen': return {
        ok: true, saldo: 154510, planillaUrl: '#',
        reembolsosPendientes: ultimos.filter(f => f.re && !f.re.fecha && f.estado !== 'Anulado')
          .reduce((t, f) => ({ cantidad: t.cantidad + 1, monto: t.monto + (Number(f.monto) || 0) }), { cantidad: 0, monto: 0 }), ultimos: ultimos.slice(0, 5), custodia: custodiaPublica(), huellasQr: Object.assign({}, huellas),
        mes: { mes: '2026-10', documentos: 6, desembolsos: 245300, ingresos: 400000, conTarjeta: 5, tarjetaOk: 4 }
      };
      case 'ocr': return {
        ok: true, texto: 'COPEC S.A.\nR.U.T.: 99.520.000-7\nBOLETA ELECTRONICA\nN° 45872310\nTOTAL $ 25.990\n************1234',
        sugeridos: { tipoDoc: 'Boleta electrónica', numero: '45872310', fecha: '2026-10-27', monto: 25990, montoConfianza: 'alta', rut: '99.520.000-7',
          proveedor: 'Copec', razonSocial: 'COPEC S.A.', proveedorConocido: true },
        tarjetas: { 'Tarjeta MP': { resultado: 'coincide', encontradas: ['1234'], texto: '✓ ****1234' },
          'Tarjeta Santander': { resultado: 'sin_config', encontradas: ['1234'], texto: 'Tarjeta sin configurar' } },
        mercadoPago: false
      };
      case 'guardar': {
        const id = 'CC-2026-' + String(++correlativo).padStart(4, '0'), d = datos.datos || {};
        const control = /^Tarjeta/.test(d.medio) && !d.reembolso ? '✓ ****1234' : 'No aplica';
        ultimos.unshift(Object.assign({}, base, d, { id, estado: 'Ingresado', controlTarjeta: control, respaldoUrl: '#', pdfB64: (datos.archivo || {}).b64 || null,
          representacion: undefined, reembolso: undefined, re: d.reembolso || null, rinde: d.reembolso ? d.reembolso.nombre : d.rinde }));
        return { ok: true, id, fila: 4 + correlativo, respaldoUrl: '#', resumenUrl: '#', planillaUrl: '#', controlTarjeta: control, alertas: [] };
      }
      case 'historial': return { ok: true, filas: ultimos.slice(), total: ultimos.length };
      case 'control': return controlDemo();
      case 'respaldoPdf': {
        const f = buscar(datos.id);
        if (!f || !f.pdfB64) return Promise.reject(new Api.ErrorApi('En la demostración solo se cambian respaldos de registros guardados en esta sesión', 'servidor'));
        return { ok: true, id: f.id, nombre: f.id + '.pdf', b64: f.pdfB64, registrado: f.registrado || null };
      }
      case 'reemplazarRespaldo': {
        const f = buscar(datos.id);
        if (!f) return Promise.reject(new Api.ErrorApi('No existe el registro ' + datos.id, 'servidor'));
        f.pdfB64 = (datos.archivo || {}).b64 || f.pdfB64;
        return { ok: true, id: f.id, respaldoUrl: '#', estado: f.estado, advertencia: null };
      }
      case 'registro': {
        const f = buscar(datos.id);
        if (!f) return Promise.reject(new Api.ErrorApi('No existe el registro ' + datos.id, 'servidor'));
        const motivo = f.estado === 'Ingresado' ? '' : 'ya está ' + f.estado.toLowerCase();
        return { ok: true, registro: Object.assign({}, f), representacion: f.categoria === 'Atención a clientes' ? (f.rep || null) : null,
          reembolso: f.re ? Object.assign({ estado: f.re.fecha ? 'Transferido' : 'Pendiente' }, f.re) : null, deshacer: { permitido: !motivo, motivo } };
      }
      case 'actualizar': {
        const f = buscar(datos.id);
        Object.keys(datos.cambios || {}).forEach(k => {
          if (k === 'representacion') f.rep = datos.cambios[k]; else if (k === 'reembolso') f.re = datos.cambios[k]; else f[k] = datos.cambios[k];
        });
        return { ok: true, id: datos.id, cambios: Object.keys(datos.cambios || {}) };
      }
      case 'deshacer': {
        const i = ultimos.findIndex(f => f.id === datos.id);
        if (i >= 0) ultimos.splice(i, 1);
        const liberado = Number(datos.id.slice(-4)) === correlativo;
        if (liberado) correlativo--;
        return { ok: true, id: datos.id, deshecho: true, correlativoLiberado: liberado, archivosEnPapelera: 2 };
      }
      case 'entregarTarjeta': {
        if (actas[datos.idCliente]) return Object.assign({}, actas[datos.idCliente], { repetida: true });
        const n = ++correlativoActa, id = 'TE-2026-' + String(n).padStart(4, '0'), ahora = new Date().toISOString();
        const t = datos.tarjeta, bip = t.tipo === 'Bip!', u4 = bip ? String(t.numero).slice(-4) : t.ultimos4;
        const tarjetaId = bip ? 'BIP-' + t.numero : 'MP-' + u4, etiqueta = bip ? 'Bip! ' + t.numero : '****' + u4;
        if (bip && (datos.saldo === undefined || datos.saldo === null)) return Promise.reject(new Api.ErrorApi('Indica el saldo de la tarjeta Bip!', 'servidor'));
        const anterior = custodia.find(c => c.tarjetaId === tarjetaId);
        const alertas = anterior && normal(anterior.titular) !== normal(datos.entrega.nombre) ? ['La tarjeta figuraba en poder de ' + anterior.titular] : [];
        if (!datos.lugar || datos.lugar.lat === undefined) alertas.push('Sin ubicación GPS: ' + ((datos.lugar && datos.lugar.error) || 'no disponible'));
        const saldoIni = anterior && anterior.saldo !== undefined ? anterior.saldo : null, saldoFin = datos.saldo === undefined ? null : datos.saldo;
        const periodo = !(datos.tipo === 'Devolución' && anterior) ? null : bip
          ? { tipoTarjeta: 'Bip!', desde: anterior.desde, hasta: ahora, documentos: 0, monto: 0, limite: { documentos: 0, monto: 0 },
            recargas: { documentos: 1, monto: 10000, ids: ['CC-2026-0079'] }, saldoInicial: saldoIni, saldoFinal: saldoFin,
            uso: saldoIni !== null && saldoFin !== null ? saldoIni + 10000 - saldoFin : null }
          : { tipoTarjeta: 'Mercado Pago', desde: anterior.desde, hasta: ahora, documentos: 2, monto: 38480, saldoInicial: saldoIni, saldoFinal: saldoFin };
        const titular = { tarjeta: etiqueta, ultimos4: u4, tarjetaId, tipoTarjeta: bip ? 'Bip!' : 'Mercado Pago', nombre: datos.recibe.nombre,
          rut: datos.recibe.rut, desde: ahora, id, tipo: datos.tipo, devolucionPrevista: datos.tipo === 'Entrega' ? datos.devolucionPrevista || '' : '' };
        custodia = custodia.filter(c => c.tarjetaId !== tarjetaId).concat([{ tarjeta: etiqueta, ultimos4: u4, tarjetaId, tipoTarjeta: titular.tipoTarjeta,
          titular: datos.recibe.nombre, rut: datos.recibe.rut, desde: ahora, id, tipo: datos.tipo, saldo: datos.saldo, devolucionPrevista: titular.devolucionPrevista }]);
        if (t.qrHuella) huellas[t.qrHuella] = bip ? tarjetaId : u4;     // como el servidor: la MP con sus 4 dígitos
        const r = { ok: true, id, codigo: 'A1B2-C3D' + n, actaUrl: '#', fichaUrl: '#', fotoUrl: null, planillaUrl: '#', momentoServidor: ahora,
          direccion: datos.lugar && datos.lugar.lat !== undefined ? 'Av. Providencia 2250, Providencia, Región Metropolitana' : '',
          titular, alertas, periodo };
        actas[datos.idCliente] = r;
        return r;
      }
      case 'anular': {
        const f = buscar(datos.id);
        if (f) { f.estado = 'Anulado'; f.observaciones = 'Anulado: ' + datos.motivo; }
        return { ok: true, id: datos.id, estado: 'Anulado' };
      }
      default: return { ok: true };
    }
  }
  return { responder, listas };
})();
