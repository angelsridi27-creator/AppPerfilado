/* Generación del reporte PDF en el teléfono (jsPDF). No depende del servidor ni de hojas temporales. */
(function () {
  'use strict';

  var MODOS = {
    SS: { lados: ['A'], caras: ['EXT'] },
    SD_RS: { lados: ['A', 'B'], caras: ['EXT'] },
    RD: { lados: ['A', 'B'], caras: ['EXT', 'INT'] }
  };
  var FASES = ['F1', 'F2', 'F3'];
  var AZUL = [29, 78, 216], AMARILLO = [255, 247, 214], AMBAR = [255, 255, 255], GRIS = [100, 116, 139], LINEA = [29, 78, 216];
  var M = 12, ANCHO = 210, ALTO = 297;

  // jsPDF con fuentes estándar solo admite Latin-1
  function t(s) { return String(s === null || s === undefined ? '' : s).replace(/[^\x20-\x7E\xA0-\xFF]/g, '?'); }

  function columnas(modo, cols) {
    var m = MODOS[modo] || MODOS.RD, out = [];
    m.lados.forEach(function (l) { FASES.forEach(function (f) { m.caras.forEach(function (c) {
      out.push({ lado: l, fase: f, cara: c, idx: cols.indexOf(l + '_' + f + '_' + c) });
    }); }); });
    return out;
  }

  function escalaMax(max) {
    if (!(max > 0)) return 5;
    var paso = Math.pow(10, Math.floor(Math.log10(max)));
    var m = Math.ceil((max * 1.15) / paso) * paso;
    return m <= max ? m + paso : m;
  }

  function pie(doc, rep, pagina, total, version) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor.apply(doc, GRIS);
    doc.text(t(rep.linea), M, ALTO - 6, { maxWidth: 120 });
    doc.text(t('Generado ' + rep.generado + ' · Perfilado v' + version + ' · Pág. ' + pagina + ' de ' + total), ANCHO - M, ALTO - 6, { align: 'right' });
    doc.setTextColor(0, 0, 0);
  }

  function titulo(doc, texto, derecha) {
    doc.setFillColor.apply(doc, AZUL);
    doc.rect(M, M, ANCHO - 2 * M, 10, 'F');
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
    doc.text(t(texto), M + 3, M + 6.8);
    if (derecha) doc.text(t(derecha), ANCHO - M - 3, M + 6.8, { align: 'right' });
    doc.setTextColor(0, 0, 0);
  }

  function campo(doc, x, y, w, etiqueta, valor) {
    doc.setDrawColor(200, 205, 212); doc.rect(x, y, w, 7);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7); doc.setTextColor.apply(doc, GRIS);
    doc.text(t(etiqueta), x + 1.5, y + 2.8);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(0, 0, 0);
    var txt = doc.splitTextToSize(t(valor || '-'), w - 3)[0];
    doc.text(txt, x + 1.5, y + 6.2);
  }

  // -------------------------------------------------------------- portada / índice
  function portada(doc, rep) {
    titulo(doc, 'PERFILADO DE CADENAS DE AISLADORES', 'Resumen');
    var y = M + 14, w = ANCHO - 2 * M;
    campo(doc, M, y, w, 'LÍNEA', rep.linea); y += 8;
    var fechas = rep.registros.map(function (r) { var m = String(r.fecha).match(/\d{1,2}\/\d{1,2}\/\d{4}/); return m ? m[0] : ''; })
      .filter(Boolean);
    campo(doc, M, y, w / 2, 'PIQUETES PERFILADOS', String(rep.registros.length));
    campo(doc, M + w / 2, y, w / 2, 'FECHAS', fechas.length ? (fechas[0] === fechas[fechas.length - 1] ? fechas[0] : rangoFechas(fechas)) : '-');
    y += 12;

    var cols = [{ t: 'Piquete', w: 18 }, { t: 'Fecha', w: 26 }, { t: 'Tipo de apoyo', w: 38 }, { t: 'Aisl.', w: 11 }, { t: 'Perfilador', w: 30 }, { t: 'Observaciones', w: w - 123 }];
    var filas = rep.registros;
    var i = 0;
    var cabecera = function () {
      var x = M;
      doc.setFillColor.apply(doc, AZUL); doc.rect(M, y, w, 6, 'F');
      doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
      cols.forEach(function (c) { doc.text(t(c.t), x + 1.5, y + 4.2); x += c.w; });
      doc.setTextColor(0, 0, 0); doc.setFont('helvetica', 'normal');
      y += 6;
    };
    cabecera();
    for (; i < filas.length; i++) {
      if (y > ALTO - 20) { doc.addPage(); y = M; cabecera(); }
      var r = filas[i], x = M;
      if (i % 2) { doc.setFillColor(243, 245, 248); doc.rect(M, y, w, 6, 'F'); }
      doc.setFontSize(7.5);
      [r.piquete, r.fecha, r.tipoApoyo, String(r.cant), r.perfilador, r.observaciones || '-'].forEach(function (v, k) {
        doc.text(doc.splitTextToSize(t(v), cols[k].w - 2)[0] || '', x + 1.5, y + 4.2);
        x += cols[k].w;
      });
      y += 6;
    }
  }

  function rangoFechas(f) {
    var ord = f.slice().sort(function (a, b) { return a.split('/').reverse().join('').localeCompare(b.split('/').reverse().join('')); });
    return ord[0] + ' al ' + ord[ord.length - 1];
  }

  // -------------------------------------------------------------- página de un piquete
  function paginaPiquete(doc, rep, r) {
    titulo(doc, 'PERFILADO DE CADENAS DE AISLADORES', 'Apoyo N° ' + r.piquete);
    var y = M + 13, w = ANCHO - 2 * M, w2 = w / 2;
    campo(doc, M, y, w, 'LÍNEA', r.linea); y += 7;
    campo(doc, M, y, w2, 'FECHA', r.fecha); campo(doc, M + w2, y, w2, 'CADENA / TIPO DE APOYO', r.tipoApoyo); y += 7;
    campo(doc, M, y, w2, 'PERFILADOR / EQUIPO', r.perfilador); campo(doc, M + w2, y, w2, 'JEFE DE TRABAJO / DIVISIÓN', [r.responsable, r.division].filter(Boolean).join(' · ') || '-'); y += 7;
    var gps = (r.lat !== '' && r.lat !== null && r.lat !== undefined) ? r.lat + ', ' + r.lng : 'Sin GPS';
    campo(doc, M, y, w2, 'UBICACIÓN GPS', gps); campo(doc, M + w2, y, w2, 'CARGADO POR', r.usuario); y += 11;

    // ---- tabla de lecturas
    var cols = columnas(r.modo, rep.columnas);
    var m = MODOS[r.modo] || MODOS.RD;
    var wN = 16, wc = (w - wN) / cols.length, hf = 6;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
    // fila 1: nombres de lados
    doc.setFillColor.apply(doc, AMARILLO);
    doc.rect(M, y, w, hf, 'F'); doc.setDrawColor(0, 0, 0); doc.rect(M, y, w, hf);
    doc.text('PLANILLA DE LECTURAS REGISTRADAS', M + wN / 2, y + 4, { align: 'left' });
    y += hf;
    doc.setFillColor.apply(doc, AMARILLO); doc.rect(M, y, wN, hf * 2, 'F'); doc.rect(M, y, wN, hf * 2);
    doc.setFontSize(6.5); doc.text('AISLADOR', M + wN / 2, y + hf - 0.5, { align: 'center' }); doc.text('N°', M + wN / 2, y + hf + 3, { align: 'center' });
    var x = M + wN;
    m.lados.forEach(function (l) {
      var n = cols.filter(function (c) { return c.lado === l; }).length;
      doc.setFillColor.apply(doc, AMARILLO); doc.rect(x, y, wc * n, hf, 'F'); doc.rect(x, y, wc * n, hf);
      doc.setFontSize(8); doc.text(t('LADO: ' + (l === 'A' ? r.ladoA : r.ladoB)), x + wc * n / 2, y + 4.2, { align: 'center' });
      x += wc * n;
    });
    y += hf;
    x = M + wN;
    doc.setFontSize(7);
    cols.forEach(function (c) {
      doc.setFillColor.apply(doc, AZUL); doc.rect(x, y, wc, hf, 'F'); doc.rect(x, y, wc, hf);
      doc.setTextColor(255, 255, 255);
      doc.text(t(c.fase + (m.caras.length > 1 ? (c.cara === 'EXT' ? ' ext' : ' int') : '')), x + wc / 2, y + 4.1, { align: 'center' });
      x += wc;
    });
    doc.setTextColor(0, 0, 0);
    y += hf;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
    var porN = {};
    r.lecturas.forEach(function (fila) { porN[fila[0]] = fila; });
    for (var n = r.cant; n >= 1; n--) {
      doc.setFillColor.apply(doc, AMARILLO); doc.rect(M, y, wN, hf, 'F'); doc.rect(M, y, wN, hf);
      doc.setFont('helvetica', 'bold'); doc.text(String(n), M + wN / 2, y + 4.2, { align: 'center' }); doc.setFont('helvetica', 'normal');
      x = M + wN;
      var fila = porN[n] || [];
      cols.forEach(function (c, k) {
        doc.rect(x, y, wc, hf);
        var v = fila[c.idx + 1];
        if (v !== null && v !== undefined && v !== '') doc.text(t(v), x + wc / 2, y + 4.2, { align: 'center' });
        if (m.lados.length > 1 && c.lado === 'A' && cols[k + 1] && cols[k + 1].lado === 'B') { doc.setLineWidth(0.6); doc.line(x + wc, y, x + wc, y + hf); doc.setLineWidth(0.2); }
        x += wc;
      });
      y += hf;
    }
    doc.setFontSize(6.5); doc.setTextColor.apply(doc, GRIS);
    doc.text('Aisladores numerados a partir del conductor.', M, y + 3.5);
    doc.setTextColor(0, 0, 0);
    y += 6;

    // ---- observaciones
    doc.setFontSize(8);
    var obs = doc.splitTextToSize(t('OBSERVACIONES: ' + (r.observaciones || 'SIN OBSERVACIONES')), w - 4);
    var hObs = Math.max(8, obs.length * 3.6 + 3);
    doc.setDrawColor(0, 0, 0); doc.rect(M, y, w, hObs);
    doc.text(obs, M + 2, y + 4.5);
    y += hObs + 4;

    // ---- curvas
    var conDatos = cols.filter(function (c) {
      return r.lecturas.some(function (fila) { var v = fila[c.idx + 1]; return v !== null && v !== undefined && v !== ''; });
    });
    if (!conDatos.length) return;
    var porFila = conDatos.length <= 3 ? 3 : 4;
    var gap = 3, gw = (w - gap * (porFila - 1)) / porFila;
    var filasG = Math.ceil(conDatos.length / porFila);
    var disponible = ALTO - 14 - y;
    var gh = Math.min(48, (disponible - gap * (filasG - 1)) / filasG);
    if (gh < 28) { doc.addPage(); y = M; disponible = ALTO - 14 - y; gh = Math.min(60, (disponible - gap * (filasG - 1)) / filasG); }
    conDatos.forEach(function (c, i) {
      var gx = M + (i % porFila) * (gw + gap), gy = y + Math.floor(i / porFila) * (gh + gap);
      var pts = [];
      r.lecturas.forEach(function (fila) {
        var v = fila[c.idx + 1];
        if (v !== null && v !== undefined && v !== '' && isFinite(Number(v))) pts.push({ x: fila[0], y: Number(v) });
      });
      pts.sort(function (a, b) { return a.x - b.x; });
      var nombreL = c.lado === 'A' ? r.ladoA : r.ladoB;
      grafico(doc, gx, gy, gw, gh, pts, r.cant, c.fase + (m.caras.length > 1 ? (c.cara === 'EXT' ? ' ext' : ' int') : '') + ' (' + nombreL + ')');
    });
  }

  function grafico(doc, x, y, w, h, pts, cant, tituloG) {
    doc.setDrawColor(200, 205, 212); doc.setLineWidth(0.2); doc.rect(x, y, w, h);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7); doc.setTextColor(0, 0, 0);
    doc.text(doc.splitTextToSize(t(tituloG), w - 4)[0], x + w / 2, y + 4, { align: 'center' });
    var izq = 8, der = 3, arr = 7, aba = 7;
    var x0 = x + izq, y0 = y + h - aba, aw = w - izq - der, ah = h - arr - aba;
    var ymax = escalaMax(Math.max.apply(null, pts.map(function (p) { return p.y; }).concat([0])));
    var X = function (n) { return x0 + (cant === 1 ? aw / 2 : (n - 1) * aw / (cant - 1)); };
    var Y = function (v) { return y0 - v / ymax * ah; };
    doc.setFont('helvetica', 'normal'); doc.setFontSize(5.5); doc.setTextColor.apply(doc, GRIS);
    doc.setDrawColor(230, 233, 238);
    for (var i = 0; i <= 4; i++) {
      var v = ymax * i / 4;
      doc.line(x0, Y(v), x0 + aw, Y(v));
      doc.text(String(Math.round(v * 100) / 100), x0 - 1, Y(v) + 0.8, { align: 'right' });
    }
    for (var n = 1; n <= cant; n++) doc.text(String(n), X(n), y0 + 3, { align: 'center' });
    doc.text('Aislador N°', x0 + aw / 2, y0 + 5.8, { align: 'center' });
    doc.setTextColor(0, 0, 0);
    doc.setDrawColor.apply(doc, LINEA); doc.setFillColor.apply(doc, LINEA); doc.setLineWidth(0.5);
    for (var k = 1; k < pts.length; k++) doc.line(X(pts[k - 1].x), Y(pts[k - 1].y), X(pts[k].x), Y(pts[k].y));
    doc.setFillColor.apply(doc, AMBAR); doc.setLineWidth(0.3);
    pts.forEach(function (p) { doc.circle(X(p.x), Y(p.y), 0.9, 'FD'); });
    doc.setLineWidth(0.2); doc.setDrawColor(0, 0, 0);
  }

  function nombreArchivo(rep) {
    var base = String(rep.linea || 'linea').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    var hoy = new Date();
    var f = hoy.getFullYear() + ('0' + (hoy.getMonth() + 1)).slice(-2) + ('0' + hoy.getDate()).slice(-2);
    return 'Perfilado_' + base.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 80) + '_' + f + '.pdf';
  }

  function generar(rep, op) {
    var jsPDF = window.jspdf.jsPDF;
    var doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
    doc.setProperties({ title: 'Perfilado ' + t(rep.linea), subject: 'Perfilado de cadenas de aisladores', creator: 'Perfilado v' + op.version });
    doc.setLineWidth(0.2);
    portada(doc, rep);
    rep.registros.forEach(function (r) { doc.addPage(); paginaPiquete(doc, rep, r); });
    var total = doc.getNumberOfPages();
    for (var p = 1; p <= total; p++) { doc.setPage(p); pie(doc, rep, p, total, op.version); }
    var nombre = nombreArchivo(rep);
    var blob = doc.output('blob');
    // Compartir (WhatsApp, Drive…) cuando el teléfono lo permite; si no, descargar.
    var archivo = (typeof File === 'function') ? new File([blob], nombre, { type: 'application/pdf' }) : null;
    if (op.compartir && archivo && navigator.canShare && navigator.canShare({ files: [archivo] })) {
      return navigator.share({ files: [archivo], title: nombre }).catch(function () { descargar(blob, nombre); });
    }
    descargar(blob, nombre);
    return Promise.resolve();
  }

  function descargar(blob, nombre) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = nombre; a.rel = 'noopener';
    document.body.appendChild(a); a.click();
    setTimeout(function () { a.remove(); URL.revokeObjectURL(url); }, 4000);
  }

  window.PerfiladoPDF = { generar: generar, _nombreArchivo: nombreArchivo };
})();
