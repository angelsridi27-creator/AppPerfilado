// ============================================================================
// 1. RECEPCIÓN DE DATOS (API doGet / doPost)
// ============================================================================

function doGet(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    // 1. Devuelve la lista de hojas (líneas) que contienen perfilados para la PWA
    if (e && e.parameter && e.parameter.action === "obtenerLineasPerfiladas") {
      var sheets = ss.getSheets();
      var lineasConPerfilado = [];
      var ignorar = ["Dashboard", "Datos", "HojaModelo"];

      sheets.forEach(function(sh) {
        var name = sh.getName();
        if (ignorar.indexOf(name) === -1 && name.indexOf("Curvas_") !== 0) {
          lineasConPerfilado.push(name);
        }
      });

      return ContentService.createTextOutput(JSON.stringify({ status: "success", lineas: lineasConPerfilado }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // 2. Generación de PDF Base64 por línea para la PWA
    if (e && e.parameter && e.parameter.action === "generarPDF") {
      var nombreLinea = e.parameter.linea || "";
      var base64Pdf = obtenerPDFBase64PorLinea(nombreLinea);
      return ContentService.createTextOutput(JSON.stringify({ status: "success", pdfBase64: base64Pdf }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // Petición por defecto (Carga inicial del formulario PWA)
    var sheetDatos = ss.getSheetByName("Datos");
    
    if (!sheetDatos) {
      return ContentService.createTextOutput(JSON.stringify({ status: "error", message: "Falta la pestaña 'Datos'." }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    var lastRow = sheetDatos.getLastRow();
    var lineas = cleanArray(sheetDatos.getRange("A2:A" + Math.max(lastRow, 2)).getValues());
    var respCordoba = cleanArray(sheetDatos.getRange("B3:B" + Math.max(lastRow, 3)).getValues());
    var respReolin = cleanArray(sheetDatos.getRange("C3:C" + Math.max(lastRow, 3)).getValues());
    var respIslaVerde = cleanArray(sheetDatos.getRange("D3:D" + Math.max(lastRow, 4)).getValues());
    var respLevalle = cleanArray(sheetDatos.getRange("E3:E" + Math.max(lastRow, 5)).getValues());
    var tiposApoyo = cleanArray(sheetDatos.getRange("F3:F" + Math.max(lastRow, 6)).getValues());

    var data = {
      lineas: lineas,
      responsables: {
        "Cordoba": respCordoba,
        "Reolin": respReolin,
        "Isla Verde": respIslaVerde,
        "Levalle": respLevalle
      },
      tiposApoyo: tiposApoyo
    };

    return ContentService.createTextOutput(JSON.stringify({ status: "success", data: data }))
      .setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ status: "error", message: err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      throw new Error("No se recibieron datos en el cuerpo de la petición.");
    }

    var contents = JSON.parse(e.postData.contents);
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    // 1. Nombre de la hoja ampliado hasta 100 caracteres
    var rawLineaName = contents.linea || "Perfilado_General";
    var cleanSheetName = rawLineaName.replace(/[\\/?:*\[\]]/g, "").trim();
    var sheetName = cleanSheetName.substring(0, 100);
    
    var sheetTarget = ss.getSheetByName(sheetName);

    // 2. Crear hoja y encabezados principales si no existe
    if (!sheetTarget) {
      sheetTarget = ss.insertSheet(sheetName);
      
      var headersRow1 = [
        "FECHA", "LINEA", "TIPO APOYO", "PERFILADOR / EQUIPO", "PIQUETE", "COORDENADAS", "N° AISLADOR",
        "F1 Externa", "F1 Interna", "F2 Externa", "F2 Interna", "F3 Externa", "F3 Interna",
        "F1 Externa", "F1 Interna", "F2 Externa", "F2 Interna", "F3 Externa", "F3 Interna",
        "OBSERVACIONES GENERALES"
      ];
      
      sheetTarget.appendRow(headersRow1);
      
      var rangeH1 = sheetTarget.getRange(1, 1, 1, 20);
      rangeH1.setFontWeight("bold")
             .setBackground("#000080")
             .setFontColor("#FFFFFF")
             .setHorizontalAlignment("center")
             .setVerticalAlignment("middle");
    }

    // 3. Determinar cantidad de aisladores
    var cantAisladores = parseInt(contents.cantAisladores) || 0;
    if (cantAisladores === 0 && contents.mediciones && contents.mediciones.length > 0) {
      contents.mediciones.forEach(function(m) {
        var num = parseInt(m.numAislador);
        if (num > cantAisladores) cantAisladores = num;
      });
    }
    if (cantAisladores === 0) cantAisladores = 6;

    var startRow = sheetTarget.getLastRow() + 1;

    // 4. Sub-encabezados LADO A y LADO B
    var nombreLadoA = contents.ladoA || "LADO A";
    var nombreLadoB = contents.ladoB || "LADO B";

    sheetTarget.getRange(startRow, 8, 1, 6).merge().setValue(nombreLadoA)
               .setBackground("#FFFF00").setFontWeight("bold").setHorizontalAlignment("center");
    sheetTarget.getRange(startRow, 14, 1, 6).merge().setValue(nombreLadoB)
               .setBackground("#FFFF00").setFontWeight("bold").setHorizontalAlignment("center");

    var dataRowStart = startRow + 1;

    // 5. Matriz de mediciones (Cols 8 a 19 -> Cols H a S)
    var matrixMediciones = [];
    for (var i = 1; i <= cantAisladores; i++) {
      var row = ["", "", "", "", "", "", "", "", "", "", "", ""];
      matrixMediciones.push(row);
    }

    var mapFasesLadoA = {
      "F1 Externa": 0, "I-Ext": 0, "I": 0,
      "F1 Interna": 1, "I-Int": 1,
      "F2 Externa": 2, "II-Ext": 2, "II": 2,
      "F2 Interna": 3, "II-Int": 3,
      "F3 Externa": 4, "III-Ext": 4, "III": 4,
      "F3 Interna": 5, "III-Int": 5
    };

    var mapFasesLadoB = {
      "F1 Externa": 6, "I-Ext": 6, "I": 6,
      "F1 Interna": 7, "I-Int": 7,
      "F2 Externa": 8, "II-Ext": 8, "II": 8,
      "F2 Interna": 9, "II-Int": 9,
      "F3 Externa": 10, "III-Ext": 10, "III": 10,
      "F3 Interna": 11, "III-Int": 11
    };

    // 6. Cargar mediciones en la matriz (INVERTIDO: Aislador 1 abajo del todo)
    if (contents.mediciones && contents.mediciones.length > 0) {
      contents.mediciones.forEach(function(m) {
        var numAislador = parseInt(m.numAislador);
        var rowIdx = cantAisladores - numAislador;

        if (rowIdx >= 0 && rowIdx < cantAisladores) {
          var colIdx = -1;
          if (m.ladoKey === "A" || m.lado === nombreLadoA) {
            colIdx = mapFasesLadoA[m.fase];
          } else {
            colIdx = mapFasesLadoB[m.fase];
          }

          if (colIdx !== undefined && colIdx !== -1) {
            matrixMediciones[rowIdx][colIdx] = Number(m.valor);
          }
        }
      });
    }

    // 7. Escribir N° de Aisladores INVERTIDO (Columna G: mayor arriba, 1 abajo)
    var colAisladores = [];
    for (var a = cantAisladores; a >= 1; a--) {
      colAisladores.push([a]);
    }
    sheetTarget.getRange(dataRowStart, 7, cantAisladores, 1).setValues(colAisladores);

    // 8. Escribir mediciones numéricas en Columnas H a S
    sheetTarget.getRange(dataRowStart, 8, cantAisladores, 12).setValues(matrixMediciones);

    // 9. Escribir datos del piquete combinados en Columnas A a F
    var fechaFormateada = Utilities.formatDate(new Date(), "America/Argentina/Cordoba", "dd/MM/yyyy HH:mm");
    
    sheetTarget.getRange(dataRowStart, 1, cantAisladores, 1).merge().setValue(fechaFormateada);
    sheetTarget.getRange(dataRowStart, 2, cantAisladores, 1).merge().setValue(contents.linea);
    sheetTarget.getRange(dataRowStart, 3, cantAisladores, 1).merge().setValue(contents.tipoApoyo).setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);
    sheetTarget.getRange(dataRowStart, 4, cantAisladores, 1).merge().setValue(contents.perfilador || contents.responsable || "");
    sheetTarget.getRange(dataRowStart, 5, cantAisladores, 1).merge().setValue(contents.piquete);
    sheetTarget.getRange(dataRowStart, 6, cantAisladores, 1).merge().setValue(contents.coordenadas);

    // 10. Observaciones en Columna T (Columna 20)
    var obs = contents.observacionesGenerales || contents.observaciones || contents.observacion || contents.obs || "";
    var rangeObs = sheetTarget.getRange(dataRowStart, 20, cantAisladores, 1);
    if (cantAisladores > 1) {
      rangeObs.merge();
    }
    rangeObs.setValue(obs).setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);

    // 11. BORDES Y FORMATO
    var totalBlockRows = cantAisladores + 1;
    var fullBlockRange = sheetTarget.getRange(startRow, 1, totalBlockRows, 20);
    fullBlockRange.setHorizontalAlignment("center").setVerticalAlignment("middle");

    for (var c = 1; c <= 6; c++) {
      sheetTarget.getRange(dataRowStart, c, cantAisladores, 1)
                 .setBorder(true, true, true, true, false, false, "#000000", SpreadsheetApp.BorderStyle.SOLID);
    }

    sheetTarget.getRange(dataRowStart, 7, cantAisladores, 1)
               .setBackground("#FFFF00")
               .setFontWeight("bold")
               .setBorder(true, true, true, true, true, true, "#000000", SpreadsheetApp.BorderStyle.SOLID);

    var rangeLadoA = sheetTarget.getRange(dataRowStart, 8, cantAisladores, 6);
    rangeLadoA.setBackground("#FFFFFF")
              .setBorder(true, true, true, true, false, false, "#000000", SpreadsheetApp.BorderStyle.SOLID);

    var rangeLadoB = sheetTarget.getRange(dataRowStart, 14, cantAisladores, 6);
    rangeLadoB.setBackground("#FFFFFF")
              .setBorder(true, true, true, true, false, false, "#000000", SpreadsheetApp.BorderStyle.SOLID);

    rangeObs.setBorder(true, true, true, true, false, false, "#000000", SpreadsheetApp.BorderStyle.SOLID);

    sheetTarget.getRange(startRow, 8, 1, 6).setBorder(true, true, true, true, false, false, "#000000", SpreadsheetApp.BorderStyle.SOLID);
    sheetTarget.getRange(startRow, 14, 1, 6).setBorder(true, true, true, true, false, false, "#000000", SpreadsheetApp.BorderStyle.SOLID);

    return ContentService.createTextOutput(JSON.stringify({ status: "success", insertedRows: cantAisladores, sheet: sheetName }))
      .setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ status: "error", message: err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function cleanArray(values) {
  return values.map(function(r) { return r[0]; }).filter(function(c) { return c !== "" && c !== null && c !== undefined; });
}

// ============================================================================
// 2. MENÚ SUPERIOR PERSONALIZADO
// ============================================================================

function onOpen() {
  var ui = SpreadsheetApp.getUi();
  ui.createMenu('⚡ Acciones')
    .addItem('📊 Generar Hoja con Curvas del Piquete Actual', 'GENERAR_HOJA_CURVAS_PIQUETE')
    .addItem('📄 Exportar PDF con TODOS los Piquetes', 'EXPORTAR_PDF_TODOS_PIQUETES')
    .addToUi();
}

// ============================================================================
// 3. GENERAR HOJA DE CURVAS DEL PIQUETE SELECCIONADO
// ============================================================================

function GENERAR_HOJA_CURVAS_PIQUETE() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getActiveSheet();
  var activeCell = sheet.getActiveCell();
  var piqueteElegido = String(activeCell.getValue()).trim();

  if (!piqueteElegido) {
    Browser.msgBox("Selecciona la celda donde está escrito el número de Piquete antes de presionar el botón.");
    return;
  }

  var data = sheet.getDataRange().getValues();
  var startRow = -1;
  var nombreLineaCompleto = "";

  for (var i = 0; i < data.length; i++) {
    if (String(data[i][4]).trim() === piqueteElegido) {
      startRow = i;
      if (data[i][1]) {
        nombreLineaCompleto = String(data[i][1]).trim();
      }
      break;
    }
  }

  if (!nombreLineaCompleto) nombreLineaCompleto = sheet.getName();

  if (startRow === -1) {
    Browser.msgBox("No se encontró el Piquete " + piqueteElegido + " en la columna E de la hoja actual.");
    return;
  }

  var subHeaderRow = startRow - 1;
  var ladoA = (subHeaderRow >= 0 && data[subHeaderRow][7]) ? String(data[subHeaderRow][7]).trim() : "Lado A";
  var ladoB = (subHeaderRow >= 0 && data[subHeaderRow][13]) ? String(data[subHeaderRow][13]).trim() : "Lado B";

  var numAisladores = 0;
  for (var j = startRow; j < data.length; j++) {
    var num = data[j][6];
    if (typeof num === "number" || (!isNaN(parseInt(num)) && num !== "")) {
      numAisladores++;
    } else if (j > startRow) {
      break;
    }
  }

  if (numAisladores === 0) numAisladores = 1;

  var newSheetName = "Curvas_Piquete_" + piqueteElegido;
  var existingSheet = ss.getSheetByName(newSheetName);
  if (existingSheet) {
    ss.deleteSheet(existingSheet);
  }
  
  var newSheet = ss.insertSheet(newSheetName);

  newSheet.getRange("A1").setValue("CURVAS DE PERFILADO - PIQUETE " + piqueteElegido)
          .setFontWeight("bold").setFontSize(14).setFontColor("#000080");
  newSheet.getRange("A2").setValue("Línea: " + nombreLineaCompleto).setFontStyle("italic");

  var chartRowTarget = 4;
  var chartColTarget = 1;
  var totalGraficos = 0;

  for (var col = 7; col < 19; col++) {
    var tieneDatos = false;
    var maxValorFase = 0;

    for (var r = startRow; r < startRow + numAisladores; r++) {
      var val = data[r][col];
      if (val !== "" && val !== null && !isNaN(val) && typeof val === "number") {
        tieneDatos = true;
        if (val > maxValorFase) maxValorFase = val;
      }
    }

    if (tieneDatos) {
      var nombreFase = String(data[0][col]).trim();
      if (!nombreFase) nombreFase = "Fase " + (col - 6);
      var nombreLado = (col < 13) ? ladoA : ladoB;
      var tituloGrafico = nombreFase + " (" + nombreLado + ")";

      var rowSheetsStart = startRow + 1;
      var rangeX = sheet.getRange(rowSheetsStart, 7, numAisladores, 1);
      var rangeY = sheet.getRange(rowSheetsStart, col + 1, numAisladores, 1);

      var maxScaleY = Math.ceil(maxValorFase + 0.8);

      var chartBuilder = newSheet.newChart()
        .setChartType(Charts.ChartType.LINE)
        .addRange(rangeX)
        .addRange(rangeY)
        .setPosition(chartRowTarget, chartColTarget, 0, 0)
        .setOption('title', tituloGrafico)
        .setOption('curveType', 'function')
        .setOption('pointSize', 6)
        .setOption('useFirstColumnAsDomain', true)
        .setOption('hAxis', { title: 'Aislador', type: 'string', textPosition: 'out' })
        .setOption('vAxis', { title: 'kV', viewWindow: { min: 0, max: maxScaleY } })
        .setOption('legend', { position: 'none' })
        .setOption('width', 520)
        .setOption('height', 320);

      newSheet.insertChart(chartBuilder.build());
      totalGraficos++;

      if (chartColTarget === 1) {
        chartColTarget = 8;
      } else {
        chartColTarget = 1;
        chartRowTarget += 18;
      }
    }
  }

  if (totalGraficos === 0) {
    newSheet.getRange("A4").setValue("Este piquete no posee mediciones numéricas cargadas.");
  } else {
    ss.setActiveSheet(newSheet);
  }
}

// ============================================================================
// 4. EXPORTAR PDF CON TODOS LOS PIQUETES
// ============================================================================

function obtenerPDFBase64PorLinea(nombreLinea) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var cleanName = nombreLinea.replace(/[\\/?:*\[\]]/g, "").trim().substring(0, 100);
  var targetSheet = ss.getSheetByName(cleanName);

  if (!targetSheet) {
    throw new Error("No existe la hoja correspondiente a la línea: " + nombreLinea);
  }

  ss.setActiveSheet(targetSheet);
  return generarPDFBase64DesdeHoja(targetSheet);
}

function generarPDFBase64DesdeHoja(sheet) {
  var ALTURA_FILAS_MATRIZ = 100;
  var FILAS_POR_HOJA      = 34;

  var CONFIG_CUADRANTES = [
    { colStart: 1,  colSpan: 2 }, 
    { colStart: 3,  colSpan: 4 }, 
    { colStart: 7,  colSpan: 4 }, 
    { colStart: 11, colSpan: 4 }  
  ];

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheetName = sheet.getName();

  var plantilla = ss.getSheetByName("HojaModelo");
  if (!plantilla) {
    throw new Error("Error: No se encontró la pestaña 'HojaModelo'.");
  }

  var data = sheet.getDataRange().getValues();
  var bloquesPiquetes = [];
  var nombreLineaCompleto = "";

  for (var i = 1; i < data.length; i++) {
    var valColE = String(data[i][4]).trim();
    var numAisladorColG = parseInt(data[i][6]);

    if (valColE !== "" && valColE.toUpperCase() !== "PIQUETE") {
      var esInicioBloque = false;
      if (i === 1) {
        esInicioBloque = true;
      } else {
        var piqueteAnterior = String(data[i - 1][4]).trim();
        if (valColE !== piqueteAnterior || isNaN(parseInt(data[i - 1][6]))) {
          esInicioBloque = true;
        }
      }

      if (esInicioBloque && !isNaN(numAisladorColG)) {
        if (!nombreLineaCompleto && data[i][1]) {
          nombreLineaCompleto = String(data[i][1]).trim();
        }
        
        var headerRow = (i > 0) ? i - 1 : i;

        bloquesPiquetes.push({
          piquete: valColE,
          headerRow: headerRow,
          startRow: i
        });
      }
    }
  }

  if (!nombreLineaCompleto) nombreLineaCompleto = sheetName;

  if (bloquesPiquetes.length === 0) {
    throw new Error("No se encontraron piquetes estructurados.");
  }

  var tempSheetName = "Reporte_PDF_Temp_PWA";
  var oldTemp = ss.getSheetByName(tempSheetName);
  if (oldTemp) ss.deleteSheet(oldTemp);

  var tempSheet = ss.insertSheet(tempSheetName);
  var rangoModelo = plantilla.getRange(1, 1, 21, 14);

  bloquesPiquetes.forEach(function(item, index) {
    var pageStartRow = (index * FILAS_POR_HOJA) + 1;
    var piquete = item.piquete;
    var startRow = item.startRow;
    var headerRow = item.headerRow;

    var destinoModelo = tempSheet.getRange(pageStartRow, 1, 21, 14);
    rangoModelo.copyTo(destinoModelo);

    if (index === 0) {
      for (var col = 1; col <= 14; col++) {
        tempSheet.setColumnWidth(col, plantilla.getColumnWidth(col));
      }
    }

    var rawFecha = data[startRow][0];
    var fechaFormatted = "";
    if (rawFecha) {
      if (rawFecha instanceof Date) {
        fechaFormatted = Utilities.formatDate(rawFecha, "America/Argentina/Cordoba", "dd/MM/yyyy");
      } else {
        var strF = String(rawFecha).trim().split(" ")[0];
        fechaFormatted = strF;
      }
    }

    var tipoApoyo = String(data[startRow][2] || "").trim();
    var perfilador = String(data[startRow][3] || "").trim();
    var observacionPiquete = String(data[startRow][19] || "").trim();

    var ladoA = "";
    var ladoB = "";

    if (headerRow !== startRow) {
      for (var cA = 7; cA <= 12; cA++) {
        var valA = String(data[headerRow][cA] || "").trim();
        if (valA !== "" && isNaN(valA)) {
          ladoA = valA;
          break;
        }
      }
      for (var cB = 13; cB <= 18; cB++) {
        var valB = String(data[headerRow][cB] || "").trim();
        if (valB !== "" && isNaN(valB)) {
          ladoB = valB;
          break;
        }
      }
    }

    if (!ladoA) ladoA = "LADO A";
    if (!ladoB) ladoB = "LADO B";

    tempSheet.getRange(pageStartRow + 1, 4).setValue(nombreLineaCompleto);

    var rangoFecha = tempSheet.getRange(pageStartRow + 2, 4, 1, 3);
    rangoFecha.breakApart();
    rangoFecha.merge();
    rangoFecha.setValue(fechaFormatted).setHorizontalAlignment("left");

    var rangoCadena = tempSheet.getRange(pageStartRow + 2, 11, 1, 4);
    rangoCadena.breakApart();
    rangoCadena.merge();
    rangoCadena.setValue(tipoApoyo).setHorizontalAlignment("left");

    var rangoPerfilador = tempSheet.getRange(pageStartRow + 3, 5, 1, 4);
    rangoPerfilador.breakApart();
    rangoPerfilador.merge();
    rangoPerfilador.setValue(perfilador).setHorizontalAlignment("left");

    tempSheet.getRange(pageStartRow + 6, 2).setValue(piquete);

    var rangoLadoA = tempSheet.getRange(pageStartRow + 6, 4, 1, 5);
    rangoLadoA.breakApart();
    rangoLadoA.merge();
    rangoLadoA.setValue(ladoA).setHorizontalAlignment("center").setVerticalAlignment("middle").setFontWeight("bold");

    var rangoLadoB = tempSheet.getRange(pageStartRow + 6, 10, 1, 5);
    rangoLadoB.breakApart();
    rangoLadoB.merge();
    rangoLadoB.setValue(ladoB).setHorizontalAlignment("center").setVerticalAlignment("middle").setFontWeight("bold");

    var numAisladores = 0;
    for (var j = startRow; j < data.length; j++) {
      var num = data[j][6];
      if (typeof num === "number" || (!isNaN(parseInt(num)) && num !== "")) {
        numAisladores++;
      } else {
        break;
      }
    }
    if (numAisladores === 0) numAisladores = 1;

    for (var r = 0; r < numAisladores; r++) {
      var numAisladorActual = parseInt(data[startRow + r][6]);
      var filaTabla = pageStartRow + 20 - numAisladorActual;
      for (var c = 0; c < 12; c++) {
        var val = data[startRow + r][c + 7];
        var celdaTabla = tempSheet.getRange(filaTabla, c + 3);
        celdaTabla.setValue(val);
        celdaTabla.setHorizontalAlignment("center");
        celdaTabla.setVerticalAlignment("middle");
      }
    }

    var filaObservaciones = pageStartRow + 20;
    var rangoObs = tempSheet.getRange(filaObservaciones, 1, 1, 14);
    
    rangoObs.breakApart();
    rangoObs.merge();
    rangoObs.setHorizontalAlignment("left");
    rangoObs.setVerticalAlignment("middle");
    rangoObs.setFontSize(8);
    
    var textoFinalObs = "OBSERVACIONES: " + (observacionPiquete !== "" ? observacionPiquete : "SIN OBSERVACIONES");
    rangoObs.setValue(textoFinalObs);

    var fasesConDatos = [];
    var fasesVacias = [];

    for (var idx = 0; idx < 12; idx++) {
      var colIndexData = 7 + idx;
      var colTablaDestino = 3 + idx;

      var nombreFase = "";
      if (data[0] && data[0][colIndexData]) {
        var ladoEtiqueta = (colIndexData < 13) ? ladoA : ladoB;
        nombreFase = String(data[0][colIndexData]).trim() + " (" + ladoEtiqueta + ")";
      } else {
        nombreFase = "Fase " + (idx + 1);
      }

      var tieneDatos = false;
      for (var k = 0; k < numAisladores; k++) {
        var v = data[startRow + k][colIndexData];
        if (v !== "" && v !== null && !isNaN(parseFloat(v))) {
          tieneDatos = true;
          break;
        }
      }

      var infoFase = {
        nombreFase: nombreFase,
        colTablaDestino: colTablaDestino,
        colIndexData: colIndexData,
        tieneDatos: tieneDatos
      };

      if (tieneDatos) {
        fasesConDatos.push(infoFase);
      } else {
        fasesVacias.push(infoFase);
      }
    }

    var listaOrdenadaFases = fasesConDatos.concat(fasesVacias);

    var filaMatrizInicio = pageStartRow + 22;

    for (var pos = 0; pos < 12; pos++) {
      var f = Math.floor(pos / 4);
      var c = pos % 4;

      var filaActual = filaMatrizInicio + (f * 2);
      
      if (c === 0) {
        tempSheet.setRowHeight(filaActual, ALTURA_FILAS_MATRIZ);
        tempSheet.setRowHeight(filaActual + 1, ALTURA_FILAS_MATRIZ);
      }

      var itemFase = listaOrdenadaFases[pos];
      var colStart = CONFIG_CUADRANTES[c].colStart;
      var colSpan  = CONFIG_CUADRANTES[c].colSpan;
      var rangoCuadrante = tempSheet.getRange(filaActual, colStart, 2, colSpan);

      if (itemFase.tieneDatos) {
        var anchoPxGrafico = 0;
        for (var w = 0; w < colSpan; w++) {
          anchoPxGrafico += tempSheet.getColumnWidth(colStart + w);
        }
        var altoPxGrafico = ALTURA_FILAS_MATRIZ * 2;

        var filaInicioLecturas = pageStartRow + 20 - numAisladores;
        var rangoLecturas = tempSheet.getRange(filaInicioLecturas, itemFase.colTablaDestino, numAisladores, 1);

        var chartBuilder = tempSheet.newChart()
          .setChartType(Charts.ChartType.LINE)
          .addRange(rangoLecturas)
          .setPosition(filaActual, colStart, 0, 0)
          .setOption('title', itemFase.nombreFase)
          .setOption('titleTextStyle', { fontSize: 10, bold: true })
          .setOption('pointSize', 5)
          .setOption('legend', { position: 'none' })
          .setOption('hAxis', { 
            textPosition: 'none', 
            direction: -1, 
            gridlines: { color: '#f3f3f3' } 
          })
          .setOption('vAxis', { gridlines: { color: '#eeeeee' } })
          .setOption('chartArea', { left: '12%', top: '20%', width: '80%', height: '70%' })
          .setOption('width', anchoPxGrafico)
          .setOption('height', altoPxGrafico);

        tempSheet.insertChart(chartBuilder.build());

      } else {
        rangoCuadrante.breakApart();
        rangoCuadrante.clearContent();
        rangoCuadrante.clearFormat();
      }
    }
  });

  SpreadsheetApp.flush();

  var sheetId = tempSheet.getSheetId();
  var url = ss.getUrl().replace(/edit$/, '') + 'export?';

  var exportOptions = {
    exportFormat: 'pdf',
    format: 'pdf',
    size: 'a4',
    portrait: 'true',
    fitw: 'true',
    gridlines: 'false',
    printtitle: 'false',
    sheetnames: 'false',
    fnames: 'false',
    gid: sheetId
  };

  var urlParts = [];
  for (var key in exportOptions) {
    urlParts.push(key + '=' + exportOptions[key]);
  }
  var exportUrl = url + urlParts.join('&');

  var response = UrlFetchApp.fetch(exportUrl, {
    headers: { 'Authorization': 'Bearer ' + ScriptApp.getOAuthToken() }
  });

  var pdfBytes = response.getBlob().getBytes();
  var base64Pdf = Utilities.base64Encode(pdfBytes);

  ss.deleteSheet(tempSheet);

  return base64Pdf;
}

function EXPORTAR_PDF_TODOS_PIQUETES() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getActiveSheet();
  var sheetName = sheet.getName();

  if (sheetName === "Dashboard" || sheetName === "Datos" || sheetName === "HojaModelo" || sheetName.indexOf("Curvas_") === 0) {
    Browser.msgBox("Por favor, ubícate en la pestaña de la LÍNEA de la cual deseas exportar todos los piquetes.");
    return;
  }

  try {
    var base64Pdf = generarPDFBase64DesdeHoja(sheet);
    var nombreFinalArchivo = "Reporte_PDF_" + sheetName + ".pdf";

    var htmlContent = '<p>PDF generado exitosamente con metadatos y encabezados corregidos.</p>' +
      '<a id="downloadLink" href="data:application/pdf;base64,' + base64Pdf + '" download="' + nombreFinalArchivo + '" ' +
      'style="padding: 10px 15px; background-color: #1a73e8; color: white; text-decoration: none; border-radius: 4px; display: inline-block;">' +
      'Descargar PDF</a>';

    var htmlOutput = HtmlService.createHtmlOutput(htmlContent).setWidth(360).setHeight(130);
    SpreadsheetApp.getUi().showModalDialog(htmlOutput, 'Exportación Completa');
  } catch (err) {
    Browser.msgBox(err.message);
  }
}