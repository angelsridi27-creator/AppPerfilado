/* Perfilado de Cadenas de Aisladores — PWA v3 */
(function () {
  'use strict';

  var CFG = window.PERFILADO_CONFIG || { VERSION: '3.0.0', API_URL: '' };
  var MODOS = {
    SS: { lados: ['A'], caras: ['EXT'] },
    SD_RS: { lados: ['A', 'B'], caras: ['EXT'] },
    RD: { lados: ['A', 'B'], caras: ['EXT', 'INT'] }
  };
  var FASES = ['F1', 'F2', 'F3'];
  var NOMBRE_CARA = { EXT: 'Externa', INT: 'Interna' };
  var K = {
    sesion: 'pf3_sesion', cat: 'pf3_catalogos', borrador: 'pf3_borrador', api: 'pf3_api_url',
    hist: 'pf3_historial', rep: 'pf3_reportes', lineasRep: 'pf3_lineas_rep'
  };
  var LIMITES_DEF = { minAisl: 5, maxAisl: 14, valorMin: 0, valorMax: 200 };

  var state = { sesion: null, cat: null, gps: null, syncing: false, retryMs: 0, retryTimer: null, lineaSugIdx: -1 };

  // ---------------------------------------------------------------- utilidades
  function $(s) { return document.querySelector(s); }
  function el(tag, attrs, hijos) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') e.textContent = attrs[k];
      else if (k === 'class') e.className = attrs[k];
      else if (k.indexOf('on') === 0) e.addEventListener(k.slice(2), attrs[k]);
      else e.setAttribute(k, attrs[k]);
    });
    (hijos || []).forEach(function (h) { if (h) e.appendChild(h); });
    return e;
  }
  var LS = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* lleno */ } },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16); crypto.getRandomValues(b);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function norm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
  function debounce(fn, ms) { var t; return function () { clearTimeout(t); t = setTimeout(fn, ms); }; }
  function limites() { return (state.cat && state.cat.limites) || LIMITES_DEF; }
  function fmtFecha(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    return d.toLocaleDateString('es-AR') + ' ' + d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  }
  function aviso(contenedor, tipo, texto) {
    var c = typeof contenedor === 'string' ? $(contenedor) : contenedor;
    c.textContent = '';
    if (texto) c.appendChild(el('div', { class: 'aviso ' + tipo, text: texto }));
  }
  var toastTimer;
  function toast(msg, ms) {
    var t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, ms || 3500);
  }

  // ---------------------------------------------------------------- API
  function ApiError(code, message) { this.code = code; this.message = message; }
  function apiUrl() { return LS.get(K.api, '') || CFG.API_URL; }

  function api(action, data, timeoutMs) {
    var url = apiUrl();
    if (!url) return Promise.reject(new ApiError('CONFIG', 'Falta configurar la dirección del servidor (Ajustes).'));
    var body = Object.assign({ action: action, token: state.sesion ? state.sesion.token : '' }, data || {});
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs || 30000);
    return fetch(url, { method: 'POST', body: JSON.stringify(body), signal: ctrl.signal, redirect: 'follow', credentials: 'omit' })
      .catch(function (e) {
        throw new ApiError('RED', e && e.name === 'AbortError' ? 'El servidor tardó demasiado en responder.' : 'Sin conexión con el servidor.');
      })
      .then(function (res) {
        return res.json().catch(function () { throw new ApiError('RED', 'Respuesta inválida del servidor (' + res.status + ').'); });
      })
      .then(function (json) {
        if (!json || !json.ok) {
          var err = new ApiError((json && json.code) || 'SERVIDOR', (json && json.message) || 'Error del servidor.');
          if (err.code === 'AUTH' && action !== 'login') sesionPerdida(err.message);
          throw err;
        }
        return json;
      })
      .finally(function () { clearTimeout(timer); });
  }

  // ---------------------------------------------------------------- IndexedDB (cola de envío)
  var idb = {
    db: null,
    abrir: function () {
      var self = this;
      return new Promise(function (res, rej) {
        var r = indexedDB.open('perfilado_v3', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('cola', { keyPath: 'id' }); };
        r.onsuccess = function () { self.db = r.result; res(); };
        r.onerror = function () { rej(r.error); };
      });
    },
    _tx: function (modo, fn) {
      var self = this;
      return new Promise(function (res, rej) {
        var t = self.db.transaction('cola', modo);
        var req = fn(t.objectStore('cola'));
        t.oncomplete = function () { res(req ? req.result : undefined); };
        t.onerror = function () { rej(t.error); };
        t.onabort = function () { rej(t.error); };
      });
    },
    poner: function (v) { return this._tx('readwrite', function (s) { return s.put(v); }); },
    borrar: function (id) { return this._tx('readwrite', function (s) { return s.delete(id); }); },
    todos: function () { return this._tx('readonly', function (s) { return s.getAll(); }); }
  };

  // ---------------------------------------------------------------- sesión
  function sesionValida(s) { return s && s.token && s.exp && s.exp > Date.now() + 60000; }

  function mostrarVista() {
    var logueado = sesionValida(state.sesion);
    $('#vista-login').hidden = logueado;
    $('#vista-app').hidden = !logueado;
    document.body.classList.toggle('sin-nav', !logueado);
    $('#ver-login').textContent = 'v' + CFG.VERSION;
    if (logueado) { renderAjustes(); actualizarEncabezado(state.tab || 'cargar'); }
  }

  var TITULOS = {
    cargar: ['Cargar piquete', function () { return (state.sesion.nombre || state.sesion.usuario) + ' · v' + CFG.VERSION; }],
    pendientes: ['Pendientes', function () { return 'Se envían solos cuando hay señal'; }],
    reportes: ['Reportes por línea', function () { return 'PDF con tabla y curvas de cada piquete'; }],
    ajustes: ['Ajustes', function () { return 'Versión ' + CFG.VERSION; }]
  };
  function actualizarEncabezado(tab) {
    if (!state.sesion) return;
    $('#hdr-titulo').textContent = TITULOS[tab][0];
    $('#hdr-sub').textContent = TITULOS[tab][1]();
  }
  function kvDe(linea) { var m = String(linea || '').match(/(\d+)\s*KV/i); return m ? m[1] + ' kV' : ''; }
  function sinTension(linea) { return String(linea || '').replace(/^LAT\s+\d+\s*KV\s*/i, '').replace(/\s+-\s+/g, ' — '); }

  function sesionPerdida(msg) {
    state.sesion = null; LS.del(K.sesion);
    mostrarVista();
    aviso('#login-msg', 'alerta', msg + ' Lo que cargaste sigue guardado en el teléfono.');
  }

  function onLogin(ev) {
    ev.preventDefault();
    var btn = $('#btn-login');
    btn.disabled = true; btn.textContent = 'Ingresando…';
    aviso('#login-msg', '', '');
    api('login', { usuario: $('#login-usuario').value.trim(), clave: $('#login-clave').value }, 20000)
      .then(function (r) {
        state.sesion = { token: r.token, usuario: r.usuario, nombre: r.nombre, rol: r.rol, exp: r.exp };
        LS.set(K.sesion, state.sesion);
        $('#login-clave').value = '';
        mostrarVista();
        return sincronizarCatalogos(true).then(function () { sincronizarCola(); });
      })
      .catch(function (e) { aviso('#login-msg', 'error', e.message); })
      .finally(function () { btn.disabled = false; btn.textContent = 'Ingresar'; });
  }

  // ---------------------------------------------------------------- catálogos
  function sincronizarCatalogos(mostrar) {
    if (!navigator.onLine) return Promise.resolve();
    return api('catalogos').then(function (r) {
      state.cat = { lineas: r.lineas, divisiones: r.divisiones, tipos: r.tipos, limites: r.limites, fecha: Date.now() };
      LS.set(K.cat, state.cat);
      poblarCatalogos();
      if (mostrar) toast('Catálogos actualizados');
    }).catch(function (e) {
      if (mostrar) toast('No se pudieron actualizar los catálogos: ' + e.message, 5000);
    });
  }

  function poblarCatalogos() {
    var cat = state.cat;
    if (!cat) { aviso('#aviso-catalogos', 'alerta', 'Todavía no hay catálogos en el teléfono. Conectate a internet una vez para descargarlos.'); return; }
    aviso('#aviso-catalogos', '', '');
    var b = leerFormulario();

    var selDiv = $('#division'); selDiv.textContent = '';
    selDiv.appendChild(el('option', { value: '', text: 'Seleccione…' }));
    Object.keys(cat.divisiones).forEach(function (d) { selDiv.appendChild(el('option', { value: d, text: d })); });
    selDiv.value = b.division || '';
    poblarResponsables(b.responsable);

    var selTipo = $('#tipo'); selTipo.textContent = '';
    selTipo.appendChild(el('option', { value: '', text: 'Seleccione…' }));
    cat.tipos.forEach(function (t) { selTipo.appendChild(el('option', { value: t.tipo, text: t.tipo })); });
    selTipo.value = b.tipo || '';
    var cont = $('#tipo-opciones'); cont.textContent = '';
    cat.tipos.forEach(function (t) {
      cont.appendChild(el('button', { type: 'button', class: 'opcion', 'data-tipo': t.tipo, 'aria-pressed': 'false', text: capitalizar(t.tipo),
        onclick: function () { selTipo.value = t.tipo; selTipo.dispatchEvent(new Event('change')); } }));
    });
    marcarTipo();

    var lim = limites(), selCant = $('#cant');
    selCant.textContent = '';
    for (var n = lim.minAisl; n <= lim.maxAisl; n++) selCant.appendChild(el('option', { value: String(n), text: n + ' aisladores' }));
    selCant.value = String(b.cant || 6);
    if (!selCant.value) selCant.value = String(lim.minAisl);
    marcarCant();

    validarLinea();
    construirMatrices(b.valores);
  }

  function poblarResponsables(valor) {
    var sel = $('#responsable'), d = $('#division').value;
    sel.textContent = '';
    sel.appendChild(el('option', { value: '', text: d ? 'Seleccione…' : 'Elegí la división' }));
    ((state.cat && state.cat.divisiones[d]) || []).forEach(function (p) { sel.appendChild(el('option', { value: p, text: p })); });
    sel.value = valor || '';
  }

  function tipoActual() {
    var v = $('#tipo').value;
    var t = null;
    ((state.cat && state.cat.tipos) || []).forEach(function (x) { if (x.tipo === v) t = x; });
    return t;
  }
  function modoActual() { var t = tipoActual(); return t ? t.modo : 'RD'; }

  function capitalizar(s) {
    s = String(s || '').toLowerCase().replace('suspension', 'suspensión').replace('retencion', 'retención');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  function marcarTipo() {
    var v = $('#tipo').value;
    document.querySelectorAll('#tipo-opciones .opcion').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-tipo') === v)); });
  }
  function marcarCant() {
    var sel = $('#cant'), lim = limites(), n = parseInt(sel.value, 10) || 6;
    $('#cant-valor').textContent = String(n);
    $('#cant-menos').disabled = n <= lim.minAisl;
    $('#cant-mas').disabled = n >= lim.maxAisl;
  }
  function cambiarCant(delta) {
    var sel = $('#cant'), lim = limites();
    var n = Math.min(lim.maxAisl, Math.max(lim.minAisl, (parseInt(sel.value, 10) || 6) + delta));
    sel.value = String(n);
    sel.dispatchEvent(new Event('change'));
  }

  // ---------------------------------------------------------------- buscador de líneas
  function buscarLineas(q) {
    var lineas = (state.cat && state.cat.lineas) || [];
    var palabras = norm(q).split(/\s+/).filter(Boolean);
    if (!palabras.length) return lineas.slice(0, 60);
    return lineas.filter(function (l) {
      var n = norm(l);
      return palabras.every(function (p) { return n.indexOf(p) !== -1; });
    }).slice(0, 60);
  }

  function mostrarSugerencias() {
    var cont = $('#linea-sug');
    var res = buscarLineas($('#linea').value);
    cont.textContent = '';
    state.lineaSugIdx = -1;
    if (!res.length) cont.appendChild(el('div', { class: 'vacio', text: 'Sin coincidencias' }));
    res.forEach(function (l) {
      var kv = kvDe(l);
      cont.appendChild(el('div', { 'data-linea': l, onmousedown: function (e) { e.preventDefault(); elegirLinea(l); } },
        [kv ? el('span', { class: 'tag-kv', text: kv }) : null, el('span', { text: sinTension(l) })]));
    });
    cont.hidden = false;
  }
  function elegirLinea(l) {
    $('#linea').value = l;
    $('#linea-sug').hidden = true;
    validarLinea();
    guardarBorrador();
    $('#perfilador').focus();
  }
  function validarLinea() {
    var v = $('#linea').value.trim();
    var ok = !!(state.cat && state.cat.lineas.indexOf(v) !== -1);
    $('#linea').classList.toggle('invalido', !!v && !ok);
    $('#linea').classList.toggle('ok-linea', ok);
    var kv = ok ? kvDe(v) : '';
    $('#linea-kv').textContent = kv;
    $('#linea-kv').hidden = !kv;
    var ay = $('#linea-ayuda');
    ay.className = 'ayuda ' + (v ? (ok ? 'ok' : 'mal') : '');
    ay.textContent = v ? (ok ? '✓ Línea del catálogo' : 'Elegí una línea de la lista') : '';
    return ok;
  }
  function teclaLinea(e) {
    var cont = $('#linea-sug');
    var items = cont.querySelectorAll('div[data-linea]');
    if (cont.hidden || !items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      state.lineaSugIdx = (state.lineaSugIdx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach(function (it, i) { it.classList.toggle('activo', i === state.lineaSugIdx); });
      items[state.lineaSugIdx].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      elegirLinea(items[Math.max(0, state.lineaSugIdx)].getAttribute('data-linea'));
    } else if (e.key === 'Escape') { cont.hidden = true; }
  }

  // ---------------------------------------------------------------- matriz de lecturas
  function columnasModo(modo) {
    var m = MODOS[modo], cols = [];
    m.lados.forEach(function (l) { FASES.forEach(function (f) { m.caras.forEach(function (c) { cols.push({ lado: l, fase: f, cara: c, key: l + '_' + f + '_' + c }); }); }); });
    return cols;
  }
  function nombreLado(l) { return l === 'A' ? ($('#lado-a').value.trim() || 'LADO A') : ($('#lado-b').value.trim() || 'LADO B'); }

  function leerValores() {
    var v = {};
    document.querySelectorAll('#matrices input[data-key]').forEach(function (i) { if (i.value.trim() !== '') v[i.getAttribute('data-key') + '|' + i.getAttribute('data-n')] = i.value.trim(); });
    return v;
  }

  function construirMatrices(valores) {
    valores = valores || leerValores();
    var modo = modoActual(), m = MODOS[modo];
    var cant = parseInt($('#cant').value, 10) || 6;
    var t = tipoActual();
    $('#box-lado-b').hidden = m.lados.length < 2;
    $('#box-lados').style.gridTemplateColumns = m.lados.length < 2 ? '1fr' : '';
    $('#req-a').textContent = t && t.requiereLados ? '*' : '';
    $('#req-b').textContent = t && t.requiereLados ? '*' : '';

    var cont = $('#matrices');
    cont.textContent = '';
    // RD: una tabla por lado (6 columnas c/u) con pestañas. SS y SD_RS: una sola tabla.
    var grupos = modo === 'RD' ? [['A'], ['B']] : [m.lados];
    if (modo !== 'RD') state.ladoVisible = 'A';
    var tabs = $('#tabs-lado');
    tabs.textContent = '';
    tabs.hidden = modo !== 'RD';
    grupos.forEach(function (lados) {
      var cols = columnasModo(modo).filter(function (c) { return lados.indexOf(c.lado) !== -1; });
      var corto = function (c) { return c.fase + ' ' + (m.caras.length > 1 ? (c.cara === 'EXT' ? 'ext' : 'int') : 'ext'); };
      var thead = el('thead');
      var tr1 = el('tr', {}, [el('th', { class: 'cab n', text: 'N°', scope: 'col' })]);
      cols.forEach(function (c, i) {
        var ultimoA = lados.length > 1 && c.lado === 'A' && (i === cols.length - 1 || cols[i + 1].lado !== 'A');
        tr1.appendChild(el('th', { class: 'cab' + (ultimoA ? ' div' : ''), text: corto(c), scope: 'col' }));
      });
      thead.appendChild(tr1);
      if (lados.length > 1) {
        var tr2 = el('tr', {}, [el('th', { class: 'lado' })]);
        lados.forEach(function (l, i) {
          var n = cols.filter(function (c) { return c.lado === l; }).length;
          tr2.appendChild(el('th', { class: 'lado' + (i === 0 ? ' div' : ''), colspan: String(n), text: nombreLado(l) }));
        });
        thead.appendChild(tr2);
      }
      var tbody = el('tbody');
      for (var n = cant; n >= 1; n--) {
        var tr = el('tr', {}, [el('td', { class: 'n', text: String(n) })]);
        cols.forEach(function (c, i) {
          var ultimoA = lados.length > 1 && c.lado === 'A' && (i === cols.length - 1 || cols[i + 1].lado !== 'A');
          var inp = el('input', {
            type: 'text', inputmode: 'decimal', autocomplete: 'off', 'data-key': c.key, 'data-n': String(n),
            'aria-label': 'Aislador ' + n + ' ' + nombreLado(c.lado) + ' ' + c.fase + ' ' + NOMBRE_CARA[c.cara]
          });
          var v = valores[c.key + '|' + n];
          if (v !== undefined) inp.value = v;
          tr.appendChild(el('td', { class: ultimoA ? 'div' : '' }, [inp]));
        });
        tbody.appendChild(tr);
      }
      var wrap = el('div', { class: 'tabla-wrap', 'data-lado': lados.join('') }, [el('table', { class: 'matriz' }, [thead, tbody])]);
      if (modo === 'RD') {
        var l = lados[0];
        wrap.setAttribute('role', 'tabpanel');
        wrap.id = 'panel-lado-' + l;
        wrap.hidden = l !== (state.ladoVisible || 'A');
        tabs.appendChild(el('button', {
          type: 'button', role: 'tab', id: 'tab-lado-' + l, 'aria-controls': 'panel-lado-' + l,
          'aria-selected': String(l === (state.ladoVisible || 'A')), text: 'Lado ' + l + ' · ' + nombreLado(l),
          onclick: function () { state.ladoVisible = l; construirMatrices(); }
        }));
      }
      cont.appendChild(wrap);
    });

    // selector de curva (select oculto + chips visibles)
    var sel = $('#curva-sel'), previo = sel.value;
    sel.textContent = '';
    columnasModo(modo).forEach(function (c) {
      sel.appendChild(el('option', { value: c.key, text: nombreLado(c.lado) + ' — ' + c.fase + ' ' + NOMBRE_CARA[c.cara] }));
    });
    if (previo && sel.querySelector('option[value="' + previo + '"]')) sel.value = previo;
    if (modo === 'RD' && sel.value.charAt(0) !== (state.ladoVisible || 'A')) sel.value = (state.ladoVisible || 'A') + '_F1_EXT';
    renderChipsCurva();
    document.querySelectorAll('#matrices input').forEach(validarCelda);
    dibujarCurva();
  }

  function renderChipsCurva() {
    var cont = $('#curva-chips'), sel = $('#curva-sel'), modo = modoActual();
    var multiLado = MODOS[modo].lados.length > 1;
    cont.textContent = '';
    Array.prototype.forEach.call(sel.options, function (o) {
      var p = o.value.split('_');
      if (modo === 'RD' && p[0] !== (state.ladoVisible || 'A')) return;
      var txt = (multiLado && modo !== 'RD' ? p[0] + ' · ' : '') + p[1] + ' ' + p[2].toLowerCase();
      cont.appendChild(el('button', { type: 'button', class: 'chip', 'aria-pressed': String(o.value === sel.value), 'aria-label': o.text, text: txt,
        onclick: function () { sel.value = o.value; renderChipsCurva(); dibujarCurva(); } }));
    });
  }

  function validarCelda(inp) {
    var v = inp.value.trim().replace(',', '.');
    var lim = limites();
    var mal = v !== '' && (!/^\d+(\.\d+)?$/.test(v) || Number(v) < lim.valorMin || Number(v) > lim.valorMax);
    inp.classList.toggle('invalido', mal);
    return !mal;
  }

  function onInputMatriz(e) {
    var inp = e.target;
    if (!inp.matches('input[data-key]')) return;
    if (inp.value.indexOf(',') !== -1) inp.value = inp.value.replace(',', '.');
    validarCelda(inp);
    dibujarCurva();
    guardarBorrador();
  }

  function onKeyMatriz(e) {
    var inp = e.target;
    if (!inp.matches('input[data-key]') || e.key !== 'Enter') return;
    e.preventDefault();
    var n = parseInt(inp.getAttribute('data-n'), 10), key = inp.getAttribute('data-key');
    var sig = document.querySelector('#matrices input[data-key="' + key + '"][data-n="' + (n - 1) + '"]');
    if (!sig) {
      // al final de la columna, pasar al tope de la siguiente columna
      var todos = Array.prototype.slice.call(document.querySelectorAll('#matrices input[data-n="' + ($('#cant').value) + '"]'))
        .filter(function (x) { return x.offsetParent !== null; });
      var idx = todos.findIndex(function (x) { return x.getAttribute('data-key') === key; });
      sig = todos[idx + 1];
    }
    if (sig) { sig.focus(); sig.select(); } else { inp.blur(); }
  }

  // ---------------------------------------------------------------- curva (canvas propio, sin librerías)
  function dibujarCurva() {
    var cv = $('#curva');
    var key = $('#curva-sel').value;
    var cant = parseInt($('#cant').value, 10) || 6;
    var dpr = window.devicePixelRatio || 1;
    var w = cv.clientWidth || 300, h = cv.clientHeight || 220;
    cv.width = w * dpr; cv.height = h * dpr;
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    var pts = [];
    for (var n = 1; n <= cant; n++) {
      var inp = document.querySelector('#matrices input[data-key="' + key + '"][data-n="' + n + '"]');
      if (inp && inp.value.trim() !== '' && validarCelda(inp)) pts.push({ x: n, y: Number(inp.value.replace(',', '.')) });
    }
    dibujarGrafico(ctx, { x: 0, y: 0, w: w, h: h }, pts, cant, { colorLinea: '#12355B', colorPunto: '#F2A900', fuente: 11, etiquetas: true });
  }

  function escalaMax(max) {
    if (!(max > 0)) return 5;
    var paso = Math.pow(10, Math.floor(Math.log10(max)));
    var m = Math.ceil((max * 1.15) / paso) * paso;
    return m <= max ? m + paso : m;
  }

  // Dibuja ejes + curva en un contexto 2D (se reutiliza la misma lógica en el PDF)
  function dibujarGrafico(ctx, box, pts, cant, op) {
    var izq = 34, abajo = 36, arriba = 14, der = 12;
    var x0 = box.x + izq, y0 = box.y + box.h - abajo, ancho = box.w - izq - der, alto = box.h - abajo - arriba;
    var ymax = escalaMax(Math.max.apply(null, pts.map(function (p) { return p.y; }).concat([0])));
    var X = function (n) { return x0 + (cant === 1 ? ancho / 2 : (n - 1) * ancho / (cant - 1)); };
    var Y = function (v) { return y0 - (v / ymax) * alto; };
    ctx.font = '500 ' + op.fuente + 'px PlexMono, ui-monospace, monospace';
    ctx.fillStyle = '#5B6B7F'; ctx.strokeStyle = '#E8ECF1'; ctx.lineWidth = 1;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (var i = 0; i <= 4; i++) {
      var v = ymax * i / 4, y = Y(v);
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x0 + ancho, y); ctx.stroke();
      ctx.fillText(String(Math.round(v * 100) / 100), x0 - 5, y);
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (var n = 1; n <= cant; n++) ctx.fillText(String(n), X(n), y0 + 5);
    ctx.font = op.fuente + 'px Plex, system-ui, sans-serif';
    ctx.fillText('Aislador N° (desde el conductor) · kV', x0 + ancho / 2, y0 + 7 + op.fuente);
    ctx.font = '500 ' + op.fuente + 'px PlexMono, ui-monospace, monospace';
    if (!pts.length) {
      ctx.textBaseline = 'middle'; ctx.fillStyle = '#9AA6B5'; ctx.font = '13px Plex, system-ui, sans-serif';
      ctx.fillText('Sin lecturas en esta columna', x0 + ancho / 2, y0 - alto / 2);
      return;
    }
    ctx.strokeStyle = op.colorLinea; ctx.lineWidth = 3; ctx.lineJoin = 'round';
    ctx.beginPath();
    pts.forEach(function (p, i) { if (i === 0) ctx.moveTo(X(p.x), Y(p.y)); else ctx.lineTo(X(p.x), Y(p.y)); });
    ctx.stroke();
    ctx.textBaseline = 'bottom'; ctx.lineWidth = 2;
    pts.forEach(function (p) {
      ctx.beginPath(); ctx.arc(X(p.x), Y(p.y), 5, 0, Math.PI * 2);
      ctx.fillStyle = op.colorPunto || op.colorLinea; ctx.fill(); ctx.strokeStyle = op.colorLinea; ctx.stroke();
      if (op.etiquetas) { ctx.fillStyle = '#0F1B2D'; ctx.fillText(String(p.y), X(p.x), Y(p.y) - 8); }
    });
  }

  // ---------------------------------------------------------------- GPS
  function pedirGPS() {
    var ay = $('#gps-ayuda');
    var box = $('#gps-box');
    if (!('geolocation' in navigator)) { ay.textContent = 'Este dispositivo no tiene GPS disponible.'; ay.className = 'ayuda mal'; box.className = 'gps mal'; return; }
    ay.textContent = 'Buscando señal GPS…'; ay.className = 'ayuda'; box.className = 'gps';
    navigator.geolocation.getCurrentPosition(function (p) {
      state.gps = { lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), precision: Math.round(p.coords.accuracy), t: Date.now() };
      $('#gps').textContent = state.gps.lat + ', ' + state.gps.lng;
      ay.textContent = 'Precisión ±' + state.gps.precision + ' m' + (state.gps.precision > 50 ? ' (baja, conviene reintentar)' : '');
      ay.className = 'ayuda ' + (state.gps.precision > 50 ? 'mal' : 'ok');
      box.className = 'gps ' + (state.gps.precision > 50 ? 'mal' : 'ok');
    }, function (err) {
      state.gps = null; $('#gps').textContent = 'Sin GPS';
      ay.textContent = (err.code === 1 ? 'Permiso denegado' : err.message) + '. Se puede guardar igual.';
      ay.className = 'ayuda mal'; box.className = 'gps mal';
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 15000 });
  }

  // ---------------------------------------------------------------- borrador (no se pierde nada si se cierra la app)
  function leerFormulario() {
    return {
      division: $('#division').value, responsable: $('#responsable').value, linea: $('#linea').value.trim(),
      perfilador: $('#perfilador').value.trim(), piquete: $('#piquete').value.trim(), tipo: $('#tipo').value,
      cant: $('#cant').value, ladoA: $('#lado-a').value, ladoB: $('#lado-b').value, obs: $('#obs').value,
      valores: leerValores()
    };
  }
  var guardarBorrador = debounce(function () { if (state.cat) LS.set(K.borrador, leerFormulario()); }, 300);

  function restaurarBorrador() {
    var b = LS.get(K.borrador, null);
    if (!b) return;
    $('#division').value = b.division || ''; poblarResponsables(b.responsable);
    $('#linea').value = b.linea || ''; $('#perfilador').value = b.perfilador || '';
    $('#piquete').value = b.piquete || ''; $('#tipo').value = b.tipo || '';
    if (b.cant) $('#cant').value = b.cant;
    $('#lado-a').value = b.ladoA || ''; $('#lado-b').value = b.ladoB || ''; $('#obs').value = b.obs || '';
    validarLinea(); marcarTipo(); marcarCant(); etiquetaGuardar();
    construirMatrices(b.valores || {});
  }

  // ---------------------------------------------------------------- guardar
  function marcar(sel, mal) { $(sel).classList.toggle('invalido', !!mal); return !mal; }

  function validarFormulario() {
    var errores = [];
    var f = leerFormulario();
    if (!marcar('#division', !f.division)) errores.push('la división');
    if (!marcar('#responsable', !f.responsable)) errores.push('el jefe de trabajo');
    if (!validarLinea()) { marcar('#linea', true); errores.push('una línea del catálogo'); }
    if (!marcar('#perfilador', !f.perfilador)) errores.push('el perfilador / equipo');
    if (!marcar('#piquete', !f.piquete)) errores.push('el piquete');
    $('#tipo-opciones').classList.toggle('invalido', !f.tipo);
    if (!f.tipo) errores.push('el tipo de apoyo');
    var t = tipoActual();
    if (t && t.requiereLados) {
      if (!marcar('#lado-a', !f.ladoA.trim())) errores.push('el nombre del lado A');
      if (!marcar('#lado-b', !f.ladoB.trim())) errores.push('el nombre del lado B');
    } else { marcar('#lado-a', false); marcar('#lado-b', false); }
    var celdasMal = 0, lecturas = 0;
    document.querySelectorAll('#matrices input[data-key]').forEach(function (i) {
      if (!validarCelda(i)) celdasMal++;
      else if (i.value.trim() !== '') lecturas++;
    });
    var lim = limites();
    if (celdasMal) errores.push('corregir ' + celdasMal + ' valor(es) inválido(s) (números entre ' + lim.valorMin + ' y ' + lim.valorMax + ')');
    if (!celdasMal && !lecturas) errores.push('al menos una lectura');
    return errores;
  }

  function armarRegistro() {
    var f = leerFormulario(), m = MODOS[modoActual()];
    var lecturas = [];
    document.querySelectorAll('#matrices input[data-key]').forEach(function (i) {
      var v = i.value.trim().replace(',', '.');
      if (v === '') return;
      var p = i.getAttribute('data-key').split('_');
      lecturas.push({ lado: p[0], fase: p[1], cara: p[2], aislador: parseInt(i.getAttribute('data-n'), 10), valor: Number(v) });
    });
    return {
      id: uuid(), division: f.division, responsable: f.responsable, linea: f.linea, perfilador: f.perfilador,
      piquete: f.piquete, tipoApoyo: f.tipo, cantAisladores: parseInt(f.cant, 10),
      ladoA: f.ladoA.trim() || 'LADO A', ladoB: m.lados.length > 1 ? (f.ladoB.trim() || 'LADO B') : '',
      lecturas: lecturas, lat: state.gps ? state.gps.lat : '', lng: state.gps ? state.gps.lng : '',
      precision: state.gps ? state.gps.precision : '', fechaCampo: new Date().toISOString(),
      observaciones: f.obs.trim(), versionApp: CFG.VERSION
    };
  }

  function claveHist(linea, piq) { return norm(linea) + '|' + norm(piq); }

  function onGuardar(ev) {
    ev.preventDefault();
    var errores = validarFormulario();
    if (errores.length) {
      aviso('#form-msg', 'error', 'Falta completar: ' + errores.join(', ') + '.');
      var primero = document.querySelector('#form-perfilado .invalido:not(.sr)');
      if (primero) primero.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    var reg = armarRegistro();
    var hist = LS.get(K.hist, []);
    if (hist.indexOf(claveHist(reg.linea, reg.piquete)) !== -1 &&
        !window.confirm('El piquete ' + reg.piquete + ' de esta línea ya se cargó desde este teléfono. ¿Guardarlo igual? (en el reporte queda la última medición)')) {
      return;
    }
    var btn = $('#btn-guardar');
    btn.disabled = true;
    idb.poner({ id: reg.id, registro: reg, creado: Date.now(), intentos: 0, estado: 'pendiente', error: '' })
      .then(function () {
        hist.push(claveHist(reg.linea, reg.piquete));
        LS.set(K.hist, hist.slice(-500));
        aviso('#form-msg', 'ok', 'Piquete ' + reg.piquete + ' guardado en el teléfono. ' + (navigator.onLine ? 'Enviando…' : 'Se enviará cuando haya señal.'));
        limpiarDespuesDeGuardar(reg.piquete);
        actualizarBadge();
        sincronizarCola();
      })
      .catch(function (e) { aviso('#form-msg', 'error', 'No se pudo guardar en el teléfono: ' + (e && e.message || e)); })
      .finally(function () { btn.disabled = false; });
  }

  function etiquetaGuardar() {
    var p = $('#piquete').value.trim();
    $('#btn-guardar-txt').textContent = p ? 'Guardar piquete ' + p : 'Guardar piquete';
  }

  function limpiarDespuesDeGuardar(piq) {
    // Se conservan división, responsable, línea, perfilador, tipo y cantidad: la cuadrilla sigue en la misma línea.
    var n = parseInt(piq, 10);
    $('#piquete').value = String(n) === piq ? String(n + 1) : '';
    $('#piquete-ayuda').textContent = String(n) === piq ? 'Sugerido: siguiente piquete' : '';
    $('#obs').value = '';
    construirMatrices({});
    etiquetaGuardar();
    guardarBorrador();
    pedirGPS();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------------------------------------------------------------- cola de envío
  function actualizarBadge() {
    return idb.todos().then(function (items) {
      var b = $('#badge-pend');
      b.textContent = String(items.length);
      b.hidden = items.length === 0;
      return items;
    }).catch(function () { return []; });
  }

  function programarReintento() {
    clearTimeout(state.retryTimer);
    state.retryMs = Math.min(state.retryMs ? state.retryMs * 2 : 15000, 300000);
    state.retryTimer = setTimeout(sincronizarCola, state.retryMs);
  }

  function sincronizarCola() {
    if (state.syncing || !navigator.onLine || !sesionValida(state.sesion) || !idb.db) return Promise.resolve();
    state.syncing = true;
    var enviados = 0, falloRed = false;
    return idb.todos().then(function (items) {
      var pend = items.filter(function (i) { return i.estado === 'pendiente'; }).sort(function (a, b) { return a.creado - b.creado; });
      if (pend.length) aviso('#sync-msg', 'info', 'Enviando ' + pend.length + ' piquete(s)…');
      return pend.reduce(function (p, it) {
        return p.then(function () {
          if (falloRed) return;
          return api('guardar', { registro: it.registro }, 45000).then(function () {
            enviados++; enviadosHoy(1);
            return idb.borrar(it.id);
          }).catch(function (e) {
            it.intentos++; it.error = e.message;
            if (e.code === 'VALIDACION' || e.code === 'NO_ENCONTRADO') it.estado = 'rechazado';
            else falloRed = true;
            return idb.poner(it);
          });
        });
      }, Promise.resolve());
    }).then(function () {
      if (falloRed) { programarReintento(); aviso('#sync-msg', 'alerta', 'No se pudo enviar todo. Se reintentará automáticamente.'); }
      else { state.retryMs = 0; if (enviados) aviso('#sync-msg', 'ok', enviados + ' piquete(s) enviados a la planilla.'); }
      if (enviados) {
        toast(enviados === 1 ? 'Piquete enviado a la planilla' : enviados + ' piquetes enviados a la planilla');
        var fm = $('#form-msg .aviso.ok');
        if (fm && /Enviando/.test(fm.textContent)) fm.textContent = fm.textContent.replace('Enviando…', 'Enviado a la planilla.');
      }
    }).finally(function () {
      state.syncing = false;
      renderPendientes();
    });
  }

  var SVG_NS = 'http://www.w3.org/2000/svg';
  function icono(d, cls) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'i' + (cls ? ' ' + cls : '')); svg.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS(SVG_NS, 'path'); p.setAttribute('d', d); svg.appendChild(p);
    return svg;
  }
  function lineaConTag(linea) {
    var kv = kvDe(linea);
    return el('div', { class: 'lin' }, [kv ? el('span', { class: 'tag-kv', text: kv }) : null, el('span', { text: sinTension(linea) })]);
  }
  function enviadosHoy(sumar) {
    var hoy = new Date().toDateString(), c = LS.get('pf3_enviados', { dia: hoy, n: 0 });
    if (c.dia !== hoy) c = { dia: hoy, n: 0 };
    if (sumar) { c.n += sumar; LS.set('pf3_enviados', c); }
    return c.n;
  }

  function renderPendientes() {
    return actualizarBadge().then(function (items) {
      var ul = $('#lista-pendientes');
      ul.textContent = '';
      var rech = items.filter(function (i) { return i.estado === 'rechazado'; }).length;
      $('#res-espera').textContent = String(items.length - rech);
      $('#res-rech').textContent = String(rech);
      $('#res-env').textContent = String(enviadosHoy(0));
      $('#btn-sync').hidden = items.length - rech === 0;
      if (!items.length) { ul.appendChild(el('li', { class: 'vacio', text: 'No hay nada pendiente. Todo está en la planilla.' })); return; }
      items.sort(function (a, b) { return a.creado - b.creado; }).forEach(function (it) {
        var r = it.registro, esRech = it.estado === 'rechazado';
        var hijos = [
          el('div', { class: 'fila1' }, [
            el('div', { class: 'piq' }, [el('span', { text: 'Piquete' }), el('b', { text: r.piquete })]),
            el('span', { class: 'estado ' + (esRech ? 'rechazado' : 'espera'), text: esRech ? 'Rechazado' : 'En espera' })
          ]),
          lineaConTag(r.linea),
          el('div', { class: 'det', text: capitalizar(r.tipoApoyo) + ' · ' + r.cantAisladores + ' aisladores · ' + fmtFecha(it.creado) })
        ];
        var descartar = el('button', { type: 'button', class: 'btn-peligro btn-icono', 'aria-label': 'Descartar piquete ' + r.piquete, onclick: function () {
          if (window.confirm('¿Descartar el piquete ' + r.piquete + '? Se pierde lo cargado.')) idb.borrar(it.id).then(renderPendientes);
        } }, [icono('M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3')]);
        if (esRech) {
          hijos.push(el('div', { class: 'motivo', text: it.error }));
          hijos.push(el('div', { class: 'fila-btns' }, [
            el('button', { type: 'button', class: 'btn btn-chico', style: 'flex:1', text: 'Corregir', onclick: function () { corregir(it); } }),
            el('button', { type: 'button', class: 'btn-sec', text: 'Reintentar', onclick: function () {
              it.estado = 'pendiente'; it.error = ''; idb.poner(it).then(sincronizarCola);
            } }),
            descartar
          ]));
        } else {
          hijos.push(el('div', { class: 'pie' }, [
            icono('M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0'),
            el('span', { style: 'flex:1', text: it.error ? 'Último intento: ' + it.error : 'Guardado en el teléfono. Se enviará cuando haya señal.' }),
            descartar
          ]));
        }
        ul.appendChild(el('li', { class: 'item' + (esRech ? ' rechazado' : '') }, hijos));
      });
    });
  }

  function corregir(it) {
    var r = it.registro, valores = {};
    r.lecturas.forEach(function (l) { valores[l.lado + '_' + l.fase + '_' + l.cara + '|' + l.aislador] = String(l.valor); });
    $('#division').value = r.division; poblarResponsables(r.responsable);
    $('#linea').value = r.linea; $('#perfilador').value = r.perfilador; $('#piquete').value = r.piquete;
    $('#tipo').value = r.tipoApoyo; $('#cant').value = String(r.cantAisladores);
    $('#lado-a').value = r.ladoA; $('#lado-b').value = r.ladoB; $('#obs').value = r.observaciones;
    validarLinea(); marcarTipo(); marcarCant(); etiquetaGuardar(); construirMatrices(valores);
    idb.borrar(it.id).then(function () {
      actualizarBadge(); guardarBorrador(); irTab('cargar');
      aviso('#form-msg', 'alerta', 'Corregí el piquete y volvé a guardarlo. Motivo del rechazo: ' + it.error);
    });
  }

  // ---------------------------------------------------------------- reportes
  function renderLineasRep(lista) {
    var ul = $('#lista-lineas'), filtro = norm($('#rep-filtro').value);
    ul.textContent = '';
    var vis = (lista || []).filter(function (l) { return !filtro || filtro.split(/\s+/).every(function (p) { return norm(l.linea).indexOf(p) !== -1; }); });
    if (!vis.length) { ul.appendChild(el('li', { class: 'vacio', text: lista && lista.length ? 'Ninguna línea coincide.' : 'Todavía no hay perfilados cargados.' })); return; }
    vis.forEach(function (l) {
      var btn = el('button', { type: 'button', class: 'btn btn-chico', 'aria-label': 'Descargar PDF de ' + l.linea }, [icono('M12 4v11M7 10l5 5 5-5M5 20h14'), el('span', { text: 'PDF' })]);
      btn.addEventListener('click', function () { descargarPDF(l.linea, btn); });
      ul.appendChild(el('li', { class: 'item' }, [
        lineaConTag(l.linea),
        el('div', { class: 'rep-fila' }, [
          el('div', { class: 'info' }, [
            el('b', { text: l.piquetes + (l.piquetes === 1 ? ' piquete' : ' piquetes') }),
            el('span', { text: 'Último: ' + fmtFecha(l.ultima) })
          ]),
          btn
        ])
      ]));
    });
  }

  function cargarLineasRep() {
    var cache = LS.get(K.lineasRep, null);
    if (cache) renderLineasRep(cache.lineas);
    if (!navigator.onLine) { aviso('#rep-msg', 'alerta', 'Sin conexión: se muestra la última lista descargada.'); return; }
    aviso('#rep-msg', 'info', 'Consultando…');
    api('lineas').then(function (r) {
      LS.set(K.lineasRep, { lineas: r.lineas, t: Date.now() });
      aviso('#rep-msg', '', '');
      renderLineasRep(r.lineas);
    }).catch(function (e) { aviso('#rep-msg', 'error', e.message); });
  }

  function descargarPDF(linea, btn) {
    var lbl = btn.querySelector('span') || btn, txt = lbl.textContent;
    btn.disabled = true; lbl.textContent = 'Generando…';
    var guardados = LS.get(K.rep, {});
    var obtener = navigator.onLine
      ? api('reporte', { linea: linea }, 60000).then(function (r) {
          guardados[linea] = r;
          var claves = Object.keys(guardados);
          if (claves.length > 8) delete guardados[claves[0]];
          LS.set(K.rep, guardados);
          return r;
        })
      : (guardados[linea] ? Promise.resolve(guardados[linea]) : Promise.reject(new ApiError('RED', 'Sin conexión y sin una copia guardada de esta línea.')));
    obtener.then(function (rep) {
      if (!window.PerfiladoPDF || !window.jspdf) throw new Error('El generador de PDF no se cargó. Recargá la app.');
      return window.PerfiladoPDF.generar(rep, { version: CFG.VERSION });
    }).then(function () {
      if (!navigator.onLine) toast('PDF generado con la última copia descargada.');
    }).catch(function (e) {
      aviso('#rep-msg', 'error', e.message || String(e));
    }).finally(function () { btn.disabled = false; lbl.textContent = txt; });
  }

  // ---------------------------------------------------------------- ajustes
  function renderAjustes() {
    var dl = $('#info-sesion'); dl.textContent = '';
    var s = state.sesion || {};
    [['Usuario', s.usuario], ['Nombre', s.nombre], ['Rol', s.rol], ['Sesión vence', s.exp ? fmtFecha(s.exp) : ''],
     ['Catálogos', state.cat ? state.cat.lineas.length + ' líneas · ' + fmtFecha(state.cat.fecha) : 'sin descargar'],
     ['Versión', CFG.VERSION]].forEach(function (kv) {
      dl.appendChild(el('dt', { text: kv[0] })); dl.appendChild(el('dd', { text: kv[1] || '—' }));
    });
    $('#api-url').value = LS.get(K.api, '');
  }

  function irTab(nombre) {
    state.tab = nombre;
    actualizarEncabezado(nombre);
    document.querySelectorAll('.tab').forEach(function (t) { t.hidden = t.id !== 'tab-' + nombre; });
    document.querySelectorAll('nav.tabs button').forEach(function (b) { b.classList.toggle('activo', b.getAttribute('data-tab') === nombre); });
    if (nombre === 'pendientes') renderPendientes();
    if (nombre === 'reportes') cargarLineasRep();
    if (nombre === 'ajustes') renderAjustes();
    if (nombre === 'cargar') dibujarCurva();
    window.scrollTo(0, 0);
  }

  function estadoRed() {
    var on = navigator.onLine, c = $('#chip-red');
    c.textContent = on ? 'En línea' : 'Sin señal';
    c.classList.toggle('offline', !on);
    $('#chip-red-login').textContent = on ? 'En línea' : 'Sin señal';
  }

  // ---------------------------------------------------------------- service worker
  function registrarSW() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('./sw.js', { scope: './' }).then(function (reg) {
      function avisar(w) { if (w && navigator.serviceWorker.controller) { $('#banner-update').hidden = false; state.swEsperando = w; } }
      avisar(reg.waiting);
      reg.addEventListener('updatefound', function () {
        var w = reg.installing;
        w.addEventListener('statechange', function () { if (w.state === 'installed') avisar(w); });
      });
      document.addEventListener('visibilitychange', function () { if (!document.hidden) reg.update().catch(function () {}); });
    }).catch(function (e) { console.warn('SW', e); });
    var recargado = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () { if (!recargado) { recargado = true; location.reload(); } });
    $('#btn-actualizar-app').addEventListener('click', function () {
      if (state.swEsperando) state.swEsperando.postMessage('SKIP_WAITING'); else location.reload();
    });
  }

  // ---------------------------------------------------------------- arranque
  function eventos() {
    $('#form-login').addEventListener('submit', onLogin);
    $('#form-perfilado').addEventListener('submit', onGuardar);
    $('#form-perfilado').addEventListener('input', function (e) {
      if (e.target.classList.contains('invalido') && !e.target.matches('#matrices input')) e.target.classList.remove('invalido');
      if (!e.target.matches('#matrices input')) guardarBorrador();
    });
    $('#division').addEventListener('change', function () { poblarResponsables(''); guardarBorrador(); });
    $('#tipo').addEventListener('change', function () { marcarTipo(); $('#tipo-opciones').classList.remove('invalido'); construirMatrices(); guardarBorrador(); });
    $('#cant').addEventListener('change', function () { marcarCant(); construirMatrices(); guardarBorrador(); });
    $('#cant-menos').addEventListener('click', function () { cambiarCant(-1); });
    $('#cant-mas').addEventListener('click', function () { cambiarCant(1); });
    var renombrar = debounce(function () { construirMatrices(); }, 400);
    $('#lado-a').addEventListener('input', renombrar);
    $('#lado-b').addEventListener('input', renombrar);
    $('#curva-sel').addEventListener('change', dibujarCurva);
    $('#matrices').addEventListener('input', onInputMatriz);
    $('#matrices').addEventListener('keydown', onKeyMatriz);
    $('#linea').addEventListener('focus', mostrarSugerencias);
    $('#linea').addEventListener('input', function () { mostrarSugerencias(); validarLinea(); });
    $('#linea').addEventListener('keydown', teclaLinea);
    $('#linea').addEventListener('blur', function () { setTimeout(function () { $('#linea-sug').hidden = true; validarLinea(); }, 150); });
    $('#piquete').addEventListener('input', function () { $('#piquete-ayuda').textContent = ''; etiquetaGuardar(); });
    $('#btn-gps').addEventListener('click', pedirGPS);
    $('#btn-limpiar').addEventListener('click', function () {
      if (window.confirm('¿Borrar todas las lecturas cargadas en la matriz?')) { construirMatrices({}); guardarBorrador(); }
    });
    $('#btn-sync').addEventListener('click', function () { state.retryMs = 0; sincronizarCola(); });
    $('#btn-rep-actualizar').addEventListener('click', cargarLineasRep);
    $('#rep-filtro').addEventListener('input', function () { var c = LS.get(K.lineasRep, null); renderLineasRep(c ? c.lineas : []); });
    $('#btn-catalogos').addEventListener('click', function () { sincronizarCatalogos(true).then(renderAjustes); });
    $('#btn-salir').addEventListener('click', function () {
      if (!window.confirm('¿Cerrar sesión? Lo pendiente queda guardado y se enviará al volver a ingresar.')) return;
      state.sesion = null; LS.del(K.sesion); mostrarVista();
    });
    $('#btn-api-guardar').addEventListener('click', function () {
      var v = $('#api-url').value.trim();
      if (v && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(v)) { aviso('#ajustes-msg', 'error', 'La dirección debe ser del tipo https://script.google.com/macros/s/…/exec'); return; }
      if (v) LS.set(K.api, v); else LS.del(K.api);
      aviso('#ajustes-msg', 'ok', 'Dirección guardada.');
    });
    document.querySelectorAll('nav.tabs button').forEach(function (b) { b.addEventListener('click', function () { irTab(b.getAttribute('data-tab')); }); });
    window.addEventListener('online', function () { estadoRed(); state.retryMs = 0; sincronizarCatalogos(false); sincronizarCola(); });
    window.addEventListener('offline', estadoRed);
    window.addEventListener('resize', debounce(dibujarCurva, 200));
    document.addEventListener('visibilitychange', function () { if (!document.hidden) sincronizarCola(); });
  }

  function iniciar() {
    state.sesion = LS.get(K.sesion, null);
    state.cat = LS.get(K.cat, null);
    eventos();
    estadoRed();
    registrarSW();
    poblarCatalogos();
    restaurarBorrador();
    mostrarVista();
    pedirGPS();
    idb.abrir().then(function () {
      renderPendientes();
      if (sesionValida(state.sesion)) {
        sincronizarCatalogos(false);
        sincronizarCola();
      }
    }).catch(function (e) {
      aviso('#form-msg', 'error', 'Este navegador no permite guardar datos sin conexión (' + (e && e.message || e) + '). Revisá que no esté en modo incógnito.');
    });
  }

  window.PerfiladoApp = { dibujarGrafico: dibujarGrafico, escalaMax: escalaMax };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();
