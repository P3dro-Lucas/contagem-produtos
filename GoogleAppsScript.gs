/**
 * ============================================================
 *  Google Apps Script – Contagem de Produtos
 * ============================================================
 *
 *  LOCAIS: "Almoxarifado" | "Contagem da Rua"
 *
 *  FLUXO:
 *  1) Cada pessoa finaliza a contagem → grava na ABA DELA
 *     (só a seção daquele local; o outro local é preservado).
 *  2) Quando TODOS terminarem, alguém chama "consolidate"
 *     → dados vão para o Histórico
 *     → Resumo é remontado (somas por local + tabelas por pessoa)
 *     → abas das pessoas são limpas para a próxima contagem.
 *
 *  RESUMO:
 *  - Soma só produtos do MESMO local (coluna "Local").
 *  - Seção Almoxarifado e seção Contagem da Rua.
 *  - Tabelas de cada contador lado a lado; locais um abaixo do outro.
 * ============================================================
 */

var RESUMO_SHEET = 'Resumo';
var LOG_SHEET = 'Log';
var HISTORICO_SHEET = 'Historico';
var SYSTEM_SHEETS = [RESUMO_SHEET, LOG_SHEET, HISTORICO_SHEET];
var LOCAIS = ['Almoxarifado', 'Contagem da Rua'];

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    if (data.action === 'addCounting') {
      return handleAddCounting(data);
    }
    if (data.action === 'consolidate') {
      return handleConsolidate(data);
    }
    return jsonResponse({ ok: false, error: 'Ação desconhecida' });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

function doGet() {
  return ContentService
    .createTextOutput(JSON.stringify({
      status: 'ok',
      message: 'Contagem de Produtos API',
      actions: ['addCounting', 'consolidate']
    }))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Menu na planilha (aparece ao abrir o arquivo).
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Contagem')
    .addItem('1) Consolidar no Resumo', 'menuConsolidate')
    .addItem('2) Apagar abas dos contadores (manter Resumo)', 'menuClearPersonSheets')
    .addToUi();
  try { writeResumoInstructions(SpreadsheetApp.getActiveSpreadsheet()); } catch (e) {}
}

/** Consolidar: grava no Histórico, monta Resumo (com coluna Local). NÃO apaga abas. */
function menuConsolidate() {
  var ui = SpreadsheetApp.getUi();
  var resp = ui.alert(
    'Consolidar no Resumo',
    'Isso vai:\n' +
    '1) Somar no Resumo por local (coluna Local)\n' +
    '2) Incluir as tabelas de cada contador\n\n' +
    'As abas das pessoas NÃO serão apagadas agora.\n' +
    'Depois use: Contagem → Apagar abas dos contadores.\n\n' +
    'Só use quando TODOS tiverem finalizado. Continuar?',
    ui.ButtonSet.YES_NO
  );
  if (resp !== ui.Button.YES) return;

  var result = handleConsolidate({
    user: Session.getActiveUser().getEmail() || 'planilha',
    cadastro: '',
    clearSheets: false
  });
  var msg = 'Consolidação concluída.';
  try {
    var parsed = JSON.parse(result.getContent());
    msg = parsed.message || msg;
    if (!parsed.ok) {
      ui.alert('Erro', parsed.error || msg, ui.ButtonSet.OK);
      return;
    }
  } catch (e) {}
  ui.alert('Pronto', msg + '\n\nAgora você pode usar o menu para apagar as abas dos contadores.', ui.ButtonSet.OK);
}

/** Apaga só as abas das pessoas; mantém Resumo, Histórico e Log. */
function menuClearPersonSheets() {
  var ui = SpreadsheetApp.getUi();
  var resp = ui.alert(
    'Apagar abas dos contadores',
    'Isso apaga as abas de cada pessoa que contou.\n' +
    'O Resumo e o Histórico PERMANECEM com os dados.\n\n' +
    'Continuar?',
    ui.ButtonSet.YES_NO
  );
  if (resp !== ui.Button.YES) return;

  var n = clearPersonSheets(SpreadsheetApp.getActiveSpreadsheet());
  ui.alert('Pronto', n + ' aba(s) de contador removida(s). Resumo mantido.', ui.ButtonSet.OK);
}

function clearPersonSheets(ss) {
  var sheets = ss.getSheets();
  var removed = 0;
  // Copia a lista porque deleteSheet altera a coleção
  var toDelete = [];
  for (var i = 0; i < sheets.length; i++) {
    var sn = sheets[i].getName();
    if (SYSTEM_SHEETS.indexOf(sn) === -1) {
      toDelete.push(sheets[i]);
    }
  }
  for (var j = 0; j < toDelete.length; j++) {
    ss.deleteSheet(toDelete[j]);
    removed++;
  }
  ensureLogSheet(ss);
  ss.getSheetByName(LOG_SHEET).appendRow([
    new Date(), '', '', 'APAGAR ABAS', removed, '', '', 'clearPersonSheets'
  ]);
  return removed;
}

function writeResumoInstructions(ss) {
  var sh = ensureResumoSheet(ss);
  if (sh.getLastRow() > 2) return;
  sh.getRange('A1').setValue('RESUMO DA CONTAGEM');
  sh.getRange('A1').setFontWeight('bold').setFontSize(14);
  sh.getRange('A3').setValue('Menu Contagem (no topo da planilha):');
  sh.getRange('A3').setFontWeight('bold');
  sh.getRange('A4').setValue('1) Consolidar no Resumo — soma por local (coluna Local) + tabelas dos contadores');
  sh.getRange('A5').setValue('2) Apagar abas dos contadores — remove as abas das pessoas e mantém só o Resumo/Histórico');
  sh.getRange('A7').setValue('Locais: Almoxarifado e Contagem da Rua. A soma só junta itens do mesmo local.');
  sh.getRange('A8').setValue('Colunas da soma: Código | Produto | Tamanho | Qtd Total | Local');
}

// ---------------------------------------------------------------------------
// Finalizar contagem de UMA pessoa / UM local
// ---------------------------------------------------------------------------
function handleAddCounting(data) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = Session.getScriptTimeZone();

  var userName = sanitizeSheetName(String(data.user || 'Desconhecido').trim() || 'Desconhecido');
  var cadastro = String(data.cadastro || '').trim();
  var tipo = normalizeLocal(data.tipo);
  var startTime = data.startTime ? new Date(data.startTime) : new Date();
  var items = Array.isArray(data.items) ? data.items : [];

  var dataInicio = Utilities.formatDate(startTime, tz, 'dd/MM/yyyy');
  var horaInicio = Utilities.formatDate(startTime, tz, 'HH:mm:ss');

  // Lê as duas seções atuais (se a aba existir) e substitui só o local enviado
  var existing = ss.getSheetByName(userName);
  var secAlmox = existing ? readPersonSection(existing, 'Almoxarifado') : null;
  var secRua = existing ? readPersonSection(existing, 'Contagem da Rua') : null;

  var newSec = {
    local: tipo,
    userName: userName,
    cadastro: cadastro,
    dataInicio: dataInicio,
    horaInicio: horaInicio,
    items: items
  };
  if (tipo === 'Almoxarifado') {
    secAlmox = newSec;
  } else {
    secRua = newSec;
  }

  // Garante metadados de nome/cadastro nas seções preservadas
  if (secAlmox) {
    secAlmox.userName = userName;
    secAlmox.cadastro = cadastro;
  }
  if (secRua) {
    secRua.userName = userName;
    secRua.cadastro = cadastro;
  }

  if (existing) {
    ss.deleteSheet(existing);
  }
  var userSheet = ss.insertSheet(userName);

  var row = 1;
  row = writePersonSection(userSheet, row, secAlmox || {
    local: 'Almoxarifado', userName: userName, cadastro: cadastro,
    dataInicio: '', horaInicio: '', items: []
  }, tz);

  row += 1; // linha em branco

  writePersonSection(userSheet, row, secRua || {
    local: 'Contagem da Rua', userName: userName, cadastro: cadastro,
    dataInicio: '', horaInicio: '', items: []
  }, tz);

  userSheet.setColumnWidth(1, 130);
  userSheet.setColumnWidth(2, 300);
  userSheet.setColumnWidth(3, 90);
  userSheet.setColumnWidth(4, 60);
  userSheet.setColumnWidth(5, 100);

  // Log
  ensureLogSheet(ss);
  var totalQtd = items.reduce(function (s, i) { return s + (Number(i.qty) || 0); }, 0);
  ss.getSheetByName(LOG_SHEET).appendRow([
    new Date(), userName, cadastro, tipo, items.length, totalQtd, dataInicio + ' ' + horaInicio, 'finalizar'
  ]);

  return jsonResponse({
    ok: true,
    message: 'Contagem salva na aba de ' + userName + ' (' + tipo + '). Na planilha: menu Contagem → Consolidar no Resumo.',
    user: userName,
    local: tipo,
    items: items.length
  });
}

// ---------------------------------------------------------------------------
// Consolidar: histórico + resumo + limpa abas das pessoas
// ---------------------------------------------------------------------------
function handleConsolidate(data) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = Session.getScriptTimeZone();
  var now = new Date();
  var when = Utilities.formatDate(now, tz, 'dd/MM/yyyy HH:mm');

  ensureHistoricoSheet(ss);

  var sheets = ss.getSheets();
  var collected = []; // { user, cadastro, local, dataInicio, horaInicio, items[] }

  for (var i = 0; i < sheets.length; i++) {
    var sh = sheets[i];
    var name = sh.getName();
    if (SYSTEM_SHEETS.indexOf(name) !== -1) continue;

    LOCAIS.forEach(function (local) {
      var section = readPersonSection(sh, local);
      if (section && section.items && section.items.length > 0) {
        collected.push(section);
      }
    });
  }

  if (collected.length === 0) {
    return jsonResponse({ ok: false, error: 'Nenhuma contagem encontrada nas abas das pessoas.' });
  }

  // Append no Histórico
  var hist = ss.getSheetByName(HISTORICO_SHEET);
  collected.forEach(function (sec) {
    sec.items.forEach(function (item) {
      hist.appendRow([
        when,
        sec.userName,
        sec.cadastro,
        sec.local,
        item.code || '',
        item.name || '',
        item.size || '',
        Number(item.qty) || 0,
        sec.dataInicio || '',
        sec.horaInicio || ''
      ]);
    });
  });

  // Remonta Resumo a partir do Histórico completo
  rebuildResumoFromHistorico(ss);

  // Apagar abas só se clearSheets === true (API antiga / opção)
  var shouldClear = !(data && data.clearSheets === false);
  var removed = 0;
  if (shouldClear) {
    removed = clearPersonSheets(ss);
  }

  ensureLogSheet(ss);
  ss.getSheetByName(LOG_SHEET).appendRow([
    now, (data && data.user) || '', (data && data.cadastro) || '', 'CONSOLIDAR',
    collected.length, '', when, 'consolidate'
  ]);

  return jsonResponse({
    ok: true,
    message: shouldClear
      ? ('Consolidado no Resumo. ' + removed + ' aba(s) de contador removida(s).')
      : 'Consolidado no Resumo (com coluna Local). Use o menu para apagar as abas dos contadores quando quiser.',
    secoes: collected.length,
    abasRemovidas: removed
  });
}

// ---------------------------------------------------------------------------
// Leitura / escrita da seção de um local na aba da pessoa
// ---------------------------------------------------------------------------
function writePersonSection(sheet, startRow, sec, tz) {
  var r = startRow;
  sheet.getRange(r, 1).setValue('LOCAL');
  sheet.getRange(r, 2).setValue(sec.local);
  sheet.getRange(r, 1, 1, 2).setFontWeight('bold');
  sheet.getRange(r, 1, 1, 2).setBackground(sec.local === 'Almoxarifado' ? '#ccfbf1' : '#fef3c7');
  r++;

  sheet.getRange(r, 1).setValue('Nome');
  sheet.getRange(r, 2).setValue(sec.userName || '');
  r++;
  sheet.getRange(r, 1).setValue('Cadastro');
  sheet.getRange(r, 2).setValue(sec.cadastro || '');
  r++;
  sheet.getRange(r, 1).setValue('Data início');
  sheet.getRange(r, 2).setValue(sec.dataInicio || '');
  r++;
  sheet.getRange(r, 1).setValue('Hora início');
  sheet.getRange(r, 2).setValue(sec.horaInicio || '');
  r++;

  sheet.getRange(r, 1, 1, 5).setValues([['Código', 'Produto', 'Tamanho', 'Qtd', 'Hora do item']]);
  sheet.getRange(r, 1, 1, 5).setFontWeight('bold');
  sheet.getRange(r, 1, 1, 5).setBackground('#e6fffa');
  r++;

  var items = sec.items || [];
  if (items.length > 0) {
    var rows = items.map(function (item) {
      var horaItem = '';
      if (item.ts) {
        try { horaItem = Utilities.formatDate(new Date(item.ts), tz, 'HH:mm:ss'); } catch (e) {}
      } else if (item.hora) {
        horaItem = item.hora;
      }
      return [item.code || '', item.name || '', item.size || '', Number(item.qty) || 0, horaItem];
    });
    sheet.getRange(r, 1, rows.length, 5).setValues(rows);
    r += rows.length;
  }
  return r;
}

/**
 * Lê uma seção LOCAL na aba da pessoa.
 * Procura a linha onde A = "LOCAL" e B = local desejado.
 */
function readPersonSection(sheet, local) {
  var last = sheet.getLastRow();
  if (last < 1) return null;

  var values = sheet.getRange(1, 1, last, 5).getValues();
  var start = -1;
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]).trim() === 'LOCAL' && String(values[i][1]).trim() === local) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;

  var userName = '';
  var cadastro = '';
  var dataInicio = '';
  var horaInicio = '';
  var headerRow = -1;

  for (var j = start + 1; j < values.length; j++) {
    var a = String(values[j][0]).trim();
    var b = String(values[j][1]).trim();
    if (a === 'LOCAL') break; // próxima seção
    if (a === 'Nome') userName = b;
    else if (a === 'Cadastro') cadastro = b;
    else if (a === 'Data início') dataInicio = b;
    else if (a === 'Hora início') horaInicio = b;
    else if (a === 'Código') { headerRow = j; break; }
  }

  var items = [];
  if (headerRow >= 0) {
    for (var k = headerRow + 1; k < values.length; k++) {
      var aa = String(values[k][0]).trim();
      if (aa === 'LOCAL') break;
      if (aa === '' && String(values[k][1]).trim() === '') continue;
      // linha de produto
      var nome = String(values[k][1] || '').trim();
      var qtd = Number(values[k][3]) || 0;
      if (!nome && !aa) continue;
      if (qtd === 0 && !nome) continue;
      items.push({
        code: aa,
        name: nome,
        size: String(values[k][2] || '').trim(),
        qty: qtd,
        hora: String(values[k][4] || '').trim()
      });
    }
  }

  return {
    local: local,
    userName: userName,
    cadastro: cadastro,
    dataInicio: dataInicio,
    horaInicio: horaInicio,
    items: items
  };
}

// ---------------------------------------------------------------------------
// Resumo a partir do Histórico
// ---------------------------------------------------------------------------
function rebuildResumoFromHistorico(ss) {
  var resumo = ensureResumoSheet(ss);
  resumo.clear();

  var hist = ensureHistoricoSheet(ss);
  var last = hist.getLastRow();
  var rows = [];
  if (last >= 2) {
    rows = hist.getRange(2, 1, last - 1, 10).getValues();
  }

  // Agrupa totais: key = local|code|name|size
  var totals = {};
  // Agrupa por pessoa+local para tabelas
  var byPersonLocal = {}; // key = user|local → { user, cadastro, local, items: map code|name|size → qty }

  rows.forEach(function (r) {
    var user = String(r[1] || '').trim();
    var cadastro = String(r[2] || '').trim();
    var local = normalizeLocal(r[3]);
    var code = String(r[4] || '').trim();
    var name = String(r[5] || '').trim();
    var size = String(r[6] || '').trim();
    var qty = Number(r[7]) || 0;
    if (!name && !code) return;
    if (qty === 0) return;

    var tKey = local + '|' + code + '|' + name + '|' + size;
    totals[tKey] = (totals[tKey] || 0) + qty;

    var pKey = user + '|' + local;
    if (!byPersonLocal[pKey]) {
      byPersonLocal[pKey] = { user: user, cadastro: cadastro, local: local, items: {} };
    }
    var iKey = code + '|' + name + '|' + size;
    byPersonLocal[pKey].items[iKey] = (byPersonLocal[pKey].items[iKey] || 0) + qty;
  });

  var row = 1;

  // ---- Seção Almoxarifado (soma) ----
  row = writeResumoLocalBlock(resumo, row, 'Almoxarifado', totals);

  // Tabelas individuais Almoxarifado — lado a lado
  row += 1;
  resumo.getRange(row, 1).setValue('Tabelas por contador — Almoxarifado');
  resumo.getRange(row, 1).setFontWeight('bold');
  resumo.getRange(row, 1).setFontSize(12);
  row += 1;
  row = writePersonTablesSideBySide(resumo, row, byPersonLocal, 'Almoxarifado');

  row += 2;

  // ---- Seção Contagem da Rua (soma) ----
  row = writeResumoLocalBlock(resumo, row, 'Contagem da Rua', totals);

  row += 1;
  resumo.getRange(row, 1).setValue('Tabelas por contador — Contagem da Rua');
  resumo.getRange(row, 1).setFontWeight('bold');
  resumo.getRange(row, 1).setFontSize(12);
  row += 1;
  writePersonTablesSideBySide(resumo, row, byPersonLocal, 'Contagem da Rua');

  resumo.setColumnWidth(1, 120);
  resumo.setColumnWidth(2, 280);
  resumo.setColumnWidth(3, 80);
  resumo.setColumnWidth(4, 70);
  resumo.setColumnWidth(5, 140);
}

function writeResumoLocalBlock(sheet, startRow, local, totals) {
  var r = startRow;
  var bg = local === 'Almoxarifado' ? '#ccfbf1' : '#fef3c7';

  sheet.getRange(r, 1).setValue('SOMA — ' + local + ' (coluna Local)');
  sheet.getRange(r, 1).setFontWeight('bold');
  sheet.getRange(r, 1).setFontSize(13);
  sheet.getRange(r, 1, 1, 5).setBackground(bg);
  r++;

  sheet.getRange(r, 1, 1, 5).setValues([['Código', 'Produto', 'Tamanho', 'Qtd Total', 'Local']]);
  sheet.getRange(r, 1, 1, 5).setFontWeight('bold');
  r++;

  var keys = Object.keys(totals).filter(function (k) {
    return k.indexOf(local + '|') === 0;
  }).sort();

  if (keys.length === 0) {
    sheet.getRange(r, 1).setValue('(nenhum item)');
    r++;
  } else {
    var out = keys.map(function (k) {
      var p = k.split('|');
      // p[0]=local, p[1]=code, p[2]=name, p[3]=size
      return [p[1], p[2], p[3], totals[k], local];
    });
    sheet.getRange(r, 1, out.length, 5).setValues(out);
    r += out.length;
  }
  return r;
}

/**
 * Escreve tabelas de cada pessoa lado a lado (blocos de 6 colunas).
 * Retorna a próxima linha livre abaixo do bloco mais alto.
 */
function writePersonTablesSideBySide(sheet, startRow, byPersonLocal, local) {
  var people = Object.keys(byPersonLocal)
    .filter(function (k) { return byPersonLocal[k].local === local; })
    .sort();

  if (people.length === 0) {
    sheet.getRange(startRow, 1).setValue('(nenhum contador)');
    return startRow + 1;
  }

  var colWidth = 6; // colunas por pessoa (inclui separador)
  var maxHeight = 0;

  people.forEach(function (pKey, idx) {
    var sec = byPersonLocal[pKey];
    var col = 1 + idx * colWidth;
    var r = startRow;

    sheet.getRange(r, col).setValue(sec.user);
    sheet.getRange(r, col + 1).setValue('Cad: ' + (sec.cadastro || ''));
    sheet.getRange(r, col, 1, 4).setFontWeight('bold');
    sheet.getRange(r, col, 1, 4).setBackground('#e0f2fe');
    r++;

    sheet.getRange(r, col, 1, 4).setValues([['Código', 'Produto', 'Tamanho', 'Qtd']]);
    sheet.getRange(r, col, 1, 4).setFontWeight('bold');
    r++;

    var itemKeys = Object.keys(sec.items).sort();
    if (itemKeys.length === 0) {
      sheet.getRange(r, col).setValue('(vazio)');
      r++;
    } else {
      var rows = itemKeys.map(function (ik) {
        var p = ik.split('|');
        return [p[0], p[1], p[2], sec.items[ik]];
      });
      sheet.getRange(r, col, rows.length, 4).setValues(rows);
      r += rows.length;
    }

    maxHeight = Math.max(maxHeight, r - startRow);
  });

  return startRow + maxHeight;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function normalizeLocal(t) {
  var s = String(t || '').trim();
  if (s === 'RH' || s === 'RH (Almoxarifado)' || /almox/i.test(s)) return 'Almoxarifado';
  if (s === 'Avaria' || /rua/i.test(s)) return 'Contagem da Rua';
  if (s === 'Almoxarifado' || s === 'Contagem da Rua') return s;
  return s || 'Almoxarifado';
}

function sanitizeSheetName(name) {
  return name.replace(/[\\\/\?\*\[\]]/g, ' ').substring(0, 90);
}

function ensureResumoSheet(ss) {
  var sh = ss.getSheetByName(RESUMO_SHEET);
  if (!sh) {
    sh = ss.insertSheet(RESUMO_SHEET, 0);
  }
  return sh;
}

function ensureHistoricoSheet(ss) {
  var sh = ss.getSheetByName(HISTORICO_SHEET);
  if (!sh) {
    sh = ss.insertSheet(HISTORICO_SHEET);
    sh.getRange(1, 1, 1, 10).setValues([[
      'Quando consolidou', 'Nome', 'Cadastro', 'Local', 'Código', 'Produto', 'Tamanho', 'Qtd', 'Data início', 'Hora início'
    ]]);
    sh.getRange(1, 1, 1, 10).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function ensureLogSheet(ss) {
  var sh = ss.getSheetByName(LOG_SHEET);
  if (!sh) {
    sh = ss.insertSheet(LOG_SHEET);
    sh.getRange(1, 1, 1, 8).setValues([[
      'Data/Hora', 'Nome', 'Cadastro', 'Local/Ação', 'Itens', 'Qtd total', 'Início', 'Evento'
    ]]);
    sh.getRange(1, 1, 1, 8).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/** Teste manual */
function testAddAlmox() {
  handleAddCounting({
    action: 'addCounting',
    user: 'Pedro Teste',
    cadastro: '123',
    tipo: 'Almoxarifado',
    startTime: new Date().toISOString(),
    items: [
      { code: '44', name: 'AVENTAL AZUL', size: 'EXG', qty: 2, ts: Date.now() }
    ]
  });
}

function testConsolidate() {
  handleConsolidate({ user: 'Admin', cadastro: '' });
}
