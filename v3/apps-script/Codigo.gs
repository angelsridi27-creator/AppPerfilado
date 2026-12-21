/**
 * PERFILADO DE CADENAS DE AISLADORES — Backend v3
 * Script vinculado a la planilla "App_Perfilado_v3".
 *
 * Diferencias con la v2:
 *  - Datos en tablas planas (Registros + Lecturas) en vez de bloques combinados.
 *  - Acceso con usuario y clave; la app recibe un token firmado (HMAC) con vencimiento.
 *  - Validación completa del lado del servidor (catálogos, rangos, columnas por tipo de apoyo).
 *  - Bloqueo (LockService) en las escrituras y control de duplicados por ID de registro.
 *  - El PDF se arma en el teléfono: el servidor solo entrega los datos de la línea.
 *  - Protección contra inyección de fórmulas en los textos que llegan desde la app.
 */

var V3 = {
  VERSION: '3.0.0',
  TZ: 'America/Argentina/Cordoba',
  OLD_SS_ID: '1coYypmpKyv6KOuR0zGtbtHQ6AoryHk7hHhZJN3BxjN0', // planilla v2 (solo lectura)
  TOKEN_DIAS: 30,
  MIN_AISL: 5,
  MAX_AISL: 14,
  VALOR_MIN: 0,
  VALOR_MAX: 200,
  HASH_ITER: 200,
  MAX_INTENTOS: 6,
  CACHE_SEG: 600
};

var DIVISIONES = ['Cordoba', 'Reolin', 'Isla Verde', 'Levalle'];
var LADOS = ['A', 'B'];
var FASES = ['F1', 'F2', 'F3'];
var CARAS = ['EXT', 'INT'];
// Columnas de lecturas: A_F1_EXT, A_F1_INT, A_F2_EXT, ... B_F3_INT (12)
var COLS_LECTURA = (function () {
  var out = [];
  LADOS.forEach(function (l) { FASES.forEach(function (f) { CARAS.forEach(function (c) { out.push(l + '_' + f + '_' + c); }); }); });
  return out;
})();

var HOJAS = {
  Registros: ['ID', 'FechaServidor', 'FechaCampo', 'Division', 'Responsable', 'Linea', 'Perfilador', 'Piquete',
    'TipoApoyo', 'Modo', 'CantAisladores', 'LadoA', 'LadoB', 'Lat', 'Lng', 'PrecisionGPS_m', 'Observaciones',
    'Usuario', 'VersionApp', 'Estado', 'Origen'],
  Lecturas: ['ID', 'Linea', 'Piquete', 'Aislador'].concat(COLS_LECTURA),
  Lineas: ['Linea', 'Activa'],
  Responsables: ['Division', 'Responsable', 'Activo'],
  TiposApoyo: ['Tipo', 'Modo', 'RequiereLados'],
  Usuarios: ['Usuario', 'Nombre', 'Rol', 'Activo', 'Salt', 'ClaveHash', 'UltimoIngreso'],
  Log: ['Fecha', 'Usuario', 'Accion', 'Detalle']
};

// Qué columnas admite cada modo de matriz
var MODOS = {
  SS: { lados: ['A'], caras: ['EXT'] },          // Suspensión simple
  SD_RS: { lados: ['A', 'B'], caras: ['EXT'] },  // Suspensión doble / Retención simple
  RD: { lados: ['A', 'B'], caras: ['EXT', 'INT'] } // Retención doble
};

// ============================================================================
// 1. ENTRADA HTTP
// ============================================================================

function doGet() {
  return json_({ ok: true, app: 'perfilado', version: V3.VERSION });
}

function doPost(e) {
  var req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '');
  } catch (err) {
    return json_(fallo_('VALIDACION', 'Pedido mal formado.'));
  }
  try {
    var accion = String(req.action || '');
    if (accion === 'login') return json_(login_(req));
    if (accion === 'ping') return json_({ ok: true, version: V3.VERSION });

    var user = verificarToken_(req.token);
    switch (accion) {
      case 'yo': return json_({ ok: true, usuario: user.usuario, nombre: user.nombre, rol: user.rol });
      case 'catalogos': return json_(catalogos_());
      case 'guardar': return json_(guardar_(user, req.registro));
      case 'lineas': return json_(lineas_());
      case 'reporte': return json_(reporte_(req.linea));
      default: throw errorV3_('VALIDACION', 'Acción desconocida.');
    }
  } catch (err) {
    if (err && err.codigo) return json_(fallo_(err.codigo, err.message));
    log_('', 'ERROR', String(err && err.stack || err));
    return json_(fallo_('SERVIDOR', 'Error interno del servidor.'));
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function fallo_(codigo, mensaje) { return { ok: false, code: codigo, message: mensaje }; }
function errorV3_(codigo, mensaje) { var e = new Error(mensaje); e.codigo = codigo; return e; }

// ============================================================================
// 2. USUARIOS, CLAVES Y TOKENS
// ============================================================================

function login_(req) {
  var usuario = String(req.usuario || '').trim().toLowerCase();
  var clave = String(req.clave || '');
  if (!usuario || !clave) throw errorV3_('AUTH', 'Ingresá usuario y clave.');

  var cache = CacheService.getScriptCache();
  var kIntentos = 'intentos_' + usuario;
  var intentos = Number(cache.get(kIntentos) || 0);
  if (intentos >= V3.MAX_INTENTOS) throw errorV3_('AUTH', 'Demasiados intentos. Esperá 15 minutos.');

  var u = buscarUsuario_(usuario);
  var okClave = u && u.activo && u.claveHash && hashClave_(clave, u.salt) === u.claveHash;
  if (!okClave) {
    cache.put(kIntentos, String(intentos + 1), 900);
    log_(usuario, 'LOGIN_FALLIDO', '');
    throw errorV3_('AUTH', 'Usuario o clave incorrectos.');
  }
  cache.remove(kIntentos);
  marcarIngreso_(u.fila);

  var exp = Date.now() + V3.TOKEN_DIAS * 86400000;
  return { ok: true, token: firmarToken_({ u: u.usuario, exp: exp }), usuario: u.usuario, nombre: u.nombre, rol: u.rol, exp: exp };
}

function verificarToken_(token) {
  token = String(token || '');
  var partes = token.split('.');
  if (partes.length !== 2) throw errorV3_('AUTH', 'Sesión inválida. Ingresá de nuevo.');
  if (firma_(partes[0]) !== partes[1]) throw errorV3_('AUTH', 'Sesión inválida. Ingresá de nuevo.');
  var datos;
  try {
    var b64 = partes[0] + '===='.substring(0, (4 - partes[0].length % 4) % 4);
    datos = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(b64)).getDataAsString());
  } catch (e) { throw errorV3_('AUTH', 'Sesión inválida. Ingresá de nuevo.'); }
  if (!datos.exp || datos.exp < Date.now()) throw errorV3_('AUTH', 'La sesión venció. Ingresá de nuevo.');
  var u = buscarUsuario_(datos.u);
  if (!u || !u.activo) throw errorV3_('AUTH', 'Usuario deshabilitado.');
  return u;
}

function firmarToken_(obj) {
  var payload = Utilities.base64EncodeWebSafe(JSON.stringify(obj)).replace(/=+$/, '');
  return payload + '.' + firma_(payload);
}

function firma_(payload) {
  var bytes = Utilities.computeHmacSha256Signature(payload, secreto_());
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function secreto_() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty('TOKEN_SECRET');
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('TOKEN_SECRET', s);
  }
  return s;
}

function hashClave_(clave, salt) {
  var h = salt + ':' + clave;
  for (var i = 0; i < V3.HASH_ITER; i++) {
    h = hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h + ':' + salt, Utilities.Charset.UTF_8));
  }
  return h;
}

function hex_(bytes) {
  return bytes.map(function (b) { var v = (b < 0 ? b + 256 : b).toString(16); return v.length === 1 ? '0' + v : v; }).join('');
}

function usuarios_() {
  var cache = CacheService.getScriptCache();
  var c = cache.get('usuarios');
  if (c) return JSON.parse(c);
  var sh = hoja_('Usuarios');
  var ult = ultimaFila_(sh);
  var vals = ult > 1 ? sh.getRange(2, 1, ult - 1, HOJAS.Usuarios.length).getValues() : [];
  var lista = vals.map(function (r, i) {
    return {
      fila: i + 2, usuario: String(r[0]).trim().toLowerCase(), nombre: String(r[1]).trim(),
      rol: String(r[2]).trim().toUpperCase() || 'CARGA', activo: r[3] === true || String(r[3]).toUpperCase() === 'TRUE',
      salt: String(r[4]), claveHash: String(r[5])
    };
  }).filter(function (u) { return u.usuario; });
  cache.put('usuarios', JSON.stringify(lista), 300);
  return lista;
}

function buscarUsuario_(usuario) {
  usuario = String(usuario || '').trim().toLowerCase();
  var lista = usuarios_();
  for (var i = 0; i < lista.length; i++) if (lista[i].usuario === usuario) return lista[i];
  return null;
}

function marcarIngreso_(fila) {
  try { hoja_('Usuarios').getRange(fila, 7).setValue(new Date()); } catch (e) { /* no crítico */ }
}

// ============================================================================
// 3. CATÁLOGOS
// ============================================================================

function catalogos_() {
  var cache = CacheService.getScriptCache();
  var c = cache.get('catalogos');
  if (c) return JSON.parse(c);

  var lineas = filas_('Lineas').filter(function (r) { return r[0] && esVerdadero_(r[1]); })
    .map(function (r) { return String(r[0]).trim(); });

  var divisiones = {};
  DIVISIONES.forEach(function (d) { divisiones[d] = []; });
  filas_('Responsables').forEach(function (r) {
    var d = String(r[0]).trim(), p = String(r[1]).trim();
    if (d && p && esVerdadero_(r[2])) {
      if (!divisiones[d]) divisiones[d] = [];
      divisiones[d].push(p);
    }
  });

  var tipos = filas_('TiposApoyo').filter(function (r) { return r[0] && MODOS[String(r[1]).trim()]; })
    .map(function (r) { return { tipo: String(r[0]).trim(), modo: String(r[1]).trim(), requiereLados: esVerdadero_(r[2]) }; });

  var out = { ok: true, version: V3.VERSION, lineas: lineas, divisiones: divisiones, tipos: tipos,
    limites: { minAisl: V3.MIN_AISL, maxAisl: V3.MAX_AISL, valorMin: V3.VALOR_MIN, valorMax: V3.VALOR_MAX } };
  try { cache.put('catalogos', JSON.stringify(out), V3.CACHE_SEG); } catch (e) { /* demasiado grande: sin caché */ }
  return out;
}

// ============================================================================
// 4. GUARDAR UN PIQUETE
// ============================================================================

function guardar_(user, r) {
  var reg = validarRegistro_(r || {});

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw errorV3_('OCUPADO', 'El servidor está ocupado, se reintentará.');
  try {
    var shR = hoja_('Registros');
    if (ultimaFila_(shR) > 1) {
      var existe = shR.getRange(2, 1, ultimaFila_(shR) - 1, 1).createTextFinder(reg.id).matchEntireCell(true).findNext();
      if (existe) return { ok: true, id: reg.id, duplicado: true };
    }

    var ahora = new Date();
    var filaReg = [reg.id, ahora, reg.fechaCampo, reg.division, reg.responsable, reg.linea, reg.perfilador, reg.piquete,
      reg.tipoApoyo, reg.modo, reg.cant, reg.ladoA, reg.ladoB, reg.lat, reg.lng, reg.precision, reg.observaciones,
      user.usuario, reg.versionApp, 'ACTIVO', 'APP'].map(seguro_);
    shR.getRange(ultimaFila_(shR) + 1, 1, 1, filaReg.length).setValues([filaReg]);

    var shL = hoja_('Lecturas');
    var filasL = reg.matriz.map(function (vals, idx) {
      return [reg.id, reg.linea, reg.piquete, reg.cant - idx].map(seguro_).concat(vals);
    });
    shL.getRange(ultimaFila_(shL) + 1, 1, filasL.length, HOJAS.Lecturas.length).setValues(filasL);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  CacheService.getScriptCache().remove('lineas');
  return { ok: true, id: reg.id, duplicado: false, piquete: reg.piquete, linea: reg.linea };
}

function validarRegistro_(r) {
  var cat = catalogos_();
  var err = function (m) { throw errorV3_('VALIDACION', m); };

  var id = String(r.id || '');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) err('ID de registro inválido.');

  var linea = texto_(r.linea, 120);
  if (cat.lineas.indexOf(linea) === -1) err('La línea "' + linea + '" no está en el catálogo.');

  var division = texto_(r.division, 40);
  if (!cat.divisiones[division]) err('División inválida.');
  var responsable = texto_(r.responsable, 80);
  if (cat.divisiones[division].indexOf(responsable) === -1) err('El responsable no pertenece a la división elegida.');

  var tipo = null;
  cat.tipos.forEach(function (t) { if (t.tipo === texto_(r.tipoApoyo, 60)) tipo = t; });
  if (!tipo) err('Tipo de apoyo inválido.');
  var modo = MODOS[tipo.modo];

  var piquete = texto_(r.piquete, 20);
  if (!piquete) err('Falta el número de piquete.');
  var perfilador = texto_(r.perfilador, 60);
  if (!perfilador) err('Falta el perfilador / equipo.');

  var cant = parseInt(r.cantAisladores, 10);
  if (!(cant >= V3.MIN_AISL && cant <= V3.MAX_AISL)) err('Cantidad de aisladores fuera de rango (' + V3.MIN_AISL + ' a ' + V3.MAX_AISL + ').');

  var ladoA = texto_(r.ladoA, 40) || 'LADO A';
  var ladoB = modo.lados.length > 1 ? (texto_(r.ladoB, 40) || 'LADO B') : '';
  if (tipo.requiereLados && (!texto_(r.ladoA, 40) || !texto_(r.ladoB, 40))) err('En retención hay que nombrar los dos lados.');

  // Matriz: fila 0 = aislador más alto (cant), última fila = aislador 1
  var matriz = [];
  for (var i = 0; i < cant; i++) matriz.push(COLS_LECTURA.map(function () { return ''; }));
  var lect = Array.isArray(r.lecturas) ? r.lecturas : [];
  if (lect.length === 0) err('No hay lecturas cargadas.');
  if (lect.length > cant * COLS_LECTURA.length) err('Demasiadas lecturas.');
  lect.forEach(function (m) {
    var lado = String(m.lado), fase = String(m.fase), cara = String(m.cara);
    var n = parseInt(m.aislador, 10);
    if (modo.lados.indexOf(lado) === -1 || FASES.indexOf(fase) === -1 || modo.caras.indexOf(cara) === -1) {
      err('Lectura en una columna que no corresponde a ' + tipo.tipo + '.');
    }
    if (!(n >= 1 && n <= cant)) err('Número de aislador inválido.');
    var v = Number(String(m.valor).replace(',', '.'));
    if (!isFinite(v) || v < V3.VALOR_MIN || v > V3.VALOR_MAX) err('Valor fuera de rango en aislador ' + n + ' (' + lado + ' ' + fase + ' ' + cara + ').');
    matriz[cant - n][COLS_LECTURA.indexOf(lado + '_' + fase + '_' + cara)] = v;
  });

  var lat = numOVacio_(r.lat, -90, 90), lng = numOVacio_(r.lng, -180, 180), prec = numOVacio_(r.precision, 0, 100000);
  var fechaCampo = new Date(r.fechaCampo);
  if (isNaN(fechaCampo.getTime()) || fechaCampo.getTime() > Date.now() + 86400000) fechaCampo = new Date();

  return {
    id: id, linea: linea, division: division, responsable: responsable, tipoApoyo: tipo.tipo, modo: tipo.modo,
    piquete: piquete, perfilador: perfilador, cant: cant, ladoA: ladoA, ladoB: ladoB, matriz: matriz,
    lat: lat, lng: lng, precision: prec === '' ? '' : Math.round(prec), fechaCampo: fechaCampo,
    observaciones: texto_(r.observaciones, 500), versionApp: texto_(r.versionApp, 20)
  };
}

function texto_(v, max) {
  return String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().substring(0, max);
}
function numOVacio_(v, min, max) {
  if (v === '' || v === null || v === undefined) return '';
  var n = Number(v);
  return isFinite(n) && n >= min && n <= max ? n : '';
}
// Evita que un texto que empieza con = + - @ se interprete como fórmula
function seguro_(v) {
  return (typeof v === 'string' && /^[=+\-@]/.test(v)) ? "'" + v : v;
}

// ============================================================================
// 5. CONSULTAS PARA REPORTES
// ============================================================================

function lineas_() {
  var cache = CacheService.getScriptCache();
  var c = cache.get('lineas');
  if (c) return JSON.parse(c);
  var res = {};
  filas_('Registros').forEach(function (r) {
    if (String(r[19]) !== 'ACTIVO') return;
    var l = String(r[5]);
    if (!res[l]) res[l] = { linea: l, piquetes: {}, ultima: 0 };
    res[l].piquetes[String(r[7])] = true;
    var t = r[1] instanceof Date ? r[1].getTime() : 0;
    if (t > res[l].ultima) res[l].ultima = t;
  });
  var lista = Object.keys(res).map(function (k) {
    return { linea: k, piquetes: Object.keys(res[k].piquetes).length, ultima: res[k].ultima };
  }).sort(function (a, b) { return b.ultima - a.ultima; });
  var out = { ok: true, lineas: lista };
  try { cache.put('lineas', JSON.stringify(out), 120); } catch (e) {}
  return out;
}

function reporte_(linea) {
  linea = texto_(linea, 120);
  if (!linea) throw errorV3_('VALIDACION', 'Falta la línea.');

  // Último registro ACTIVO de cada piquete
  var porPiquete = {};
  filas_('Registros').forEach(function (r) {
    if (String(r[5]) !== linea || String(r[19]) !== 'ACTIVO') return;
    var p = String(r[7]);
    var t = r[1] instanceof Date ? r[1].getTime() : 0;
    if (!porPiquete[p] || t >= porPiquete[p].t) porPiquete[p] = { t: t, r: r };
  });
  var ids = {};
  var registros = Object.keys(porPiquete).map(function (p) {
    var r = porPiquete[p].r;
    ids[String(r[0])] = [];
    return {
      id: String(r[0]), fecha: fechaTxt_(r[2] || r[1]), division: String(r[3]), responsable: String(r[4]),
      linea: String(r[5]), perfilador: String(r[6]), piquete: String(r[7]), tipoApoyo: String(r[8]), modo: String(r[9]),
      cant: Number(r[10]), ladoA: String(r[11]), ladoB: String(r[12]), lat: r[13], lng: r[14],
      observaciones: String(r[16]), usuario: String(r[17]), lecturas: ids[String(r[0])]
    };
  });
  if (registros.length === 0) throw errorV3_('NO_ENCONTRADO', 'No hay perfilados para esa línea.');

  filas_('Lecturas').forEach(function (r) {
    var lista = ids[String(r[0])];
    if (lista) lista.push([Number(r[3])].concat(r.slice(4, 4 + COLS_LECTURA.length).map(function (v) { return v === '' ? null : Number(v); })));
  });
  registros.forEach(function (reg) { reg.lecturas.sort(function (a, b) { return b[0] - a[0]; }); });
  registros.sort(function (a, b) { return compararPiquete_(a.piquete, b.piquete); });

  return { ok: true, linea: linea, columnas: COLS_LECTURA, registros: registros, generado: fechaTxt_(new Date()) };
}

function compararPiquete_(a, b) {
  var na = parseFloat(a), nb = parseFloat(b);
  if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
  return a.localeCompare(b, 'es', { numeric: true });
}

function fechaTxt_(d) {
  if (!(d instanceof Date)) return String(d || '');
  return Utilities.formatDate(d, V3.TZ, 'dd/MM/yyyy HH:mm');
}

// ============================================================================
// 6. UTILIDADES DE PLANILLA
// ============================================================================

function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }

function hoja_(nombre) {
  var sh = ss_().getSheetByName(nombre);
  if (!sh) throw errorV3_('SERVIDOR', 'Falta la hoja "' + nombre + '". Ejecutá "Configurar planilla".');
  return sh;
}

function filas_(nombre) {
  var sh = hoja_(nombre);
  var n = ultimaFila_(sh) - 1;
  return n > 0 ? sh.getRange(2, 1, n, HOJAS[nombre].length).getValues() : [];
}

/** Última fila con dato en la columna A (las casillas de verificación vacías no cuentan). */
function ultimaFila_(sh) {
  var n = sh.getLastRow();
  if (n < 2) return n;
  var col = sh.getRange(1, 1, n, 1).getValues();
  for (var i = n - 1; i >= 0; i--) if (String(col[i][0]) !== '') return i + 1;
  return 0;
}

function esVerdadero_(v) {
  return v === true || /^(TRUE|SI|SÍ|1|VERDADERO)$/i.test(String(v).trim());
}

function log_(usuario, accion, detalle) {
  try {
    var sh = ss_().getSheetByName('Log');
    if (!sh) return;
    sh.appendRow([new Date(), usuario, accion, String(detalle).substring(0, 1000)]);
    if (sh.getLastRow() > 5000) sh.deleteRows(2, 1000);
  } catch (e) { /* nunca romper por el log */ }
}

// ============================================================================
// 7. MENÚ Y ADMINISTRACIÓN (se usa desde la planilla)
// ============================================================================

function onOpen() {
  SpreadsheetApp.getUi().createMenu('⚡ Perfilado v3')
    .addItem('🛠️ Configurar planilla', 'configurarPlanilla')
    .addItem('👤 Establecer clave de usuario', 'establecerClave')
    .addItem('📥 Importar perfilados de la planilla vieja (v2)', 'importarDesdeV2')
    .addSeparator()
    .addItem('🔄 Limpiar caché (después de editar catálogos)', 'limpiarCache')
    .addToUi();
}

function limpiarCache() {
  CacheService.getScriptCache().removeAll(['catalogos', 'lineas', 'usuarios']);
  toast_('Caché limpiada. La app verá los cambios al sincronizar catálogos.');
}

function toast_(m) { try { ss_().toast(m, 'Perfilado v3', 6); } catch (e) { Logger.log(m); } }

/** Crea las hojas que falten, con encabezados y formato, y carga los catálogos desde la v2. */
function configurarPlanilla() {
  var ss = ss_();
  Object.keys(HOJAS).forEach(function (nombre) {
    var sh = ss.getSheetByName(nombre) || ss.insertSheet(nombre);
    var enc = HOJAS[nombre];
    if (sh.getMaxColumns() < enc.length) sh.insertColumnsAfter(sh.getMaxColumns(), enc.length - sh.getMaxColumns());
    sh.getRange(1, 1, 1, enc.length).setValues([enc]).setFontWeight('bold')
      .setBackground('#000080').setFontColor('#ffffff').setHorizontalAlignment('center');
    sh.setFrozenRows(1);
  });

  // Si quedaron filas sin dato en la columna A (p. ej. casillas en FALSE), se limpian
  ['Lineas', 'Responsables', 'TiposApoyo', 'Usuarios'].forEach(function (n) {
    var sh = ss.getSheetByName(n), ult = ultimaFila_(sh);
    if (sh.getLastRow() > ult) sh.getRange(ult + 1, 1, sh.getLastRow() - ult, sh.getMaxColumns()).clearContent();
  });

  // Formatos y validaciones
  var shR = ss.getSheetByName('Registros');
  shR.getRange('B2:C').setNumberFormat('dd/MM/yyyy HH:mm');
  shR.getRange('H2:H').setNumberFormat('@'); // piquete como texto (respeta "019", "19A")
  ss.getSheetByName('Lecturas').getRange('C2:C').setNumberFormat('@');
  shR.getRange('T2:T').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['ACTIVO', 'ANULADO'], true).build());
  ss.getSheetByName('Lecturas').getRange(2, 5, ss.getSheetByName('Lecturas').getMaxRows() - 1, 12).setNumberFormat('0.0#');
  ss.getSheetByName('Usuarios').getRange('C2:C').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['ADMIN', 'CARGA'], true).build());
  ss.getSheetByName('Usuarios').getRange('D2:D').setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
  ss.getSheetByName('Usuarios').getRange('E:F').setFontColor('#999999');
  ss.getSheetByName('Lineas').getRange('B2:B').setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
  ss.getSheetByName('Responsables').getRange('C2:C').setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
  ss.getSheetByName('Responsables').getRange('A2:A').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(DIVISIONES, true).build());
  ss.getSheetByName('TiposApoyo').getRange('B2:B').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(Object.keys(MODOS), true).build());
  ss.getSheetByName('TiposApoyo').getRange('C2:C').setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());

  // Catálogos iniciales
  var shT = ss.getSheetByName('TiposApoyo');
  if (ultimaFila_(shT) < 2) {
    shT.getRange(2, 1, 4, 3).setValues([
      ['SUSPENSION SIMPLE', 'SS', false],
      ['SUSPENSION DOBLE', 'SD_RS', false],
      ['RETENCION SIMPLE', 'SD_RS', true],
      ['RETENCION DOBLE', 'RD', true]
    ]);
  }
  var v2 = null;
  try { v2 = SpreadsheetApp.openById(V3.OLD_SS_ID).getSheetByName('Datos'); } catch (e) { v2 = null; }
  var shLin = ss.getSheetByName('Lineas');
  if (ultimaFila_(shLin) < 2 && v2) {
    var lin = v2.getRange('A2:A' + v2.getLastRow()).getValues().map(function (r) { return String(r[0]).trim(); })
      .filter(function (x, i, a) { return x && a.indexOf(x) === i; });
    if (lin.length) shLin.getRange(2, 1, lin.length, 2).setValues(lin.map(function (x) { return [x, true]; }));
  }
  var shResp = ss.getSheetByName('Responsables');
  if (ultimaFila_(shResp) < 2 && v2) {
    var cols = { B: 'Cordoba', C: 'Reolin', D: 'Isla Verde', E: 'Levalle' }, filasResp = [];
    Object.keys(cols).forEach(function (col) {
      v2.getRange(col + '3:' + col + v2.getLastRow()).getValues().forEach(function (r) {
        if (String(r[0]).trim()) filasResp.push([cols[col], String(r[0]).trim(), true]);
      });
    });
    if (filasResp.length) shResp.getRange(2, 1, filasResp.length, 3).setValues(filasResp);
  }
  var shU = ss.getSheetByName('Usuarios');
  if (ultimaFila_(shU) < 2) shU.getRange(2, 1, 1, 4).setValues([['angel', 'Angel Sridi', 'ADMIN', true]]);

  // Quitar la hoja vacía por defecto
  ['Hoja 1', 'Sheet1', 'Hoja1'].forEach(function (n) {
    var sh = ss.getSheetByName(n);
    if (sh && sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
  });
  ['Registros', 'Lecturas', 'Lineas', 'Responsables', 'TiposApoyo', 'Usuarios', 'Log'].forEach(function (n, i) {
    ss.setActiveSheet(ss.getSheetByName(n)); ss.moveActiveSheet(i + 1);
  });
  ss.getSheetByName('Log').hideSheet();
  secreto_();
  limpiarCache();
  toast_('Planilla configurada. Ahora establecé la clave de tu usuario desde el menú.');
}

/** Pide usuario y clave en un cuadro de diálogo y guarda el hash (nunca la clave). */
function establecerClave() {
  var ui = SpreadsheetApp.getUi();
  var r1 = ui.prompt('Establecer clave', 'Usuario (tal como figura en la hoja Usuarios):', ui.ButtonSet.OK_CANCEL);
  if (r1.getSelectedButton() !== ui.Button.OK) return;
  var usuario = r1.getResponseText().trim().toLowerCase();
  CacheService.getScriptCache().remove('usuarios');
  var u = buscarUsuario_(usuario);
  if (!u) { ui.alert('No existe el usuario "' + usuario + '" en la hoja Usuarios.'); return; }
  var r2 = ui.prompt('Establecer clave', 'Nueva clave para ' + usuario + ' (mínimo 6 caracteres):', ui.ButtonSet.OK_CANCEL);
  if (r2.getSelectedButton() !== ui.Button.OK) return;
  var clave = r2.getResponseText();
  if (clave.length < 6) { ui.alert('La clave debe tener al menos 6 caracteres.'); return; }
  var salt = Utilities.getUuid().replace(/-/g, '');
  hoja_('Usuarios').getRange(u.fila, 5, 1, 2).setValues([[salt, hashClave_(clave, salt)]]);
  CacheService.getScriptCache().remove('usuarios');
  ui.alert('Clave guardada para ' + usuario + '.');
}

// ============================================================================
// 8. MIGRACIÓN DESDE LA PLANILLA v2 (solo lectura sobre la vieja)
// ============================================================================

function importarDesdeV2() {
  var res = migrar_();
  var msg = 'Piquetes importados: ' + res.importados + '\nYa existentes (salteados): ' + res.salteados + '\nHojas revisadas: ' + res.hojas;
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert('Importación terminada', msg, SpreadsheetApp.getUi().ButtonSet.OK); } catch (e) { /* ejecutado desde el editor */ }
  return res;
}

function migrar_() {
  var viejo = SpreadsheetApp.openById(V3.OLD_SS_ID);
  var ignorar = ['Dashboard', 'Datos', 'HojaModelo'];
  var shR = hoja_('Registros'), shL = hoja_('Lecturas');
  var existentes = {};
  filas_('Registros').forEach(function (r) { existentes[String(r[0])] = true; });

  var tipos = {};
  filas_('TiposApoyo').forEach(function (r) { tipos[normalizarTipo_(r[0])] = { tipo: String(r[0]), modo: String(r[1]) }; });

  var nuevosR = [], nuevosL = [], salteados = 0, hojas = 0;
  viejo.getSheets().forEach(function (sh) {
    var nombre = sh.getName();
    if (ignorar.indexOf(nombre) !== -1 || nombre.indexOf('Curvas_') === 0 || nombre.indexOf('Reporte_') === 0) return;
    hojas++;
    var data = sh.getDataRange().getValues();
    for (var i = 1; i < data.length; i++) {
      var piq = String(data[i][4]).trim();
      if (!piq || piq.toUpperCase() === 'PIQUETE' || isNaN(parseInt(data[i][6], 10))) continue;
      var prevG = parseInt(data[i - 1][6], 10);
      if (!isNaN(prevG) && String(data[i - 1][4]).trim() === '') continue; // no es inicio de bloque

      var filasBloque = [];
      for (var j = i; j < data.length && !isNaN(parseInt(data[j][6], 10)); j++) filasBloque.push(data[j]);
      var id = 'V2-' + hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, nombre + '|' + (i + 1), Utilities.Charset.UTF_8)).substring(0, 20);
      if (existentes[id]) { salteados++; continue; }

      var cab = data[i - 1] || [];
      var tipoInfo = tipos[normalizarTipo_(data[i][2])] || { tipo: String(data[i][2]), modo: 'RD' };
      var coords = String(data[i][5]).split(',');
      var lat = numOVacio_(parseFloat(coords[0]), -90, 90), lng = numOVacio_(parseFloat(coords[1]), -180, 180);
      var linea = String(data[i][1] || nombre).trim();
      var cant = filasBloque.length;

      nuevosR.push([id, parsearFechaV2_(data[i][0]), parsearFechaV2_(data[i][0]), '', '', linea, String(data[i][3]), piq,
        tipoInfo.tipo, tipoInfo.modo, cant, String(cab[7] || 'LADO A'), String(cab[13] || ''), lat, lng, '',
        String(data[i][19] || ''), 'migracion', '2.x', 'ACTIVO', 'V2'].map(seguro_));
      filasBloque.forEach(function (f) {
        var vals = f.slice(7, 19).map(function (v) { return v === '' || isNaN(Number(v)) ? '' : Number(v); });
        nuevosL.push([id, linea, piq, parseInt(f[6], 10)].map(seguro_).concat(vals));
      });
      existentes[id] = true;
    }
  });

  if (nuevosR.length) {
    shR.getRange(ultimaFila_(shR) + 1, 1, nuevosR.length, HOJAS.Registros.length).setValues(nuevosR);
    shL.getRange(ultimaFila_(shL) + 1, 1, nuevosL.length, HOJAS.Lecturas.length).setValues(nuevosL);
  }
  // Asegurar que las líneas migradas existan en el catálogo
  var cat = {};
  filas_('Lineas').forEach(function (r) { cat[String(r[0]).trim()] = true; });
  var faltan = [];
  nuevosR.forEach(function (r) { if (!cat[r[5]]) { cat[r[5]] = true; faltan.push([r[5], true]); } });
  if (faltan.length) { var shLin = hoja_('Lineas'); shLin.getRange(ultimaFila_(shLin) + 1, 1, faltan.length, 2).setValues(faltan); }
  CacheService.getScriptCache().removeAll(['catalogos', 'lineas']);
  return { importados: nuevosR.length, salteados: salteados, hojas: hojas };
}

function normalizarTipo_(t) {
  return String(t || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/RETENSION/g, 'RETENCION').replace(/\s+/g, ' ').trim();
}

function parsearFechaV2_(v) {
  if (v instanceof Date) return v;
  var m = String(v).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (!m) return '';
  return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4] || 0), Number(m[5] || 0));
}
