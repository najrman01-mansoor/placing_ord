/**
 * SHREEJI Radiopharmaceutical Order Portal — Google Apps Script Sync Bridge
 * -------------------------------------------------------------------------
 * SETUP (takes ~2 minutes):
 * 1. Open your Google Sheet -> Extensions -> Apps Script.
 * 2. Delete any code in Code.gs and paste this ENTIRE script.
 * 3. Click Save (Ctrl+S), then click Deploy -> New deployment.
 * 4. Choose type: "Web app"
 *    - Description: SHREEJI Order Sync
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 5. Click Deploy -> Authorize access (Advanced -> Go to project if prompted).
 * 6. Copy the generated Web app URL (ends in /exec).
 * 7. Paste it into SHREEJI Admin Panel -> Cutoffs & Sheets ->
 *    "Google Sheets Sync Webhook / Apps Script URL" -> Save Settings & Sheet.
 * 8. Click "Test Sheets Sync" — all 4 tabs & headers are created automatically!
 *
 * NOTE: Whenever you edit this script later, choose:
 * Deploy -> Manage deployments -> Edit (pencil icon) -> Version: New version -> Deploy.
 */

var DEFAULT_HEADERS = {
  orders: [
    'Order ID',
    'Order Date',
    'Submission Date',
    'Submission Time',
    'Client Name',
    'Mobile Number',
    'Email',
    'Organization',
    'Total Lots',
    'Order Status',
    'Last Updated',
    'Cancellation Status',
    'Update Status',
  ],
  lots: [
    'Lot ID',
    'Order ID',
    'Order Date',
    'Submission Date',
    'Submission Time',
    'Person Name',
    'Mobile Number',
    'Hospital Name',
    'Product',
    'Order Quantity',
    'Unit',
    'Calibration Time',
    'Lot Status',
    'Update Date',
    'Cancellation Status',
    'Remarks',
    'Update Status',
    'Lot Number',
  ],
  clients: [
    'Full Name',
    'Mobile',
    'Email',
    'Organization',
    'Role',
    'Status',
    'Hospitals',
    'City',
    'State',
    'AERB NOC Number',
    'NOC Valid Until',
    'Order Valid Until',
    'Order Window Start',
    'Order Window End',
    'Allow Place Order',
    'Custom Place Cutoff',
    'Custom Max Days Ahead',
    'Allow Update Order',
    'Custom Update Cutoff',
    'Allow Cancel Order',
    'Custom Cancel Cutoff',
  ],
  hospitals: [
    'Hospital Name',
    'Code',
    'Address',
    'City',
    'State',
    'Contact Person',
    'Contact Phone',
    'Active',
  ],
};

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getTargetSpreadsheet(spreadsheetId) {
  var id = String(spreadsheetId || '').trim();
  if (id) {
    var match = /\/spreadsheets\/d\/([a-zA-Z0-9_\-]+)/.exec(id);
    var cleanId = match ? match[1] : id;
    try {
      return SpreadsheetApp.openById(cleanId);
    } catch (err) {
      // Fallback to active spreadsheet when bound to the sheet
      var active = SpreadsheetApp.getActiveSpreadsheet();
      if (active) return active;
      throw new Error('Could not open spreadsheet ID "' + cleanId + '". Verify the Sheet ID and permissions.');
    }
  }
  var bound = SpreadsheetApp.getActiveSpreadsheet();
  if (!bound) {
    throw new Error('No spreadsheet ID provided and script is not bound to a Google Sheet.');
  }
  return bound;
}

function ensureSheet(ss, tabName, headers) {
  var name = String(tabName || '').trim();
  if (!name) return null;
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0 && headers && headers.length > 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length)
      .setFontWeight('bold')
      .setBackground('#F3F4F6')
      .setFontColor('#202124');
    sheet.setFrozenRows(1);
  } else if (headers && headers.length > 0) {
    // Non-destructively append any newly added header columns on existing sheets
    var lastCol = Math.max(1, sheet.getLastColumn());
    var existingHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) {
      return String(h || '').trim().toLowerCase();
    });
    var missing = headers.filter(function (h) {
      return existingHeaders.indexOf(String(h).trim().toLowerCase()) === -1;
    });
    if (missing.length > 0) {
      var startCol = sheet.getLastColumn() + 1;
      sheet.getRange(1, startCol, 1, missing.length)
        .setValues([missing])
        .setFontWeight('bold')
        .setBackground('#F3F4F6')
        .setFontColor('#202124');
    }
  }
  return sheet;
}

function readSheetObjects(ss, tabName) {
  var sheet = ss.getSheetByName(String(tabName || '').trim());
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];

  var tz = ss.getSpreadsheetTimeZone() || 'Asia/Kolkata';
  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = values[0].map(function (h) { return String(h || '').trim(); });
  var rows = [];

  for (var r = 1; r < values.length; r++) {
    var obj = {};
    var hasAny = false;
    for (var c = 0; c < headers.length; c++) {
      var key = headers[c];
      if (!key) continue;
      var cell = values[r][c];
      var str = '';
      if (cell instanceof Date) {
        // Format Date objects cleanly (handle pure time cells created by Google Sheets in 1899/1900)
        if (cell.getFullYear() <= 1900) {
          str = Utilities.formatDate(cell, tz, 'HH:mm');
        } else {
          str = Utilities.formatDate(cell, tz, 'yyyy-MM-dd');
        }
      } else if (cell !== null && cell !== undefined) {
        str = String(cell).trim();
      }
      if (str) hasAny = true;
      obj[key] = str;
    }
    if (hasAny) rows.push(obj);
  }
  return rows;
}

function upsertOrderRow(sheet, orderRow) {
  var rowValues = [
    orderRow.order_id || '',
    orderRow.order_date || '',
    orderRow.submission_date || '',
    orderRow.submission_time || '',
    orderRow.user_name || '',
    orderRow.mobile_number || '',
    orderRow.email || '',
    orderRow.organization || '',
    orderRow.total_lots != null ? orderRow.total_lots : '',
    orderRow.order_status || '',
    orderRow.last_updated || '',
    orderRow.cancellation_status || '',
    orderRow.update_status || '',
  ];

  var orderId = String(orderRow.order_id || '').trim();
  if (!orderId) return;

  var lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    var existingIds = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < existingIds.length; i++) {
      if (String(existingIds[i][0] || '').trim() === orderId) {
        sheet.getRange(i + 2, 1, 1, rowValues.length).setValues([rowValues]);
        return;
      }
    }
  }
  sheet.appendRow(rowValues);
}

function replaceLotRowsForOrder(sheet, orderId, lotRows, orderUpdateStatus) {
  var targetOrderId = String(orderId || '').trim();
  if (!targetOrderId) return;

  var lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    var colOrderIds = sheet.getRange(2, 2, lastRow - 1, 1).getValues();
    // Delete bottom-up so row indexes stay valid
    for (var i = colOrderIds.length - 1; i >= 0; i--) {
      if (String(colOrderIds[i][0] || '').trim() === targetOrderId) {
        sheet.deleteRow(i + 2);
      }
    }
  }

  if (!lotRows || lotRows.length === 0) return;

  var values = lotRows.map(function (l, idx) {
    var lotNum = l.lot_number !== undefined && l.lot_number !== null && l.lot_number !== ''
      ? l.lot_number
      : (idx + 1);
    var updStatus = l.update_status || orderUpdateStatus || '';
    return [
      l.lot_id || '',
      l.order_id || targetOrderId,
      l.order_date || '',
      l.submission_date || '',
      l.submission_time || '',
      l.person_name || '',
      l.mobile_number || '',
      l.hospital_name || '',
      l.product || '',
      l.order_quantity != null ? l.order_quantity : '',
      l.unit || '',
      l.calibration_time || '',
      l.lot_status || '',
      l.update_date || '',
      l.cancellation_status || '',
      l.remarks || '',
      updStatus,
      lotNum,
    ];
  });

  var startRow = sheet.getLastRow() + 1;
  sheet.getRange(startRow, 1, values.length, values[0].length).setValues(values);
}

function doGet(e) {
  return jsonResponse({
    ok: true,
    service: 'SHREEJI Google Sheets Sync Bridge',
    version: '1.1',
    columns_added: ['Update Status', 'Lot Number'],
    message: 'Web app v1.1 is live. Connect this URL in Admin Panel -> Cutoffs & Sheets.',
  });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var payload = JSON.parse(raw);
    var event = String(payload.event || '').trim();
    var sheetsCfg = payload.sheets || {};
    var ordersTab = sheetsCfg.orders_tab || payload.orders_tab || 'ORDERS';
    var lotsTab = sheetsCfg.lots_tab || payload.lots_tab || 'ORDER LOTS';
    var clientsTab = sheetsCfg.clients_tab || payload.clients_tab || 'CLIENTS';
    var hospitalsTab = sheetsCfg.hospitals_tab || payload.hospitals_tab || 'HOSPITALS';

    var ss = getTargetSpreadsheet(payload.spreadsheet_id);

    if (event === 'sheets.test') {
      ensureSheet(ss, ordersTab, DEFAULT_HEADERS.orders);
      ensureSheet(ss, lotsTab, DEFAULT_HEADERS.lots);
      ensureSheet(ss, clientsTab, DEFAULT_HEADERS.clients);
      ensureSheet(ss, hospitalsTab, DEFAULT_HEADERS.hospitals);
      return jsonResponse({
        ok: true,
        version: '1.1',
        event: 'sheets.test',
        spreadsheet: ss.getName(),
        tabs: [ordersTab, lotsTab, clientsTab, hospitalsTab],
        lots_headers: DEFAULT_HEADERS.lots,
        message: 'Connected (Script v1.1)! Tabs & columns ready (including Update Status and Lot Number): ' + [ordersTab, lotsTab, clientsTab, hospitalsTab].join(', '),
      });
    }

    if (event === 'sheets.pull_masters') {
      ensureSheet(ss, clientsTab, DEFAULT_HEADERS.clients);
      ensureSheet(ss, hospitalsTab, DEFAULT_HEADERS.hospitals);
      var hospitals = readSheetObjects(ss, hospitalsTab);
      var clients = readSheetObjects(ss, clientsTab);
      return jsonResponse({
        ok: true,
        event: 'sheets.pull_masters',
        spreadsheet: ss.getName(),
        hospitals: hospitals,
        clients: clients,
        counts: { hospitals: hospitals.length, clients: clients.length },
      });
    }

    if (event === 'sheets.sync' || payload.order_row) {
      var orderSheet = ensureSheet(ss, ordersTab, DEFAULT_HEADERS.orders);
      var lotsSheet = ensureSheet(ss, lotsTab, DEFAULT_HEADERS.lots);
      if (payload.order_row) {
        upsertOrderRow(orderSheet, payload.order_row);
        replaceLotRowsForOrder(
          lotsSheet,
          payload.order_row.order_id,
          Array.isArray(payload.lot_rows) ? payload.lot_rows : [],
          payload.order_row.update_status || ''
        );
      }
      return jsonResponse({
        ok: true,
        event: 'sheets.sync',
        order_id: payload.order_row ? payload.order_row.order_id : null,
        lots_written: Array.isArray(payload.lot_rows) ? payload.lot_rows.length : 0,
      });
    }

    return jsonResponse({
      ok: false,
      error: 'Unknown event: ' + event,
    });
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}
